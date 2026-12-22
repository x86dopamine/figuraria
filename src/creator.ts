import { randomBytes } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { convertMediaForSite } from './conversion-service.ts'
import type {CropRegion} from './media.ts'
import type { AudioMode } from './media.ts'
import { transferRoute } from './transfers.ts'
import { clientAddress } from './client-address.ts'
import {isMediaEffect,isMediaLook} from './effects.ts'
import {CaktoCreditsError,CaktoStorageError,caktoReady,caktoStore,walletFromRequest,creditNotice,setWalletCookie} from './cakto.ts'
import {createGroupFreeTrial} from './group-free-trial.ts'
import {referralCodeFromRequest} from './referrals.ts'

const types = new Set([
  'image/png','image/jpeg','image/webp','image/gif','video/mp4','video/quicktime',
  'video/webm','video/3gpp','video/3gpp2',
])
const audioTypes = new Set(['audio/aac','audio/flac','audio/mp4','audio/m4a','audio/mpeg','audio/mp3',
  'audio/ogg','audio/opus','audio/wav','audio/x-wav','audio/webm','audio/3gpp','audio/amr'])
const uploads = new Map<string,number[]>()
const previews = new Map<string,number[]>()
const maxPendingCreations=5
const maxFinishedJobs=12
const creationIdPattern=/^[a-f0-9]{64}$/
let activeUploads=0
let conversionRunning=false
type CreationJob={expires:number,state:'queued'|'processing'|'ready'|'failed',stage:string,status?:number,result?:unknown}
type QueuedCreation={job?:CreationJob,run:()=>Promise<void>}
const pendingCreations:QueuedCreation[]=[]
const creationJobs=new Map<string,CreationJob>()
const cleanupJobs=setInterval(()=>{for(const [id,job] of creationJobs)if(job.expires<Date.now())creationJobs.delete(id)},60_000)
cleanupJobs.unref()

function jobStatus(res:ServerResponse,id:string,job:CreationJob) {
  if(job.state==='queued'){
    const position=pendingCreations.findIndex(item=>item.job===job)+1
    reply(res,202,{job:id,state:job.state,stage:'Sua mídia foi enviada. Aguardando na fila.',position})
  }else if(job.state==='processing')reply(res,202,{job:id,state:job.state,stage:job.stage})
  else reply(res,job.status||200,job.result)
}

function pruneFinishedJobs() {
  const finished=[...creationJobs].filter(([,job])=>job.state==='ready'||job.state==='failed')
  finished.sort(([,a],[,b])=>a.expires-b.expires)
  for(const [id] of finished.slice(0,Math.max(0,finished.length-maxFinishedJobs)))creationJobs.delete(id)
}

async function runCreationQueue() {
  if(conversionRunning)return
  const next=pendingCreations.shift()
  if(!next)return
  conversionRunning=true
  if(next.job)next.job.state='processing'
  try {
    await next.run()
  } finally {
    conversionRunning=false
    void runCreationQueue()
  }
}

function reply(res:ServerResponse,status:number,value:unknown) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'})
  res.end(JSON.stringify(value))
}

async function readBody(req:IncomingMessage, limit=16*1024*1024) {
  const chunks:Buffer[]=[]
  let size=0
  for await(const part of req.iterator({destroyOnReturn:false})) {
    const chunk=Buffer.isBuffer(part)?part:Buffer.from(part)
    size+=chunk.length
    if(size>limit) throw Error(`Os arquivos ultrapassam o limite de ${Math.floor(limit/(1024*1024))} MB.`)
    chunks.push(chunk)
  }
  if(!size) throw Error('Escolha uma foto, GIF ou vídeo para continuar.')
  return Buffer.concat(chunks)
}

function parseMultipart(payload:Buffer,contentType:string) {
  const boundaryMatch=/\bboundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType)
  if(!boundaryMatch) throw Error('Não foi possível ler os arquivos enviados.')
  const boundary=Buffer.from('--'+(boundaryMatch[1]||boundaryMatch[2]))
  const separator=Buffer.from('\r\n\r\n')
  const marker=Buffer.from('\r\n--'+(boundaryMatch[1]||boundaryMatch[2]))
  const fields=new Map<string,{bytes:Buffer,mime:string}>()
  let cursor=payload.indexOf(boundary)
  while(cursor>=0) {
    cursor+=boundary.length
    if(payload.subarray(cursor,cursor+2).toString()==='--') break
    if(payload.subarray(cursor,cursor+2).toString()==='\r\n') cursor+=2
    const headerEnd=payload.indexOf(separator,cursor)
    if(headerEnd<0) break
    const headers=payload.subarray(cursor,headerEnd).toString('latin1')
    const nameMatch=/\bname=(?:"([^"]+)"|([^;\s]+))/i.exec(headers)
    const name=nameMatch?.[1]||nameMatch?.[2]
    const mime=/\bcontent-type:\s*([^\r\n]+)/i.exec(headers)?.[1]?.trim().toLowerCase()||'application/octet-stream'
    const dataStart=headerEnd+separator.length
    const dataEnd=payload.indexOf(marker,dataStart)
    if(dataEnd<0) break
    if(name) fields.set(name,{bytes:payload.subarray(dataStart,dataEnd),mime})
    cursor=dataEnd+2
  }
  const media=fields.get('media')
  if(!media) throw Error('Escolha uma foto, GIF ou vídeo para continuar.')
  return {media,audio:fields.get('audio')}
}

export async function creatorRoute(req:IncomingMessage,res:ServerResponse,url:URL) {
  if(url.pathname.startsWith('/api/creation-jobs/')){
    if(req.method!=='GET'){reply(res,405,{error:'Método inválido.'});return true}
    const id=url.pathname.slice('/api/creation-jobs/'.length)
    const job=creationJobs.get(id)
    if(!job||job.expires<Date.now()){reply(res,404,{error:'Esta criação expirou ou o servidor reiniciou. Aguarde antes de iniciar outra criação.'});return true}
    jobStatus(res,id,job)
    return true
  }
  if(await transferRoute(req,res,url)) return true
  const preview=url.pathname==='/api/preview'
  if(url.pathname!=='/api/create'&&!preview) return false
  if(req.method!=='POST') {reply(res,405,{error:'Escolha uma mídia para converter.'}); return true}
  const origin=req.headers.origin
  if(!origin || URL.parse(origin)?.host!==req.headers.host) {
    reply(res,403,{error:'Atualize a página para iniciar uma conversão.'}); return true
  }
  const asyncCreation=!preview&&url.searchParams.get('async')==='1'
  const requestedId=asyncCreation?url.searchParams.get('requestId'):null
  if(requestedId&&!creationIdPattern.test(requestedId)){
    reply(res,400,{error:'Atualize a página antes de tentar enviar novamente.'});return true
  }
  const existingJob=requestedId?creationJobs.get(requestedId):undefined
  if(requestedId&&existingJob&&existingJob.expires>Date.now()){
    jobStatus(res,requestedId,existingJob);return true
  }
  const contentType=req.headers['content-type']||''
  const multipart=contentType.toLowerCase().startsWith('multipart/form-data;')
  const mime=contentType.split(';')[0].trim().toLowerCase()
  if(!multipart&&!types.has(mime)) {reply(res,415,{error:'Use uma foto JPEG, PNG, WebP, GIF ou vídeo MP4.'}); return true}
  const mode=url.searchParams.get('mode')
  if(!['static','animated','sound'].includes(mode||'')) {reply(res,400,{error:'Escolha um formato de saída.'}); return true}
  const effect=url.searchParams.get('effect')||'normal'
  if(!isMediaEffect(effect)){reply(res,400,{error:'Escolha um efeito válido.'});return true}
  const look=url.searchParams.get('look')||'normal'
  if(!isMediaLook(look)){reply(res,400,{error:'Escolha uma aparência válida.'});return true}
  if(preview&&mode==='static'){reply(res,400,{error:'Escolha uma animação para reproduzir o trecho.'});return true}
  const framingValue=url.searchParams.get('fit')||'contain'
  if(!['contain','cover'].includes(framingValue)) {reply(res,400,{error:'Escolha como enquadrar a mídia.'}); return true}
  const framing=framingValue as 'contain'|'cover'
  let crop:CropRegion|undefined
  const cropValue=url.searchParams.get('crop')
  if(cropValue){
    const raw=cropValue.split(',')
    const parts=raw.map(Number)
    if(![3,4].includes(parts.length)||raw.some(value=>!value.trim())||parts.some(value=>!Number.isFinite(value))||
      parts[0]<0||parts[0]>1||parts[1]<0||parts[1]>1||parts.slice(2).some(value=>value<(parts.length===3?0.05:0.001)||value>1)||
      (parts.length===4&&(parts[0]+parts[2]>1.000001||parts[1]+parts[3]>1.000001))){
      reply(res,400,{error:'Ajuste o recorte antes de criar a figurinha.'});return true
    }
    crop=parts.length===3?{x:parts[0],y:parts[1],size:parts[2]}:
      {x:parts[0],y:parts[1],width:parts[2],height:parts[3]}
  }
  const start=Number(url.searchParams.get('start')||0)
  let wallet=walletFromRequest(req)
  let access
  if(wallet){
    try{access=await caktoStore().status(wallet)}
    catch(error){if(caktoReady())throw error}
  }
  const freeTrial=!preview&&!access?.active
  const maxClip=!access?.active||mode==='static'?10:20
  const duration=Number(url.searchParams.get('duration')||10)
  if(!Number.isFinite(start)||start<0||start>3600||!Number.isFinite(duration)||duration<1||duration>maxClip) {
    reply(res,400,{error:`Escolha um trecho de vídeo entre 1 e ${maxClip} segundos.`}); return true
  }
  const key=clientAddress(req)
  const now=Date.now()
  const limits=preview?previews:uploads
  const recent=(limits.get(key)||[]).filter(time=>now-time<60_000)
  if(recent.length>=(preview?12:6)) {reply(res,429,{error:preview?'Aguarde um minuto antes de gerar outra prévia.':'Aguarde um minuto antes de criar outras figurinhas.'});return true}
  if(activeUploads+pendingCreations.length>=maxPendingCreations||
    (!asyncCreation&&pendingCreations.length>0)){
    reply(res,503,{error:'O conversor está ocupado. Tente novamente em alguns segundos.'});return true
  }
  recent.push(now)
  if(limits.size>=2000)limits.delete(limits.keys().next().value!)
  limits.set(key,recent)

  let audio:{bytes:Buffer,mime:string}|undefined
  let bytes:Buffer
  let mediaMime=mime
  activeUploads++
  try {
    if(multipart){
      // The limit includes the multipart headers and boundaries.
      const parts=parseMultipart(await readBody(req,32*1024*1024+16*1024),contentType)
      mediaMime=parts.media.mime
      bytes=parts.media.bytes
      audio=parts.audio
    }else {
      bytes=await readBody(req)
    }
  }catch(error){
    if(!res.destroyed)reply(res,400,{error:error instanceof Error?error.message:'Não foi possível ler os arquivos.'})
    return true
  }finally{
    activeUploads--
  }
  const repeatedJob=requestedId?creationJobs.get(requestedId):undefined
  if(requestedId&&repeatedJob&&repeatedJob.expires>Date.now()){
    jobStatus(res,requestedId,repeatedJob);return true
  }
  if(!types.has(mediaMime)){reply(res,415,{error:'Use uma foto, GIF ou vídeo compatível.'});return true}
  if(bytes.length>16*1024*1024){reply(res,413,{error:'O vídeo ou a foto precisa ter até 16 MB.'});return true}
  if(audio){
    if(mode!=='sound'||!audioTypes.has(audio.mime)){reply(res,415,{error:'O arquivo de som não é compatível.'});return true}
    if(audio.bytes.length>16*1024*1024){reply(res,413,{error:'O áudio precisa ter até 16 MB.'});return true}
  }
  if(mode==='animated'&&!mediaMime.startsWith('video/')&&mediaMime!=='image/gif') {
    reply(res,400,{error:'Para a figurinha animada, envie um GIF ou vídeo.'}); return true
  }
  if(mode==='sound'&&!mediaMime.startsWith('video/')) {
    reply(res,400,{error:'Para criar a versão com som, envie um vídeo com áudio.'}); return true
  }
  if(pendingCreations.length>=maxPendingCreations||(!asyncCreation&&pendingCreations.length>0)){
    reply(res,503,{error:'O conversor está ocupado. Tente novamente em alguns segundos.'});return true
  }
  const job:CreationJob|undefined=asyncCreation
    ?{expires:Date.now()+20*60_000,state:'queued',stage:'Preparando sua mídia.'}
    :undefined
  const id=job?(requestedId||randomBytes(32).toString('hex')):undefined
  if(id&&job)creationJobs.set(id,job)

  const queuedAt=Date.now()
  const run=async()=>{
    let reservation:string|undefined
    const respond=(status:number,value:unknown)=>{
      if(job){
        job.state=status===200?'ready':'failed'
        job.status=status
        job.result=value
        job.expires=Date.now()+600_000
        pruneFinishedJobs()
      }else if(!res.destroyed)reply(res,status,value)
    }
    const creationStarted=Date.now()
    try {
      if(!job&&res.destroyed)return
      if(!preview&&!freeTrial)reservation=await caktoStore().reserve(wallet)
      const conversionDeadline=Date.now()+75_000
      const onProgress=(stage:string)=>{if(job)job.stage=stage}
      let outputs
      if(preview){
        outputs=await convertMediaForSite(bytes,mediaMime,mode==='sound'?'video':'silent','source',framing,audio,start,duration,{effect,look,quick:true,preview:true,maxDurationSeconds:maxClip,crop,deadlineAt:conversionDeadline,onProgress})
      }else if(mode==='sound') {
        const sticker=await convertMediaForSite(bytes,mediaMime,'separate','source',framing,audio,start,duration,{effect,look,quick:true,requireAudio:true,maxDurationSeconds:maxClip,crop,deadlineAt:conversionDeadline,onProgress})
        outputs=sticker
        if(!outputs.some(item=>item.type==='audio')) throw Error('Não encontramos som no vídeo. Escolha uma faixa de áudio para continuar.')
      } else {
        outputs=await convertMediaForSite(bytes,mediaMime,'silent',mode==='static'?'static':'source',framing,undefined,start,duration,{effect,look,quick:true,maxDurationSeconds:maxClip,crop,deadlineAt:conversionDeadline,onProgress})
      }
      const outputDuration=(outputs.find(item=>item.type==='sticker')?.duration??Number(duration))||5
      const qualityAdjusted=outputs.some(item=>item.qualityAdjusted)
      if(freeTrial){
        const result=await createGroupFreeTrial(outputs.map(item=>({...item,filename:item.type==='sticker'?'figuraria.webp':item.type==='audio'?'audio-separado.ogg':'video-com-som.mp4'})),outputDuration,referralCodeFromRequest(req))
        console.info('[criador] Grátis pronta',{mode,duration:outputDuration,ms:Date.now()-creationStarted,queueMs:creationStarted-queuedAt})
        respond(200,{freeTrial:result,duration:outputDuration,qualityAdjusted});return
      }
      const generationReceipt=reservation?await caktoStore().receipt(wallet,outputs):undefined
      let creditMessage:string|undefined
      if(reservation){
        await caktoStore().finish(reservation,true,undefined,true)
        reservation=undefined
        try {
          const updated=await caktoStore().status(wallet)
          if(!updated.lifetime&&typeof updated.credits==='number')creditMessage=creditNotice(updated.credits).replace(/\*/g,'')
        }catch{
          console.warn('[criador] Saldo indisponível após finalizar a criação.')
        }
      }
      console.info('[criador] Concluído',{mode,duration,bytes:bytes.length,ms:Date.now()-creationStarted,queueMs:creationStarted-queuedAt})
      respond(200,{generationReceipt,creditMessage,qualityAdjusted,duration:outputDuration,outputs:outputs.map(item=>({
        type:item.type,mime:item.mime,filename:preview?'previa.mp4':item.type==='sticker'?'figuraria.webp':
          item.type==='audio'?'audio-separado.ogg':'video-com-som.mp4',
        bytes:item.bytes.toString('base64'),
      }))})
    } catch(error) {
      if(reservation){
        try{await caktoStore().finish(reservation,false)}
        catch{console.error('Falha ao liberar reserva de crédito Cakto.')}
      }
      if(error instanceof CaktoCreditsError){
        respond(402,{error:error.message})
      }else if(error instanceof CaktoStorageError){
        console.error('Falha ao registrar crédito Cakto.')
        respond(503,{error:'A compra não pôde ser validada agora. Tente novamente.'})
      }else{
        const message=error instanceof Error?error.message:'Não foi possível converter o arquivo.'
        console.warn('[criador] Falhou',{mode,duration,ms:Date.now()-creationStarted,queueMs:creationStarted-queuedAt,error:message})
        respond(400,{error:message})
      }
    }
  }
  if(id&&job){
    pendingCreations.push({job,run})
    void runCreationQueue()
    jobStatus(res,id,job)
  }else{
    await new Promise<void>(resolve=>{
      pendingCreations.push({run:async()=>{
        try{await run()}finally{resolve()}
      }})
      void runCreationQueue()
    })
  }
  return true
}


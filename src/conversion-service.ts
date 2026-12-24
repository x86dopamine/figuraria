import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { convertMedia, type MediaOutput } from './media.ts'

const maxInputBytes=32*1024*1024
const maxResponseBytes=48*1024*1024
const tokenHeader='authorization'
type ConvertArgs=Parameters<typeof convertMedia>
type ConversionOptions=NonNullable<ConvertArgs[8]>

function serviceTokenMatches(req:IncomingMessage){
  const expected=process.env.CONVERSION_SERVICE_TOKEN||''
  const supplied=req.headers[tokenHeader]
  if(expected.length<32||typeof supplied!=='string'||!supplied.startsWith('Bearer '))return false
  const left=Buffer.from(expected),right=Buffer.from(supplied.slice(7))
  return left.length===right.length&&timingSafeEqual(left,right)
}

async function readLimited(req:IncomingMessage,limit:number){
  const chunks:Buffer[]=[]
  let size=0
  for await(const part of req.iterator({destroyOnReturn:false})){
    const chunk=Buffer.isBuffer(part)?part:Buffer.from(part)
    size+=chunk.length
    if(size>limit)throw Error('A mídia excede o limite do serviço de conversão.')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks,size)
}

function reply(res:ServerResponse,status:number,value:unknown){
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'})
  res.end(JSON.stringify(value))
}

export async function conversionServiceRoute(req:IncomingMessage,res:ServerResponse,url:URL,runConversion=convertMedia){
  if(url.pathname!=='/internal/conversion')return false
  if(req.method!=='POST'){reply(res,405,{error:'Método inválido.'});return true}
  if(!serviceTokenMatches(req)){reply(res,404,{error:'Serviço não encontrado.'});return true}
  if(req.headers['content-type']!=='application/octet-stream'){
    reply(res,415,{error:'Formato de envio inválido.'});return true
  }
  let meta:{mime?:unknown,audioMode?:unknown,stickerMode?:unknown,framing?:unknown,
    startSeconds?:unknown,durationSeconds?:unknown,audioLength?:unknown,audioMime?:unknown,
    timeoutMs?:unknown,options?:unknown}
  try{
    const encoded=req.headers['x-figuraria-conversion-meta']
    if(typeof encoded!=='string'||encoded.length>8_192)throw Error()
    meta=JSON.parse(Buffer.from(encoded,'base64url').toString('utf8'))
  }catch{
    reply(res,400,{error:'Parâmetros de conversão inválidos.'});return true
  }
  if(typeof meta.mime!=='string'||!['silent','separate','video'].includes(String(meta.audioMode))||
    !['source','static'].includes(String(meta.stickerMode))||!['contain','cover'].includes(String(meta.framing))||
    !Number.isFinite(meta.startSeconds)||!Number.isFinite(meta.durationSeconds)||
    !Number.isInteger(meta.audioLength)||Number(meta.audioLength)<0||Number(meta.audioLength)>16*1024*1024||
    !Number.isFinite(meta.timeoutMs)||Number(meta.timeoutMs)<1_000||Number(meta.timeoutMs)>240_000||
    !meta.options||typeof meta.options!=='object'){
    reply(res,400,{error:'Parâmetros de conversão inválidos.'});return true
  }
  let body:Buffer
  try{body=await readLimited(req,maxInputBytes)}catch(error){
    reply(res,413,{error:error instanceof Error?error.message:'Envio excede o limite.'});return true
  }
  const audioLength=Number(meta.audioLength)
  if(body.length<=audioLength){reply(res,400,{error:'A mídia enviada está incompleta.'});return true}
  const media=body.subarray(0,body.length-audioLength)
  if(media.length>16*1024*1024){reply(res,413,{error:'A mídia excede 16 MiB.'});return true}
  const externalAudio=audioLength?{bytes:body.subarray(media.length),mime:String(meta.audioMime||'audio/octet-stream')}:undefined
  try{
    const options={...(meta.options as ConversionOptions),deadlineAt:Date.now()+Number(meta.timeoutMs)}
    const outputs=await runConversion(media,meta.mime,String(meta.audioMode) as ConvertArgs[2],
      String(meta.stickerMode) as ConvertArgs[3],String(meta.framing) as ConvertArgs[4],externalAudio,
      Number(meta.startSeconds),Number(meta.durationSeconds),options)
    const payload=JSON.stringify({outputs:outputs.map(item=>({type:item.type,mime:item.mime,
      bytes:item.bytes.toString('base64'),duration:item.duration,qualityAdjusted:item.qualityAdjusted}))})
    if(Buffer.byteLength(payload)>maxResponseBytes){reply(res,502,{error:'A resposta da conversão excede o limite.'});return true}
    res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Content-Length':String(Buffer.byteLength(payload))})
    res.end(payload)
  }catch(error){
    const message=error instanceof Error?error.message:'Não foi possível converter o arquivo.'
    console.warn('[conversor remoto] Falhou',{message})
    reply(res,422,{error:message})
  }
  return true
}

async function readResponse(response:Response){
  if(!response.body)throw Error('O conversor não enviou uma resposta.')
  const reader=response.body.getReader(),chunks:Buffer[]=[]
  let size=0
  try{
    while(true){
      const {done,value}=await reader.read()
      if(done)break
      size+=value.byteLength
      if(size>maxResponseBytes){await reader.cancel();throw Error('Resposta remota excedeu o limite.')}
      chunks.push(Buffer.from(value))
    }
  }finally{reader.releaseLock()}
  return Buffer.concat(chunks,size).toString('utf8')
}

let lastRenderFallbackWarning=0
function fallbackToRender(args:ConvertArgs,reason:string):Promise<MediaOutput[]>{
  const now=Date.now()
  if(now-lastRenderFallbackWarning>60_000){
    lastRenderFallbackWarning=now
    console.warn('[conversor remoto] VPS indisponível; usando o Render como reserva.',reason)
  }
  const fallbackArgs=[...args] as ConvertArgs
  const sourceOptions=(fallbackArgs[8]||{}) as ConversionOptions
  fallbackArgs[8]={...sourceOptions,deadlineAt:Date.now()+90_000}
  return convertMedia(...fallbackArgs)
}

export async function convertMediaRemotely(...args:ConvertArgs):Promise<MediaOutput[]>{
  const endpoint=process.env.REMOTE_CONVERSION_URL?.trim()
  const token=process.env.REMOTE_CONVERSION_TOKEN||''
  if(!endpoint||token.length<32)return fallbackToRender(args,'REMOTE_CONVERSION_URL ou token ausente.')

  let target:URL
  try{target=new URL(endpoint)}catch{return fallbackToRender(args,'URL do conversor inválida.')}
  const loopback=target.hostname==='127.0.0.1'||target.hostname==='localhost'||target.hostname==='::1'
  if((target.protocol!=='https:'&&!(target.protocol==='http:'&&loopback))||target.username||target.password||target.search||target.hash){
    console.error('[conversor remoto] URL rejeitada. Use uma URL HTTPS sem credenciais nem query.')
    return fallbackToRender(args,'URL do conversor não aceita HTTPS.')
  }
  target.pathname='/internal/conversion'

  const [input,mime,audioMode,stickerMode='source',framing='contain',externalAudio,startSeconds=0,durationSeconds=10,sourceOptions={}]=args
  const {onProgress,deadlineAt,...options}=sourceOptions
  const audioLength=externalAudio?.bytes.length||0
  const body=audioLength?Buffer.concat([input,externalAudio!.bytes],input.length+audioLength):input
  onProgress?.('Enviando a mídia ao conversor rápido.')

  let lastFailure='Falha sem detalhes.'
  const deadline=deadlineAt||Date.now()+90_000
  for(let attempt=1;attempt<=2;attempt++){
    const remaining=deadline-Date.now()
    if(remaining<=0){lastFailure='Prazo da conversão esgotado.';break}
    const meta={mime,audioMode,stickerMode,framing,startSeconds,durationSeconds,audioLength,
      audioMime:externalAudio?.mime,timeoutMs:Math.min(240_000,remaining),options}
    let response:Response
    try{
      response=await fetch(target,{method:'POST',headers:{authorization:`Bearer ${token}`,
        'content-type':'application/octet-stream','x-figuraria-conversion-meta':Buffer.from(JSON.stringify(meta)).toString('base64url')},
        body:new Uint8Array(body),signal:AbortSignal.timeout(Math.min(260_000,remaining+15_000))})
    }catch(error){
      lastFailure=error instanceof Error?error.message:'Falha de rede.'
      if(attempt===1){await new Promise(resolve=>setTimeout(resolve,350));continue}
      break
    }

    if(!response.ok){
      const transient=response.status===408||response.status===425||response.status===429||response.status>=500
      if(transient){
        lastFailure=`HTTP ${response.status}`
        if(attempt===1){await new Promise(resolve=>setTimeout(resolve,350));continue}
        break
      }
      let message=`O conversor remoto recusou o arquivo (HTTP ${response.status}).`
      try{
        const payload=JSON.parse(await readResponse(response)) as {error?:unknown}
        if(typeof payload.error==='string')message=payload.error
      }catch{}
      throw Error(message)
    }

    try{
      const payload=JSON.parse(await readResponse(response)) as {
        outputs?:Array<{type?:unknown,mime?:unknown,bytes?:unknown,duration?:unknown,qualityAdjusted?:unknown}>
      }
      if(!Array.isArray(payload.outputs))throw Error('Resposta inválida do conversor remoto.')
      return payload.outputs.map(item=>{
        if(!['sticker','audio','video'].includes(String(item.type))||typeof item.mime!=='string'||
          typeof item.bytes!=='string'||item.bytes.length>maxResponseBytes*2)
          throw Error('Resposta inválida do conversor remoto.')
        return {type:item.type as MediaOutput['type'],mime:item.mime,bytes:Buffer.from(item.bytes,'base64'),
          duration:typeof item.duration==='number'?item.duration:undefined,
          qualityAdjusted:typeof item.qualityAdjusted==='boolean'?item.qualityAdjusted:undefined}
      })
    }catch(error){
      lastFailure=error instanceof Error?error.message:'Resposta inválida do conversor.'
      if(attempt===1){await new Promise(resolve=>setTimeout(resolve,350));continue}
      break
    }
  }
  return fallbackToRender(args,lastFailure)
}


export const convertMediaForSite=convertMediaRemotely

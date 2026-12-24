import {timingSafeEqual} from 'node:crypto'
import type {IncomingMessage,ServerResponse} from 'node:http'
import {claimExpiredGroupMessageExpirations,completeGroupMessageExpiry,retryGroupMessageExpiry,
  type GroupMessageKey} from './group-message-expiry.ts'

const deliveryPath='/internal/group-message-expiry/delete'
const defaultDeliveryUrl='https://figuraria.onrender.com'+deliveryPath
const workerIntervalMs=10_000
const remoteTimeoutMs=30_000
let workerTimer:ReturnType<typeof setInterval>|undefined
let workerRunning=false
let lastWorkerWarning=0

function json(res:ServerResponse,status:number,value:unknown){
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'})
  res.end(JSON.stringify(value))
}
function tokenMatches(req:IncomingMessage){
  const token=process.env.LOCAL_WHATSAPP_ADMIN_SECRET||''
  const authorization=req.headers.authorization
  if(token.length<32||typeof authorization!=='string'||!authorization.startsWith('Bearer '))return false
  const expected=Buffer.from(token),supplied=Buffer.from(authorization.slice(7))
  return expected.length===supplied.length&&timingSafeEqual(expected,supplied)
}
async function readKey(req:IncomingMessage):Promise<GroupMessageKey>{
  const chunks:Buffer[]=[]
  let size=0
  for await(const part of req.iterator({destroyOnReturn:false})){
    const chunk=Buffer.isBuffer(part)?part:Buffer.from(part)
    size+=chunk.length
    if(size>4096)throw Error('Payload muito grande.')
    chunks.push(chunk)
  }
  const value=JSON.parse(Buffer.concat(chunks,size).toString('utf8')) as Partial<GroupMessageKey>
  if(typeof value.remoteJid!=='string'||!value.remoteJid.endsWith('@g.us')||
    typeof value.id!=='string'||!value.id||typeof value.fromMe!=='boolean')
    throw Error('Chave de mensagem inválida.')
  const key:GroupMessageKey={remoteJid:value.remoteJid,id:value.id,fromMe:value.fromMe}
  for(const field of ['participant','participantAlt','remoteJidAlt'] as const)
    if(typeof value[field]==='string')key[field]=value[field]
  return key
}

export async function groupMessageExpiryDeliveryRoute(
  req:IncomingMessage,res:ServerResponse,url:URL,deleteMessage:(key:GroupMessageKey)=>Promise<boolean>,
){
  if(url.pathname!==deliveryPath)return false
  if(req.method!=='POST'){json(res,405,{error:'Método inválido.'});return true}
  if(!tokenMatches(req)){json(res,404,{error:'Rota não encontrada.'});return true}
  try{
    const key=await readKey(req)
    const deleted=await deleteMessage(key)
    if(!deleted){json(res,410,{error:'A mensagem pertence a outro grupo de resgate.'});return true}
    res.writeHead(204,{'Cache-Control':'no-store'})
    res.end()
  }catch(error){
    json(res,503,{error:error instanceof Error?error.message:'Não foi possível enviar a exclusão.'})
  }
  return true
}

function warnWorker(message:string,error?:unknown){
  const now=Date.now()
  if(now-lastWorkerWarning<60_000)return
  lastWorkerWarning=now
  console.warn(message,error instanceof Error?error.message:'')
}

async function processRemoteGroupExpirations(){
  if(workerRunning)return
  workerRunning=true
  try{
    const url=(process.env.GROUP_MESSAGE_EXPIRY_DELIVERY_URL||defaultDeliveryUrl).trim()
    const token=process.env.LOCAL_WHATSAPP_ADMIN_SECRET||''
    if(token.length<32){warnWorker('[resgate grátis VPS] Segredo do despachante ausente ou inválido.');return}
    const jobs=await claimExpiredGroupMessageExpirations(Date.now(),8)
    await Promise.all(jobs.map(async job=>{
      try{
        const response=await fetch(url,{method:'POST',
          headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},
          body:JSON.stringify(job.key),signal:AbortSignal.timeout(remoteTimeoutMs)})
        if(!response.ok&&response.status!==410)throw Error(`Render HTTP ${response.status}`)
        await completeGroupMessageExpiry(job.chatJid,job.messageId)
      }catch(error){
        await retryGroupMessageExpiry(job.chatJid,job.messageId,job.attempts)
        warnWorker('[resgate grátis VPS] O Render não confirmou a exclusão; a tarefa será repetida.',error)
      }
    }))
  }catch(error){
    warnWorker('[resgate grátis VPS] Não foi possível consultar a fila de exclusões.',error)
  }finally{workerRunning=false}
}

export function startRemoteGroupMessageExpiryWorker(){
  if(workerTimer)return
  if(!process.env.DATABASE_URL){
    console.warn('[resgate grátis VPS] Fila remota desativada: DATABASE_URL ausente.')
    return
  }
  workerTimer=setInterval(()=>void processRemoteGroupExpirations(),workerIntervalMs)
  workerTimer.unref?.()
  void processRemoteGroupExpirations()
}

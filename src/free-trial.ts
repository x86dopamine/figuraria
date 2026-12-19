import { randomInt, randomBytes } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { clientAddress } from './client-address.ts'
import { normalizePhoneNumber } from './phone-number.ts'
import { freeTrialCodeHash,freeTrialHash, freeTrialPhoneHash, freeTrialStore } from './free-trial-store.ts'
import { localWhatsApp, localWhatsAppEnabled, WhatsAppRecipientNotFoundError } from './local-whatsapp.ts'

const json=(res:ServerResponse,status:number,data:unknown)=>{
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer'})
  res.end(JSON.stringify(data))
}
const sameOrigin=(req:IncomingMessage)=>{
  try{return Boolean(req.headers.origin&&new URL(req.headers.origin).host===req.headers.host)}catch{return false}
}
async function body(req:IncomingMessage){
  const chunks:Buffer[]=[];let size=0
  for await(const part of req.iterator({destroyOnReturn:false})){
    const chunk=Buffer.from(part);size+=chunk.length
    if(size>4096)throw Error('A solicitação ultrapassou o limite.')
    chunks.push(chunk)
  }
  try{const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(value&&typeof value==='object'&&!Array.isArray(value))return value as Record<string,unknown>}
  catch{}
  throw Error('Confira os dados enviados.')
}
function phoneNumber(value:unknown){return normalizePhoneNumber(value)}
function setTrialCookie(req:IncomingMessage,res:ServerResponse,session:string){
  const secure=process.env.NODE_ENV==='production'||Boolean((req.socket as any).encrypted)||req.headers['x-forwarded-proto']==='https'
  res.setHeader('Set-Cookie',`figuraria_free_trial=${session}; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000${secure?'; Secure':''}`)
}

export async function freeTrialRoute(req:IncomingMessage,res:ServerResponse,url:URL){
  if(!['/api/free-trial/start','/api/free-trial/verify','/api/free-trial/status'].includes(url.pathname))return false
  if(url.pathname==='/api/free-trial/status'&&req.method==='GET')json(res,200,{state:'none',credits:0})
  else json(res,410,{error:'A primeira figurinha grátis foi encerrada. Escolha um plano para continuar.'})
  return true
}

import {setTimeout as wait} from 'node:timers/promises'
import {createHmac} from 'node:crypto'
import {pool} from './db.ts'
import {commandPhoneVariants} from './whatsapp-command-access.ts'

export const automaticReplyDelayMs=5000
let configuredReplyDelayMs=automaticReplyDelayMs
let somOnly=false
export const getSomOnly=()=>somOnly
export function setSomOnly(value:unknown){
  if(typeof value!=='boolean')throw Error('Confira a opção de responder somente ao .som.')
  somOnly=value
}
export async function saveRemoteSomOnly(value:unknown){
  if(typeof value!=='boolean')throw Error('Confira a opção de responder somente ao .som.')
  await pool.query(`INSERT INTO whatsapp_reply_settings(id,delay_seconds,som_only) VALUES(1,$1,$2)
    ON CONFLICT(id) DO UPDATE SET som_only=EXCLUDED.som_only`,[configuredReplyDelayMs/1000,value])
  setSomOnly(value)
}
export const getAutomaticReplyDelayMs=()=>configuredReplyDelayMs
export function setAutomaticReplyDelaySeconds(value:unknown){
  if(typeof value!=='number'||!Number.isInteger(value)||value<0||value>60)
    throw Error('Informe um atraso inteiro de 0 a 60 segundos.')
  configuredReplyDelayMs=value*1000
}
export async function loadRemoteReplyDelay(){
  const result=await pool.query<{delay_seconds:number,som_only:boolean}>("SELECT delay_seconds,som_only FROM whatsapp_reply_settings WHERE id=1")
  if(result.rows[0]){
    setAutomaticReplyDelaySeconds(Number(result.rows[0].delay_seconds))
    setSomOnly(result.rows[0].som_only)
  }
}
export async function saveRemoteReplyDelay(value:unknown){
  if(typeof value!=='number'||!Number.isInteger(value)||value<0||value>60)
    throw Error('Informe um atraso inteiro de 0 a 60 segundos.')
  await pool.query("INSERT INTO whatsapp_reply_settings(id,delay_seconds) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET delay_seconds=EXCLUDED.delay_seconds",[value])
  setAutomaticReplyDelaySeconds(value)
}
export const promotionCooldownMs=24*60*60_000

export const isPromotionNotice=(text:string)=>text.startsWith('🎉 Sua figurinha grátis foi entregue!')||
  text.startsWith('🎁 Seu crédito grátis já foi usado.')

export async function delayAutomaticReply(){await wait(getAutomaticReplyDelayMs())}

// Store only a digest. Reserve before sending so restarts and concurrent events
// cannot repeat a promotion whose delivery may already have succeeded.
export async function claimPromotionNotice(recipient:string){
  const variants=commandPhoneVariants(recipient)
  const canonical=variants.find(value=>value.startsWith('55')&&value.length===13)||variants[0]||recipient
  const secret=process.env.LOCAL_WHATSAPP_ADMIN_SECRET||process.env.CAKTO_DELIVERY_ENCRYPTION_KEY||
    (process.env.NODE_ENV==='production'?'':'figuraria-local-notices')
  if(!secret) return false
  const key=createHmac('sha256',secret).update('figuraria:promotion:v1:'+canonical).digest('hex')
  const now=Date.now()
  if(process.env.LOCAL_WHATSAPP_REMOTE_ADMIN!=='true'){
    const previous=localNotices.get(key)
    if(previous!==undefined&&now-previous<promotionCooldownMs)return false
    if(localNotices.size>=2000)for(const [k,time] of localNotices)if(now-time>=promotionCooldownMs)localNotices.delete(k)
    if(localNotices.size>=2000)return false
    localNotices.set(key,now);return true
  }
  const result=await pool.query(`INSERT INTO whatsapp_notice_cooldowns(notice_key,sent_at) VALUES($1,$2)
    ON CONFLICT(notice_key) DO UPDATE SET sent_at=EXCLUDED.sent_at
    WHERE whatsapp_notice_cooldowns.sent_at <= $3 RETURNING notice_key`,[key,now,now-promotionCooldownMs])
  return Boolean(result.rowCount)
}
const localNotices=new Map<string,number>()

export class AutomaticTextDedup {
  private recent=new Map<string,number>()
  claim(jid:string,text:string,now=Date.now()){
    const key=jid+'\0'+text
    const previous=this.recent.get(key)
    if(previous!==undefined&&now-previous<10_000)return false
    if(this.recent.size>=2000){
      for(const [k,time] of this.recent)if(now-time>=10_000)this.recent.delete(k)
      if(this.recent.size>=2000)return true
    }
    this.recent.set(key,now);return true
  }
  release(jid:string,text:string){this.recent.delete(jid+'\0'+text)}
}


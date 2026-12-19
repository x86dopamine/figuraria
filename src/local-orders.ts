import { DatabaseSync } from 'node:sqlite'
import { createHash, randomBytes } from 'node:crypto'

export type OrderFile={type:'sticker'|'audio'|'video',mime:string,bytes:Buffer}
export type MessageRef={key:{id:string,remoteJid:string,remoteJidAlt?:string,fromMe?:boolean,participant?:string},messageTimestamp:number}
export type Order={hash:string,state:string,created:number,expires:number,sticker:Uint8Array|null,audio:Uint8Array|null,trial_reservation:string|null,
  requester:string|null,inbound:string|null,inbound_time:number|null,outbound:string|null,outbound_time:number|null,
  personal:number,duration:number,error:string|null}
export const localCode=(value:string)=>{
  const code=value.trim().toUpperCase()
  return /^FIG-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/.test(code)||/^[A-HJ-NP-Z0-9]{3}-[A-HJ-NP-Z0-9]{3}$/.test(code)?code:null
}
const isFreeLocalCode=(code:string)=>/^[A-HJ-NP-Z0-9]{3}-[A-HJ-NP-Z0-9]{3}$/.test(code)
const hashCode=(code:string)=>createHash('sha256').update(code).digest('hex')

export class LocalOrders {
  db:DatabaseSync
  readonly now:()=>number
  constructor(file:string,now=()=>Date.now()) {
    this.now=now
    this.db=new DatabaseSync(file)
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS orders(hash TEXT PRIMARY KEY,state TEXT NOT NULL,created INTEGER NOT NULL,
        expires INTEGER NOT NULL,sticker BLOB,audio BLOB,requester TEXT,inbound TEXT,inbound_time INTEGER,
        outbound TEXT UNIQUE,outbound_time INTEGER,personal INTEGER NOT NULL DEFAULT 0,duration REAL NOT NULL,error TEXT,trial_reservation TEXT);
      CREATE INDEX IF NOT EXISTS orders_requester ON orders(requester);`)
    const orderColumns=new Set(this.db.prepare('PRAGMA table_info(orders)').all().map((x:any)=>x.name))
    if(!orderColumns.has('trial_reservation'))this.db.exec('ALTER TABLE orders ADD COLUMN trial_reservation TEXT')
    this.db.exec('CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL)')
    this.db.exec("CREATE TABLE IF NOT EXISTS whatsapp_command_phones(phone TEXT PRIMARY KEY,created INTEGER NOT NULL)")
    this.db.prepare("INSERT OR IGNORE INTO whatsapp_command_phones(phone,created) VALUES('5584921769767',?)").run(this.now())
    this.db.exec(`CREATE TABLE IF NOT EXISTS order_notices(event_hash TEXT PRIMARY KEY,requester TEXT NOT NULL,
      outbound TEXT NOT NULL UNIQUE,created INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS order_notices_requester ON order_notices(requester,created);`)
    // No automatic resend after a process interruption, including an uncertain server acknowledgement.
    this.db.prepare("UPDATE orders SET state='interrupted',sticker=NULL,audio=NULL,error='Processo interrompido; envio e arquivamento não repetidos.' WHERE state IN ('preparing','attempted','waiting','uncertain','delivered')").run()
    this.purge()
  }
  purge(){
    const now=this.now()
    this.db.prepare('UPDATE orders SET sticker=NULL,audio=NULL WHERE expires<?').run(now)
    this.db.prepare("UPDATE orders SET state='expired' WHERE state='pending' AND expires<?").run(now)
    this.db.prepare('DELETE FROM orders WHERE created<?').run(now-86400_000)
    this.db.prepare('DELETE FROM order_notices WHERE created<?').run(now-86400_000)
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  }
  create(outputs:OrderFile[],duration=5){
    this.purge()
    const count=this.db.prepare("SELECT count(*) AS count,coalesce(sum(length(sticker)+coalesce(length(audio),0)),0) AS bytes FROM orders WHERE state='pending'").get()!
    const sticker=outputs.find(x=>x.type==='sticker')?.bytes
    const audio=outputs.find(x=>x.type==='audio')?.bytes??null
    if(!sticker)throw Error('Crie a figurinha antes de preparar a entrega.')
    if(Number(count.count)>=50||Number(count.bytes)+sticker.length+(audio?.length??0)>64*1024*1024)
      throw Error('Há muitos pedidos aguardando. Tente novamente em alguns minutos.')
    const alphabet='ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
    const raw=Array.from(randomBytes(8),n=>alphabet[n%32]).join('')
    const code=`FIG-${raw.slice(0,4)}-${raw.slice(4)}`
    this.db.prepare("INSERT INTO orders(hash,state,created,expires,sticker,audio,duration) VALUES(?,'pending',?,?,?,?,?)")
      .run(hashCode(code),this.now(),this.now()+600_000,sticker,audio,Math.max(1,Math.min(20,Number(duration)||5)))
    return code
  }
  createFree(outputs:OrderFile[],duration:number,code:string,reservationId:string){
    this.purge()
    if(!/^[A-HJ-NP-Z0-9]{3}-[A-HJ-NP-Z0-9]{3}$/.test(code)||!reservationId)throw Error('Código grátis inválido.')
    const count=this.db.prepare("SELECT count(*) AS count,coalesce(sum(length(sticker)+coalesce(length(audio),0)),0) AS bytes FROM orders WHERE state='pending'").get()!
    const sticker=outputs.find(x=>x.type==='sticker')?.bytes
    const audio=outputs.find(x=>x.type==='audio')?.bytes??null
    if(!sticker)throw Error('Crie a figurinha antes de preparar a entrega.')
    if(Number(count.count)>=50||Number(count.bytes)+sticker.length+(audio?.length??0)>64*1024*1024)throw Error('Há muitos pedidos aguardando. Tente novamente em alguns minutos.')
    this.db.prepare("INSERT INTO orders(hash,state,created,expires,sticker,audio,duration,trial_reservation) VALUES(?,'pending',?,?,?,?,?,?)")
      .run(hashCode(code),this.now(),this.now()+600_000,sticker,audio,Math.max(1,Math.min(20,Number(duration)||5)),reservationId)
    return code
  }
  recoverFreeDeliveryCode(reservationId:string,code:string){
    if(!/^[A-HJ-NP-Z0-9]{3}-[A-HJ-NP-Z0-9]{3}$/.test(code)||!reservationId)return false
    const nextHash=hashCode(code)
    const current=this.db.prepare("SELECT hash,state FROM orders WHERE trial_reservation=?").get(reservationId) as {hash:string,state:string}|undefined
    if(!current)return false
    if(current.hash===nextHash)return true
    if(current.state!=='pending')return false
    return this.db.prepare("UPDATE orders SET hash=? WHERE hash=? AND trial_reservation=? AND state='pending'")
      .run(nextHash,current.hash,reservationId).changes>0
  }
  hasFreeDeliveryOrder(reservationId:string){return Boolean(this.db.prepare('SELECT 1 FROM orders WHERE trial_reservation=? AND sticker IS NOT NULL LIMIT 1').get(reservationId))}
  find(code:string){return this.db.prepare('SELECT * FROM orders WHERE hash=?').get(hashCode(code)) as unknown as Order|undefined}
  publicStatus(code:string){
    const order=this.db.prepare('SELECT state,expires FROM orders WHERE hash=?').get(hashCode(code))
    if(!order)return {state:'unavailable'}
    if(['delivered','kept','archived','archive_failed'].includes(String(order.state)))return {state:'redeemed'}
    if(['preparing','attempted','waiting','uncertain'].includes(String(order.state)))return {state:'processing'}
    if(order.state==='expired')return {state:'expired'}
    if(order.state==='pending')return {state:Number(order.expires)<=this.now()?'expired':'pending'}
    return {state:'unavailable'}
  }
  byId(id:string){return this.db.prepare('SELECT * FROM orders WHERE outbound=?').get(id) as unknown as Order|undefined}
  isServiceMessage(id:string){return Boolean(this.byId(id)||this.db.prepare('SELECT 1 FROM order_notices WHERE outbound=?').get(id))}
  recordNotice(jid:string,ref:MessageRef,id:string){
    // Reserve before relay: a replay, restart, or uncertain send must never send the notice twice.
    const event=hashCode(jid+'\0'+ref.key.id)
    return this.db.prepare('INSERT OR IGNORE INTO order_notices(event_hash,requester,outbound,created) VALUES(?,?,?,?)')
      .run(event,jid,id,this.now()).changes>0
  }
  claim(code:string,jid:string,ref:MessageRef){
    return this.db.prepare(`UPDATE orders SET state='preparing',requester=?,inbound=?,inbound_time=?
      WHERE hash=? AND state='pending' AND expires>? RETURNING *`)
      .get(jid,JSON.stringify(ref.key),ref.messageTimestamp,hashCode(code),this.now()) as unknown as Order|undefined
  }
  releaseClaim(order:Order){
    return this.db.prepare("UPDATE orders SET state='pending',requester=NULL,inbound=NULL,inbound_time=NULL,personal=0 WHERE hash=? AND state='preparing'")
      .run(order.hash).changes>0
  }
  attempted(order:Order,id:string,time:number){
    this.db.prepare("UPDATE orders SET state='attempted',outbound=?,outbound_time=? WHERE hash=?").run(id,time,order.hash)
  }
  waiting(order:Order){this.db.prepare("UPDATE orders SET state='waiting',sticker=NULL,audio=NULL WHERE hash=? AND state='attempted'").run(order.hash)}
  delivered(order:Order){this.db.prepare("UPDATE orders SET state='delivered',sticker=NULL,audio=NULL WHERE hash=?").run(order.hash)}
  state(order:Order,state:string,error:string|null=null){
    this.db.prepare('UPDATE orders SET state=?,error=?,sticker=NULL,audio=NULL WHERE hash=?').run(state,error,order.hash)
  }
  personalActivity(jid:string,time:number){
    this.db.prepare("UPDATE orders SET personal=1 WHERE requester=? AND inbound_time<=? AND state IN ('preparing','attempted','waiting','delivered')").run(jid,time)
  }
  recent(jid:string){return Number(this.db.prepare(`SELECT (SELECT count(*) FROM orders WHERE requester=? AND outbound_time>?)
    +(SELECT count(*) FROM order_notices WHERE requester=? AND created>?) AS n`).get(jid,this.now()-300_000,jid,this.now()-300_000)?.n??0)}
  today(){return Number(this.db.prepare(`SELECT (SELECT count(*) FROM orders WHERE outbound_time>?)
    +(SELECT count(*) FROM order_notices WHERE created>?) AS n`).get(this.now()-86400_000,this.now()-86400_000)?.n??0)}
  otherOpen(jid:string,hash:string){return Boolean(this.db.prepare("SELECT 1 FROM orders WHERE requester=? AND hash<>? AND state IN ('preparing','attempted','waiting','uncertain') LIMIT 1").get(jid,hash))}
  lastDelivered(jid:string){return this.db.prepare("SELECT outbound,outbound_time FROM orders WHERE requester=? AND state IN ('delivered','kept','archived','archive_failed') ORDER BY outbound_time DESC,rowid DESC LIMIT 1").get(jid) as {outbound:string,outbound_time:number}|undefined}
  settings(){
    const row=this.db.prepare("SELECT value FROM settings WHERE key='operator'").get()
    if(!row)return undefined
    try{const value=JSON.parse(String(row.value));return typeof value.paused==='boolean'&&typeof value.archive==='boolean'?value as {paused:boolean,archive:boolean}:undefined}catch{return undefined}
  }
  setSettings(paused:boolean,archive:boolean){this.db.prepare("INSERT INTO settings(key,value) VALUES('operator',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify({paused,archive}))}
  commandPhones(){return this.db.prepare('SELECT phone FROM whatsapp_command_phones ORDER BY phone').all().map((row:any)=>String(row.phone))}
  setCommandPhones(value:unknown){
    if(!Array.isArray(value)||!value.length||value.length>20||value.some(phone=>typeof phone!=='string'))throw Error('Informe de 1 a 20 números autorizados.')
    const phones=[...new Set((value as string[]).map(phone=>phone.replace(/\D/g,'')))].sort()
    if(phones.some(phone=>!/^[1-9]\d{7,14}$/.test(phone)))throw Error('Confira os números: use DDI, DDD e telefone, somente dígitos.')
    this.db.exec('BEGIN IMMEDIATE')
    try{
      this.db.prepare('DELETE FROM whatsapp_command_phones').run()
      for(const phone of phones)this.db.prepare('INSERT INTO whatsapp_command_phones(phone,created) VALUES(?,?)').run(phone,this.now())
      this.db.exec('COMMIT');return phones
    }catch(error){this.db.exec('ROLLBACK');throw error}
  }
  list(){
    // Metadata only: never return media, codes, auth keys, or personal message contents to the dashboard.
    return this.db.prepare('SELECT state,created,requester,error FROM orders ORDER BY created DESC LIMIT 30').all()
      .map(row=>({...row,requester:typeof row.requester==='string'?row.requester.split('@')[0].replace(/.(?=.{4})/g,'•'):null}))
  }
  close(){this.db.close()}
}

export type LocalTransport={
  prepare(order:Order):Promise<unknown>,
  relay(jid:string,content:unknown,id:string):Promise<void>,
  archive(jid:string,refs:MessageRef[]):Promise<void>,
  messageId():string,
  publishRedeemedSticker?(order:Order):Promise<void>,
  authorizeFree?(order:Order,jid:string,ref:MessageRef):Promise<'authorized'|'denied'|'unavailable'>,
  recoverFree?(code:string,jid:string,ref:MessageRef):Promise<'recovered'|'missing-media'|'unavailable'>,
  completeFree?(order:Order):Promise<boolean>,
  releaseFree?(order:Order):Promise<boolean>,
  afterFreeRedemption?(order:Order):Promise<void>,
  freeOfferText?():Promise<string>,
  allowFreeOffer?(jid:string,alternate?:string):Promise<boolean>,
}
export type LocalPolicy={archive:boolean,perFiveMinutes:number,daily:number,minIntervalMs:number,excluded:Set<string>}
export const defaultPolicy:LocalPolicy={archive:true,perFiveMinutes:10,daily:200,minIntervalMs:1200,excluded:new Set()}

export class LocalOrderFlow {
  private tail:Promise<unknown>=Promise.resolve()
  private lastSend=0
  private queued=0
  private recentPersonal=new Map<string,number>()
  private latestInbound=new Map<string,MessageRef>()
  readonly orders:LocalOrders
  readonly io:LocalTransport
  readonly policy:LocalPolicy
  private wait:(ms:number)=>Promise<void>
  constructor(orders:LocalOrders,io:LocalTransport,policy:LocalPolicy={...defaultPolicy,excluded:new Set()},
    wait=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms))){
    this.orders=orders;this.io=io;this.policy=policy;this.wait=wait
  }
  private serial<T>(fn:()=>Promise<T>):Promise<T>{
    const next=this.tail.then(fn,fn);this.tail=next.catch(()=>{});return next
  }
  activity(jid:string,time:number){
    if(!/^\d+(?::\d+)?@(?:s\.whatsapp\.net|lid)$/.test(jid)||!Number.isFinite(time)
      ||time*1000<this.orders.now()-600_000||time*1000>this.orders.now()+300_000)return
    if(this.recentPersonal.size>=1000)this.recentPersonal.delete(this.recentPersonal.keys().next().value!)
    this.recentPersonal.set(jid,time);this.orders.personalActivity(jid,time)
  }
  incoming(jid:string,text:string,ref:MessageRef){
    if(!/^\d+(?::\d+)?@(?:s\.whatsapp\.net|lid)$/.test(jid)||!ref.key.id||ref.key.remoteJid!==jid)return Promise.resolve(false)
    const time=Number(ref.messageTimestamp)*1000
    if(!Number.isFinite(time)||time<this.orders.now()-600_000||time>this.orders.now()+300_000)return Promise.resolve(false)
    const previous=this.latestInbound.get(jid)
    if(!previous||ref.messageTimestamp>=previous.messageTimestamp){
      if(this.latestInbound.size>=1000)this.latestInbound.delete(this.latestInbound.keys().next().value!)
      this.latestInbound.set(jid,ref)
    }
    const code=localCode(text)
    if(!code){this.activity(jid,ref.messageTimestamp);return Promise.resolve(false)}
    if(!this.orders.find(code)&&!isFreeLocalCode(code)){
      this.activity(jid,ref.messageTimestamp);return Promise.resolve(false)
    }
    if(this.queued>=20)return Promise.resolve(false)
    this.queued++
    return this.serial(async()=>{
      try {
        let current=this.orders.find(code!)
        if(!current&&isFreeLocalCode(code!)){
          let recovery:'recovered'|'missing-media'|'unavailable'='unavailable'
          try{recovery=await this.io.recoverFree?.(code!,jid,ref)??'unavailable'}catch{}
          if(recovery==='missing-media')return await this.replyFreeRetry(jid,ref)
          if(recovery!=='recovered')return false
          current=this.orders.find(code!)
        }
        if(!current)return false
        if(current.state!=='pending')return await this.replyUsed(current,jid,ref)
        if(current.expires<=this.orders.now())return false
        if(this.orders.recent(jid)>=this.policy.perFiveMinutes||this.orders.today()>=this.policy.daily)return false
        const order=this.orders.claim(code!,jid,ref)
        if(!order)return false
        if(current.trial_reservation){
          if(!this.io.authorizeFree){this.orders.releaseClaim(order);return false}
          let authorization:'authorized'|'denied'|'unavailable'
          try{authorization=await this.io.authorizeFree(order,jid,ref)}catch{authorization='unavailable'}
          if(authorization==='denied'){this.orders.releaseClaim(order);return await this.replyFreeDenied(jid,ref)}
          if(authorization!=='authorized'){this.orders.releaseClaim(order);return false}
        }
        if((this.recentPersonal.get(jid)??0)>=ref.messageTimestamp)this.orders.personalActivity(jid,ref.messageTimestamp)
        try {
          const content=await this.io.prepare(order)
          const delay=this.policy.minIntervalMs-(this.orders.now()-this.lastSend)
          if(delay>0)await this.wait(delay)
          // All sends follow a fresh, valid customer request. Record the attempt durably before relaying.
          const id=this.io.messageId(),time=this.orders.now()
          this.orders.attempted(order,id,time);this.lastSend=time
          await this.io.relay(jid,content,id)
          this.orders.waiting(order)
          return true
        }catch{
          const current=this.orders.find(code!)!
          const uncertain=current.state==='attempted'
          this.orders.state(order,uncertain?'uncertain':'failed',
            uncertain?'Entrega incerta. Não reenviado automaticamente.':'Falha ao preparar a entrega. Não arquivado.')
          if(!uncertain&&order.trial_reservation)try{await this.io.releaseFree?.(order)}catch{}
          return false
        }
      }finally{this.queued--}
    })
  }
  private async replyUsed(order:Order,jid:string,ref:MessageRef){
    if(order.state==='expired')return false
    if(order.requester===jid&&order.inbound&&JSON.parse(order.inbound).id===ref.key.id)return false
    if(this.orders.recent(jid)>=this.policy.perFiveMinutes||this.orders.today()>=this.policy.daily)return false
    const delivered=['delivered','kept','archived','archive_failed'].includes(order.state)
    const processing=['preparing','attempted','waiting','uncertain'].includes(order.state)
    const allowOffer=order.trial_reservation&&delivered?await this.io.allowFreeOffer?.(jid,ref.key.remoteJidAlt)??true:false
    const text=order.trial_reservation&&delivered?(allowOffer?(await this.io.freeOfferText?.()||'Seu crédito grátis já foi usado.'):'Este código já foi resgatado. Crie uma nova figurinha para continuar.')
      :delivered?'Figurinha já resgatada. Este código é de uso único. Para fazer outra, crie uma nova figurinha no site.'
      :processing?'Este código já está em uso. Aguarde a entrega e confira sua conversa. Cada código é de uso único.'
      :'Este código já foi utilizado e não pode ser reenviado. Confira sua conversa antes de criar outra figurinha no site.'
    const id=this.io.messageId()
    if(!this.orders.recordNotice(jid,ref,id))return false
    const delay=this.policy.minIntervalMs-(this.orders.now()-this.lastSend)
    if(delay>0)await this.wait(delay)
    this.lastSend=this.orders.now()
    try{await this.io.relay(jid,{extendedTextMessage:{text}},id);return true}catch{return false}
  }
  private async replyFreeDenied(jid:string,ref:MessageRef){
    if(this.orders.recent(jid)>=this.policy.perFiveMinutes||this.orders.today()>=this.policy.daily)return false
    const id=this.io.messageId()
    if(!this.orders.recordNotice(jid,ref,id))return false
    const delay=this.policy.minIntervalMs-(this.orders.now()-this.lastSend)
    if(delay>0)await this.wait(delay)
    this.lastSend=this.orders.now()
    try{await this.io.relay(jid,{extendedTextMessage:{text:'Não consegui vincular este código à conversa. No site, toque em “Reconfirmar número”, confirme o mesmo WhatsApp e envie novamente o código salvo.'}},id);return true}catch{return false}
  }
  private async replyFreeRetry(jid:string,ref:MessageRef){
    if(this.orders.recent(jid)>=this.policy.perFiveMinutes||this.orders.today()>=this.policy.daily)return false
    const id=this.io.messageId()
    if(!this.orders.recordNotice(jid,ref,id))return false
    const delay=this.policy.minIntervalMs-(this.orders.now()-this.lastSend)
    if(delay>0)await this.wait(delay)
    this.lastSend=this.orders.now()
    try{await this.io.relay(jid,{extendedTextMessage:{text:'Não consegui recuperar a mídia dessa criação. Seu crédito grátis foi preservado; crie novamente no site e envie o novo código nesta conversa.'}},id);return true}catch{return false}
  }
  receipt(id:string,status:number){return this.serial(async()=>{
    const order=this.orders.byId(id)
    if(!order||!['waiting','uncertain','attempted'].includes(order.state))return false
    if(status===0){
      if(order.trial_reservation)try{await this.io.releaseFree?.(order)}catch{}
      this.orders.state(order,'failed','O WhatsApp informou falha no envio.');return false
    }
    if(![3,4,5].includes(status))return false // server ACK alone is not a delivery confirmation
    if(order.trial_reservation&&(!this.io.completeFree||!(await this.io.completeFree(order))))
      throw Error('Entrega confirmada, mas o crédito grátis ainda não foi atualizado.')
    this.orders.delivered(order)
    if(order.trial_reservation)try{await this.io.afterFreeRedemption?.(order)}
    catch{console.error('Figurinha grátis entregue, mas a mensagem de oferta não foi enviada.')}
    try{await this.io.publishRedeemedSticker?.(order)}
    catch{console.error('Figurinha enviada no privado, mas não entrou na fila do Canal.')}
    if(!this.policy.archive){this.orders.state(order,'kept');return true}
    const inboundKey=JSON.parse(order.inbound!) as MessageRef['key']
    const alternatePhone=inboundKey.remoteJidAlt?.endsWith('@s.whatsapp.net')?inboundKey.remoteJidAlt.split('@')[0].split(':')[0]:''
    if(order.personal||this.policy.excluded.has(order.requester!.split('@')[0])||(alternatePhone&&this.policy.excluded.has(alternatePhone))){
      this.orders.state(order,'kept','Conversa preservada: contato excluído ou nova mensagem pessoal.');return true
    }
    if(this.orders.otherOpen(order.requester!,order.hash)){
      this.orders.state(order,'kept','Outro pedido da conversa ainda aguarda confirmação.');return true
    }
    const received:MessageRef=this.latestInbound.get(order.requester!)??{key:inboundKey,messageTimestamp:order.inbound_time!}
    const latest=this.orders.lastDelivered(order.requester!)!
    const sent:MessageRef={key:{id:latest.outbound,remoteJid:order.requester!,fromMe:true},messageTimestamp:Math.floor(latest.outbound_time/1000)}
    const range=sent.messageTimestamp>=received.messageTimestamp?[sent,received]:[received]
    try {
      // Latest outbound first; last entry is the latest inbound, as required by the app-state patch.
      await this.io.archive(order.requester!,range);this.orders.state(order,'archived');return true
    }catch{this.orders.state(order,'archive_failed','Figurinha entregue, mas arquivamento não confirmado.');return false}
  })}
}


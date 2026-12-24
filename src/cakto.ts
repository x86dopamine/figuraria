import {createCipheriv,createDecipheriv,createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {mkdirSync} from 'node:fs'
import type {IncomingMessage,ServerResponse} from 'node:http'
import {catalog} from './catalog.ts'
import {clientAddress} from './client-address.ts'
import {pool,transaction} from './db.ts'
import {commandPhoneHash,commandPhoneHashVariants} from './whatsapp-command-access.ts'
import {recordReferral,referralCodeFromRequest} from './referrals.ts'
import {animatedStickerMaxBytes} from './media.ts'

const hash=(value:string)=>createHash('sha256').update(value).digest('hex')
const channelAutomationWallet=hash('figuraria:channel-automation')
const token=()=>randomBytes(32).toString('hex')
const permanentTestExpiry=Number.MAX_SAFE_INTEGER
const same=(a:string,b:string)=>{const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y)}
type DeliveryPayload={code:string,plan:string,test:boolean,phone?:string,email?:string,notice?:string,groupNotice?:string}
type DeliveryChannel='whatsapp'|'email'
type WhatsAppDeliveryRoutes={private:boolean,group:boolean}
type WhatsAppFollowUp={phone:string,plan:string,notice:string}
export type ChannelPostRequest={wallet:string,receiptId:string,outputs:{type:string,bytes:Buffer}[]}
export type ChannelAutomationRequest={source:'channel-promo'|'whatsapp-redemption'|'channel-mirror',eventId:string,text?:string,sticker?:Buffer,audio?:Buffer,duration?:number}
export type ChannelPostJob={id:string,sticker:Buffer|null,audio:Buffer|null,audioDuration:number,text:string|null,messageId:string}
export type ChannelStickerRecord={ordinal:number,promotionQueued:boolean,duplicate:boolean}
function channelAutomationContent(request:ChannelAutomationRequest){
  if(!request.eventId||request.eventId.length>512)throw new CaktoCreditsError('Evento de Canal inválido.')
  const generationReceipt=`automation:${request.source}:${hash(request.eventId)}`
  const sticker=request.source!=='channel-promo'&&request.sticker?Buffer.from(request.sticker):null
  const stickerLimit=request.source==='channel-mirror'?16*1024*1024:
    (sticker?.includes(Buffer.from('ANMF'))?animatedStickerMaxBytes:100_000)
  const audio=request.source==='channel-mirror'&&request.audio?Buffer.from(request.audio):null
  const audioDuration=request.source==='channel-mirror'&&Number.isFinite(request.duration)?Math.max(0,Math.min(600,Math.round(Number(request.duration)))):0
  const text=request.source==='channel-promo'&&typeof request.text==='string'?request.text.trim():null
  if(request.source!=='channel-promo'&&(!sticker||sticker.length<1||sticker.length>stickerLimit))
    throw new CaktoCreditsError('A figurinha ultrapassa o limite do Canal.')
  if(audio&&(!audio.length||audio.length>1_000_000))
    throw new CaktoCreditsError('O áudio da figurinha ultrapassa o limite de 1 MB do WhatsApp.')
  if(request.source==='channel-mirror'&&!audio)
    throw new CaktoCreditsError('A figurinha do Canal precisa manter o áudio original.')
  if(request.source==='channel-mirror'&&
    (!Number.isFinite(request.duration)||Number(request.duration)<1||Number(request.duration)>10))
    throw new CaktoCreditsError('O áudio da figurinha precisa ter entre 1 e 10 segundos para tocar no WhatsApp.')
  if(request.source==='channel-promo'&&(!text||text.length>4000))
    throw new CaktoCreditsError('Texto de divulgação inválido para o Canal.')
  return {generationReceipt,sticker,audio,audioDuration,text}
}
  export type ChannelPostSummary={queued:number,attempted:number,published:number,uncertain:number,interrupted:number,lastError?:string}
export const isChannelOwnerWallet=(raw:string)=>/^[a-f0-9]{64}$/.test(raw)&&
  Boolean(process.env.FIGURARIA_CHANNEL_OWNER_WALLET_HASH)&&hash(raw)===process.env.FIGURARIA_CHANNEL_OWNER_WALLET_HASH
const deliveryKey=()=>{
  const secret=process.env.CAKTO_DELIVERY_ENCRYPTION_KEY||process.env.LOCAL_WHATSAPP_ADMIN_SECRET||
    (process.env.NODE_ENV==='production'?'':'figuraria-local-development-delivery-key')
  if(!secret)throw Error('Configure uma chave de criptografia de entrega no ambiente do serviço.')
  return createHash('sha256').update('figuraria:cakto-delivery:v1:').update(secret).digest()
}
export function encryptDelivery(value:unknown,context:string){
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',deliveryKey(),iv)
  cipher.setAAD(Buffer.from(context))
  const encrypted=Buffer.concat([cipher.update(JSON.stringify(value)),cipher.final()])
  return [iv.toString('base64url'),cipher.getAuthTag().toString('base64url'),encrypted.toString('base64url')].join('.')
}
export function decryptDelivery<T>(value:string,context:string):T{
  const [iv,tag,ciphertext]=value.split('.')
  const decipher=createDecipheriv('aes-256-gcm',deliveryKey(),Buffer.from(iv,'base64url'))
  decipher.setAAD(Buffer.from(context));decipher.setAuthTag(Buffer.from(tag,'base64url'))
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(ciphertext,'base64url')),decipher.final()]).toString('utf8')) as T
}
const validEmail=(value:unknown):value is string=>typeof value==='string'&&value.length<=254&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
const normalizedPhone=(value:unknown)=>{
  if(typeof value!=='string')return ''
  const digits=value.replace(/\D/g,'')
  return /^[1-9]\d{7,14}$/.test(digits)?digits:''
}
const contactPayload=(code:string,plan:string,test:boolean,contacts:any):DeliveryPayload=>({code,plan,test,
  ...(normalizedPhone(contacts?.phone)?{phone:normalizedPhone(contacts.phone)}:{}),
  ...(validEmail(contacts?.email)?{email:contacts.email.trim().toLowerCase()}:{}),
})
const directCheckout=(callback:unknown)=>callback===undefined||callback===null||callback===''
const directPlan=(plan:string)=>plan==='pack_10'||plan==='vip_lifetime'
const channelPayload=(payload:DeliveryPayload,channel:DeliveryChannel)=>channel==='email'
  ?{code:payload.code,plan:payload.plan,test:payload.test,email:payload.email}
  :{code:payload.code,plan:payload.plan,test:payload.test,phone:payload.phone,notice:payload.notice}
const planName=(plan:string)=>plan==='pack_10'?'Pacote 10':plan==='pack_15'?'Pacote 15':plan==='vip_upgrade'?'Upgrade para VIP vitalício':'VIP vitalício'
const packageCredits=(plan:string)=>plan==='pack_15'?15:plan==='pack_10'?10:plan==='invite_credit'?1:0
export const creditNotice=(remaining:number)=>`🎟️ Restam *${remaining} ${remaining===1?'figurinha':'figurinhas'}* no seu pacote.${remaining===0?' Seus créditos acabaram.':''}`
export class CaktoCreditsError extends Error{
  constructor(message:string){super(message);this.name='CaktoCreditsError'}
}
export class CaktoStorageError extends Error{
  constructor(){super('O armazenamento do checkout está temporariamente indisponível.');this.name='CaktoStorageError'}
}
export function caktoOffers(){return catalog.plans.map(plan=>{
  const id=process.env[plan.lifetime?'CAKTO_VIP_OFFER_ID':'CAKTO_PACK_OFFER_ID']||''
  return {...plan,offerId:id,url:id&&/^[a-zA-Z0-9_-]{3,100}$/.test(id)?`https://pay.cakto.com.br/${id}`:''}
})}
export function caktoUpgradeOffer(){
  const offerId=process.env.CAKTO_UPGRADE_OFFER_ID||''
  return {id:'vip_upgrade',name:'Upgrade para VIP vitalício',priceCents:1101,offerPriceCents:1002,
    lifetime:true,offerId,url:offerId&&/^[a-zA-Z0-9_-]{3,100}$/.test(offerId)?`https://pay.cakto.com.br/${offerId}`:''}
}
const storageDriver=()=>process.env.CAKTO_STORAGE_DRIVER||(process.env.CAKTO_DATABASE_PATH?'sqlite':process.env.NODE_ENV==='production'||process.env.DATABASE_URL?'postgres':'sqlite')
const storageReady=()=>storageDriver()==='postgres'?Boolean(process.env.DATABASE_URL):storageDriver()==='sqlite'&&process.env.NODE_ENV!=='production'
export const caktoReady=()=>{const offers=caktoOffers().filter(x=>x.available);return Boolean(storageReady()&&process.env.CAKTO_ENABLED==='true'&&process.env.CAKTO_WEBHOOK_SECRET&&offers.length&&offers.every(x=>x.url)&&new Set(offers.map(x=>x.offerId)).size===offers.length)}
export const caktoUpgradeReady=()=>Boolean(catalog.checkout.upgradeEnabled&&caktoReady()&&caktoUpgradeOffer().url)
const moneyMatches=(value:unknown,cents:number)=>typeof value==='number'&&Number.isFinite(value)&&Math.round(value*100)===cents
const matchesPlanPrice=(plan:{offerPriceCents:number,priceCents:number,previousOfferPriceCents?:readonly number[]},data:any)=>{
  const matchedPrice=[plan.offerPriceCents,...(plan.previousOfferPriceCents||[])].find(cents=>moneyMatches(data.baseAmount,cents)&&moneyMatches(data.offer?.price,cents))
  if(matchedPrice===undefined)return false
  const installment=data.smart_installment
  if(installment&&typeof installment==='object')return typeof data.amount==='number'&&Number.isFinite(data.amount)&&data.amount>0&&
    typeof installment.plan_id==='string'&&installment.plan_id.length>0&&installment.plan_id.length<=200&&
    (installment.mode==='checkout_option'||installment.mode==='recovery')&&
    typeof installment.installment_amount==='number'&&Number.isFinite(installment.installment_amount)&&installment.installment_amount>0&&
    typeof installment.plan_amount==='number'&&Number.isFinite(installment.plan_amount)&&installment.plan_amount>=matchedPrice/100
  return typeof data.amount==='number'&&Number.isFinite(data.amount)&&data.amount>=matchedPrice/100
}
const installmentEvents=new Set(['smart_installment_late','smart_installment_late_recovered','smart_installment_completed','smart_installment_canceled'])
const installmentAction=(event:string,data:any)=>{
  if(event==='smart_installment_late')return 'suspend'
  if(event==='smart_installment_late_recovered'||event==='smart_installment_completed'||data?.smart_installment?.canceled_reason==='producer_canceled_future')return 'restore'
  if(event==='smart_installment_canceled'&&['refund','chargeback'].includes(data?.smart_installment?.canceled_reason))return 'revoke'
  return ''
}

export function validCaktoSignature(raw:Buffer,timestamp:string,signature:string,secret:string,now=Date.now()){
  if(!secret||!/^\d{10}$/.test(timestamp)||Math.abs(now/1000-Number(timestamp))>300)return false
  const digest=createHmac('sha256',secret).update(timestamp+'.').update(raw).digest('hex')
  return signature.split(',').some(value=>same(value.trim(),'v1='+digest))
}

export class CaktoStore{
  db:DatabaseSync
  private now:()=>number
  constructor(file:string,now=()=>Date.now()){
    this.now=now
    this.db=new DatabaseSync(file)
    this.db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS wallets(id TEXT PRIMARY KEY,created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS checkout_intents(callback TEXT PRIMARY KEY,wallet TEXT NOT NULL,plan TEXT NOT NULL,created INTEGER NOT NULL,wallet_code_enc TEXT);
      CREATE TABLE IF NOT EXISTS purchases(id TEXT PRIMARY KEY,wallet TEXT,plan TEXT,state TEXT NOT NULL,used INTEGER NOT NULL DEFAULT 0,phone_hash TEXT);
      CREATE TABLE IF NOT EXISTS cakto_installment_plans(plan_id TEXT PRIMARY KEY,purchase_id TEXT NOT NULL UNIQUE);
      CREATE TABLE IF NOT EXISTS conversions(id TEXT PRIMARY KEY,wallet TEXT NOT NULL,purchase_id TEXT NOT NULL,state TEXT NOT NULL,created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS cakto_lifetime_grants(wallet TEXT PRIMARY KEY,created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS cakto_grant_conversions(id TEXT PRIMARY KEY,wallet TEXT NOT NULL,state TEXT NOT NULL,created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS cakto_test_entitlements(wallet TEXT PRIMARY KEY,plan TEXT NOT NULL,expires_at INTEGER NOT NULL,used INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS cakto_test_conversions(id TEXT PRIMARY KEY,wallet TEXT NOT NULL,state TEXT NOT NULL,created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS delivery_outbox(id TEXT PRIMARY KEY,order_id TEXT NOT NULL,channel TEXT NOT NULL,encrypted_payload TEXT,status TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,available_at INTEGER NOT NULL,locked_until INTEGER,last_error TEXT,created INTEGER NOT NULL,UNIQUE(order_id,channel));
      CREATE TABLE IF NOT EXISTS cakto_channel_posts(id TEXT PRIMARY KEY,wallet TEXT NOT NULL,generation_receipt TEXT NOT NULL UNIQUE,sticker BLOB,audio BLOB,audio_duration INTEGER,status TEXT NOT NULL CHECK(status IN ('queued','attempted','published','uncertain','interrupted')),message_id TEXT,created INTEGER NOT NULL,updated INTEGER NOT NULL,error TEXT,source TEXT NOT NULL DEFAULT 'wallet',text_content TEXT);
      CREATE TABLE IF NOT EXISTS cakto_channel_sticker_counter(singleton INTEGER PRIMARY KEY CHECK(singleton=1),total INTEGER NOT NULL);
      INSERT OR IGNORE INTO cakto_channel_sticker_counter(singleton,total) VALUES(1,0);
      CREATE TABLE IF NOT EXISTS cakto_channel_sticker_events(event_id TEXT PRIMARY KEY,ordinal INTEGER NOT NULL UNIQUE,created INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS purchases_wallet ON purchases(wallet,state);
      CREATE INDEX IF NOT EXISTS conversions_purchase ON conversions(purchase_id,state);
      CREATE INDEX IF NOT EXISTS delivery_outbox_ready ON delivery_outbox(status,available_at,locked_until);
      CREATE INDEX IF NOT EXISTS channel_posts_ready ON cakto_channel_posts(status,created);`)
    const purchaseColumns=new Set(this.db.prepare('PRAGMA table_info(purchases)').all().map((x:any)=>x.name))
    if(!purchaseColumns.has('phone_hash'))this.db.exec('ALTER TABLE purchases ADD COLUMN phone_hash TEXT')
    this.db.exec('CREATE INDEX IF NOT EXISTS purchases_phone_hash_state ON purchases(phone_hash,state)')
    const intentColumns=new Set(this.db.prepare('PRAGMA table_info(checkout_intents)').all().map((x:any)=>x.name))
    if(!intentColumns.has('wallet_code_enc'))this.db.exec('ALTER TABLE checkout_intents ADD COLUMN wallet_code_enc TEXT')
    const channelColumns=new Set(this.db.prepare('PRAGMA table_info(cakto_channel_posts)').all().map((x:any)=>x.name))
    if(!channelColumns.has('source'))this.db.exec("ALTER TABLE cakto_channel_posts ADD COLUMN source TEXT NOT NULL DEFAULT 'wallet'")
    if(!channelColumns.has('text_content'))this.db.exec('ALTER TABLE cakto_channel_posts ADD COLUMN text_content TEXT')
    if(!channelColumns.has('audio'))this.db.exec('ALTER TABLE cakto_channel_posts ADD COLUMN audio BLOB')
    if(!channelColumns.has('audio_duration'))this.db.exec('ALTER TABLE cakto_channel_posts ADD COLUMN audio_duration INTEGER')
    this.db.exec('CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY,wallet TEXT NOT NULL,digest TEXT NOT NULL,created INTEGER NOT NULL)')
    this.db.prepare("UPDATE conversions SET state='released' WHERE state='reserved' AND created<?").run(this.now()-600000)
    this.db.prepare("UPDATE cakto_channel_posts SET status='interrupted',sticker=NULL,audio=NULL,audio_duration=NULL,text_content=NULL,error='O processo foi interrompido durante a publicação; confirme no Canal.' WHERE status='attempted'").run()
    this.db.prepare("DELETE FROM cakto_channel_posts WHERE status IN ('published','uncertain','interrupted') AND created<? AND source<>'channel-mirror'").run(this.now()-30*86400000)
    this.db.prepare('DELETE FROM cakto_channel_sticker_events WHERE created<?').run(this.now()-30*86400000)
    this.db.prepare('DELETE FROM checkout_intents WHERE created<?').run(this.now()-30*86400000)
  }
  createWallet(){const raw=token();this.db.prepare('INSERT INTO wallets VALUES(?,?)').run(hash(raw),this.now());return raw}
  hasWallet(raw:string){return /^[a-f0-9]{64}$/.test(raw)&&Boolean(this.db.prepare('SELECT 1 FROM wallets WHERE id=?').get(hash(raw)))}
  intent(raw:string,plan:string){
    if(!this.hasWallet(raw))throw Error('Acesso inválido.')
    const callback=token()
    const walletCode=encryptDelivery({code:raw},`${callback}:wallet`)
    this.db.prepare('INSERT INTO checkout_intents(callback,wallet,plan,created,wallet_code_enc) VALUES(?,?,?,?,?)').run(callback,hash(raw),plan,this.now(),walletCode)
    return callback
  }
  createLifetimeCode(){
    this.db.exec('BEGIN IMMEDIATE')
    try{
      const raw=this.createWallet()
      this.db.prepare('INSERT INTO cakto_lifetime_grants(wallet,created) VALUES(?,?)').run(hash(raw),this.now())
      this.db.exec('COMMIT');return raw
    }catch(error){this.db.exec('ROLLBACK');throw error}
  }
  simulatePurchase(plan:'pack_10'|'pack_15'|'vip_lifetime',contacts:{phone?:string,email?:string}){
    this.db.exec('BEGIN IMMEDIATE')
    try{
      const raw=this.createWallet(),expiresAt=permanentTestExpiry,wallet=hash(raw),id=`simulation:${token()}`
      this.db.prepare('INSERT INTO cakto_test_entitlements(wallet,plan,expires_at,used) VALUES(?,?,?,0)').run(wallet,plan,expiresAt)
      this.queueDelivery(id,contactPayload(raw,plan,false,contacts))
      this.db.exec('COMMIT');return {code:raw,expiresAt:null}
    }catch(error){this.db.exec('ROLLBACK');throw error}
  }
  simulateUpgrade(raw:string,contacts:{phone?:string,email?:string}){
    this.db.exec('BEGIN IMMEDIATE')
    try{
      if(!this.hasWallet(raw))throw Error('Código de acesso inválido.')
      const wallet=hash(raw),row=this.db.prepare("SELECT plan,expires_at FROM cakto_test_entitlements WHERE wallet=? AND expires_at>? AND plan IN ('pack_10','pack_15')").get(wallet,this.now()) as any
      if(!row)throw Error('É necessário um pacote simulado ativo para simular o upgrade.')
      this.db.prepare("UPDATE cakto_test_entitlements SET plan='vip_lifetime' WHERE wallet=?").run(wallet)
      this.queueDelivery(`simulation-upgrade:${token()}`,contactPayload(raw,'vip_upgrade',false,contacts))
      this.db.exec('COMMIT');return {code:raw,expiresAt:null}
    }catch(error){this.db.exec('ROLLBACK');throw error}
  }
  upgradeEligible(raw:string){
    if(!this.hasWallet(raw))return false
    const wallet=hash(raw)
    const paidPack=this.db.prepare("SELECT 1 FROM purchases WHERE wallet=? AND plan IN ('pack_10','pack_15') AND state='paid' LIMIT 1").get(wallet)
    const testPack=this.db.prepare("SELECT 1 FROM cakto_test_entitlements WHERE wallet=? AND plan IN ('pack_10','pack_15') AND expires_at>? LIMIT 1").get(wallet,this.now())
    const vip=this.db.prepare("SELECT 1 FROM purchases WHERE wallet=? AND plan='vip_lifetime' AND state='paid' LIMIT 1").get(wallet)||
      this.db.prepare('SELECT 1 FROM cakto_lifetime_grants WHERE wallet=?').get(wallet)||
      this.db.prepare("SELECT 1 FROM cakto_test_entitlements WHERE wallet=? AND plan='vip_lifetime' AND expires_at>?").get(wallet,this.now())
    return Boolean((paidPack||testPack)&&!vip)
  }
  private queueDelivery(orderId:string,payload:DeliveryPayload){
    const now=this.now()
    for(const channel of ['whatsapp','email'] as const){
      const address=channel==='whatsapp'?payload.phone:payload.email
      if(!address)continue
      const encrypted=encryptDelivery(channelPayload(payload,channel),`${orderId}:${channel}`)
      this.db.prepare("INSERT OR IGNORE INTO delivery_outbox(id,order_id,channel,encrypted_payload,status,attempts,available_at,locked_until,last_error,created) VALUES(?,?,?,?,'pending',0,?,NULL,NULL,?)")
        .run(token(),orderId,channel,encrypted,now,now)
    }
  }
  claimDelivery(skipWhatsApp=false,routes?:WhatsAppDeliveryRoutes){
    const now=this.now();this.db.exec('BEGIN IMMEDIATE')
    try{
      const row=this.db.prepare("SELECT id,order_id,channel,encrypted_payload FROM delivery_outbox WHERE attempts<10 AND (channel<>'whatsapp' OR (?=1 AND order_id NOT LIKE 'referral-progress:%') OR (?=1 AND order_id LIKE 'referral-progress:%')) AND ((status='pending' AND available_at<=?) OR (status='processing' AND locked_until<?)) ORDER BY created LIMIT 1").get(Number(!skipWhatsApp&&(routes?.private??true)),Number(!skipWhatsApp&&(routes?.group??true)),now,now) as any
      if(!row){this.db.exec('COMMIT');return undefined}
      this.db.prepare("UPDATE delivery_outbox SET status='processing',attempts=attempts+1,locked_until=? WHERE id=?").run(now+60_000,row.id)
      const payload=decryptDelivery<DeliveryPayload>(row.encrypted_payload,`${row.order_id}:${row.channel}`)
      this.db.exec('COMMIT')
      return {id:String(row.id),channel:row.channel as DeliveryChannel,payload}
    }catch(error){this.db.exec('ROLLBACK');throw error}
  }
  finishDelivery(id:string,success:boolean,error='Delivery unavailable',followUp?:WhatsAppFollowUp){
    if(success&&followUp){
      this.db.exec('BEGIN IMMEDIATE')
      try{
        const result=this.db.prepare("UPDATE delivery_outbox SET status='sent',encrypted_payload=NULL,locked_until=NULL,last_error=NULL WHERE id=? AND status='processing' AND channel='whatsapp'").run(id)
        if(result.changes)this.queueDelivery(`tutorial:${id}`,{...followUp,code:'',test:false})
        this.db.exec('COMMIT')
      }catch(cause){this.db.exec('ROLLBACK');throw cause}
      return
    }
    const row=this.db.prepare('SELECT attempts FROM delivery_outbox WHERE id=?').get(id) as any
    if(!row)return
    if(success)this.db.prepare("UPDATE delivery_outbox SET status='sent',encrypted_payload=NULL,locked_until=NULL,last_error=NULL WHERE id=?").run(id)
    else{
      const attempts=Number(row.attempts),status=attempts>=10?'failed':'pending',delay=Math.min(6*60*60_000,30_000*2**Math.max(0,attempts-1))
      this.db.prepare('UPDATE delivery_outbox SET status=?,available_at=?,locked_until=NULL,last_error=? WHERE id=?').run(status,this.now()+delay,error.slice(0,160),id)
    }
  }
  deliverySummary(){
    return this.db.prepare('SELECT channel,status,count(*) AS count FROM delivery_outbox GROUP BY channel,status').all()
  }
  retryFailedDeliveries(){
    const result=this.db.prepare("UPDATE delivery_outbox SET status='pending',attempts=0,available_at=?,locked_until=NULL,last_error=NULL WHERE status='failed' AND encrypted_payload IS NOT NULL").run(this.now())
    return Number(result.changes)
  }
  apply(event:string,data:any){
    if(!data||typeof data.id!=='string'||!data.id||data.id.length>200)return 'ignored'
    if(installmentEvents.has(event)){
      const planId=data.smart_installment?.plan_id,action=installmentAction(event,data)
      if(typeof planId!=='string'||!action)return 'ignored'
      const row=this.db.prepare('SELECT purchase_id FROM cakto_installment_plans WHERE plan_id=?').get(planId)
      if(!row)return 'unmatched'
      const purchaseId=String(row.purchase_id)
      const update=action==='suspend'
        ?this.db.prepare("UPDATE purchases SET state='suspended' WHERE id=? AND state='paid'").run(purchaseId)
        :action==='restore'
          ?this.db.prepare("UPDATE purchases SET state='paid' WHERE id=? AND state='suspended'").run(purchaseId)
          :this.db.prepare("UPDATE purchases SET state='revoked' WHERE id=? AND state!='revoked'").run(purchaseId)
      return update.changes?(action==='suspend'?'suspended':action==='restore'?'restored':'revoked'):'ignored'
    }
    if(!['purchase_approved','refund','chargeback'].includes(event))return 'ignored'
    // Refund tombstones prevent a late approval from restoring revoked access.
    if(event!=='purchase_approved'){
      this.db.prepare("INSERT INTO purchases(id,state) VALUES(?,'revoked') ON CONFLICT(id) DO UPDATE SET state='revoked'").run(data.id)
      return 'revoked'
    }
    const plan=[...caktoOffers(),caktoUpgradeOffer()].find(x=>x.offerId&&x.offerId===data.offer?.id)
    if(!plan||data.status!=='paid'||data.currency!=='BRL'||!matchesPlanPrice(plan,data)||data.offer_type!=='main'||data.product?.type!=='unique')return 'ignored'
    if(directCheckout(data.callback)&&directPlan(plan.id)){
      const contacts=contactPayload('',plan.id,false,data.customer)
      if(!contacts.phone&&!contacts.email)return 'unmatched'
      this.db.exec('BEGIN IMMEDIATE')
      try{
        const existing=this.db.prepare('SELECT state FROM purchases WHERE id=?').get(data.id) as any
        if(existing){this.db.exec('COMMIT');return existing.state==='paid'?'duplicate':'ignored'}
        const raw=this.createWallet(),phoneHash=contacts.phone?commandPhoneHash(contacts.phone):null
        this.db.prepare("INSERT INTO purchases(id,wallet,plan,state,phone_hash) VALUES(?,?,?,'paid',?)").run(data.id,hash(raw),plan.id,phoneHash)
        const planId=data.smart_installment?.plan_id
        if(typeof planId==='string'&&planId.length>0&&planId.length<=200)this.db.prepare('INSERT OR IGNORE INTO cakto_installment_plans(plan_id,purchase_id) VALUES(?,?)').run(planId,data.id)
        this.queueDelivery(data.id,{...contacts,code:raw})
        this.db.exec('COMMIT');return 'approved'
      }catch(error){this.db.exec('ROLLBACK');throw error}
    }
    if(typeof data.callback!=='string')return 'unmatched'
    const intent=this.db.prepare('SELECT wallet,plan,wallet_code_enc FROM checkout_intents WHERE callback=?').get(data.callback) as any
    const legacyIntent=plan.id==='pack_10'&&intent?.plan==='pack_15'
    if(!intent||intent.plan!==plan.id&&!legacyIntent)return 'unmatched'
    const entitlementPlan=plan.id==='vip_upgrade'?'vip_lifetime':intent.plan
    const normalizedCustomerPhone=normalizedPhone(data.customer?.phone)
    const purchasePhoneHash=normalizedCustomerPhone?commandPhoneHash(normalizedCustomerPhone):null
    const result=this.db.prepare("INSERT INTO purchases(id,wallet,plan,state,phone_hash) VALUES(?,?,?,'paid',?) ON CONFLICT DO NOTHING")
      .run(data.id,String(intent.wallet),entitlementPlan,purchasePhoneHash)
    const planId=data.smart_installment?.plan_id
    if(typeof planId==='string'&&planId.length>0&&planId.length<=200)this.db.prepare('INSERT OR IGNORE INTO cakto_installment_plans(plan_id,purchase_id) VALUES(?,?)').run(planId,data.id)
    const current=this.db.prepare('SELECT wallet,plan,state,phone_hash FROM purchases WHERE id=?').get(data.id) as any
    if(current?.state==='paid'&&current.wallet===intent.wallet&&current.plan===entitlementPlan&&purchasePhoneHash)
      this.db.prepare('UPDATE purchases SET phone_hash=COALESCE(phone_hash,?) WHERE id=?').run(purchasePhoneHash,data.id)
    if(current?.state==='paid'&&current.wallet===intent.wallet&&current.plan===entitlementPlan&&intent.wallet_code_enc){
      const walletCode=decryptDelivery<{code:string}>(intent.wallet_code_enc,`${data.callback}:wallet`).code
      const payload=contactPayload(walletCode,entitlementPlan,false,data.customer)
      if(payload.email||payload.phone){
        this.queueDelivery(data.id,payload)
        this.db.prepare('UPDATE checkout_intents SET wallet_code_enc=NULL WHERE callback=?').run(data.callback)
      }
    }
    return result.changes?'approved':current?.state==='paid'?'duplicate':'ignored'
  }
  status(raw:string){
    if(!this.hasWallet(raw))return {active:false,lifetime:false,credits:0,simulated:false,testExpiresAt:null,upgradeEligible:false}
    const wallet=hash(raw),now=this.now()
    const rows=this.db.prepare("SELECT p.*, (SELECT count(*) FROM conversions c WHERE c.purchase_id=p.id AND c.state='reserved' AND c.created>?) AS reserved FROM purchases p WHERE wallet=? AND state='paid'").all(now-600000,wallet)
    const grant=this.db.prepare('SELECT 1 FROM cakto_lifetime_grants WHERE wallet=?').get(wallet)
    const simulation=this.db.prepare('SELECT plan,expires_at,used,(SELECT count(*) FROM cakto_test_conversions c WHERE c.wallet=t.wallet AND c.state=\'reserved\' AND c.created>?) AS reserved FROM cakto_test_entitlements t WHERE wallet=? AND expires_at>?').get(now-600000,wallet,now) as any
    const lifetime=rows.some(x=>x.plan==='vip_lifetime')||Boolean(grant)||simulation?.plan==='vip_lifetime'
    const credits=rows.reduce((n,x)=>n+Math.max(0,packageCredits(String(x.plan))-Number(x.used)-Number(x.reserved)),0)
    const testCredits=simulation?Math.max(0,packageCredits(String(simulation.plan))-Number(simulation.used)-Number(simulation.reserved)):0
    const totalCredits=credits+testCredits
    return {active:lifetime||totalCredits>0,lifetime,credits:lifetime?null:totalCredits,simulated:false,testExpiresAt:null,upgradeEligible:this.upgradeEligible(raw)}
  }
  reserve(raw:string){
    if(!this.hasWallet(raw))throw new CaktoCreditsError('Escolha um plano para criar sua figurinha.')
    this.db.exec('BEGIN IMMEDIATE')
    try{
      const wallet=hash(raw),now=this.now()
      const row=this.db.prepare(`SELECT p.id FROM purchases p WHERE wallet=? AND state='paid' AND (plan='vip_lifetime' OR (plan IN ('pack_10','pack_15') AND used+(SELECT count(*) FROM conversions c WHERE c.purchase_id=p.id AND c.state='reserved' AND c.created>?)<CASE plan WHEN 'pack_10' THEN 10 ELSE 15 END)) ORDER BY CASE plan WHEN 'vip_lifetime' THEN 0 ELSE 1 END LIMIT 1`).get(wallet,now-600000) as any
      if(!row){
        if(this.db.prepare('SELECT 1 FROM cakto_lifetime_grants WHERE wallet=?').get(wallet)){
          const id=token();this.db.prepare("INSERT INTO cakto_grant_conversions VALUES(?,?,'reserved',?)").run(id,wallet,now)
          this.db.exec('COMMIT');return `grant:${id}`
        }
        const simulation=this.db.prepare(`SELECT plan,used,(SELECT count(*) FROM cakto_test_conversions c WHERE c.wallet=t.wallet AND c.state='reserved' AND c.created>?) AS reserved
          FROM cakto_test_entitlements t WHERE wallet=? AND expires_at>?`).get(now-600000,wallet,now) as any
        if(simulation&&(simulation.plan==='vip_lifetime'||Number(simulation.used)+Number(simulation.reserved)<packageCredits(String(simulation.plan)))){
          const id=token();this.db.prepare("INSERT INTO cakto_test_conversions VALUES(?,?,'reserved',?)").run(id,wallet,now)
          this.db.exec('COMMIT');return `test:${id}`
        }
        throw new CaktoCreditsError('Seus créditos acabaram. Escolha um plano para continuar.')
      }
      const id=token()
      this.db.prepare("INSERT INTO conversions VALUES(?,?,?,'reserved',?)").run(id,wallet,String(row.id),now)
      this.db.exec('COMMIT');return id
    }catch(error){this.db.exec('ROLLBACK');throw error}
  }
  hasLifetimeForPhone(raw:string){
    const phone=normalizedPhone(raw)
    if(!phone)return false
    const hashes=commandPhoneHashVariants(phone),placeholders=hashes.map(()=>'?').join(',')
    return Boolean(this.db.prepare(`SELECT 1 FROM purchases WHERE phone_hash IN (${placeholders}) AND plan='vip_lifetime' AND state='paid' LIMIT 1`).get(...hashes))
  }
  hasPackageForPhone(raw:string){
    const phone=normalizedPhone(raw);if(!phone)return false
    const hashes=commandPhoneHashVariants(phone),placeholders=hashes.map(()=>'?').join(',')
    return Boolean(this.db.prepare(`SELECT 1 FROM purchases WHERE phone_hash IN (${placeholders}) AND plan IN ('pack_10','pack_15') AND state='paid' LIMIT 1`).get(...hashes))
  }
  finishPhoneReservation(id:string,success:boolean){
    const row=this.db.prepare("SELECT wallet FROM conversions WHERE id=? AND state='reserved'").get(id) as {wallet:string}|undefined
    if(!row)return null
    this.finish(id,success)
    const balance=this.db.prepare("SELECT plan,used FROM purchases WHERE wallet=? AND state='paid'").all(row.wallet)
    return balance.some(x=>x.plan==='vip_lifetime')?null:balance.reduce((n,x)=>n+Math.max(0,packageCredits(String(x.plan))-Number(x.used)),0)
  }
  reserveByPhone(raw:string){
    const phone=normalizedPhone(raw)
    if(!phone)throw new CaktoCreditsError('O número do WhatsApp não é válido para consultar créditos.')
    this.db.exec('BEGIN IMMEDIATE')
    try{
      const phoneHashes=commandPhoneHashVariants(phone),placeholders=phoneHashes.map(()=>'?').join(','),now=this.now()
      const row=this.db.prepare(`SELECT p.id,p.wallet FROM purchases p WHERE p.phone_hash IN (${placeholders}) AND p.state='paid' AND
        (p.plan='vip_lifetime' OR (p.plan IN ('pack_10','pack_15') AND p.used+
          (SELECT count(*) FROM conversions c WHERE c.purchase_id=p.id AND c.state='reserved' AND c.created>?)<CASE p.plan WHEN 'pack_10' THEN 10 ELSE 15 END))
        ORDER BY CASE p.plan WHEN 'vip_lifetime' THEN 0 ELSE 1 END,p.id LIMIT 1`).get(...phoneHashes,now-600000) as any
      if(!row?.wallet)throw new CaktoCreditsError('Este número não tem créditos disponíveis. Escolha um plano na Figuraria.')
      const id=token()
      this.db.prepare("INSERT INTO conversions(id,wallet,purchase_id,state,created) VALUES(?,?,?,'reserved',?)").run(id,String(row.wallet),String(row.id),now)
      this.db.exec('COMMIT');return id
    }catch(error){this.db.exec('ROLLBACK');throw error}
  }
  finish(id:string,success:boolean,channelPost?:ChannelPostRequest,_notify=false){
    this.db.exec('BEGIN IMMEDIATE')
    try{
      if(id.startsWith('test:')){
        const key=id.slice(5),row=this.db.prepare("SELECT wallet FROM cakto_test_conversions WHERE id=? AND state='reserved'").get(key) as any
        if(row){this.db.prepare('UPDATE cakto_test_conversions SET state=? WHERE id=?').run(success?'completed':'released',key)
          if(success){this.db.prepare("UPDATE cakto_test_entitlements SET used=used+1 WHERE wallet=? AND plan IN ('pack_10','pack_15') AND expires_at>?").run(row.wallet,this.now())
            if(channelPost)this.queueChannelPost(channelPost)} }
        this.db.exec('COMMIT');return
      }
      if(id.startsWith('grant:')){
        const key=id.slice(6),result=this.db.prepare("UPDATE cakto_grant_conversions SET state=? WHERE id=? AND state='reserved'").run(success?'completed':'released',key)
        if(success&&result.changes&&channelPost)this.queueChannelPost(channelPost)
        this.db.exec('COMMIT');return
      }
      const row=this.db.prepare("SELECT purchase_id FROM conversions WHERE id=? AND state='reserved'").get(id)
      if(row){
        this.db.prepare('UPDATE conversions SET state=? WHERE id=?').run(success?'completed':'released',id)
        if(success){this.db.prepare('UPDATE purchases SET used=used+1 WHERE id=?').run(String(row.purchase_id))
          if(channelPost)this.queueChannelPost(channelPost)}
      }
      this.db.exec('COMMIT')
    }catch(error){this.db.exec('ROLLBACK');throw error}
  }
  private queueChannelPost(request:ChannelPostRequest){
    if(!isChannelOwnerWallet(request.wallet))return
    const wallet=hash(request.wallet),now=this.now()
    const receipt=this.db.prepare('SELECT digest FROM receipts WHERE id=? AND wallet=? AND created>?').get(request.receiptId,wallet,now-3600000) as any
    if(!receipt||receipt.digest!==outputDigest(request.outputs))throw new CaktoCreditsError('A criação não pôde ser vinculada à conta proprietária.')
    const sticker=request.outputs.find(item=>item.type==='sticker')?.bytes
    if(!sticker||sticker.length<1||sticker.length>500*1024)throw new CaktoCreditsError('A figurinha ultrapassa o limite do Canal.')
    if(this.db.prepare('SELECT 1 FROM cakto_channel_posts WHERE generation_receipt=?').get(request.receiptId))return
    const queued=Number(this.db.prepare("SELECT count(*) AS n FROM cakto_channel_posts WHERE status='queued'").get()!.n)
    if(queued>=50)throw new CaktoCreditsError('A fila de publicação no Canal está cheia. Tente novamente em instantes.')
    this.db.prepare("INSERT INTO cakto_channel_posts(id,wallet,generation_receipt,sticker,status,message_id,created,updated,error) VALUES(?,?,?,?,'queued',NULL,?,?,NULL)")
      .run(token(),wallet,request.receiptId,sticker,now,now)
  }
  recordChannelSticker(eventId:string,text:string):ChannelStickerRecord{
    channelAutomationContent({source:'channel-promo',eventId,text})
    const eventKey=hash(eventId),now=this.now()
    this.db.exec('BEGIN IMMEDIATE')
    try{
      const existing=this.db.prepare('SELECT ordinal FROM cakto_channel_sticker_events WHERE event_id=?').get(eventKey) as {ordinal:number}|undefined
      if(existing){
        this.db.exec('COMMIT')
        return {ordinal:Number(existing.ordinal),promotionQueued:false,duplicate:true}
      }
      const row=this.db.prepare('SELECT total FROM cakto_channel_sticker_counter WHERE singleton=1').get() as {total:number}
      const ordinal=Number(row.total)+1
      this.db.prepare('UPDATE cakto_channel_sticker_counter SET total=? WHERE singleton=1').run(ordinal)
      this.db.prepare('INSERT INTO cakto_channel_sticker_events(event_id,ordinal,created) VALUES(?,?,?)').run(eventKey,ordinal,now)
      const promotionQueued=ordinal%5===0
        ?this.queueChannelAutomation({source:'channel-promo',eventId,text})
        :false
      this.db.exec('COMMIT')
      return {ordinal,promotionQueued,duplicate:false}
    }catch(error){
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  hasChannelMirrorEvent(eventId:string){
    if(!eventId||eventId.length>512)return false
    const receipt=`automation:channel-mirror:${hash(eventId)}`
    return Boolean(this.db.prepare('SELECT 1 FROM cakto_channel_posts WHERE generation_receipt=?').get(receipt))
  }
  queueChannelAutomation(request:ChannelAutomationRequest){
    const {generationReceipt,sticker,audio,audioDuration,text}=channelAutomationContent(request),now=this.now()
    if(this.db.prepare('SELECT 1 FROM cakto_channel_posts WHERE generation_receipt=?').get(generationReceipt))return false
    const queued=Number(this.db.prepare("SELECT count(*) AS n FROM cakto_channel_posts WHERE status='queued'").get()!.n)
    if(queued>=50)throw new CaktoCreditsError('A fila de publicação no Canal está cheia. Tente novamente em instantes.')
    this.db.prepare('INSERT OR IGNORE INTO wallets(id,created) VALUES(?,?)').run(channelAutomationWallet,now)
    const result=this.db.prepare("INSERT OR IGNORE INTO cakto_channel_posts(id,wallet,generation_receipt,sticker,audio,audio_duration,status,message_id,created,updated,error,source,text_content) VALUES(?,?,?,?,?,?,'queued',NULL,?,?,NULL,?,?)")
      .run(token(),channelAutomationWallet,generationReceipt,sticker,audio,audioDuration,now,now,request.source,text)
    return result.changes>0
  }
  isChannelMirrorPost(messageId:string){
    if(!messageId)return false
    return Boolean(this.db.prepare("SELECT 1 FROM cakto_channel_posts WHERE source='channel-mirror' AND message_id=? LIMIT 1").get(messageId))
  }
  claimChannelPost(messageId:string){
    const now=this.now();this.db.exec('BEGIN IMMEDIATE')
    try{
      const row=this.db.prepare("SELECT id,sticker,audio,audio_duration,text_content FROM cakto_channel_posts WHERE status='queued' ORDER BY created LIMIT 1").get() as any
      if(!row){this.db.exec('COMMIT');return undefined}
      this.db.prepare("UPDATE cakto_channel_posts SET status='attempted',message_id=?,updated=? WHERE id=? AND status='queued'").run(messageId,now,row.id)
      this.db.exec('COMMIT');return {id:String(row.id),sticker:row.sticker?Buffer.from(row.sticker):null,audio:row.audio?Buffer.from(row.audio):null,audioDuration:Number(row.audio_duration||0),text:typeof row.text_content==='string'?row.text_content:null,messageId}
    }catch(error){this.db.exec('ROLLBACK');throw error}
  }
  finishChannelPost(id:string,success:boolean,error='Não foi possível confirmar a publicação no Canal.'){
    const state=success?'published':'uncertain'
    this.db.prepare('UPDATE cakto_channel_posts SET status=?,sticker=NULL,audio=NULL,audio_duration=NULL,text_content=NULL,updated=?,error=? WHERE id=? AND status=\'attempted\'')
      .run(state,this.now(),success?null:error.slice(0,180),id)
  }
  channelPostSummary():ChannelPostSummary{
    const rows=this.db.prepare('SELECT status,count(*) AS count FROM cakto_channel_posts GROUP BY status').all() as Array<{status:string,count:number}>
    const summary:ChannelPostSummary={queued:0,attempted:0,published:0,uncertain:0,interrupted:0}
    for(const row of rows)if(row.status in summary)summary[row.status as Exclude<keyof ChannelPostSummary,'lastError'>]=Number(row.count)
    const latest=this.db.prepare('SELECT error FROM cakto_channel_posts WHERE error IS NOT NULL ORDER BY updated DESC LIMIT 1').get() as {error:string}|undefined
    if(latest?.error)summary.lastError=latest.error
    return summary
  }
  receipt(raw:string,outputs:{type:string,bytes:Buffer}[]){
    const id=token();this.db.prepare('DELETE FROM receipts WHERE created<?').run(Date.now()-3600000)
    this.db.prepare('INSERT INTO receipts VALUES(?,?,?,?)').run(id,hash(raw),outputDigest(outputs),Date.now());return id
  }
  validReceipt(raw:string,id:unknown,outputs:{type:string,bytes:Buffer}[]){
    if(typeof id!=='string'||!this.hasWallet(raw))return false
    const row=this.db.prepare('SELECT 1 FROM receipts WHERE id=? AND wallet=? AND digest=? AND created>?').get(id,hash(raw),outputDigest(outputs),Date.now()-3600000)
    return Boolean(row)
  }
}

export class PostgresCaktoStore{
  private ready:Promise<void>
  constructor(){
    this.ready=this.persist(async()=>{
      await pool.query("UPDATE cakto_conversions SET state='released' WHERE state='reserved' AND created<$1",[Date.now()-600000])
      await pool.query('DELETE FROM cakto_checkout_intents WHERE created<$1',[Date.now()-30*86400000])
      await pool.query("UPDATE cakto_channel_posts SET status='interrupted',sticker=NULL,audio=NULL,audio_duration=NULL,text_content=NULL,error='O processo foi interrompido durante a publicação; confirme no Canal.',updated=$1 WHERE status='attempted'",[Date.now()])
      await pool.query("DELETE FROM cakto_channel_posts WHERE status IN ('published','uncertain','interrupted') AND created<$1 AND source<>'channel-mirror'",[Date.now()-30*86400000])
      await pool.query('DELETE FROM cakto_channel_sticker_events WHERE created<$1',[Date.now()-30*86400000])
    })
  }
  private async persist<T>(operation:()=>Promise<T>):Promise<T>{
    try{return await operation()}
    catch(error){
      if(error instanceof CaktoCreditsError||error instanceof CaktoStorageError)throw error
      throw new CaktoStorageError()
    }
  }
  async createWallet(){
    return this.persist(async()=>{
      await this.ready
      const raw=token()
      await pool.query('INSERT INTO cakto_wallets(id,created) VALUES($1,$2)',[hash(raw),Date.now()])
      return raw
    })
  }
  async hasWallet(raw:string){
    if(!/^[a-f0-9]{64}$/.test(raw))return false
    return this.persist(async()=>{
      await this.ready
      const result=await pool.query('SELECT 1 FROM cakto_wallets WHERE id=$1',[hash(raw)])
      return Boolean(result.rowCount)
    })
  }
  async intent(raw:string,plan:string,referralCode=''){
    return this.persist(async()=>{
      if(!await this.hasWallet(raw))throw new CaktoCreditsError('Acesso inválido.')
      const callback=token()
      const walletCode=encryptDelivery({code:raw},`${callback}:wallet`)
      await pool.query(`INSERT INTO cakto_checkout_intents(callback,wallet,plan,created,wallet_code_enc,referral_code)
        VALUES($1,$2,$3,$4,$5,(SELECT code FROM figuraria_referral_invites WHERE code=$6))`,[callback,hash(raw),plan,Date.now(),walletCode,referralCode])
      return callback
    })
  }
  async createLifetimeCode(){
    return this.persist(async()=>{
      await this.ready
      const raw=token(),wallet=hash(raw)
      await transaction(async client=>{
        await client.query('INSERT INTO cakto_wallets(id,created) VALUES($1,$2)',[wallet,Date.now()])
        await client.query('INSERT INTO cakto_lifetime_grants(wallet,created) VALUES($1,$2)',[wallet,Date.now()])
      })
      return raw
    })
  }
  async simulatePurchase(plan:'pack_10'|'pack_15'|'vip_lifetime',contacts:{phone?:string,email?:string}){
    return this.persist(async()=>{
      await this.ready
      const raw=token(),wallet=hash(raw),now=Date.now(),expiresAt=permanentTestExpiry,id=`simulation:${token()}`
      const payload=contactPayload(raw,plan,false,contacts)
      await transaction(async client=>{
        await client.query('INSERT INTO cakto_wallets(id,created) VALUES($1,$2)',[wallet,now])
        await client.query('INSERT INTO cakto_test_entitlements(wallet,plan,expires_at,used) VALUES($1,$2,$3,0)',[wallet,plan,expiresAt])
        await this.enqueueDelivery(client,id,payload,now)
      })
      return {code:raw,expiresAt:null}
    })
  }
  async simulateUpgrade(raw:string,contacts:{phone?:string,email?:string}){
    return this.persist(async()=>{
      await this.ready
      if(!await this.hasWallet(raw))throw new CaktoCreditsError('Código de acesso inválido.')
      const wallet=hash(raw),now=Date.now(),id=`simulation-upgrade:${token()}`
      const payload=contactPayload(raw,'vip_upgrade',false,contacts)
      return transaction(async client=>{
        const result=await client.query<{expires_at:number}>("UPDATE cakto_test_entitlements SET plan='vip_lifetime' WHERE wallet=$1 AND plan IN ('pack_10','pack_15') AND expires_at>$2 RETURNING expires_at",[wallet,now])
        const row=result.rows[0]
        if(!row)throw new CaktoCreditsError('É necessário um pacote simulado ativo para simular o upgrade.')
        await this.enqueueDelivery(client,id,payload,now)
        return {code:raw,expiresAt:null}
      })
    })
  }
  private async enqueueDelivery(client:any,orderId:string,payload:DeliveryPayload,now=Date.now()){
    for(const channel of ['whatsapp','email'] as const){
      const address=channel==='whatsapp'?payload.phone:payload.email
      if(!address)continue
      const encrypted=encryptDelivery(channelPayload(payload,channel),`${orderId}:${channel}`)
      await client.query("INSERT INTO cakto_delivery_outbox(id,order_id,channel,encrypted_payload,status,attempts,available_at,created) VALUES($1,$2,$3,$4,'pending',0,$5,$5) ON CONFLICT(order_id,channel) DO NOTHING",[token(),orderId,channel,encrypted,now])
    }
  }
  private async enqueueChannelPost(client:any,request:ChannelPostRequest,now=Date.now()){
    if(!isChannelOwnerWallet(request.wallet))return
    const wallet=hash(request.wallet)
    const receipt=await client.query('SELECT digest FROM cakto_receipts WHERE id=$1 AND wallet=$2 AND created>$3',[request.receiptId,wallet,now-3600000])
    if(receipt.rows[0]?.digest!==outputDigest(request.outputs))throw new CaktoCreditsError('A criação não pôde ser vinculada à conta proprietária.')
    const sticker=request.outputs.find(item=>item.type==='sticker')?.bytes
    if(!sticker||sticker.length<1||sticker.length>500*1024)throw new CaktoCreditsError('A figurinha ultrapassa o limite do Canal.')
    const existing=await client.query('SELECT 1 FROM cakto_channel_posts WHERE generation_receipt=$1',[request.receiptId])
    if(existing.rowCount)return
    const queued=await client.query("SELECT count(*)::integer AS n FROM cakto_channel_posts WHERE status='queued'")
    if(Number(queued.rows[0]?.n)>=50)throw new CaktoCreditsError('A fila de publicação no Canal está cheia. Tente novamente em instantes.')
    await client.query("INSERT INTO cakto_channel_posts(id,wallet,generation_receipt,sticker,status,message_id,created,updated,error) VALUES($1,$2,$3,$4,'queued',NULL,$5,$5,NULL) ON CONFLICT(generation_receipt) DO NOTHING",[token(),wallet,request.receiptId,sticker,now])
  }
  async upgradeEligible(raw:string){
    if(!/^[a-f0-9]{64}$/.test(raw))return false
    return this.persist(async()=>{
      await this.ready
      const wallet=hash(raw),now=Date.now()
      const result=await pool.query("SELECT (EXISTS(SELECT 1 FROM cakto_purchases WHERE wallet=$1 AND plan IN ('pack_10','pack_15') AND state='paid') OR EXISTS(SELECT 1 FROM cakto_test_entitlements WHERE wallet=$1 AND plan IN ('pack_10','pack_15') AND expires_at>$2)) AS pack, (EXISTS(SELECT 1 FROM cakto_purchases WHERE wallet=$1 AND plan='vip_lifetime' AND state='paid') OR EXISTS(SELECT 1 FROM cakto_lifetime_grants WHERE wallet=$1) OR EXISTS(SELECT 1 FROM cakto_test_entitlements WHERE wallet=$1 AND plan='vip_lifetime' AND expires_at>$2)) AS vip",[wallet,now])
      return Boolean(result.rows[0]?.pack&&!result.rows[0]?.vip)
    })
  }
  async claimDelivery(skipWhatsApp=false,routes?:WhatsAppDeliveryRoutes){
    return this.persist(async()=>{
      await this.ready
      return transaction(async client=>{
        const result=await client.query<{id:string,order_id:string,channel:DeliveryChannel,encrypted_payload:string}>(`SELECT id,order_id,channel,encrypted_payload FROM cakto_delivery_outbox
          WHERE attempts<10 AND (channel<>'whatsapp' OR ($2::boolean AND order_id NOT LIKE 'referral-progress:%')
            OR ($3::boolean AND order_id LIKE 'referral-progress:%'))
            AND ((status='pending' AND available_at<=$1) OR (status='processing' AND locked_until<$1))
          ORDER BY created FOR UPDATE SKIP LOCKED LIMIT 1`,[Date.now(),!skipWhatsApp&&(routes?.private??true),!skipWhatsApp&&(routes?.group??true)])
        const row=result.rows[0]
        if(!row)return undefined
        await client.query("UPDATE cakto_delivery_outbox SET status='processing',attempts=attempts+1,locked_until=$1 WHERE id=$2",[Date.now()+60_000,row.id])
        return {id:row.id,channel:row.channel,payload:decryptDelivery<DeliveryPayload>(row.encrypted_payload,`${row.order_id}:${row.channel}`)}
      })
    })
  }
  async finishDelivery(id:string,success:boolean,error='Delivery unavailable',followUp?:WhatsAppFollowUp){
    return this.persist(async()=>{
      await this.ready
      if(success&&followUp){
        await transaction(async client=>{
          const result=await client.query("UPDATE cakto_delivery_outbox SET status='sent',encrypted_payload=NULL,locked_until=NULL,last_error=NULL WHERE id=$1 AND status='processing' AND channel='whatsapp'",[id])
          if(result.rowCount)await this.enqueueDelivery(client,`tutorial:${id}`,{...followUp,code:'',test:false})
        })
        return
      }
      const found=await pool.query<{attempts:number}>('SELECT attempts FROM cakto_delivery_outbox WHERE id=$1',[id])
      const row=found.rows[0];if(!row)return
      if(success)await pool.query("UPDATE cakto_delivery_outbox SET status='sent',encrypted_payload=NULL,locked_until=NULL,last_error=NULL WHERE id=$1",[id])
      else{
        const attempts=Number(row.attempts),status=attempts>=10?'failed':'pending',delay=Math.min(6*60*60_000,30_000*2**Math.max(0,attempts-1))
        await pool.query('UPDATE cakto_delivery_outbox SET status=$1,available_at=$2,locked_until=NULL,last_error=$3 WHERE id=$4',[status,Date.now()+delay,error.slice(0,160),id])
      }
    })
  }
  async deliverySummary(){
    return this.persist(async()=>{
      await this.ready
      return (await pool.query('SELECT channel,status,count(*)::integer AS count FROM cakto_delivery_outbox GROUP BY channel,status')).rows
    })
  }
  async retryFailedDeliveries(){
    return this.persist(async()=>{
      await this.ready
      const result=await pool.query("UPDATE cakto_delivery_outbox SET status='pending',attempts=0,available_at=$1,locked_until=NULL,last_error=NULL WHERE status='failed' AND encrypted_payload IS NOT NULL",[Date.now()])
      return result.rowCount||0
    })
  }
  async apply(event:string,data:any){
    if(!data||typeof data.id!=='string'||!data.id||data.id.length>200)return 'ignored'
    if(installmentEvents.has(event))return this.persist(async()=>{
      await this.ready
      const planId=data.smart_installment?.plan_id,action=installmentAction(event,data)
      if(typeof planId!=='string'||!action)return 'ignored'
      const match=await pool.query<{purchase_id:string}>('SELECT purchase_id FROM cakto_installment_plans WHERE plan_id=$1',[planId])
      if(!match.rowCount)return 'unmatched'
      const purchaseId=match.rows[0].purchase_id
      const result=action==='suspend'
        ?await pool.query("UPDATE cakto_purchases SET state='suspended' WHERE id=$1 AND state='paid'",[purchaseId])
        :action==='restore'
          ?await pool.query("UPDATE cakto_purchases SET state='paid' WHERE id=$1 AND state='suspended'",[purchaseId])
          :await pool.query("UPDATE cakto_purchases SET state='revoked' WHERE id=$1 AND state!='revoked'",[purchaseId])
      return result.rowCount?(action==='suspend'?'suspended':action==='restore'?'restored':'revoked'):'ignored'
    })
    if(!['purchase_approved','refund','chargeback'].includes(event))return 'ignored'
    return this.persist(async()=>{
      await this.ready
      if(event!=='purchase_approved'){
        await pool.query("INSERT INTO cakto_purchases(id,state) VALUES($1,'revoked') ON CONFLICT(id) DO UPDATE SET state='revoked'",[data.id])
        return 'revoked'
      }
      const plan=[...caktoOffers(),caktoUpgradeOffer()].find(x=>x.offerId&&x.offerId===data.offer?.id)
      if(!plan||data.status!=='paid'||data.currency!=='BRL'||!matchesPlanPrice(plan,data)||data.offer_type!=='main'||data.product?.type!=='unique')return 'ignored'
      if(directCheckout(data.callback)&&directPlan(plan.id)){
        const contacts=contactPayload('',plan.id,false,data.customer)
        if(!contacts.phone&&!contacts.email)return 'unmatched'
        return transaction(async client=>{
          const raw=token(),wallet=hash(raw),phoneHash=contacts.phone?commandPhoneHash(contacts.phone):null
          await client.query('INSERT INTO cakto_wallets(id,created) VALUES($1,$2)',[wallet,Date.now()])
          const inserted=await client.query("INSERT INTO cakto_purchases(id,wallet,plan,state,phone_hash) VALUES($1,$2,$3,'paid',$4) ON CONFLICT DO NOTHING RETURNING id",[data.id,wallet,plan.id,phoneHash])
          if(!inserted.rowCount){
            await client.query('DELETE FROM cakto_wallets WHERE id=$1',[wallet])
            const existing=await client.query('SELECT state FROM cakto_purchases WHERE id=$1',[data.id])
            return existing.rows[0]?.state==='paid'?'duplicate':'ignored'
          }
          if(contacts.phone&&plan.id==='pack_10')
            await client.query('UPDATE cakto_purchases SET notification_phone_enc=$2 WHERE id=$1',[data.id,encryptDelivery({phone:contacts.phone},`${data.id}:notice-phone`)])
          const planId=data.smart_installment?.plan_id
          if(typeof planId==='string'&&planId.length>0&&planId.length<=200)
            await client.query('INSERT INTO cakto_installment_plans(plan_id,purchase_id) VALUES($1,$2) ON CONFLICT(plan_id) DO NOTHING',[planId,data.id])
          await this.enqueueDelivery(client,data.id,{...contacts,code:raw})
          if(contacts.phone)await recordReferral(client,contacts.phone,'','purchase')
          return 'approved'
        })
      }
      if(typeof data.callback!=='string')return 'unmatched'
      const intent=await pool.query<{wallet:string,plan:string,wallet_code_enc:string|null,referral_code:string|null}>('SELECT wallet,plan,wallet_code_enc,referral_code FROM cakto_checkout_intents WHERE callback=$1',[data.callback])
      const matched=intent.rows[0]
      const legacyIntent=plan.id==='pack_10'&&matched?.plan==='pack_15'
      if(!matched||matched.plan!==plan.id&&!legacyIntent)return 'unmatched'
      const entitlementPlan=plan.id==='vip_upgrade'?'vip_lifetime':matched.plan
      const normalizedCustomerPhone=normalizedPhone(data.customer?.phone)
      const purchasePhoneHash=normalizedCustomerPhone?commandPhoneHash(normalizedCustomerPhone):null
      return transaction(async client=>{
        const result=await client.query('INSERT INTO cakto_purchases(id,wallet,plan,state,phone_hash) VALUES($1,$2,$3,\'paid\',$4) ON CONFLICT DO NOTHING RETURNING id',[data.id,matched.wallet,entitlementPlan,purchasePhoneHash])
        if(normalizedCustomerPhone&&['pack_10','pack_15'].includes(entitlementPlan))
          await client.query('UPDATE cakto_purchases SET notification_phone_enc=COALESCE(notification_phone_enc,$2) WHERE id=$1 AND wallet=$3 AND state=\'paid\'',[data.id,encryptDelivery({phone:normalizedCustomerPhone},`${data.id}:notice-phone`),matched.wallet])
        const planId=data.smart_installment?.plan_id
        if(typeof planId==='string'&&planId.length>0&&planId.length<=200)await client.query('INSERT INTO cakto_installment_plans(plan_id,purchase_id) VALUES($1,$2) ON CONFLICT(plan_id) DO NOTHING',[planId,data.id])
        const current=await client.query<{wallet:string,plan:string,state:string}>('SELECT wallet,plan,state FROM cakto_purchases WHERE id=$1',[data.id])
        const row=current.rows[0]
        if(row?.state==='paid'&&row.wallet===matched.wallet&&row.plan===entitlementPlan&&purchasePhoneHash)
          await client.query('UPDATE cakto_purchases SET phone_hash=COALESCE(phone_hash,$2) WHERE id=$1',[data.id,purchasePhoneHash])
        if(row?.state==='paid'&&row.wallet===matched.wallet&&row.plan===entitlementPlan&&matched.wallet_code_enc){
          const code=decryptDelivery<{code:string}>(matched.wallet_code_enc,`${data.callback}:wallet`).code
          const payload=contactPayload(code,entitlementPlan,false,data.customer)
          if(payload.email||payload.phone){
            await this.enqueueDelivery(client,data.id,payload)
            await client.query('UPDATE cakto_checkout_intents SET wallet_code_enc=NULL WHERE callback=$1',[data.callback])
          }
        }
        if(result.rowCount&&normalizedCustomerPhone)
          await recordReferral(client,normalizedCustomerPhone,matched.referral_code||'','purchase')
        return result.rowCount?'approved':row?.state==='paid'?'duplicate':'ignored'
      })
    })
  }
  async status(raw:string){
    return this.persist(async()=>{
      if(!await this.hasWallet(raw))return {active:false,lifetime:false,credits:0,simulated:false,testExpiresAt:null,upgradeEligible:false}
      const now=Date.now(),wallet=hash(raw)
      const result=await pool.query<{plan:string,used:number,reserved:number}>(`SELECT p.plan,p.used,
        (COUNT(c.id) FILTER (WHERE c.state='reserved' AND c.created>$1))::integer AS reserved
        FROM cakto_purchases p LEFT JOIN cakto_conversions c ON c.purchase_id=p.id
        WHERE p.wallet=$2 AND p.state='paid' GROUP BY p.id`,[now-600000,wallet])
      const rows=result.rows
      const [grant,simulation]=await Promise.all([
        pool.query('SELECT 1 FROM cakto_lifetime_grants WHERE wallet=$1',[wallet]),
        pool.query<{plan:string,expires_at:number,used:number,reserved:number}>(`SELECT t.plan,t.expires_at,t.used,
          (SELECT count(*)::integer FROM cakto_test_conversions c WHERE c.wallet=t.wallet AND c.state='reserved' AND c.created>$1) AS reserved
          FROM cakto_test_entitlements t WHERE t.wallet=$2 AND t.expires_at>$3`,[now-600000,wallet,now]),
      ])
      const simulationRow=simulation.rows[0]
      const lifetime=rows.some(x=>x.plan==='vip_lifetime')||Boolean(grant.rowCount)||simulationRow?.plan==='vip_lifetime'
      const credits=rows.reduce((n,x)=>n+Math.max(0,packageCredits(String(x.plan))-Number(x.used)-Number(x.reserved)),0)
      const testCredits=simulationRow?Math.max(0,packageCredits(String(simulationRow.plan))-Number(simulationRow.used)-Number(simulationRow.reserved)):0
      const totalCredits=credits+testCredits
      return {active:lifetime||totalCredits>0,lifetime,credits:lifetime?null:totalCredits,simulated:false,testExpiresAt:null,upgradeEligible:await this.upgradeEligible(raw)}
    })
  }
  async reserve(raw:string){
    if(!await this.hasWallet(raw))throw new CaktoCreditsError('Escolha um plano para criar sua figurinha.')
    return this.persist(()=>transaction(async client=>{
        const wallet=hash(raw),now=Date.now()
        const purchases=await client.query<{id:string,plan:string,used:number}>(`SELECT id,plan,used FROM cakto_purchases
          WHERE wallet=$1 AND state='paid' ORDER BY CASE plan WHEN 'vip_lifetime' THEN 0 ELSE 1 END FOR UPDATE`,[wallet])
        const reserved=await client.query<{purchase_id:string,count:number}>(`SELECT purchase_id,
          (COUNT(*) FILTER (WHERE state='reserved' AND created>$2))::integer AS count
          FROM cakto_conversions WHERE purchase_id=ANY($1::text[]) GROUP BY purchase_id`,[purchases.rows.map(x=>x.id),now-600000])
        const counts=new Map(reserved.rows.map(x=>[x.purchase_id,Number(x.count)]))
        const purchase=purchases.rows.find(x=>x.plan==='vip_lifetime'||Number(x.used)+(counts.get(x.id)||0)<packageCredits(x.plan))
        if(purchase){
          const id=token()
          await client.query("INSERT INTO cakto_conversions(id,wallet,purchase_id,state,created) VALUES($1,$2,$3,'reserved',$4)",[id,wallet,purchase.id,now])
          return id
        }
        const grant=await client.query('SELECT 1 FROM cakto_lifetime_grants WHERE wallet=$1 FOR UPDATE',[wallet])
        if(grant.rowCount){const id=token();await client.query("INSERT INTO cakto_grant_conversions(id,wallet,state,created) VALUES($1,$2,'reserved',$3)",[id,wallet,now]);return `grant:${id}`}
        const simulation=await client.query<{plan:string,used:number}>("SELECT plan,used FROM cakto_test_entitlements WHERE wallet=$1 AND expires_at>$2 FOR UPDATE",[wallet,now])
        const test=simulation.rows[0]
        if(test){
          const count=await client.query<{n:number}>("SELECT count(*)::integer AS n FROM cakto_test_conversions WHERE wallet=$1 AND state='reserved' AND created>$2",[wallet,now-600000])
          if(test.plan==='vip_lifetime'||Number(test.used)+Number(count.rows[0]?.n||0)<packageCredits(test.plan)){const id=token();await client.query("INSERT INTO cakto_test_conversions(id,wallet,state,created) VALUES($1,$2,'reserved',$3)",[id,wallet,now]);return `test:${id}`}
        }
        throw new CaktoCreditsError('Seus créditos acabaram. Escolha um plano para continuar.')
      }))
  }
  async hasLifetimeForPhone(raw:string){
    const phone=normalizedPhone(raw)
    if(!phone)return false
    return this.persist(async()=>{
      await this.ready
      const result=await pool.query("SELECT 1 FROM cakto_purchases WHERE phone_hash=ANY($1::text[]) AND plan='vip_lifetime' AND state='paid' LIMIT 1",[commandPhoneHashVariants(phone)])
      return Boolean(result.rowCount)
    })
  }
  async hasPackageForPhone(raw:string){
    const phone=normalizedPhone(raw);if(!phone)return false
    return this.persist(async()=>{
      await this.ready
      const result=await pool.query("SELECT 1 FROM cakto_purchases WHERE phone_hash=ANY($1::text[]) AND state='paid' AND (plan IN ('pack_10','pack_15') OR (plan='invite_credit' AND used=0)) LIMIT 1",[commandPhoneHashVariants(phone)])
      return Boolean(result.rowCount)
    })
  }
  async finishPhoneReservation(id:string,success:boolean){
    const wallet=await this.persist(async()=>{
      await this.ready
      const result=await pool.query<{wallet:string}>("SELECT wallet FROM cakto_conversions WHERE id=$1 AND state='reserved'",[id])
      return result.rows[0]?.wallet
    })
    if(!wallet)return null
    await this.finish(id,success)
    return this.persist(async()=>{
      const result=await pool.query<{plan:string,used:number}>("SELECT plan,used FROM cakto_purchases WHERE wallet=$1 AND state='paid'",[wallet])
      return result.rows.some(x=>x.plan==='vip_lifetime')?null:result.rows.reduce((n,x)=>n+Math.max(0,packageCredits(x.plan)-Number(x.used)),0)
    })
  }
  async reserveByPhone(raw:string){
    const phone=normalizedPhone(raw)
    if(!phone)throw new CaktoCreditsError('O número do WhatsApp não é válido para consultar créditos.')
    const phoneHashes=commandPhoneHashVariants(phone)
    return this.persist(async()=>{
      await this.ready
      return transaction(async client=>{
        const now=Date.now()
        const purchases=await client.query<{id:string,plan:string,used:number,wallet:string|null}>(`SELECT id,plan,used,wallet FROM cakto_purchases
          WHERE phone_hash=ANY($1::text[]) AND state='paid' ORDER BY CASE plan WHEN 'vip_lifetime' THEN 0 ELSE 1 END FOR UPDATE`,[phoneHashes])
        const reserved=await client.query<{purchase_id:string,count:number}>(`SELECT purchase_id,
          (COUNT(*) FILTER (WHERE state='reserved' AND created>$2))::integer AS count
          FROM cakto_conversions WHERE purchase_id=ANY($1::text[]) GROUP BY purchase_id`,[purchases.rows.map(x=>x.id),now-600000])
        const counts=new Map(reserved.rows.map(x=>[x.purchase_id,Number(x.count)]))
        const purchase=purchases.rows.find(x=>x.wallet&&(x.plan==='vip_lifetime'||Number(x.used)+(counts.get(x.id)||0)<packageCredits(x.plan)))
        if(!purchase)throw new CaktoCreditsError('Este número não tem créditos disponíveis. Escolha um plano na Figuraria.')
        if(packageCredits(purchase.plan))await client.query('UPDATE cakto_purchases SET notification_phone_enc=COALESCE(notification_phone_enc,$2) WHERE id=$1',[purchase.id,encryptDelivery({phone},`${purchase.id}:notice-phone`)])
        const id=token()
        await client.query("INSERT INTO cakto_conversions(id,wallet,purchase_id,state,created) VALUES($1,$2,$3,'reserved',$4)",[id,purchase.wallet,purchase.id,now])
        return id
      })
    })
  }
  async finish(id:string,success:boolean,channelPost?:ChannelPostRequest,notify=false){
    await this.persist(async()=>{
      await this.ready
      await transaction(async client=>{
        if(id.startsWith('test:')){
          const key=id.slice(5),result=await client.query<{wallet:string}>("SELECT wallet FROM cakto_test_conversions WHERE id=$1 AND state='reserved' FOR UPDATE",[key]),row=result.rows[0]
          if(row){await client.query('UPDATE cakto_test_conversions SET state=$1 WHERE id=$2',[success?'completed':'released',key])
            if(success){await client.query("UPDATE cakto_test_entitlements SET used=used+1 WHERE wallet=$1 AND plan IN ('pack_10','pack_15') AND expires_at>$2",[row.wallet,Date.now()])
              if(channelPost)await this.enqueueChannelPost(client,channelPost)} }
          return
        }
        if(id.startsWith('grant:')){
          const result=await client.query("UPDATE cakto_grant_conversions SET state=$1 WHERE id=$2 AND state='reserved' RETURNING id",[success?'completed':'released',id.slice(6)])
          if(success&&result.rowCount&&channelPost)await this.enqueueChannelPost(client,channelPost)
          return
        }
        const result=await client.query<{purchase_id:string}>("SELECT purchase_id FROM cakto_conversions WHERE id=$1 AND state='reserved' FOR UPDATE",[id])
        const row=result.rows[0]
        if(!row)return
        await client.query('UPDATE cakto_conversions SET state=$1 WHERE id=$2',[success?'completed':'released',id])
        if(success){
          const updated=await client.query<{plan:string,used:number,notification_phone_enc:string|null}>('UPDATE cakto_purchases SET used=used+1 WHERE id=$1 RETURNING plan,used,notification_phone_enc',[row.purchase_id])
          const purchase=updated.rows[0]
          if(notify&&purchase&&packageCredits(purchase.plan)&&purchase.notification_phone_enc){
            const phone=decryptDelivery<{phone:string}>(purchase.notification_phone_enc,`${row.purchase_id}:notice-phone`).phone
            const balances=await client.query<{plan:string,used:number}>("SELECT plan,used FROM cakto_purchases WHERE wallet=(SELECT wallet FROM cakto_purchases WHERE id=$1) AND state='paid'",[row.purchase_id])
            const remaining=balances.rows.reduce((n,p)=>n+Math.max(0,packageCredits(p.plan)-Number(p.used)),0)
            const orderId=`credit:${id}`,payload:DeliveryPayload={code:'',plan:purchase.plan,test:false,phone,notice:creditNotice(remaining)}
            await client.query("INSERT INTO cakto_delivery_outbox(id,order_id,channel,encrypted_payload,status,attempts,available_at,created) VALUES($1,$2,'whatsapp',$3,'pending',0,$4,$4) ON CONFLICT(order_id,channel) DO NOTHING",[token(),orderId,encryptDelivery(payload,`${orderId}:whatsapp`),Date.now()])
          }
          if(channelPost)await this.enqueueChannelPost(client,channelPost)}
      })
    })
  }
  async recordChannelSticker(eventId:string,text:string):Promise<ChannelStickerRecord>{
    return this.persist(async()=>{
      await this.ready
      const {generationReceipt,sticker,text:content}=channelAutomationContent({source:'channel-promo',eventId,text})
      const eventKey=hash(eventId),now=Date.now()
      return transaction(async client=>{
        await client.query('INSERT INTO cakto_channel_sticker_counter(singleton,total) VALUES(1,0) ON CONFLICT(singleton) DO NOTHING')
        const counter=await client.query<{total:string|number}>('SELECT total FROM cakto_channel_sticker_counter WHERE singleton=1 FOR UPDATE')
        const existing=await client.query<{ordinal:string|number}>('SELECT ordinal FROM cakto_channel_sticker_events WHERE event_id=$1',[eventKey])
        if(existing.rows[0])return {ordinal:Number(existing.rows[0].ordinal),promotionQueued:false,duplicate:true}
        const ordinal=Number(counter.rows[0]?.total||0)+1
        await client.query('UPDATE cakto_channel_sticker_counter SET total=$1 WHERE singleton=1',[ordinal])
        await client.query('INSERT INTO cakto_channel_sticker_events(event_id,ordinal,created) VALUES($1,$2,$3)',[eventKey,ordinal,now])
        let promotionQueued=false
        if(ordinal%5===0){
          await client.query('INSERT INTO cakto_wallets(id,created) VALUES($1,$2) ON CONFLICT(id) DO NOTHING',[channelAutomationWallet,now])
          const queued=await client.query("SELECT count(*)::integer AS n FROM cakto_channel_posts WHERE status='queued'")
          if(Number(queued.rows[0]?.n)>=50)throw new CaktoCreditsError('A fila de publicação no Canal está cheia. Tente novamente em instantes.')
          const inserted=await client.query("INSERT INTO cakto_channel_posts(id,wallet,generation_receipt,sticker,status,message_id,created,updated,error,source,text_content) VALUES($1,$2,$3,$4,'queued',NULL,$5,$5,NULL,'channel-promo',$6) ON CONFLICT(generation_receipt) DO NOTHING RETURNING id",
            [token(),channelAutomationWallet,generationReceipt,sticker,now,content])
          promotionQueued=Boolean(inserted.rowCount)
        }
        return {ordinal,promotionQueued,duplicate:false}
      })
    })
  }
  async hasChannelMirrorEvent(eventId:string){
    if(!eventId||eventId.length>512)return false
    return this.persist(async()=>{
      await this.ready
      const receipt=`automation:channel-mirror:${hash(eventId)}`
      const result=await pool.query('SELECT 1 FROM cakto_channel_posts WHERE generation_receipt=$1',[receipt])
      return Boolean(result.rowCount)
    })
  }
  async queueChannelAutomation(request:ChannelAutomationRequest){
    return this.persist(async()=>{
      await this.ready
      const {generationReceipt,sticker,audio,audioDuration,text}=channelAutomationContent(request),now=Date.now()
      return transaction(async client=>{
        await client.query('INSERT INTO cakto_wallets(id,created) VALUES($1,$2) ON CONFLICT(id) DO NOTHING',[channelAutomationWallet,now])
        const existing=await client.query('SELECT 1 FROM cakto_channel_posts WHERE generation_receipt=$1',[generationReceipt])
        if(existing.rowCount)return false
        const queued=await client.query("SELECT count(*)::integer AS n FROM cakto_channel_posts WHERE status='queued'")
        if(Number(queued.rows[0]?.n)>=50)throw new CaktoCreditsError('A fila de publicação no Canal está cheia. Tente novamente em instantes.')
        const inserted=await client.query("INSERT INTO cakto_channel_posts(id,wallet,generation_receipt,sticker,audio,audio_duration,status,message_id,created,updated,error,source,text_content) VALUES($1,$2,$3,$4,$5,$6,'queued',NULL,$7,$7,NULL,$8,$9) ON CONFLICT(generation_receipt) DO NOTHING RETURNING id",
          [token(),channelAutomationWallet,generationReceipt,sticker,audio,audioDuration,now,request.source,text])
        return Boolean(inserted.rowCount)
      })
    })
  }
  async isChannelMirrorPost(messageId:string){
    if(!messageId)return false
    return this.persist(async()=>{
      await this.ready
      const result=await pool.query("SELECT 1 FROM cakto_channel_posts WHERE source='channel-mirror' AND message_id=$1 LIMIT 1",[messageId])
      return Boolean(result.rowCount)
    })
  }
  async claimChannelPost(messageId:string):Promise<ChannelPostJob|undefined>{
    return this.persist(async()=>{
      await this.ready
      return transaction(async client=>{
        await client.query("UPDATE cakto_channel_posts SET status='interrupted',sticker=NULL,audio=NULL,audio_duration=NULL,text_content=NULL,updated=$1,error='Publicação de figurinha sem áudio cancelada.' WHERE status='queued' AND source='channel-mirror' AND audio IS NULL",[Date.now()])
        const result=await client.query<{id:string,sticker:Buffer|null,audio:Buffer|null,audio_duration:number|null,text_content:string|null}>("SELECT id,sticker,audio,audio_duration,text_content FROM cakto_channel_posts WHERE status='queued' ORDER BY created FOR UPDATE SKIP LOCKED LIMIT 1")
        const row=result.rows[0]
        if(!row)return undefined
        await client.query("UPDATE cakto_channel_posts SET status='attempted',message_id=$1,updated=$2 WHERE id=$3 AND status='queued'",[messageId,Date.now(),row.id])
        return {id:row.id,sticker:row.sticker?Buffer.from(row.sticker):null,audio:row.audio?Buffer.from(row.audio):null,audioDuration:Number(row.audio_duration||0),text:row.text_content,messageId}
      })
    })
  }
  async finishChannelPost(id:string,success:boolean,error='Não foi possível confirmar a publicação no Canal.'){
    return this.persist(async()=>{
      await this.ready
      await pool.query('UPDATE cakto_channel_posts SET status=$1,sticker=NULL,audio=NULL,audio_duration=NULL,text_content=NULL,updated=$2,error=$3 WHERE id=$4 AND status=\'attempted\'',
        [success?'published':'uncertain',Date.now(),success?null:error.slice(0,180),id])
    })
  }
  async channelPostSummary():Promise<ChannelPostSummary>{
    return this.persist(async()=>{
      await this.ready
      const rows=await pool.query<{status:string,count:number}>('SELECT status,count(*)::integer AS count FROM cakto_channel_posts GROUP BY status')
      const summary:ChannelPostSummary={queued:0,attempted:0,published:0,uncertain:0,interrupted:0}
      for(const row of rows.rows)if(row.status in summary)summary[row.status as Exclude<keyof ChannelPostSummary,'lastError'>]=Number(row.count)
      const latest=await pool.query<{error:string}>('SELECT error FROM cakto_channel_posts WHERE error IS NOT NULL ORDER BY updated DESC LIMIT 1')
      if(latest.rows[0]?.error)summary.lastError=latest.rows[0].error
      return summary
    })
  }
  async receipt(raw:string,outputs:{type:string,bytes:Buffer}[]){
    return this.persist(async()=>{
      await this.ready
      const id=token()
      await transaction(async client=>{
        await client.query('DELETE FROM cakto_receipts WHERE created<$1',[Date.now()-3600000])
        await client.query('INSERT INTO cakto_receipts(id,wallet,digest,created) VALUES($1,$2,$3,$4)',[id,hash(raw),outputDigest(outputs),Date.now()])
      })
      return id
    })
  }
  async validReceipt(raw:string,id:unknown,outputs:{type:string,bytes:Buffer}[]){
    if(typeof id!=='string'||!await this.hasWallet(raw))return false
    return this.persist(async()=>{
      const result=await pool.query('SELECT 1 FROM cakto_receipts WHERE id=$1 AND wallet=$2 AND digest=$3 AND created>$4',[id,hash(raw),outputDigest(outputs),Date.now()-3600000])
      return Boolean(result.rowCount)
    })
  }
}
const outputDigest=(outputs:{type:string,bytes:Buffer}[])=>createHash('sha256').update(outputs.filter(x=>x.type!=='video').sort((a,b)=>a.type.localeCompare(b.type)).map(x=>x.type+':'+createHash('sha256').update(x.bytes).digest('hex')).join('|')).digest('hex')
let instance:CaktoStore|PostgresCaktoStore|undefined
export function caktoStore(){
  if(!instance){
    const driver=storageDriver()
    if(driver==='sqlite'&&process.env.NODE_ENV!=='production'){
      mkdirSync('.local-billing',{recursive:true})
      instance=new CaktoStore(process.env.CAKTO_DATABASE_PATH||'.local-billing/cakto.sqlite')
    }else if(driver==='postgres'&&process.env.DATABASE_URL)instance=new PostgresCaktoStore()
    else throw Error('Configure o armazenamento PostgreSQL do checkout.')
  }
  return instance
}
export async function createVipLifetimeCheckout(){
  if(!caktoReady())throw new CaktoCreditsError('O checkout VIP está temporariamente indisponível.')
  const plan=caktoOffers().find(item=>item.id==='vip_lifetime'&&item.available&&item.url)
  if(!plan)throw new CaktoCreditsError('A oferta VIP não está disponível no momento.')
  const store=caktoStore()
  const wallet=await store.createWallet()
  const callback=await store.intent(wallet,plan.id)
  const checkout=new URL(plan.url)
  checkout.searchParams.set('callback',callback)
  return checkout.href
}
export const walletFromRequest=(req:IncomingMessage)=>/(?:^|;\s*)figuraria_wallet=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie||'')?.[1]||''
const json=(res:ServerResponse,status:number,data:unknown)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer'});res.end(JSON.stringify(data))}
async function body(req:IncomingMessage){const chunks:Buffer[]=[];let size=0;for await(const chunk of req.iterator({destroyOnReturn:false})){size+=chunk.length;if(size>262144)throw Error('Evento muito grande.');chunks.push(Buffer.from(chunk))}return Buffer.concat(chunks)}
export function setWalletCookie(req:IncomingMessage,res:ServerResponse,raw:string){
  const secure=process.env.NODE_ENV==='production'||Boolean((req.socket as any).encrypted)||req.headers['x-forwarded-proto']==='https'
  res.setHeader('Set-Cookie',`figuraria_wallet=${raw}; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000${secure?'; Secure':''}`)
}
const attempts=new Map<string,{count:number,until:number}>()
export async function caktoRoute(req:IncomingMessage,res:ServerResponse,url:URL){
  if(!['/webhooks/cakto','/api/cakto/checkout','/api/cakto/upgrade','/api/cakto/access','/api/cakto/restore','/api/cakto/logout'].includes(url.pathname))return false
  if(url.pathname==='/api/cakto/logout'){
    if(req.method!=='POST'){json(res,405,{error:'Método inválido.'});return true}
    let originHost=''
    try{originHost=new URL(String(req.headers.origin||'')).host}catch{}
    if(!originHost||originHost!==req.headers.host){json(res,403,{error:'Atualize a página.'});return true}
    const secure=process.env.NODE_ENV==='production'||Boolean((req.socket as any).encrypted)||req.headers['x-forwarded-proto']==='https'
    res.setHeader('Set-Cookie',`figuraria_wallet=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT${secure?'; Secure':''}`)
    json(res,200,{loggedOut:true});return true
  }
  if(!caktoReady()&&!['/api/cakto/access','/api/cakto/restore'].includes(url.pathname)){
    json(res,503,{error:'O checkout ainda está sendo configurado.'});return true
  }
  if(url.pathname==='/webhooks/cakto'){
    if(req.method!=='POST'){json(res,405,{error:'Método inválido.'});return true}
    let raw:Buffer
    try{
      raw=await body(req)
    }catch{json(res,413,{error:'Evento muito grande.'});return true}
    if(!validCaktoSignature(raw,String(req.headers['x-cakto-timestamp']||''),String(req.headers['x-cakto-signature']||''),process.env.CAKTO_WEBHOOK_SECRET!)){json(res,401,{error:'Assinatura inválida.'});return true}
    let payload:any
    try{payload=JSON.parse(raw.toString())}catch{json(res,400,{error:'Evento inválido.'});return true}
    if(!payload||typeof payload!=='object'||typeof payload.event!=='string'||!Object.hasOwn(payload,'data')){json(res,400,{error:'Evento inválido.'});return true}
    const results=[]
    try{
      for(const data of (Array.isArray(payload.data)?payload.data:[payload.data]))results.push(await caktoStore().apply(payload.event,data))
    }catch{
      console.error('Falha ao registrar evento da Cakto no banco.')
      json(res,503,{error:'Não foi possível registrar o evento. Tente novamente.'});return true
    }
    json(res,200,{received:true,results})
    return true
  }
  if(req.method==='GET'&&url.pathname==='/api/cakto/access'){
    try{json(res,200,await caktoStore().status(walletFromRequest(req)))}
    catch{console.error('Falha ao consultar acesso Cakto.');json(res,503,{error:'Acesso temporariamente indisponível.'})}
    return true
  }
  if(req.method!=='POST'){json(res,405,{error:'Método inválido.'});return true}
  if(!req.headers.origin||new URL(req.headers.origin).host!==req.headers.host){json(res,403,{error:'Atualize a página.'});return true}
  const key=clientAddress(req)
  const old=attempts.get(key);const limit=old&&old.until>Date.now()?old:{count:0,until:Date.now()+60000}
  if(++limit.count>20){json(res,429,{error:'Aguarde um minuto.'});return true}
  if(attempts.size>2000)attempts.delete(attempts.keys().next().value!);attempts.set(key,limit)
  let data:any
  try{data=JSON.parse((await body(req)).toString())}catch{json(res,400,{error:'Não foi possível ler a solicitação.'});return true}
  try{
    if(url.pathname==='/api/cakto/restore'){
      if(typeof data.code!=='string'||!await caktoStore().hasWallet(data.code)){json(res,400,{error:'Código de acesso inválido.'});return true}
      setWalletCookie(req,res,data.code);json(res,200,{restored:true});return true
    }
    if(url.pathname==='/api/cakto/upgrade'){
      if(!caktoUpgradeReady()){json(res,503,{error:'O upgrade VIP ainda está sendo configurado.'});return true}
      const raw=walletFromRequest(req)
      if(!await caktoStore().upgradeEligible(raw)){json(res,409,{error:'O upgrade fica disponível para uma carteira com pacote ativo e sem VIP.'});return true}
      const offer=caktoUpgradeOffer(),target=new URL(offer.url)
      target.searchParams.set('callback',await caktoStore().intent(raw,offer.id,referralCodeFromRequest(req)))
      json(res,201,{url:target.href});return true
    }
    const plan=caktoOffers().find(x=>x.id===data.plan&&x.available)
    if(!plan){json(res,400,{error:'Escolha um plano válido.'});return true}
    let raw=walletFromRequest(req)
    if(!await caktoStore().hasWallet(raw))raw=await caktoStore().createWallet()
    setWalletCookie(req,res,raw)
    const target=new URL(plan.url);target.searchParams.set('callback',await caktoStore().intent(raw,plan.id,referralCodeFromRequest(req)))
    json(res,201,{url:target.href,accessCode:raw})
  }catch{
    console.error('Falha ao atender o checkout Cakto.')
    json(res,503,{error:'Checkout temporariamente indisponível. Tente novamente.'})
  }
  return true
}

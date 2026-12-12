import { createHash, createHmac, randomBytes, randomInt } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import type { IncomingMessage } from 'node:http'
import { pool, transaction } from './db.ts'

const sha=(value:string)=>createHash('sha256').update(value).digest('hex')
const opaque=()=>randomBytes(32).toString('hex')
const alphabet='ABCDEFGHJKLMNPQRSTUVWXYZ0123456789'
const makeShortCode=()=>{
  const chars=Array.from({length:6},()=>alphabet[randomInt(alphabet.length)]).join('')
  return `${chars.slice(0,3)}-${chars.slice(3)}`
}
const outputDigest=(outputs:{type:string,bytes:Buffer}[])=>createHash('sha256').update(
  outputs.filter(x=>x.type!=='video').sort((a,b)=>a.type.localeCompare(b.type))
    .map(x=>x.type+':'+createHash('sha256').update(x.bytes).digest('hex')).join('|')).digest('hex')

function phoneKey(){
  const secret=process.env.LOCAL_WHATSAPP_ADMIN_SECRET||process.env.CAKTO_DELIVERY_ENCRYPTION_KEY||process.env.CAKTO_WEBHOOK_SECRET||
    (process.env.NODE_ENV==='production'?'':'figuraria-local-free-trial-key')
  if(!secret||secret.length<24)throw Error('O crédito grátis ainda não está configurado.')
  return createHash('sha256').update('figuraria:free-trial-phone:v1:').update(secret).digest()
}
export const freeTrialHash=(scope:string,value:string)=>createHmac('sha256',phoneKey()).update(scope+'\0').update(value).digest('hex')
export const freeTrialPhoneHash=(phone:string)=>freeTrialHash('phone',phone)
function normalizeWhatsAppJid(value:unknown){
  if(typeof value!=='string')return ''
  const match=/^(\d+)(?::\d+)?@(s\.whatsapp\.net|lid)$/i.exec(value.trim())
  return match?match[1]+'@'+match[2].toLowerCase():''
}
const freeTrialJidHash=(jid:string)=>freeTrialHash('whatsapp-jid',normalizeWhatsAppJid(jid))
function readJidHashes(value:unknown):string[]{
  let parsed:unknown=value
  if(typeof value==='string'){try{parsed=JSON.parse(value)}catch{return []}}
  return Array.isArray(parsed)?[...new Set(parsed.filter((item):item is string=>typeof item==='string'&&/^[a-f0-9]{64}$/.test(item)))]:[]
}
export const freeTrialCodeHash=(code:string)=>sha(code.trim().toUpperCase())
export const freeTrialSessionFromRequest=(req:IncomingMessage)=>/(?:^|;\s*)figuraria_free_trial=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie||'')?.[1]||''

export type FreeTrialState='none'|'available'|'reserved'|'pending'|'spent'
export type FreeTrialReservation={id:string,phoneHash:string}
export class FreeTrialAccessError extends Error{constructor(message:string){super(message);this.name='FreeTrialAccessError'}}

export class FreeTrialStore{
  private db?:DatabaseSync
  private now:()=>number
  private postgres:boolean
  constructor(options:{postgres:boolean,file?:string,now?:()=>number}){
    this.postgres=options.postgres;this.now=options.now||(()=>Date.now())
    if(!this.postgres){
      mkdirSync('.local-billing',{recursive:true})
      this.db=new DatabaseSync(options.file||'.local-billing/free-trials.sqlite')
      this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON;
        CREATE TABLE IF NOT EXISTS free_trial_limits(key_hash TEXT PRIMARY KEY,window_start INTEGER NOT NULL,attempts INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS free_trial_challenges(phone_hash TEXT PRIMARY KEY,code_hash TEXT NOT NULL,ip_hash TEXT NOT NULL,created INTEGER NOT NULL,expires_at INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,recipient_jid_hashes TEXT NOT NULL DEFAULT '[]');
        CREATE TABLE IF NOT EXISTS free_trials(phone_hash TEXT PRIMARY KEY,session_hash TEXT NOT NULL UNIQUE,state TEXT NOT NULL CHECK(state IN ('available','reserved','pending','spent')),reservation_id TEXT UNIQUE,reservation_expires INTEGER,delivery_code_hash TEXT UNIQUE,delivery_code TEXT,delivery_expires INTEGER,delivery_sticker BLOB,delivery_audio BLOB,delivery_duration REAL,country_calling_code TEXT NOT NULL DEFAULT '55',recipient_jid_hashes TEXT NOT NULL DEFAULT '[]',created INTEGER NOT NULL,used_at INTEGER);
        CREATE TABLE IF NOT EXISTS free_trial_receipts(id TEXT PRIMARY KEY,phone_hash TEXT NOT NULL,reservation_id TEXT NOT NULL UNIQUE,digest TEXT NOT NULL,created INTEGER NOT NULL,expires_at INTEGER NOT NULL,used_at INTEGER);`)
      const challengeColumns=new Set(this.db.prepare('PRAGMA table_info(free_trial_challenges)').all().map((x:any)=>x.name))
      if(!challengeColumns.has('recipient_jid_hashes'))this.db.exec("ALTER TABLE free_trial_challenges ADD COLUMN recipient_jid_hashes TEXT NOT NULL DEFAULT '[]'")
      const trialColumns=new Set(this.db.prepare('PRAGMA table_info(free_trials)').all().map((x:any)=>x.name))
      if(!trialColumns.has('delivery_code'))this.db.exec('ALTER TABLE free_trials ADD COLUMN delivery_code TEXT')
      if(!trialColumns.has('delivery_sticker'))this.db.exec('ALTER TABLE free_trials ADD COLUMN delivery_sticker BLOB')
      if(!trialColumns.has('delivery_audio'))this.db.exec('ALTER TABLE free_trials ADD COLUMN delivery_audio BLOB')
      if(!trialColumns.has('delivery_duration'))this.db.exec('ALTER TABLE free_trials ADD COLUMN delivery_duration REAL')
      if(!trialColumns.has('country_calling_code'))this.db.exec("ALTER TABLE free_trials ADD COLUMN country_calling_code TEXT NOT NULL DEFAULT '55'")
      if(!trialColumns.has('recipient_jid_hashes'))this.db.exec("ALTER TABLE free_trials ADD COLUMN recipient_jid_hashes TEXT NOT NULL DEFAULT '[]'")
    }
  }
  private async pgReady(){if(!this.postgres||!pool)throw Error('O armazenamento do crédito grátis não está disponível.')}
  private limitKey(scope:string,value:string){return sha(scope+':'+value)}
  async startChallenge(phoneHash:string,codeHash:string,ipHash:string):Promise<'created'|'used'|'limited'>{
    const now=this.now()
    if(this.postgres){
      await this.pgReady()
      return transaction(async client=>{
        const existing=await client.query<{state:string}>('SELECT state FROM figuraria_free_trials WHERE phone_hash=$1 FOR UPDATE',[phoneHash])
        if(existing.rows[0]?.state==='spent')return 'used'
        const challenge=await client.query<{created:number}>('SELECT created FROM figuraria_free_trial_challenges WHERE phone_hash=$1 FOR UPDATE',[phoneHash])
        if(challenge.rows[0]&&now-Number(challenge.rows[0].created)<60_000)return 'limited'
        for(const [key,max] of [[this.limitKey('phone',phoneHash),3],[this.limitKey('ip',ipHash),12]] as const){
          const result=await client.query<{attempts:number}>(`INSERT INTO figuraria_free_trial_limits(key_hash,window_start,attempts) VALUES($1,$2,1)
            ON CONFLICT(key_hash) DO UPDATE SET attempts=CASE WHEN figuraria_free_trial_limits.window_start<=$2-900000 THEN 1 ELSE figuraria_free_trial_limits.attempts+1 END,
            window_start=CASE WHEN figuraria_free_trial_limits.window_start<=$2-900000 THEN $2 ELSE figuraria_free_trial_limits.window_start END RETURNING attempts`,[key,now])
          if(Number(result.rows[0]?.attempts)>max)return 'limited'
        }
        await client.query(`INSERT INTO figuraria_free_trial_challenges(phone_hash,code_hash,ip_hash,created,expires_at,attempts,recipient_jid_hashes)
          VALUES($1,$2,$3,$4,$5,0,'{}') ON CONFLICT(phone_hash) DO UPDATE SET code_hash=EXCLUDED.code_hash,ip_hash=EXCLUDED.ip_hash,created=EXCLUDED.created,expires_at=EXCLUDED.expires_at,attempts=0,recipient_jid_hashes='{}'`,[phoneHash,codeHash,ipHash,now,now+600_000])
        return 'created'
      })
    }
    const db=this.db!;db.exec('BEGIN IMMEDIATE')
    try{
      const existing=db.prepare('SELECT state FROM free_trials WHERE phone_hash=?').get(phoneHash) as any
      if(existing?.state==='spent'){db.exec('COMMIT');return 'used'}
      const challenge=db.prepare('SELECT created FROM free_trial_challenges WHERE phone_hash=?').get(phoneHash) as any
      if(challenge&&now-Number(challenge.created)<60_000){db.exec('COMMIT');return 'limited'}
      for(const [key,max] of [[this.limitKey('phone',phoneHash),3],[this.limitKey('ip',ipHash),12]] as const){
        const row=db.prepare('SELECT window_start,attempts FROM free_trial_limits WHERE key_hash=?').get(key) as any
        const attempts=row&&now-Number(row.window_start)<900_000?Number(row.attempts)+1:1
        const start=row&&now-Number(row.window_start)<900_000?Number(row.window_start):now
        db.prepare('INSERT INTO free_trial_limits(key_hash,window_start,attempts) VALUES(?,?,?) ON CONFLICT(key_hash) DO UPDATE SET window_start=excluded.window_start,attempts=excluded.attempts').run(key,start,attempts)
        if(attempts>max){db.exec('COMMIT');return 'limited'}
      }
      db.prepare(`INSERT INTO free_trial_challenges(phone_hash,code_hash,ip_hash,created,expires_at,attempts,recipient_jid_hashes) VALUES(?,?,?,?,?,0,'[]')
        ON CONFLICT(phone_hash) DO UPDATE SET code_hash=excluded.code_hash,ip_hash=excluded.ip_hash,created=excluded.created,expires_at=excluded.expires_at,attempts=0,recipient_jid_hashes='[]'`)
        .run(phoneHash,codeHash,ipHash,now,now+600_000)
      db.exec('COMMIT');return 'created'
    }catch(error){db.exec('ROLLBACK');throw error}
  }
  async cancelChallenge(phoneHash:string,codeHash:string){
    if(this.postgres){await pool.query('DELETE FROM figuraria_free_trial_challenges WHERE phone_hash=$1 AND code_hash=$2',[phoneHash,codeHash]);return}
    this.db!.prepare('DELETE FROM free_trial_challenges WHERE phone_hash=? AND code_hash=?').run(phoneHash,codeHash)
  }
  async recordChallengeJids(phoneHash:string,codeHash:string,jids:string[]):Promise<boolean>{
    const hashes=[...new Set(jids.map(normalizeWhatsAppJid).filter(Boolean).map(freeTrialJidHash))]
    if(!hashes.length)return false
    if(this.postgres){
      const result=await pool.query('UPDATE figuraria_free_trial_challenges SET recipient_jid_hashes=$1 WHERE phone_hash=$2 AND code_hash=$3',[hashes,phoneHash,codeHash])
      return Boolean(result.rowCount)
    }
    const result=this.db!.prepare('UPDATE free_trial_challenges SET recipient_jid_hashes=? WHERE phone_hash=? AND code_hash=?')
      .run(JSON.stringify(hashes),phoneHash,codeHash)
    return Boolean(result.changes)
  }
  async verifyChallenge(phoneHash:string,codeHash:string,session:string,countryCallingCode='55'):Promise<'verified'|'invalid'|'expired'|'used'|'limited'>{
    const sessionHash=sha(session),now=this.now()
    const callingCode=/^[1-9]\d{0,2}$/.test(countryCallingCode)?countryCallingCode:'55'
    if(this.postgres){
      await this.pgReady()
      return transaction(async client=>{
        const result=await client.query<{code_hash:string,expires_at:number,attempts:number,recipient_jid_hashes:string[]}>('SELECT code_hash,expires_at,attempts,recipient_jid_hashes FROM figuraria_free_trial_challenges WHERE phone_hash=$1 FOR UPDATE',[phoneHash])
        const challenge=result.rows[0]
        if(!challenge)return 'expired'
        if(Number(challenge.expires_at)<=now){await client.query('DELETE FROM figuraria_free_trial_challenges WHERE phone_hash=$1',[phoneHash]);return 'expired'}
        if(Number(challenge.attempts)>=5){await client.query('DELETE FROM figuraria_free_trial_challenges WHERE phone_hash=$1',[phoneHash]);return 'limited'}
        if(challenge.code_hash!==codeHash){await client.query('UPDATE figuraria_free_trial_challenges SET attempts=attempts+1 WHERE phone_hash=$1',[phoneHash]);return 'invalid'}
        const recipientJidHashes=readJidHashes(challenge.recipient_jid_hashes)
        const saved=await client.query(`INSERT INTO figuraria_free_trials(phone_hash,session_hash,state,country_calling_code,recipient_jid_hashes,created) VALUES($1,$2,'available',$3,$4,$5)
          ON CONFLICT(phone_hash) DO UPDATE SET session_hash=EXCLUDED.session_hash,country_calling_code=EXCLUDED.country_calling_code,recipient_jid_hashes=EXCLUDED.recipient_jid_hashes
          WHERE figuraria_free_trials.state<>'spent' RETURNING state`,[phoneHash,sessionHash,callingCode,recipientJidHashes,now])
        await client.query('DELETE FROM figuraria_free_trial_challenges WHERE phone_hash=$1',[phoneHash])
        return saved.rowCount?'verified':'used'
      })
    }
    const db=this.db!;db.exec('BEGIN IMMEDIATE')
    try{
      const challenge=db.prepare('SELECT code_hash,expires_at,attempts,recipient_jid_hashes FROM free_trial_challenges WHERE phone_hash=?').get(phoneHash) as any
      if(!challenge){db.exec('COMMIT');return 'expired'}
      if(Number(challenge.expires_at)<=now){db.prepare('DELETE FROM free_trial_challenges WHERE phone_hash=?').run(phoneHash);db.exec('COMMIT');return 'expired'}
      if(Number(challenge.attempts)>=5){db.prepare('DELETE FROM free_trial_challenges WHERE phone_hash=?').run(phoneHash);db.exec('COMMIT');return 'limited'}
      if(challenge.code_hash!==codeHash){db.prepare('UPDATE free_trial_challenges SET attempts=attempts+1 WHERE phone_hash=?').run(phoneHash);db.exec('COMMIT');return 'invalid'}
      const recipientJidHashes=JSON.stringify(readJidHashes(challenge.recipient_jid_hashes))
      const old=db.prepare('SELECT state FROM free_trials WHERE phone_hash=?').get(phoneHash) as any
      if(old?.state==='spent'){db.prepare('DELETE FROM free_trial_challenges WHERE phone_hash=?').run(phoneHash);db.exec('COMMIT');return 'used'}
      if(old)db.prepare('UPDATE free_trials SET session_hash=?,country_calling_code=?,recipient_jid_hashes=? WHERE phone_hash=?').run(sessionHash,callingCode,recipientJidHashes,phoneHash)
      else db.prepare("INSERT INTO free_trials(phone_hash,session_hash,state,country_calling_code,recipient_jid_hashes,created) VALUES(?,?,'available',?,?,?)").run(phoneHash,sessionHash,callingCode,recipientJidHashes,now)
      db.prepare('DELETE FROM free_trial_challenges WHERE phone_hash=?').run(phoneHash)
      db.exec('COMMIT');return 'verified'
    }catch(error){db.exec('ROLLBACK');throw error}
  }
  private async expire(sessionHash:string){
    const now=this.now()
    if(this.postgres){
      await pool.query(`UPDATE figuraria_free_trials SET state='available',reservation_id=NULL,reservation_expires=NULL,delivery_code_hash=NULL,delivery_code=NULL,delivery_expires=NULL,delivery_sticker=NULL,delivery_audio=NULL,delivery_duration=NULL
        WHERE session_hash=$1 AND ((state='reserved' AND reservation_expires<=$2) OR (state='pending' AND delivery_expires<=$2))`,[sessionHash,now])
      return
    }
    this.db!.prepare(`UPDATE free_trials SET state='available',reservation_id=NULL,reservation_expires=NULL,delivery_code_hash=NULL,delivery_code=NULL,delivery_expires=NULL,delivery_sticker=NULL,delivery_audio=NULL,delivery_duration=NULL
      WHERE session_hash=? AND ((state='reserved' AND reservation_expires<=?) OR (state='pending' AND delivery_expires<=?))`).run(sessionHash,now,now)
  }
  async status(session:string):Promise<{state:FreeTrialState,credits:number,deliveryCode?:string}>{
    if(!/^[a-f0-9]{64}$/.test(session))return {state:'none',credits:0}
    const sessionHash=sha(session);await this.expire(sessionHash)
    if(this.postgres){
      const row=await pool.query<{state:FreeTrialState,delivery_code:string|null}>('SELECT state,delivery_code FROM figuraria_free_trials WHERE session_hash=$1',[sessionHash])
      const state=row.rows[0]?.state||'none'
      return {state,credits:['available','reserved','pending'].includes(state)?1:0,...(state==='pending'&&row.rows[0]?.delivery_code?{deliveryCode:row.rows[0].delivery_code}:{})}
    }
    const row=this.db!.prepare('SELECT state,delivery_code FROM free_trials WHERE session_hash=?').get(sessionHash) as any
    const state=(row?.state||'none') as FreeTrialState
    return {state,credits:['available','reserved','pending'].includes(state)?1:0,...(state==='pending'&&row?.delivery_code?{deliveryCode:String(row.delivery_code)}:{})}
  }
  async recoverPendingDelivery(session:string):Promise<{reservationId:string,code:string,mediaAvailable:boolean}|null>{
    if(!/^[a-f0-9]{64}$/.test(session))return null
    const sessionHash=sha(session),now=this.now()
    for(let attempt=0;attempt<5;attempt++){
      const code=makeShortCode(),codeHash=freeTrialCodeHash(code)
      try{
        if(this.postgres){
          return await transaction(async client=>{
            const result=await client.query<{reservation_id:string,delivery_code:string|null,media_available:boolean}>(`SELECT reservation_id,delivery_code,delivery_sticker IS NOT NULL AS media_available FROM figuraria_free_trials
              WHERE session_hash=$1 AND state='pending' AND delivery_expires>$2 FOR UPDATE`,[sessionHash,now])
            const row=result.rows[0];if(!row)return null
            if(row.delivery_code)return {reservationId:row.reservation_id,code:row.delivery_code,mediaAvailable:row.media_available}
            const updated=await client.query(`UPDATE figuraria_free_trials SET delivery_code=$1,delivery_code_hash=$2
              WHERE session_hash=$3 AND reservation_id=$4 AND state='pending' AND delivery_expires>$5 RETURNING reservation_id`,
              [code,codeHash,sessionHash,row.reservation_id,now])
            return updated.rowCount?{reservationId:row.reservation_id,code,mediaAvailable:row.media_available}:null
          })
        }
        const db=this.db!;db.exec('BEGIN IMMEDIATE')
        try{
          const row=db.prepare(`SELECT reservation_id,delivery_code,delivery_sticker IS NOT NULL AS media_available FROM free_trials
            WHERE session_hash=? AND state='pending' AND delivery_expires>?`).get(sessionHash,now) as any
          if(!row){db.exec('COMMIT');return null}
          if(row.delivery_code){db.exec('COMMIT');return {reservationId:String(row.reservation_id),code:String(row.delivery_code),mediaAvailable:Boolean(row.media_available)}}
          const updated=db.prepare(`UPDATE free_trials SET delivery_code=?,delivery_code_hash=?
            WHERE session_hash=? AND reservation_id=? AND state='pending' AND delivery_expires>?`).run(code,codeHash,sessionHash,row.reservation_id,now)
          db.exec('COMMIT');return updated.changes?{reservationId:String(row.reservation_id),code,mediaAvailable:Boolean(row.media_available)}:null
        }catch(error){db.exec('ROLLBACK');throw error}
      }catch(error){if(/unique|duplicate/i.test(error instanceof Error?error.message:''))continue;throw error}
    }
    return null
  }
  async reserve(session:string):Promise<FreeTrialReservation>{
    if(!/^[a-f0-9]{64}$/.test(session))throw new FreeTrialAccessError('Confirme seu número no WhatsApp para usar a criação grátis.')
    const sessionHash=sha(session),now=this.now(),id=opaque()
    await this.expire(sessionHash)
    if(this.postgres){
      return transaction(async client=>{
        const result=await client.query<{phone_hash:string,state:string}>('SELECT phone_hash,state FROM figuraria_free_trials WHERE session_hash=$1 FOR UPDATE',[sessionHash])
        const row=result.rows[0]
        if(!row)throw new FreeTrialAccessError('Confirme seu número no WhatsApp para usar a criação grátis.')
        if(row.state==='spent')throw new FreeTrialAccessError('Seu crédito grátis já foi usado. Escolha um plano para continuar.')
        if(row.state!=='available')throw new FreeTrialAccessError('Sua criação grátis já está reservada ou aguardando entrega.')
        await client.query("UPDATE figuraria_free_trials SET state='reserved',reservation_id=$1,reservation_expires=$2 WHERE session_hash=$3",[id,now+900_000,sessionHash])
        return {id,phoneHash:row.phone_hash}
      })
    }
    const db=this.db!;db.exec('BEGIN IMMEDIATE')
    try{
      const row=db.prepare('SELECT phone_hash,state FROM free_trials WHERE session_hash=?').get(sessionHash) as any
      if(!row)throw new FreeTrialAccessError('Confirme seu número no WhatsApp para usar a criação grátis.')
      if(row.state==='spent')throw new FreeTrialAccessError('Seu crédito grátis já foi usado. Escolha um plano para continuar.')
      if(row.state!=='available')throw new FreeTrialAccessError('Sua criação grátis já está reservada ou aguardando entrega.')
      db.prepare("UPDATE free_trials SET state='reserved',reservation_id=?,reservation_expires=? WHERE session_hash=?").run(id,now+900_000,sessionHash)
      db.exec('COMMIT');return {id,phoneHash:row.phone_hash}
    }catch(error){db.exec('ROLLBACK');throw error}
  }
  async reserveForPhone(phoneHash:string):Promise<FreeTrialReservation|null>{
    if(!/^[a-f0-9]{64}$/.test(phoneHash))return null
    const now=this.now(),id=opaque()
    if(this.postgres){
      return transaction(async client=>{
        await client.query(`UPDATE figuraria_free_trials SET state='available',reservation_id=NULL,reservation_expires=NULL,
          delivery_code_hash=NULL,delivery_code=NULL,delivery_expires=NULL,delivery_sticker=NULL,delivery_audio=NULL,delivery_duration=NULL
          WHERE phone_hash=$1 AND ((state='reserved' AND reservation_expires<=$2) OR (state='pending' AND delivery_expires<=$2))`,[phoneHash,now])
        const result=await client.query<{state:string}>('SELECT state FROM figuraria_free_trials WHERE phone_hash=$1 FOR UPDATE',[phoneHash])
        if(result.rows[0]?.state!=='available')return null
        const updated=await client.query("UPDATE figuraria_free_trials SET state='reserved',reservation_id=$1,reservation_expires=$2 WHERE phone_hash=$3 AND state='available' RETURNING phone_hash",[id,now+900_000,phoneHash])
        return updated.rowCount?{id,phoneHash}:null
      })
    }
    const db=this.db!;db.exec('BEGIN IMMEDIATE')
    try{
      db.prepare(`UPDATE free_trials SET state='available',reservation_id=NULL,reservation_expires=NULL,delivery_code_hash=NULL,
        delivery_code=NULL,delivery_expires=NULL,delivery_sticker=NULL,delivery_audio=NULL,delivery_duration=NULL
        WHERE phone_hash=? AND ((state='reserved' AND reservation_expires<=?) OR (state='pending' AND delivery_expires<=?))`).run(phoneHash,now,now)
      const row=db.prepare('SELECT state FROM free_trials WHERE phone_hash=?').get(phoneHash) as any
      if(row?.state!=='available'){db.exec('COMMIT');return null}
      const updated=db.prepare("UPDATE free_trials SET state='reserved',reservation_id=?,reservation_expires=? WHERE phone_hash=? AND state='available'").run(id,now+900_000,phoneHash)
      db.exec('COMMIT');return updated.changes?{id,phoneHash}:null
    }catch(error){db.exec('ROLLBACK');throw error}
  }
  async finishPhoneReservation(id:string,phoneHash:string,success:boolean){
    const now=this.now(),directHash=sha('direct-command:'+id)
    if(this.postgres){
      if(success)await pool.query(`UPDATE figuraria_free_trials SET state='spent',used_at=$1,reservation_expires=NULL,
        delivery_code_hash=$2,delivery_code=NULL,delivery_expires=NULL,delivery_sticker=NULL,delivery_audio=NULL,delivery_duration=NULL
        WHERE reservation_id=$3 AND phone_hash=$4 AND state='reserved'`,[now,directHash,id,phoneHash])
      else await pool.query(`UPDATE figuraria_free_trials SET state='available',reservation_id=NULL,reservation_expires=NULL
        WHERE reservation_id=$1 AND phone_hash=$2 AND state='reserved'`,[id,phoneHash])
      return
    }
    if(success)this.db!.prepare(`UPDATE free_trials SET state='spent',used_at=?,reservation_expires=NULL,delivery_code_hash=?,delivery_code=NULL,
      delivery_expires=NULL,delivery_sticker=NULL,delivery_audio=NULL,delivery_duration=NULL WHERE reservation_id=? AND phone_hash=? AND state='reserved'`)
      .run(now,directHash,id,phoneHash)
    else this.db!.prepare("UPDATE free_trials SET state='available',reservation_id=NULL,reservation_expires=NULL WHERE reservation_id=? AND phone_hash=? AND state='reserved'")
      .run(id,phoneHash)
  }
  async finishReservation(id:string,success:boolean){
    const now=this.now()
    if(this.postgres){
      await pool.query(success
        ?"UPDATE figuraria_free_trials SET reservation_expires=$1 WHERE reservation_id=$2 AND state='reserved'"
        :"UPDATE figuraria_free_trials SET state='available',reservation_id=NULL,reservation_expires=NULL WHERE reservation_id=$1 AND state='reserved'",
      success?[now+3_600_000,id]:[id]);return
    }
    this.db!.prepare(success
      ?"UPDATE free_trials SET reservation_expires=? WHERE reservation_id=? AND state='reserved'"
      :"UPDATE free_trials SET state='available',reservation_id=NULL,reservation_expires=NULL WHERE reservation_id=? AND state='reserved'")
      .run(...(success?[now+3_600_000,id]:[id]))
  }
  async receipt(session:string,reservation:FreeTrialReservation,outputs:{type:string,bytes:Buffer}[]):Promise<string>{
    const id=opaque(),digest=outputDigest(outputs),now=this.now(),sessionHash=sha(session)
    if(this.postgres){
      const result=await pool.query(`INSERT INTO figuraria_free_trial_receipts(id,phone_hash,reservation_id,digest,created,expires_at)
        SELECT $1,phone_hash,$2,$3,$4,$5 FROM figuraria_free_trials WHERE phone_hash=$6 AND session_hash=$7 AND reservation_id=$2 AND state='reserved' AND reservation_expires>$4 RETURNING id`,
        [id,reservation.id,digest,now,now+3_600_000,reservation.phoneHash,sessionHash])
      if(!result.rowCount)throw Error('A criação grátis expirou. Confirme o número novamente.')
      return id
    }
    const result=this.db!.prepare(`INSERT INTO free_trial_receipts(id,phone_hash,reservation_id,digest,created,expires_at)
      SELECT ?,phone_hash,?,?,?,? FROM free_trials WHERE phone_hash=? AND session_hash=? AND reservation_id=? AND state='reserved' AND reservation_expires>?`)
      .run(id,reservation.id,digest,now,now+3_600_000,reservation.phoneHash,sessionHash,reservation.id,now)
    if(!result.changes)throw Error('A criação grátis expirou. Confirme o número novamente.')
    return id
  }
  async beginDelivery(session:string,receiptId:unknown,outputs:{type:string,bytes:Buffer}[],duration=5):Promise<{code:string,reservationId:string}|null>{
    if(typeof receiptId!=='string'||!/^[a-f0-9]{64}$/.test(session))return null
    const sticker=outputs.find(x=>x.type==='sticker')?.bytes
    if(!sticker)return null
    const audio=outputs.find(x=>x.type==='audio')?.bytes??null
    const safeDuration=Math.max(1,Math.min(20,Number(duration)||5))
    const sessionHash=sha(session),digest=outputDigest(outputs),now=this.now()
    for(let attempt=0;attempt<5;attempt++){
      const code=makeShortCode(),codeHash=freeTrialCodeHash(code)
      try{
        if(this.postgres){
          const result=await transaction(async client=>{
            const receipt=await client.query<{reservation_id:string,phone_hash:string}>('SELECT r.reservation_id,r.phone_hash FROM figuraria_free_trial_receipts r JOIN figuraria_free_trials t USING(phone_hash) WHERE r.id=$1 AND r.digest=$2 AND r.expires_at>$3 AND r.used_at IS NULL AND r.phone_hash=t.phone_hash AND t.session_hash=$4 AND t.state=\'reserved\' AND t.reservation_id=r.reservation_id AND t.reservation_expires>$3 FOR UPDATE OF r,t',[receiptId,digest,now,sessionHash])
            const row=receipt.rows[0];if(!row)return null
            const updated=await client.query("UPDATE figuraria_free_trials SET state='pending',delivery_code_hash=$1,delivery_code=$2,delivery_expires=$3,delivery_sticker=$4,delivery_audio=$5,delivery_duration=$6 WHERE reservation_id=$7 AND state='reserved' RETURNING reservation_id",[codeHash,code,now+600_000,sticker,audio,safeDuration,row.reservation_id])
            if(!updated.rowCount)return null
            const marked=await client.query('UPDATE figuraria_free_trial_receipts SET used_at=$1 WHERE id=$2 AND used_at IS NULL',[now,receiptId])
            if(!marked.rowCount)throw Error('A criação grátis já foi preparada para entrega.')
            return {code,reservationId:row.reservation_id}
          })
          if(result)return result
          return null
        }
        const db=this.db!;db.exec('BEGIN IMMEDIATE')
        try{
          const receipt=db.prepare(`SELECT r.reservation_id,r.phone_hash FROM free_trial_receipts r JOIN free_trials t USING(phone_hash)
            WHERE r.id=? AND r.digest=? AND r.expires_at>? AND r.used_at IS NULL AND t.session_hash=? AND t.state='reserved' AND t.reservation_id=r.reservation_id AND t.reservation_expires>?`).get(receiptId,digest,now,sessionHash,now) as any
          if(!receipt){db.exec('COMMIT');return null}
          const updated=db.prepare("UPDATE free_trials SET state='pending',delivery_code_hash=?,delivery_code=?,delivery_expires=?,delivery_sticker=?,delivery_audio=?,delivery_duration=? WHERE reservation_id=? AND state='reserved'").run(codeHash,code,now+600_000,sticker,audio,safeDuration,receipt.reservation_id)
          if(!updated.changes){db.exec('COMMIT');return null}
          const marked=db.prepare('UPDATE free_trial_receipts SET used_at=? WHERE id=? AND used_at IS NULL').run(now,receiptId)
          if(!marked.changes)throw Error('A criação grátis já foi preparada para entrega.')
          db.exec('COMMIT');return {code,reservationId:String(receipt.reservation_id)}
        }catch(error){db.exec('ROLLBACK');throw error}
      }catch(error){
        if(/unique|duplicate/i.test(error instanceof Error?error.message:''))continue
        throw error
      }
    }
    return null
  }
  async cancelDelivery(reservationId:string,receiptId:string,code:string){
    const now=this.now(),codeHash=freeTrialCodeHash(code)
    if(this.postgres){
      await transaction(async client=>{
        await client.query("UPDATE figuraria_free_trials SET state='reserved',delivery_code_hash=NULL,delivery_code=NULL,delivery_expires=NULL,delivery_sticker=NULL,delivery_audio=NULL,delivery_duration=NULL,reservation_expires=$1 WHERE reservation_id=$2 AND delivery_code_hash=$3 AND state='pending'",[now+3_600_000,reservationId,codeHash])
        await client.query('UPDATE figuraria_free_trial_receipts SET used_at=NULL WHERE id=$1 AND reservation_id=$2',[receiptId,reservationId])
      });return
    }
    const db=this.db!;db.exec('BEGIN IMMEDIATE')
    try{db.prepare("UPDATE free_trials SET state='reserved',delivery_code_hash=NULL,delivery_code=NULL,delivery_expires=NULL,delivery_sticker=NULL,delivery_audio=NULL,delivery_duration=NULL,reservation_expires=? WHERE reservation_id=? AND delivery_code_hash=? AND state='pending'").run(now+3_600_000,reservationId,codeHash)
      db.prepare('UPDATE free_trial_receipts SET used_at=NULL WHERE id=? AND reservation_id=?').run(receiptId,reservationId);db.exec('COMMIT')}
    catch(error){db.exec('ROLLBACK');throw error}
  }
  private senderMatchesPhoneHash(expectedHash:string,senderPhone:string,senderJids:string[],countryCallingCode:string,recipientJidHashes:unknown){
    const knownJids=new Set(readJidHashes(recipientJidHashes))
    for(const candidate of senderJids){
      const jid=normalizeWhatsAppJid(candidate)
      if(jid&&knownJids.has(freeTrialJidHash(jid)))return true
    }
    let digits=senderPhone.replace(/\D/g,'')
    if(digits.startsWith('00'))digits=digits.slice(2)
    digits=digits.replace(/^0+/,'')
    if(!/^[1-9]\d{7,14}$/.test(digits))return false
    const callingCode=/^[1-9]\d{0,2}$/.test(countryCallingCode)?countryCallingCode:'55'
    const candidates=new Set([digits])
    if(/^[1-9]\d{6,11}$/.test(digits)&&digits.length+callingCode.length<=15)candidates.add(callingCode+digits)
    return [...candidates].some(candidate=>freeTrialPhoneHash(candidate)===expectedHash)
  }
  async authorizeDelivery(reservationId:string,codeHash:string,senderPhone:string,senderJids:string[]=[]):Promise<boolean>{
    const now=this.now()
    if(this.postgres){
      return transaction(async client=>{
        const selected=await client.query<{phone_hash:string,country_calling_code:string,recipient_jid_hashes:string[]}>(
          "SELECT phone_hash,country_calling_code,recipient_jid_hashes FROM figuraria_free_trials WHERE reservation_id=$1 AND delivery_code_hash=$2 AND state='pending' AND delivery_expires>$3 FOR UPDATE",
          [reservationId,codeHash,now])
        const row=selected.rows[0]
        if(!row||!this.senderMatchesPhoneHash(row.phone_hash,senderPhone,senderJids,row.country_calling_code,row.recipient_jid_hashes))return false
        const updated=await client.query(
          "UPDATE figuraria_free_trials SET delivery_expires=GREATEST(delivery_expires,$1) WHERE reservation_id=$2 AND delivery_code_hash=$3 AND state='pending' AND delivery_expires>$4 AND phone_hash=$5 RETURNING phone_hash",
          [now+3_600_000,reservationId,codeHash,now,row.phone_hash])
        return Boolean(updated.rowCount)
      })
    }
    const db=this.db!;db.exec('BEGIN IMMEDIATE')
    try{
      const row=db.prepare("SELECT phone_hash,country_calling_code,recipient_jid_hashes FROM free_trials WHERE reservation_id=? AND delivery_code_hash=? AND state='pending' AND delivery_expires>?").get(reservationId,codeHash,now) as any
      if(!row||!this.senderMatchesPhoneHash(String(row.phone_hash),senderPhone,senderJids,String(row.country_calling_code),row.recipient_jid_hashes)){db.exec('COMMIT');return false}
      const updated=db.prepare("UPDATE free_trials SET delivery_expires=MAX(delivery_expires,?) WHERE reservation_id=? AND delivery_code_hash=? AND state='pending' AND delivery_expires>? AND phone_hash=? RETURNING phone_hash")
        .get(now+3_600_000,reservationId,codeHash,now,row.phone_hash)
      db.exec('COMMIT');return Boolean(updated)
    }catch(error){db.exec('ROLLBACK');throw error}
  }
  async pendingDelivery(codeHash:string,senderPhone:string,senderJids:string[]=[]):Promise<{reservationId:string,sticker:Buffer|null,audio:Buffer|null,duration:number}|null>{
    const now=this.now()
    if(this.postgres){
      const result=await pool.query<{reservation_id:string,phone_hash:string,country_calling_code:string,recipient_jid_hashes:string[],delivery_sticker:Buffer|null,delivery_audio:Buffer|null,delivery_duration:number|null}>(
        "SELECT reservation_id,phone_hash,country_calling_code,recipient_jid_hashes,delivery_sticker,delivery_audio,delivery_duration FROM figuraria_free_trials WHERE delivery_code_hash=$1 AND state='pending' AND delivery_expires>$2",
        [codeHash,now])
      const row=result.rows[0]
      if(!row||!this.senderMatchesPhoneHash(row.phone_hash,senderPhone,senderJids,row.country_calling_code,row.recipient_jid_hashes))return null
      return {reservationId:row.reservation_id,sticker:row.delivery_sticker?Buffer.from(row.delivery_sticker):null,
        audio:row.delivery_audio?Buffer.from(row.delivery_audio):null,duration:Number(row.delivery_duration)||5}
    }
    const row=this.db!.prepare("SELECT reservation_id,phone_hash,country_calling_code,recipient_jid_hashes,delivery_sticker,delivery_audio,delivery_duration FROM free_trials WHERE delivery_code_hash=? AND state='pending' AND delivery_expires>?").get(codeHash,now) as any
    if(!row||!this.senderMatchesPhoneHash(String(row.phone_hash),senderPhone,senderJids,String(row.country_calling_code),row.recipient_jid_hashes))return null
    return {reservationId:String(row.reservation_id),sticker:row.delivery_sticker?Buffer.from(row.delivery_sticker):null,
      audio:row.delivery_audio?Buffer.from(row.delivery_audio):null,duration:Number(row.delivery_duration)||5}
  }
  async restoreCreditIfMediaMissing(session:string,reservationId:string,codeHash:string):Promise<boolean>{
    if(!/^[a-f0-9]{64}$/.test(session))return false
    const sessionHash=sha(session)
    if(this.postgres){
      const result=await pool.query("UPDATE figuraria_free_trials SET state='available',reservation_id=NULL,reservation_expires=NULL,delivery_code_hash=NULL,delivery_code=NULL,delivery_expires=NULL,delivery_sticker=NULL,delivery_audio=NULL,delivery_duration=NULL WHERE session_hash=$1 AND reservation_id=$2 AND delivery_code_hash=$3 AND state='pending' AND delivery_sticker IS NULL RETURNING phone_hash",[sessionHash,reservationId,codeHash])
      return Boolean(result.rowCount)
    }
    const result=this.db!.prepare("UPDATE free_trials SET state='available',reservation_id=NULL,reservation_expires=NULL,delivery_code_hash=NULL,delivery_code=NULL,delivery_expires=NULL,delivery_sticker=NULL,delivery_audio=NULL,delivery_duration=NULL WHERE session_hash=? AND reservation_id=? AND delivery_code_hash=? AND state='pending' AND delivery_sticker IS NULL RETURNING phone_hash").get(sessionHash,reservationId,codeHash)
    return Boolean(result)
  }
  async restoreCreditForMissingMedia(codeHash:string,senderPhone:string,senderJids:string[]=[]):Promise<boolean>{
    if(this.postgres){
      return transaction(async client=>{
        const selected=await client.query<{reservation_id:string,phone_hash:string,country_calling_code:string,recipient_jid_hashes:string[]}>(
          "SELECT reservation_id,phone_hash,country_calling_code,recipient_jid_hashes FROM figuraria_free_trials WHERE delivery_code_hash=$1 AND state='pending' AND delivery_sticker IS NULL FOR UPDATE",[codeHash])
        const row=selected.rows[0]
        if(!row||!this.senderMatchesPhoneHash(row.phone_hash,senderPhone,senderJids,row.country_calling_code,row.recipient_jid_hashes))return false
        const updated=await client.query(
          "UPDATE figuraria_free_trials SET state='available',reservation_id=NULL,reservation_expires=NULL,delivery_code_hash=NULL,delivery_code=NULL,delivery_expires=NULL,delivery_sticker=NULL,delivery_audio=NULL,delivery_duration=NULL WHERE reservation_id=$1 AND delivery_code_hash=$2 AND phone_hash=$3 AND state='pending' AND delivery_sticker IS NULL RETURNING phone_hash",
          [row.reservation_id,codeHash,row.phone_hash])
        return Boolean(updated.rowCount)
      })
    }
    const db=this.db!;db.exec('BEGIN IMMEDIATE')
    try{
      const row=db.prepare("SELECT reservation_id,phone_hash,country_calling_code,recipient_jid_hashes FROM free_trials WHERE delivery_code_hash=? AND state='pending' AND delivery_sticker IS NULL").get(codeHash) as any
      if(!row||!this.senderMatchesPhoneHash(String(row.phone_hash),senderPhone,senderJids,String(row.country_calling_code),row.recipient_jid_hashes)){db.exec('COMMIT');return false}
      const updated=db.prepare("UPDATE free_trials SET state='available',reservation_id=NULL,reservation_expires=NULL,delivery_code_hash=NULL,delivery_code=NULL,delivery_expires=NULL,delivery_sticker=NULL,delivery_audio=NULL,delivery_duration=NULL WHERE reservation_id=? AND delivery_code_hash=? AND phone_hash=? AND state='pending' AND delivery_sticker IS NULL RETURNING phone_hash")
        .get(row.reservation_id,codeHash,row.phone_hash)
      db.exec('COMMIT');return Boolean(updated)
    }catch(error){db.exec('ROLLBACK');throw error}
  }
  async completeRedemption(reservationId:string,codeHash:string,senderPhone:string,senderJids:string[]=[]):Promise<boolean>{
    const now=this.now()
    if(this.postgres){
      return transaction(async client=>{
        const selected=await client.query<{phone_hash:string,country_calling_code:string,recipient_jid_hashes:string[],state:string}>(
          "SELECT phone_hash,country_calling_code,recipient_jid_hashes,state FROM figuraria_free_trials WHERE reservation_id=$1 AND delivery_code_hash=$2 AND state IN ('pending','spent') FOR UPDATE",
          [reservationId,codeHash])
        const row=selected.rows[0]
        if(!row||!this.senderMatchesPhoneHash(row.phone_hash,senderPhone,senderJids,row.country_calling_code,row.recipient_jid_hashes))return false
        if(row.state==='spent')return true
        const updated=await client.query(
          "UPDATE figuraria_free_trials SET state='spent',used_at=$1,delivery_code=NULL,delivery_sticker=NULL,delivery_audio=NULL,delivery_duration=NULL WHERE reservation_id=$2 AND delivery_code_hash=$3 AND phone_hash=$4 AND state='pending' RETURNING phone_hash",
          [now,reservationId,codeHash,row.phone_hash])
        return Boolean(updated.rowCount)
      })
    }
    const db=this.db!;db.exec('BEGIN IMMEDIATE')
    try{
      const row=db.prepare("SELECT phone_hash,country_calling_code,recipient_jid_hashes,state FROM free_trials WHERE reservation_id=? AND delivery_code_hash=? AND state IN ('pending','spent')").get(reservationId,codeHash) as any
      if(!row||!this.senderMatchesPhoneHash(String(row.phone_hash),senderPhone,senderJids,String(row.country_calling_code),row.recipient_jid_hashes)){db.exec('COMMIT');return false}
      if(row.state==='spent'){db.exec('COMMIT');return true}
      const updated=db.prepare("UPDATE free_trials SET state='spent',used_at=?,delivery_code=NULL,delivery_sticker=NULL,delivery_audio=NULL,delivery_duration=NULL WHERE reservation_id=? AND delivery_code_hash=? AND phone_hash=? AND state='pending' RETURNING phone_hash")
        .get(now,reservationId,codeHash,row.phone_hash)
      db.exec('COMMIT');return Boolean(updated)
    }catch(error){db.exec('ROLLBACK');throw error}
  }
  async renewUsedCredit(phoneHash:string):Promise<'renewed'|'not-found'|'not-spent'>{
    const sessionHash=sha(opaque())
    if(this.postgres){
      await this.pgReady()
      return transaction(async client=>{
        const existing=await client.query<{state:string}>('SELECT state FROM figuraria_free_trials WHERE phone_hash=$1 FOR UPDATE',[phoneHash])
        const row=existing.rows[0]
        if(!row)return 'not-found'
        if(row.state!=='spent')return 'not-spent'
        await client.query("UPDATE figuraria_free_trials SET session_hash=$1,state='available',reservation_id=NULL,reservation_expires=NULL,delivery_code_hash=NULL,delivery_code=NULL,delivery_expires=NULL,delivery_sticker=NULL,delivery_audio=NULL,delivery_duration=NULL,used_at=NULL WHERE phone_hash=$2",[sessionHash,phoneHash])
        await client.query('DELETE FROM figuraria_free_trial_challenges WHERE phone_hash=$1',[phoneHash])
        return 'renewed'
      })
    }
    const db=this.db!;db.exec('BEGIN IMMEDIATE')
    try{
      const row=db.prepare('SELECT state FROM free_trials WHERE phone_hash=?').get(phoneHash) as any
      if(!row){db.exec('COMMIT');return 'not-found'}
      if(row.state!=='spent'){db.exec('COMMIT');return 'not-spent'}
      db.prepare("UPDATE free_trials SET session_hash=?,state='available',reservation_id=NULL,reservation_expires=NULL,delivery_code_hash=NULL,delivery_code=NULL,delivery_expires=NULL,delivery_sticker=NULL,delivery_audio=NULL,delivery_duration=NULL,used_at=NULL WHERE phone_hash=?").run(sessionHash,phoneHash)
      db.prepare('DELETE FROM free_trial_challenges WHERE phone_hash=?').run(phoneHash)
      db.exec('COMMIT');return 'renewed'
    }catch(error){db.exec('ROLLBACK');throw error}
  }
  async releaseDelivery(reservationId:string,codeHash:string,senderPhone:string,senderJids:string[]=[]):Promise<boolean>{
    if(this.postgres){
      return transaction(async client=>{
        const selected=await client.query<{phone_hash:string,country_calling_code:string,recipient_jid_hashes:string[]}>(
          "SELECT phone_hash,country_calling_code,recipient_jid_hashes FROM figuraria_free_trials WHERE reservation_id=$1 AND delivery_code_hash=$2 AND state='pending' FOR UPDATE",
          [reservationId,codeHash])
        const row=selected.rows[0]
        if(!row||!this.senderMatchesPhoneHash(row.phone_hash,senderPhone,senderJids,row.country_calling_code,row.recipient_jid_hashes))return false
        const updated=await client.query(
          "UPDATE figuraria_free_trials SET state='available',reservation_id=NULL,reservation_expires=NULL,delivery_code_hash=NULL,delivery_code=NULL,delivery_expires=NULL,delivery_sticker=NULL,delivery_audio=NULL,delivery_duration=NULL WHERE reservation_id=$1 AND delivery_code_hash=$2 AND phone_hash=$3 AND state='pending' RETURNING phone_hash",
          [reservationId,codeHash,row.phone_hash])
        return Boolean(updated.rowCount)
      })
    }
    const db=this.db!;db.exec('BEGIN IMMEDIATE')
    try{
      const row=db.prepare("SELECT phone_hash,country_calling_code,recipient_jid_hashes FROM free_trials WHERE reservation_id=? AND delivery_code_hash=? AND state='pending'").get(reservationId,codeHash) as any
      if(!row||!this.senderMatchesPhoneHash(String(row.phone_hash),senderPhone,senderJids,String(row.country_calling_code),row.recipient_jid_hashes)){db.exec('COMMIT');return false}
      const updated=db.prepare("UPDATE free_trials SET state='available',reservation_id=NULL,reservation_expires=NULL,delivery_code_hash=NULL,delivery_code=NULL,delivery_expires=NULL,delivery_sticker=NULL,delivery_audio=NULL,delivery_duration=NULL WHERE reservation_id=? AND delivery_code_hash=? AND phone_hash=? AND state='pending' RETURNING phone_hash")
        .get(reservationId,codeHash,row.phone_hash)
      db.exec('COMMIT');return Boolean(updated)
    }catch(error){db.exec('ROLLBACK');throw error}
  }
}

let instance:FreeTrialStore|undefined
export function freeTrialStore(){
  if(!instance){
    const driver=process.env.CAKTO_STORAGE_DRIVER||(process.env.CAKTO_DATABASE_PATH?'sqlite':process.env.NODE_ENV==='production'||process.env.DATABASE_URL?'postgres':'sqlite')
    if(driver==='postgres'&&process.env.DATABASE_URL)instance=new FreeTrialStore({postgres:true})
    else if(driver==='sqlite'&&process.env.NODE_ENV!=='production')instance=new FreeTrialStore({postgres:false,file:process.env.FREE_TRIAL_DATABASE_PATH||'.local-billing/free-trials.sqlite'})
    else throw Error('Configure o armazenamento PostgreSQL do crédito grátis.')
  }
  return instance
}


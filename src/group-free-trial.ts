import {createHash, randomBytes} from 'node:crypto'
import {existsSync, mkdirSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {pool, transaction} from './db.ts'
import {encryptDelivery, decryptDelivery} from './cakto.ts'
import {freeTrialPhoneHash} from './free-trial-store.ts'
import {commandPhoneVariants} from './whatsapp-command-access.ts'
import {issueReferralInvite,recordReferral} from './referrals.ts'

export const freeTrialGroupUrl = 'https://chat.whatsapp.com/JBPZEf5eTdr4DKIV0HEsX3'
export const freeTrialGroupInvite = 'JBPZEf5eTdr4DKIV0HEsX3'
type Output = {type:string,mime:string,filename:string,bytes:Buffer,duration?:number}
type SavedOutput = Omit<Output,'bytes'> & {bytes:string}
const hash = (value:string) => createHash('sha256').update(value).digest('hex')
export function normalizeGroupTrialCode(value:unknown) {
  if(typeof value !== 'string') return ''
  const text=value.replace(/[\u200B-\u200D\uFEFF]/g,'').trim().toUpperCase()
  return /(?:^|[^A-Z0-9])(FGN-[A-F0-9]{24})(?![A-Z0-9])/.exec(text)?.[1]||''
}
export function isAllowedFreeTrialGroupMessage(value:unknown,allowReferralCommand=false){
  if(typeof value!=='string')return false
  return Boolean(normalizeGroupTrialCode(value))||(allowReferralCommand&&value.trim().toLowerCase()==='.indicar')
}
export function isModeratableFreeTrialGroupMessage(message:unknown,content:unknown){
  if(!message||typeof message!=='object'||!content||typeof content!=='object')return false
  const event=message as {messageStubType?:unknown}
  if(typeof event.messageStubType==='number'&&event.messageStubType!==0)return false
  const normalized=content as Record<string,unknown>
  return Object.keys(normalized).length>0&&!('protocolMessage' in normalized)&&!('groupStatusMessage' in normalized)&&
    !('senderKeyDistributionMessage' in normalized)
}
const postgres = () => Boolean(process.env.DATABASE_URL || process.env.NODE_ENV==='production')
const groupDeliveryLeaseMs=90_000
let database:DatabaseSync|undefined
function local() {
  if(!database) {
    mkdirSync('.local-billing',{recursive:true})
    database=new DatabaseSync('.local-billing/group-free-trials.sqlite')
    database.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS group_free_codes (
        code_hash TEXT PRIMARY KEY, payload TEXT NOT NULL, expires INTEGER NOT NULL, state TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS group_free_uses (
        phone_hash TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE, state TEXT NOT NULL, created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS group_free_renewals (
        phone_hash TEXT PRIMARY KEY, granted_at INTEGER NOT NULL, claimed_code_hash TEXT);`)
  }
  return database
}

export async function createGroupFreeTrial(outputs:Output[],duration:number,referralCode='') {
  if(!Number.isFinite(duration)||duration>10||duration<0)throw Error('A figurinha grátis pode ter até 10 segundos.')
  const code='FGN-'+randomBytes(12).toString('hex').toUpperCase()
  const codeHash=hash(code)
  const payload=encryptDelivery({outputs:outputs.map(x=>({...x,bytes:x.bytes.toString('base64')})),duration},'group-free:'+codeHash)
  const expires=Date.now()+30*60_000
  if(postgres()) {
    await pool.query('DELETE FROM group_free_codes WHERE expires<$1',[Date.now()])
    await pool.query(`INSERT INTO group_free_codes(code_hash,payload,expires,state,referral_code)
      VALUES($1,$2,$3,'pending',(SELECT code FROM figuraria_referral_invites WHERE code=$4))`,[codeHash,payload,expires,referralCode])
    try{await pool.query("SELECT pg_notify('figuraria_group_free_created',$1)",[codeHash])}
    catch{console.warn('[resgate grátis] Não foi possível iniciar a preparação antecipada da mídia.')}
  } else {
    local().prepare('DELETE FROM group_free_codes WHERE expires<?').run(Date.now())
    local().prepare("INSERT INTO group_free_codes(code_hash,payload,expires,state) VALUES(?,?,?,'pending')").run(codeHash,payload,expires)
  }
  return {code,url:freeTrialGroupUrl,free:true}
}

export async function loadPendingGroupFreeTrialForPreparation(codeHash:string){
  if(!postgres()||! /^[a-f0-9]{64}$/.test(codeHash))return null
  const row=(await pool.query<{payload:string,expires:string}>(
    "SELECT payload,expires FROM group_free_codes WHERE code_hash=$1 AND state='pending' AND expires>$2",
    [codeHash,Date.now()])).rows[0]
  if(!row)return null
  try{
    const value=decryptDelivery<{outputs:SavedOutput[],duration:number}>(row.payload,'group-free:'+codeHash)
    if(!Array.isArray(value.outputs)||!value.outputs.some(item=>item.type==='sticker'))return null
    const outputs=value.outputs.map(item=>({...item,bytes:Buffer.from(item.bytes,'base64')}))
    if(outputs.some(item=>!item.bytes.length))return null
    return {outputs,duration:Number(value.duration)||10,expiresAt:Number(row.expires)}
  }catch{return null}
}

// The phone and code are claimed together before sending. An uncertain send stays
// claimed so a reconnect cannot deliver the same free sticker twice.
function phoneIdentity(phone:string) {
  if(typeof phone!=='string'||!/^[+\d\s().-]+$/.test(phone))throw Error('Informe o número com DDI e DDD.')
  const digits=phone.replace(/\D/g,'')
  if(!/^[1-9]\d{7,14}$/.test(digits))throw Error('Informe o número com DDI e DDD.')
  const hashes=[...new Set(commandPhoneVariants(digits).map(freeTrialPhoneHash))].sort()
  if(!hashes.length)throw Error('Número inválido.')
  return {hashes,identity:hashes[0],phoneHash:freeTrialPhoneHash(digits)}
}
function legacyLocalUsed(hashes:string[]) {
  const oldPath='.local-billing/free-trials.sqlite'
  if(!existsSync(oldPath))return false
  const previous=new DatabaseSync(oldPath,{readOnly:true})
  try{
    const slots=hashes.map(()=>'?').join(',')
    return Boolean(previous.prepare("SELECT 1 FROM free_trials WHERE phone_hash IN ("+slots+") AND state='spent'").get(...hashes))
  }finally{previous.close()}
}
async function lockPhone(client:import('pg').PoolClient,identity:string) {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[identity])
}

// Each renewal releases one more redemption for the same phone.
export async function renewGroupFreeTrial(phone:string) {
  const {hashes,identity}=phoneIdentity(phone),now=Date.now()
  if(postgres()){
    return transaction(async client=>{
      await lockPhone(client,identity)
      const uses=(await client.query<{code_hash:string,state:string,created:string}>(
        'SELECT code_hash,state,created FROM group_free_uses WHERE phone_hash=ANY($1) FOR UPDATE',[hashes])).rows
      const legacy=await client.query("SELECT 1 FROM figuraria_free_trials WHERE phone_hash=ANY($1) AND state='spent' LIMIT 1",[hashes])
      const grant=(await client.query<{claimed_code_hash:string|null}>('SELECT claimed_code_hash FROM group_free_renewals WHERE phone_hash=$1 FOR UPDATE',[identity])).rows[0]
      if(uses.some(u=>u.state==='claimed'&&now-Number(u.created)<groupDeliveryLeaseMs))return 'busy' as const
      if(grant&&!grant.claimed_code_hash&&!uses.length)return 'available' as const
      if(!uses.length&&!legacy.rowCount)return 'not-found' as const
      if(uses.length){
        await client.query('DELETE FROM group_free_codes WHERE code_hash=ANY($1)',[uses.map(u=>u.code_hash)])
        await client.query('DELETE FROM group_free_uses WHERE phone_hash=ANY($1)',[hashes])
      }
      await client.query(`INSERT INTO group_free_renewals(phone_hash,granted_at,claimed_code_hash) VALUES($1,$2,NULL)
        ON CONFLICT(phone_hash) DO UPDATE SET granted_at=EXCLUDED.granted_at,claimed_code_hash=NULL`,[identity,now])
      return 'renewed' as const
    })
  }
  const db=local(),slots=hashes.map(()=>'?').join(',')
  db.exec('BEGIN IMMEDIATE')
  try{
    const uses=db.prepare('SELECT code_hash,state,created FROM group_free_uses WHERE phone_hash IN ('+slots+')').all(...hashes) as any[]
    const grant=db.prepare('SELECT claimed_code_hash FROM group_free_renewals WHERE phone_hash=?').get(identity) as any
    if(uses.some(u=>u.state==='claimed'&&now-Number(u.created)<groupDeliveryLeaseMs)){db.exec('COMMIT');return 'busy' as const}
    if(grant&&!grant.claimed_code_hash&&!uses.length){db.exec('COMMIT');return 'available' as const}
    if(!uses.length&&!legacyLocalUsed(hashes)){db.exec('COMMIT');return 'not-found' as const}
    for(const use of uses)db.prepare('DELETE FROM group_free_codes WHERE code_hash=?').run(String(use.code_hash))
    db.prepare('DELETE FROM group_free_uses WHERE phone_hash IN ('+slots+')').run(...hashes)
    db.prepare(`INSERT INTO group_free_renewals(phone_hash,granted_at,claimed_code_hash) VALUES(?,?,NULL)
      ON CONFLICT(phone_hash) DO UPDATE SET granted_at=excluded.granted_at,claimed_code_hash=NULL`).run(identity,now)
    db.exec('COMMIT');return 'renewed' as const
  }catch(error){db.exec('ROLLBACK');throw error}
}

function groupClaimExpired(use:{state:string;created:string|number;expires:string|number|null},now:number){
  // Keep a live attempt even if the code expires during its upload. An
  // expired unconfirmed claim must not block that phone's next valid code.
  return use.state==='claimed'&&now-Number(use.created)>=groupDeliveryLeaseMs&&
    (use.expires===null||Number(use.expires)<=now)
}

function openGroupTrialOutputs(payload:string,codeHash:string):Output[]|undefined{
  try{
    const saved=decryptDelivery<{outputs:SavedOutput[]}>(payload,'group-free:'+codeHash)
    if(!Array.isArray(saved.outputs)||!saved.outputs.some(item=>item.type==='sticker'))return
    return saved.outputs.map(item=>({...item,bytes:Buffer.from(item.bytes,'base64')}))
  }catch{
    return
  }
}

export async function claimGroupFreeTrial(input:string,phone:string) {
  const code=normalizeGroupTrialCode(input)
  if(!code||!/^[1-9]\d{7,14}$/.test(phone))return {state:'invalid'} as const
  const {hashes,identity,phoneHash:initialHash}=phoneIdentity(phone)
  const codeHash=hash(code),now=Date.now()
  let phoneHash=initialHash,outputs:Output[]|undefined,resumed=false
  if(postgres()){
    const result=await transaction(async client=>{
      await lockPhone(client,identity)
      const row=(await client.query<{payload:string,state:string,expires:string}>(
        'SELECT payload,state,expires FROM group_free_codes WHERE code_hash=$1 FOR UPDATE',[codeHash])).rows[0]
      if(!row||row.state==='sent'||Number(row.expires)<=now)return {state:'invalid'} as const
      const uses=(await client.query<{phone_hash:string,code_hash:string,state:string,created:string,expires:string|null}>(
        'SELECT u.phone_hash,u.code_hash,u.state,u.created,c.expires FROM group_free_uses u LEFT JOIN group_free_codes c USING(code_hash) WHERE u.phone_hash=ANY($1) FOR UPDATE OF u',[hashes])).rows
      if(row.state==='claimed'){
        const use=uses.find(u=>u.code_hash===codeHash&&u.state==='claimed')
        if(!use)return {state:'invalid'} as const
        const decoded=openGroupTrialOutputs(row.payload,codeHash)
        if(!decoded)return {state:'unavailable'} as const
        const retryInMs=Number(use.created)+groupDeliveryLeaseMs-now
        if(retryInMs>0)return {state:'busy',retryInMs} as const
        await client.query('UPDATE group_free_uses SET created=$1 WHERE phone_hash=$2',[now,use.phone_hash])
        return {state:'claimed',outputs:decoded,resumed:true,phoneHash:use.phone_hash} as const
      }
      if(uses.some(use=>use.state==='sent'))return {state:'used'} as const
      const expired=uses.filter(use=>groupClaimExpired(use,now))
      if(expired.length<uses.length)return {state:'busy',retryInMs:null} as const
      for(const use of expired){
        await client.query('UPDATE group_free_renewals SET claimed_code_hash=NULL WHERE claimed_code_hash=$1',[use.code_hash])
        await client.query("DELETE FROM group_free_uses WHERE phone_hash=$1 AND code_hash=$2 AND state='claimed'",[use.phone_hash,use.code_hash])
      }
      const grant=(await client.query<{claimed_code_hash:string|null}>(
        'SELECT claimed_code_hash FROM group_free_renewals WHERE phone_hash=$1 FOR UPDATE',[identity])).rows[0]
      const old=await client.query("SELECT 1 FROM figuraria_free_trials WHERE phone_hash=ANY($1) AND state='spent' LIMIT 1",[hashes])
      if(old.rowCount&&(!grant||grant.claimed_code_hash))return {state:'used'} as const
      const decoded=openGroupTrialOutputs(row.payload,codeHash)
      if(!decoded)return {state:'unavailable'} as const
      await client.query("INSERT INTO group_free_uses(phone_hash,code_hash,state,created) VALUES($1,$2,'claimed',$3)",[initialHash,codeHash,now])
      if(grant&&!grant.claimed_code_hash)await client.query('UPDATE group_free_renewals SET claimed_code_hash=$1 WHERE phone_hash=$2',[codeHash,identity])
      await client.query("UPDATE group_free_codes SET state='claimed' WHERE code_hash=$1",[codeHash])
      return {state:'claimed',outputs:decoded,resumed:false,phoneHash:initialHash} as const
    })
    if(result.state!=='claimed')return result
    outputs=result.outputs;resumed=result.resumed;phoneHash=result.phoneHash
  }else{
    const db=local(),slots=hashes.map(()=>'?').join(',')
    db.exec('BEGIN IMMEDIATE')
    try{
      const row=db.prepare('SELECT payload,state,expires FROM group_free_codes WHERE code_hash=?').get(codeHash) as any
      if(!row||row.state==='sent'||Number(row.expires)<=now){db.exec('COMMIT');return {state:'invalid'} as const}
      const uses=db.prepare('SELECT u.*,c.expires FROM group_free_uses u LEFT JOIN group_free_codes c USING(code_hash) WHERE u.phone_hash IN ('+slots+')').all(...hashes) as any[]
      if(row.state==='claimed'){
        const use=uses.find(u=>u.code_hash===codeHash&&u.state==='claimed')
        if(!use){db.exec('COMMIT');return {state:'invalid'} as const}
        outputs=openGroupTrialOutputs(String(row.payload),codeHash)
        if(!outputs){db.exec('COMMIT');return {state:'unavailable'} as const}
        const retryInMs=Number(use.created)+groupDeliveryLeaseMs-now
        if(retryInMs>0){db.exec('COMMIT');return {state:'busy',retryInMs} as const}
        db.prepare('UPDATE group_free_uses SET created=? WHERE phone_hash=?').run(now,String(use.phone_hash))
        resumed=true;phoneHash=String(use.phone_hash)
      }else{
        if(uses.some(use=>use.state==='sent')){db.exec('COMMIT');return {state:'used'} as const}
        const expired=uses.filter(use=>groupClaimExpired(use,now))
        if(expired.length<uses.length){db.exec('COMMIT');return {state:'busy',retryInMs:null} as const}
        for(const use of expired){
          db.prepare('UPDATE group_free_renewals SET claimed_code_hash=NULL WHERE claimed_code_hash=?').run(use.code_hash)
          db.prepare("DELETE FROM group_free_uses WHERE phone_hash=? AND code_hash=? AND state='claimed'").run(use.phone_hash,use.code_hash)
        }
        const grant=db.prepare('SELECT claimed_code_hash FROM group_free_renewals WHERE phone_hash=?').get(identity) as any
        if(legacyLocalUsed(hashes)&&(!grant||grant.claimed_code_hash)){db.exec('COMMIT');return {state:'used'} as const}
        outputs=openGroupTrialOutputs(String(row.payload),codeHash)
        if(!outputs){db.exec('COMMIT');return {state:'unavailable'} as const}
        db.prepare("INSERT INTO group_free_uses(phone_hash,code_hash,state,created) VALUES(?,?,'claimed',?)").run(initialHash,codeHash,now)
        if(grant&&!grant.claimed_code_hash)db.prepare('UPDATE group_free_renewals SET claimed_code_hash=? WHERE phone_hash=?').run(codeHash,identity)
        db.prepare("UPDATE group_free_codes SET state='claimed' WHERE code_hash=?").run(codeHash)
      }
      db.exec('COMMIT')
    }catch(error){db.exec('ROLLBACK');throw error}
  }
  return {state:'claimed',codeHash,phoneHash,resumed,outputs:outputs!} as const
}

export async function releaseGroupFreeTrial(codeHash:string,phoneHash:string) {
  if(postgres()) {
    await transaction(async client=>{
      await client.query('UPDATE group_free_renewals SET claimed_code_hash=NULL WHERE claimed_code_hash=$1',[codeHash])
      await client.query("DELETE FROM group_free_uses WHERE phone_hash=$1 AND code_hash=$2 AND state='claimed'",[phoneHash,codeHash])
      await client.query("UPDATE group_free_codes SET state='pending' WHERE code_hash=$1 AND state='claimed'",[codeHash])
    })
  } else {
    const db=local()
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare('UPDATE group_free_renewals SET claimed_code_hash=NULL WHERE claimed_code_hash=?').run(codeHash)
      db.prepare("DELETE FROM group_free_uses WHERE phone_hash=? AND code_hash=? AND state='claimed'").run(phoneHash,codeHash)
      db.prepare("UPDATE group_free_codes SET state='pending' WHERE code_hash=? AND state='claimed'").run(codeHash)
      db.exec('COMMIT')
    } catch(error){db.exec('ROLLBACK');throw error}
  }
}

export async function groupTrialInvite(phone:string){
  return postgres()?transaction(client=>issueReferralInvite(client,phone)):''
}

export async function completeGroupFreeTrial(codeHash:string,phoneHash:string,phone:string) {
  if(postgres()) {
    return transaction(async client=>{
      const used=await client.query("UPDATE group_free_uses SET state='sent' WHERE phone_hash=$1 AND code_hash=$2 AND state='claimed'",[phoneHash,codeHash])
      if(!used.rowCount)return {inviteCode:'',referralCode:''}
      const sent=await client.query<{referral_code:string|null}>(
        "UPDATE group_free_codes SET state='sent',payload='' WHERE code_hash=$1 RETURNING referral_code",[codeHash])
      const referralCode=await recordReferral(client,phone,sent.rows[0]?.referral_code||'','sticker')
      const inviteCode=await issueReferralInvite(client,phone)
      return {inviteCode,referralCode}
    })
  }
  const db=local()
  db.exec('BEGIN IMMEDIATE')
  try{
    db.prepare("UPDATE group_free_uses SET state='sent' WHERE phone_hash=? AND code_hash=? AND state='claimed'").run(phoneHash,codeHash)
    db.prepare("UPDATE group_free_codes SET state='sent',payload='' WHERE code_hash=?").run(codeHash)
    db.exec('COMMIT')
    return {inviteCode:'',referralCode:''}
  }catch(error){db.exec('ROLLBACK');throw error}
}

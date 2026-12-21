import {createHash, randomBytes} from 'node:crypto'
import {existsSync, mkdirSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {pool, transaction} from './db.ts'
import {encryptDelivery, decryptDelivery} from './cakto.ts'
import {freeTrialPhoneHash} from './free-trial-store.ts'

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
const postgres = () => Boolean(process.env.DATABASE_URL || process.env.NODE_ENV==='production')
let database:DatabaseSync|undefined
function local() {
  if(!database) {
    mkdirSync('.local-billing',{recursive:true})
    database=new DatabaseSync('.local-billing/group-free-trials.sqlite')
    database.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS group_free_codes (
        code_hash TEXT PRIMARY KEY, payload TEXT NOT NULL, expires INTEGER NOT NULL, state TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS group_free_uses (
        phone_hash TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE, state TEXT NOT NULL, created INTEGER NOT NULL);`)
  }
  return database
}

export async function createGroupFreeTrial(outputs:Output[],duration:number) {
  if(!Number.isFinite(duration)||duration>10||duration<0)throw Error('A figurinha grátis pode ter até 10 segundos.')
  const code='FGN-'+randomBytes(12).toString('hex').toUpperCase()
  const codeHash=hash(code)
  const payload=encryptDelivery({outputs:outputs.map(x=>({...x,bytes:x.bytes.toString('base64')})),duration},'group-free:'+codeHash)
  const expires=Date.now()+30*60_000
  if(postgres()) {
    await pool.query('DELETE FROM group_free_codes WHERE expires<$1',[Date.now()])
    await pool.query("INSERT INTO group_free_codes(code_hash,payload,expires,state) VALUES($1,$2,$3,'pending')",[codeHash,payload,expires])
  } else {
    local().prepare('DELETE FROM group_free_codes WHERE expires<?').run(Date.now())
    local().prepare("INSERT INTO group_free_codes(code_hash,payload,expires,state) VALUES(?,?,?,'pending')").run(codeHash,payload,expires)
  }
  return {code,url:freeTrialGroupUrl,free:true}
}

// The phone and code are claimed together before sending. An uncertain send stays
// claimed so a reconnect cannot deliver the same free sticker twice.
export async function claimGroupFreeTrial(input:string,phone:string) {
  const code=normalizeGroupTrialCode(input)
  if(!code||!/^[1-9]\d{7,14}$/.test(phone))return {state:'invalid'} as const
  const codeHash=hash(code),phoneHash=freeTrialPhoneHash(phone),now=Date.now()
  const retryAfter=90_000
  let payload:string|undefined
  let resumed=false
  if(postgres()) {
    const result=await transaction(async client=>{
      const row=(await client.query<{payload:string,state:string,expires:string}>(
        'SELECT payload,state,expires FROM group_free_codes WHERE code_hash=$1 FOR UPDATE',[codeHash])).rows[0]
      if(!row||row.state==='sent'||Number(row.expires)<=now)return {state:'invalid'} as const
      if(row.state==='claimed'){
        const use=(await client.query<{code_hash:string,state:string,created:string}>(
          'SELECT code_hash,state,created FROM group_free_uses WHERE phone_hash=$1 FOR UPDATE',[phoneHash])).rows[0]
        if(!use||use.code_hash!==codeHash||use.state!=='claimed')return {state:'invalid'} as const
        if(now-Number(use.created)<retryAfter)return {state:'busy'} as const
        await client.query('UPDATE group_free_uses SET created=$1 WHERE phone_hash=$2',[now,phoneHash])
        return {state:'claimed',payload:row.payload,resumed:true} as const
      }
      const old=await client.query("SELECT 1 FROM figuraria_free_trials WHERE phone_hash=$1 AND state='spent'",[phoneHash])
      if(old.rowCount)return {state:'used'} as const
      const inserted=await client.query("INSERT INTO group_free_uses(phone_hash,code_hash,state,created) VALUES($1,$2,'claimed',$3) ON CONFLICT DO NOTHING RETURNING phone_hash",[phoneHash,codeHash,now])
      if(!inserted.rowCount){
        const existing=(await client.query<{state:string}>('SELECT state FROM group_free_uses WHERE phone_hash=$1',[phoneHash])).rows[0]
        return {state:existing?.state==='claimed'?'busy':'used'} as const
      }
      await client.query("UPDATE group_free_codes SET state='claimed' WHERE code_hash=$1",[codeHash])
      return {state:'claimed',payload:row.payload,resumed:false} as const
    })
    if(result.state!=='claimed')return result
    payload=result.payload;resumed=result.resumed
  } else {
    const db=local()
    db.exec('BEGIN IMMEDIATE')
    try {
      const row=db.prepare('SELECT payload,state,expires FROM group_free_codes WHERE code_hash=?').get(codeHash) as any
      if(!row||row.state==='sent'||Number(row.expires)<=now){db.exec('COMMIT');return {state:'invalid'} as const}
      if(row.state==='claimed'){
        const use=db.prepare('SELECT code_hash,state,created FROM group_free_uses WHERE phone_hash=?').get(phoneHash) as any
        if(!use||use.code_hash!==codeHash||use.state!=='claimed'){db.exec('COMMIT');return {state:'invalid'} as const}
        if(now-Number(use.created)<retryAfter){db.exec('COMMIT');return {state:'busy'} as const}
        db.prepare('UPDATE group_free_uses SET created=? WHERE phone_hash=?').run(now,phoneHash)
        resumed=true
      }else{
        const oldPath='.local-billing/free-trials.sqlite'
        if(existsSync(oldPath)){
          const previous=new DatabaseSync(oldPath,{readOnly:true})
          try {
            if(previous.prepare("SELECT 1 FROM free_trials WHERE phone_hash=? AND state='spent'").get(phoneHash)){
              db.exec('COMMIT');return {state:'used'} as const
            }
          } finally {previous.close()}
        }
        const inserted=db.prepare("INSERT OR IGNORE INTO group_free_uses(phone_hash,code_hash,state,created) VALUES(?,?,'claimed',?)").run(phoneHash,codeHash,now)
        if(!inserted.changes){
          const existing=db.prepare('SELECT state FROM group_free_uses WHERE phone_hash=?').get(phoneHash) as any
          db.exec('COMMIT');return {state:existing?.state==='claimed'?'busy':'used'} as const
        }
        db.prepare("UPDATE group_free_codes SET state='claimed' WHERE code_hash=?").run(codeHash)
      }
      payload=String(row.payload)
      db.exec('COMMIT')
    } catch(error){db.exec('ROLLBACK');throw error}
  }
  const saved=decryptDelivery<{outputs:SavedOutput[],duration:number}>(payload!,'group-free:'+codeHash)
  return {state:'claimed',codeHash,phoneHash,resumed,outputs:saved.outputs.map(x=>({...x,bytes:Buffer.from(x.bytes,'base64')}))} as const
}

export async function releaseGroupFreeTrial(codeHash:string,phoneHash:string) {
  if(postgres()) {
    await transaction(async client=>{
      await client.query("DELETE FROM group_free_uses WHERE phone_hash=$1 AND code_hash=$2 AND state='claimed'",[phoneHash,codeHash])
      await client.query("UPDATE group_free_codes SET state='pending' WHERE code_hash=$1 AND state='claimed'",[codeHash])
    })
  } else {
    const db=local()
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare("DELETE FROM group_free_uses WHERE phone_hash=? AND code_hash=? AND state='claimed'").run(phoneHash,codeHash)
      db.prepare("UPDATE group_free_codes SET state='pending' WHERE code_hash=? AND state='claimed'").run(codeHash)
      db.exec('COMMIT')
    } catch(error){db.exec('ROLLBACK');throw error}
  }
}

export async function completeGroupFreeTrial(codeHash:string,phoneHash:string) {
  if(postgres()) {
    await transaction(async client=>{
      await client.query("UPDATE group_free_uses SET state='sent' WHERE phone_hash=$1 AND code_hash=$2",[phoneHash,codeHash])
      await client.query("UPDATE group_free_codes SET state='sent',payload='' WHERE code_hash=$1",[codeHash])
    })
  } else {
    local().prepare("UPDATE group_free_uses SET state='sent' WHERE phone_hash=? AND code_hash=?").run(phoneHash,codeHash)
    local().prepare("UPDATE group_free_codes SET state='sent',payload='' WHERE code_hash=?").run(codeHash)
  }
}

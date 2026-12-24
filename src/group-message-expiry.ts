import {mkdirSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {pool,transaction} from './db.ts'

export const groupMessageRetentionMs=30*60_000
const maxCleanupLatenessMs=2*60*60_000
const maxCleanupAttempts=10
const maxEventAgeMs=5*60_000
export type GroupMessageKey={
  remoteJid:string
  id:string
  fromMe:boolean
  participant?:string
  participantAlt?:string
  remoteJidAlt?:string
}
export type ExpiredGroupMessage={chatJid:string,messageId:string,key:GroupMessageKey,expiresAt:number,attempts:number}

const postgres=()=>Boolean(process.env.DATABASE_URL||process.env.NODE_ENV==='production')
let database:DatabaseSync|undefined
function local(){
  if(!database){
    mkdirSync('.local-billing',{recursive:true})
    database=new DatabaseSync('.local-billing/group-message-expiry.sqlite')
    database.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS group_message_expirations(
        chat_jid TEXT NOT NULL,message_id TEXT NOT NULL,message_key TEXT NOT NULL,expires_at INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,lease_until INTEGER NOT NULL DEFAULT 0,retry_at INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(chat_jid,message_id));
      CREATE INDEX IF NOT EXISTS group_message_expirations_due_idx
        ON group_message_expirations(expires_at,retry_at,lease_until);`)
  }
  return database
}
function normalizedKey(value:unknown):GroupMessageKey|undefined{
  if(!value||typeof value!=='object')return
  const source=value as Record<string,unknown>
  if(typeof source.remoteJid!=='string'||!source.remoteJid.endsWith('@g.us')||
    typeof source.id!=='string'||!source.id)return
  const result:GroupMessageKey={remoteJid:source.remoteJid,id:source.id,fromMe:source.fromMe===true}
  for(const field of ['participant','participantAlt','remoteJidAlt'] as const){
    if(typeof source[field]==='string')result[field]=source[field] as string
  }
  return result
}
function decodeKey(value:unknown):GroupMessageKey{
  let parsed=value
  if(typeof value==='string')parsed=JSON.parse(value)
  const key=normalizedKey(parsed)
  if(!key)throw Error('Chave de mensagem de grupo inválida.')
  return key
}
function timestampMs(value:unknown,now:number){
  const raw=value&&typeof value==='object'&&typeof (value as any).toNumber==='function'
    ?Number((value as any).toNumber()):Number(value)
  if(!Number.isFinite(raw)||raw<=0)return now
  return Math.trunc(raw<10_000_000_000?raw*1000:raw)
}
export function groupMessageExpiryAt(sentAt:unknown,now=Date.now()){
  return timestampMs(sentAt,now)+groupMessageRetentionMs
}
export function isFreshGroupCleanupEvent(sentAt:unknown,now=Date.now()){
  const timestamp=timestampMs(sentAt,0)
  return timestamp>=now-maxEventAgeMs&&timestamp<=now+maxEventAgeMs
}

export async function discardStalledGroupMessageExpirations(now=Date.now()){
  const cutoff=now-maxCleanupLatenessMs
  if(postgres()){
    const result=await pool.query(`DELETE FROM group_message_expirations WHERE lease_until<=$1
      AND (expires_at<=$2 OR (attempts>=$3 AND retry_at<=$1))`,[now,cutoff,maxCleanupAttempts])
    return result.rowCount??0
  }
  const result=local().prepare(`DELETE FROM group_message_expirations WHERE lease_until<=?
    AND (expires_at<=? OR (attempts>=? AND retry_at<=?))`).run(now,cutoff,maxCleanupAttempts,now)
  return Number(result.changes)
}

export async function scheduleGroupMessageExpiry(value:unknown,sentAt:unknown=Date.now()){
  const key=normalizedKey(value)
  if(!key)throw Error('Chave de mensagem de grupo inválida.')
  const expiresAt=groupMessageExpiryAt(sentAt)
  if(postgres()){
    await pool.query(`INSERT INTO group_message_expirations(chat_jid,message_id,message_key,expires_at)
      VALUES($1,$2,$3::jsonb,$4) ON CONFLICT(chat_jid,message_id) DO NOTHING`,
      [key.remoteJid,key.id,JSON.stringify(key),expiresAt])
  }else{
    local().prepare(`INSERT INTO group_message_expirations(chat_jid,message_id,message_key,expires_at)
      VALUES(?,?,?,?) ON CONFLICT(chat_jid,message_id) DO NOTHING`).run(key.remoteJid,key.id,JSON.stringify(key),expiresAt)
  }
  return expiresAt
}
export async function claimExpiredGroupMessageExpirations(now=Date.now(),limit=20):Promise<ExpiredGroupMessage[]>{
  const safeLimit=Math.max(1,Math.min(100,Math.trunc(limit)||20))
  if(postgres()){
    const rows=await transaction(async client=>(await client.query<any>(`
      WITH due AS (
        SELECT chat_jid,message_id FROM group_message_expirations
        WHERE expires_at<=$1 AND retry_at<=$1 AND lease_until<=$1
        ORDER BY expires_at,chat_jid,message_id
        LIMIT $2 FOR UPDATE SKIP LOCKED
      )
      UPDATE group_message_expirations AS q
      SET attempts=q.attempts+1,lease_until=$1+60000
      FROM due
      WHERE q.chat_jid=due.chat_jid AND q.message_id=due.message_id
      RETURNING q.chat_jid,q.message_id,q.message_key,q.expires_at,q.attempts`,[now,safeLimit])).rows)
    return rows.map(row=>({chatJid:String(row.chat_jid),messageId:String(row.message_id),key:decodeKey(row.message_key),
      expiresAt:Number(row.expires_at),attempts:Number(row.attempts)}))
  }
  const db=local()
  db.exec('BEGIN IMMEDIATE')
  try{
    const rows=db.prepare(`SELECT chat_jid,message_id,message_key,expires_at,attempts FROM group_message_expirations
      WHERE expires_at<=? AND retry_at<=? AND lease_until<=? ORDER BY expires_at,chat_jid,message_id LIMIT ?`)
      .all(now,now,now,safeLimit) as any[]
    for(const row of rows)db.prepare(`UPDATE group_message_expirations SET attempts=attempts+1,lease_until=?
      WHERE chat_jid=? AND message_id=?`).run(now+60_000,String(row.chat_jid),String(row.message_id))
    const result=rows.map(row=>({chatJid:String(row.chat_jid),messageId:String(row.message_id),key:decodeKey(row.message_key),
      expiresAt:Number(row.expires_at),attempts:Number(row.attempts)+1}))
    db.exec('COMMIT')
    return result
  }catch(error){db.exec('ROLLBACK');throw error}
}
export async function completeGroupMessageExpiry(chatJid:string,messageId:string){
  if(postgres())await pool.query('DELETE FROM group_message_expirations WHERE chat_jid=$1 AND message_id=$2',[chatJid,messageId])
  else local().prepare('DELETE FROM group_message_expirations WHERE chat_jid=? AND message_id=?').run(chatJid,messageId)
}
export async function retryGroupMessageExpiry(chatJid:string,messageId:string,attempts:number,now=Date.now()){
  const delay=Math.min(5*60_000,5_000*2**Math.min(6,Math.max(0,attempts-1)))
  const retryAt=now+delay
  if(postgres())await pool.query('UPDATE group_message_expirations SET lease_until=0,retry_at=$1 WHERE chat_jid=$2 AND message_id=$3',
    [retryAt,chatJid,messageId])
  else local().prepare('UPDATE group_message_expirations SET lease_until=0,retry_at=? WHERE chat_jid=? AND message_id=?')
    .run(retryAt,chatJid,messageId)
  return retryAt
}

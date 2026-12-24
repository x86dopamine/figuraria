import {mkdirSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {pool,transaction} from './db.ts'

export const freeTrialModerationGraceLimit=4
export const freeTrialModerationWarningLimit=3
export const freeTrialModerationStrikeWindowMs=24*60*60_000
export const freeTrialModerationFloodLimit=6
export const freeTrialModerationFloodWindowMs=15_000

export function isWhatsAppGroupSystemEvent(message:unknown){
  if(!message||typeof message!=='object')return false
  const stubType=(message as Record<string,unknown>).messageStubType
  return stubType!==undefined&&stubType!==null
}

export function isGroupControlContent(content:unknown){
  if(!content||typeof content!=='object')return true
  const fields=content as Record<string,unknown>
  if(fields.protocolMessage||fields.reactionMessage||fields.encReactionMessage)return true
  return !Object.keys(fields).some(key=>key!=='senderKeyDistributionMessage'&&key!=='messageContextInfo'&&fields[key]!=null)
}

const stickerEnvelopes=[
  'audioStickerMessage','associatedChildMessage','deviceSentMessage','ephemeralMessage',
  'lottieStickerMessage','viewOnceMessage','viewOnceMessageV2','viewOnceMessageV2Extension',
] as const

function containsGroupSticker(content:unknown,depth=0):boolean{
  if(!content||typeof content!=='object'||depth>5)return false
  const fields=content as Record<string,{message?:unknown}|null|undefined>
  if(fields.stickerMessage)return true
  return stickerEnvelopes.some(key=>containsGroupSticker(fields[key]?.message,depth+1))
}

export function classifyGroupMessage(message:{message?:unknown,messageStubType?:number|null},content:unknown){
  // A CIPHERTEXT stub can coexist with a decoded payload when a stanza contains multiple parts.
  const isCiphertextStub=message.messageStubType===2
  if(isWhatsAppGroupSystemEvent(message)&&!isCiphertextStub)return 'control'
  if(containsGroupSticker(message.message)||containsGroupSticker(content))return 'sticker'
  return isCiphertextStub||isGroupControlContent(content)?'control':'message'
}

export type FreeTrialModerationStrike={strikes:number,shouldBan:boolean}
const postgres=()=>Boolean(process.env.DATABASE_URL||process.env.NODE_ENV==='production')
let database:DatabaseSync|undefined
function local(){
  if(!database){
    mkdirSync('.local-billing',{recursive:true})
    database=new DatabaseSync('.local-billing/group-moderation.sqlite')
    database.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS free_trial_moderation_strikes(
        group_jid TEXT NOT NULL,participant_jid TEXT NOT NULL,strikes INTEGER NOT NULL,
        window_started INTEGER NOT NULL,updated_at INTEGER NOT NULL,
        PRIMARY KEY(group_jid,participant_jid));`)
  }
  return database
}

export async function registerFreeTrialOffTopicStrike(groupJid:string,participantJid:string,now=Date.now()):Promise<FreeTrialModerationStrike>{
  if(!groupJid.endsWith('@g.us')||!participantJid||!Number.isFinite(now))throw Error('Participante do grupo inválido.')
  const safeNow=Math.trunc(now)
  let strikes=1
  if(postgres()){
    await transaction(async client=>{
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[groupJid+'\\0'+participantJid])
      const previous=(await client.query<{strikes:number,window_started:string|number}>(
        'SELECT strikes,window_started FROM free_trial_moderation_strikes WHERE group_jid=$1 AND participant_jid=$2 FOR UPDATE',
        [groupJid,participantJid])).rows[0]
      const windowStarted=previous?Number(previous.window_started):safeNow
      strikes=previous&&safeNow-windowStarted<freeTrialModerationStrikeWindowMs?Number(previous.strikes)+1:1
      await client.query(`INSERT INTO free_trial_moderation_strikes(group_jid,participant_jid,strikes,window_started,updated_at)
        VALUES($1,$2,$3,$4,$5)
        ON CONFLICT(group_jid,participant_jid) DO UPDATE SET strikes=EXCLUDED.strikes,
          window_started=EXCLUDED.window_started,updated_at=EXCLUDED.updated_at`,
        [groupJid,participantJid,strikes,strikes===1?safeNow:windowStarted,safeNow])
    })
  }else{
    const db=local()
    db.exec('BEGIN IMMEDIATE')
    try{
      const previous=db.prepare('SELECT strikes,window_started FROM free_trial_moderation_strikes WHERE group_jid=? AND participant_jid=?')
        .get(groupJid,participantJid) as {strikes:number,window_started:number}|undefined
      const windowStarted=previous?Number(previous.window_started):safeNow
      strikes=previous&&safeNow-windowStarted<freeTrialModerationStrikeWindowMs?Number(previous.strikes)+1:1
      db.prepare(`INSERT INTO free_trial_moderation_strikes(group_jid,participant_jid,strikes,window_started,updated_at)
        VALUES(?,?,?,?,?) ON CONFLICT(group_jid,participant_jid) DO UPDATE SET strikes=excluded.strikes,
          window_started=excluded.window_started,updated_at=excluded.updated_at`)
        .run(groupJid,participantJid,strikes,strikes===1?safeNow:windowStarted,safeNow)
      db.exec('COMMIT')
    }catch(error){db.exec('ROLLBACK');throw error}
  }
  return {strikes,shouldBan:strikes>freeTrialModerationGraceLimit+freeTrialModerationWarningLimit}
}

type FloodWindow={timestamps:number[],seen:Map<string,number>,banned:boolean}
type OffTopicWindow={strikes:number,windowStarted:number}
export class FreeTrialModerationState{
  private senders=new Map<string,FloodWindow>()
  private offTopic=new Map<string,OffTopicWindow>()
  recordOffTopic(groupJid:string,participantJid:string,now=Date.now()){
    if(!groupJid.endsWith('@g.us')||!participantJid||!Number.isFinite(now))return 0
    const key=groupJid+'\\0'+participantJid
    let state=this.offTopic.get(key)
    if(!state||now-state.windowStarted>=freeTrialModerationStrikeWindowMs||now<state.windowStarted){
      if(!state&&this.offTopic.size>=5000)this.offTopic.delete(this.offTopic.keys().next().value as string)
      state={strikes:0,windowStarted:now}
      this.offTopic.set(key,state)
    }
    state.strikes++
    return state.strikes
  }
  recordGroupMessage(groupJid:string,participantJid:string,messageId:string,now=Date.now()){
    if(!groupJid.endsWith('@g.us')||!participantJid||!messageId||!Number.isFinite(now))return false
    const key=groupJid+'\\0'+participantJid
    let state=this.senders.get(key)
    if(!state){
      if(this.senders.size>=5000)this.senders.delete(this.senders.keys().next().value as string)
      state={timestamps:[],seen:new Map(),banned:false}
      this.senders.set(key,state)
    }
    if(state.banned)return false
    for(const [id,at] of state.seen)if(now-at>60_000)state.seen.delete(id)
    if(state.seen.has(messageId))return false
    state.seen.set(messageId,now)
    state.timestamps=state.timestamps.filter(at=>now-at<freeTrialModerationFloodWindowMs)
    state.timestamps.push(now)
    return state.timestamps.length>=freeTrialModerationFloodLimit
  }
  isBanned(groupJid:string,participantJid:string){
    return this.senders.get(groupJid+'\\0'+participantJid)?.banned===true
  }
  markBanned(groupJid:string,participantJid:string){
    const state=this.senders.get(groupJid+'\\0'+participantJid)
    if(state)state.banned=true
  }
}

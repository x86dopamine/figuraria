import type { PoolClient } from 'pg'
import { transaction } from './db.ts'
import { confirmPhone } from './account.ts'
import { groupInbound, groupCanSend, groupTargets } from './groups.ts'
import { convertMedia } from './media.ts'
import { downloadMedia, uploadMedia, sendMessage } from './whatsapp.ts'
import type { MessageKind } from './whatsapp.ts'
import { normalizeTransferCode, transferCodeHash } from './transfers.ts'
import { isConfiguredWhatsAppTestPhone } from './whatsapp-test-mode.ts'

const live = {download:downloadMedia,convert:convertMedia,upload:uploadMedia,send:sendMessage,
  targets:groupTargets,canSend:groupCanSend}
type Services = typeof live
type Recipient = 'individual' | 'group'
type Source = {id:string,phone:string}
type Job = Source & {kind:string,body:string|null,media_id:string|null,mime:string|null,attempts:number}
type Delivery = {id:string,source:string,account_id:string|null,phone:string,recipient:Recipient,
  target:string,slot:string,kind:MessageKind,content:string}

async function enqueue(c:PoolClient,job:Source,account:string|null,recipient:Recipient,target:string,
  slot:string,kind:MessageKind,content:string) {
  await c.query(`INSERT INTO deliveries(source,account_id,phone,recipient,target,slot,kind,content)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,
  [job.id,account,job.phone,recipient,target,slot,kind,content])
}
async function notice(c:PoolClient,d:Delivery) {
  if(d.recipient==='group') await enqueue(c,{id:d.source,phone:d.phone},d.account_id,'individual',d.phone,
    'notice/'+d.target,'text','Não foi possível confirmar a entrega ao grupo. Confira o destino e a janela de atendimento no painel.')
}
async function statusUpdate(c:PoolClient,s:any) {
  if(!s?.id || !['failed','delivered','read','sent'].includes(s.status)) return
  const key=s.biz_opaque_callback_data
  const uuid=typeof key==='string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(key)?key:null
  const {rows:[d]}=await c.query(`SELECT * FROM deliveries WHERE provider_id=$1 OR id=$2::uuid
    LIMIT 1 FOR UPDATE`,[s.id,uuid])
  if(!d) return
  // A group can report an individual participant failure after other members received the message.
  if(s.status==='failed') await notice(c,d)
  const state=s.status==='failed'?'failed':s.status==='sent'?'accepted':'delivered'
  await c.query(`UPDATE deliveries SET provider_id=$2,state=$3,updated_at=now() WHERE id=$1
    AND (state IN ('sending','accepted','unknown') OR $3='delivered')`,[d.id,s.id,state])
}
export async function ingest(payload:any) {
  if(payload?.object!=='whatsapp_business_account') return
  await transaction(async c=>{
    for(const entry of payload.entry??[]) for(const change of entry.changes??[]) {
      const v=change.value
      if(!process.env.WA_PHONE_NUMBER_ID || v?.metadata?.phone_number_id!==process.env.WA_PHONE_NUMBER_ID) continue
      await groupInbound(c,change)
      for(const status of v.statuses??[]) await statusUpdate(c,status)
      for(const m of v.messages??[]) {
        if(change.field!=='messages'||m.group_id||v.group_id||m.recipient_type==='group'||!m.id||
          !/^\d{6,16}$/.test(m.from) || m.type==='system'||m.type==='reaction') continue
        const ts=Number(m.timestamp)*1000
        if(!Number.isFinite(ts)||ts<Date.now()-7*86400000||ts>Date.now()+300000) continue
        const when=new Date(Math.min(ts,Date.now()))
        const media=['image','document','video','audio'].includes(m.type)?m[m.type]:null
        const inserted=await c.query(`INSERT INTO inbox(id,phone,sent_at,kind,body,media_id,mime)
          VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,[m.id,m.from,when,m.type,
          typeof m.text?.body==='string'?m.text.body.slice(0,600):null,media?.id,media?.mime_type])
        if(!inserted.rowCount) continue
        await c.query(`INSERT INTO conversations VALUES($1,$2) ON CONFLICT(phone) DO UPDATE
          SET last_inbound=greatest(conversations.last_inbound,excluded.last_inbound)`,[m.from,when])
      }
    }
  })
}
const help='Envie uma foto, GIF ou vídeo, ou gere uma figurinha no site e envie o código FIG recebido. Use !plano para ver a cota, !destino para consultar a entrega e !pausar ou !retomar para controlar a criação.'
async function handle(c:PoolClient,j:Job,io:Services) {
  const testMode=isConfiguredWhatsAppTestPhone(j.phone)
  if(testMode) await c.query(`INSERT INTO accounts(phone,last_inbound) VALUES($1,now())
    ON CONFLICT(phone) DO NOTHING`,[j.phone])
  const {rows:[a]}=await c.query(`SELECT a.*,p.quota,p.animated,p.auto_publish,p.name
    FROM accounts a LEFT JOIN plans p ON p.id=a.plan_id WHERE a.phone=$1 FOR UPDATE OF a`,[j.phone])
  const used = a ? (await c.query<{used:number}>(`SELECT u.used FROM usage_cycles u JOIN accounts a
    ON a.id=u.account_id AND a.period_start=u.period_start WHERE a.id=$1`,[a.id])).rows[0]?.used ?? 0 : 0
  const reply=(msg:string)=>enqueue(c,j,a?.id??null,'individual',j.phone,'reply','text',msg)
  const panel=process.env.APP_BASE_URL||'http://localhost:3000'
  if(j.kind==='text') {
    const cmd=(j.body??'').trim()
    if(/^!vincular\b/i.test(cmd)) {
      const answer=await confirmPhone(c,j.phone,cmd)
      if(answer) {
        await c.query(`UPDATE accounts SET last_inbound=conv.last_inbound FROM conversations conv
          WHERE accounts.phone=$1 AND conv.phone=$1`,[j.phone])
        return reply(answer)
      }
    }
    const transferCode=normalizeTransferCode(cmd)
    if(transferCode) {
      if(!a&&!testMode) return reply('Vincule seu WhatsApp pelo painel antes de receber figurinhas. '+panel)
      if(a?.paused) return reply('Criação pausada. Envie !retomar para voltar.')
      if(!testMode&&(a.subscription_status!=='active'||!a.period_start||a.period_start>new Date()||!(a.period_end>new Date())||!a.plan_id))
        return reply('Sua assinatura está inativa. Confira seu plano no painel. '+panel)
      if(!testMode&&used>=a.quota) return reply('Você já usou a cota de figurinhas deste ciclo.')
      const {rows:[transfer]}=await c.query<{sticker:Buffer,audio:Buffer|null,video:Buffer|null,animated:boolean}>(
        `SELECT sticker,audio,video,animated FROM sticker_transfers WHERE code_hash=$1 AND expires_at>now()
          AND consumed_at IS NULL FOR UPDATE`,[transferCodeHash(transferCode)])
      if(!transfer) return reply('Esse código expirou ou já foi usado. Crie outra figurinha no site e envie o novo código.')
      if(transfer.animated&&!a.animated)
        return reply('Seu plano permite apenas figurinhas estáticas. Confira as opções de animação no painel.')
      const files:[MessageKind,Buffer][]=[['sticker',transfer.sticker]]
      if(transfer.audio) files.push(['audio',transfer.audio])
      if(transfer.video) files.push(['video',transfer.video])
      for(const [kind,bytes] of files) {
        const mime=kind==='sticker'?'image/webp':kind==='audio'?'audio/ogg':'video/mp4'
        const media=await io.upload(bytes,mime)
        await enqueue(c,j,a.id,'individual',j.phone,'transfer/'+kind,kind,media)
      }
      await c.query(`UPDATE sticker_transfers SET consumed_at=now(),sticker=decode('','hex'),audio=NULL,video=NULL
        WHERE code_hash=$1`,[transferCodeHash(transferCode)])
      if(a?.id&&a.period_start) await c.query(`INSERT INTO usage_cycles(account_id,period_start,used) VALUES($1,$2,1)
        ON CONFLICT(account_id,period_start) DO UPDATE SET used=usage_cycles.used+1`,[a.id,a.period_start])
      return
    }
    if(cmd.toLowerCase()==='!plano'&&testMode)
      return reply('Teste gratuito da Cloud API ativo neste telefone. Envie uma mídia ou um código FIG para receber a figurinha.')
    if(cmd.toLowerCase()==='!plano' && a) return reply(
      `${a.name??'Sem plano'} · ${a.subscription_status==='active' && a.period_end>new Date()?'ativa':'inativa'}. Consumo: ${used} de ${a.quota??0} figurinhas no ciclo. ${panel}`)
    if(cmd.toLowerCase()==='!destino' && a) return reply(
      `Entrega: ${({private:'privado',group:'destino vinculado',both:'privado e destino'} as Record<string,string>)[a.delivery_mode]}. Gerencie seus destinos em ${panel}`)
    if(a && ['!pausar','!retomar'].includes(cmd.toLowerCase())) {
      const paused=cmd.toLowerCase()==='!pausar'
      await c.query('UPDATE accounts SET paused=$2 WHERE id=$1',[a.id,paused])
      return reply(paused?'Criação pausada. Envie !retomar para voltar.':'Criação automática retomada.')
    }
    return reply(help+' Painel: '+panel)
  }
  if(!a&&!testMode) return reply('Vincule seu WhatsApp pelo painel para criar figurinhas. '+panel)
  if(a?.paused) return reply('Criação pausada. Envie !retomar para voltar.')
  if(!testMode&&(a.subscription_status!=='active'||!a.period_start||a.period_start>new Date()||!(a.period_end>new Date())||!a.plan_id))
    return reply('Sua assinatura está inativa. Confira seu plano no painel. '+panel)
  if(!testMode&&used>=a.quota) return reply('Você já usou a cota de figurinhas deste ciclo.')
  if(!j.media_id||!j.mime||!['image/jpeg','image/png','image/webp','image/gif','video/mp4','video/3gpp','video/quicktime','video/webm','video/3gpp2'].includes(j.mime.split(';')[0])) {
    return reply('Mídia incompatível. Envie uma foto, um GIF ou um vídeo com imagem.')
  }
  if(!a.animated && (j.mime.startsWith('video/')||j.mime==='image/gif')) return reply('Seu plano permite figurinhas estáticas. Consulte as opções de animação no painel.')
  let bytes:Buffer
  try {bytes=await io.download(j.media_id)} catch(e) {
    if(j.attempts>=2) return reply('Não foi possível baixar a mídia. Confira o limite de 16 MB e envie novamente.')
    throw e
  }
  let output
  try {output=await io.convert(bytes,j.mime,a.audio_mode)} catch(e) {
    return reply(e instanceof Error?e.message:'Falha ao converter a mídia. Tente outra imagem ou vídeo.')
  }
  const groups:string[]=a.delivery_mode!=='private' && a.auto_publish?await io.targets(c,a.id):[]
  const privateDelivery=a.delivery_mode!=='group'||!groups.length
  for(const item of output) {
    const id=await io.upload(item.bytes,item.mime)
    if(privateDelivery) await enqueue(c,j,a.id,'individual',j.phone,item.type,item.type,id)
    for(const target of groups) await enqueue(c,j,a.id,'group',target,item.type,item.type,id)
  }
  if(a.delivery_mode!=='private'&&!groups.length) await reply('Sem destino habilitado. Sua criação segue no privado.')
  // Keep the exact PostgreSQL timestamp. JavaScript Date truncates fractional microseconds.
  if(a?.id&&a.period_start&&output.some(x=>x.type==='sticker')) await c.query(`INSERT INTO usage_cycles(account_id,period_start,used)
    SELECT id,period_start,1 FROM accounts WHERE id=$1
    ON CONFLICT(account_id,period_start) DO UPDATE SET used=usage_cycles.used+1`,[a.id])
}
export async function processOne(io:Services=live) {
  return transaction(async c=>{
    const {rows:[j]}=await c.query<Job>(`SELECT j.* FROM inbox j WHERE completed_at IS NULL AND available_at<=now()
      AND NOT EXISTS(SELECT 1 FROM inbox earlier WHERE earlier.phone=j.phone AND earlier.completed_at IS NULL
        AND (earlier.created_at,earlier.id)<(j.created_at,j.id))
      ORDER BY created_at,id LIMIT 1 FOR UPDATE OF j SKIP LOCKED`)
    if(!j) return false
    await c.query('SAVEPOINT processing')
    try {await handle(c,j,io)} catch {
      await c.query('ROLLBACK TO SAVEPOINT processing')
      if(j.attempts<2) {
        await c.query("UPDATE inbox SET attempts=attempts+1, available_at=now()+interval '5 seconds' WHERE id=$1",[j.id])
        return true
      }
      await enqueue(c,j,null,'individual',j.phone,'reply','text','Falha ao processar sua solicitação. Tente novamente em instantes.')
    }
    await c.query('UPDATE inbox SET completed_at=now(),body=NULL,media_id=NULL WHERE id=$1',[j.id])
    return true
  })
}
export async function deliverOne(io:Services=live) {
  const claimed=await transaction(async c=>{
    const {rows:[d]}=await c.query<Delivery>(`SELECT d.* FROM deliveries d WHERE state='ready'
      AND (recipient='group' OR EXISTS (SELECT 1 FROM conversations v WHERE v.phone=d.phone
        AND v.last_inbound>clock_timestamp()-interval '24 hours'+interval '5 seconds'))
      ORDER BY created_at,id LIMIT 1 FOR UPDATE OF d SKIP LOCKED`)
    if(!d) return null
    let authorized=true
    if(d.recipient==='group') {
      try {authorized=Boolean(d.account_id && await io.canSend(c,d.account_id,d.target))}
      catch {authorized=false}
    }
    if(!authorized) {
      await c.query("UPDATE deliveries SET state='failed',content='',updated_at=now() WHERE id=$1",[d.id])
      await notice(c,d)
      return false
    }
    await c.query("UPDATE deliveries SET state='sending',updated_at=now() WHERE id=$1",[d.id])
    return d
  })
  if(!claimed) return claimed===false
  try {
    const id=await io.send(claimed.target,claimed.recipient,claimed.kind,claimed.content,claimed.id)
    await transaction(async c=>{
      await c.query(`UPDATE deliveries SET provider_id=$2,state='accepted',content='',updated_at=now()
        WHERE id=$1 AND state IN ('sending','unknown')`,[claimed.id,id])
    })
  } catch {
    await transaction(async c=>{
      const r=await c.query("UPDATE deliveries SET state='unknown',content='',updated_at=now() WHERE id=$1 AND state='sending'",[claimed.id])
      if(r.rowCount) await notice(c,claimed)
    })
  }
  return true
}

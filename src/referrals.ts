import {randomBytes} from 'node:crypto'
import type {IncomingMessage,ServerResponse} from 'node:http'
import type {PoolClient} from 'pg'
import {pool,transaction} from './db.ts'
import {commandPhoneHashVariants} from './whatsapp-command-access.ts'
import {encryptDelivery} from './cakto.ts'

const codePattern=/^[a-f0-9]{32}$/
const inviteOrigin='https://figuraria.onrender.com'

export function referralCodeFromRequest(req:IncomingMessage){
  if(!process.env.DATABASE_URL)return ''
  return /(?:^|;\s*)figuraria_invite=([a-f0-9]{32})(?:;|$)/.exec(req.headers.cookie||'')?.[1]||''
}

export function referralLink(code:string,plan?:'pack_10'|'vip_lifetime'){
  const link=new URL('/convite/'+code,inviteOrigin)
  if(plan)link.searchParams.set('plano',plan)
  return link.href
}

export function referralLabel(code:string){
  return code.slice(0,8).toUpperCase()
}

export async function referralRoute(req:IncomingMessage,res:ServerResponse,url:URL){
  if(req.method!=='GET'||!url.pathname.startsWith('/convite/'))return false
  const code=url.pathname.slice('/convite/'.length)
  if(process.env.DATABASE_URL&&codePattern.test(code)){
    const found=await pool.query('SELECT 1 FROM figuraria_referral_invites WHERE code=$1',[code])
    if(found.rowCount){
      const secure=process.env.NODE_ENV==='production'||req.headers['x-forwarded-proto']==='https'||'encrypted' in req.socket
      res.setHeader('Set-Cookie',`figuraria_invite=${code}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${secure?'; Secure':''}`)
    }
  }
  const plan=url.searchParams.get('plano')
  const fragment=plan==='pack_10'||plan==='vip_lifetime'?`#${plan}-title`:''
  res.writeHead(303,{Location:'/'+fragment,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'})
  res.end()
  return true
}

function phoneIdentity(phone:string){
  return commandPhoneHashVariants(phone).sort()[0]
}

export async function issueReferralInvite(client:PoolClient,phone:string){
  const owner=phoneIdentity(phone)
  await client.query(`INSERT INTO figuraria_referral_invites(code,owner_hash,reward_wallet)
    VALUES($1,$2,$3) ON CONFLICT(owner_hash) DO NOTHING`,[randomBytes(16).toString('hex'),owner,randomBytes(32).toString('hex')])
  return (await client.query<{code:string}>('SELECT code FROM figuraria_referral_invites WHERE owner_hash=$1',[owner])).rows[0].code
}

type ReferralProgress={code:string,total:number,pending:number}

export async function referralProgress(phone:string):Promise<ReferralProgress>{
  return transaction(async client=>{
    const code=await issueReferralInvite(client,phone)
    const {rows:[counts]}=await client.query<{total:number,pending:number}>(`
      SELECT count(*)::integer AS total,
        (count(*) FILTER (WHERE NOT purchased AND NOT rewarded))::integer AS pending
      FROM figuraria_referral_members WHERE invite_code=$1`,[code])
    return {code,...counts}
  })
}

export function referralProgressMessage({code,total,pending}:ReferralProgress){
  const confirmed=total===1?'amigo confirmado':'amigos confirmados'
  return `🎁 *Seu link de indicação*
${referralLink(code)}

*${total} ${confirmed}* pelo seu link.
*${pending} de 2* figurinhas grátis para o próximo crédito.

Compartilhe seu link. A cada 2 amigos que receberem a figurinha grátis ou 1 amigo com pagamento aprovado, você ganha *1 crédito extra*.`
}

type ReferralEvent='sticker'|'purchase'

export async function recordReferral(client:PoolClient,phone:string,code:string,event:ReferralEvent){
  if(!code&&event==='sticker')return ''
  const member=phoneIdentity(phone)
  // Lock the buyer first for stable attribution across free and paid checkouts.
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('figuraria-referral:'||$1,0))",[member])
  const previous=(await client.query<{invite_code:string,purchased:boolean,rewarded:boolean}>(
    'SELECT invite_code,purchased,rewarded FROM figuraria_referral_members WHERE member_hash=$1',[member])).rows[0]
  if(previous&&(event==='sticker'||previous.purchased))return previous.invite_code

  // A purchase from the group's regular checkout also counts after a tracked
  // free delivery. The first confirmed referral stays tied to the same inviter.
  const inviteCode=previous?.invite_code||code
  if(!inviteCode)return ''
  const invite=(await client.query<{owner_hash:string,reward_wallet:string}>(
    'SELECT owner_hash,reward_wallet FROM figuraria_referral_invites WHERE code=$1 FOR UPDATE',[inviteCode])).rows[0]
  if(!invite||invite.owner_hash===member)return ''

  // Read rewarded again after taking the invite lock. A second friend's free
  // delivery can mark this friend as rewarded while a payment is waiting.
  const purchased=event==='purchase',now=Date.now()
  const counted=(await client.query<{rewarded:boolean}>(`INSERT INTO figuraria_referral_members(member_hash,invite_code,completed_at,purchased)
    VALUES($1,$2,$3,$4) ON CONFLICT(member_hash) DO UPDATE SET purchased=true RETURNING rewarded`,[member,inviteCode,now,purchased])).rows[0].rewarded
  const pending=await client.query<{member_hash:string}>(`SELECT member_hash FROM figuraria_referral_members
    WHERE invite_code=$1 AND NOT purchased AND NOT rewarded ORDER BY completed_at,member_hash LIMIT 2`,[inviteCode])
  const qualified=purchased?(counted?[]:[member]):(pending.rows.length===2?pending.rows.map(row=>row.member_hash):[])
  const reward=qualified.length>0
  if(reward){
    await client.query('UPDATE figuraria_referral_members SET rewarded=true WHERE member_hash=ANY($1::text[])',[qualified])
    await client.query('INSERT INTO cakto_wallets(id,created) VALUES($1,$2) ON CONFLICT DO NOTHING',[invite.reward_wallet,now])
    await client.query("INSERT INTO cakto_purchases(id,wallet,plan,state,phone_hash) VALUES($1,$2,'invite_credit','paid',$3)",
      ['referral-credit:'+randomBytes(24).toString('hex'),invite.reward_wallet,invite.owner_hash])
  }
  const progress=pending.rows.length-(purchased?0:qualified.length)
  const action=purchased?'Um amigo teve o pagamento aprovado.':'Um amigo recebeu a figurinha grátis.'
  const result=reward
    ?'🎉 Meta concluída! +1 crédito grátis no WhatsApp de quem convidou.'
    :purchased?'Esse amigo já participou de uma recompensa.':''
  const text=[`🤝 *Indicação ${referralLabel(inviteCode)}*`,action,result,
    `${progress}/2 amigos com figurinha grátis confirmada para o próximo crédito. Uma compra aprovada também completa a meta.`].filter(Boolean).join('\n')
  const orderId=`referral-progress:${member}:${event}`
  const payload=encryptDelivery({code:'',plan:'invite_credit',test:false,groupNotice:text},`${orderId}:whatsapp`)
  await client.query(`INSERT INTO cakto_delivery_outbox(id,order_id,channel,encrypted_payload,status,attempts,available_at,created)
    VALUES($1,$2,'whatsapp',$3,'pending',0,$4,$4) ON CONFLICT(order_id,channel) DO NOTHING`,
    [randomBytes(32).toString('hex'),orderId,payload,now])
  return inviteCode
}

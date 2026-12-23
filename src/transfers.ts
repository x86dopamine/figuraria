import { createHash, randomInt } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import {caktoStore,walletFromRequest} from './cakto.ts'
import { pool } from './db.ts'
import { localWhatsApp,localWhatsAppEnabled } from './local-whatsapp.ts'
import { clientAddress } from './client-address.ts'
import {consumePending} from './pending-redemption.ts'
import {animatedStickerMaxBytes,soundStickerMaxBytes,staticStickerMaxBytes} from './media.ts'

const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const recentTransfers = new Map<string, number[]>()
const statusChecks = new Map<string,{start:number,count:number}>()
const formats = {
  sticker: { mime: 'image/webp', max: soundStickerMaxBytes },
  audio: { mime: 'audio/ogg', max: 1_000_000 },
  video: { mime: 'video/mp4', max: 8_000_000 },
} as const

export type TransferType = keyof typeof formats
export type TransferOutput = { type: TransferType; mime: string; bytes: Buffer }

export function normalizeTransferCode(value: string) {
  const match = /^FIG-([A-HJ-NP-Z2-9]{4})-([A-HJ-NP-Z2-9]{4})$/i.exec(value.trim())
  return match ? `FIG-${match[1].toUpperCase()}-${match[2].toUpperCase()}` : null
}

export function transferCodeHash(code: string) {
  return createHash('sha256').update(code).digest('hex')
}

export function parseTransferOutputs(value: unknown,acceptLegacySound=false): { outputs: TransferOutput[]; animated: boolean } {
  if (!Array.isArray(value) || value.length < 1 || value.length > 3) throw Error('Crie uma figurinha antes de enviar ao WhatsApp.')
  const seen = new Set<string>()
  const outputs: TransferOutput[] = value.map((item: any) => {
    const format = formats[item?.type as TransferType]
    if (!format || seen.has(item.type) || item.mime !== format.mime || typeof item.bytes !== 'string') {
      throw Error('Os arquivos da figurinha estão inválidos. Crie a figurinha novamente.')
    }
    seen.add(item.type)
    const maxBytes=acceptLegacySound&&item.type==='sticker'?4*1024*1024:format.max
    if (item.bytes.length>Math.ceil(maxBytes/3)*4)
      throw Error('Um dos arquivos ultrapassa o limite para envio ao WhatsApp.')
    const bytes = Buffer.from(item.bytes, 'base64')
    if (!bytes.length || bytes.toString('base64') !== item.bytes)
      throw Error('Não foi possível ler os arquivos da figurinha.')
    if (bytes.length > maxBytes)
      throw Error('Um dos arquivos ultrapassa o limite para envio ao WhatsApp.')
    const signature = item.type === 'sticker' ? bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
      : item.type === 'audio' ? bytes.toString('ascii', 0, 4) === 'OggS'
        : bytes.toString('ascii', 4, 8) === 'ftyp'
    if (!signature) throw Error('Um dos arquivos não está no formato correto para o WhatsApp.')
    return { type: item.type, mime: format.mime, bytes }
  })
  const sticker = outputs.find(output => output.type === 'sticker')
  if (!sticker) throw Error('A figurinha não foi encontrada. Crie novamente antes de enviar.')
  const animated = sticker.bytes.includes(Buffer.from('ANIM')) || sticker.bytes.includes(Buffer.from('ANMF'))
  if (!animated && sticker.bytes.length > staticStickerMaxBytes) throw Error('A figurinha estática ultrapassa o limite de 100 KB do WhatsApp.')
  if(animated){
    const max=seen.has('audio')?soundStickerMaxBytes:animatedStickerMaxBytes
    if(sticker.bytes.length>max&&!(acceptLegacySound&&seen.has('audio')))
      throw Error(`A figurinha animada ultrapassa o limite de ${max/1000} KB do WhatsApp.`)
  }
  return { outputs, animated }
}

function createCode() {
  const chars = Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join('')
  return `FIG-${chars.slice(0, 4)}-${chars.slice(4)}`
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(body))
}

async function body(req: IncomingMessage,limit=14*1024*1024) {
  const chunks: Buffer[] = []
  let length = 0
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    const chunk = Buffer.from(part)
    length += chunk.length
    if (length > limit) throw Error('Os arquivos excedem o limite de envio.')
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) }
  catch { throw Error('Não foi possível preparar a figurinha. Tente criar novamente.') }
}

function integrationReady() {
  const configured = Boolean(process.env.DATABASE_URL && process.env.WA_PHONE_NUMBER_ID && process.env.WA_ACCESS_TOKEN
    && process.env.WA_APP_SECRET && process.env.WA_VERIFY_TOKEN && /^\d{8,15}$/.test(process.env.WHATSAPP_BOT_NUMBER || ''))
  return configured
}

export async function transferRoute(req: IncomingMessage, res: ServerResponse, url: URL) {
  if(url.pathname==='/api/whatsapp-transfer/status'){
    if(req.method!=='POST'){json(res,405,{error:'Método inválido.'});return true}
    let validOrigin=false
    try{validOrigin=Boolean(req.headers.origin&&new URL(req.headers.origin).host===req.headers.host)}catch{}
    if(!validOrigin){
      json(res,403,{error:'Origem inválida.'});return true
    }
    if(req.headers['content-type']?.split(';')[0].trim()!=='application/json'){
      json(res,415,{error:'Envie dados em JSON.'});return true
    }
    try{
      const key=clientAddress(req),now=Date.now()
      const recent=statusChecks.get(key)
      if(recent&&now-recent.start<60_000){
        if(++recent.count>180){json(res,429,{error:'Aguarde para consultar novamente.'});return true}
      }else{
        if(statusChecks.size>=2000)statusChecks.delete(statusChecks.keys().next().value!)
        statusChecks.set(key,{start:now,count:1})
      }
      const data=await body(req,1024)
      if(typeof data?.code!=='string'||!(/^(?:FIG-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}|[A-HJ-NP-Z0-9]{3}-[A-HJ-NP-Z0-9]{3})$/i.test(data.code.trim()))){
        json(res,400,{error:'Código inválido.'});return true
      }
      const code=data.code.trim().toUpperCase()
      json(res,200,localWhatsAppEnabled()?localWhatsApp()?.orders.publicStatus(code)??{state:'unavailable'}:{state:'unavailable'})
    }catch{json(res,400,{error:'Não foi possível consultar o código.'})}
    return true
  }
  if (url.pathname === '/api/delivery-status') {
    if (req.method !== 'GET') json(res,405,{error:'Método inválido.'})
    else if(localWhatsAppEnabled())json(res,200,{available:localWhatsApp()?.ready()??false,transport:'local-linked',nativeSound:true})
    else json(res,200,{available:integrationReady(),transport:'cloud-api',nativeSound:false})
    return true
  }
  if (url.pathname !== '/api/whatsapp-transfer') return false
  if (req.method !== 'POST') { json(res, 405, { error: 'Use o botão Enviar pelo WhatsApp.' }); return true }
  try {
    const origin = req.headers.origin
    if (!origin || new URL(origin).host !== req.headers.host) {
      json(res, 403, { error: 'Atualize a página para enviar a figurinha.' }); return true
    }
    if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
      json(res, 415, { error: 'Não foi possível preparar a figurinha.' }); return true
    }
    const local=localWhatsAppEnabled()
    if (local?!localWhatsApp()?.ready():!integrationReady()) {
      json(res, 503, { error: 'A entrega pelo número do serviço ainda não está disponível. Você pode baixar seus arquivos.' }); return true
    }
    const key = clientAddress(req)
    const now = Date.now()
    const recent = (recentTransfers.get(key) || []).filter(time => now - time < 60_000)
    if (recent.length >= 10) { json(res, 429, { error: 'Aguarde um minuto antes de preparar outro envio.' }); return true }
    recent.push(now)
    recentTransfers.set(key, recent)
    let parsed: ReturnType<typeof parseTransferOutputs>
    let data:any
    // The receipt is verified before storing a legacy sound sticker. Native
    // delivery then compacts it and checks the final size before sending.
    try { data=await body(req);parsed = parseTransferOutputs(data?.outputs,local) }
    catch (error) {
      json(res, 400, { error: error instanceof Error ? error.message : 'Confira os arquivos da figurinha.' })
      return true
    }
    const wallet=walletFromRequest(req)
    const paidReceipt=Boolean(wallet&&await caktoStore().validReceipt(wallet,data.generationReceipt,parsed.outputs))
    if(!paidReceipt){
      json(res,403,{error:'Escolha um plano pago para enviar a figurinha.'});return true
    }
    if(local){
      try{
        const delivery=localWhatsApp()!.create(parsed.outputs,Number(data?.duration)||5)
        await consumePending(wallet,data.generationReceipt)
        json(res,201,delivery)
      }
      catch(error){
        json(res,503,{error:error instanceof Error?error.message:'Entrega temporariamente indisponível.'})
      }
      return true
    }
    await pool.query('DELETE FROM sticker_transfers WHERE expires_at<=now()')
    let code = ''
    for (let attempt = 0; attempt < 3; attempt++) {
      code = createCode()
      const sticker = parsed.outputs.find(item => item.type === 'sticker')!.bytes
      const audio = parsed.outputs.find(item => item.type === 'audio')?.bytes ?? null
      const video = parsed.outputs.find(item => item.type === 'video')?.bytes ?? null
      const inserted = await pool.query(`INSERT INTO sticker_transfers(code_hash,sticker,audio,video,animated)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING code_hash`,
        [transferCodeHash(code), sticker, audio, video, parsed.animated])
      if (inserted.rowCount) break
      code = ''
    }
    if (!code) { json(res, 503, { error: 'Não foi possível criar o código. Tente novamente.' }); return true }
    const link = new URL('https://wa.me/' + process.env.WHATSAPP_BOT_NUMBER)
    link.searchParams.set('text', code)
    await consumePending(wallet,data.generationReceipt)
    json(res, 201, { code, url: link.href })
  } catch (error) {
    json(res, 503, { error: 'Não foi possível conectar o bot agora. Tente novamente em instantes.' })
  }
  return true
}


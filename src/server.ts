import { readFileSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { timingSafeEqual } from 'node:crypto'
import { accountRoute } from './account.ts'
import { creatorRoute } from './creator.ts'
import { ingest } from './flow.ts'
import { validSignature } from './whatsapp.ts'
import { operatorRoute, startLocalWhatsApp,localWhatsApp,groupWhatsApp } from './local-whatsapp.ts'
import {caktoRoute,caktoStore} from './cakto.ts'
import {freeTrialRoute} from './free-trial.ts'
import {pendingRedemptionRoute} from './pending-redemption.ts'
import {tiktokRoute} from './tiktok.ts'
import {startCaktoDeliveryWorker} from './cakto-delivery.ts'
import {migrate} from './migrate.ts'
import {referralRoute} from './referrals.ts'
import {conversionServiceRoute} from './conversion-service.ts'
import {stickerCatalogRoute} from './sticker-catalog.ts'
import {groupMessageExpiryDeliveryRoute,startRemoteGroupMessageExpiryWorker} from './group-message-expiry-remote.ts'

async function handleRequest(req:import('node:http').IncomingMessage,res:import('node:http').ServerResponse) {
    const reply = (status:number, body:string) => {
      res.writeHead(status,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'})
      res.end(body)
    }
    try {
      const url = new URL(req.url || '/', 'http://localhost')
      if (req.method === 'GET' && url.pathname === '/health') return reply(200,'OK')
      if (await conversionServiceRoute(req,res,url)) return
      if (await groupMessageExpiryDeliveryRoute(req,res,url,key=>{
        const service=groupWhatsApp()
        if(!service)throw Error('A sessão de envio não está ativa no Render.')
        return service.deleteExpiredGroupMessage(key)
      })) return
      if (await referralRoute(req,res,url)) return
      if (req.method === 'GET' && url.pathname === '/') url.pathname = '/criador.html'
      if (await operatorRoute(req,res,url)) return
      if (await freeTrialRoute(req,res,url)) return
      if (await pendingRedemptionRoute(req,res,url)) return
      if (await tiktokRoute(req,res,url)) return
      if (await caktoRoute(req,res,url)) return
      if (await stickerCatalogRoute(req,res,url)) return
      if (await creatorRoute(req,res,url)) return
      if (url.pathname !== '/webhooks/whatsapp') {
        if (!await accountRoute(req,res,url)) reply(404,'Página não encontrada.')
        return
      }
      if (req.method === 'GET') {
        const expected = Buffer.from(process.env.WA_VERIFY_TOKEN || '')
        const supplied = Buffer.from(url.searchParams.get('hub.verify_token') || '')
        const challenge = url.searchParams.get('hub.challenge')
        if (url.searchParams.get('hub.mode') !== 'subscribe' || !expected.length ||
          expected.length !== supplied.length || !timingSafeEqual(expected,supplied) || !challenge) {
          return reply(403,'Verificação recusada.')
        }
        return reply(200,challenge)
      }
      if (req.method !== 'POST') return reply(405,'Método inválido.')
      const parts:Buffer[] = []
      let bytes=0
      for await (const part of req.iterator({destroyOnReturn:false})) {
        const chunk=Buffer.from(part)
        bytes+=chunk.length
        if(bytes>1024*1024) {
          res.setHeader('Connection','close')
          return reply(413,'Evento excede o limite.')
        }
        parts.push(chunk)
      }
      const body=Buffer.concat(parts)
      const signature=req.headers['x-hub-signature-256']
      if(typeof signature!=='string'||!validSignature(body,signature)) return reply(401,'Assinatura inválida.')
      let event:unknown
      try {event=JSON.parse(body.toString('utf8'))} catch {return reply(400,'JSON inválido.')}
      await ingest(event)
      reply(200,'OK')
    } catch {
      console.error('Falha ao atender uma requisição HTTP.')
      if (!res.headersSent) reply(503,'Serviço temporariamente indisponível.')
      else res.destroy()
    }
}

export function createApp() {
  return createHttpServer({requestTimeout: 120_000, headersTimeout: 30_000},handleRequest)
}

if(import.meta.main) {
  if(process.env.DATABASE_URL)await migrate()
  await startLocalWhatsApp()
  const remoteExpiryWorkerEnabled=process.env.GROUP_MESSAGE_EXPIRY_REMOTE_WORKER_ENABLED==='true'||
    (process.env.GROUP_MESSAGE_EXPIRY_REMOTE_WORKER_ENABLED!=='false'&&process.env.NODE_ENV==='production'&&
      process.env.LOCAL_WHATSAPP_ENABLED==='false'&&Boolean(process.env.CONVERSION_SERVICE_TOKEN))
  if(remoteExpiryWorkerEnabled)startRemoteGroupMessageExpiryWorker()
  if(process.env.CAKTO_DELIVERY_WORKER_ENABLED!=='false')
    startCaktoDeliveryWorker({
      getStore:()=>caktoStore(),
      getWhatsApp:()=>{const bot=localWhatsApp();return bot?.outboundConnected()?bot:undefined},
      getGroupWhatsApp:()=>{const bot=groupWhatsApp();return bot?.groupDeliveryConnected()?bot:undefined},
    })
  const host=process.env.HOST || '127.0.0.1'
  const port=Number(process.env.PORT || 3000)
  const certFile=process.env.HTTPS_CERT_FILE
  const keyFile=process.env.HTTPS_KEY_FILE
  if(Boolean(certFile)!==Boolean(keyFile)) throw new Error('Configure HTTPS_CERT_FILE e HTTPS_KEY_FILE juntos.')
  const server=certFile&&keyFile
    ?createHttpsServer({cert:readFileSync(certFile),key:readFileSync(keyFile),requestTimeout:120_000,headersTimeout:30_000},handleRequest)
    :createApp()
  const protocol=certFile?'https':'http'
  server.listen(port,host,()=>console.log(`Figuraria disponível em ${protocol}://${host}:${port}`))
}



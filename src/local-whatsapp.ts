import { mkdir, readFile, readdir, unlink } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import makeWASocket,{Browsers,DisconnectReason,useMultiFileAuthState,prepareWAMessageMedia,proto,
  generateMessageIDV2,normalizeMessageContent,jidNormalizedUser} from 'baileys'
import { LocalOrders,LocalOrderFlow,defaultPolicy,type Order,type OrderFile,type MessageRef } from './local-orders.ts'

const logger={level:'silent',child(){return this},trace(){},debug(){},info(){},warn(){},error(){},fatal(){}}
type Socket=ReturnType<typeof makeWASocket>
type State={state:string,message:string,code:string,phone:string,paused:boolean}

// The current library does not encode the experimental audio-sticker envelope on its own.
// Feature-detect each extension to avoid encoding the same field twice on a future upgrade.
let soundProtocolInstalled=false
function soundProtocol(){
  if(soundProtocolInstalled)return
  soundProtocolInstalled=true
  const codecs=proto as any
  if(!Object.hasOwn(codecs.Message.StickerMessage.prototype,'audioMessage')){
    const encode=codecs.Message.StickerMessage.encode
    codecs.Message.StickerMessage.encode=function(value:any,writer:any){
      const result=encode.call(this,value,writer)
      if(value.audioMessage)codecs.Message.AudioMessage.encode(value.audioMessage,result.uint32(210).fork()).ldelim()
      return result
    }
  }
  if(!Object.hasOwn(codecs.Message.prototype,'audioStickerMessage')){
    const encode=codecs.Message.encode
    codecs.Message.encode=function(value:any,writer:any){
      const result=encode.call(this,value,writer)
      if(value.audioStickerMessage)codecs.Message.FutureProofMessage.encode(value.audioStickerMessage,result.uint32(1074).fork()).ldelim()
      return result
    }
  }
}

export class LocalWhatsApp {
  readonly directory:string
  socket:Socket|null=null
  state:State={state:'disconnected',message:'Conecte o número do serviço neste painel.',code:'',phone:'',paused:false}
  orders:LocalOrders
  flow:LocalOrderFlow
  private stopped=true
  private reconnects=0
  private requested=false
  private number=''
  private retry?:ReturnType<typeof setTimeout>
  private deadline?:ReturnType<typeof setTimeout>
  private lastPairing=0
  constructor(directory:string){
    this.directory=directory
    this.orders=new LocalOrders(join(directory,'orders.sqlite'))
    const settings=this.orders.settings()
    this.state.paused=settings?.paused??false
    const daily=Number(process.env.LOCAL_WHATSAPP_DAILY_LIMIT||200)
    const perFiveMinutes=Number(process.env.LOCAL_WHATSAPP_USER_LIMIT||10)
    const policy={...defaultPolicy,daily:Number.isSafeInteger(daily)&&daily>0?daily:200,
      perFiveMinutes:Number.isSafeInteger(perFiveMinutes)&&perFiveMinutes>0?perFiveMinutes:10,
      archive:settings?.archive??process.env.LOCAL_WHATSAPP_ARCHIVE!=='false',
      excluded:new Set((process.env.LOCAL_WHATSAPP_EXCLUDED_PHONES||'').split(',').map(x=>x.trim()).filter(Boolean))}
    this.flow=new LocalOrderFlow(this.orders,{
      prepare:order=>this.prepare(order),
      relay:async(jid,content,id)=>{await this.requireSocket().relayMessage(jid,content as any,{messageId:id})},
      archive:async(jid,refs)=>{
        if(!this.socket||this.state.state!=='connected')throw Error('Conexão interrompida.')
        await this.socket.chatModify({archive:true,lastMessages:refs},jid)
      },
      messageId:()=>generateMessageIDV2(this.requireSocket().user?.id),
    },policy)
    soundProtocol()
  }
  private requireSocket(){if(!this.socket||this.state.state!=='connected'||this.state.paused)throw Error('Entrega pausada ou desconectada.');return this.socket}
  ready(){return this.state.state==='connected'&&!this.state.paused&&this.orders.today()<this.flow.policy.daily}
  configure(paused:boolean,archive:boolean){
    this.orders.setSettings(paused,archive);this.state.paused=paused;this.flow.policy.archive=archive
  }
  create(outputs:OrderFile[],duration:number){
    if(!this.ready()||!this.state.phone)throw Error('Entrega temporariamente indisponível. Tente novamente em instantes.')
    const code=this.orders.create(outputs,duration)
    const link=new URL('https://wa.me/'+this.state.phone);link.searchParams.set('text',code)
    return {code,url:link.href,statusAvailable:true}
  }
  private async prepare(order:Order){
    const sock=this.requireSocket()
    if(!order.sticker)throw Error('Figurinha expirada.')
    const sticker=Buffer.from(order.sticker)
    const content=await prepareWAMessageMedia({sticker,mimetype:'image/webp',isAnimated:sticker.includes(Buffer.from('ANMF'))},
      {upload:sock.waUploadToServer,logger,mediaUploadTimeoutMs:25_000})
    Object.assign(content.stickerMessage!,{width:512,height:512,stickerSentTs:Date.now()})
    if(!order.audio)return content
    const audio=await prepareWAMessageMedia({audio:Buffer.from(order.audio),mimetype:'audio/ogg; codecs=opus',ptt:false,seconds:Math.round(order.duration)},
      {upload:sock.waUploadToServer,logger,mediaUploadTimeoutMs:25_000})
    return {audioStickerMessage:{message:{stickerMessage:{...content.stickerMessage,audioMessage:audio.audioMessage}}}}
  }
  async restore(){
    const {state}=await useMultiFileAuthState(join(this.directory,'auth'))
    if(state.creds.registered){this.stopped=false;await this.open()}
  }
  async connect(phone:string){
    if(!/^[1-9]\d{7,14}$/.test(phone))throw Error('Informe DDI, DDD e número, somente dígitos.')
    if(['connected','connecting','pairing'].includes(this.state.state))throw Error('Aguarde ou desconecte a conexão atual.')
    if(Date.now()-this.lastPairing<30_000)throw Error('Aguarde 30 segundos antes de pedir outro código.')
    this.lastPairing=Date.now();this.number=phone;this.stopped=false;this.reconnects=0
    await this.open()
  }
  private async open(){
    if(this.stopped)return
    this.state={...this.state,state:'connecting',message:'Conectando o número do serviço…',code:''}
    const {state,saveCreds}=await useMultiFileAuthState(join(this.directory,'auth'))
    if(this.stopped)return
    const sock=makeWASocket({auth:state,logger,browser:Browsers.ubuntu('Chrome'),markOnlineOnConnect:false,
      syncFullHistory:false,shouldSyncHistoryMessage:()=>false,generateHighQualityLinkPreview:false,
      getMessage:async()=>undefined,connectTimeoutMs:25_000,defaultQueryTimeoutMs:25_000})
    this.socket=sock;this.requested=false
    clearTimeout(this.deadline)
    this.deadline=setTimeout(()=>{
      if(sock===this.socket&&this.state.state!=='connected'){
        this.stopped=true;this.socket=null;sock.end(undefined)
        this.state={...this.state,state:'error',message:'A conexão expirou. Gere um novo código.',code:''}
      }
    },120_000)
    sock.ev.on('creds.update',()=>{saveCreds().catch(()=>{this.state.message='Falha ao persistir a sessão. Pause os pedidos e verifique o disco.';this.state.paused=true})})
    sock.ev.on('connection.update',async update=>{
      if(sock!==this.socket||this.stopped)return
      if(update.qr&&this.number&&!state.creds.registered&&!this.requested){
        this.requested=true
        try {
          const code=await sock.requestPairingCode(this.number)
          if(sock===this.socket)this.state={...this.state,state:'pairing',code,message:'Digite o código no seu WhatsApp Business, em Aparelhos conectados.'}
        }catch{this.stopped=true;sock.end(undefined);this.socket=null;clearTimeout(this.deadline)
          this.state={...this.state,state:'error',message:'Não foi possível gerar o código. Confira o número e tente novamente.',code:''}}
      }
      if(update.connection==='open'){
        clearTimeout(this.deadline);this.reconnects=0
        const phone=jidNormalizedUser(sock.user!.id).split('@')[0]
        this.state={...this.state,state:'connected',phone,code:'',message:'Número do serviço conectado. Pedidos válidos serão atendidos.'}
      }
      if(update.connection==='close'){
        clearTimeout(this.deadline);this.socket=null
        const reason=(update.lastDisconnect?.error as any)?.output?.statusCode
        if([DisconnectReason.loggedOut,DisconnectReason.forbidden,DisconnectReason.connectionReplaced,DisconnectReason.badSession].includes(reason)){
          this.stopped=true;this.state={...this.state,state:'error',code:'',message:'Conexão encerrada. Verifique o WhatsApp antes de reconectar.'};return
        }
        if(reason===DisconnectReason.restartRequired||(state.creds.registered&&this.reconnects<3)){
          this.reconnects++;this.state={...this.state,state:'connecting',code:'',message:'Restabelecendo a conexão…'}
          this.retry=setTimeout(()=>{if(!this.stopped)this.open().catch(()=>{this.state={...this.state,state:'error',message:'Não foi possível reconectar.'}})},reason===DisconnectReason.restartRequired?100:2000*this.reconnects)
        }else this.state={...this.state,state:'error',code:'',message:'Conexão interrompida. Gere um novo código quando estiver pronto.'}
      }
    })
    sock.ev.on('messages.upsert',event=>{
      if(event.type!=='notify'||sock!==this.socket||this.state.paused)return
      const self=[jidNormalizedUser(sock.user?.id||''),jidNormalizedUser(sock.user?.lid||'')]
      for(const message of event.messages.slice(0,50)){
        const jid=message.key.remoteJid
        if(!jid||!message.key.id)continue
        if(message.key.fromMe&&!self.includes(jid)){
          if(!this.orders.isServiceMessage(message.key.id))this.flow.activity(jid,Number(message.messageTimestamp))
          continue
        }
        const content=normalizeMessageContent(message.message)
        const text=content?.conversation||content?.extendedTextMessage?.text||''
        const ref:MessageRef={key:{id:message.key.id,remoteJid:jid,remoteJidAlt:message.key.remoteJidAlt,fromMe:!!message.key.fromMe},messageTimestamp:Number(message.messageTimestamp)}
        void this.flow.incoming(jid,text,ref).catch(()=>{this.state.message='Um pedido não foi processado. Consulte o painel; a mensagem não será reenviada automaticamente.'})
      }
    })
    sock.ev.on('messages.update',updates=>{
      if(sock!==this.socket)return
      for(const entry of updates)if(entry.key.id&&typeof entry.update.status==='number')
        void this.flow.receipt(entry.key.id,entry.update.status).catch(()=>{this.state.message='Não foi possível atualizar uma confirmação de entrega.'})
    })
  }
  async disconnect(){
    this.stopped=true;clearTimeout(this.retry);clearTimeout(this.deadline)
    const sock=this.socket;this.socket=null
    try{if(sock&&this.state.state==='connected')await sock.logout();else sock?.end(undefined)}catch{}
    const auth=join(this.directory,'auth')
    // Auth helper creates flat JSON files; avoid recursive deletion or following directory entries.
    for(const file of await readdir(auth).catch(()=>[]))if(/^[^\/\\]+\.json$/.test(file))await unlink(join(auth,file)).catch(()=>{})
    this.state={state:'disconnected',message:'Número desconectado; chaves locais apagadas. Confira os aparelhos conectados no WhatsApp.',phone:'',code:'',paused:false}
  }
}

let service:LocalWhatsApp|undefined
export const localWhatsApp=()=>service
export const localWhatsAppEnabled=()=>process.env.LOCAL_WHATSAPP_ENABLED==='true'

export async function startLocalWhatsApp(){
  if(!localWhatsAppEnabled()||service)return
  const directory=resolve('.local-whatsapp')
  await mkdir(directory,{recursive:true,mode:0o700})
  service=new LocalWhatsApp(directory)
  const adminPort=Number(process.env.LOCAL_WHATSAPP_ADMIN_PORT||3002)
  if(!Number.isInteger(adminPort)||adminPort<1024||adminPort>65535)throw Error('Porta do painel local inválida.')
  const session=randomBytes(32).toString('hex')
  const admin=createServer({requestTimeout:15_000},async(req,res)=>{
    try{await adminRoute(req,res,service!,session,adminPort)}catch{
      if(!res.headersSent)json(res,503,{error:'Não foi possível atender a solicitação local.'});else res.end()
    }
  })
  await new Promise<void>((resolve,reject)=>{admin.once('error',reject);admin.listen(adminPort,'127.0.0.1',resolve)})
  console.log(`Painel privado da Figuraria: http://127.0.0.1:${adminPort}/`)
  const cleanup=setInterval(()=>service?.orders.purge(),60_000);cleanup.unref()
  await service.restore()
}

function json(res:ServerResponse,status:number,value:unknown){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(value))}
async function adminRoute(req:IncomingMessage,res:ServerResponse,bot:LocalWhatsApp,session:string,port:number){
  const host=req.headers.host
  if(![`127.0.0.1:${port}`,`localhost:${port}`].includes(host||'')||req.headers['sec-fetch-site']==='cross-site'){
    json(res,403,{error:'Painel disponível apenas neste computador.'});return
  }
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer')
  const path=new URL(req.url||'/','http://localhost').pathname
  if(req.method==='GET'&&path==='/'){
    res.setHeader('Set-Cookie',`figuraria_admin=${session}; HttpOnly; SameSite=Strict; Path=/`)
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'})
    res.end(await readFile(new URL('../operator/index.html',import.meta.url)));return
  }
  if(req.method==='GET'&&['/operator.js','/operator.css'].includes(path)){
    res.writeHead(200,{'Content-Type':path.endsWith('.js')?'application/javascript':'text/css','Cache-Control':'no-store'})
    res.end(await readFile(new URL('../operator'+path,import.meta.url)));return
  }
  const cookie=/(?:^|;\s*)figuraria_admin=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie||'')?.[1]||''
  if(cookie.length!==session.length||!timingSafeEqual(Buffer.from(cookie),Buffer.from(session))){json(res,401,{error:'Abra o painel local para iniciar uma sessão.'});return}
  if(req.method==='GET'&&path==='/api/status'){
    json(res,200,{...bot.state,archive:bot.flow.policy.archive,today:bot.orders.today(),daily:bot.flow.policy.daily,
      perFiveMinutes:bot.flow.policy.perFiveMinutes,orders:bot.orders.list()});return
  }
  if(req.method!=='POST'||req.headers.origin!==`http://${host}`||req.headers['content-type']!=='application/json'){
    json(res,403,{error:'Atualize o painel e tente novamente.'});return
  }
  const chunks:Buffer[]=[];let size=0
  for await(const chunk of req){size+=chunk.length;if(size>4096){json(res,413,{error:'Solicitação excede o limite.'});return}chunks.push(Buffer.from(chunk))}
  let body:any
  try{body=JSON.parse(Buffer.concat(chunks).toString())}catch{json(res,400,{error:'Solicitação inválida.'});return}
  try{
    if(path==='/api/connect')await bot.connect(String(body.phone||'').replace(/\D/g,''))
    else if(path==='/api/disconnect')await bot.disconnect()
    else if(path==='/api/settings'){
      if(typeof body.paused!=='boolean'||typeof body.archive!=='boolean')throw Error('Confira as opções do painel.')
      bot.configure(body.paused,body.archive)
    }else{json(res,404,{error:'Página não encontrada.'});return}
    json(res,200,{ok:true})
  }catch(error){json(res,400,{error:error instanceof Error?error.message:'Solicitação recusada.'})}
}

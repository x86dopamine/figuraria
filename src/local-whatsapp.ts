import {setTimeout as waitForGroupDelivery} from 'node:timers/promises'
import {retryGroupDelivery,waitForGroupDeliveryAck} from './group-delivery-retry.ts'
import {scheduleGroupMessageExpiry,claimExpiredGroupMessageExpirations,completeGroupMessageExpiry,retryGroupMessageExpiry,discardStalledGroupMessageExpirations,isFreshGroupCleanupEvent,groupMessageRetentionMs,type GroupMessageKey} from './group-message-expiry.ts'
import {FreeTrialModerationState,freeTrialModerationGraceLimit,freeTrialModerationWarningLimit,classifyGroupMessage,isGroupControlContent,registerFreeTrialOffTopicStrike} from './group-moderation.ts'
import {freeTrialGroupInvite,normalizeGroupTrialCode,isAllowedFreeTrialGroupMessage,claimGroupFreeTrial,releaseGroupFreeTrial,completeGroupFreeTrial,renewGroupFreeTrial} from './group-free-trial.ts'
import {freeVipGroupButtonsNotice,freeVipGroupLinksNotice,planWelcomeNotice} from './free-vip-notice.ts'
import {referralProgress,referralProgressMessage} from './referrals.ts'
import { mkdir, readFile, readdir, unlink } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createCipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import makeWASocket,{Browsers,DisconnectReason,useMultiFileAuthState,prepareWAMessageMedia,downloadMediaMessage,proto,
  generateMessageIDV2,generateWAMessageFromContent,getMediaKeys,normalizeMessageContent,jidNormalizedUser,getBinaryNodeChild,getBinaryNodeChildren} from 'baileys'
import { LocalOrders,LocalOrderFlow,defaultPolicy,type Order,type OrderFile,type MessageRef } from './local-orders.ts'
import { clearPostgresAuthState, createPostgresAuthState, whatsappAuthRepository } from './local-whatsapp-auth.ts'
import { clientAddress } from './client-address.ts'
import {caktoReady,caktoStore,caktoUpgradeReady,setWalletCookie} from './cakto.ts'
import {animatedStickerMaxBytes,bindStickerAudio,checkStickerDeliverySize,prepareSoundStickerImage,soundStickerMaxBytes,type MediaOutput} from './media.ts'
import {convertMediaRemotely} from './conversion-service.ts'
import {hasCommandUnlimitedAccess,listCommandPhones,normalizeCommandPhones,replaceCommandPhones} from './whatsapp-command-access.ts'
import {WhatsAppStickerCommands,liveStickerCommandEvent,liveNewsletterStickerCommandEvent,livePrivateSomEvent,stickerCommandAuthorJids,stickerCommand} from './whatsapp-commands.ts'
import {channelCanPublish,channelInviteCode,describeChannelError} from './channel-publishing.ts'
import {getCatalogSticker,publishCatalogSticker} from './sticker-catalog.ts'
import {downloadTikTokVideo,findTikTokUrl,ownTikTokRequest} from './tiktok.ts'
import {completeGroupSomUse,reserveGroupSomUse,releaseGroupSomUse} from './group-som-store.ts'
import {completeFirstContactWelcome,reserveFirstContactWelcome,releaseFirstContactWelcome} from './whatsapp-welcome-store.ts'
import { WhatsAppSendGuard } from './whatsapp-send-guard.ts'
import {recordWhatsAppHealth,whatsappHealthSummary} from './whatsapp-health.ts'
import {loadPendingGroupFreeTrialForPreparation} from './group-free-trial.ts'
import {pool} from './db.ts'
import type {PoolClient} from 'pg'
import {delayAutomaticReply,claimPromotionNotice,AutomaticTextDedup,getAutomaticReplyDelayMs,
  setAutomaticReplyDelaySeconds,loadRemoteReplyDelay,saveRemoteReplyDelay,getSomOnly,setSomOnly,saveRemoteSomOnly,isPromotionNotice} from './whatsapp-notice-policy.ts'

const logger={level:'silent',child(){return this},trace(){},debug(){},info(){},warn(){},error(){},fatal(){}}
// Automatic channel processing was disabled by the owner; keep it off across redeploys.
const channelAutomationEnabled=false
const mirrorSourceChannelInvites=['0029VbE0ZAv23n3dyNsfrD30','0029Vb9YXh14SpkDTAStY50P'] as const
const mirrorHistoryFetchSize=100
const mirrorQueueHighWatermark=40
type Socket=ReturnType<typeof makeWASocket>
type State={state:string,message:string,code:string,phone:string,paused:boolean}
export class WhatsAppRecipientNotFoundError extends Error{
  constructor(message='Não encontramos uma conta ativa do WhatsApp nesse número. Confira o DDI, o DDD e o número.'){
    super(message);this.name='WhatsAppRecipientNotFoundError'
  }
}
type ChannelPublishingStatus={canPublish:boolean,canAttempt:boolean,role:string,state:string,target?:{jid:string,role:string,name?:string}}
type AuthState=Awaited<ReturnType<typeof useMultiFileAuthState>>

function wireVarint(bytes:Uint8Array,start:number):{value:number,next:number}|undefined{
  let value=0,multiplier=1,position=start
  for(let count=0;count<10&&position<bytes.length;count++){
    const byte=bytes[position++]
    value+=(byte&0x7f)*multiplier
    if((byte&0x80)===0)return {value,next:position}
    multiplier*=128
  }
  return undefined
}
function wireBytesField(input:Uint8Array|Buffer,fieldNumber:number):Buffer|undefined{
  const bytes=Buffer.from(input)
  let position=0
  while(position<bytes.length){
    const tag=wireVarint(bytes,position)
    if(!tag||tag.value===0)return undefined
    position=tag.next
    const field=Math.floor(tag.value/8),wire=tag.value%8
    if(wire===0){
      const value=wireVarint(bytes,position)
      if(!value)return undefined
      position=value.next
    }else if(wire===1)position+=8
    else if(wire===2){
      const length=wireVarint(bytes,position)
      if(!length)return undefined
      position=length.next
      const end=position+length.value
      if(end>bytes.length)return undefined
      if(field===fieldNumber)return bytes.subarray(position,end)
      position=end
    }else if(wire===5)position+=4
    else return undefined
    if(position>bytes.length)return undefined
  }
  return undefined
}
function decodeAudioStickerWire(input:Uint8Array|Buffer):any{
  try{
    const futureProof=wireBytesField(input,134)
    if(!futureProof)return undefined
    const innerMessage=wireBytesField(futureProof,1)
    if(!innerMessage)return undefined
    const stickerBytes=wireBytesField(innerMessage,26)
    if(!stickerBytes)return undefined
    const audioBytes=wireBytesField(stickerBytes,26)
    const codecs=proto as any
    const stickerMessage=channelProtoJSON(codecs.Message.StickerMessage.decode(stickerBytes))
    if(audioBytes)stickerMessage.audioMessage=channelProtoJSON(codecs.Message.AudioMessage.decode(audioBytes))
    return {message:{stickerMessage}}
  }catch{return undefined}
}
// The current library may drop sound stickers before the app sees a channel event.
// Recover WA's experimental Message field 134 and its embedded audio at decode time.
let soundProtocolInstalled=false
function soundProtocol(){
  if(soundProtocolInstalled)return
  soundProtocolInstalled=true
  const codecs=proto as any
  if(!Object.hasOwn(codecs.Message.StickerMessage.prototype,'audioMessage')){
    const encodeSticker=codecs.Message.StickerMessage.encode
    codecs.Message.StickerMessage.encode=function(value:any,writer:any){
      const result=encodeSticker.call(this,value,writer)
      if(value.audioMessage){
        result.uint32(192).uint32(0)
        codecs.Message.AudioMessage.encode(value.audioMessage,result.uint32(210).fork()).ldelim()
      }
      return result
    }
  }
  const encodeMessage=codecs.Message.encode
  const hasAudioStickerField=Object.hasOwn(codecs.Message.prototype,'audioStickerMessage')
  codecs.Message.encode=function(value:any,writer:any){
    const wrapper=value?.[soundStickerWrapperBytes]
    if(wrapper){
      const {stickerMessage:_sticker,...rest}=value
      const result=encodeMessage.call(this,rest,writer)
      result.uint32(1074).bytes(wrapper)
      return result
    }
    const result=encodeMessage.call(this,value,writer)
    if(!hasAudioStickerField&&value?.audioStickerMessage){
      codecs.Message.FutureProofMessage.encode(value.audioStickerMessage,result.uint32(1074).fork()).ldelim()
    }
    return result
  }
  if(!codecs.Message.decode.__figurariaSoundSticker){
    const decodeMessage=codecs.Message.decode
    const decode=function(this:any,input:any,length?:number){
      const reader=input&&typeof input.pos==='number'&&input.buf instanceof Uint8Array?input:undefined
      const start=reader?.pos||0
      const source=reader?.buf||input
      const result=decodeMessage.call(this,input,length)
      try{
        const end=reader?.pos??(Number.isSafeInteger(length)?start+Number(length):source?.byteLength??0)
        const raw=Buffer.from(source).subarray(start,end)
        const soundSticker=decodeAudioStickerWire(raw)
        if(soundSticker)result.audioStickerMessage=soundSticker
      }catch{}
      return result
    }
    Object.defineProperty(decode,'__figurariaSoundSticker',{value:true})
    codecs.Message.decode=decode
  }
  const preserveJSON=(type:any,field:string,marker:string)=>{
    const original=type?.prototype?.toJSON
    if(typeof original!=='function'||type.prototype[marker])return
    const patched=function(this:any){
      const plain=original.call(this)
      if(this[field]!=null)plain[field]=channelProtoJSON(this[field])
      return plain
    }
    Object.defineProperty(type.prototype,marker,{value:true})
    type.prototype.toJSON=patched
  }
  preserveJSON(codecs.Message,'audioStickerMessage','__figurariaAudioStickerJSON')
  preserveJSON(codecs.Message.StickerMessage,'audioMessage','__figurariaAudioJSON')
}

function stickerContentOf(message:any){
  const content=normalizeMessageContent(message?.message) as any
  const raw=message?.message as any
  return content?.stickerMessage||content?.audioStickerMessage?.message?.stickerMessage||
    raw?.stickerMessage||raw?.audioStickerMessage?.message?.stickerMessage||null
}
function channelProtoJSON(value:any):any{
  if(value==null)return value
  if(Array.isArray(value))return value.map(channelProtoJSON)
  const plain=typeof value.toJSON==='function'?value.toJSON():value
  if(!plain||typeof plain!=='object')return plain
  for(const key of ['audioStickerMessage','audioMessage','message','stickerMessage']){
    if(value[key]!=null)plain[key]=channelProtoJSON(value[key])
  }
  return plain
}
const soundStickerWrapperBytes=Symbol.for('figuraria.soundStickerWrapperBytes')
function protobufVarint(value:number):Buffer{
  const bytes:number[]=[]
  do{
    let byte=value%128
    value=Math.floor(value/128)
    if(value)byte|=0x80
    bytes.push(byte)
  }while(value)
  return Buffer.from(bytes)
}
function protobufBytesField(field:number,payload:Uint8Array):Buffer{
  return Buffer.concat([protobufVarint(field*8+2),protobufVarint(payload.length),Buffer.from(payload)])
}
function buildSoundStickerWrapper(sticker:any,audio:any):Buffer{
  const {premium:_premium,emojis:_emojis,audioMessage:_audio,...baseSticker}=sticker
  const stickerBytes=Buffer.concat([
    proto.Message.StickerMessage.encode(baseSticker).finish(),
    protobufVarint(24*8),protobufVarint(0),
    protobufBytesField(25,Buffer.from('🔊','utf8')),
    protobufBytesField(26,proto.Message.AudioMessage.encode(audio).finish())
  ])
  return protobufBytesField(1,protobufBytesField(26,stickerBytes))
}
async function createAudioStreamingSidecar(audio:Buffer,audioMessage:any):Promise<Buffer>{
  const mediaKey=channelBytes(audioMessage?.mediaKey)
  const expectedHash=channelBytes(audioMessage?.fileEncSha256)
  const plainHash=channelBytes(audioMessage?.fileSha256)
  if(!mediaKey||mediaKey.length!==32||!expectedHash||expectedHash.length!==32||!plainHash||plainHash.length!==32){
    throw Error('O upload do áudio não retornou as chaves necessárias para reproduzir a figurinha.')
  }
  if(!timingSafeEqual(createHash('sha256').update(audio).digest(),plainHash))
    throw Error('O áudio preparado não corresponde ao arquivo da figurinha.')
  const keys=await getMediaKeys(mediaKey,'audio')
  if(!keys?.iv||!keys.cipherKey||!keys.macKey)throw Error('Não foi possível preparar o streaming do áudio.')
  const iv=Buffer.from(keys.iv)
  const cipherKey=Buffer.from(keys.cipherKey)
  const macKey=Buffer.from(keys.macKey)
  const cipher=createCipheriv('aes-256-cbc',cipherKey,iv)
  const encrypted=Buffer.concat([cipher.update(audio),cipher.final()])
  const mac=createHmac('sha256',macKey).update(iv).update(encrypted).digest().subarray(0,10)
  const actualHash=createHash('sha256').update(encrypted).update(mac).digest()
  if(!timingSafeEqual(actualHash,expectedHash))throw Error('O áudio enviado não confere com a mídia criptografada.')
  const chunks:Buffer[]=[]
  for(let start=0;start<encrypted.length;start+=64*1024){
    const previous=start===0?iv:encrypted.subarray(start-16,start)
    const chunk=encrypted.subarray(start,start+64*1024)
    chunks.push(createHmac('sha256',macKey).update(previous).update(chunk).digest().subarray(0,10))
  }
  return Buffer.concat(chunks)
}

function channelHistoryRows(result:any,jid:string):any[]{
  if(Array.isArray(result))return result
  if(Array.isArray(result?.messages))return result.messages
  if(Array.isArray(result?.updates))return result.updates
  const updates=(result?.tag==='message_updates'?result:getBinaryNodeChild(result,'message_updates')) as any
  const direct=(result?.tag==='messages'?result:getBinaryNodeChild(result,'messages')) as any
  const nested=updates?getBinaryNodeChild(updates,'messages') as any:null
  const container=direct||nested||updates
  if(!container)return []
  return getBinaryNodeChildren(container,'message').flatMap((node:any)=>{
    const plaintext=getBinaryNodeChild(node,'plaintext') as any
    const raw=plaintext?.content
    if(!raw)return []
    try{
      const bytes=Buffer.isBuffer(raw)||raw instanceof Uint8Array?Buffer.from(raw):Buffer.from(String(raw),'binary')
      const decoded=proto.Message.decode(bytes)
      const message=channelProtoJSON(decoded)
      const id=String(node.attrs?.message_id||node.attrs?.server_id||'')
      if(!id)return []
      const serverId=String(node.attrs?.server_id||node.attrs?.message_id||'')
      const timestamp=Number(node.attrs?.t||0)
      const full=proto.WebMessageInfo.fromObject({
        key:{remoteJid:jid,id,fromMe:false},message,messageTimestamp:timestamp
      }).toJSON()
      full.message=message
      return [{server_id:serverId,message:full,timestamp}]
    }catch{return []}
  })
}
function channelBytes(value:any):Buffer|undefined{
  if(Buffer.isBuffer(value))return value
  if(value instanceof Uint8Array)return Buffer.from(value)
  if(typeof value==='string'&&value){
    const encoded=value.replace(/^data:[^,]*;base64,/i,'')
    const bytes=Buffer.from(encoded,'base64')
    return bytes.length?bytes:undefined
  }
  return undefined
}
function safeNewsletterMediaURL(media:any):URL{
  const isAllowed=(url:URL)=>url.protocol==='https:'&&!url.username&&!url.password&&
    (!url.port||url.port==='443')&&(url.hostname==='whatsapp.net'||url.hostname.endsWith('.whatsapp.net'))
  const directPath=typeof media?.directPath==='string'?media.directPath:''
  if(directPath.startsWith('/')&&!directPath.startsWith('//')&&!directPath.includes('\\'))
    return new URL(directPath,'https://mmg.whatsapp.net')
  const mediaUrl=typeof media?.url==='string'?media.url:''
  if(mediaUrl){
    try{
      const parsed=new URL(mediaUrl)
      if(isAllowed(parsed)&&parsed.hostname!=='a.whatsapp.net'&&parsed.pathname!=='/')return parsed
    }catch{}
  }
  throw Error('A mídia do canal não tem um caminho seguro para download.')
}
async function downloadNewsletterMedia(media:any,maxBytes:number,label:string):Promise<Buffer>{
  const expectedHash=channelBytes(media?.fileSha256)
  if(!expectedHash||expectedHash.length!==32)throw Error(`A mídia de ${label} não tem um SHA-256 válido.`)
  let url=safeNewsletterMediaURL(media)
  let response:Response|undefined
  for(let redirects=0;redirects<=5;redirects++){
    if(url.protocol!=='https:'||!url.hostname.endsWith('.whatsapp.net')||url.hostname==='a.whatsapp.net'||
      url.username||url.password||(url.port&&url.port!=='443'))throw Error('O servidor de mídia do canal não é permitido.')
    response=await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(20_000)})
    if([301,302,303,307,308].includes(response.status)){
      if(redirects===5)throw Error('A mídia do canal excedeu o limite de redirecionamentos.')
      const location=response.headers.get('location')
      if(!location)throw Error('O servidor de mídia retornou um redirecionamento inválido.')
      url=new URL(location,url)
      continue
    }
    break
  }
  if(!response?.ok)throw Error(`Falha ao baixar ${label} do canal (HTTP ${response?.status||0}).`)
  const contentLength=Number(response.headers.get('content-length')||0)
  if(Number.isFinite(contentLength)&&contentLength>maxBytes)throw Error(`${label} excede o limite: ${contentLength} bytes (máximo ${maxBytes}).`)
  const chunks:Buffer[]=[]
  let size=0
  if(response.body){
    for await(const chunk of response.body as any){
      const bytes=Buffer.from(chunk as Uint8Array)
      size+=bytes.length
      if(size>maxBytes)throw Error(`${label} excede o limite: mais de ${maxBytes} bytes.`)
      chunks.push(bytes)
    }
  }
  const mediaBuffer=Buffer.concat(chunks,size)
  if(!mediaBuffer.length)throw Error('O servidor do canal retornou mídia vazia.')
  const actualHash=createHash('sha256').update(mediaBuffer).digest()
  if(!actualHash.equals(expectedHash))throw Error('O SHA-256 da mídia do canal não confere.')
  return mediaBuffer
}
async function downloadChannelMedia(sock:Socket,message:any,media:any,type:'sticker'|'audio'|'image'|'video',maxBytes:number):Promise<Buffer>{
  const label=type==='audio'?'Áudio':type==='sticker'?'Figurinha':type==='video'?'Vídeo':'Imagem'
  const mediaKey=channelBytes(media?.mediaKey)
  if(!mediaKey?.length)return downloadNewsletterMedia(media,maxBytes,label)
  const mediaContent={...media,mediaKey,url:typeof media.url==='string'&&media.url?media.url:'https://mmg.whatsapp.net'}
  const envelope={key:message.key,message:{[`${type}Message`]:mediaContent},messageTimestamp:message.messageTimestamp}
  const downloaded=await downloadMediaMessage(envelope as any,'buffer',{},{
    logger,reuploadRequest:(value:any)=>sock.updateMediaMessage(value)
  }) as Buffer
  const mediaBuffer=Buffer.isBuffer(downloaded)?downloaded:Buffer.from(downloaded)
  if(mediaBuffer.length>maxBytes)throw Error(`${label} excede o limite: ${mediaBuffer.length} bytes (máximo ${maxBytes}).`)
  return mediaBuffer
}

export class LocalWhatsApp {
  readonly directory:string
  socket:Socket|null=null
  state:State={state:'disconnected',message:'Conecte o número do serviço neste painel.',code:'',phone:'',paused:false}
  orders:LocalOrders
  flow:LocalOrderFlow
  private stickerCommands:WhatsAppStickerCommands
  private sends = new WhatsAppSendGuard()
  private automaticTexts=new AutomaticTextDedup()
  private healthCommandSends=new Map<string,number>()
  private stopped=true
  private reconnects=0
  private requested=false
  private number=''
  private retry?:ReturnType<typeof setTimeout>
  private deadline?:ReturnType<typeof setTimeout>
  private channelCache?:{until:number,status:ChannelPublishingStatus}
  private manualStickerChannelCache?:{until:number,jid:string,allowed:boolean}
  private manualStickerRefresh?:ReturnType<typeof setInterval>
  private tiktokRequestIds=new Map<string,number>()
  private firstContactWelcomeTasks=new Map<string,Promise<void>>()
  private freeTrialGroupJid=''
  private groupMessageExpiryTimer?:ReturnType<typeof setInterval>
  private groupMessageExpiryRunning=false
  private groupMessageExpiryLastWarning=0
  private groupDeleteMetadata=new Map<string,{expiresAt:number,promise:Promise<any>}>()
  private groupRetryMessages=new Map<string,{expiresAt:number,message:proto.IMessage}>()
  private groupStickerTasks=new Map<string,Promise<void>>()
  private pendingGroupRedemptions=new Set<string>()
  private freeTrialModerationTails=new Map<string,Promise<void>>()
  private freeTrialModerationState=new FreeTrialModerationState()
  private pendingFreeTrialBans=new Set<string>()
  private pendingFreeTrialModeration=new Set<string>()
  private preparedGroupFreeTrials=new Map<string,{expiresAt:number,socket:Socket,promise:Promise<unknown>}>()
  private activeGroupFreeTrialPrewarms=0
  private channelUpdates=new Map<string,{until:number}>()
  private channelUpdateTasks=new Map<string,Promise<void>>()
  private mirrorSourceChannels=new Map<string,string>()
  private mirrorHistoryImported=new Set<string>()
  private mirrorHistoryTasks=new Map<string,Promise<boolean>>()
  private mirrorStartTask?:Promise<void>
  private mirrorStartSocket?:Socket
  private mirrorRefresh?:ReturnType<typeof setInterval>
  private mirrorQueue:Promise<void>=Promise.resolve()
  private mirrorFailureLogs=new Map<string,{startedAt:number,count:number}>()
  readonly slot?:1|2
  constructor(directory:string,slot?:1|2){
    this.slot=slot
    this.directory=directory
    this.orders=new LocalOrders(join(directory,'orders.sqlite'))
    const settings=this.orders.settings()
    if(!remoteAdminEnabled()){
      const row=this.orders.db.prepare("SELECT value FROM settings WHERE key='reply-delay'").get()
      if(row)setAutomaticReplyDelaySeconds(Number(row.value))
      const mode=this.orders.db.prepare("SELECT value FROM settings WHERE key='som-only'").get()
      if(mode)setSomOnly(mode.value==='true')
    }
    this.state.paused=settings?.paused??false
    const daily=Number(process.env.LOCAL_WHATSAPP_DAILY_LIMIT||200)
    const perFiveMinutes=Number(process.env.LOCAL_WHATSAPP_USER_LIMIT||10)
    const policy={...defaultPolicy,daily:Number.isSafeInteger(daily)&&daily>0?daily:200,
      perFiveMinutes:Number.isSafeInteger(perFiveMinutes)&&perFiveMinutes>0?perFiveMinutes:10,
      archive:settings?.archive??process.env.LOCAL_WHATSAPP_ARCHIVE!=='false',
      excluded:new Set((process.env.LOCAL_WHATSAPP_EXCLUDED_PHONES||'').split(',').map(x=>x.trim()).filter(Boolean))}
    this.flow=new LocalOrderFlow(this.orders,{
      prepare:order=>this.prepare(order),
      relay:async(jid,content,id)=>{
        if(getSomOnly()&&isPromotionNotice(String((content as any)?.extendedTextMessage?.text||'')))throw Error('Promoções silenciadas.')
        if((content as any)?.extendedTextMessage?.text)await delayAutomaticReply()
        const sock=this.requireSocket()
        try{await this.sendWhileConnected(sock,()=>sock.relayMessage(jid,content as any,{messageId:id}))}
        catch(error){if(!(content as any)?.extendedTextMessage)recordWhatsAppHealth('send_failed',id);throw error}
      },
      archive:async(jid,refs)=>{
        if(!this.socket||this.state.state!=='connected')throw Error('Conexão interrompida.')
        await this.socket.chatModify({archive:true,lastMessages:refs},jid)
      },
      messageId:()=>generateMessageIDV2(this.requireSocket().user?.id),
      publishRedeemedSticker:order=>this.queueTargetRedemption(order),
    },policy)
    soundProtocol()
    this.stickerCommands=new WhatsAppStickerCommands({
      convert:convertMediaRemotely,
      somOnly:getSomOnly,
      allowed:async phone=>hasCommandUnlimitedAccess(phone,await this.getCommandPhones())||await caktoStore().hasLifetimeForPhone(phone),
      hasPackage:phone=>Promise.resolve(caktoStore().hasPackageForPhone(phone)),
      reservePaid:phone=>Promise.resolve(caktoStore().reserveByPhone(phone)),
      finishPaid:(id,success)=>Promise.resolve(caktoStore().finishPhoneReservation(id,success)),
      allowRepeatedOffer:phone=>this.sends.claimNotice('vip-offer:'+phone,10*60_000),
      download:async(envelope,media)=>{
        const sock=this.requireSocket()
        if(String(envelope?.key?.remoteJid||'').endsWith('@newsletter')){
          const type=media.kind==='video'?'video':'image'
          const content=normalizeMessageContent(envelope.message)?.[`${type}Message`]
          if(!content)throw Error('Não consegui localizar a mídia da atualização do canal.')
          const bytes=await downloadChannelMedia(sock,envelope,content,type,16*1024*1024)
          return {...media,bytes}
        }
        const signal=AbortSignal.timeout(15_000)
        const timeout=new Promise<never>((_,reject)=>{
          signal.addEventListener('abort',()=>reject(Error('O vídeo demorou muito tempo para baixar. Reenvie o arquivo e tente novamente.')),{once:true})
        })
        const download=downloadMediaMessage(envelope as any,'buffer',{options:{signal}},{
          logger,reuploadRequest:(value:any)=>sock.updateMediaMessage(value)
        })
        const bytes=await Promise.race([download,timeout])
        return {...media,bytes:Buffer.from(bytes)}
      },
      send:async(jid,outputs,seconds)=>{
        const sock=this.requireSocket(),messageId=generateMessageIDV2(sock.user?.id)
        this.stickerCommands.trackOutgoing(messageId)
        if(jid.endsWith('@newsletter')){
          if(!await this.isManualStickerChannel(sock,jid))throw Error('Só posso publicar no canal Figuraria quando a conta conectada for administradora.')
          const sticker=outputs.find(output=>output.type==='sticker')
          if(!sticker)throw Error('A conversão não produziu uma figurinha.')
          const audio=outputs.find(output=>output.type==='audio')
          await this.publishStickerToChannel(sticker.bytes,jid,messageId,audio?.bytes,seconds)
          return
        }
        const content=await this.prepareCommand(outputs,seconds)
        try{
          const sentId=jid.endsWith('@lid')||jid.endsWith('@s.whatsapp.net')
            ?await this.sendPrivateStickerCommandMessage(sock,jid,content as any,messageId)
            :await this.sendWhileConnected(sock,async()=>{
              await sock.relayMessage(jid,content as any,{messageId})
              return messageId
            })
          const now=Date.now()
          for(const [id,at] of this.healthCommandSends)if(now-at>600_000)this.healthCommandSends.delete(id)
          if(this.healthCommandSends.size>=2000)this.healthCommandSends.delete(this.healthCommandSends.keys().next().value!)
          this.healthCommandSends.set(sentId,now)
        }catch(error){recordWhatsAppHealth('send_failed',messageId);throw error}
      },
      sendText:async(jid,text,commandReply)=>{
        if(!this.automaticTexts.claim(jid,text))return
        await delayAutomaticReply()
        try{
        const sock=this.requireSocket(),messageId=generateMessageIDV2(sock.user?.id)
        this.stickerCommands.trackOutgoing(messageId)
        if(jid.endsWith('@newsletter')){
          if(!await this.isManualStickerChannel(sock,jid))throw Error('Só posso responder no canal Figuraria quando a conta conectada for administradora.')
          await this.publishTextToChannel(text,jid,messageId)
          return
        }
        if(commandReply&&(jid.endsWith('@s.whatsapp.net')||jid.endsWith('@lid'))){
          const prompt=text.startsWith('Digite um tempo')
          console.info('[som] Resposta na fila.',{prompt})
          const message=generateWAMessageFromContent(jid,{extendedTextMessage:{text}},{userJid:sock.user!.id,messageId})
          await this.sendPrivateStickerCommandMessage(sock,jid,message.message!,messageId,prompt)
        }else await this.sendWhileConnected(sock,()=>sock.sendMessage(jid,{text},{messageId}))
        }catch(error){this.automaticTexts.release(jid,text);throw error}
      },
      report:error=>console.warn('[comandos] Falha ao criar figurinha:',error instanceof Error?error.message:'erro desconhecido'),
      reserveGroupSom:phone=>reserveGroupSomUse(phone),
      claimPromotion:phone=>claimPromotionNotice(phone),
      publishCatalog:(outputs,seconds)=>publishCatalogSticker(outputs,seconds),
      getCatalogSticker:code=>getCatalogSticker(code),
      completeGroupSom:(phone,reservationId)=>completeGroupSomUse(phone,reservationId),
      releaseGroupSom:(phone,reservationId)=>releaseGroupSomUse(phone,reservationId)
    })
  }
  private async sendPrivateStickerCommandMessage(sock:Socket,jid:string,content:proto.IMessage,messageId:string,refreshDevices=false){
    const send=async(target:string,id:string)=>{
      let ack:ReturnType<typeof waitForGroupDeliveryAck>|undefined
      try{
        await this.sendWhileConnected(sock,async()=>{
          if(refreshDevices){
            try{await sock.getUSyncDevices([target],false,false)}
            catch{console.warn('[som] Não foi possível atualizar os aparelhos do destinatário.')}
          }
          console.info('[som] Enviando ao WhatsApp.',{address:target.endsWith('@lid')?'lid':'phone'})
          ack=waitForGroupDeliveryAck(sock.ws,null,id)
          await sock.relayMessage(target,content,{messageId:id})
        })
        await ack!.result
        console.info('[som] WhatsApp aceitou o envio.')
        return id
      }finally{ack?.cancel()}
    }
    const primary=jidNormalizedUser(jid)
    try{return await send(primary,messageId)}
    catch(error){
      const status=(error as {statusCode?:number}|undefined)?.statusCode
      console.warn('[som] Envio privado sem confirmação.',{status:status??null})
      // 479 rejects the address or device information. Try the other verified
      // address once. Timeouts and account restrictions must not be retried.
      if(status!==479||sock!==this.socket)throw error
      const mapping=sock.signalRepository.lidMapping
      const alternate=primary.endsWith('@lid')?await mapping.getPNForLID(primary):await mapping.getLIDForPN(primary)
      const verified=alternate&&jidNormalizedUser(alternate)
      if(!verified||verified===primary||!verified.endsWith(primary.endsWith('@lid')?'@s.whatsapp.net':'@lid'))throw error
      const retryId=generateMessageIDV2(sock.user?.id)
      this.stickerCommands.trackOutgoing(retryId)
      return send(verified,retryId)
    }
  }
  private async senderPhone(jid:string,alternate=''){
    const candidates=[alternate,jid].sort((a,b)=>Number(b.endsWith('@s.whatsapp.net'))-Number(a.endsWith('@s.whatsapp.net')))
    for(const candidate of candidates){
      if(candidate.endsWith('@s.whatsapp.net')){
        const phone=candidate.split('@')[0].split(':')[0]
        if(/^[1-9]\d{7,14}$/.test(phone))return phone
      }
      if(candidate.endsWith('@lid')){
        try{
          const mapped=await this.socket?.signalRepository.lidMapping.getPNForLID(jidNormalizedUser(candidate))
          if(mapped?.endsWith('@s.whatsapp.net')){
            const phone=mapped.split('@')[0].split(':')[0]
            if(/^[1-9]\d{7,14}$/.test(phone))return phone
          }
        }catch{}
      }
    }
    return ''
  }
  private async resolveGroupMessageDeleteKey(sock:Socket,key:GroupMessageKey,jid:string):Promise<GroupMessageKey>{
    const deleteKey={...key,remoteJid:jid}
    const addresses=[key.participant,key.participantAlt].filter((value):value is string=>typeof value==='string'&&Boolean(value))
    if(!addresses.length)return deleteKey
    let cached=this.groupDeleteMetadata.get(jid)
    if(!cached||cached.expiresAt<=Date.now()){
      const entry:{expiresAt:number,promise:Promise<any>}={expiresAt:Date.now()+60_000,promise:Promise.resolve(undefined)}
      entry.promise=this.sendWhileConnected(sock,()=>sock.groupMetadata(jid),true,'background')
        .catch(error=>{
          if(this.groupDeleteMetadata.get(jid)===entry)this.groupDeleteMetadata.delete(jid)
          throw error
        })
      this.groupDeleteMetadata.set(jid,entry)
      cached=entry
    }
    let metadata:any
    try{metadata=await cached.promise}catch{return deleteKey}
    if(sock!==this.socket||!Array.isArray(metadata?.participants))return deleteKey
    const normalizedAddresses=new Set(addresses.map(jidNormalizedUser))
    const member=metadata.participants.find((candidate:any)=>
      [candidate.id,candidate.lid,candidate.phoneNumber].some((value:any)=>
        typeof value==='string'&&normalizedAddresses.has(jidNormalizedUser(value))))
    if(!member)return deleteKey
    const mode=String(metadata.addressingMode||'lid').toLowerCase()
    const known=[member.id,member.lid,member.phoneNumber,...addresses].filter((value:any)=>typeof value==='string')
    const lid=known.find((value:string)=>value.endsWith('@lid'))
    const phone=known.find((value:string)=>value.endsWith('@s.whatsapp.net'))
    const primary=mode==='pn'?phone:lid
    const alternate=mode==='pn'?lid:phone
    const result:GroupMessageKey={...deleteKey,participant:primary||key.participant||key.participantAlt||member.id}
    if(alternate)result.participantAlt=alternate
    else delete result.participantAlt
    return result
  }
  async deleteExpiredGroupMessage(key:GroupMessageKey):Promise<boolean>{
    const sock=this.socket,jid=this.freeTrialGroupJid
    if(!sock||this.state.state!=='connected'||!jid)
      throw Error('A sessão do WhatsApp ou o grupo de resgate não está disponível.')
    if(key.remoteJid!==jid)return false
    await this.sendGroupDeletion(sock,jid,key,'background')
    return true
  }
  private rememberGroupMessage(jid:string,id:string,message:proto.IMessage){
    if(jid!==this.freeTrialGroupJid)return
    const now=Date.now()
    const key=jid+'\0'+id
    // Baileys 7.0.2 discards its own cached copy after the first retry request.
    // Keep the payload available for other devices for the lifetime of the message.
    this.groupRetryMessages.delete(key)
    for(const [oldKey,entry] of this.groupRetryMessages){
      if(entry.expiresAt>now&&this.groupRetryMessages.size<1024)break
      this.groupRetryMessages.delete(oldKey)
    }
    this.groupRetryMessages.set(key,{expiresAt:now+groupMessageRetentionMs,message})
  }
  private groupMessageForRetry(key:proto.IMessageKey){
    if(!key.fromMe||!key.remoteJid||!key.id)return undefined
    const cacheKey=key.remoteJid+'\0'+key.id
    const entry=this.groupRetryMessages.get(cacheKey)
    if(!entry)return undefined
    if(entry.expiresAt<=Date.now()){
      this.groupRetryMessages.delete(cacheKey)
      return undefined
    }
    if(this.sends.claimNotice('free-group-device-retry:'+key.remoteJid,30_000))
      console.info('[resgate grátis] Um aparelho pediu o reenvio de uma mensagem do grupo.')
    return entry.message
  }
  private async sendGroupDeletion(sock:Socket,jid:string,key:GroupMessageKey,priority:'normal'|'background'='normal'){
    const deleteKey=await this.resolveGroupMessageDeleteKey(sock,key,jid)
    const messageId=generateMessageIDV2(sock.user?.id)
    let ack:ReturnType<typeof waitForGroupDeliveryAck>|undefined
    try{
      await this.sendWhileConnected(sock,async()=>{
        ack=waitForGroupDeliveryAck(sock.ws,jid,messageId,8_000)
        const sent=await sock.sendMessage(jid,{delete:deleteKey},{messageId})
        if(sent?.message)this.rememberGroupMessage(jid,messageId,sent.message)
      },true,priority)
      await ack!.result
    }finally{ack?.cancel()}
  }
  private startGroupMessageExpiryWorker(){
    if(this.groupMessageExpiryTimer)return
    const requestedInterval=Number(process.env.LOCAL_GROUP_MESSAGE_EXPIRY_POLL_MS||10_000)
    const interval=Number.isInteger(requestedInterval)&&requestedInterval>=10_000&&requestedInterval<=600_000
      ?requestedInterval:10_000
    this.groupMessageExpiryTimer=setInterval(()=>void this.expireGroupMessages().catch(()=>{
      const now=Date.now()
      if(now-this.groupMessageExpiryLastWarning>60_000){
        this.groupMessageExpiryLastWarning=now
        console.warn('[resgate grátis] Não foi possível consultar a fila de exclusão automática.')
      }
    }),interval)
    this.groupMessageExpiryTimer.unref?.()
    void this.expireGroupMessages().catch(()=>{})
  }
  private async expireGroupMessages(){
    const sock=this.socket,groupJid=this.freeTrialGroupJid
    if(this.groupMessageExpiryRunning||!sock||this.state.state!=='connected'||!groupJid)return
    this.groupMessageExpiryRunning=true
    try{
      const discarded=await discardStalledGroupMessageExpirations()
      if(discarded)console.warn('[resgate grátis] Exclusões encerradas sem confirmação após atingir o limite de espera ou tentativas.',{count:discarded})
      for(let batch=0;batch<8&&sock===this.socket&&this.state.state==='connected';batch++){
        const jobs=await claimExpiredGroupMessageExpirations(Date.now(),4)
        if(!jobs.length)break
        await Promise.all(jobs.map(async job=>{
          try{
            await this.deleteExpiredGroupMessage(job.key)
            await completeGroupMessageExpiry(job.chatJid,job.messageId)
          }catch(error){
            await retryGroupMessageExpiry(job.chatJid,job.messageId,job.attempts)
            const now=Date.now()
            if(now-this.groupMessageExpiryLastWarning>60_000){
              this.groupMessageExpiryLastWarning=now
              console.warn('[resgate grátis] O WhatsApp ainda não confirmou a exclusão de uma mensagem vencida.',
                error instanceof Error?error.message:'erro desconhecido')
            }
          }
        }))
      }
    }finally{this.groupMessageExpiryRunning=false}
  }
  private trackFreeTrialGroupMessageExpiry(key:any,sentAt=Date.now()){
    void scheduleGroupMessageExpiry({...key,remoteJid:this.freeTrialGroupJid},sentAt).catch(()=>{
      const now=Date.now()
      if(now-this.groupMessageExpiryLastWarning>60_000){
        this.groupMessageExpiryLastWarning=now
        console.warn('[resgate grátis] Não foi possível agendar a exclusão de mensagens após 30 minutos.')
      }
    })
  }
  private queueFreeTrialGroupMessageExpiry(sock:Socket,message:any,jid:string,plainText:string,content:any){
    if(sock!==this.socket||jid!==this.freeTrialGroupJid||!message.key?.id||isGroupControlContent(content))return
    const groupText=content?.conversation||content?.extendedTextMessage?.text||content?.imageMessage?.caption||
      content?.videoMessage?.caption||content?.documentMessage?.caption||plainText
    if(!message.key.fromMe&&!normalizeGroupTrialCode(groupText)&&plainText.trim().toLowerCase()!=='.indicar')return
    const raw=message.messageTimestamp as any
    const seconds=typeof raw?.toNumber==='function'?raw.toNumber():Number(raw)
    if(!isFreshGroupCleanupEvent(seconds))return
    this.trackFreeTrialGroupMessageExpiry(message.key,seconds*1000)
  }
  private async initializeFreeTrialGroup(sock:Socket) {
    let groups:Record<string,any>={}
    try{
      groups=await this.sendWhileConnected(sock,()=>sock.groupFetchAllParticipating())
    }catch(error){
      const status=Number((error as any)?.output?.statusCode??(error as any)?.statusCode??(error as any)?.status)
      console.warn('[resgate grátis] A listagem de grupos falhou; tentando validar o acesso pelo convite.',
        {name:error instanceof Error?error.name:'unknown',status:Number.isFinite(status)?status:undefined})
    }
    const existing=Object.entries(groups).find(([jid,group])=>{
      const subject=String(group.subject||'').normalize('NFKD').replace(/[\\u0300-\\u036f]/g,'')
        .replace(/ª/g,'a').toLowerCase().replace(/[^a-z0-9]+/g,' ')
      return jid.endsWith('@g.us')&&subject.includes('figuraria')&&subject.includes('figurinha')&&subject.includes('gratuita')
    })?.[0]
    let jid=existing
    if(!jid){
      const info=await this.sendWhileConnected(sock,()=>sock.groupGetInviteInfo(freeTrialGroupInvite))
      if(groups[info.id])jid=info.id
      else{
        try{
          await this.sendWhileConnected(sock,()=>sock.groupMetadata(info.id))
          jid=info.id
        }catch{
          jid=await this.sendWhileConnected(sock,()=>sock.groupAcceptInvite(freeTrialGroupInvite))
        }
      }
    }
    if(!jid?.endsWith('@g.us'))throw Error('A participação no grupo ainda não foi confirmada.')
    if(sock===this.socket){
      this.freeTrialGroupJid=jid
      console.info('[resgate grátis] Grupo de resgate conectado.')
      this.startGroupMessageExpiryWorker()
      void this.refreshGroupModerationRole(sock,jid)
    }
  }
  private async refreshGroupModerationRole(sock:Socket,jid:string){
    if(this.slot!==1||sock!==this.socket||!this.sends.claimNotice('group-admin-check:'+jid,30_000))return
    try{
      const metadata=await sock.groupMetadata(jid)
      if(sock!==this.socket||jid!==this.freeTrialGroupJid||this.state.state!=='connected')return
      const ownJids=[sock.user?.id,sock.user?.lid].filter((value):value is string=>typeof value==='string').map(value=>jidNormalizedUser(value))
      const member=metadata.participants.find(item=>[item.id,item.lid,item.phoneNumber].some(value=>value&&ownJids.includes(jidNormalizedUser(value))))
      if(!member)return
      const admin=Boolean(member.admin||member.isAdmin||member.isSuperAdmin)
      const message=admin?'Número do grupo conectado como administrador.':'Número do grupo conectado. Dê permissão de administrador ao slot 1 para que o bot possa apagar mensagens de participantes.'
      this.state={...this.state,message}
      console.info('[resgate grátis] Permissão de moderação do slot 1.',{admin})
    }catch{console.warn('[resgate grátis] Não foi possível conferir a permissão de administrador.')}
  }
  private async freeTrialGroupMatches(sock:Socket,jid:string){
    if(!jid.endsWith('@g.us'))return false
    const groupJid=this.freeTrialGroupJid||(await this.sendWhileConnected(sock,()=>sock.groupGetInviteInfo(freeTrialGroupInvite))).id
    return groupJid===jid
  }
  private async groupSenderPhone(sock:Socket,message:any,jid:string){
    if(message.key?.fromMe)return this.senderPhone(sock.user?.id||'',sock.user?.lid||'')
    const participant=String(message.key?.participant||message.participant||'')
    const alternate=String(message.key?.participantAlt||'')
    const phone=await this.senderPhone(participant,alternate)
    if(phone||!participant)return phone
    const metadata=await sock.groupMetadata(jid)
    const normalized=jidNormalizedUser(participant)
    const member=metadata.participants.find(p=>[p.id,p.lid].some(id=>id&&jidNormalizedUser(id)===normalized))
    return member?this.senderPhone(member.id,member.phoneNumber||''):''
  }
  private async replyReferralCommand(sock:Socket,message:any,jid:string){
    if(sock!==this.socket||this.state.paused||!await this.freeTrialGroupMatches(sock,jid))return
    if(!this.sends.claimNotice('referral-command:'+jid+':'+message.key.id,10*60_000))return
    let text='Não consegui identificar seu número para mostrar o convite. Tente enviar .indicar de novo.'
    try{
      const phone=await this.groupSenderPhone(sock,message,jid)
      if(phone&&process.env.DATABASE_URL)text=referralProgressMessage(await referralProgress(phone))
      else if(phone)text='As indicações estão temporariamente indisponíveis. Tente novamente em instantes.'
    }catch{
      console.warn('[indicação] Falha ao consultar o progresso do convite.')
      text='Não consegui consultar suas indicações agora. Tente novamente em instantes.'
    }
    await this.sendAutomaticText(sock,()=>sock.sendMessage(jid,{text},{quoted:message}))
  }
  private queueGroupRedemption(sock:Socket,message:any,jid:string,code:string){
    const key=jid+'\0'+code
    if(this.pendingGroupRedemptions.has(key))return
    this.pendingGroupRedemptions.add(key)
    void this.redeemGroupFreeTrial(sock,message,jid,code)
      .catch(()=>console.warn('[resgate grátis] Falha ao processar código.'))
      .finally(()=>this.pendingGroupRedemptions.delete(key))
  }
  private queueFreeTrialGroupModeration(sock:Socket,message:any,jid:string){
    const messageKey=jid+'\0'+String(message.key.id||'')
    if(this.pendingFreeTrialModeration.has(messageKey))return
    this.pendingFreeTrialModeration.add(messageKey)
    const key:GroupMessageKey={...message.key,remoteJid:jid,participant:message.key.participant||message.key.participantAlt,fromMe:false}
    const previous=this.freeTrialModerationTails.get(jid)||Promise.resolve()
    const task=previous.catch(()=>undefined).then(()=>this.moderateFreeTrialGroupMessage(sock,key,jid))
      .catch(()=>console.warn('[resgate grátis] Não foi possível moderar uma mensagem paralela.'))
      .finally(()=>{
        this.pendingFreeTrialModeration.delete(messageKey)
        if(this.freeTrialModerationTails.get(jid)===task)this.freeTrialModerationTails.delete(jid)
      })
    this.freeTrialModerationTails.set(jid,task)
  }
  private async banFreeTrialParticipant(sock:Socket,jid:string,participant:string,reason:'avisos'|'flood'){
    if(!participant||jid!==this.freeTrialGroupJid||sock!==this.socket||
      !await this.freeTrialGroupMatches(sock,jid))return
    const banKey=jid+'\\0'+participant
    if(this.pendingFreeTrialBans.has(banKey))return
    this.pendingFreeTrialBans.add(banKey)
    try{
      const result=await this.sendWhileConnected(sock,()=>sock.groupParticipantsUpdate(jid,[participant],'remove'),true)
      if(!result.some(entry=>entry.status==='200'))throw Error('O WhatsApp não confirmou a remoção.')
      this.freeTrialModerationState.markBanned(jid,participant)
      console.info('[resgate grátis] Participante removido por violar as regras.',{reason})
    }catch(error){
      console.warn('[resgate grátis] Não foi possível remover o participante. Confira se o bot continua sendo administrador.',
        error instanceof Error?error.message:'erro desconhecido')
    }finally{this.pendingFreeTrialBans.delete(banKey)}
  }
  private scheduleFreeTrialDeletionRetry(sock:Socket,jid:string,key:GroupMessageKey){
    // A server ACK does not mean every member applied the deletion. Give the
    // first revoke in the window another chance after the group has caught up.
    if(!this.sends.claimNotice('free-group-delete-retry:'+jid,30_000))return
    void waitForGroupDelivery(5_000,undefined,{ref:false}).then(async()=>{
      if(sock!==this.socket||jid!==this.freeTrialGroupJid||this.state.state!=='connected')return
      try{
        // Use a new send ID and target the same original message. Replays of
        // this revoke are harmless on clients that already applied it.
        await this.sendGroupDeletion(sock,jid,key,'background')
        console.info('[resgate grátis] WhatsApp aceitou a segunda tentativa de exclusão.')
      }catch(error){
        const status=(error as {statusCode?:number}|undefined)?.statusCode
        console.warn('[resgate grátis] Segunda tentativa de exclusão sem confirmação.',{status:status??null})
      }
    })
  }
  private async moderateFreeTrialGroupMessage(sock:Socket,key:GroupMessageKey,jid:string){
    if(sock!==this.socket||this.state.state!=='connected'||key?.fromMe||
      !await this.freeTrialGroupMatches(sock,jid))return
    try{
      await this.sendGroupDeletion(sock,jid,key)
      console.info('[resgate grátis] WhatsApp aceitou o pedido de exclusão de uma mensagem fora das regras.')
      this.scheduleFreeTrialDeletionRetry(sock,jid,key)
    }catch(error){
      this.trackFreeTrialGroupMessageExpiry(key)
      const status=(error as {statusCode?:number}|undefined)?.statusCode
      console.warn('[resgate grátis] Exclusão pela moderação sem confirmação.',{status:status??null})
      if(status===408)this.scheduleFreeTrialDeletionRetry(sock,jid,key)
      else void this.refreshGroupModerationRole(sock,jid)
      return
    }
    const participant=typeof key.participant==='string'&&key.participant?key.participant:
      typeof key.participantAlt==='string'?key.participantAlt:''
    if(participant&&this.freeTrialModerationState.isBanned(jid,participant))return
    if(!participant){
      console.warn('[resgate grátis] Não foi possível identificar o autor para contar os avisos.')
      if(this.sends.claimNotice('free-group-off-topic:'+jid,30_000)){
        void this.sendAutomaticText(sock,()=>sock.sendMessage(jid,{text:'Este grupo é exclusivo para resgatar a figurinha grátis. Envie apenas seu código de resgate. O bot apagará automaticamente mensagens que não sejam códigos de resgate, exceto o comando .indicar, que continua disponível para acompanhar seus convites.'}),true)
          .catch(()=>console.warn('[resgate grátis] Não foi possível enviar o aviso de uso do grupo.'))
      }
      return
    }
    let strikeCount=this.freeTrialModerationState.recordOffTopic(jid,participant)
    try{
      const strike=await registerFreeTrialOffTopicStrike(jid,participant)
      strikeCount=Math.max(strikeCount,strike.strikes)
    }catch(error){
      console.warn('[resgate grátis] Não foi possível salvar o aviso de moderação.',error instanceof Error?error.message:'erro desconhecido')
    }
    if(strikeCount>freeTrialModerationGraceLimit+freeTrialModerationWarningLimit){
      await this.banFreeTrialParticipant(sock,jid,participant,'avisos')
      return
    }
    const text='Este grupo é exclusivo para resgatar a figurinha grátis. Envie apenas seu código de resgate. O bot apagará automaticamente mensagens que não sejam códigos de resgate, exceto o comando .indicar, que continua disponível para acompanhar seus convites.'
    const warning=strikeCount<=freeTrialModerationGraceLimit
      ?`⚠️ ${text}`
      :`⚠️ ${text} Aviso ${strikeCount-freeTrialModerationGraceLimit}/${freeTrialModerationWarningLimit}. Após ${freeTrialModerationWarningLimit} avisos, novas mensagens fora das regras podem resultar na remoção do grupo.`
    // Count every infraction while limiting public group reminders to one every 30 seconds.
    if(!this.sends.claimNotice('free-group-off-topic:'+jid,30_000))return
    void this.sendAutomaticText(sock,()=>sock.sendMessage(jid,{text:warning}),true)
      .catch(()=>console.warn('[resgate grátis] Não foi possível enviar o aviso de uso do grupo.'))
  }
  private routeGroupMessage(sock:Socket,message:any,jid:string,eventType:string,self:string[],connectedAt:number){
    if(sock!==this.socket||message.key?.fromMe||this.stickerCommands.isOutgoing(message.key.id))return
    if(this.freeTrialGroupJid&&jid===this.freeTrialGroupJid)this.queueFreeTrialGroupModeration(sock,message,jid)
    else this.queueGroupStickerCommand(sock,message,jid,eventType,self,connectedAt)
  }
  async prewarmGroupFreeTrial(codeHash:string){
    if(!/^[a-f0-9]{64}$/.test(codeHash)||this.state.state!=='connected'||this.state.paused||!this.socket)return
    const socket=this.socket,now=Date.now()
    for(const [key,value] of this.preparedGroupFreeTrials)if(value.expiresAt<=now)this.preparedGroupFreeTrials.delete(key)
    if(this.preparedGroupFreeTrials.has(codeHash)||this.preparedGroupFreeTrials.size>=48||this.activeGroupFreeTrialPrewarms>=2)return
    this.activeGroupFreeTrialPrewarms++
    const entry:{expiresAt:number,socket:Socket,promise:Promise<unknown>}={
      expiresAt:now+25*60_000,socket,promise:Promise.resolve(undefined),
    }
    const promise=(async()=>{
      const pending=await loadPendingGroupFreeTrialForPreparation(codeHash)
      if(!pending||socket!==this.socket||this.state.state!=='connected'||this.state.paused)return undefined
      entry.expiresAt=Math.min(pending.expiresAt,Date.now()+25*60_000)
      const outputs=pending.outputs.filter(item=>item.type==='sticker'||item.type==='audio') as MediaOutput[]
      if(!outputs.some(item=>item.type==='sticker'))return undefined
      const started=Date.now()
      const content=await retryGroupDelivery(()=>this.prepareCommand(outputs,pending.duration),
        ()=>socket===this.socket&&this.state.state==='connected'&&!this.state.paused)
      if(socket!==this.socket||this.state.state!=='connected')return undefined
      console.info('[resgate grátis] Mídia preparada antes do resgate.',{ms:Date.now()-started})
      return content
    })()
    entry.promise=promise
    this.preparedGroupFreeTrials.set(codeHash,entry)
    try{
      if(!await promise&&this.preparedGroupFreeTrials.get(codeHash)===entry)this.preparedGroupFreeTrials.delete(codeHash)
    }catch{
      if(this.preparedGroupFreeTrials.get(codeHash)===entry)this.preparedGroupFreeTrials.delete(codeHash)
      console.warn('[resgate grátis] A preparação antecipada falhou; a entrega normal continua disponível.')
    }finally{this.activeGroupFreeTrialPrewarms=Math.max(0,this.activeGroupFreeTrialPrewarms-1)}
  }
  private clearPreparedGroupFreeTrials(socket?:Socket){
    for(const [key,value] of this.preparedGroupFreeTrials)if(!socket||value.socket===socket)this.preparedGroupFreeTrials.delete(key)
  }
  private async redeemGroupFreeTrial(sock:Socket,message:any,jid:string,code:string) {
    if(sock!==this.socket||this.state.paused||message.key?.fromMe)return
    if(!await this.freeTrialGroupMatches(sock,jid)){console.info('[resgate grátis] Código recebido em outro grupo.');return}
    const participant=String(message.key?.participant||message.participant||'')
    const phone=await this.groupSenderPhone(sock,message,jid)
    if(!phone){
      console.warn('[resgate grátis] Não foi possível identificar o número do participante.')
      if(this.sends.claimNotice('free-identify:'+jid+':'+participant,60_000)){
        await this.sendAutomaticText(sock,()=>sock.sendMessage(jid,{text:'Não consegui identificar seu número para entregar a figurinha. Tente enviar o código novamente.'}))
      }
      return
    }
    const recipient=jid
    const replyFailure=async(text:string)=>{
      if(!this.sends.claimNotice('free-error:'+phone,15_000))return
      try{await this.sendAutomaticText(sock,()=>sock.sendMessage(recipient,{text},{quoted:message}))}
      catch{console.warn('[resgate grátis] Não foi possível enviar o aviso de erro.')}
    }
    const connected=()=>sock===this.socket&&this.state.state==='connected'&&!this.state.paused
    let claim
    try{
      claim=await retryGroupDelivery(()=>claimGroupFreeTrial(code,phone),connected)
      if(claim.state==='busy'&&claim.retryInMs!==null){
        console.info('[resgate grátis] Retomada automática agendada.')
        await waitForGroupDelivery(claim.retryInMs+100)
        if(!connected())return
        claim=await retryGroupDelivery(()=>claimGroupFreeTrial(code,phone),connected)
      }
    }
    catch{
      console.warn('[resgate grátis] Banco indisponível ao consultar o código.')
      await replyFailure('Não consegui consultar seu código agora. Envie o mesmo código novamente em alguns instantes.')
      return
    }
    if(claim.state==='unavailable'){
      console.warn('[resgate grátis] O bot não conseguiu abrir o arquivo salvo pelo site.')
      await replyFailure('A figurinha está temporariamente indisponível. Guarde este código para tentar de novo.')
      return
    }
    if(claim.state==='busy'){
      if(claim.retryInMs===null){
        await replyFailure('Existe outro código com entrega pendente para seu número. Se a figurinha não chegou, envie aquele código para eu retomar.')
      }else{
        await replyFailure('Este código ainda está ocupado por outra tentativa. Se a figurinha não chegar, envie o mesmo código novamente.')
      }
      return
    }
    if(claim.state==='invalid'){
      console.info('[resgate grátis] Código indisponível ou expirado.')
      if(this.sends.claimNotice('free-invalid:'+phone,30_000)){
        await this.sendAutomaticText(sock,()=>sock.sendMessage(recipient,{text:'Esse código expirou ou já foi resgatado. Gere um novo código no site e tente novamente.'}))
      }
      return
    }
    if(claim.state==='used'){
      await this.sendFreeTrialGroupOffer(sock,recipient,false)
      return
    }
    if(claim.state!=='claimed')return
    let content,usedPrewarm=false
    try{
      const outputs=claim.outputs.filter(item=>item.type==='sticker'||item.type==='audio') as MediaOutput[]
      const duration=Number(outputs.find(item=>item.type==='sticker')?.duration)||10
      const prewarmed=this.preparedGroupFreeTrials.get(claim.codeHash)
      if(prewarmed&&prewarmed.expiresAt>Date.now()&&prewarmed.socket===sock){
        try{content=await prewarmed.promise;usedPrewarm=Boolean(content)}catch{}
      }
      if(!content)content=await retryGroupDelivery(()=>this.prepareCommand(outputs,duration),connected)
    }catch(error){
      if(!claim.resumed)await releaseGroupFreeTrial(claim.codeHash,claim.phoneHash)
      console.warn('[resgate grátis] Falha ao preparar a mídia para o WhatsApp.')
      await replyFailure(claim.resumed
        ?'Não consegui reenviar a figurinha. Tente o mesmo código novamente se a figurinha não chegar.'
        :'Não consegui preparar a figurinha. Tente o mesmo código novamente em alguns instantes.')
      return
    }
    const id='3EB0'+createHash('sha256').update('group-free:'+claim.codeHash).digest('hex').toUpperCase().slice(0,18)
    this.stickerCommands.trackOutgoing(id)
    let attempted=false
    try{
      await retryGroupDelivery(async()=>{
        let ack:ReturnType<typeof waitForGroupDeliveryAck>|undefined
        try{
          await this.sendWhileConnected(sock,()=>{
            ack=waitForGroupDeliveryAck(sock.ws,recipient,id)
            attempted=true
            this.rememberGroupMessage(recipient,id,content as proto.IMessage)
            return sock.relayMessage(recipient,content as any,{messageId:id})
          })
          await ack!.result
        }finally{ack?.cancel()}
      },connected)
      this.trackFreeTrialGroupMessageExpiry({remoteJid:recipient,id,fromMe:true,participant:jidNormalizedUser(sock.user!.id)})
    }catch(error){
      if(!attempted&&!claim.resumed)await releaseGroupFreeTrial(claim.codeHash,claim.phoneHash)
      console.warn('[resgate grátis] Falha no envio da figurinha.',{attempted})
      await replyFailure(attempted||claim.resumed
        ?'O WhatsApp não confirmou o envio. Se a figurinha não chegar, envie o mesmo código para eu retomar.'
        :'Não consegui iniciar o envio. Tente o mesmo código novamente em alguns instantes.')
      return
    }
    const {inviteCode,referralCode}=await retryGroupDelivery(
      ()=>completeGroupFreeTrial(claim.codeHash,claim.phoneHash,phone),()=>true)
    this.preparedGroupFreeTrials.delete(claim.codeHash)
    console.info('[resgate grátis] Figurinha encaminhada ao WhatsApp.',{prewarmed:usedPrewarm})
    if(inviteCode||!process.env.DATABASE_URL){
      await this.sendFreeTrialGroupOffer(sock,recipient,true,referralCode)
    }
  }
  private async sendFreeTrialGroupOffer(sock:Socket,jid:string,afterDelivery:boolean,referralCode=''){
    const messageId=generateMessageIDV2(sock.user?.id)
    const notice=generateWAMessageFromContent(jid,freeVipGroupButtonsNotice(afterDelivery,referralCode),
      {userJid:sock.user!.id,messageId})
    const additionalNodes=[{tag:'biz',attrs:{},content:[{
      tag:'interactive',attrs:{type:'native_flow',v:'1'},
      content:[{tag:'native_flow',attrs:{v:'9',name:'mixed'}}],
    }]}]
    let ack:ReturnType<typeof waitForGroupDeliveryAck>|undefined
    try{
      await this.sendAutomaticText(sock,()=>{
        ack=waitForGroupDeliveryAck(sock.ws,jid,messageId,8_000)
        this.rememberGroupMessage(jid,messageId,notice.message!)
        return sock.relayMessage(jid,notice.message!,{messageId,additionalNodes})
      })
      await ack!.result
      this.trackFreeTrialGroupMessageExpiry(notice.key)
      console.info('[resgate grátis] WhatsApp aceitou o cartão de planos.',{afterDelivery})
    }catch(error){
      const failure=error as {statusCode?:number,output?:{statusCode?:number}}|undefined
      const status=failure?.output?.statusCode??failure?.statusCode
      console.warn('[resgate grátis] Cartão de planos sem confirmação do WhatsApp.',{status:status??null})
      // Post links only when WhatsApp definitively rejects the card format.
      // A timeout could be an accepted send and must not trigger a duplicate.
      if(status!==400&&status!==406&&status!==415&&status!==422)return
      const text=freeVipGroupLinksNotice(afterDelivery,referralCode)
      await this.sendAutomaticText(sock,()=>sock.sendMessage(jid,{text,linkPreview:null}))
    }finally{ack?.cancel()}
  }
  private queueGroupStickerCommand(sock:Socket,message:any,jid:string,eventType:string,self:string[],connectedAt:number){
    if(this.slot===1)return
    const participant=String(message?.key?.participant||(message?.key?.fromMe?sock.user?.id||'':''))
    const key=jid+'\\0'+participant
    const previous=this.groupStickerTasks.get(key)||Promise.resolve()
    const task=previous.then(()=>this.processGroupStickerCommand(sock,message,jid,eventType,self,connectedAt))
      .catch(error=>console.warn('[comandos] Falha ao processar figurinha em grupo:',error instanceof Error?error.message:'erro desconhecido'))
    this.groupStickerTasks.set(key,task)
    void task.finally(()=>{if(this.groupStickerTasks.get(key)===task)this.groupStickerTasks.delete(key)})
  }
  private async processGroupStickerCommand(sock:Socket,message:any,jid:string,eventType:string,self:string[],connectedAt:number){
    if(sock!==this.socket||this.state.state!=='connected'||this.state.paused||!jid.endsWith('@g.us'))return
    const live=(!message?.key?.fromMe&&eventType==='notify')||liveStickerCommandEvent(message,eventType,connectedAt)
    if(!live)return
    const participant=String(message?.key?.participant||(message?.key?.fromMe?sock.user?.id||'':''))
    const participantAlt=String(message?.key?.participantAlt||'')
    const phone=await this.senderPhone(participant,participantAlt)
    if(!phone)return
    if(this.stickerCommands.hasMedia(message,jid,live,false,true)){
      await this.stickerCommands.rememberMedia(message,jid,phone,live,self,false,true)
    }
    if(this.stickerCommands.shouldInspect(message,jid,live,false,true,phone)){
      await this.stickerCommands.handle(message,jid,phone,live,self,false,true)
    }
  }
  private claimTikTokRequest(jid:string,id:string){
    const now=Date.now()
    for(const [key,expires] of this.tiktokRequestIds)if(expires<=now)this.tiktokRequestIds.delete(key)
    const requestKey=jid+'\\0'+id
    if(this.tiktokRequestIds.has(requestKey))return false
    if(this.tiktokRequestIds.size>=2_000)this.tiktokRequestIds.delete(this.tiktokRequestIds.keys().next().value!)
    this.tiktokRequestIds.set(requestKey,now+10*60_000)
    return true
  }
  private async handleTikTokLink(sock:Socket,jid:string,phone:string,url:string,ownRequest=false){
    if(!jid.endsWith('@s.whatsapp.net')&&!jid.endsWith('@lid')&&!(ownRequest&&jid.endsWith('@g.us')))return
    if(sock!==this.socket||this.state.state!=='connected'||this.state.paused)return
    if(!phone&&ownRequest)phone=this.state.phone.replace(/\D/g,'')
    if(!phone)return
    if(!ownRequest&&!hasCommandUnlimitedAccess(phone,await this.getCommandPhones())&&
      !await caktoStore().hasLifetimeForPhone(phone)&&!await caktoStore().hasPackageForPhone(phone))return
    const sendText=async(text:string)=>{
      if(sock!==this.socket||this.state.state!=='connected')throw new Error('WhatsApp desconectado antes do envio.')
      const messageId=generateMessageIDV2(sock.user?.id)
      this.stickerCommands.trackOutgoing(messageId)
      await delayAutomaticReply()
      await this.sendWhileConnected(sock,()=>sock.sendMessage(jid,{text},{messageId}))
    }
    try{
      await sendText('⏬ Recebi o link! Baixando o vídeo do TikTok sem marca d’água…')
      const video=await downloadTikTokVideo(url,phone)
      if(sock!==this.socket||this.state.state!=='connected')throw new Error('WhatsApp desconectado antes do envio.')
      const messageId=generateMessageIDV2(sock.user?.id)
      this.stickerCommands.trackOutgoing(messageId)
      await this.sendWhileConnected(sock,()=>sock.sendMessage(jid,{video:video.bytes,mimetype:video.mime,caption:'🎬 Vídeo do TikTok pronto.'},{messageId}))
    }catch(error){
      if(sock!==this.socket||this.state.state!=='connected')return
      const reason=error instanceof Error?error.message:'unavailable'
      const message=reason==='duration-unknown'?'Não consegui ler a duração desse vídeo do TikTok.'
        :reason==='too-large'?'Esse vídeo ultrapassa 16 MB, o limite para envio pelo bot.'
        :reason==='busy'?'O importador está ocupado. Tente novamente em alguns segundos.'
        :reason==='rate-limited'?'Você já pediu vários vídeos. Aguarde um minuto para enviar outro link.'
        :reason==='timeout'?'O TikTok demorou para liberar o vídeo. Tente novamente em instantes.'
        :'Não consegui baixar uma versão sem marca d’água. Confira se o vídeo é público e tente outro link.'
      console.warn('[TikTok] Falha ao baixar/enviar vídeo:',reason)
      await sendText(message).catch(()=>undefined)
    }
  }
  private async sendFirstContactWelcome(sock:Socket,jid:string,phone:string){
    if(getSomOnly())return
    if(!phone||!jid.endsWith('@s.whatsapp.net')&&!jid.endsWith('@lid')||
      sock!==this.socket||this.state.state!=='connected'||this.state.paused)return
    let reservationId=''
    try{
      if(hasCommandUnlimitedAccess(phone,await this.getCommandPhones())||
        await caktoStore().hasLifetimeForPhone(phone)||await caktoStore().hasPackageForPhone(phone))return
      const reservation=await reserveFirstContactWelcome(phone)
      if('reason'in reservation)return
      reservationId=reservation.reservationId
      const messageId=generateMessageIDV2(sock.user?.id)
      this.stickerCommands.trackOutgoing(messageId)
      const text=planWelcomeNotice()
      await delayAutomaticReply()
      if(getSomOnly()){await releaseFirstContactWelcome(phone,reservationId);return}
      await this.sendWhileConnected(sock,()=>sock.sendMessage(jid,{text},{messageId}))
      const completed=await completeFirstContactWelcome(phone,reservationId)
      if(!completed)console.warn('[boas-vindas] A mensagem foi enviada, mas não consegui registrar o primeiro contato.')
    }catch(error){
      if(reservationId)await releaseFirstContactWelcome(phone,reservationId).catch(()=>undefined)
      console.warn('[boas-vindas] Não foi possível enviar a explicação inicial:',error instanceof Error?error.message:'erro desconhecido')
    }
  }
  private queueFirstContactWelcome(sock:Socket,jid:string,phone:string):Promise<void>{
    const existing=this.firstContactWelcomeTasks.get(phone)
    if(existing)return existing
    const task=this.sendFirstContactWelcome(sock,jid,phone).finally(()=>{
      if(this.firstContactWelcomeTasks.get(phone)===task)this.firstContactWelcomeTasks.delete(phone)
    })
    this.firstContactWelcomeTasks.set(phone,task)
    return task
  }
  private async orderSenderPhone(order:Order){
    let key:any={}
    try{key=JSON.parse(order.inbound||'{}')}catch{}
    return this.senderPhone(order.requester||key.remoteJid||'',typeof key.remoteJidAlt==='string'?key.remoteJidAlt:'')
  }
  private async orderSenderJids(order:Order){
    let key:any={}
    try{key=JSON.parse(order.inbound||'{}')}catch{}
    return [order.requester||key.remoteJid||'',typeof key.remoteJidAlt==='string'?key.remoteJidAlt:'']
  }
  async getCommandPhones(){
    return remoteAdminEnabled()?listCommandPhones():Promise.resolve(this.orders.commandPhones())
  }
  async setCommandPhones(value:unknown){
    const phones=normalizeCommandPhones(value)
    return remoteAdminEnabled()?replaceCommandPhones(phones):Promise.resolve(this.orders.setCommandPhones(phones))
  }
  private requireSocket(allowPaused=false){
    if(!this.socket||this.state.state!=='connected'||(this.state.paused&&!allowPaused))throw Error('Entrega pausada ou desconectada.')
    return this.socket
  }
  private async sendAutomaticText<T>(sock:Socket,send:()=>Promise<T>,allowPaused=false){
    await delayAutomaticReply()
    const result=await this.sendWhileConnected(sock,send,allowPaused)
    const sent=result as proto.IWebMessageInfo|undefined
    const key=sent?.key
    if(key?.remoteJid===this.freeTrialGroupJid&&key?.id){
      if(sent?.message)this.rememberGroupMessage(key.remoteJid,key.id,sent.message)
      this.trackFreeTrialGroupMessageExpiry(key)
    }
    return result
  }
  private sendWhileConnected<T>(sock:Socket,send:()=>Promise<T>,allowPaused=false,priority:'normal'|'background'='normal'){
    return this.sends.send(()=>{
      if(this.requireSocket(allowPaused)!==sock)throw Error('Conexão interrompida antes do envio.')
      return send()
    },priority)
  }
  outboundConnected(){return this.state.state==='connected'&&!this.state.paused}
  groupDeliveryConnected(){return this.outboundConnected()&&Boolean(this.freeTrialGroupJid)}
  ready(){return this.outboundConnected()&&this.orders.today()<this.flow.policy.daily}
  async setReplyDelay(value:unknown){
    if(remoteAdminEnabled())await saveRemoteReplyDelay(value)
    else{
      setAutomaticReplyDelaySeconds(value)
      this.orders.db.prepare("INSERT INTO settings(key,value) VALUES('reply-delay',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(value))
    }
  }
  async setSomOnly(value:unknown){
    if(typeof value!=='boolean')throw Error('Confira a opção de responder somente ao .som.')
    if(remoteAdminEnabled())await saveRemoteSomOnly(value)
    else{
      this.orders.db.prepare("INSERT INTO settings(key,value) VALUES('som-only',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(value))
      setSomOnly(value)
    }
  }
  configure(paused:boolean,archive:boolean){
    this.orders.setSettings(paused,archive);this.state.paused=paused;this.flow.policy.archive=archive
    if(paused){this.resetChannelMirrorSession()}
    else if(this.socket&&!this.slot)this.startChannelMirror(this.socket).catch(error=>console.warn(`[espelhamento] Não foi possível retomar a sincronização: ${describeChannelError(error)}`))
  }
  create(outputs:OrderFile[],duration:number,freeDelivery?:{code:string,reservationId:string}){
    if(!this.ready()||!this.state.phone)throw Error('Entrega temporariamente indisponível. Tente novamente em instantes.')
    const code=freeDelivery?this.orders.createFree(outputs,duration,freeDelivery.code,freeDelivery.reservationId):this.orders.create(outputs,duration)
    const link=new URL('https://wa.me/'+this.state.phone);link.searchParams.set('text',code)
    return {code,url:link.href,statusAvailable:true,free:Boolean(freeDelivery)}
  }
  recoverFreeDeliveryCode(reservationId:string,code:string){return this.orders.recoverFreeDeliveryCode(reservationId,code)}
  hasFreeDeliveryOrder(reservationId:string){return this.orders.hasFreeDeliveryOrder(reservationId)}
  async sendReferralProgress(text:string,deliveryId:string){
    const sock=this.requireSocket(),jid=this.freeTrialGroupJid
    if(!jid)throw Error('Grupo de resgate indisponível.')
    const messageId='3EB0'+createHash('sha256').update('referral:'+deliveryId).digest('hex').toUpperCase().slice(0,18)
    this.stickerCommands.trackOutgoing(messageId)
    await this.sendAutomaticText(sock,()=>sock.sendMessage(jid,{text},{messageId}))
  }
  async sendText(phone:string,text:string):Promise<string[]>{
    const normalized=phone.replace(/\D/g,'')
    if(!/^[1-9]\d{7,14}$/.test(normalized))throw Error('Número de WhatsApp inválido.')
    const sock=this.requireSocket()
    const pnJid=`${normalized}@s.whatsapp.net`
    let matches
    try{matches=await this.sendWhileConnected(sock,()=>sock.onWhatsApp(pnJid))}
    catch{
      console.warn('[whatsapp] Não foi possível consultar o destinatário da mensagem.')
      throw Error('Não foi possível consultar esse número no WhatsApp agora. Tente novamente.')
    }
    const recipient=matches?.find(entry=>entry.exists)
    if(!recipient)throw new WhatsAppRecipientNotFoundError()
    let jid=recipient.jid||pnJid
    try{jid=await sock.signalRepository.lidMapping.getLIDForPN(pnJid)||jid}catch{}
    try{await this.sendWhileConnected(sock,()=>sock.sendMessage(jid,{text}))}
    catch{
      console.warn('[whatsapp] O WhatsApp recusou ou não aceitou o envio para um destinatário.')
      throw Error('O WhatsApp não aceitou o envio para esse número. Confira se ele pode receber mensagens.')
    }
    return [...new Set([pnJid,recipient.jid||'',jid].filter((value):value is string=>Boolean(value)))]
  }
  private async initializeManualStickerChannel(sock:Socket){
    const invite=channelInviteCode()
    if(!invite||sock!==this.socket||this.state.state!=='connected'||this.state.paused)return
    try{
      const metadata=await sock.newsletterMetadata('invite',invite) as any
      const jid=typeof metadata?.id==='string'?metadata.id:''
      const role=typeof metadata?.viewer_metadata?.role==='string'?metadata.viewer_metadata.role.trim().toUpperCase():''
      const allowed=Boolean(jid.endsWith('@newsletter')&&channelCanPublish(role))
      this.manualStickerChannelCache={until:Date.now()+15_000,jid,allowed}
      if(allowed){
        await this.ensureChannelUpdates(sock,jid)
        if(!this.manualStickerRefresh){
          this.manualStickerRefresh=setInterval(()=>{
            if(sock===this.socket&&this.state.state==='connected'&&!this.state.paused)
              void this.initializeManualStickerChannel(sock)
          },60_000)
          this.manualStickerRefresh.unref?.()
        }
        console.info('[comandos] Canal Figuraria inscrito para comandos manuais do administrador.')
      }
    }catch(error){console.warn('[comandos] Não foi possível preparar comandos no canal Figuraria:',describeChannelError(error))}
  }
  private async isManualStickerChannel(sock:Socket,jid:string){
    if(!jid.endsWith('@newsletter')||sock!==this.socket||this.state.state!=='connected'||this.state.paused)return false
    const now=Date.now(),cached=this.manualStickerChannelCache
    if(cached&&cached.until>now)return cached.allowed&&cached.jid===jid
    const invite=channelInviteCode()
    if(!invite)return false
    try{
      const metadata=await sock.newsletterMetadata('invite',invite) as any
      const targetJid=typeof metadata?.id==='string'?metadata.id:''
      const role=typeof metadata?.viewer_metadata?.role==='string'?metadata.viewer_metadata.role.trim().toUpperCase():''
      const allowed=targetJid===jid&&channelCanPublish(role)
      this.manualStickerChannelCache={until:now+15_000,jid:targetJid,allowed}
      if(allowed)await this.ensureChannelUpdates(sock,jid)
      return allowed
    }catch(error){
      this.manualStickerChannelCache={until:now+5_000,jid:'',allowed:false}
      console.warn('[comandos] Não foi possível validar o canal Figuraria:',describeChannelError(error))
      return false
    }
  }
  async channelStatus():Promise<ChannelPublishingStatus>{
    if(!channelAutomationEnabled)return {canPublish:false,canAttempt:false,role:'DISABLED',state:'disabled'}
    const invite=channelInviteCode()
    if(!invite)return {canPublish:false,canAttempt:false,role:'UNKNOWN',state:'misconfigured'}
    if(!this.socket||this.state.state!=='connected'||this.state.paused)return {canPublish:false,canAttempt:false,role:'UNKNOWN',state:'disconnected'}
    if(this.channelCache&&this.channelCache.until>Date.now())return this.channelCache.status
    let status:ChannelPublishingStatus
    try{
      const metadata=await this.socket.newsletterMetadata('invite',invite) as any
      const reportedRole=metadata?.viewer_metadata?.role
      const normalizedRole=typeof reportedRole==='string'?reportedRole.trim().toUpperCase():''
      const recognizedRole=['OWNER','ADMIN','SUBSCRIBER','GUEST'].includes(normalizedRole)
      const role=recognizedRole?normalizedRole:'UNKNOWN'
      const jid=typeof metadata?.id==='string'?metadata.id:''
      const validTarget=jid.endsWith('@newsletter')
      const canPublish=channelCanPublish(role)&&validTarget
      const canAttempt=validTarget&&(canPublish||!recognizedRole)
      const state=canPublish?'ready':recognizedRole?'admin-required':validTarget?'unverified':'unavailable'
      status={canPublish,canAttempt,role,state,
        ...(canAttempt?{target:{jid,role,name:typeof metadata?.name==='string'?metadata.name:undefined}}:{})}
      if(canAttempt&&this.socket)await this.ensureChannelUpdates(this.socket,jid)
      if(!canPublish)console.info(`[canal] Permissão da API não reconhecida (cargo=${role}, destino=${validTarget?'válido':'inválido'}, tentativa=${canAttempt?'permitida':'bloqueada'}).`)
    }catch(error){
      console.warn(`[canal] Não foi possível consultar as permissões: ${describeChannelError(error)}`)
      status={canPublish:false,canAttempt:false,role:'UNKNOWN',state:'unavailable'}
    }
    this.channelCache={until:Date.now()+15_000,status}
    return status
  }
  channelMessageId(){return generateMessageIDV2(this.requireSocket().user?.id)}
  private async ensureChannelUpdates(sock:Socket,jid:string){
    const cached=this.channelUpdates.get(jid)
    if(cached&&cached.until>Date.now())return
    const pending=this.channelUpdateTasks.get(jid)
    if(pending){await pending;return}
    const task=(async()=>{
      try{
        const result=await sock.subscribeNewsletterUpdates(jid)
        if(sock!==this.socket)return
        const seconds=Number(result?.duration)
        const ttl=Number.isFinite(seconds)&&seconds>0?Math.max(60_000,Math.min(seconds*1000,86_400_000)):300_000
        this.channelUpdates.set(jid,{until:Date.now()+ttl})
        console.info(`[canal] Assinatura renovada para ${jid}.`)
      }catch(error){
        if(sock!==this.socket)return
        console.warn(`[canal] Não foi possível assinar ${jid}: ${describeChannelError(error)}`)
        this.channelUpdates.set(jid,{until:Date.now()+15_000})
      }
    })()
    this.channelUpdateTasks.set(jid,task)
    try{await task}finally{if(this.channelUpdateTasks.get(jid)===task)this.channelUpdateTasks.delete(jid)}
  }
  private resetChannelMirrorSession(){
    clearInterval(this.mirrorRefresh)
    clearInterval(this.manualStickerRefresh)
    this.manualStickerRefresh=undefined
    this.manualStickerChannelCache=undefined
    this.mirrorRefresh=undefined
    this.channelUpdates.clear()
    this.channelUpdateTasks.clear()
    this.mirrorSourceChannels.clear()
    this.mirrorHistoryImported.clear()
    this.mirrorHistoryTasks.clear()
    this.mirrorFailureLogs.clear()
    this.mirrorStartSocket=undefined
    this.mirrorStartTask=undefined
    this.mirrorQueue=Promise.resolve()
  }
  private startChannelMirror(sock:Socket):Promise<void>{
    if(!channelAutomationEnabled)return Promise.resolve()
    if(this.mirrorStartSocket===sock&&this.mirrorStartTask)return this.mirrorStartTask
    this.mirrorStartSocket=sock
    const task=(async()=>{
      if(sock!==this.socket||this.state.paused)return
      const targetInvite=channelInviteCode()
      if(targetInvite){
        try{
          const target=await sock.newsletterMetadata('invite',targetInvite) as any
          if(typeof target?.id==='string'&&target.id.endsWith('@newsletter'))await this.ensureChannelUpdates(sock,target.id)
        }catch(error){console.warn(`[espelhamento] Não foi possível assinar o canal de destino: ${describeChannelError(error)}`)}
      }
      await this.refreshMirrorSources(sock)
      if(sock!==this.socket||this.state.paused)return
      clearInterval(this.mirrorRefresh)
      this.mirrorRefresh=setInterval(()=>void this.refreshMirrorSources(sock).catch(error=>
        console.warn(`[espelhamento] Falha ao atualizar os canais de origem: ${describeChannelError(error)}`)),120_000)
      this.mirrorRefresh.unref?.()
    })()
    this.mirrorStartTask=task
    return task
  }
  private async refreshMirrorSources(sock:Socket){
    if(!channelAutomationEnabled)return
    if(sock!==this.socket||this.state.paused)return
    for(const invite of mirrorSourceChannelInvites){
      if(sock!==this.socket||this.state.paused)return
      try{
        const metadata=await sock.newsletterMetadata('invite',invite) as any
        const jid=typeof metadata?.id==='string'?metadata.id:''
        if(!jid.endsWith('@newsletter'))throw Error('O convite não resolveu para um canal válido.')
        this.mirrorSourceChannels.set(jid,invite)
        await this.ensureChannelUpdates(sock,jid)
        if(!this.mirrorHistoryImported.has(jid))await this.importLatestChannelStickers(sock,jid)
      }catch(error){
        console.warn(`[espelhamento] Canal ${invite}: ${describeChannelError(error)}`)
      }
    }
  }
  private importLatestChannelStickers(sock:Socket,jid:string):Promise<boolean>{
    if(this.mirrorHistoryImported.has(jid))return Promise.resolve(true)
    const pending=this.mirrorHistoryTasks.get(jid)
    if(pending)return pending
    let task!:Promise<boolean>
    task=(async()=>{
      try{
        if(sock!==this.socket||this.state.paused)return false
        const socket=sock as any
        if(typeof socket.query!=='function')throw Error('Esta versão do Baileys não oferece consultas de histórico do canal.')
        const collected=new Map<string,{message:any,eventId:string,timestamp:number,index:number}>()
        let before:string|undefined
        let page=0,totalRows=0
        while(page<10&&collected.size<100){
          if(sock!==this.socket||this.state.paused)return false
          const id=typeof socket.generateMessageTag==='function'?socket.generateMessageTag():randomBytes(12).toString('hex')
          const attrs:any={type:'jid',jid,count:String(mirrorHistoryFetchSize)}
          if(before)attrs.before=before
          const result=await socket.query({
            tag:'iq',
            attrs:{id,type:'get',xmlns:'newsletter',to:'s.whatsapp.net'},
            content:[{tag:'messages',attrs,content:[]}]
          })
          if(!result)throw Error('A consulta do histórico do canal expirou antes da resposta do WhatsApp.')
          const rows=channelHistoryRows(result,jid)
          if(!rows.length){
            if(page===0)console.warn(`[espelhamento] O histórico de ${jid} veio vazio; vou tentar novamente na próxima sincronização.`)
            break
          }
          totalRows+=rows.length
          rows.forEach((row,index)=>{
            const message=row?.message||row
            if(!stickerContentOf(message)?.audioMessage)return
            const messageId=String(message?.key?.id||row?.server_id||'')
            if(!messageId)return
            const eventId=`${jid}:${messageId}`
            if(!collected.has(eventId))collected.set(eventId,{
              message,eventId,
              timestamp:Number(message?.messageTimestamp||row?.timestamp||0),
              index:page*mirrorHistoryFetchSize+index,
            })
          })
          const oldest=[...rows].sort((a,b)=>
            Number(a?.timestamp||a?.message?.messageTimestamp||0)-Number(b?.timestamp||b?.message?.messageTimestamp||0)
          )[0]
          const nextBefore=String(oldest?.server_id||'')
          if(rows.length<mirrorHistoryFetchSize||!nextBefore||nextBefore===before)break
          before=nextBefore
          page++
        }
        const messages=[...collected.values()]
          .sort((a,b)=>(a.timestamp||a.index)-(b.timestamp||b.index)||a.index-b.index)
          .slice(-100)
        let allQueued=true
        for(const entry of messages){
          if(sock!==this.socket||this.state.paused)return false
          if(!await this.enqueueMirrorSticker(sock,jid,entry.eventId,entry.message))allQueued=false
        }
        if(!allQueued){
          console.warn(`[espelhamento] O histórico de ${jid} teve falhas ao preparar mídia; vou repetir os itens pendentes na próxima sincronização.`)
          return false
        }
        if(!messages.length){
          console.warn(`[espelhamento] Foram lidas ${totalRows} postagem(ns) de ${jid}, mas nenhuma figurinha com áudio ou imagem foi reconhecida.`)
          return false
        }
        this.mirrorHistoryImported.add(jid)
        console.info(`[espelhamento] Histórico de ${jid}: ${messages.length} figurinha(s) colocada(s) na fila.`)
        return true
      }catch(error){
        console.warn(`[espelhamento] Não foi possível importar o histórico de ${jid}; vou tentar novamente: ${describeChannelError(error)}`)
        return false
      }finally{if(this.mirrorHistoryTasks.get(jid)===task)this.mirrorHistoryTasks.delete(jid)}
    })()
    this.mirrorHistoryTasks.set(jid,task)
    return task
  }
  private enqueueMirrorSticker(sock:Socket,jid:string,eventId:string,message:any):Promise<boolean>{
    if(!channelAutomationEnabled)return Promise.resolve(false)
    const task=this.mirrorQueue.then(()=>this.mirrorSticker(sock,jid,eventId,message))
    const result=task.catch(error=>{
      const now=Date.now()
      const current=this.mirrorFailureLogs.get(jid)
      const window=current&&now-current.startedAt<120_000?current:{startedAt:now,count:0}
      if(window.count<3)console.warn(`[espelhamento] Falha ao preparar uma figurinha de ${jid}: ${describeChannelError(error)}`)
      window.count++
      this.mirrorFailureLogs.set(jid,window)
      return false
    })
    this.mirrorQueue=result.then(()=>{})
    return result
  }
  private async mirrorSticker(sock:Socket,jid:string,eventId:string,message:any):Promise<boolean>{
    if(sock!==this.socket||this.state.paused)return false
    if(await caktoStore().hasChannelMirrorEvent(eventId))return true
    while(sock===this.socket&&!this.state.paused){
      const summary=await caktoStore().channelPostSummary()
      if(summary.queued<mirrorQueueHighWatermark)break
      await new Promise(resolve=>setTimeout(resolve,1000))
    }
    if(sock!==this.socket||this.state.paused)return false
    const stickerMessage=stickerContentOf(message)
    if(!stickerMessage?.audioMessage)return false
    let originalSticker:Buffer|undefined
    let originalAudio:Buffer|undefined
    let queuedSticker:Buffer|undefined
    try{
      originalSticker=await downloadChannelMedia(sock,message,stickerMessage,'sticker',16*1024*1024)
      originalAudio=await downloadChannelMedia(sock,message,stickerMessage.audioMessage,'audio',16*1024*1024)
      const expectedAudioHash=channelBytes(stickerMessage.audioMessage.fileSha256)
      if(expectedAudioHash?.length===32&&!createHash('sha256').update(originalAudio).digest().equals(expectedAudioHash))
        throw Error('O áudio original do canal não confere com o SHA-256 informado pelo WhatsApp.')
      const duration=Number(stickerMessage.audioMessage.seconds)
      if(!Number.isFinite(duration)||duration<1||duration>10)
        throw Error('A duração original do áudio precisa estar entre 1 e 10 segundos.')
      const prepared=await prepareSoundStickerImage(originalSticker,originalAudio,duration)
      queuedSticker=prepared.bytes
      if(sock!==this.socket||this.state.paused)return false
      const queued=await caktoStore().queueChannelAutomation({
        source:'channel-mirror',eventId,sticker:queuedSticker,audio:originalAudio,duration
      })
      if(queued){
        this.mirrorFailureLogs.delete(jid)
        console.info(`[espelhamento] Figurinha sonora preparada (imagem original=${originalSticker.length} bytes; enviada=${queuedSticker.length} bytes; compactada=${prepared.compressed}; hash do som corrigido=${prepared.metadataRepaired}; áudio original=${originalAudio.length} bytes; mimetype=${stickerMessage.audioMessage.mimetype||'não informado'}; duração=${duration} s).`)
      }
      return queued
    }finally{
      originalSticker?.fill(0)
      originalAudio?.fill(0)
      if(queuedSticker&&queuedSticker!==originalSticker)queuedSticker.fill(0)
    }
  }
  private async queueChannelPromo(jid:string,messageId:string){
    if(!channelAutomationEnabled)return false
    const status=await this.channelStatus()
    if(!status.canAttempt||status.target?.jid!==jid){
      console.warn(`[canal] Figurinha detectada, mas não foi possível tentar a resposta neste destino (${status.state}).`)
      return false
    }
    const text='👻 Quer criar sua própria figurinha com áudio, tão divertida quanto essa?\n\nAcesse a *Figuraria* e solte a criatividade! 💚\n\n🎁 Sua primeira figurinha com áudio é grátis!\n\n👉 https://figuraria.onrender.com/'
    const record=await caktoStore().recordChannelSticker(`${jid}:\0${messageId}`,text)
    if(record.duplicate)return false
    if(record.promotionQueued)console.info(`[canal] Divulgação enfileirada após a ${record.ordinal}ª figurinha.`)
    else console.info(`[canal] Figurinha ${record.ordinal} registrada; divulgação na próxima a cada cinco.`)
    return record.promotionQueued
  }
  private async queueTargetRedemption(order:Order){
    if(!channelAutomationEnabled)return
    const target=(process.env.FIGURARIA_CHANNEL_STICKER_REDEMPTION_PHONE||'').replace(/\D/g,'')
    if(!target||!order.sticker)return
    if(await this.orderSenderPhone(order)!==target)return
    await caktoStore().queueChannelAutomation({source:'whatsapp-redemption',eventId:order.hash,sticker:Buffer.from(order.sticker)})
  }
  async publishStickerToChannel(sticker:Buffer,jid:string,messageId:string,audio?:Buffer,audioDuration=0){
    if(audio)sticker=bindStickerAudio(sticker,audio)
    const isAnimated=sticker.includes(Buffer.from('ANMF'))
    const stickerLimit=audio?16*1024*1024:(isAnimated?animatedStickerMaxBytes:100_000)
    if(!sticker.length||sticker.length>stickerLimit)throw Error('Figurinha inválida para o Canal.')
    if(!audio){
      await this.publishChannelMessage(jid,{sticker,mimetype:'image/webp',isAnimated},messageId)
      return
    }
    if(audio.length>1_000_000)throw Error('O áudio da figurinha excede o limite de 1 MB do WhatsApp.')
    const durationSeconds=Math.ceil(audioDuration)
    if(!Number.isFinite(audioDuration)||durationSeconds<1||durationSeconds>10)
      throw Error('O áudio da figurinha precisa ter entre 1 e 10 segundos para tocar no WhatsApp.')
    const sock=this.requireSocket()
    const userJid=sock.user?.id
    if(!userJid)throw Error('A conexão do WhatsApp ainda não está pronta para enviar a figurinha sonora.')
    const uploadChannelMedia=(file:any,options:any)=>sock.waUploadToServer(file,{...options,newsletter:true} as any)
    const stickerOptions={upload:uploadChannelMedia,logger,mediaUploadTimeoutMs:25_000}
    const audioOptions={upload:(file:any,options:any)=>sock.waUploadToServer(file,options),logger,mediaUploadTimeoutMs:25_000}
    const stickerMedia=await prepareWAMessageMedia({sticker,mimetype:'image/webp',isAnimated},stickerOptions)
    const audioMedia=await prepareWAMessageMedia({audio,mimetype:'audio/ogg; codecs=opus',ptt:false,seconds:durationSeconds},audioOptions)
    const audioMessage=audioMedia.audioMessage
    if(!audioMessage?.mediaKey||!audioMessage.fileEncSha256)throw Error('Não foi possível preparar as chaves do áudio da figurinha.')
    audioMessage.streamingSidecar=await createAudioStreamingSidecar(audio,audioMessage)
    const stickerMessage=stickerMedia.stickerMessage!
    Object.assign(stickerMessage,{width:512,height:512,isAnimated,stickerSentTs:Date.now()})
    const generated=generateWAMessageFromContent(jid,stickerMedia as any,{userJid})
    const content=generated.message as any
    if(!content?.stickerMessage)throw Error('Não foi possível montar a figurinha sonora.')
    content.stickerMessage.isAnimated=isAnimated
    content[soundStickerWrapperBytes]=buildSoundStickerWrapper(content.stickerMessage,audioMessage)
    console.info(`[canal] Preparando figurinha sonora (imagem=${sticker.length} bytes, áudio=${audio.length} bytes, duração=${Math.max(1,Math.ceil(audioDuration))} s, sidecar=${audioMessage.streamingSidecar.length} bytes).`)
    await this.publishChannelMessage(jid,content,messageId,true)
    console.info('[canal] Figurinha sonora confirmada pelo WhatsApp.')
  }
  async publishTextToChannel(text:string,jid:string,messageId:string){
    if(!text.trim()||text.length>4000)throw Error('Texto inválido para o Canal.')
    await this.publishChannelMessage(jid,{text},messageId)
  }
  private async publishChannelMessage(jid:string,content:unknown,messageId:string,useRelay=false){
    const sock=this.requireSocket()
    return this.sendWhileConnected(sock,()=>this.publishChannelMessageNow(jid,content,messageId,useRelay,sock))
  }
  private async publishChannelMessageNow(jid:string,content:unknown,messageId:string,useRelay:boolean,sock:Socket){
    if(!jid.endsWith('@newsletter')||!messageId)throw Error('Destino do Canal inválido.')
    let removeAck=()=>{}
    const acknowledgment=new Promise<void>((resolve,reject)=>{
      const events=sock.ev as any
      let settled=false
      const finish=(error?:Error)=>{
        if(settled)return
        settled=true;clearTimeout(timer);events.off('newsletter.ack',onAck);removeAck=()=>{}
        if(error)reject(error);else resolve()
      }
      const onAck=(ack:any)=>{
        if(ack?.id!==messageId)return
        if(ack.error){
          const detail=String(ack.error)
          finish(Error(detail==='479'
            ?'WhatsApp recusou a mídia do Canal (erro 479). O envio não foi confirmado.'
            :`WhatsApp recusou a publicação no Canal (erro ${detail}).`))
        }else finish()
      }
      const timer=setTimeout(()=>finish(Error('O WhatsApp não confirmou a publicação em 20 segundos. Confira o Canal antes de reenviar.')),20_000)
      timer.unref?.()
      events.on('newsletter.ack',onAck)
      removeAck=()=>finish()
    })
    void acknowledgment.catch(()=>{})
    try{
      if(useRelay)await sock.relayMessage(jid,content as any,{messageId})
      else await sock.sendMessage(jid,content as any,{messageId})
      await acknowledgment
    }catch(error){removeAck();throw error}
  }
  private async prepareCommand(outputs:MediaOutput[],seconds:number){
    const sock=this.requireSocket()
    const sticker=outputs.find(output=>output.type==='sticker')
    if(!sticker)throw Error('A conversão não produziu uma figurinha.')
    const audio=outputs.find(output=>output.type==='audio')
    let stickerBytes=audio?bindStickerAudio(sticker.bytes,audio.bytes):Buffer.from(sticker.bytes)
    if(audio&&stickerBytes.length>soundStickerMaxBytes)
      stickerBytes=(await prepareSoundStickerImage(stickerBytes,audio.bytes,sticker.duration??seconds)).bytes
    checkStickerDeliverySize(stickerBytes,Boolean(audio))
    const upload={upload:sock.waUploadToServer,logger,mediaUploadTimeoutMs:25_000}
    const [content,preparedAudio]=await Promise.all([
      prepareWAMessageMedia({sticker:stickerBytes,mimetype:'image/webp',
        isAnimated:stickerBytes.includes(Buffer.from('ANMF'))},upload),
      audio?prepareWAMessageMedia({audio:Buffer.from(audio.bytes),mimetype:'audio/ogg; codecs=opus',
        ptt:false,seconds:Math.ceil(sticker.duration??seconds)},upload):undefined,
    ])
    Object.assign(content.stickerMessage!,{width:512,height:512,stickerSentTs:Date.now()})
    if(!audio||!preparedAudio)return content
    preparedAudio.audioMessage!.streamingSidecar=await createAudioStreamingSidecar(Buffer.from(audio.bytes),preparedAudio.audioMessage)
    const stickerMessage={...content.stickerMessage,audioMessage:preparedAudio.audioMessage}
    return {stickerMessage,[soundStickerWrapperBytes]:buildSoundStickerWrapper(stickerMessage,preparedAudio.audioMessage)}
  }
  private async prepare(order:Order){
    const sock=this.requireSocket()
    if(!order.sticker)throw Error('Figurinha expirada.')
    let sticker=order.audio?bindStickerAudio(Buffer.from(order.sticker),Buffer.from(order.audio)):Buffer.from(order.sticker)
    if(order.audio&&sticker.length>soundStickerMaxBytes)
      sticker=(await prepareSoundStickerImage(sticker,Buffer.from(order.audio),order.duration)).bytes
    checkStickerDeliverySize(sticker,Boolean(order.audio))
    const content=await prepareWAMessageMedia({sticker,mimetype:'image/webp',isAnimated:sticker.includes(Buffer.from('ANMF'))},
      {upload:sock.waUploadToServer,logger,mediaUploadTimeoutMs:25_000})
    Object.assign(content.stickerMessage!,{width:512,height:512,stickerSentTs:Date.now()})
    if(!order.audio)return content
    const audio=await prepareWAMessageMedia({audio:Buffer.from(order.audio),mimetype:'audio/ogg; codecs=opus',ptt:false,seconds:Math.round(order.duration)},
      {upload:sock.waUploadToServer,logger,mediaUploadTimeoutMs:25_000})
    audio.audioMessage!.streamingSidecar=await createAudioStreamingSidecar(Buffer.from(order.audio),audio.audioMessage)
    const stickerMessage={...content.stickerMessage,audioMessage:audio.audioMessage}
    return {stickerMessage,[soundStickerWrapperBytes]:buildSoundStickerWrapper(stickerMessage,audio.audioMessage)}
  }
  async restore(){
    const auth=await this.loadAuthState()
    if(auth.state.creds.registered){this.stopped=false;await this.open(auth)}
  }
  usesPhone(phone:string){
    return hasCommandUnlimitedAccess(phone,[this.state.phone,this.number].filter(Boolean))
  }
  async connect(phone:string){
    if(!/^[1-9]\d{7,14}$/.test(phone))throw Error('Informe DDI, DDD e número, somente dígitos.')
    const other=this.slot===1?service:this.slot===2?groupService:undefined
    if(other?.usesPhone(phone))throw Error('Este número já está no outro slot. Use um número diferente.')
    if(['connected','connecting','pairing'].includes(this.state.state))throw Error('Aguarde ou desconecte a conexão atual.')
    this.number=phone;this.stopped=false;this.reconnects=0
    await this.open()
  }
  private async loadAuthState():Promise<AuthState>{
    if(process.env.LOCAL_WHATSAPP_REMOTE_ADMIN==='true')
      return createPostgresAuthState(process.env.LOCAL_WHATSAPP_ADMIN_SECRET||'',whatsappAuthRepository(this.slot??2))
    return useMultiFileAuthState(join(this.directory,'auth'))
  }
  private async open(initial?:AuthState){
    if(this.stopped)return
    this.state={...this.state,state:'connecting',message:'Conectando o número do serviço…',code:''}
    const {state,saveCreds}=initial??await this.loadAuthState()
    if(this.stopped)return
    const sock=makeWASocket({auth:state,logger,browser:Browsers.ubuntu('Chrome'),markOnlineOnConnect:false,
      syncFullHistory:false,shouldSyncHistoryMessage:()=>false,generateHighQualityLinkPreview:false,
      getMessage:async key=>this.groupMessageForRetry(key),connectTimeoutMs:25_000,defaultQueryTimeoutMs:25_000})
    this.groupDeleteMetadata.clear()
    this.socket=sock;this.requested=false
    this.resetChannelMirrorSession()
    this.channelCache=undefined
    clearTimeout(this.deadline)
    this.deadline=setTimeout(()=>{
      if(sock===this.socket&&this.state.state!=='connected'){
        this.stopped=true;this.socket=null;sock.end(undefined)
        this.state={...this.state,state:'error',message:'A conexão expirou. Gere um novo código.',code:''}
      }
    },120_000)
    sock.ev.on('creds.update',()=>{saveCreds().catch(()=>{this.state.message='Falha ao persistir a sessão. Novos pedidos foram pausados.';this.state.paused=true})})
    let ownCommandsSince=Date.now()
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
        recordWhatsAppHealth('connected')
        ownCommandsSince=Date.now()
        clearTimeout(this.deadline);this.reconnects=0
        const phone=jidNormalizedUser(sock.user!.id).split('@')[0]
        this.state={...this.state,state:'connected',phone,code:'',message:'Número do serviço conectado. Pedidos válidos serão atendidos.'}
        console.info('[whatsapp] Slot conectado.',{slot:this.slot??2})
        if(!this.slot){
          void this.startChannelMirror(sock).catch(error=>console.warn(`[espelhamento] Não foi possível iniciar a sincronização dos canais: ${describeChannelError(error)}`))
          void this.initializeManualStickerChannel(sock)
        }
        if(this.slot!==2)void this.initializeFreeTrialGroup(sock).catch((error:any)=>{
          const status=Number(error?.output?.statusCode??error?.statusCode??error?.status)
          console.warn('[resgate grátis] Não foi possível acessar o grupo de resgate. Confira o convite e a participação do bot.',
            {name:error instanceof Error?error.name:'unknown',status:Number.isFinite(status)?status:undefined})
        })
      }
      if(update.connection==='close'){
        recordWhatsAppHealth('disconnected')
        clearTimeout(this.deadline);this.clearPreparedGroupFreeTrials(sock);this.socket=null;this.freeTrialGroupJid='';this.resetChannelMirrorSession()
        const reason=(update.lastDisconnect?.error as any)?.output?.statusCode
        if([DisconnectReason.loggedOut,DisconnectReason.forbidden,DisconnectReason.connectionReplaced,DisconnectReason.badSession,429].includes(reason)){
          this.stopped=true
          const restricted=reason===DisconnectReason.forbidden||reason===429
          if(restricted)recordWhatsAppHealth('connection_refused')
          this.state={...this.state,state:'error',code:'',message:restricted
            ?'O WhatsApp recusou a conexão. Confira o status do número no aplicativo antes de reconectar.'
            :'Conexão encerrada. Verifique o WhatsApp antes de reconectar.'}
          if(restricted)console.warn('[whatsapp] Conexão recusada pelo WhatsApp. Reconexão automática interrompida.',{status:reason})
          return
        }
        if(this.reconnects<3&&(reason===DisconnectReason.restartRequired||state.creds.registered)){
          this.reconnects++;this.state={...this.state,state:'connecting',code:'',message:'Restabelecendo a conexão…'}
          const delay=reason===DisconnectReason.restartRequired&&this.reconnects===1?100:15_000*2**(this.reconnects-1)
          this.retry=setTimeout(()=>{if(!this.stopped)this.open().catch(()=>{this.state={...this.state,state:'error',message:'Não foi possível reconectar.'}})},delay)
        }else this.state={...this.state,state:'error',code:'',message:'Conexão interrompida. Gere um novo código quando estiver pronto.'}
      }
    })
    sock.ev.on('messages.upsert',event=>{
      if((event.type!=='notify'&&event.type!=='append')||sock!==this.socket)return
      const self=[jidNormalizedUser(sock.user?.id||''),jidNormalizedUser(sock.user?.lid||'')]
      for(const message of event.messages){
        const jid=message.key.remoteJid
        if(!jid||!message.key.id)continue
        const groupChat=jid.endsWith('@g.us')
        if(this.slot===1&&!groupChat)continue
        if(this.slot===2&&!jid.endsWith('@s.whatsapp.net')&&!jid.endsWith('@lid'))continue
        const content=normalizeMessageContent(message.message)
        const groupMessage=groupChat?classifyGroupMessage(message,content):undefined
        if(groupMessage==='control')continue
        const nativeReply=content?.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson
        let buttonReply=''
        if(typeof nativeReply==='string')try{const params=JSON.parse(nativeReply);if(typeof params?.id==='string')buttonReply=params.id}catch{}
        const plainText=groupMessage==='sticker'?'':(content?.conversation||content?.extendedTextMessage?.text||
          content?.buttonsResponseMessage?.selectedButtonId||content?.templateButtonReplyMessage?.selectedId||buttonReply||'')
        const groupText=groupMessage==='message'?(content?.conversation||content?.extendedTextMessage?.text||
          content?.imageMessage?.caption||content?.videoMessage?.caption||content?.documentMessage?.caption||plainText):''
        if(this.state.paused){
          if(jid.endsWith('@g.us'))this.queueFreeTrialGroupMessageExpiry(sock,message,jid,plainText,content)
          if(jid===this.freeTrialGroupJid&&!message.key.fromMe){
            if(!isAllowedFreeTrialGroupMessage(groupText,plainText.trim().toLowerCase()==='.indicar'))
              this.queueFreeTrialGroupModeration(sock,message,jid)
          }
          continue
        }
        if(jid===this.freeTrialGroupJid&&!message.key.fromMe){
          const participant=typeof message.key.participant==='string'&&message.key.participant?message.key.participant:
            typeof message.key.participantAlt==='string'?message.key.participantAlt:''
          if(participant&&this.freeTrialModerationState.recordGroupMessage(jid,participant,String(message.key.id))){
            this.queueFreeTrialGroupMessageExpiry(sock,message,jid,plainText,content)
            if(!isAllowedFreeTrialGroupMessage(groupText,plainText.trim().toLowerCase()==='.indicar')){
              void this.sendGroupDeletion(sock,jid,{...message.key,id:message.key.id,remoteJid:jid,
                participant:message.key.participant??undefined,fromMe:false})
                .catch(error=>{
                  this.trackFreeTrialGroupMessageExpiry({...message.key,remoteJid:jid})
                  console.warn('[resgate grátis] Não foi possível remover a mensagem de flood; ela continuará na fila de 30 minutos.',
                    error instanceof Error?error.message:'erro desconhecido')
                })
            }
            void this.banFreeTrialParticipant(sock,jid,participant,'flood')
              .catch(()=>console.warn('[resgate grátis] Falha ao bloquear um participante por flood.'))
            continue
          }
        }
        if(plainText.trim().toLowerCase()==='.indicar'){
          this.queueFreeTrialGroupMessageExpiry(sock,message,jid,plainText,content)
          if(jid.endsWith('@g.us')&&!this.stickerCommands.isOutgoing(message.key.id)&&
            liveStickerCommandEvent(message,event.type,ownCommandsSince)){
            void this.replyReferralCommand(sock,message,jid)
              .catch(()=>console.warn('[indicação] Não foi possível responder ao comando.'))
          }
          continue
        }
        // A link sent by the connected account targets the conversation where it was sent.
        // Accept fresh linked-device append events as well as notify events.
        if(this.slot!==1&&message.key.fromMe&&!this.stickerCommands.isOutgoing(message.key.id)){
          const ownUrl=ownTikTokRequest({...message,message:content},event.type,ownCommandsSince)
          if(ownUrl&&this.claimTikTokRequest(jid,message.key.id)){
            void this.senderPhone(...stickerCommandAuthorJids(message,self)).then(phone=>this.handleTikTokLink(sock,jid,phone,ownUrl,true))
              .catch(error=>console.warn('[TikTok] Falha ao processar link da conta conectada:',error instanceof Error?error.message:'erro desconhecido'))
            continue
          }
        }
        if(jid.endsWith('@newsletter')){
          if(this.stickerCommands.isOutgoing(message.key.id))continue
          const sticker=stickerContentOf(message)
          const sentAt=Number(message.messageTimestamp)*1000
          const recent=Number.isFinite(sentAt)&&sentAt>Date.now()-30*60_000&&sentAt<=Date.now()+5*60_000
          if(sticker?.audioMessage&&recent&&this.mirrorSourceChannels.has(jid)){
            void this.enqueueMirrorSticker(sock,jid,jid+':'+message.key.id,message)
              .catch(()=>console.warn('[espelhamento] Falha ao enfileirar uma figurinha recebida.'))
          }else if(recent&&sticker?.audioMessage){
            void Promise.resolve(caktoStore().isChannelMirrorPost(message.key.id)).then(mirrored=>{
              if(mirrored)return
              console.info('[canal] Figurinha recebida em uma atualização do canal.')
              return this.queueChannelPromo(jid,String(message.key.id||''))
            }).catch(error=>console.warn('[canal] Falha ao enfileirar divulgação:',describeChannelError(error)))
          }
          const channelLive=liveNewsletterStickerCommandEvent(message,event.type,ownCommandsSince)
          if(channelLive){
            void this.isManualStickerChannel(sock,jid).then(allowed=>{
              if(!allowed||sock!==this.socket)return
              if(this.stickerCommands.hasMedia(message,jid,channelLive,true)){
                void this.stickerCommands.rememberMedia(message,jid,'',channelLive,self,true)
                  .catch(()=>console.warn('[comandos] Não foi possível vincular a mídia do canal.'))
              }
              if(this.stickerCommands.shouldInspect(message,jid,channelLive,true)){
                console.info('[comandos] Comando de administrador reconhecido no canal Figuraria.')
                void this.stickerCommands.handle(message,jid,'',channelLive,self,true)
                  .catch(error=>console.warn('[comandos] Falha ao processar comando do canal:',error instanceof Error?error.message:'erro desconhecido'))
              }
            }).catch(error=>console.warn('[comandos] Não foi possível validar a atualização do canal:',error instanceof Error?error.message:'erro desconhecido'))
          }
          continue
        }
        if(jid.endsWith('@g.us')){
          this.queueFreeTrialGroupMessageExpiry(sock,message,jid,plainText,content)
          const freeCode=normalizeGroupTrialCode(groupText)
          const rawTime=message.messageTimestamp as any
          const seconds=typeof rawTime?.toNumber==='function'?rawTime.toNumber():Number(rawTime)
          const sentAt=seconds*1000
          const liveFreeCode=(event.type==='notify'&&(!Number.isFinite(sentAt)||sentAt>=ownCommandsSince-5000&&sentAt<=Date.now()+300000))
            ||(event.type==='append'&&Number.isFinite(sentAt)&&sentAt>=ownCommandsSince-5000&&sentAt<=Date.now()+300000)
          if(freeCode&&!message.key.fromMe&&liveFreeCode&&!this.stickerCommands.isOutgoing(message.key.id)){
            this.queueGroupRedemption(sock,message,jid,freeCode)
            continue
          }
          if(!message.key.fromMe&&!this.stickerCommands.isOutgoing(message.key.id)&&liveFreeCode&&
            !isAllowedFreeTrialGroupMessage(groupText,plainText.trim().toLowerCase()==='.indicar')){
            this.routeGroupMessage(sock,message,jid,event.type,self,ownCommandsSince)
            continue
          }
          if(!this.stickerCommands.isOutgoing(message.key.id)){
            this.queueGroupStickerCommand(sock,message,jid,event.type,self,ownCommandsSince)
          }
          continue
        }
        if(message.key.fromMe){
          if(this.stickerCommands.isOutgoing(message.key.id))continue
          const live=liveStickerCommandEvent(message,event.type,ownCommandsSince)
          if(this.stickerCommands.hasMedia(message,jid,live)){
            const author=stickerCommandAuthorJids(message,self)
            void this.senderPhone(...author).then(phone=>this.stickerCommands.rememberMedia(message,jid,phone,live,self))
              .catch(()=>console.warn('[comandos] Não foi possível vincular mídia recente.'))
          }
          if(this.stickerCommands.shouldInspect(message,jid,live)){
            console.info('[comandos] Comando enviado pela própria conta reconhecido.',{event:event.type})
            // For sent commands the author is the connected account, never the recipient.
            void this.senderPhone(...stickerCommandAuthorJids(message,self)).then(phone=>
              this.stickerCommands.handle(message,jid,phone,live,self)
            ).catch(error=>console.warn('[comandos] Falha ao processar comando da própria conta:',error instanceof Error?error.message:'erro desconhecido'))
            continue
          }
          if(!self.includes(jid)&&!this.orders.isServiceMessage(message.key.id))this.flow.activity(jid,Number(message.messageTimestamp))
          continue
        }
        const sentAt=Number(message.messageTimestamp)*1000
        const privateIncoming=event.type==='notify'&&(jid.endsWith('@s.whatsapp.net')||jid.endsWith('@lid'))&&
          sentAt>=ownCommandsSince-5_000&&sentAt<=Date.now()+300_000
        const firstContact=privateIncoming
          ?this.senderPhone(jid,message.key.remoteJidAlt||'').then(async phone=>{
            if(!this.slot&&phone&&!getSomOnly())void this.queueFirstContactWelcome(sock,jid,phone)
            return phone
          })
          :undefined
        const incomingText=content?.conversation||content?.extendedTextMessage?.text||content?.imageMessage?.caption||content?.videoMessage?.caption||''
        const tiktokUrl=findTikTokUrl(String(incomingText))
        if(this.slot!==1&&tiktokUrl&&privateIncoming){
          if(this.claimTikTokRequest(jid,message.key.id)){
            void (firstContact||this.senderPhone(jid,message.key.remoteJidAlt||'')).then(phone=>this.handleTikTokLink(sock,jid,phone,tiktokUrl))
              .catch(error=>console.warn('[TikTok] Não foi possível identificar o remetente do link:',error instanceof Error?error.message:'erro desconhecido'))
          }
          continue
        }
        if(this.stickerCommands.hasMedia(message,jid,privateIncoming)){
          const author=stickerCommandAuthorJids(message,self)
          void (firstContact||this.senderPhone(...author)).then(phone=>this.stickerCommands.rememberMedia(message,jid,phone,privateIncoming,self))
            .catch(()=>console.warn('[comandos] Não foi possível vincular mídia recente.'))
        }
        const privateJid=jid.endsWith('@s.whatsapp.net')||jid.endsWith('@lid')
        const liveSom=privateJid&&livePrivateSomEvent(message,event.type,ownCommandsSince)
        if(this.stickerCommands.shouldInspect(message,jid,liveSom)){
          const isSom=stickerCommand(incomingText)==='som'
          if(isSom)console.info('[som] Comando recebido no privado.',{event:event.type,address:jid.endsWith('@lid')?'lid':'phone'})
          void (firstContact||this.senderPhone(jid,message.key.remoteJidAlt||'')).then(phone=>
            this.stickerCommands.handle(message,jid,phone,liveSom,self)
          ).catch(error=>console.warn('[comandos] Falha ao processar uma mensagem:',error instanceof Error?error.message:'erro desconhecido'))
          continue
        }
        const text=content?.conversation||content?.extendedTextMessage?.text||''
        // Retired six-character trial codes must not trigger a reply or delivery.
        if(/^[A-HJ-NP-Z0-9]{3}-[A-HJ-NP-Z0-9]{3}$/i.test(String(text).trim()))continue
        const ref:MessageRef={key:{id:message.key.id,remoteJid:jid,remoteJidAlt:message.key.remoteJidAlt,fromMe:!!message.key.fromMe},messageTimestamp:Number(message.messageTimestamp)}
        void (firstContact||Promise.resolve('')).then(()=>this.flow.incoming(jid,text,ref))
          .catch(()=>{this.state.message='Um pedido não foi processado. Consulte o painel; a mensagem não será reenviada automaticamente.'})
      }
    })
    sock.ev.on('messages.update',updates=>{
      if(sock!==this.socket)return
      for(const entry of updates)if(entry.key.id&&typeof entry.update.status==='number'){
        const order=this.orders.byId(entry.key.id)
        if(this.healthCommandSends.has(entry.key.id)){
          if(entry.update.status===0||[3,4,5].includes(entry.update.status)){
            recordWhatsAppHealth(entry.update.status===0?'delivery_failed':'delivered',entry.key.id)
            this.healthCommandSends.delete(entry.key.id)
          }
        }
        if(order&&['attempted','waiting','uncertain'].includes(order.state)){
          if(entry.update.status===0)recordWhatsAppHealth('delivery_failed',entry.key.id)
          else if([3,4,5].includes(entry.update.status))recordWhatsAppHealth('delivered',entry.key.id)
        }
        void this.flow.receipt(entry.key.id,entry.update.status).catch(()=>{this.state.message='Não foi possível atualizar uma confirmação de entrega.'})
      }
    })
  }
  async disconnect(){
    this.stopped=true;clearTimeout(this.retry);clearTimeout(this.deadline)
    this.groupRetryMessages.clear()
    if(this.groupMessageExpiryTimer)clearInterval(this.groupMessageExpiryTimer)
    this.groupMessageExpiryTimer=undefined
    const sock=this.socket;this.clearPreparedGroupFreeTrials();this.socket=null;this.resetChannelMirrorSession()
    try{if(sock&&this.state.state==='connected')await sock.logout();else sock?.end(undefined)}catch{}
    const auth=join(this.directory,'auth')
    if(process.env.LOCAL_WHATSAPP_REMOTE_ADMIN==='true'){
      await clearPostgresAuthState(whatsappAuthRepository(this.slot??2))
    }else{
      // Auth helper creates flat JSON files; avoid recursive deletion or following directory entries.
      for(const file of await readdir(auth).catch(()=>[]))if(/^[^\/\\]+\.json$/.test(file))await unlink(join(auth,file)).catch(()=>{})
    }
    this.number=''
    this.state={state:'disconnected',message:'Número desconectado; chaves locais apagadas. Confira os aparelhos conectados no WhatsApp.',phone:'',code:'',paused:false}
  }
}

let service:LocalWhatsApp|undefined
let groupService:LocalWhatsApp|undefined
const offlineWhatsAppState:State={state:'disconnected',message:'WhatsApp ainda não iniciou neste servidor.',code:'',phone:'',paused:false}

function selectConnectionSlot(value:unknown,privateBot:OperatorBot|undefined,groupBot:OperatorBot|undefined){
  if(value===undefined||value===2)return privateBot
  if(value===1)return groupBot
  throw Error('Escolha o slot 1 ou 2.')
}
function startGroupTrialPrewarmListener(bot:LocalWhatsApp){
  if(!process.env.DATABASE_URL)return()=>undefined
  let stopped=false,client:PoolClient|undefined,retryTimer:ReturnType<typeof setTimeout>|undefined
  const schedule=()=>{
    if(stopped||retryTimer)return
    retryTimer=setTimeout(()=>{retryTimer=undefined;void connect()},5_000)
    retryTimer.unref?.()
  }
  const connect=async()=>{
    let current:PoolClient|undefined,released=false
    const recover=()=>{
      if(released)return
      released=true
      if(client===current)client=undefined
      try{current?.release(true)}catch{}
      schedule()
    }
    try{
      current=await pool.connect()
      if(stopped){current.release();return}
      client=current
      current.on('notification',notification=>{
        if(notification.channel!=='figuraria_group_free_created'||!notification.payload)return
        void bot.prewarmGroupFreeTrial(notification.payload).catch(()=>
          console.warn('[resgate grátis] Não foi possível iniciar a preparação antecipada da mídia.'))
      })
      current.on('error',recover)
      current.on('end',recover)
      await current.query('LISTEN figuraria_group_free_created')
      console.info('[resgate grátis] Preparação antecipada de mídia ativa.')
    }catch{
      recover()
      if(!stopped)console.warn('[resgate grátis] Preparação antecipada indisponível; o envio normal continua ativo.')
    }
  }
  void connect()
  return()=>{
    stopped=true
    if(retryTimer)clearTimeout(retryTimer)
    const current=client;client=undefined
    try{current?.release()}catch{}
  }
}
export const localWhatsApp=()=>service
export const groupWhatsApp=()=>groupService
export const localWhatsAppEnabled=()=>process.env.LOCAL_WHATSAPP_ENABLED==='true'
const remoteAdminEnabled=()=>process.env.LOCAL_WHATSAPP_REMOTE_ADMIN==='true'

export async function startLocalWhatsApp(){
  if(!localWhatsAppEnabled()||service)return
  if(remoteAdminEnabled()&&(!process.env.DATABASE_URL||!process.env.LOCAL_WHATSAPP_ADMIN_SECRET||process.env.LOCAL_WHATSAPP_ADMIN_SECRET.length<32)){
    console.error('WhatsApp do serviço aguardando DATABASE_URL e segredo forte para o painel remoto.')
    return
  }
  const directory=resolve(process.env.LOCAL_WHATSAPP_DATA_DIR||'.local-whatsapp')
  await mkdir(directory,{recursive:true,mode:0o700})
  if(remoteAdminEnabled())await loadRemoteReplyDelay()
  const groupDirectory=join(directory,'group')
  await mkdir(groupDirectory,{recursive:true,mode:0o700})
  const privateBot=new LocalWhatsApp(directory,2)
  const groupBot=new LocalWhatsApp(groupDirectory,1)
  service=privateBot
  groupService=groupBot
  groupBot.configure(privateBot.state.paused,privateBot.flow.policy.archive)
  if(!remoteAdminEnabled()){
    const adminPort=Number(process.env.LOCAL_WHATSAPP_ADMIN_PORT||3002)
    if(!Number.isInteger(adminPort)||adminPort<1024||adminPort>65535)throw Error('Porta do painel local inválida.')
    const session=randomBytes(32).toString('hex')
    const admin=createServer({requestTimeout:15_000},async(req,res)=>{
      try{await adminRoute(req,res,privateBot,groupBot,session,adminPort)}catch{
        if(!res.headersSent)json(res,503,{error:'Não foi possível atender a solicitação local.'});else res.end()
      }
    })
    await new Promise<void>((resolve,reject)=>{admin.once('error',reject);admin.listen(adminPort,'127.0.0.1',resolve)})
    console.log(`Painel privado da Figuraria: http://127.0.0.1:${adminPort}/`)
  }
  const cleanup=setInterval(()=>{privateBot.orders.purge();groupBot.orders.purge()},60_000)
  cleanup.unref()
  await Promise.all([privateBot,groupBot].map(async bot=>{
    try{await bot.restore()}catch{
      bot.state={...bot.state,state:'error',message:'Não foi possível restaurar a sessão salva. Confira o segredo do painel e o banco de dados.',code:''}
      console.error('Falha ao restaurar a sessão WhatsApp persistida.',{slot:bot.slot})
    }
  }))
  if(remoteAdminEnabled())startGroupTrialPrewarmListener(groupBot)
}

function json(res:ServerResponse,status:number,value:unknown){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(value))}
async function adminRoute(req:IncomingMessage,res:ServerResponse,bot:LocalWhatsApp,groupBot:LocalWhatsApp,session:string,port:number){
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
    json(res,200,{...bot.state,slots:{1:groupBot.state,2:bot.state},somOnly:getSomOnly(),replyDelaySeconds:getAutomaticReplyDelayMs()/1000,archive:bot.flow.policy.archive,today:bot.orders.today(),daily:bot.flow.policy.daily,
      perFiveMinutes:bot.flow.policy.perFiveMinutes,orders:bot.orders.list(),commandPhones:await bot.getCommandPhones()});return
  }
  if(req.method!=='POST'||req.headers.origin!==`http://${host}`||req.headers['content-type']!=='application/json'){
    json(res,403,{error:'Atualize o painel e tente novamente.'});return
  }
  const chunks:Buffer[]=[];let size=0
  for await(const chunk of req){size+=chunk.length;if(size>4096){json(res,413,{error:'Solicitação excede o limite.'});return}chunks.push(Buffer.from(chunk))}
  let body:any
  try{body=JSON.parse(Buffer.concat(chunks).toString())}catch{json(res,400,{error:'Solicitação inválida.'});return}
  try{
    if(path==='/api/free-credit/renew'){
      json(res,200,{ok:true,state:await renewGroupFreeTrial(body?.phone)});return
    }
    if(path==='/api/connect'||path==='/api/disconnect'){
      const selected=selectConnectionSlot(body.slot,bot,groupBot)!
      if(path==='/api/connect')await selected.connect(String(body.phone||'').replace(/\D/g,''))
      else await selected.disconnect()
    }
    else if(path==='/api/command-phones')await bot.setCommandPhones(body.phones)
    else if(path==='/api/reply-delay'){
      await bot.setReplyDelay(body?.seconds)
      json(res,200,{ok:true,replyDelaySeconds:getAutomaticReplyDelayMs()/1000});return
    }
    else if(path==='/api/som-only')await bot.setSomOnly(body?.enabled)
    else if(path==='/api/settings'){
      if(typeof body.paused!=='boolean'||typeof body.archive!=='boolean')throw Error('Confira as opções do painel.')
      bot.configure(body.paused,body.archive)
      groupBot.configure(body.paused,body.archive)
    }else{json(res,404,{error:'Página não encontrada.'});return}
    json(res,200,{ok:true})
  }catch(error){json(res,400,{error:error instanceof Error?error.message:'Solicitação recusada.'})}
}

type OperatorBot=Pick<LocalWhatsApp,'state'|'orders'|'flow'|'connect'|'disconnect'|'configure'|'setReplyDelay'|'setSomOnly'|'sendText'|'channelStatus'>
type OperatorCaktoStore={
  createLifetimeCode():string|Promise<string>
  simulatePurchase(plan:'pack_10'|'pack_15'|'vip_lifetime',contacts:{phone?:string,email?:string}):{code:string,expiresAt:number|null}|Promise<{code:string,expiresAt:number|null}>
  simulateUpgrade(code:string,contacts:{phone?:string,email?:string}):{code:string,expiresAt:number|null}|Promise<{code:string,expiresAt:number|null}>
  deliverySummary():any[]|Promise<any[]>
  retryFailedDeliveries():number|Promise<number>
  channelPostSummary():Promise<{queued:number,attempted:number,published:number,uncertain:number,interrupted:number}>|{queued:number,attempted:number,published:number,uncertain:number,interrupted:number}
}
type LoginAttempt={start:number,count:number}
const operatorFile=(name:string)=>new URL('../operator/'+name,import.meta.url)

export function createRemoteOperatorRoute(getBot:()=>OperatorBot|undefined,getSecret:()=>string,getStore:()=>OperatorCaktoStore=()=>caktoStore() as any,
  getCommandPhones:()=>Promise<string[]>=listCommandPhones,getGroupBot:()=>OperatorBot|undefined=()=>undefined){
  const sessions=new Map<string,number>(),attempts=new Map<string,LoginAttempt>()
  const maxAttempts=5,windowMs=15*60_000,sessionMs=12*60*60_000
  return async function remoteOperatorRoute(req:IncomingMessage,res:ServerResponse,url:URL){
    const path=url.pathname
    const known=['/operator','/operator/','/operator/api/login','/operator/api/logout','/operator/api/status',
      '/operator/api/command-phones','/operator/api/free-credit/renew','/operator/api/reply-delay','/operator/api/som-only',
      '/operator/api/connect','/operator/api/disconnect','/operator/api/settings','/operator/api/cakto/simulate','/operator/api/cakto/vip-code','/operator/api/cakto/retry-delivery',
      '/operator-login.js','/operator.js','/operator.css']
    if(!known.includes(path))return false
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('X-Frame-Options','DENY')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
    const secret=getSecret()
    if(secret.length<32){
      if(path==='/operator'||path==='/operator/'){
        res.writeHead(503,{'Content-Type':'text/plain; charset=utf-8'})
        res.end('Configure LOCAL_WHATSAPP_ADMIN_SECRET no ambiente do serviço para abrir o painel.')
      }else json(res,503,{error:'Painel aguardando configuração no servidor.'})
      return true
    }
    if(req.method==='GET'&&path==='/operator-login.js'){
      res.writeHead(200,{'Content-Type':'application/javascript; charset=utf-8'});res.end(await readFile(operatorFile('login.js')));return true
    }
    if(req.method==='GET'&&path==='/operator.js'){
      res.writeHead(200,{'Content-Type':'application/javascript; charset=utf-8'});res.end(await readFile(operatorFile('operator.js')));return true
    }
    if(req.method==='GET'&&path==='/operator.css'){
      res.writeHead(200,{'Content-Type':'text/css; charset=utf-8'});res.end(await readFile(operatorFile('operator.css')));return true
    }
    const cookie=/(?:^|;\s*)figuraria_operator=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie||'')?.[1]||''
    const now=Date.now()
    for(const [token,expiry] of sessions)if(expiry<=now)sessions.delete(token)
    const expiry=sessions.get(cookie)
    const authenticated=Boolean(cookie&&expiry&&expiry>now)
    if(req.method==='GET'&&(path==='/operator'||path==='/operator/')){
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'})
      res.end(await readFile(operatorFile(authenticated?'index.html':'login.html')));return true
    }
    if(path==='/operator/api/login'&&req.method==='POST'){
      if(!sameOrigin(req)){json(res,403,{error:'Origem inválida.'});return true}
      const address=clientAddress(req),attempt=attempts.get(address)
      if(attempt&&now-attempt.start<windowMs&&attempt.count>=maxAttempts){json(res,429,{error:'Aguarde antes de tentar novamente.'});return true}
      const next=attempt&&now-attempt.start<windowMs?attempt:{start:now,count:0}
      next.count++
      if(attempts.size>=2000&&!attempts.has(address))attempts.delete(attempts.keys().next().value!)
      attempts.set(address,next)
      const data=await readAdminJson(req)
      const supplied=typeof data?.secret==='string'?data.secret:''
      const expectedHash=createHash('sha256').update(secret).digest()
      const suppliedHash=createHash('sha256').update(supplied).digest()
      if(!timingSafeEqual(suppliedHash,expectedHash)){json(res,401,{error:'Senha incorreta.'});return true}
      if(sessions.size>=20)sessions.delete(sessions.keys().next().value!)
      const token=randomBytes(32).toString('hex');sessions.set(token,now+sessionMs);attempts.delete(address)
      const secure=process.env.NODE_ENV==='production'||req.headers['x-forwarded-proto']==='https'
      res.setHeader('Set-Cookie',`figuraria_operator=${token}; HttpOnly; SameSite=Strict; Path=/operator; Max-Age=${sessionMs/1000}${secure?'; Secure':''}`)
      json(res,200,{ok:true});return true
    }
    if(!authenticated){json(res,401,{error:'Entre no painel do operador.'});return true}
    if(path==='/operator/api/status'&&req.method==='GET'){
      const bot=getBot(),groupBot=getGroupBot()
      let delivery:any[]=[],channelPosts={queued:0,attempted:0,published:0,uncertain:0,interrupted:0}
      let channelPublishing:ChannelPublishingStatus={canPublish:false,canAttempt:false,role:'UNKNOWN',state:'disconnected'}
      try{delivery=await getStore().deliverySummary()}catch{}
      let health:Awaited<ReturnType<typeof whatsappHealthSummary>>|null=null
      try{health=await whatsappHealthSummary()}catch{}
      try{channelPosts=await getStore().channelPostSummary()}catch{}
      try{if(bot)channelPublishing=await bot.channelStatus()}catch{channelPublishing={canPublish:false,canAttempt:false,role:'UNKNOWN',state:'unavailable'}}
      json(res,200,{...(bot?.state||offlineWhatsAppState),slots:{1:groupBot?.state||offlineWhatsAppState,2:bot?.state||offlineWhatsAppState},
        somOnly:getSomOnly(),replyDelaySeconds:getAutomaticReplyDelayMs()/1000,
        archive:bot?.flow.policy.archive??true,today:bot?.orders.today()??0,daily:bot?.flow.policy.daily??0,
        perFiveMinutes:bot?.flow.policy.perFiveMinutes??0,orders:bot?.orders.list()??[],commandPhones:await getCommandPhones(),
        caktoConfigured:caktoReady(),upgradeConfigured:caktoUpgradeReady(),
        whatsappDeliveryReady:bot?.state.state==='connected',emailDeliveryReady:Boolean(process.env.BREVO_API_KEY&&process.env.BREVO_SENDER_EMAIL),
        channelOwnerConfigured:/^[a-f0-9]{64}$/.test(process.env.FIGURARIA_CHANNEL_OWNER_WALLET_HASH||''),channelPublishing,channelPosts,delivery,health,
        sessionProtection:remoteAdminEnabled()&&Boolean(process.env.DATABASE_URL&&(process.env.LOCAL_WHATSAPP_ADMIN_SECRET||'').length>=32)});return true
    }
    if(req.method==='POST'){
      if(!sameOrigin(req)){json(res,403,{error:'Origem inválida.'});return true}
      if(req.headers['content-type']?.split(';')[0].trim()!=='application/json'){json(res,415,{error:'Envie dados em JSON.'});return true}
      const data=await readAdminJson(req)
      if(path==='/operator/api/logout'){
        sessions.delete(cookie)
        res.setHeader('Set-Cookie','figuraria_operator=; HttpOnly; SameSite=Strict; Path=/operator; Max-Age=0; Secure')
        json(res,200,{ok:true});return true
      }
      try{
        if(path==='/operator/api/free-credit/renew'){
          json(res,200,{ok:true,state:await renewGroupFreeTrial(data?.phone)});return true
        }
        if(path==='/operator/api/command-phones'){
          json(res,200,{ok:true,phones:await replaceCommandPhones(data?.phones)});return true
        }
        if(path==='/operator/api/cakto/vip-code'){
          const code=await getStore().createLifetimeCode()
          setWalletCookie(req,res,code)
          json(res,200,{ok:true,code});return true
        }
        if(path==='/operator/api/cakto/retry-delivery'){
          const retried=await getStore().retryFailedDeliveries()
          json(res,200,{ok:true,retried});return true
        }
        if(path==='/operator/api/cakto/simulate'){
          const contacts={phone:typeof data?.phone==='string'?data.phone:'',email:typeof data?.email==='string'?data.email:''}
          if(!contacts.phone&&!contacts.email)throw Error('Informe o telefone, o e-mail ou os dois para receber o código.')
          let result:{code:string,expiresAt:number|null}
          if(data?.plan==='vip_upgrade'){
            if(typeof data?.code!=='string')throw Error('Informe o código de um pacote simulado ativo para testar o upgrade.')
            result=await getStore().simulateUpgrade(data.code,contacts)
          }else if(data?.plan==='pack_10'||data?.plan==='pack_15'||data?.plan==='vip_lifetime')result=await getStore().simulatePurchase(data.plan,contacts)
          else throw Error('Escolha Pacote 10, Pacote 15 legado, VIP vitalício ou upgrade simulado.')
          setWalletCookie(req,res,result.code)
          json(res,200,{ok:true,simulated:true,...result});return true
        }
        const connectionRequest=path==='/operator/api/connect'||path==='/operator/api/disconnect'
        const bot=connectionRequest?selectConnectionSlot(data?.slot,getBot(),getGroupBot()):getBot()
        if(!bot){json(res,503,{error:'WhatsApp ainda não iniciou neste servidor.'});return true}
        if(path==='/operator/api/reply-delay'){
          await bot.setReplyDelay(data?.seconds)
          json(res,200,{ok:true,replyDelaySeconds:getAutomaticReplyDelayMs()/1000});return true
        }
        else if(path==='/operator/api/som-only')await bot.setSomOnly(data?.enabled)
        else if(path==='/operator/api/connect')await bot.connect(String(data?.phone||'').replace(/\D/g,''))
        else if(path==='/operator/api/disconnect')await bot.disconnect()
        else if(path==='/operator/api/settings'){
          if(typeof data?.paused!=='boolean'||typeof data?.archive!=='boolean')throw Error('Confira as opções do painel.')
          bot.configure(data.paused,data.archive)
          getGroupBot()?.configure(data.paused,data.archive)
        }else{json(res,404,{error:'Página não encontrada.'});return true}
        json(res,200,{ok:true})
      }catch(error){json(res,400,{error:error instanceof Error?error.message:'Solicitação recusada.'})}
      return true
    }
    json(res,405,{error:'Método inválido.'});return true
  }
}

function sameOrigin(req:IncomingMessage){
  try{return Boolean(req.headers.origin&&new URL(req.headers.origin).host===req.headers.host)}catch{return false}
}

async function readAdminJson(req:IncomingMessage){
  try{
    const chunks:Buffer[]=[];let size=0
    for await(const part of req){size+=part.length;if(size>4096)throw Error('body too large');chunks.push(Buffer.from(part))}
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  }catch{return null}
}

const remoteOperatorRoute=createRemoteOperatorRoute(localWhatsApp,()=>process.env.LOCAL_WHATSAPP_ADMIN_SECRET||'',undefined,listCommandPhones,groupWhatsApp)
export async function operatorRoute(req:IncomingMessage,res:ServerResponse,url:URL){
  if(process.env.LOCAL_WHATSAPP_REMOTE_ADMIN!=='true')return false
  return remoteOperatorRoute(req,res,url)
}



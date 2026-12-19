import {freeVipNotice} from './free-vip-notice.ts'
import {creditNotice} from './cakto.ts'
import { convertMedia, type MediaOutput } from './media.ts'
import { normalizeMessageContent,jidNormalizedUser } from 'baileys'

export type CommandMedia={bytes:Buffer,mime:string,kind:'image'|'video',size:number}
type StickerCommand='estatica'|'animada'|'som'
type GroupSomUse={phone:string,reservationId:string,paid?:boolean}
type Pending={command:Exclude<StickerCommand,'estatica'>,media:CommandMedia,expires:number,timer:ReturnType<typeof setTimeout>,groupUse?:GroupSomUse}
type RecentMedia={envelope:any,media:CommandMedia,expires:number}
type Dependencies={
  allowed(phone:string):Promise<boolean>
  download(message:any,media:CommandMedia):Promise<CommandMedia>
  send(jid:string,outputs:MediaOutput[],seconds:number):Promise<void>
  sendText(jid:string,text:string):Promise<void>
  report(error:unknown):void
  allowRepeatedOffer?(phone:string):boolean
  claimPromotion?(phone:string):Promise<boolean>
  convert?:typeof convertMedia
  reserveGroupSom(phone:string):Promise<{reservationId:string}|{reason:'used'|'busy'}>
  completeGroupSom(phone:string,reservationId:string):Promise<boolean>
  releaseGroupSom(phone:string,reservationId:string):Promise<void>
  hasPackage?(phone:string):Promise<boolean>
  reservePaid?(phone:string):Promise<string>
  finishPaid?(id:string,success:boolean):Promise<number|null>
}
const maxInput=16*1024*1024
// Accept common command prefixes and punctuation while keeping ordinary sentences inert.
export function stickerCommand(text:string):StickerCommand|'cancelar'|null{
  const normalized=text.trim().normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase()
  const match=/^(?:[.!/\\]+\s*|barra\s+)?(estatica|animada|som|cancelar)[.!?]?$/.exec(normalized)
  return match?match[1] as StickerCommand|'cancelar':null
}
export function stickerDuration(text:string):number|null{
  const match=/^(\d+)\s*(?:s|seg|segs|segundo|segundos)?\.?$/i.exec(text.trim())
  if(!match)return null
  const seconds=Number(match[1])
  return Number.isSafeInteger(seconds)?seconds:null
}

function contentOf(message:any){
  return normalizeMessageContent(message?.message)||{}
}
function messageText(message:any):string{
  const content=contentOf(message)
  return String(content.conversation||content.extendedTextMessage?.text||content.imageMessage?.caption||content.videoMessage?.caption||'').trim()
}
function descriptor(content:any):CommandMedia|null{
  const image=content?.imageMessage
  if(image)return {bytes:Buffer.alloc(0),mime:String(image.mimetype||'image/jpeg'),kind:'image',size:Number(image.fileLength?.toString?.()||image.fileLength)||0}
  const video=content?.videoMessage
  if(video)return {bytes:Buffer.alloc(0),mime:String(video.mimetype||'video/mp4'),kind:'video',size:Number(video.fileLength?.toString?.()||video.fileLength)||0}
  return null
}
function mediaReference(message:any,ownJids:string[]):{envelope:any,media:CommandMedia}|null{
  const content=contentOf(message),current=descriptor(content)
  if(current)return {envelope:message,media:current}
  const context=content.extendedTextMessage?.contextInfo||content.imageMessage?.contextInfo||content.videoMessage?.contextInfo
  if(!context?.quotedMessage)return null
  const quoted=context.quotedMessage
  const quotedContent=normalizeMessageContent(quoted)
  const media=descriptor(quotedContent)
  if(!media)return null
  const key={...message.key,id:context.stanzaId||'',participant:context.participant,
    fromMe:context.participant?ownJids.includes(jidNormalizedUser(context.participant)):
      Boolean(message.key.fromMe&&ownJids.includes(jidNormalizedUser(message.key.remoteJid||'')))}
  return {envelope:{key,message:quoted,messageTimestamp:message.messageTimestamp},media}
}
function safeError(error:unknown):string{
  const message=error instanceof Error?error.message:''
  if(message.includes('até 16 MiB'))return 'O vídeo/foto precisa ter até 16 MB. Envie um arquivo menor.'
  if(message.includes('formato')||message.includes('incompatível')||message.includes('imagem ou vídeo'))return 'Esse arquivo não é uma foto ou vídeo compatível. Tente enviar como MP4, JPG, PNG ou WebP.'
  if(message.includes('muito tempo')||message.includes('menor'))return message
  if(message.includes('faixa de áudio'))return 'Esse vídeo não tem faixa de áudio. Envie outro vídeo ou use .animada.'
  if(message.includes('exige um vídeo'))return message
  if(message.includes('pausada'))return 'A criação de figurinhas está pausada pelo operador. Tente novamente mais tarde.'
  if(message.includes('desconectada'))return 'O WhatsApp da Figuraria está desconectado. Tente novamente mais tarde.'
  if(message.includes('tamanho permitido'))return 'Não consegui ajustar a figurinha aos limites do WhatsApp. Tente um trecho mais curto.'
  if(message.includes('fila de criação'))return message
  if(message.includes('créditos')||message.includes('crédito')||message.includes('plano'))return message
  return 'Não consegui criar ou enviar a figurinha. Tente novamente com outro arquivo.'
}

function isOwnAccountMessage(message:any,phone:string,ownJids:string[]){
  if(message?.key?.fromMe)return true
  const own=new Set(ownJids.filter(Boolean).map(jid=>jidNormalizedUser(jid)))
  const senders=[message?.key?.remoteJid,message?.key?.remoteJidAlt].filter((jid):jid is string=>typeof jid==='string'&&Boolean(jid))
  if(senders.some(jid=>own.has(jidNormalizedUser(jid))))return true
  return [...own].some(jid=>jid.endsWith('@s.whatsapp.net')&&jid.split('@')[0].split(':')[0]===phone)
}

export function stickerCommandAuthorJids(message:any,self:string[]):[string,string]{
  return message?.key?.fromMe?[self[0]||'',self[1]||'']:[message?.key?.remoteJid||'',message?.key?.remoteJidAlt||'']
}

// Only live own-device messages are commands; reconnect history must not execute.
export function liveStickerCommandEvent(message:any,eventType:string,connectedAt:number,now=Date.now()){
  if(!message?.key?.fromMe)return eventType==='notify'
  if(eventType!=='notify'&&eventType!=='append')return false
  const raw=message.messageTimestamp
  const seconds=typeof raw==='number'||typeof raw==='string'?Number(raw):typeof raw?.toNumber==='function'?Number(raw.toNumber()):NaN
  const sentAt=seconds*1000
  return Number.isFinite(sentAt)&&sentAt>=connectedAt-5000&&sentAt<=now+300_000
}

export function liveNewsletterStickerCommandEvent(message:any,eventType:string,connectedAt:number,now=Date.now()){
  if(!message?.key?.remoteJid?.endsWith('@newsletter'))return false
  if(eventType!=='notify'&&eventType!=='append')return false
  const raw=message.messageTimestamp
  const seconds=typeof raw==='number'||typeof raw==='string'?Number(raw):typeof raw?.toNumber==='function'?Number(raw.toNumber()):NaN
  const sentAt=seconds*1000
  return Number.isFinite(sentAt)&&sentAt>=connectedAt-5000&&sentAt<=now+300_000
}

export class WhatsAppStickerCommands{
  private pending=new Map<string,Pending>()
  private recentMedia=new Map<string,RecentMedia>()
  private processed=new Map<string,number>()
  private outgoing=new Map<string,number>()
  private running=false
  private waiting:{priority:boolean,run:()=>Promise<void>,resolve:()=>void}[]=[]
  private priorityStreak=0
  private queuedByPhone=new Map<string,number>()
  private queuedBytes=0
  private dependencies:Dependencies
  constructor(dependencies:Dependencies){this.dependencies=dependencies}
  trackOutgoing(messageId:string){
    const cutoff=Date.now()-300_000
    for(const [id,time] of this.outgoing)if(time<cutoff)this.outgoing.delete(id)
    if(this.outgoing.size>=2000)this.outgoing.delete(this.outgoing.keys().next().value!)
    this.outgoing.set(messageId,Date.now())
  }
  isOutgoing(messageId:string){return this.outgoing.has(messageId)}
  hasMedia(message:any,jid:string,live:boolean,allowNewsletter=false,allowGroupSom=false){
    const privateChat=jid.endsWith('@s.whatsapp.net')||jid.endsWith('@lid')
    const ownChannel=allowNewsletter&&jid.endsWith('@newsletter')
    const groupSomChat=allowGroupSom&&jid.endsWith('@g.us')
    const media=descriptor(contentOf(message))
    return live&&(privateChat||ownChannel||groupSomChat)&&Boolean(media)
  }
  async rememberMedia(message:any,jid:string,phone:string,live:boolean,ownJids:string[],allowNewsletter=false,allowGroupSom=false){
    const trustedNewsletterAdmin=allowNewsletter&&jid.endsWith('@newsletter')
    const groupSomChat=allowGroupSom&&jid.endsWith('@g.us')
    if(!this.hasMedia(message,jid,live,allowNewsletter,groupSomChat)||!phone&&!trustedNewsletterAdmin)return false
    const media=descriptor(contentOf(message))!
    if(media.size>maxInput)return false
    const key=jid+'\0'+(trustedNewsletterAdmin?'channel-admin':phone),now=Date.now()
    for(const [entry,value] of this.recentMedia)if(value.expires<=now)this.recentMedia.delete(entry)
    if(this.recentMedia.size>=50&&!this.recentMedia.has(key))this.recentMedia.delete(this.recentMedia.keys().next().value!)
    this.recentMedia.set(key,{envelope:message,media,expires:now+120_000})
    return true
  }
  shouldInspect(message:any,jid:string,live:boolean,allowNewsletter=false,allowGroupSom=false,phone=''){
    const privateChat=jid.endsWith('@s.whatsapp.net')||jid.endsWith('@lid')
    const ownChannel=allowNewsletter&&jid.endsWith('@newsletter')
    const groupSomChat=allowGroupSom&&jid.endsWith('@g.us')
    if(!live||!privateChat&&!ownChannel&&!groupSomChat)return false
    if(this.isOutgoing(String(message?.key?.id||'')))return false
    const text=messageText(message),command=stickerCommand(text)
    const pending=groupSomChat
      ?this.pending.has(jid+'\0'+phone)
      :[...this.pending.keys()].some(key=>key.startsWith(jid+'\0'))
    if(groupSomChat&&!command&&!pending)return false
    // In our own conversations, ordinary sent text is never an answer from a customer.
    if(message?.key?.fromMe&&!command&&stickerDuration(text)===null)return false
    return Boolean(command||pending)
  }
  async handle(message:any,jid:string,phone:string,live:boolean,ownJids:string[],allowNewsletter=false,allowGroupSom=false):Promise<boolean>{
    const trustedNewsletterAdmin=allowNewsletter&&jid.endsWith('@newsletter')
    const groupSomChat=allowGroupSom&&jid.endsWith('@g.us')
    if(!this.shouldInspect(message,jid,live,allowNewsletter,groupSomChat,phone)||!phone&&!trustedNewsletterAdmin)return false
    const text=messageText(message),match=stickerCommand(text)
    const key=jid+'\0'+(trustedNewsletterAdmin?'channel-admin':phone),pending=this.pending.get(key)
    if(!match&&!pending)return false
    const ownAccount=!groupSomChat&&!trustedNewsletterAdmin&&isOwnAccountMessage(message,phone,ownJids)
    const unlimited=trustedNewsletterAdmin||await this.dependencies.allowed(phone)
    const paidPackage=!unlimited&&Boolean(await this.dependencies.hasPackage?.(phone))
    const allowedNumber=unlimited||ownAccount||paidPackage
    const messageId=String(message?.key?.id||'')
    if(messageId&&this.processed.has(messageId))return true
    if(messageId){
      if(this.processed.size>2000){const cutoff=Date.now()-120_000;for(const [id,time] of this.processed)if(time<cutoff)this.processed.delete(id)}
      this.processed.set(messageId,Date.now())
    }
    if(pending&&Date.now()>=pending.expires){
      clearTimeout(pending.timer);this.pending.delete(key)
      await this.releaseGroupSomUse(pending.groupUse)
    }
    const active=this.pending.get(key)
    if(active&&match==='cancelar'){
      clearTimeout(active.timer);this.pending.delete(key)
      await this.releaseGroupSomUse(active.groupUse)
      await this.safeText(jid,'Pedido cancelado. A criação gratuita não foi consumida.');return true
    }
    if(active&&!match){
      const duration=stickerDuration(text)??0
      const validDuration=duration>=1&&duration<=20
      let maxDuration=10
      if(validDuration&&duration>10&&allowedNumber&&!trustedNewsletterAdmin){
        try{
          if(paidPackage||!ownAccount||await this.dependencies.allowed(phone))maxDuration=20
        }catch(error){
          this.dependencies.report(error)
          await this.safeText(jid,'Não consegui confirmar seu acesso agora. Tente novamente em instantes.');return true
        }
      }
      if(!validDuration||duration>maxDuration){
        await this.safeText(jid,`Digite um número inteiro de 1 a ${maxDuration} segundos. Para cancelar, envie .cancelar.`);return true
      }
      if(this.pending.get(key)!==active)return true
      clearTimeout(active.timer);this.pending.delete(key)
      // A number can become unlimited while its free request is waiting for a duration.
      const becameUnlimited=allowedNumber&&!paidPackage
      if(becameUnlimited)await this.releaseGroupSomUse(active.groupUse)
      await this.execute(jid,active.command,active.media,duration,becameUnlimited?undefined:active.groupUse,maxDuration,allowedNumber,phone)
      return true
    }
    if(!match)return false
    const command=match
    if(command==='cancelar')return false
    let reference=mediaReference(message,ownJids)
    if(!reference){
      const cached=this.recentMedia.get(key)
      if(cached&&cached.expires>Date.now()){this.recentMedia.delete(key);reference={envelope:cached.envelope,media:{...cached.media}}}
      else if(cached)this.recentMedia.delete(key)
    }
    if(!reference){
      const location=groupSomChat?'neste grupo':'nesta conversa'
      const media=command==='estatica'?'a foto ou o vídeo':'o vídeo'
      await this.safeText(jid,`Envie ${media} com .${command} na legenda, responda à mídia ou envie .${command} logo depois ${location}.`);return true
    }
    let groupUse:GroupSomUse|undefined
    try{
      const selected=command as StickerCommand
      if(selected==='som'&&reference.media.kind!=='video')throw Error('O comando .som exige um vídeo com áudio.')
      if(selected==='animada'&&reference.media.kind!=='video')throw Error('O comando .animada exige um vídeo.')
      if(reference.media.mime.toLowerCase().includes('webp'))reference.media.mime='image/webp'
      if(reference.media.size>maxInput)throw Error('O vídeo/foto precisa ter até 16 MiB.')
      if(paidPackage){
        if(!this.dependencies.reservePaid)throw Error('Não consegui consultar seu pacote agora.')
        try{groupUse={phone,reservationId:await this.dependencies.reservePaid(phone),paid:true}}
        catch{await this.safeText(jid,'Seu pacote está sem créditos disponíveis ou há uma criação em andamento. Confira seu saldo no site da Figuraria.');return true}
      }else if(!allowedNumber){
        let reservation:{reservationId:string}|{reason:'used'|'busy'}
        try{reservation=await this.dependencies.reserveGroupSom(phone)}
        catch(error){
          this.dependencies.report(error)
          await this.safeText(jid,'Não consegui consultar o uso gratuito agora. Tente novamente em instantes.');return true
        }
        if('reason'in reservation){
          if(reservation.reason==='used'){
            if(this.dependencies.allowRepeatedOffer?.(phone)===false)return true
            if(this.dependencies.claimPromotion&&!await this.dependencies.claimPromotion(phone))return true
            const notice=freeVipNotice()
            await this.safeText(jid,notice);return true
          }
          await this.safeText(jid,'Já existe uma criação grátis em andamento para este número. Aguarde ou envie .cancelar.');return true
        }
        groupUse={phone,reservationId:reservation.reservationId}
      }
      const media=await this.dependencies.download(reference.envelope,reference.media)
      if(!media.bytes.length)throw Error('Arquivo vazio.')
      if(media.bytes.length>maxInput)throw Error('O vídeo/foto precisa ter até 16 MiB.')
      const pendingBytes=[...this.pending.values()].reduce((total,item)=>total+item.media.bytes.length,0)
      if(this.queuedBytes+pendingBytes+media.bytes.length>48*1024*1024)throw Error('A fila de criação está cheia. Tente novamente em alguns instantes.')
      if(selected==='estatica'){
        await this.execute(jid,selected,media,1,groupUse,10,allowedNumber,phone);return true
      }
      if(this.pending.size>=8&&!this.pending.has(key))throw Error('Há muitas edições aguardando resposta. Tente novamente em alguns minutos.')
      const pending:Pending={command:selected,media,groupUse,expires:Date.now()+120_000,timer:setTimeout(()=>{
        if(this.pending.get(key)===pending){
          this.pending.delete(key)
          void this.releaseGroupSomUse(pending.groupUse)
        }
      },120_000)}
      pending.timer.unref?.()
      const previous=this.pending.get(key)
      if(previous){clearTimeout(previous.timer);await this.releaseGroupSomUse(previous.groupUse)}
      this.pending.set(key,pending)
      const freeNote=groupUse&&!groupUse.paid?' 🎁 Este é o único uso grátis no bot para este número, compartilhado entre os três formatos no privado e em grupos.\n👑 O VIP vitalício permite criar figurinhas com áudio de até 20 segundos.':''
      const limit=allowedNumber&&!trustedNewsletterAdmin&&(paidPackage||!ownAccount||await this.dependencies.allowed(phone))?20:10
      await this.safeText(jid,`Digite um tempo de 1 a ${limit} segundos para cortar o vídeo. Vou usar o trecho a partir do início. Envie .cancelar para desistir.${freeNote}`)
      return true
    }catch(error){
      await this.releaseGroupSomUse(groupUse)
      this.dependencies.report(error)
      await this.safeText(jid,safeError(error));return true
    }
  }
  private async releaseGroupSomUse(use?:GroupSomUse){
    if(!use)return
    try{
      if(use.paid)await this.dependencies.finishPaid?.(use.reservationId,false)
      else await this.dependencies.releaseGroupSom(use.phone,use.reservationId)
    }
    catch(error){this.dependencies.report(error)}
  }
  private async execute(jid:string,command:StickerCommand,media:CommandMedia,seconds:number,groupUse?:GroupSomUse,maxDuration=10,priority=false,phone=''){
    // Leave room for subscribers even when the free queue is full.
    const limit=priority?24:18
    const count=this.queuedByPhone.get(phone)||0
    if(count>=(priority?2:1)||this.waiting.length>=limit){
      await this.releaseGroupSomUse(groupUse)
      await this.safeText(jid,'A fila de criação está cheia. Tente novamente em alguns instantes.')
      return
    }
    this.queuedByPhone.set(phone,count+1)
    this.queuedBytes+=media.bytes.length
    const position=this.waiting.length+1
    const completion=new Promise<void>(resolve=>{
      this.waiting.push({priority,resolve:()=>{
        this.queuedBytes-=media.bytes.length
        const remaining=(this.queuedByPhone.get(phone)||1)-1
        if(remaining)this.queuedByPhone.set(phone,remaining)
        else this.queuedByPhone.delete(phone)
        resolve()
      },run:async()=>{
        const created=await this.create(jid,command,media,seconds,maxDuration)
          if(groupUse){
            if(created){
              try{
                if(groupUse.paid){
                  const remaining=await this.dependencies.finishPaid?.(groupUse.reservationId,true)
                  if(typeof remaining==='number')await this.safeText(jid,creditNotice(remaining))
                  return
                }
                const used=await this.dependencies.completeGroupSom(groupUse.phone,groupUse.reservationId)
                if(used){
                  if(!this.dependencies.claimPromotion||await this.dependencies.claimPromotion(groupUse.phone))
                    await this.safeText(jid,freeVipNotice(true))
                }
                else await this.safeText(jid,'A figurinha foi enviada, mas não consegui confirmar o uso grátis. Avise o operador para evitar uma repetição.')
              }catch(error){
                this.dependencies.report(error)
                await this.safeText(jid,'A figurinha foi enviada, mas não consegui confirmar o uso grátis. Avise o operador para evitar uma repetição.')
              }
            }else await this.releaseGroupSomUse(groupUse)
          }
    
      }})
    })
    if(this.running)await this.safeText(jid,`⏳ Sua criação entrou na fila. Posição aproximada ${position}.${priority?' ⭐ Prioridade ativa.':''}`)
    void this.processQueue()
    await completion
  }
  private async processQueue(){
    if(this.running)return
    this.running=true
    try{
      while(this.waiting.length){
        const priorityIndex=this.waiting.findIndex(job=>job.priority)
        const regularIndex=this.waiting.findIndex(job=>!job.priority)
        const usePriority=priorityIndex>=0&&(regularIndex<0||this.priorityStreak<3)
        const index=usePriority?priorityIndex:regularIndex
        const [job]=this.waiting.splice(index,1)
        this.priorityStreak=usePriority?this.priorityStreak+1:0
        try{await job.run()}catch(error){this.dependencies.report(error)}
        finally{job.resolve()}
      }
    }finally{this.running=false}
  }
  private async create(jid:string,command:StickerCommand,media:CommandMedia,seconds:number,maxDuration:number):Promise<boolean>{
    try{
      const label=command==='som'?'figurinha com som':command==='animada'?'figurinha animada':'figurinha estática'
      await this.safeText(jid, `👻 *FIGURARIA · 𝙂𝙝𝙤𝙨𝙩 𝘽𝙤𝙩* ✨\n\n⏳ _Produzindo sua ${label}..._\n🎨 Ajustando o recorte e preparando o arquivo.\n💚 Já te envio!`)
      const audioMode=command==='som'?'separate':'silent'
      const staticMode=command==='estatica'?'static':'source'
      const maxDurationSeconds=command==='estatica'?1:maxDuration
      const singleLongSound=command==='som'&&seconds>10&&!jid.endsWith('@newsletter')
      const outputs=await (this.dependencies.convert||convertMedia)(media.bytes,media.mime,audioMode,staticMode,'contain',undefined,0,seconds,
        {maxDurationSeconds,fast:command!=='estatica',singleLongSound})
      if(!outputs.some(output=>output.type==='sticker'))throw Error('Não foi possível produzir a figurinha.')
      if(command==='som'&&!outputs.some(output=>output.type==='audio'))throw Error('O vídeo não tem faixa de áudio. Use .animada ou envie outro vídeo.')
      await this.dependencies.send(jid,outputs,seconds)
      return true
    }catch(error){
      this.dependencies.report(error)
      await this.safeText(jid,safeError(error))
      return false
    }
  }
  private async safeText(jid:string,text:string){try{await this.dependencies.sendText(jid,text)}catch(error){this.dependencies.report(error)}}
}


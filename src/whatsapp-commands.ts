import {creditNotice} from './cakto.ts'
import { convertMedia, type MediaOutput } from './media.ts'
import { normalizeMessageContent,jidNormalizedUser } from 'baileys'

export type CommandMedia={bytes:Buffer,mime:string,kind:'image'|'video',size:number,duration?:number}
type StickerCommand='estatica'|'animada'|'som'
type ParsedStickerCommand=StickerCommand|'catalogo'|'cancelar'
const catalogOwnerPhone='5584921769767'
type GroupSomUse={phone:string,reservationId:string,paid?:boolean}
type Pending={command:Exclude<StickerCommand,'estatica'>,reference:Pick<RecentMedia,'envelope'|'media'>,expires:number,timer:ReturnType<typeof setTimeout>,groupUse?:GroupSomUse}
type RecentMedia={envelope:any,media:CommandMedia,expires:number}
type Dependencies={
  allowed(phone:string):Promise<boolean>
  somOnly?():boolean
  download(message:any,media:CommandMedia):Promise<CommandMedia>
  send(jid:string,outputs:MediaOutput[],seconds:number):Promise<void>
  sendText(jid:string,text:string,commandReply?:boolean):Promise<void>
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
  publishCatalog?(outputs:MediaOutput[],seconds:number):Promise<string>
  getCatalogSticker?(code:string):Promise<{outputs:MediaOutput[],seconds:number}|null>
}
const maxInput=16*1024*1024
const vipDurationHint='\n\n✅ *Até 10 segundos* é a opção mais segura para enviar.\n⚠️ *De 11 a 20 segundos*, o envio pode depender do tamanho do vídeo e do aparelho. Acima de 20 segundos, o bot não aceita.'
// Accept common command prefixes and punctuation while keeping ordinary sentences inert.
export function stickerCommand(text:string):ParsedStickerCommand|null{
  const normalized=text.trim().normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase()
  const match=/^(?:[.!/\\]+\s*|barra\s+)?(estatica|animada|som|catalogo|cancelar)[.!?]?$/.exec(normalized)
  return match?match[1] as ParsedStickerCommand:null
}
export function catalogStickerCode(text:string):string|null{
  const match=/^(?:[.!/\\]+\s*|barra\s+)?catalogo\s+(FIG-[A-F0-9]{6})[.!?]?$/i.exec(text.trim())
  return match?.[1]?.toUpperCase()||null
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
  if(video){
    const duration=Number(video.seconds)
    return {bytes:Buffer.alloc(0),mime:String(video.mimetype||'video/mp4'),kind:'video',
      size:Number(video.fileLength?.toString?.()||video.fileLength)||0,
      ...(Number.isFinite(duration)&&duration>0?{duration}:{})}
  }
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

export function livePrivateSomEvent(message:any,eventType:string,connectedAt:number,now=Date.now()){
  const raw=message?.messageTimestamp
  const seconds=typeof raw?.toNumber==='function'?Number(raw.toNumber()):Number(raw)
  const sentAt=seconds*1000
  if(!Number.isFinite(sentAt)||sentAt>now+300_000)return false
  if(eventType==='notify')return sentAt>=connectedAt-5000
  if(eventType!=='append'||sentAt<Math.max(connectedAt,now-15_000))return false
  const text=messageText(message)
  const command=stickerCommand(text)
  return command==='som'||command==='cancelar'||stickerDuration(text)!==null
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
  private catalogCandidate?:{outputs:MediaOutput[],seconds:number,expires:number}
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
    const text=messageText(message)
    let command=stickerCommand(text)
    if(command==='catalogo'&&!privateChat)command=null
    const catalogCode=privateChat?catalogStickerCode(text):null
    const pending=groupSomChat
      ?this.pending.has(jid+'\0'+phone)
      :[...this.pending.keys()].some(key=>key.startsWith(jid+'\0'))
    if(groupSomChat&&!command&&!pending)return false
    // In our own conversations, ordinary sent text is never an answer from a customer.
    if(message?.key?.fromMe&&!command&&stickerDuration(text)===null)return false
    return Boolean(command||catalogCode||pending)
  }
  async handle(message:any,jid:string,phone:string,live:boolean,ownJids:string[],allowNewsletter=false,allowGroupSom=false):Promise<boolean>{
    const trustedNewsletterAdmin=allowNewsletter&&jid.endsWith('@newsletter')
    const groupSomChat=allowGroupSom&&jid.endsWith('@g.us')
    const ownAccount=!groupSomChat&&!trustedNewsletterAdmin&&isOwnAccountMessage(message,phone,ownJids)
    if(!this.shouldInspect(message,jid,live,allowNewsletter,groupSomChat,phone))return false
    const text=messageText(message),privateChat=jid.endsWith('@s.whatsapp.net')||jid.endsWith('@lid')
    if(!phone&&!trustedNewsletterAdmin&&!ownAccount){
      if(privateChat&&stickerCommand(text)==='som'){
        console.warn('[som] Número do remetente não resolvido.')
        await this.safeText(jid,'Não consegui confirmar seu número no WhatsApp. Tente reenviar o vídeo com .som na legenda em instantes.',true)
        return true
      }
      return false
    }
    let match=stickerCommand(text)
    if(match==='catalogo'&&!privateChat)match=null
    const catalogCode=privateChat?catalogStickerCode(text):null
    const key=jid+'\0'+(trustedNewsletterAdmin?'channel-admin':phone),pending=this.pending.get(key)
    if(!match&&!catalogCode&&!pending)return false
    const catalogOwner=phone===catalogOwnerPhone
    const messageId=String(message?.key?.id||'')
    if(messageId&&this.processed.has(messageId))return true
    if(messageId){
      if(this.processed.size>2000){const cutoff=Date.now()-120_000;for(const [id,time] of this.processed)if(time<cutoff)this.processed.delete(id)}
      this.processed.set(messageId,Date.now())
    }
    if(match==='catalogo'){
      if(!catalogOwner){await this.safeText(jid,'Para resgatar uma figurinha do catálogo, envie .catalogo seguido do código recebido no site.');return true}
      const candidate=this.catalogCandidate
      if(!candidate||candidate.expires<Date.now()){
        this.catalogCandidate=undefined
        await this.safeText(jid,'Envie um vídeo com .som, escolha o tempo e, depois que a figurinha chegar, envie .catalogo para publicar.')
        return true
      }
      if(!this.dependencies.publishCatalog){await this.safeText(jid,'A publicação do catálogo está temporariamente indisponível.');return true}
      try{
        const code=await this.dependencies.publishCatalog(candidate.outputs,candidate.seconds)
        this.catalogCandidate=undefined
        await this.safeText(jid,`✅ Figurinha adicionada ao catálogo do site. Código de resgate: *${code}*\nNo site, ela aparecerá com as opções VIP vitalício e Pacote 10.`)
      }catch(error){
        this.dependencies.report(error)
        await this.safeText(jid,'Não consegui publicar a figurinha no catálogo. Tente .catalogo novamente.')
      }
      return true
    }
    if(catalogCode){await this.redeemCatalogSticker(jid,phone,catalogCode);return true}
    const unlimited=ownAccount||trustedNewsletterAdmin||catalogOwner||await this.dependencies.allowed(phone)
    const paidPackage=!unlimited&&Boolean(await this.dependencies.hasPackage?.(phone))
    const allowedNumber=unlimited||paidPackage
    // Preserve the existing quiet behavior for ordinary commands from unpaid numbers.
    if(!allowedNumber)return true
    if(pending&&Date.now()>=pending.expires){
      clearTimeout(pending.timer);this.pending.delete(key)
      await this.releaseGroupSomUse(pending.groupUse)
    }
    const active=this.pending.get(key)
    if(active&&match==='cancelar'){
      clearTimeout(active.timer);this.pending.delete(key)
      await this.releaseGroupSomUse(active.groupUse)
      await this.safeText(jid,'Pedido cancelado. Nenhum crédito foi consumido.',active.command==='som');return true
    }
    if(active&&!match){
      const duration=stickerDuration(text)??0
      const validDuration=duration>=1&&duration<=20
      let maxDuration=10
      if((duration>10||!validDuration)&&allowedNumber&&!trustedNewsletterAdmin){
        try{
          if(paidPackage||!ownAccount||await this.dependencies.allowed(phone))maxDuration=20
        }catch(error){
          this.dependencies.report(error)
          await this.safeText(jid,'Não consegui confirmar seu acesso agora. Tente novamente em instantes.');return true
        }
      }
      if(!validDuration||duration>maxDuration){
        await this.safeText(jid,`Digite um número inteiro de 1 a ${maxDuration} segundos. Para cancelar, envie .cancelar.${unlimited&&maxDuration===20?vipDurationHint:''}`,true);return true
      }
      if(this.pending.get(key)!==active)return true
      clearTimeout(active.timer);this.pending.delete(key)
      // Clamp the requested clip to WhatsApp's duration metadata when the source is shorter.
      const sourceDuration=active.reference.media.duration
      const clipDuration=sourceDuration&&sourceDuration>0?Math.min(duration,sourceDuration):duration
      // A number can become unlimited while its free request is waiting for a duration.
      const becameUnlimited=allowedNumber&&!paidPackage
      if(becameUnlimited)await this.releaseGroupSomUse(active.groupUse)
      await this.downloadAndExecute(jid,active.command,active.reference,clipDuration,becameUnlimited?undefined:active.groupUse,maxDuration,allowedNumber,phone)
      return true
    }
    if(!match)return false
    const command=match
    if(command==='cancelar')return false
    if(command==='som'&&catalogOwner)this.catalogCandidate=undefined
    let reference=mediaReference(message,ownJids)
    if(!reference){
      const cached=this.recentMedia.get(key)
      if(cached&&cached.expires>Date.now()){this.recentMedia.delete(key);reference={envelope:cached.envelope,media:{...cached.media}}}
      else if(cached)this.recentMedia.delete(key)
    }
    if(!reference){
      const location=groupSomChat?'neste grupo':'nesta conversa'
      const media=command==='estatica'?'a foto ou o vídeo':'o vídeo'
      await this.safeText(jid,`Envie ${media} com .${command} na legenda, responda à mídia ou envie .${command} logo depois ${location}.`,command==='som');return true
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
      }
      if(selected==='estatica'){
        await this.downloadAndExecute(jid,selected,reference,1,groupUse,10,allowedNumber,phone);return true
      }
      if(this.pending.size>=8&&!this.pending.has(key))throw Error('Há muitas edições aguardando resposta. Tente novamente em alguns minutos.')
      const pending:Pending={command:selected,reference,groupUse,expires:Date.now()+120_000,timer:setTimeout(()=>{
        if(this.pending.get(key)===pending){
          this.pending.delete(key)
          void this.releaseGroupSomUse(pending.groupUse)
        }
      },120_000)}
      pending.timer.unref?.()
      const previous=this.pending.get(key)
      if(previous){clearTimeout(previous.timer);await this.releaseGroupSomUse(previous.groupUse)}
      this.pending.set(key,pending)
      let limit=trustedNewsletterAdmin?10:20
      if(ownAccount&&(!phone||!await this.dependencies.allowed(phone).catch(error=>{
        this.dependencies.report(error)
        return false
      })))limit=10
      await this.safeText(jid,`Digite um tempo de 1 a ${limit} segundos para cortar o vídeo. Vou usar o trecho a partir do início. Envie .cancelar para desistir.${unlimited&&limit===20?vipDurationHint:''}`,true)
      return true
    }catch(error){
      await this.releaseGroupSomUse(groupUse)
      this.dependencies.report(error)
      await this.safeText(jid,safeError(error),command==='som');return true
    }
  }
  private async downloadAndExecute(jid:string,command:StickerCommand,reference:Pending['reference'],seconds:number,groupUse:GroupSomUse|undefined,maxDuration:number,priority:boolean,phone:string){
    let media:CommandMedia
    try{
      media=await this.dependencies.download(reference.envelope,reference.media)
      if(!media.bytes.length)throw Error('Arquivo vazio.')
      if(media.bytes.length>maxInput)throw Error('O vídeo/foto precisa ter até 16 MiB.')
      if(this.queuedBytes+media.bytes.length>48*1024*1024)throw Error('A fila de criação está cheia. Tente novamente em alguns instantes.')
    }catch(error){
      await this.releaseGroupSomUse(groupUse)
      this.dependencies.report(error)
      await this.safeText(jid,safeError(error),command==='som')
      return
    }
    await this.execute(jid,command,media,seconds,groupUse,maxDuration,priority,phone)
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
        if(created&&command==='som'&&phone===catalogOwnerPhone){
          this.catalogCandidate={outputs:created,seconds,expires:Date.now()+30*60_000}
          await this.safeText(jid,'✅ Figurinha pronta. Envie .catalogo para publicar no catálogo do site.')
        }
        if(groupUse){
            if(created){
              try{
                if(groupUse.paid){
                  const remaining=await this.dependencies.finishPaid?.(groupUse.reservationId,true)
                  if(typeof remaining==='number')await this.safeText(jid,creditNotice(remaining))
                  return
                }
              }catch(error){
                this.dependencies.report(error)
                await this.safeText(jid,'A figurinha foi enviada, mas não consegui confirmar o uso grátis. Avise o operador para evitar uma repetição.')
              }
            }else await this.releaseGroupSomUse(groupUse)
          }
    
      }})
    })
    if(this.running)await this.safeText(jid,`⏳ Sua criação entrou na fila. Posição aproximada ${position}.${priority?' ⭐ Prioridade ativa.':''}`,command==='som')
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
  private async redeemCatalogSticker(jid:string,phone:string,code:string){
    let reservation:string|undefined
    try{
      if(!this.dependencies.getCatalogSticker){await this.safeText(jid,'O catálogo está temporariamente indisponível.');return}
      const item=await this.dependencies.getCatalogSticker(code)
      if(!item){await this.safeText(jid,'Esse código de figurinha do catálogo não existe mais. Confira o código no site.');return}
      const entitled=phone===catalogOwnerPhone||await this.dependencies.allowed(phone)
      const packageActive=!entitled&&Boolean(await this.dependencies.hasPackage?.(phone))
      if(!entitled&&!packageActive){
        await this.safeText(jid,'Para resgatar esta figurinha, ative o VIP vitalício ou tenha créditos do Pacote 10 no número deste WhatsApp.')
        return
      }
      if(packageActive){
        if(!this.dependencies.reservePaid)throw Error('Não consegui consultar seu pacote agora.')
        reservation=await this.dependencies.reservePaid(phone)
      }
      await this.dependencies.send(jid,item.outputs,item.seconds)
      if(reservation){
        const completed=await this.dependencies.finishPaid?.(reservation,true)
        reservation=undefined
        const balance=typeof completed==='number'?creditNotice(completed):''
        await this.safeText(jid,`✅ Figurinha do catálogo enviada. ${balance}`.trim())
      }else await this.safeText(jid,'✅ Figurinha do catálogo enviada no privado.')
    }catch(error){
      if(reservation)try{await this.dependencies.finishPaid?.(reservation,false)}catch(releaseError){this.dependencies.report(releaseError)}
      this.dependencies.report(error)
      await this.safeText(jid,error instanceof Error&&/créditos|pacote|número do WhatsApp/i.test(error.message)?error.message:'Não consegui enviar essa figurinha agora. Tente novamente em instantes.')
    }
  }
  private async create(jid:string,command:StickerCommand,media:CommandMedia,seconds:number,maxDuration:number):Promise<MediaOutput[]|null>{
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
      return outputs
    }catch(error){
      this.dependencies.report(error)
      await this.safeText(jid,safeError(error),command==='som')
      return null
    }
  }
  private async safeText(jid:string,text:string,commandReply=false){
    try{await this.dependencies.sendText(jid,text,commandReply)}catch(error){this.dependencies.report(error)}
  }
}


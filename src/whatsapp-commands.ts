import { convertMedia, type MediaOutput } from './media.ts'
import { normalizeMessageContent } from 'baileys'

export type CommandMedia={bytes:Buffer,mime:string,kind:'image'|'video',size:number}
export type CommandCredit={kind:'trial',id:string,phoneHash:string}|{kind:'paid',id:string}
type StickerCommand='estatica'|'animada'|'som'
type Pending={command:Exclude<StickerCommand,'estatica'>,media:CommandMedia,expires:number,timer:ReturnType<typeof setTimeout>}
type Dependencies={
  allowed(phone:string):Promise<boolean>
  download(message:any,media:CommandMedia):Promise<CommandMedia>
  reserve(phone:string):Promise<CommandCredit>
  finish(credit:CommandCredit,success:boolean):Promise<void>
  send(jid:string,outputs:MediaOutput[],seconds:number):Promise<void>
  sendText(jid:string,text:string):Promise<void>
  report(error:unknown):void
}
const maxInput=16*1024*1024
const commandPattern=/^\.(estatica|animada|som|cancelar)(?:\s|$)/i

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
    fromMe:Boolean(context.participant&&ownJids.includes(context.participant))}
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
  if(message.includes('créditos')||message.includes('crédito')||message.includes('plano'))return message
  return 'Não consegui criar ou enviar a figurinha. Tente novamente com outro arquivo.'
}

export class WhatsAppStickerCommands{
  private pending=new Map<string,Pending>()
  private processed=new Map<string,number>()
  private inFlight=0
  private dependencies:Dependencies
  constructor(dependencies:Dependencies){this.dependencies=dependencies}
  shouldInspect(message:any,jid:string,live:boolean){
    return live&&(commandPattern.test(messageText(message))||[...this.pending.keys()].some(key=>key.startsWith(jid+'\0')))
  }
  async handle(message:any,jid:string,phone:string,live:boolean,ownJids:string[]):Promise<boolean>{
    if(!live||!phone||!jid.endsWith('@s.whatsapp.net')&&!jid.endsWith('@lid'))return false
    const text=messageText(message),match=commandPattern.exec(text)
    const key=jid+'\0'+phone,pending=this.pending.get(key)
    if(!match&&!pending)return false
    if(!await this.dependencies.allowed(phone))return false
    const messageId=String(message?.key?.id||'')
    if(messageId&&this.processed.has(messageId))return true
    if(messageId){
      if(this.processed.size>2000){const cutoff=Date.now()-120_000;for(const [id,time] of this.processed)if(time<cutoff)this.processed.delete(id)}
      this.processed.set(messageId,Date.now())
    }
    if(pending&&Date.now()>=pending.expires)this.pending.delete(key)
    const active=this.pending.get(key)
    if(active&&match?.[1]?.toLowerCase()==='cancelar'){
      clearTimeout(active.timer);this.pending.delete(key);await this.safeText(jid,'Pedido cancelado. Nenhum crédito foi usado.');return true
    }
    if(active&&!match){
      const duration=Number(text)
      const max=active.command==='som'?10:15
      if(!/^\d+$/.test(text)||!Number.isInteger(duration)||duration<1||duration>max){
        await this.safeText(jid,`Digite um número inteiro de 1 a ${max} segundos. Para cancelar, envie .cancelar.`);return true
      }
      clearTimeout(active.timer);this.pending.delete(key)
      await this.execute(jid,phone,active.command,active.media,duration)
      return true
    }
    if(!match)return false
    const command=match[1].toLowerCase()
    if(command==='cancelar')return false
    const reference=mediaReference(message,ownJids)
    if(!reference){
      await this.safeText(jid,`Envie .${command} na legenda de uma mídia ou responda à foto/vídeo com .${command}.`);return true
    }
    try{
      const selected=command as StickerCommand
      if(selected==='som'&&reference.media.kind!=='video')throw Error('O comando .som exige um vídeo com áudio.')
      if(selected==='animada'&&reference.media.kind!=='video')throw Error('O comando .animada exige um vídeo.')
      if(reference.media.mime.toLowerCase().includes('webp'))reference.media.mime='image/webp'
      if(reference.media.size>maxInput)throw Error('O vídeo/foto precisa ter até 16 MiB.')
      const media=await this.dependencies.download(reference.envelope,reference.media)
      if(!media.bytes.length)throw Error('Arquivo vazio.')
      if(media.bytes.length>maxInput)throw Error('O vídeo/foto precisa ter até 16 MiB.')
      if(selected==='estatica'){
        await this.execute(jid,phone,selected,media,1);return true
      }
      if(this.pending.size>=4&&!this.pending.has(key))throw Error('Há muitas edições aguardando resposta. Tente novamente em alguns minutos.')
      const pending:Pending={command:selected,media,expires:Date.now()+120_000,timer:setTimeout(()=>{
        if(this.pending.get(key)===pending){this.pending.delete(key);void this.safeText(jid,'O pedido expirou. Envie o comando e a mídia novamente quando estiver pronto.')}
      },120_000)}
      pending.timer.unref?.()
      const previous=this.pending.get(key);if(previous)clearTimeout(previous.timer)
      this.pending.set(key,pending)
      const max=selected==='som'?10:15
      await this.safeText(jid,`Digite um tempo de 1 a ${max} segundos para cortar o vídeo. Vou usar o trecho a partir do início. Envie .cancelar para desistir.`)
      return true
    }catch(error){
      this.dependencies.report(error)
      await this.safeText(jid,safeError(error));return true
    }
  }
  private async execute(jid:string,phone:string,command:StickerCommand,media:CommandMedia,seconds:number){
    if(this.inFlight>=4){await this.safeText(jid,'Há várias figurinhas sendo criadas agora. Tente novamente em alguns instantes.');return}
    this.inFlight++
    try{await this.create(jid,phone,command,media,seconds)}finally{this.inFlight--}
  }
  private async create(jid:string,phone:string,command:StickerCommand,media:CommandMedia,seconds:number){
    let credit:CommandCredit|undefined
    try{
      credit=await this.dependencies.reserve(phone)
      const audioMode=command==='som'?'separate':'silent'
      const staticMode=command==='estatica'?'static':'source'
      const maxDurationSeconds=command==='estatica'?1:command==='som'?10:15
      const outputs=await convertMedia(media.bytes,media.mime,audioMode,staticMode,'contain',undefined,0,seconds,{maxDurationSeconds})
      if(!outputs.some(output=>output.type==='sticker'))throw Error('Não foi possível produzir a figurinha.')
      if(command==='som'&&!outputs.some(output=>output.type==='audio'))throw Error('O vídeo não tem faixa de áudio. Use .animada ou envie outro vídeo.')
      await this.dependencies.send(jid,outputs,seconds)
    }catch(error){
      if(credit)try{await this.dependencies.finish(credit,false)}catch(finishError){this.dependencies.report(finishError)}
      this.dependencies.report(error)
      await this.safeText(jid,safeError(error));return
    }
    if(credit)try{await this.dependencies.finish(credit,true)}catch(error){
      this.dependencies.report(error)
      await this.safeText(jid,'A figurinha foi enviada, mas não consegui atualizar o saldo agora. Guarde esta conversa e fale com o suporte antes de criar outra.')
    }
  }
  private async safeText(jid:string,text:string){try{await this.dependencies.sendText(jid,text)}catch(error){this.dependencies.report(error)}}
}


import type {ChannelPostSummary,ChannelPostJob,CaktoStore,PostgresCaktoStore} from './cakto.ts'

export const defaultChannelUrl='https://whatsapp.com/channel/0029VbDx0HH7NoZsxiZuib3B'
export function channelInviteCode(value=process.env.FIGURARIA_WHATSAPP_CHANNEL_URL||defaultChannelUrl){
  try{
    const url=new URL(value)
    if(url.protocol!=='https:'||!['whatsapp.com','www.whatsapp.com'].includes(url.hostname.toLowerCase()))return null
    return /^\/channel\/([A-Za-z0-9_-]{8,80})\/?$/.exec(url.pathname)?.[1]||null
  }catch{return null}
}
export const channelCanPublish=(role:unknown)=>role==='OWNER'||role==='ADMIN'

type Store=Pick<CaktoStore|PostgresCaktoStore,'claimChannelPost'|'finishChannelPost'|'channelPostSummary'>
type Target={jid:string,role:string,name?:string}
type Sender={
  channelStatus():Promise<{canPublish:boolean,target?:Target,role:string,state:string}>
  channelMessageId():string
  publishStickerToChannel(sticker:Buffer,jid:string,messageId:string):Promise<void>
}

export async function processChannelPost(store:Store,sender:Sender){
  const status=await sender.channelStatus()
  if(!status.canPublish||!status.target)return false
  const job=await store.claimChannelPost(sender.channelMessageId())
  if(!job)return false
  try{
    await sender.publishStickerToChannel(job.sticker,status.target.jid,job.messageId)
    await store.finishChannelPost(job.id,true)
  }catch{
    // The server may have accepted a message before the connection failed. Never retry an ambiguous public post automatically.
    await store.finishChannelPost(job.id,false,'Envio incerto. Confira o Canal antes de tentar publicar novamente.')
  }
  return true
}

export function startChannelPublishingWorker(options:{getStore:()=>Store,getSender:()=>Sender|undefined}){
  let stopped=false,running=false,timer:ReturnType<typeof setTimeout>|undefined
  const schedule=(delay:number)=>{if(!stopped){timer=setTimeout(()=>void drain(),delay);timer.unref?.()}}
  const drain=async()=>{
    if(stopped||running)return
    running=true
    try{
      await processChannelPost(options.getStore(),options.getSender()||unavailableSender)
    }catch{console.error('Falha ao processar a fila de publicação do Canal.')}
    finally{running=false;schedule(2500)}
  }
  schedule(2500)
  return ()=>{stopped=true;if(timer)clearTimeout(timer)}
}

const unavailableSender:Sender={
  async channelStatus(){return {canPublish:false,role:'UNKNOWN',state:'disconnected'}},
  channelMessageId(){throw Error('WhatsApp desconectado.')},
  async publishStickerToChannel(){throw Error('WhatsApp desconectado.')},
}

export type ChannelQueueStatus=ChannelPostSummary
export type {ChannelPostJob}


import { setTimeout as wait } from 'node:timers/promises'

const sendIntervalMs = 1_500
const maxWaiting = 16
const maxNormalBeforeCleanup=4
type SendPriority='normal'|'background'
type QueuedSend={priority:SendPriority,operation:()=>Promise<unknown>,resolve:(value:unknown)=>void,reject:(reason?:unknown)=>void}

export class WhatsAppSendGuard {
  private queue:QueuedSend[]=[]
  private running=false
  private waiting=0
  private nextSend=0
  private normalSinceCleanup=0
  private lastNotice=new Map<string,number>()

  claimNotice(key:string,intervalMs:number){
    const now=Date.now()
    if((this.lastNotice.get(key)??0)>now)return false
    if(this.lastNotice.size>=2_000){
      for(const [notice,expires] of this.lastNotice)if(expires<=now)this.lastNotice.delete(notice)
      if(this.lastNotice.size>=2_000)return false
    }
    this.lastNotice.set(key,now+intervalMs)
    return true
  }

  async send<T>(operation:()=>Promise<T>,priority:SendPriority='normal'):Promise<T>{
    if(this.waiting>=maxWaiting)throw Error('A fila de envio do WhatsApp está cheia.')
    this.waiting++
    const result=new Promise<T>((resolve,reject)=>{
      const task:QueuedSend={priority,operation:operation as ()=>Promise<unknown>,
        resolve:value=>resolve(value as T),reject}
      const firstBackground=this.queue.findIndex(item=>item.priority==='background')
      const index=priority==='background'||firstBackground<0?this.queue.length:firstBackground
      this.queue.splice(index,0,task)
    })
    void this.drain()
    return result
  }

  private async drain(){
    if(this.running)return
    this.running=true
    try{
      while(this.queue.length){
        const delay=this.nextSend-Date.now()
        if(delay>0)await wait(delay)
        let index=0
        if(this.normalSinceCleanup>=maxNormalBeforeCleanup){
          const afterNormal=this.queue.findIndex(item=>item.priority==='background')
          if(afterNormal>=0)index=afterNormal
        }
        const [task]=this.queue.splice(index,1)
        if(!task)continue
        this.normalSinceCleanup=task.priority==='background'?0:Math.min(maxNormalBeforeCleanup,this.normalSinceCleanup+1)
        this.nextSend=Date.now()+sendIntervalMs
        try{task.resolve(await task.operation())}
        catch(error){
          const failure=error as {output?:{statusCode?:number},statusCode?:number}|undefined
          if((failure?.output?.statusCode??failure?.statusCode)===429)
            console.warn('[whatsapp] O WhatsApp sinalizou excesso de requisições (HTTP 429).')
          task.reject(error)
        }finally{this.waiting--}
      }
    }finally{
      this.running=false
      if(this.queue.length)void this.drain()
    }
  }
}

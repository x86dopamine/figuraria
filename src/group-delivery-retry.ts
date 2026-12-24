import type {EventEmitter} from 'node:events'
import {setTimeout as wait} from 'node:timers/promises'

function retryDelay(error:unknown,attempt:number):number|undefined{
  if(!error||typeof error!=='object')return
  const failure=error as {code?:string;message?:string;statusCode?:number;output?:{statusCode?:number}}
  const status=failure.output?.statusCode??failure.statusCode
  if(status===429)return attempt===0?5_000:12_000
  if(status===408||status===425||(status!==undefined&&status>=500)||
    /^(08|40)|^(ABORT_ERR|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ECONNREFUSED|EPIPE|57P01)$/.test(failure.code??'')||
    /timed?\s*out|timeout|connection (?:closed|lost)|socket hang up|fila de envio do WhatsApp está cheia/i.test(failure.message??'')){
    return attempt===0?1_250:3_000
  }
}

export async function retryGroupDelivery<T>(
  operation:()=>Promise<T>, connected:()=>boolean, pause:(ms:number)=>Promise<unknown>=wait,
):Promise<T>{
  for(let attempt=0;;attempt++){
    try{return await operation()}
    catch(error){
      const delay=retryDelay(error,attempt)
      if(attempt>=2||delay===undefined||!connected())throw error
      await pause(delay)
      if(!connected())throw error
    }
  }
}

export function waitForGroupDeliveryAck(events:Pick<EventEmitter,'on'|'off'>,jid:string|null,id:string,timeoutMs=12_000){
  const event='CB:ack,class:message'
  let settle:(error?:Error)=>void
  const result=new Promise<void>((resolve,reject)=>{
    settle=error=>error?reject(error):resolve()
  })
  void result.catch(()=>{})
  const onAck=(node:{attrs?:{id?:string;from?:string;error?:string}})=>{
    const attrs=node.attrs
    if(attrs?.id!==id||(jid&&attrs.from&&attrs.from!==jid))return
    if(attrs.error&&attrs.error!=='0'){
      finish(Object.assign(Error('O WhatsApp recusou o envio da figurinha.'),{statusCode:Number(attrs.error)}))
    }else finish()
  }
  const timer=setTimeout(()=>finish(Object.assign(Error('O WhatsApp não confirmou o envio.'),{statusCode:408})),timeoutMs)
  function finish(error?:Error){
    clearTimeout(timer)
    events.off(event,onAck)
    settle(error)
  }
  events.on(event,onAck)
  return {result,cancel:()=>finish()}
}

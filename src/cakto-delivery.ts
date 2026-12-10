import type {PostgresCaktoStore,CaktoStore} from './cakto.ts'

export type AccessEmail={email:string,code:string,plan:string,test:boolean}
type Fetcher=(input:string|URL|Request,init?:RequestInit)=>Promise<Response>
type Store=CaktoStore|PostgresCaktoStore
type Sender={sendText(phone:string,text:string):Promise<unknown>}

const planName=(plan:string)=>plan==='pack_15'?'Pacote 15':plan==='vip_upgrade'?'Upgrade para VIP vitalício':'VIP vitalício'
export async function sendAccessEmail(message:AccessEmail,fetcher:Fetcher=fetch){
  const apiKey=process.env.BREVO_API_KEY||'',senderEmail=process.env.BREVO_SENDER_EMAIL||''
  if(!apiKey||!/^\S+@\S+\.\S+$/.test(senderEmail))throw Error('Brevo não configurado.')
  const code=message.code
  const text=message.test
    ?`Simulação gratuita da Figuraria: nenhuma cobrança foi realizada.\n\nCódigo temporário de acesso: ${code}\nPlano simulado: ${planName(message.plan)}\nEste acesso expira em 30 minutos.`
    :`Pagamento confirmado na Figuraria.\n\nSeu código privado de acesso: ${code}\nPlano: ${planName(message.plan)}\n\nGuarde este código. Ele restaura seu acesso em outro aparelho.`
  const response=await fetcher('https://api.brevo.com/v3/smtp/email',{
    method:'POST',headers:{'accept':'application/json','api-key':apiKey,'content-type':'application/json'},
    body:JSON.stringify({sender:{name:'Figuraria',email:senderEmail},to:[{email:message.email}],
      subject:message.test?'Simulação gratuita da Figuraria':'Seu acesso à Figuraria',textContent:text}),
    signal:AbortSignal.timeout(15_000),
  })
  if(!response.ok)throw Error(`Brevo respondeu HTTP ${response.status}.`)
}

function accessMessage(message:Pick<AccessEmail,'code'|'plan'|'test'>){
  return message.test
    ?`Simulação gratuita da Figuraria. Nenhuma cobrança foi feita. Código temporário (${planName(message.plan)}): ${message.code}. O acesso expira em 30 minutos.`
    :`Pagamento confirmado na Figuraria. Seu código privado de acesso para ${planName(message.plan)} é ${message.code}. Guarde-o para restaurar o acesso em outro aparelho.`
}

export function startCaktoDeliveryWorker(options:{getStore:()=>Store,getWhatsApp:()=>Sender|undefined,sendEmail?:(message:AccessEmail)=>Promise<void>}){
  let stopped=false,running=false,timer:ReturnType<typeof setTimeout>|undefined
  const schedule=(delay:number)=>{if(!stopped){timer=setTimeout(()=>void drain(),delay);timer.unref?.()}}
  const drain=async()=>{
    if(stopped||running)return
    running=true
    try{
      for(let count=0;count<10&&!stopped;count++){
        const store=options.getStore(),job=await store.claimDelivery()
        if(!job)break
        try{
          if(job.channel==='whatsapp'){
            const bot=options.getWhatsApp()
            if(!bot||!job.payload.phone)throw Error('WhatsApp indisponível.')
            await bot.sendText(job.payload.phone,accessMessage(job.payload))
          }else{
            const email=job.payload.email
            if(!email)throw Error('Destinatário de e-mail indisponível.')
            await (options.sendEmail||((message:AccessEmail)=>sendAccessEmail(message)))({
              email,code:job.payload.code,plan:job.payload.plan,test:job.payload.test,
            })
          }
          await store.finishDelivery(job.id,true)
        }catch(error){
          const message=error instanceof Error&&/^Brevo respondeu HTTP \d+\.$/.test(error.message)?error.message:'Canal temporariamente indisponível.'
          await store.finishDelivery(job.id,false,message)
        }
      }
    }catch(error){
      console.error('Falha ao processar a fila de entrega Cakto.')
    }finally{running=false;schedule(2_500)}
  }
  schedule(2_500)
  return ()=>{stopped=true;if(timer)clearTimeout(timer)}
}

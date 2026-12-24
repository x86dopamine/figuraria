import type {PostgresCaktoStore,CaktoStore} from './cakto.ts'
import {vipGroupUrl} from './free-vip-notice.ts'

export type AccessEmail={email:string,code:string,plan:string,test:boolean}
type Fetcher=(input:string|URL|Request,init?:RequestInit)=>Promise<Response>
type Store=CaktoStore|PostgresCaktoStore
type Sender={sendText(phone:string,text:string):Promise<unknown>,sendReferralProgress?(text:string,id:string):Promise<unknown>}

const planName=(plan:string)=>plan==='pack_10'?'Pacote 10':plan==='pack_15'?'Pacote 15':plan==='vip_upgrade'?'Upgrade para VIP vitalício':'VIP vitalício'
export async function sendAccessEmail(message:AccessEmail,fetcher:Fetcher=fetch){
  const apiKey=process.env.BREVO_API_KEY||'',senderEmail=process.env.BREVO_SENDER_EMAIL||''
  if(!apiKey||!/^\S+@\S+\.\S+$/.test(senderEmail))throw Error('Brevo não configurado.')
  const code=message.code
  const text=`Seu acesso à Figuraria está ativo.\n\nCódigo de acesso: ${code}\nPlano: ${planName(message.plan)}\n\nGuarde este código. Ele restaura seu acesso em outro aparelho.`
  const response=await fetcher('https://api.brevo.com/v3/smtp/email',{
    method:'POST',headers:{'accept':'application/json','api-key':apiKey,'content-type':'application/json'},
    body:JSON.stringify({sender:{name:'Figuraria',email:senderEmail},to:[{email:message.email}],
      subject:'Seu acesso à Figuraria',textContent:text}),
    signal:AbortSignal.timeout(15_000),
  })
  if(!response.ok)throw Error(`Brevo respondeu HTTP ${response.status}.`)
}

function accessMessage(message:Pick<AccessEmail,'code'|'plan'|'test'>){
  return `Seu acesso à Figuraria está ativo. Código de acesso para ${planName(message.plan)}: ${message.code}. Guarde-o para restaurar o acesso em outro aparelho.`
}

function purchaseTutorial(plan:string){
  const vip=plan==='vip_lifetime'||plan==='vip_upgrade'
  const access=vip
    ? `Seu VIP vitalício libera criações ilimitadas. Se quiser entrar no grupo VIP, use este link\n${vipGroupUrl}`
    : `Cada figurinha entregue usa um crédito do seu pacote. Você pode conferir o saldo no site da Figuraria.`

  return `👻 *Como usar o bot da Figuraria*

*1. Envie a mídia nesta conversa*
Use o mesmo número do WhatsApp informado na compra. Envie uma foto ou vídeo de até 16 MB com o comando na legenda. Você também pode responder à própria mídia com o comando ou mandar o comando logo depois dela.

*2. Escolha o tipo de figurinha*
• *.som* — vídeo com som. O vídeo precisa ter uma faixa de áudio.
• *.animada* — vídeo sem som.
• *.estatica* — foto ou um quadro do vídeo, sem animação.

*3. Escolha a duração e aguarde*
Para *.som* e *.animada*, o bot vai pedir a duração em segundos. Responda com um número inteiro dentro do limite que ele informar, em até dois minutos. Por exemplo, envie *8* para usar os primeiros 8 segundos. Para desistir enquanto o bot estiver esperando a duração, envie *.cancelar*. A figurinha estática é criada assim que você envia o comando.

*Quer usar outro trecho ou adicionar efeitos?*
Abra https://figuraria.onrender.com/, escolha o vídeo, ajuste o início e a duração, faça o recorte e escolha os efeitos. Depois, toque em *Criar figurinha* e siga as instruções para recebê-la no WhatsApp. Se precisar restaurar seu acesso em outro aparelho, use o código da mensagem anterior.

${access}`
}

export function startCaktoDeliveryWorker(options:{getStore:()=>Store,getWhatsApp:()=>Sender|undefined,getGroupWhatsApp?:()=>Pick<Sender,'sendReferralProgress'>|undefined,sendEmail?:(message:AccessEmail)=>Promise<void>}){
  let stopped=false,running=false,timer:ReturnType<typeof setTimeout>|undefined
  const schedule=(delay:number)=>{if(!stopped){timer=setTimeout(()=>void drain(),delay);timer.unref?.()}}
  const drain=async()=>{
    if(stopped||running)return
    running=true
    try{
      for(let count=0;count<10&&!stopped;count++){
        const bot=options.getWhatsApp()
        const groupBot=options.getGroupWhatsApp?options.getGroupWhatsApp():bot
        const store=options.getStore()
        const job=await store.claimDelivery(false,{private:Boolean(bot),group:Boolean(groupBot?.sendReferralProgress)})
        if(!job)break
        try{
          if(job.channel==='whatsapp'){
            if(job.payload.groupNotice){
              if(!groupBot?.sendReferralProgress)throw Error('Grupo de resgate indisponível.')
              await groupBot.sendReferralProgress(job.payload.groupNotice,job.id)
              await store.finishDelivery(job.id,true)
              continue
            }
            if(!bot||!job.payload.phone)throw Error('WhatsApp indisponível.')
            await bot.sendText(job.payload.phone,job.payload.notice||accessMessage(job.payload))
            const followUp=!job.payload.notice&&job.payload.code
              ? {phone:job.payload.phone,plan:job.payload.plan,notice:purchaseTutorial(job.payload.plan)}
              : undefined
            // Record the confirmation and queue the tutorial together so a
            // failed tutorial can be retried on its own.
            await store.finishDelivery(job.id,true,undefined,followUp)
          }else{
            const email=job.payload.email
            if(!email)throw Error('Destinatário de e-mail indisponível.')
            await (options.sendEmail||((message:AccessEmail)=>sendAccessEmail(message)))({
              email,code:job.payload.code,plan:job.payload.plan,test:job.payload.test,
            })
            await store.finishDelivery(job.id,true)
          }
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


import { randomInt, randomBytes } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { clientAddress } from './client-address.ts'
import { normalizePhoneNumber } from './phone-number.ts'
import { freeTrialCodeHash,freeTrialHash, freeTrialPhoneHash, freeTrialStore } from './free-trial-store.ts'
import { localWhatsApp, localWhatsAppEnabled, WhatsAppRecipientNotFoundError } from './local-whatsapp.ts'

const json=(res:ServerResponse,status:number,data:unknown)=>{
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer'})
  res.end(JSON.stringify(data))
}
const sameOrigin=(req:IncomingMessage)=>{
  try{return Boolean(req.headers.origin&&new URL(req.headers.origin).host===req.headers.host)}catch{return false}
}
async function body(req:IncomingMessage){
  const chunks:Buffer[]=[];let size=0
  for await(const part of req.iterator({destroyOnReturn:false})){
    const chunk=Buffer.from(part);size+=chunk.length
    if(size>4096)throw Error('A solicitação ultrapassou o limite.')
    chunks.push(chunk)
  }
  try{const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(value&&typeof value==='object'&&!Array.isArray(value))return value as Record<string,unknown>}
  catch{}
  throw Error('Confira os dados enviados.')
}
function phoneNumber(value:unknown){return normalizePhoneNumber(value)}
function setTrialCookie(req:IncomingMessage,res:ServerResponse,session:string){
  const secure=process.env.NODE_ENV==='production'||Boolean((req.socket as any).encrypted)||req.headers['x-forwarded-proto']==='https'
  res.setHeader('Set-Cookie',`figuraria_free_trial=${session}; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000${secure?'; Secure':''}`)
}

export async function freeTrialRoute(req:IncomingMessage,res:ServerResponse,url:URL){
  if(!['/api/free-trial/start','/api/free-trial/verify','/api/free-trial/status'].includes(url.pathname))return false
  if(url.pathname==='/api/free-trial/status'){
    if(req.method!=='GET'){json(res,405,{error:'Método inválido.'});return true}
    try{
      const session=/(?:^|;\s*)figuraria_free_trial=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie||'')?.[1]||''
      const store=freeTrialStore();let status=await store.status(session)
      let deliveryCode='',whatsappUrl=''
      if(status.state==='pending'){
        const recovered=await store.recoverPendingDelivery(session)
        if(recovered){
          const bot=localWhatsApp()
          const localOrder=bot?.recoverFreeDeliveryCode(recovered.reservationId,recovered.code)
            ||bot?.hasFreeDeliveryOrder(recovered.reservationId)||false
          if(bot&&!recovered.mediaAvailable&&!localOrder){
            if(await store.restoreCreditIfMediaMissing(session,recovered.reservationId,freeTrialCodeHash(recovered.code)))
              status=await store.status(session)
          }else{
            deliveryCode=recovered.code
            const phone=(bot?.state.phone||'').replace(/\D/g,'')
            if(/^[1-9]\d{7,14}$/.test(phone)){
              const link=new URL('https://wa.me/'+phone);link.searchParams.set('text',deliveryCode);whatsappUrl=link.href
            }
          }
        }
      }
      json(res,200,{state:status.state,credits:status.credits,...(deliveryCode?{deliveryCode}:{}),...(whatsappUrl?{whatsappUrl}:{})})
    }catch{json(res,503,{error:'O crédito grátis está temporariamente indisponível.'})}
    return true
  }
  if(req.method!=='POST'){json(res,405,{error:'Método inválido.'});return true}
  if(!sameOrigin(req)){json(res,403,{error:'Atualize a página antes de continuar.'});return true}
  if(req.headers['content-type']?.split(';')[0].trim()!=='application/json'){json(res,415,{error:'Envie os dados do formulário.'});return true}
  const bot=localWhatsApp()
  if(!localWhatsAppEnabled()||!bot?.ready()){json(res,503,{error:'O WhatsApp da Figuraria está desconectado. Tente novamente mais tarde.'});return true}
  let data:Record<string,unknown>
  try{data=await body(req)}catch(error){json(res,400,{error:error instanceof Error?error.message:'Confira os dados enviados.'});return true}
  const phone=phoneNumber(data.phone)
  if(!phone){json(res,400,{error:'Digite o DDD e o número do país selecionado.'});return true}
  const countryCallingCode=typeof data.countryCallingCode==='string'&&/^[1-9]\d{0,2}$/.test(data.countryCallingCode)?data.countryCallingCode:'55'
  if(!phone.startsWith(countryCallingCode)){json(res,400,{error:'O número não corresponde ao DDI selecionado. Confira o país e tente novamente.'});return true}
  const phoneHash=freeTrialPhoneHash(phone)
  try{
    if(url.pathname==='/api/free-trial/start'){
      const code=String(randomInt(10_000_000,100_000_000))
      const codeHash=freeTrialHash(`otp:${phoneHash}`,code)
      const result=await freeTrialStore().startChallenge(phoneHash,codeHash,freeTrialHash('ip',clientAddress(req)))
      if(result==='used'){json(res,409,{error:'Esse número já usou a criação grátis. Escolha um plano para continuar.'});return true}
      if(result==='limited'){json(res,429,{error:'Aguarde um pouco antes de pedir outro código.'});return true}
      try{
        const recipientJids=await bot.sendText(phone,`Confirme seu número na Figuraria com este código: ${code}. Digite-o no site em até 10 minutos para ativar 1 crédito grátis. Não compartilhe este código.`)
        await freeTrialStore().recordChallengeJids(phoneHash,codeHash,recipientJids).catch(()=>console.warn('[free-trial] Não foi possível salvar os aliases do WhatsApp.'))
      }
      catch(error){
        await freeTrialStore().cancelChallenge(phoneHash,codeHash)
        const message=error instanceof WhatsAppRecipientNotFoundError?error.message:'Não foi possível enviar a confirmação pelo WhatsApp. Tente novamente em instantes.'
        json(res,error instanceof WhatsAppRecipientNotFoundError?400:503,{error:message});return true
      }
      json(res,200,{sent:true});return true
    }
    if(typeof data.code!=='string'||!/^\d{8}$/.test(data.code)){json(res,400,{error:'Digite os 8 números recebidos no WhatsApp.'});return true}
    const session=randomBytes(32).toString('hex')
    const result=await freeTrialStore().verifyChallenge(phoneHash,freeTrialHash(`otp:${phoneHash}`,data.code),session,countryCallingCode)
    if(result!=='verified'){
      const message=result==='invalid'?'Código incorreto. Confira a mensagem e tente novamente.':result==='limited'?'Limite de tentativas atingido. Peça um novo código mais tarde.':result==='used'?'Esse número já usou a criação grátis. Escolha um plano para continuar.':'Código expirado. Peça outro pelo WhatsApp.'
      json(res,result==='used'?409:400,{error:message});return true
    }
    setTrialCookie(req,res,session)
    let messageSent=true,confirmationError=''
    try{await bot.sendText(phone,'Número confirmado: você agora possui 1 crédito grátis para criar uma figurinha na Figuraria. Depois, envie o código curto mostrado pelo site nesta conversa para receber o resultado.')}
    catch(error){
      messageSent=false
      confirmationError=error instanceof WhatsAppRecipientNotFoundError?error.message:'O crédito foi ativado, mas a confirmação não chegou pelo WhatsApp. Você já pode criar sua figurinha.'
    }
    json(res,200,{verified:true,state:'available',credits:1,messageSent,...(confirmationError?{confirmationError}:{})})
    return true
  }catch{
    json(res,503,{error:'Não foi possível ativar o crédito grátis agora. Tente novamente.'})
    return true
  }
}


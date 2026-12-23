import {referralLink} from './referrals.ts'
import {proto} from 'baileys'

export const vipGroupUrl='https://chat.whatsapp.com/JVrWkPFgGnQ0abU9tDFUdG'
const packCheckout='https://pay.cakto.com.br/tcqdbwy_1444596?sck=pagina-de-vendas'
const vipCheckout='https://pay.cakto.com.br/7iineny_1444616?sck=pagina-de-vendas'

const offers=`🎟️ *Pacote 10* · R$ 8,99 no PIX
10 figurinhas com áudio, sem mensalidade.
${packCheckout}

👑 *VIP vitalício* · R$ 13,48 no PIX
Figurinhas ilimitadas com áudio de até 20 segundos e acesso ao grupo VIP. 66% OFF por tempo limitado.
${vipCheckout}
`

const checkoutDetails='Use o mesmo número do WhatsApp no checkout. O acesso é liberado após a confirmação do pagamento. No cartão, o total pode variar.'

export function freeVipNotice(afterDelivery=false,inviteCode='',referralCode=''){
  const heading=afterDelivery?'🎉 Sua figurinha grátis foi entregue!':'🎁 Seu crédito grátis já foi usado.'
  const planOffers=referralCode?offers.replace(packCheckout,referralLink(referralCode,'pack_10'))
    .replace(vipCheckout,referralLink(referralCode,'vip_lifetime')):offers
  const invite=inviteCode?`

🎁 *Compartilhe seu link e ganhe créditos*
${referralLink(inviteCode)}
A cada *2 amigos que receberem a figurinha grátis* ou *1 amigo com pagamento aprovado*, você ganha *1 crédito extra*.
${afterDelivery?'Digite *.indicar* aqui no grupo para ver seu link, quantos amigos já foram confirmados e quanto falta para o próximo crédito.\n':''}Use seus créditos com *.som* no privado do bot.`:''
  return `${heading}${invite}

*Conheça os planos*

${planOffers}`
}

export function planWelcomeNotice(){
  return `👻 *Bem-vindo(a) à Figuraria!* 💚

🌐 https://figuraria.onrender.com/

Crie figurinhas pelo WhatsApp ou pelo site.

🖼️ Envie uma foto ou vídeo com *.estatica*, *.animada* ou *.som* na legenda, ou responda à mídia com o comando.

${offers}

${checkoutDetails}`
}

export function freeVipInteractiveNotice(afterDelivery=true,inviteCode='',referralCode=''){
  const packUrl=referralCode?referralLink(referralCode,'pack_10'):packCheckout
  const vipUrl=referralCode?referralLink(referralCode,'vip_lifetime'):vipCheckout
  const inviteUrl=inviteCode?referralLink(inviteCode):''
  const body=afterDelivery
    ?'🎉 Sua figurinha grátis foi entregue!\n\nGostou? Crie figurinhas ilimitadas com áudio por apenas R$ 13,48 e aumente o limite de 10 para 20 segundos.\n\n👑 Acesso vitalício\n🔥 Liberação automática após a aprovação do pagamento\n💰 Sem mensalidade'
    :'🎁 Seu crédito grátis já foi usado.\n\nCompartilhe seu link e ganhe créditos. A cada 2 amigos que receberem a figurinha grátis ou 1 amigo com pagamento aprovado, você ganha 1 crédito extra.\n\nUse seus créditos com .som no privado do bot.'
  const buttons=afterDelivery?[
    {name:'cta_url',buttonParamsJson:JSON.stringify({display_text:'Quero criar figurinhas ilimitadas',url:vipUrl,merchant_url:vipUrl})},
    {name:'cta_url',buttonParamsJson:JSON.stringify({display_text:'Pacote criar 10 figurinhas',url:packUrl,merchant_url:packUrl})},
    {name:'quick_reply',buttonParamsJson:JSON.stringify({display_text:'Link de indicação',id:'.indicar'})},
  ]:[
    inviteUrl
      ?{name:'cta_url',buttonParamsJson:JSON.stringify({display_text:'Compartilhar link',url:inviteUrl,merchant_url:inviteUrl})}
      :{name:'quick_reply',buttonParamsJson:JSON.stringify({display_text:'Link de indicação',id:'.indicar'})},
    {name:'cta_url',buttonParamsJson:JSON.stringify({display_text:'Quero criar figurinhas ilimitadas',url:vipUrl,merchant_url:vipUrl})},
    {name:'cta_url',buttonParamsJson:JSON.stringify({display_text:'Pacote criar 10 figurinhas',url:packUrl,merchant_url:packUrl})},
  ]
  return proto.Message.fromObject({interactiveMessage:{
    body:{text:body},
    footer:{text:'Escolha uma opção abaixo'},
    nativeFlowMessage:{messageVersion:1,messageParamsJson:'',buttons},
  }})
}

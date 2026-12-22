import {referralLabel,referralLink} from './referrals.ts'

export const vipGroupUrl='https://chat.whatsapp.com/JVrWkPFgGnQ0abU9tDFUdG'
const packCheckout='https://pay.cakto.com.br/tcqdbwy_1444596?sck=pagina-de-vendas'
const vipCheckout='https://pay.cakto.com.br/7iineny_1444616?sck=pagina-de-vendas'

const offers=`🎟️ *Pacote 10* · R$ 8,99 no PIX
10 figurinhas com áudio, sem mensalidade.
${packCheckout}

👑 *VIP vitalício* · R$ 13,48 no PIX
Figurinhas ilimitadas com áudio de até 20 segundos e acesso ao grupo VIP. 66% OFF por tempo limitado.
${vipCheckout}

💚 Já pagou o VIP? Entre no grupo VIP
${vipGroupUrl}

Use o mesmo número do WhatsApp no checkout. O acesso é liberado após a confirmação do pagamento. No cartão, o total pode variar.`

export function freeVipNotice(afterDelivery=false,inviteCode='',referralCode=''){
  const heading=afterDelivery?'🎉 Sua figurinha grátis foi entregue!':'🎁 Seu crédito grátis já foi usado.'
  const planOffers=referralCode?offers.replace(packCheckout,referralLink(referralCode,'pack_10'))
    .replace(vipCheckout,referralLink(referralCode,'vip_lifetime')):offers
  const invite=inviteCode?`

🤝 *Seu convite ${referralLabel(inviteCode)}*
${referralLink(inviteCode)}
Ganhe 1 crédito no bot quando 2 amigos receberem a figurinha grátis ou 1 amigo tiver uma compra aprovada pelo seu convite.
Para usar o crédito, envie um vídeo com *.som* na legenda no privado do bot.`:''
  return `${heading}

${planOffers}${invite}`
}

export function planWelcomeNotice(){
  return `👻 *Bem-vindo(a) à Figuraria!* 💚

🌐 https://figuraria.onrender.com/

Crie figurinhas pelo WhatsApp ou pelo site.

🖼️ Envie uma foto ou vídeo com *.estatica*, *.animada* ou *.som* na legenda, ou responda à mídia com o comando.

${offers}`
}

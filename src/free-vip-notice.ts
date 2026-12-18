export function freeVipNotice(checkout:string,afterDelivery=false){
  const heading=afterDelivery?'🎉 Sua figurinha grátis foi entregue! 💚':'🎁 Seu crédito grátis já foi usado.'
  const link=checkout?`👉 Checkout seguro da Cakto:\n${checkout}`:'👉 Confira os planos da Figuraria:\nhttps://figuraria.onrender.com/#planos'
  return `${heading}

👑 Com o *VIP vitalício*, você cria figurinhas estáticas, animadas e com áudio à vontade. As figurinhas com áudio podem ter até *20 segundos*!

💰 Pagamento único de *R$ 13,48 no PIX* — *33% OFF por tempo limitado*. No cartão e em parcelas, o total pode variar.

${link}

Informe no checkout o mesmo número do WhatsApp. A liberação é automática após a confirmação do pagamento.`
}

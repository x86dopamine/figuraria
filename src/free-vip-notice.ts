export function freeVipNotice(afterDelivery=false){
  const heading=afterDelivery?'🎉 Sua figurinha grátis foi entregue! 💚':'🎁 Seu crédito grátis já foi usado.'
  return `${heading}

👑 Com o *VIP vitalício*, você cria figurinhas estáticas, animadas e com áudio à vontade. As figurinhas com áudio podem ter até *20 segundos*!

💰 Pagamento único de *R$ 13,48 no PIX* — *33% OFF por tempo limitado*. No cartão e em parcelas, o total pode variar.

🎟️ Conheça o *Pacote 10*:
https://figuraria.onrender.com/pacote-10

👑 Conheça a oferta *VIP vitalício*:
https://figuraria.onrender.com/upsell

Informe no checkout o mesmo número do WhatsApp. A liberação é automática após a confirmação do pagamento.`
}

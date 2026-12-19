export function freeVipNotice(afterDelivery=false){
  const heading=afterDelivery?'🎉 Sua figurinha grátis foi entregue! 💚':'🎁 Seu crédito grátis já foi usado.'
  return `${heading}

👑 Com o *VIP vitalício*, você cria figurinhas estáticas, animadas e com áudio à vontade. As figurinhas com áudio podem ter até *20 segundos*!

💰 Pagamento único de *R$ 13,48 no PIX* — *33% OFF por tempo limitado*. No cartão e em parcelas, o total pode variar.

🎟️ Checkout do *Pacote 10*:
https://pay.cakto.com.br/tcqdbwy_1444596?sck=pagina-de-vendas

👑 Checkout do *VIP vitalício*:
https://pay.cakto.com.br/7iineny_1444616?sck=pagina-de-vendas

Informe no checkout o mesmo número do WhatsApp. A liberação é automática após a confirmação do pagamento.`
}

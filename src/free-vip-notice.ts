export const vipGroupUrl='https://chat.whatsapp.com/JVrWkPFgGnQ0abU9tDFUdG'

export function freeVipNotice(afterDelivery=false){
  const heading=afterDelivery?'🎉 Sua figurinha grátis foi entregue! 💚':'🎁 Seu crédito grátis já foi usado.'
  return `${heading}

👑 Com o *VIP vitalício*, você cria figurinhas estáticas, animadas e com áudio à vontade. As figurinhas com áudio podem ter até *20 segundos*! Você também ganha acesso ao grupo VIP.

💰 *R$ 13,48 no PIX* — *66% OFF por tempo limitado*. No cartão e em parcelas, o total pode variar.

🎟️ Checkout do *Pacote 10*:
https://pay.cakto.com.br/tcqdbwy_1444596?sck=pagina-de-vendas

👑 Checkout do *VIP vitalício*:
https://pay.cakto.com.br/7iineny_1444616?sck=pagina-de-vendas

💚 Já pagou o VIP? Entre no grupo VIP:
${vipGroupUrl}

Informe no checkout o mesmo número do WhatsApp. A liberação é automática após a confirmação do pagamento.`
}

export function planWelcomeNotice(){
  return `👻 *Bem-vindo(a) à Figuraria!* 💚

🌐 Acesse o site: https://figuraria.onrender.com/

Crie figurinhas estáticas, animadas e com áudio pelo WhatsApp. Escolha seu acesso para começar:

🎟️ *Pacote 10* · 10 figurinhas
https://pay.cakto.com.br/tcqdbwy_1444596?sck=pagina-de-vendas

👑 *VIP vitalício* · figurinhas ilimitadas, com áudio de até 20 segundos e acesso ao grupo VIP
💰 *R$ 13,48 no PIX* em pagamento único · *66% OFF por tempo limitado*. No cartão e em parcelas, o total pode variar.
https://pay.cakto.com.br/7iineny_1444616?sck=pagina-de-vendas

💚 Já pagou o VIP? Entre no grupo VIP:
${vipGroupUrl}

Informe no checkout este mesmo número do WhatsApp. O acesso é liberado automaticamente após a confirmação do pagamento.

🖼️ Depois de ativar, envie uma foto ou vídeo com *.estatica*, *.animada* ou *.som* na legenda, ou responda à mídia com o comando.`
}

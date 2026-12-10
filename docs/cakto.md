# Checkout Cakto

Plano de implementação (10/12/2026):

- Exportar o símbolo existente como PNG 1024×1024 com margem para avatar circular.
- Usar checkout hospedado com `callback` aleatório associado à carteira deste navegador.
- Receber `/webhooks/cakto`, validar HMAC do corpo bruto e timestamp (5 minutos), validar oferta, preço, moeda e estado pago antes de liberar.
- Persistir compras e consumo em SQLite separado da sessão WhatsApp; aprovação duplicada não soma créditos. Reembolso/chargeback revogam o pedido e prevalecem sobre aprovação atrasada.
- Reservar crédito antes da conversão, consumir uma vez no sucesso e devolver em falha. Prévia gratuita. Retomada por código privado de acesso entre aparelhos.
- Compras desativadas até os dois IDs de oferta, URLs e secret estarem configurados. Não simular pagamento real.
- Validar assinatura inválida, duplicação, cota, VIP, estorno fora de ordem e isolamento entre carteiras.

Fontes oficiais consultadas:

- https://docs.cakto.com.br/comece-aqui/criar-checkout
- https://docs.cakto.com.br/conceitos/webhooks
- https://docs.cakto.com.br/conceitos/redirect-pos-pagamento

Estado: conexão OAuth Cakto confirmada com escopos de produtos, ofertas e webhooks; ferramentas de execução do MCP não expostas nesta conversa. Produtos e webhook remotos ainda não cadastrados. Testado localmente com banco temporário: checkout HTTP, webhook HMAC, geração com FFmpeg, consumo único, duplicação e estorno. Nenhuma transação real realizada.

## Ativar

1. Crie produtos de pagamento único: Pacote 15 por R$ 8,99 e VIP vitalício por R$ 19,99. Desabilite cupons, order bumps e parcelamento inteligente para estas ofertas; o valor exato é validado na aprovação.
2. Copie o ID de cada oferta (trecho após `pay.cakto.com.br/`) para `CAKTO_PACK_OFFER_ID` e `CAKTO_VIP_OFFER_ID` no `.env`.
3. Cadastre um webhook HTTPS estável em `/webhooks/cakto`, produtos correspondentes, eventos `purchase_approved`, `refund` e `chargeback`. Guarde a chave em `CAKTO_WEBHOOK_SECRET`. O servidor exige os headers HMAC e timestamp do contrato oficial atual, sem fallback silencioso para payload não assinado.
4. Defina `CAKTO_ENABLED=true` e reinicie. Somente então os botões de compra e a cobrança de créditos são habilitados. Sem configuração, o piloto continua gratuito.
5. O cliente escolhe o plano, guarda o código privado de acesso mostrado e abre o checkout numa nova aba. O callback aleatório identifica a carteira no webhook; a página consulta a liberação. O redirect automático é opcional e depende da liberação da Cakto. Nunca confirme pagamento pela URL do navegador.
6. Valide um pagamento real, uma duplicação e um estorno antes de divulgar vendas. O evento de teste da plataforma não contém o callback aleatório da carteira e não concede acesso.

Persistência: `.local-billing/cakto.sqlite` (fora da pasta pública e do Git), com migração automática idempotente ao inicializar. Faça backup desse banco; a sessão WhatsApp não contém as compras. Não armazena CPF, cartão ou payload bruto. Intenções sem pagamento são removidas após 30 dias; comprovantes de conversão para entrega após 1 hora. Compras, carteiras e consumo são duráveis para preservar créditos e histórico de revogação.

O código privado é uma credencial de acesso ao saldo: quem o recebe pode usar a carteira. A recuperação entre aparelhos usa esse código, sem vincular nem acessar a conta WhatsApp do cliente.

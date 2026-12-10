# Base dos planos — Figuraria

Escopo desta etapa: catálogo, seção de preços e regras comerciais previstas. O checkout da Cakto será conectado depois. O criador e a entrega de testes continuam liberados. Não criar cobranças, habilitar recursos pagos ou anunciar confirmação de pagamento nesta etapa.

| Produto | Preço único | Créditos | Validade | Recursos previstos |
| --- | --- | --- | --- | --- |
| Pacote 15 | R$ 8,99 | 15, compartilhados entre estáticas, animadas e com som | Sem expiração | Site, áudio até 15 s, efeitos Esquilo/Estourado/Grave/1.4x |
| VIP vitalício | R$ 19,99 | Ilimitados | Acesso vitalício | Site, efeitos, áudio até 20 s |

Implementação:

1. Centralizar valores e benefícios em `src/catalog.ts`, sem dependência de banco nem credenciais.
2. Renderizar os dois cartões na página inicial com navegação para Planos. Identificar a seção como prévia de benefícios futuros e manter compras desativadas.
3. Disponibilizar o catálogo público para a futura integração com Cakto, sem endpoint de compra nesta etapa.
4. Verificar preços, formato de pagamento único e checkout desativado; revisar a página em computador e tela móvel.

Na integração futura, mapear cada ID interno ao produto correspondente da Cakto. Confirmar pagamento por webhook autenticado e consulta do provedor, validar produto/valor/moeda, aplicar eventos uma única vez e tratar reembolso/contestação. Vincular a compra ao WhatsApp confirmado antes de consumir créditos. Retorno do checkout e código de entrega não são prova de compra.

Os limites atuais de conversão continuam em 10 segundos. As durações de 15/20 segundos e o consumo permanente de créditos ainda precisam de implementação. Os efeitos de voz e a prévia do recorte estão disponíveis no editor. A criação por vídeo enviado diretamente ao WhatsApp foi removida do escopo VIP. A reprodução de som depende da versão do aplicativo. Não prometer ausência de filas, estabilidade permanente ou compatibilidade universal antes de validar essas condições.

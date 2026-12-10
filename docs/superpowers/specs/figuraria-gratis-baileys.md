# Figuraria com Baileys no Render Free

## Objetivo

Permitir que a Figuraria entregue figurinhas pelo número do operador usando uma conexão de aparelho vinculado Baileys, sem a Cloud API da Meta e sem um worker Render separado.

## Desenho

O serviço web Render inicia o Baileys e continua servindo o criador. O painel do operador fica em `/operator`, protegido por uma senha aleatória configurada em `LOCAL_WHATSAPP_ADMIN_SECRET`. O estado de autenticação do Baileys é salvo criptografado no PostgreSQL, para sobreviver à perda do filesystem efêmero do Render. A fila de pedidos e as proteções existentes continuam no código local.

## Requisitos

- Não usar Cloud API da Meta para entrega.
- Ativar o transporte `local-linked` no serviço Render.
- Exigir `DATABASE_URL` e um segredo do painel com pelo menos 32 caracteres aleatórios antes de iniciar a conexão.
- Criptografar credenciais e chaves Baileys em repouso usando uma chave derivada do segredo configurado; nunca expor chaves no painel ou nos logs.
- Disponibilizar o pareamento e as opções operacionais somente após autenticação, com cookie seguro, verificações de origem e limite de tentativas.
- Manter códigos de uso único, validade de 10 minutos, limites existentes e nenhuma resposta para mensagens pessoais inválidas.
- Preservar o painel local `127.0.0.1:3002` para desenvolvimento.
- Habilitar Cakto em configuração, mas exigir segredo de webhook e IDs/URLs reais das ofertas antes de confirmar compras.
- Documentar que Baileys é não oficial e que Render Free pode dormir; o PostgreSQL Render Free expira após 30 dias.

## Fora de escopo

- Criar credenciais Meta/Cakto ou parear o WhatsApp pelo usuário.
- Garantir disponibilidade 24/7 no plano gratuito.
- Enviar mensagens promocionais ou iniciar conversas sem pedido explícito do usuário.

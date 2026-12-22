# Migração do bot e conversão acelerada

O site continua no Render. O bot e as conversões do site usam o mesmo aplicativo e o mesmo conversor no VPS. A aplicação fica vinculada a `127.0.0.1:3000`. O Nginx publica somente saúde, conversão autenticada e painel do operador.

## Render

O site precisa das variáveis abaixo para encaminhar conversões. O token deve ser um valor aleatório forte com pelo menos 32 caracteres e precisa ser igual a `CONVERSION_SERVICE_TOKEN` no VPS.

```env
REMOTE_CONVERSION_URL=https://109.111.47.160
REMOTE_CONVERSION_TOKEN=<token forte compartilhado>
```

Depois que o bot estiver conectado e validado no VPS, desligue no serviço do Render:

```env
LOCAL_WHATSAPP_ENABLED=false
CAKTO_DELIVERY_WORKER_ENABLED=false
```

Isso mantém o site e seus webhooks ativos no Render, mas evita duas sessões do WhatsApp e dois consumidores da fila Cakto.

## VPS

`deploy/setup-vps.sh` instala Nginx e Certbot, permite somente SSH/HTTP/HTTPS no firewall, pede um certificado curto válido para o IP e configura renovação com recarga automática do Nginx. Certificados IP da Let's Encrypt são válidos por cerca de seis dias, então a renovação automática é obrigatória.

Crie `/opt/figuraria/.env` com permissão `0600`. Não envie o conteúdo pelo chat. Use no mínimo:

```env
APP_BASE_URL=https://figuraria.onrender.com
DATABASE_URL=<URL externa do Postgres do Render, com TLS>
LOCAL_WHATSAPP_ENABLED=false
LOCAL_WHATSAPP_REMOTE_ADMIN=true
LOCAL_WHATSAPP_ADMIN_SECRET=<valor atual configurado no Render>
CAKTO_DELIVERY_WORKER_ENABLED=false
CAKTO_DELIVERY_ENCRYPTION_KEY=<valor atual configurado no Render>
BREVO_API_KEY=<valor atual configurado no Render>
BREVO_SENDER_EMAIL=<valor atual configurado no Render>
CONVERSION_SERVICE_TOKEN=<token forte compartilhado>
HOST=0.0.0.0
PORT=3000
NODE_ENV=production
```

Mantenha `LOCAL_WHATSAPP_ENABLED=false` e `CAKTO_DELIVERY_WORKER_ENABLED=false` enquanto preparar e testar o conversor. O Postgres deve permitir o acesso externo somente do IP `/32` do VPS. A conexão pública do Render exige TLS. Copie a URL externa no Dashboard do Render e não use um IP resolvido anteriormente no lugar do hostname.

Depois de validar HTTPS e a conversão, desative o bot e o worker Cakto no Render. Em seguida, altere no VPS:

```env
LOCAL_WHATSAPP_ENABLED=true
CAKTO_DELIVERY_WORKER_ENABLED=true
```

Recrie o container com `docker compose -f /opt/figuraria/repo/deploy/figuraria-vps.compose.yml up -d --build` e confirme no painel `/operator` que o número está conectado, a proteção de sessão está ativa e as filas estão operacionais. Não inicie o bot no VPS enquanto a sessão do Render estiver ativa.

## Limites e retorno

O site tenta usar o VPS e recua para a conversão local no Render quando o endpoint não responde. A fila de mídia do VPS é compartilhada pelo site e pelo bot, preservando a sequência de trabalhos e evitando concorrência pesada. Qualidade, áudio, duração e algoritmo de codificação continuam no módulo de mídia existente.

O banco atual é gratuito e expira em 9 de janeiro de 2027. Ele permanece no Render porque também é usado pelo site. Planeje migrar/atualizar esse Postgres antes da expiração.

Para voltar as conversões para Render, remova `REMOTE_CONVERSION_URL` e `REMOTE_CONVERSION_TOKEN`. Para devolver o bot ao Render, pare o container do VPS antes de habilitar novamente `LOCAL_WHATSAPP_ENABLED` e `CAKTO_DELIVERY_WORKER_ENABLED` no Render.


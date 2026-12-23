# Figuraria

Criador responsivo de figurinhas para celular e computador. O editor de fotos permite escolher entre mostrar a imagem inteira ou preencher o quadro com corte, mudar a borda, arrastar, aplicar zoom e girar antes de exportar.

## Rodar o editor

Requisitos do editor local: Node.js 24 ou superior, FFmpeg e FFprobe. Para importar links do TikTok fora do Docker, instale Python 3.11+ e execute `python -m pip install "yt-dlp[default]==2026.12.06"`; configure `YT_DLP_BIN` se o executável não estiver no `PATH`. O editor de mídia funciona sem conta e sem banco de dados.

1. Execute `pnpm install --frozen-lockfile`.
2. Execute `pnpm build:whatsapp` para gerar o módulo de conexão do navegador. Se FFmpeg e FFprobe não estiverem no `PATH`, configure `FFMPEG_PATH` e `FFPROBE_PATH` no `.env`.
3. Execute `pnpm start` e abra [http://localhost:3001](http://localhost:3001). Para testar no celular, conecte-o à mesma rede Wi-Fi e abra `http://IP-DO-COMPUTADOR:3001`.

O editor cria WebP estático e animado. Na opção **Com som**, escolha um vídeo, corte um trecho de até 10 segundos e opcionalmente selecione uma faixa de áudio. A conversão gera WebP, OGG/Opus e MP4. O envio pelo aparelho conectado vincula áudio e animação experimentalmente; a reprodução depende do cliente WhatsApp. O MP4 também fica disponível para baixar.

### WhatsApp do serviço sem Cloud API

A página pública usa `receive.js`. O cliente cria no site e toca em **Receber no WhatsApp**; o site prepara um código de uso único de 10 minutos e abre a conversa com o número do serviço. Somente o operador conecta o WhatsApp Business do serviço. O cliente não faz pareamento nem fornece acesso à própria conta.

Em desenvolvimento local, ative `LOCAL_WHATSAPP_ENABLED=true` e rode `pnpm start`. Abra o painel loopback em [http://127.0.0.1:3002/](http://127.0.0.1:3002/) e conecte o aparelho do serviço. Essa porta não deve ser publicada pelo túnel. A sessão e a fila local ficam em `.local-whatsapp/`.

No Render, `render.yaml` ativa o modo Baileys e expõe o painel protegido em `/operator`. O Render gera `LOCAL_WHATSAPP_ADMIN_SECRET`; abra Environment no serviço, revele esse valor e use-o como senha do painel. Depois informe o número com DDI/DDD e confirme o código em **Aparelhos conectados → Conectar com número de telefone**. Não publique essa senha nem a sessão. A sessão Baileys fica cifrada no PostgreSQL por essa senha; mantenha-a estável após o pareamento. Se precisar apagá-la, use **Desconectar o serviço** no painel antes de trocar a senha.

Render Free pode suspender o serviço após 15 minutos sem tráfego, reiniciá-lo e apagar arquivos locais. A autenticação Baileys fica no PostgreSQL para sobreviver a isso; pedidos em andamento ficam em `/tmp` e podem precisar ser criados novamente após uma reinicialização. O PostgreSQL Free do Render expira após 30 dias. Planeje a atualização ou migração antes do vencimento. O plano Free não garante disponibilidade contínua.

Somente mensagens novas contendo exatamente um código existente e não usado são processadas. Grupos, canais, mensagens pessoais e histórico antigo não disparam respostas. Um código vincula-se ao primeiro remetente que o usa e gera uma única mensagem de figurinha (com som experimental, quando escolhido). O envio é registrado em SQLite antes da tentativa de publicação. Um resultado incerto não é reenviado automaticamente. O arquivamento acontece **após confirmação de entrega**, não após simples aceitação pelo servidor. Falha no arquivamento não provoca reenvio da figurinha.

Arquivar afeta a conversa inteira, inclusive o histórico pessoal com o mesmo contato. Uma mensagem pessoal que chega enquanto o pedido aguarda entrega preserva a conversa. Configure exceções em `LOCAL_WHATSAPP_EXCLUDED_PHONES` (números com DDI/DDD separados por vírgula); o painel permite desligar o arquivamento e pausar novos pedidos. O painel exibe apenas metadados de pedidos e contatos parcialmente ocultos, nunca conteúdos de conversas pessoais.

Proteções ativas: fila única, intervalo mínimo de 1,2 segundo entre envios, até 10 pedidos por cliente em 5 minutos, até 200 tentativas em 24 horas, 50 pedidos pendentes/64 MiB, expiração das mídias em 10 minutos, limpeza de metadados em 24 horas, parada após logout/recusa da sessão e reconexões limitadas. Os limites por cliente e por dia são configuráveis no `.env`. Baileys é uma integração não oficial e pode desconectar ou levar a restrições na conta; nunca usar para disparos, prospecção, mensagens não solicitadas ou recuperação automática de histórico.

No modo local, sessão e fila ficam em `.local-whatsapp/` (fora dos arquivos públicos e ignoradas pelo Git). Essa pasta contém chaves sensíveis e não deve ser compartilhada. No Render, o painel é remoto e protegido por senha; o estado Baileys é cifrado no PostgreSQL, enquanto a fila local é temporária. Apagar chaves locais não comprova revogação remota: confira também os aparelhos conectados no WhatsApp. O modo Baileys não aplica cotas comerciais; a compra Cakto e os créditos são configurados separadamente.

Ao usar Cloudflare Tunnel local, ative `TRUST_CLOUDFLARE_TUNNEL=true` para aplicar os limites HTTP por endereço real do cliente. O cabeçalho é aceito somente quando o proxy se conecta por loopback; não habilite atrás de um proxy arbitrário. O painel local usa cookie HttpOnly/SameSite, exige origem local nas alterações, rejeita cabeçalhos Host externos e não é servido pela porta pública.

Verificação automatizada: `node --env-file-if-exists=.env --test test/local-orders.test.ts test/whatsapp-transfer-ui.test.ts`. Pareamento, entrega e sincronização do arquivamento em aparelho físico dependem de validação com a conta do operador; os testes usam um transporte simulado e SQLite real. Referências: [Baileys](https://github.com/WhiskeySockets/Baileys), [arquivamento do WhatsApp](https://faq.whatsapp.com/1426887324388733/).

### Fluxo anterior: conta do cliente conectada (inativo)

O código `wa-ui.js` e `browser/` preserva o piloto de conexão do cliente, mas não é carregado na página pública atual. As chaves desse piloto ficam no IndexedDB do navegador; o servidor de conversão não armazena o histórico de conversas nem recebe essas chaves. A autorização de aparelho conectado permite receber e enviar mensagens e não é restrita a figurinhas.

### Transporte alternativo legado: Cloud API

O backend mantém um transporte alternativo via Cloud API, ativado quando `LOCAL_WHATSAPP_ENABLED=false`. Essa opção não é usada pelo Blueprint Render atual.

Esse transporte requer credenciais Meta, webhook, banco de dados e worker dedicado; não faz parte da configuração gratuita ativa.

A Cloud API confirma figurinhas estáticas e animadas. A entrega com som nativo por protocolo experimental não foi migrada para esse fluxo: no modo com som, figurinha, áudio e vídeo são mensagens separadas. Não anunciar como figurinha com áudio embutido. Referência: [mensagens de figurinha da Meta](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/sticker-messages/).

O cliente de aparelho vinculado fica em `browser/`, usa Baileys e é não oficial. Apagar chaves locais não comprova revogação remota; confira também os aparelhos conectados no WhatsApp.

Fotos, GIFs e vídeos são processados pelo FFmpeg no servidor, até 16 MB por arquivo. Use HTTPS no celular. O fluxo público ativo é: escolher mídia → criar → preparar código → enviar o código na conversa do serviço → receber e favoritar.

Referências investigadas: [exemplo oficial de importação iOS](https://github.com/WhatsApp/stickers/blob/main/iOS/WAStickersThirdParty/Interoperability.swift), [exemplo oficial Android](https://github.com/WhatsApp/stickers/tree/main/Android), [cliente Baileys](https://github.com/WhiskeySockets/Baileys) e [prova de conceito no navegador](https://github.com/sachiniiits/whatsapp-audio-sticker). O código de conexão deste projeto implementa seu próprio armazenamento, transporte e interface.

## Grupos

O envio automático em grupos começa desabilitado. Consulte [os requisitos oficiais e a configuração de destinos](docs/whatsapp.md). A publicação exige uma conta Meta elegível, um grupo próprio autorizado, a confirmação de uma figurinha de teste e a janela de mensagens do grupo.

## Assinaturas

As rotas do checkout usam Checkout hospedado da Stripe. Configure `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_ESSENCIAL` e `STRIPE_PRICE_ESTUDIO` para habilitar pagamentos. Sem essas credenciais, a página principal continua sendo o criador de figurinhas.

## Integração oficial do WhatsApp

| Recurso | Disponibilidade |
| --- | --- |
| Figurinha estática no privado | **Suportada** em WebP 512 × 512, até 100 KB. |
| Figurinha animada no privado | **Suportada** em WebP 512 × 512, até 500 KB sem áudio e até 900 KB com áudio no teste atual. O conversor limita a animação a 10 s e preserva a proporção com margens transparentes. |
| Figurinha com áudio embutido | **Indisponível na Cloud API.** Para uma origem com som, o serviço oferece áudio em outra mensagem ou vídeo MP4 curto com som. |
| Envio a grupos | **Condicionado** à Groups API em uma conta OBA, grupo criado pela integração, autorização para a conta, participação verificada, teste aprovado e janela de atendimento do grupo. Vem desligado. |
| Grupos pessoais ou em comunidades | **Indisponíveis na integração documentada.** O usuário pode encaminhar manualmente a figurinha recebida no privado. |
| Resposta fora da janela de 24 h | **Condicionada** a modelo pré-aprovado e opt-in. O serviço aguarda nova mensagem do cliente para entregar mídia dentro do prazo de retenção da fila. No grupo, janela fechada gera um aviso privado. |

Os limites e as condições foram verificados em 5 de dezembro de 2026. A documentação vigente inclui o envio de figurinhas estáticas e animadas, mesmo que páginas legadas tragam informações diferentes. [Mídia da Cloud API](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/media/) · [Mensagens de serviço](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages/) · [Duração e resolução](https://github.com/WhatsApp/stickers/blob/main/Android/README.md) · [Elegibilidade de grupos](https://developers.facebook.com/documentation/business-messaging/whatsapp/groups/)

Veja a [matriz de recursos e o procedimento de autorização de grupos](docs/whatsapp.md).

## Implantar com limites de memória

Requisitos: Node.js 24.12 ou superior, pnpm, PostgreSQL 17 e FFmpeg com FFprobe. O FFmpeg deve oferecer `libwebp`, `libwebp_anim`, `libx264`, `libopus` e AAC. Use `ffmpeg -encoders` para verificar os codecs.

1. Crie um banco PostgreSQL dedicado e uma conta de aplicação com acesso a ele. Copie `.env.example` para `.env` e preencha `DATABASE_URL` com a URL de conexão.
2. Instale dependências e aplique as migrações.

   ```sh
   pnpm install --frozen-lockfile
   pnpm migrate
   ```

3. Em terminais separados, rode `pnpm start` e `pnpm worker`. Abra [o painel local](http://localhost:3000/). `GET /health` indica que o servidor HTTP está acessível.

O worker processa uma conversão por vez. Cada chamada do FFmpeg tem limite de tempo, dimensões, tamanho, threads e alocação individual. Para limitar o total de memória ao processar arquivos de usuários, execute o worker em um contêiner. O exemplo abaixo usa um volume temporário em memória para o FFmpeg e um banco já acessível pelo contêiner.

```sh
docker build -t figuraria .
docker run --rm --env-file .env --memory=768m --cpus=2 --tmpfs /tmp:rw,noexec,nosuid,size=128m figuraria node src/worker.ts
```

Em Docker Desktop, ajuste `DATABASE_URL` para `host.docker.internal` se o banco estiver no host. Deixe `FFMPEG_PATH=ffmpeg` e `FFPROBE_PATH=ffprobe` no ambiente do contêiner.

## Fila, retenção e processamento

O backend guarda arquivos temporários apenas durante a conversão, aplica limites de duração, dimensão e tamanho e apaga os arquivos ao terminar. O navegador recebe os arquivos gerados como downloads. A opção com som devolve um WebP, um áudio OGG separado e um vídeo MP4 com áudio.

Os arquivos temporários são apagados ao terminar a conversão. Entregas pendentes expiram em sete dias. O worker limpa identificadores de webhooks, entregas, janelas e ciclos antigos após `RETENTION_DAYS` (8 a 365, padrão 30). Conta, preferências, assinatura corrente e destinos persistem enquanto cadastrados. Sessões e códigos expiram em sete dias e dez minutos, respectivamente. A Meta pode manter mídias enviadas por até 30 dias. [Retenção de mídia da Meta](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/media/)

## Verificação local

```sh
pnpm typecheck
pnpm test
```

Defina `TEST_DATABASE_URL` apontando para um PostgreSQL de teste com permissão de criar schemas para habilitar a suíte de integração. Ela cria um schema descartável por cenário. Sem essa variável, os testes que precisam de banco são marcados como ignorados. Use `FFMPEG_PATH` e `FFPROBE_PATH` se os executáveis não estiverem no PATH. Os testes não usam tokens reais, não publicam em grupos e não geram cobranças.

## Página do criador e exemplos

### Cakto e planos

O catálogo em `src/catalog.ts` contém o **Pacote 15 por R$ 8,99** e o **VIP vitalício por R$ 19,99**. O Blueprint Render ativa a integração Cakto, mas compras só ficam disponíveis após cadastrar no painel Render `CAKTO_WEBHOOK_SECRET`, `CAKTO_PACK_OFFER_ID` e `CAKTO_VIP_OFFER_ID` com os valores das ofertas e do webhook da conta. A Cakto não cobra mensalidade, mas desconta tarifas quando uma venda é aprovada. Em produção, o estado de carteiras, tentativas de checkout, compras, créditos e comprovantes fica no PostgreSQL configurado por `DATABASE_URL`; a migração `005-cakto-store.sql` é aplicada na inicialização do servidor. SQLite permanece disponível apenas para desenvolvimento e testes locais.

A página inicial usa `public/criador.html`, `public/app.css` e `public/app.js`. Os três exemplos sem marca d’água são trechos de Big Buck Bunny, da Blender Foundation (CC BY 3.0). Ficam em `public/examples`, com atribuição na galeria e origem no README da pasta. Toque em **Usar no editor** para carregar o exemplo com som; nenhum pedido é enviado automaticamente ao WhatsApp.

No piloto local, a entrega mostra **Código de uso único**, válido por 10 minutos. O navegador consulta apenas o estado desse código e só mostra **Figurinha já resgatada** após a confirmação de entrega do WhatsApp. A consulta não retorna número, conteúdo de conversa ou mídia. Falha de consulta ou confirmação apenas pelo servidor não conta como entrega. Recarregar a página encerra o acompanhamento visual; a proteção contra reutilização permanece no servidor.

Os MP4 de exemplo aceitam requisições HTTP Range para reprodução no Safari. A revisão visual foi feita no navegador de desktop e em janela de 390 px; isso não substitui um teste físico em cada versão de iOS e Android.

Ao reenviar um código em uma **nova mensagem no WhatsApp**, o piloto responde que a figurinha já foi resgatada se houver confirmação de entrega. Enquanto aguarda confirmação, informa que o código está em uso. Eventos duplicados do WhatsApp, inclusive o evento original de resgate, não geram avisos repetidos. A migração da tabela SQLite `order_notices` é automática; ela guarda identificadores de eventos em hash e tentativas de aviso por até 24 horas, sem o texto das conversas. Os avisos entram nos mesmos limites de envio do serviço e não são repetidos automaticamente após falha ou reinício.

O criador prepara o código automaticamente depois da conversão, sem enviar mensagens. O código aparece no site antes de **Abrir WhatsApp**, com botão **Copiar código** e alternativa de seleção manual quando o navegador bloqueia o clipboard. O link abre em uma nova aba (`target="_blank"`, `rel="noopener noreferrer"`), preservando o editor. O sistema operacional ainda pode encaminhar o link ao aplicativo WhatsApp instalado.

## Efeitos e prévia de vídeo

Escolha Com som para aplicar Normal, Esquilo, Estourado ou Grave. A opção 1.4x acelera vídeo e áudio juntos e também pode ser usada em animações sem som. Os botões enviam apenas IDs de uma lista fechada (`src/effects.ts`); filtros arbitrários não são aceitos.

Ao ajustar o início do trecho, o quadro do vídeo muda imediatamente. A faixa de miniaturas e os horários de início/fim ajudam no recorte. **Reproduzir trecho** chama `POST /api/preview`, que gera um MP4 temporário com os mesmos parâmetros e filtros da criação final. A prévia não cria pedido de entrega. Alterar início, duração, enquadramento, formato ou efeito invalida a prévia anterior. Cada prévia deve ser solicitada pelo botão; os sliders não disparam conversões a cada movimento.

O efeito 1.4x mantém o trecho selecionado em tempo de origem e reduz sua duração final: 7 segundos selecionados resultam em aproximadamente 5 segundos. Esquilo e Grave preservam a duração. Os efeitos também são aplicados ao áudio escolhido separadamente. A conversão segue limitada a 10 segundos de origem e 16 MB de mídia; há limite de duas conversões simultâneas no piloto e 12 pedidos de prévia por minuto por origem.

## Cakto e identidade visual

Checkout hospedado e concessão de créditos preparados. A ativação exige ofertas reais e webhook configurado; veja [docs/cakto.md](docs/cakto.md). Enquanto CAKTO_ENABLED=false, o piloto continua gratuito. Nunca aprove acesso por retorno do navegador.

Avatar para foto de perfil do WhatsApp: [branding/figuraria-whatsapp-1024.png](branding/figuraria-whatsapp-1024.png), 1024×1024, com margem para recorte circular.

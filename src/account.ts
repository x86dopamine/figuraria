import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { PoolClient } from 'pg';
import { pool, transaction } from './db.ts';
import { groupRoute, groupTargets } from './groups.ts';
import { catalog,renderPlanCatalog,renderVipOffer,renderPackAlternative } from './catalog.ts';
import {caktoReady} from './cakto.ts';

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const token = () => randomBytes(24).toString('hex');
const baseUrl = () => new URL(process.env.APP_BASE_URL || 'http://localhost:3000').origin;
const plansSql = 'SELECT id,name,price_cents,quota,animated,auto_publish,max_destinations FROM plans ORDER BY price_cents';
const cookieKey = (key: string) => (baseUrl().startsWith('https://') ? '__Host-' : '') + 'figuraria_' + key;

function readCookie(req: IncomingMessage, key: string) {
  const prefix = cookieKey(key) + '=';
  const value = (req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith(prefix))?.slice(prefix.length);
  return value && /^[0-9a-f]{48}$/.test(value) ? value : null;
}

function cookie(key: string, value: string, seconds: number) {
  const secure = baseUrl().startsWith('https://') ? '; Secure' : '';
  return `${cookieKey(key)}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${secure}`;
}

function json(res: ServerResponse, value: unknown, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

async function rawBody(req: IncomingMessage, limit: number) {
  const data: Buffer[] = [];
  let length = 0;
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk);
    length += bytes.length;
    if (length > limit) throw new HttpError(413, 'O conteúdo excedeu o limite.');
    data.push(bytes);
  }
  return Buffer.concat(data);
}

async function fields(req: IncomingMessage): Promise<Record<string, unknown>> {
  const bytes = await rawBody(req, 8192);
  try {
    const value = JSON.parse(bytes.toString());
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {}
  throw new HttpError(400, 'Confira os dados enviados.');
}

function sameOrigin(req: IncomingMessage) {
  if (req.headers.origin !== baseUrl()) throw new HttpError(403, 'A origem da solicitação é inválida.');
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    throw new HttpError(415, 'Envie dados em JSON.');
  }
}

async function startLogin(req: IncomingMessage, res: ServerResponse) {
  const { phone } = await fields(req);
  if (typeof phone !== 'string' || !/^\+?[1-9][\d .()-]{6,25}$/.test(phone)) throw new HttpError(400, 'Informe o número com código do país e DDD.');
  const number = phone.replace(/\D/g, '');
  if (!/^[1-9]\d{7,14}$/.test(number)) throw new HttpError(400, 'Confira o número e o código do país.');
  const browser = token(), command = token();
  await transaction(async (db: PoolClient) => {
    await db.query('DELETE FROM login_challenges WHERE expires_at <= now()');
    await db.query('DELETE FROM web_sessions WHERE expires_at <= now()');
    await db.query('DELETE FROM login_limits WHERE expires_at <= now()');
    for (const [key, max] of [[number, 6], [req.socket.remoteAddress || 'local', 180]] as const) {
      const result = await db.query(`INSERT INTO login_limits(key_hash,starts,expires_at)
        VALUES($1,1,now()+interval '10 minutes') ON CONFLICT(key_hash) DO UPDATE
        SET starts=login_limits.starts+1 WHERE login_limits.starts<$2 RETURNING starts`, [hash(key), max]);
      if (!result.rowCount) throw new HttpError(429, 'Limite de tentativas atingido. Tente novamente em 10 minutos.');
    }
    await db.query('INSERT INTO login_challenges(browser_hash,command_hash,phone) VALUES($1,$2,$3)', [hash(browser), hash(command), number]);
  });
  res.setHeader('Set-Cookie', cookie('challenge', browser, 600));
  const message = '!vincular ' + command;
  const bot = process.env.WHATSAPP_BOT_NUMBER || '';
  json(res, { command: message, url: /^\d{8,15}$/.test(bot) ? 'https://wa.me/' + bot + '?text=' + encodeURIComponent(message) : null });
}

// Called only with a sender from an authenticated private WhatsApp webhook.
export async function confirmPhone(db: PoolClient, phone: string, command: string): Promise<string | null> {
  if (!/^!vincular(?:\s|$)/i.test(command.trim())) return null;
  const supplied = /^!vincular\s+([a-f0-9]{48})$/i.exec(command.trim())?.[1];
  const invalid = 'Vínculo inválido ou expirado. Gere outro comando no painel para este número.';
  if (!supplied) return invalid;
  const reply = String(randomInt(0, 100_000_000)).padStart(8, '0');
  const matched = await db.query(`UPDATE login_challenges SET response_hash=$3
    WHERE command_hash=$1 AND phone=$2 AND expires_at>now() AND response_hash IS NULL RETURNING phone`,
    [hash(supplied.toLowerCase()), phone, hash(reply)]);
  if (!matched.rowCount) return invalid;
  await db.query(`INSERT INTO accounts(phone,last_inbound) VALUES($1,now())
    ON CONFLICT(phone) DO UPDATE SET last_inbound=greatest(accounts.last_inbound,excluded.last_inbound)`, [phone]);
  return `Seu código de acesso à Figuraria é ${reply}. Digite-o no navegador em que você pediu acesso. Não compartilhe este código.`;
}

async function finishLogin(req: IncomingMessage, res: ServerResponse) {
  const browser = readCookie(req, 'challenge');
  const { code } = await fields(req);
  if (!browser || typeof code !== 'string' || !/^\d{8}$/.test(code)) throw new HttpError(400, 'Digite os 8 números recebidos no WhatsApp.');
  const session = token();
  const ok = await transaction(async (db: PoolClient) => {
    const challenge = (await db.query(`UPDATE login_challenges SET attempts=attempts+1 WHERE browser_hash=$1
      AND response_hash IS NOT NULL AND expires_at>now() AND attempts<5 RETURNING phone,response_hash`, [hash(browser)])).rows[0];
    if (!challenge || !timingSafeEqual(Buffer.from(challenge.response_hash), Buffer.from(hash(code)))) return false;
    await db.query('DELETE FROM login_challenges WHERE browser_hash=$1', [hash(browser)]);
    await db.query('INSERT INTO web_sessions(token_hash,account_id) SELECT $1,id FROM accounts WHERE phone=$2', [hash(session), challenge.phone]);
    return true;
  });
  if (!ok) throw new HttpError(401, 'Código inválido ou expirado. Confira o código ou gere outro comando.');
  res.setHeader('Set-Cookie', [cookie('session', session, 7 * 86400), cookie('challenge', '', 0)]);
  json(res, { ok: true });
}

async function authenticated(req: IncomingMessage): Promise<string> {
  const session = readCookie(req, 'session');
  const account = session && (await pool.query('SELECT account_id FROM web_sessions WHERE token_hash=$1 AND expires_at>now()', [hash(session)])).rows[0];
  if (!account) throw new HttpError(401, 'Entre com seu WhatsApp para acessar o painel.');
  return account.account_id;
}

type Prices = Record<string, string>;
const prices = (): Prices => ({ essencial: process.env.STRIPE_PRICE_ESSENCIAL || '', estudio: process.env.STRIPE_PRICE_ESTUDIO || '' });
function billingReady() {
  const ids = Object.values(prices());
  return Boolean(process.env.STRIPE_SECRET_KEY && process.env.STRIPE_WEBHOOK_SECRET && ids.every(id => /^price_[\w]+$/.test(id)) && new Set(ids).size === ids.length);
}

interface Subscription {
  status: string;
  created: number;
  items: { data: Array<{ price: { id: string }; quantity: number; current_period_start: number; current_period_end: number }> };
}

export function subscriptionState(subscriptions: Subscription[], ids: Prices) {
  const states = subscriptions.map(s => {
    const item = s.items.data.length === 1 ? s.items.data[0] : undefined;
    const plan = item && item.quantity === 1 && Object.keys(ids).find(id => ids[id] && ids[id] === item.price.id);
    const valid = Boolean(plan && item && Number.isSafeInteger(item.current_period_start) && Number.isSafeInteger(item.current_period_end)
      && item.current_period_end > item.current_period_start);
    const status = valid ? s.status : 'inactive';
    return { status, plan: valid ? plan! : null, start: valid ? item!.current_period_start : null,
      end: valid ? item!.current_period_end : null, created: s.created };
  });
  const rank = (status: string) => ['active', 'trialing'].includes(status) ? 2 : ['past_due', 'unpaid', 'paused', 'incomplete'].includes(status) ? 1 : 0;
  states.sort((a, b) => rank(b.status) - rank(a.status) || b.created - a.created);
  const state = states[0];
  return { status: state?.status ?? 'inactive', plan: state?.plan ?? null, start: state?.start ?? null, end: state?.end ?? null };
}

export function verifyStripeSignature(body: Buffer, sig: string, secret: string, now = Math.floor(Date.now() / 1000)) {
  const parts = sig.split(',').map(x => x.trim());
  const t = parts.find(x => /^t=\d+$/.test(x))?.slice(2);
  if (!t || !secret || Math.abs(now - Number(t)) > 300) return false;
  const expected = createHmac('sha256', secret).update(t + '.').update(body).digest();
  return parts.some(p => /^v1=[0-9a-f]{64}$/.test(p) && timingSafeEqual(Buffer.from(p.slice(3), 'hex'), expected));
}

async function stripe<T>(path: string, data?: Record<string, string>, idempotency?: string): Promise<T> {
  if (!process.env.STRIPE_SECRET_KEY) throw new HttpError(503, 'A cobrança ainda não está configurada.');
  const headers: Record<string,string> = { Authorization: 'Bearer ' + process.env.STRIPE_SECRET_KEY, 'Stripe-Version': '2026-11-18.endive' };
  if (idempotency) headers['Idempotency-Key'] = idempotency;
  let response: Response;
  try {
    response = await fetch('https://api.stripe.com/v1/' + path, {
      method: data ? 'POST' : 'GET', headers, body: data && new URLSearchParams(data),
      redirect: 'error', signal: AbortSignal.timeout(10000)
    });
  } catch { throw new HttpError(502, 'A Stripe está indisponível. Tente novamente.'); }
  if (!response.ok) throw new HttpError(502, 'A Stripe não concluiu a solicitação. Tente novamente ou contate o suporte.');
  return await response.json() as T;
}

async function stripeSubscriptions(customer: string) {
  // Stripe lists newest first. Follow pagination so a past cancellation cannot hide a live subscription.
  let after = '';
  const all: Subscription[] = [];
  do {
    const query = new URLSearchParams({ customer, status: 'all', limit: '100' });
    if (after) query.set('starting_after', after);
    const page = await stripe<{ has_more: boolean; data: Array<Subscription & { id: string }> }>('subscriptions?' + query);
    all.push(...page.data);
    after = page.has_more ? page.data.at(-1)?.id || '' : '';
  } while (after);
  return all;
}

async function synchronize(db: PoolClient, accountId: string, customer: string) {
  const state = subscriptionState(await stripeSubscriptions(customer), prices());
  await db.query(`UPDATE accounts SET subscription_status=$2,plan_id=$3,period_start=to_timestamp($4),period_end=to_timestamp($5)
    WHERE id=$1`, [accountId,state.status,state.plan,state.start,state.end]);
}

async function webhook(req: IncomingMessage, res: ServerResponse) {
  if (!billingReady()) throw new HttpError(503, 'A cobrança ainda não está configurada.');
  const body = await rawBody(req, 1024 * 1024);
  if (!verifyStripeSignature(body, String(req.headers['stripe-signature'] || ''), process.env.STRIPE_WEBHOOK_SECRET!)) {
    throw new HttpError(400, 'Assinatura de evento inválida.');
  }
  const event = JSON.parse(body.toString());
  if (!/^(customer\.subscription\.|checkout\.session\.|invoice\.)/.test(event.type)) { json(res, { ok: true }); return; }
  const customer = event.data?.object?.customer;
  if (typeof customer === 'string' && typeof event.id === 'string') {
    await transaction(async (db: PoolClient) => {
      const fresh = await db.query('INSERT INTO stripe_events(event_id) VALUES($1) ON CONFLICT DO NOTHING RETURNING event_id', [event.id]);
      if (!fresh.rowCount) return;
      const account = (await db.query('SELECT id FROM accounts WHERE stripe_customer=$1 FOR UPDATE', [customer])).rows[0];
      if (account) await synchronize(db, account.id, customer);
    });
  }
  json(res, { ok: true });
}

type CheckoutSession = { id: string; status: string; url: string | null };

async function checkout(accountId: string, requested: unknown): Promise<string> {
  const ids = prices();
  if (!billingReady()) throw new HttpError(503, 'A cobrança ainda não está configurada.');
  if (typeof requested !== 'string' || !Object.hasOwn(ids, requested)) throw new HttpError(400, 'Selecione um dos planos disponíveis.');
  const localPlan = (await pool.query('SELECT price_cents FROM plans WHERE id=$1', [requested])).rows[0];
  const price = await stripe<{ active: boolean; unit_amount: number; currency: string; recurring?: { interval: string; interval_count: number } }>('prices/' + ids[requested]);
  if (!localPlan || !price.active || price.currency !== 'brl' || price.unit_amount !== localPlan.price_cents ||
    price.recurring?.interval !== 'month' || price.recurring.interval_count !== 1) {
    throw new HttpError(503, 'O preço mensal está em revisão. Tente novamente mais tarde.');
  }
  // Persist a stable attempt before calling Checkout so retries after an interrupted commit reuse the same session.
  for (let pass = 0; pass < 3; pass++) {
    await transaction(async (db: PoolClient) => {
      const a = (await db.query('SELECT stripe_customer,checkout_attempt FROM accounts WHERE id=$1 FOR UPDATE', [accountId])).rows[0];
      if (!a.stripe_customer) {
        const customer = await stripe<{id: string}>('customers', { 'metadata[account_id]': accountId }, 'figuraria-customer-' + accountId);
        await db.query('UPDATE accounts SET stripe_customer=$2 WHERE id=$1', [accountId,customer.id]);
      }
      if (!a.checkout_attempt) await db.query('UPDATE accounts SET checkout_attempt=gen_random_uuid(),checkout_plan=$2 WHERE id=$1', [accountId,requested]);
    });
    const url = await transaction(async (db: PoolClient) => {
      const a = (await db.query('SELECT stripe_customer,checkout_attempt,checkout_plan,checkout_session FROM accounts WHERE id=$1 FOR UPDATE', [accountId])).rows[0];
      if (!a.checkout_attempt) return null;
      const subscriptions = await stripeSubscriptions(a.stripe_customer);
      if (subscriptions.some(sub => !['canceled', 'incomplete_expired'].includes(sub.status))) return 'portal';
      let session: CheckoutSession;
      if (a.checkout_session) session = await stripe<CheckoutSession>('checkout/sessions/' + a.checkout_session);
      else {
        session = await stripe<CheckoutSession>('checkout/sessions', { customer: a.stripe_customer, mode: 'subscription', locale: 'pt-BR',
          'payment_method_types[0]': 'card',
          'line_items[0][price]': ids[a.checkout_plan], 'line_items[0][quantity]': '1', client_reference_id: accountId,
          success_url: baseUrl() + '/?checkout=concluido', cancel_url: baseUrl() + '/?checkout=cancelado' }, 'figuraria-checkout-' + a.checkout_attempt);
        await db.query('UPDATE accounts SET checkout_session=$2 WHERE id=$1', [accountId,session.id]);
      }
      if (session.status === 'open' && a.checkout_plan === requested && session.url) return session.url;
      if (session.status === 'open') await stripe('checkout/sessions/' + session.id + '/expire', {});
      await db.query('UPDATE accounts SET checkout_session=NULL,checkout_attempt=NULL,checkout_plan=NULL WHERE id=$1', [accountId]);
      return null;
    });
    if (url === 'portal') return portal(accountId);
    if (url) return url;
  }
  throw new HttpError(409, 'O plano selecionado mudou. Atualize o painel e tente novamente.');
}

async function portal(accountId: string) {
  if (!billingReady()) throw new HttpError(503, 'A cobrança ainda não está configurada.');
  const customer = (await pool.query('SELECT stripe_customer FROM accounts WHERE id=$1', [accountId])).rows[0]?.stripe_customer;
  if (!customer) throw new HttpError(409, 'Escolha um plano para iniciar sua assinatura.');
  const session = await stripe<{url: string}>('billing_portal/sessions', { customer, return_url: baseUrl() + '/' });
  return session.url;
}

async function dashboard(accountId: string) {
  const result = await pool.query(`SELECT a.phone,a.plan_id,a.subscription_status,a.period_start,a.period_end,a.paused,a.audio_mode,a.delivery_mode,
    a.stripe_customer IS NOT NULL AS has_billing,p.name AS plan_name,p.quota,p.auto_publish,coalesce(u.used,0) AS used,
    coalesce(a.subscription_status='active' AND a.period_start<=now() AND a.period_end>now(),false) AS active
    FROM accounts a LEFT JOIN plans p ON p.id=a.plan_id
    LEFT JOIN usage_cycles u ON u.account_id=a.id AND u.period_start=a.period_start WHERE a.id=$1`, [accountId]);
  return { account: result.rows[0], plans: (await pool.query(plansSql)).rows, billingReady: billingReady() };
}

async function preferences(id: string, data: Record<string, unknown>) {
  const { paused, audio_mode, delivery_mode } = data;
  if (typeof paused !== 'boolean' || !['silent','separate','video'].includes(String(audio_mode)) ||
    !['private','group','both'].includes(String(delivery_mode))) throw new HttpError(400, 'Confira suas preferências.');
  if (delivery_mode !== 'private') {
    if (!(await groupTargets(pool,id)).length) throw new HttpError(409, 'Ative um destino testado no seu plano antes de publicar em grupo.');
  }
  await pool.query('UPDATE accounts SET paused=$2,audio_mode=$3,delivery_mode=$4 WHERE id=$1', [id,paused,audio_mode,delivery_mode]);
}

const assets: Record<string, [string, string]> = {
  '/figuraria-natal.png': ['figuraria-natal.png','image/png'],
  '/vip-notice.png':['vip-notice.png','image/png'],
  '/figuraria-logo.svg':['figuraria-logo.svg','image/svg+xml'], '/figuraria-mark.svg':['figuraria-mark.svg','image/svg+xml'],
  '/upgrade-vip.jpg':['upgrade-vip.jpg','image/jpeg'],
  '/billing.js':['billing.js','application/javascript'],
  '/examples/sirene-cachorro.mp4':['examples/sirene-cachorro.mp4','video/mp4'],
  '/examples/sirene-cachorro.jpg':['examples/sirene-cachorro.jpg','image/jpeg'],
  '/examples/sirene-cachorro.png':['examples/sirene-cachorro.png','image/png'],
  '/examples/figuraria-uso-real.mp4':['examples/figuraria-uso-real.mp4','video/mp4'],
  '/examples/figuraria-uso-real.jpg':['examples/figuraria-uso-real.jpg','image/jpeg'],
  '/examples/aooo-potencia.mp4':['examples/aooo-potencia.mp4','video/mp4'],
  '/examples/aooo-potencia.jpg':['examples/aooo-potencia.jpg','image/jpeg'],
  '/examples/aooo-potencia.png':['examples/aooo-potencia.png','image/png'],
  '/examples/cachorro-panela.mp4':['examples/cachorro-panela.mp4','video/mp4'],
  '/examples/cachorro-panela.jpg':['examples/cachorro-panela.jpg','image/jpeg'],
  '/examples/cachorro-panela.png':['examples/cachorro-panela.png','image/png'],
  '/catalogo': ['catalogo.html','text/html'], '/catalogo.css': ['catalogo.css','text/css'], '/catalogo.js': ['catalogo.js','application/javascript'],
  '/criador.html': ['criador.html','text/html'], '/app.css': ['app.css','text/css'], '/app.js': ['app.js','application/javascript'],
  '/plan-comparison.css': ['plan-comparison.css','text/css'],
  '/showcase.css': ['showcase.css','text/css'], '/showcase.js': ['showcase.js','application/javascript'],
  '/upsell': ['upsell.html','text/html'], '/upsell.css': ['upsell.css','text/css'], '/upsell.js': ['upsell.js','application/javascript'],
  '/obrigado': ['obrigado.html','text/html'],
  '/pacote-10': ['pacote-10.html','text/html'],
  '/obrigado-pacote-10': ['obrigado-pacote-10.html','text/html'],
  '/wa-ui.js': ['wa-ui.js','application/javascript'], '/receive.js': ['receive.js','application/javascript'],
  '/previa': ['criador.html','text/html'], '/preview.js': ['preview.js','application/javascript']
};
const endpoints = new Set(['/api/auth/start','/api/auth/finish','/api/auth/logout','/api/account','/api/plans',
  '/api/preferences','/api/billing/checkout','/api/billing/portal','/webhooks/stripe']);

export async function accountRoute(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const path = url.pathname;
  if(path==='/api/catalog'){
    if(req.method!=='GET')json(res,{error:'Método inválido.'},405);
    else json(res,{...catalog,benefitsStatus:caktoReady()?'active':'planned',checkout:{provider:'cakto',enabled:caktoReady()}});
    return true;
  }
  const whatsappAsset=/^\/wa\/[a-zA-Z0-9_.-]+\.js$/.test(path)
  if (!Object.hasOwn(assets,path) && !whatsappAsset && !endpoints.has(path) && !/^\/api\/groups(?:\/|$)/.test(path)) return false;
  try {
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    if (Object.hasOwn(assets,path)||whatsappAsset) {
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405,'Método inválido.');
      const [file, mime] = whatsappAsset?[path.slice(1),'application/javascript']:assets[path];
      let bytes = await readFile(new URL('../public/' + file, import.meta.url));
      if(file==='criador.html')bytes=Buffer.from(bytes.toString('utf8').replace('<!-- plan-catalog -->',renderPlanCatalog()));
      if(file==='upsell.html')bytes=Buffer.from(bytes.toString('utf8').replace('<!-- vip-offer -->',renderVipOffer()).replace('<!-- pack-alternative -->',renderPackAlternative()));
      if (path === '/previa') {
        const html = bytes.toString('utf8')
          .replace('/wa-ui.js','/preview.js')
          .replace('<title>Figuraria · Seu estúdio de figurinhas</title>','<title>Figuraria · Prévia visual</title>')
          .replace('<p>Conexão não oficial, sujeita a restrições do WhatsApp.</p>','')
          .replace('id="wa-phone"','id="wa-phone" disabled')
          .replace('id="wa-connect"','id="wa-connect" disabled')
          .replace('Você também pode criar e baixar arquivos sem conectar.','Prévia visual: conexão com WhatsApp desativada. Você pode criar e baixar arquivos.')
        bytes = Buffer.from(html)
      }
      res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' wss://web.whatsapp.com https://web.whatsapp.com https://*.whatsapp.net https://*.whatsapp.com; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
      if(path === '/previa') res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
      if(mime==='video/mp4'){
        res.setHeader('Accept-Ranges','bytes');
        if(req.headers.range){
          const match=/^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
          const length=bytes.length;
          const start=match?.[1]?Number(match[1]):match?.[2]?Math.max(0,length-Number(match[2])):NaN;
          const end=match?.[1]&&match[2]?Math.min(length-1,Number(match[2])):length-1;
          if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>end||start>=length){
            res.writeHead(416,{'Content-Range':`bytes */${length}`});res.end();return true;
          }
          res.writeHead(206,{'Content-Type':mime,'Content-Range':`bytes ${start}-${end}/${length}`,'Content-Length':end-start+1,'Cache-Control':'no-cache'});
          res.end(req.method==='HEAD'?undefined:bytes.subarray(start,end+1));return true;
        }
      }
      res.writeHead(200, { 'Content-Type': /^(image|video)\//.test(mime)?mime:mime + '; charset=utf-8', 'Content-Length':bytes.length,'Cache-Control': 'no-cache' });
      res.end(req.method === 'HEAD' ? undefined : bytes);
      return true;
    }
    const isRead = ['/api/account','/api/plans','/api/groups'].includes(path);
    if (req.method !== (isRead ? 'GET' : 'POST')) throw new HttpError(405,'Método inválido.');
    if (path === '/webhooks/stripe') await webhook(req,res);
    else {
      if (!isRead) sameOrigin(req);
      if (path === '/api/auth/start') await startLogin(req,res);
      else if (path === '/api/auth/finish') await finishLogin(req,res);
      else if (path === '/api/plans') json(res, { plans: (await pool.query(plansSql)).rows });
      else {
        const id = await authenticated(req);
        if (path === '/api/account') json(res, await dashboard(id));
        else if (path === '/api/auth/logout') {
          await pool.query('DELETE FROM web_sessions WHERE token_hash=$1', [hash(readCookie(req,'session')!)]);
          res.setHeader('Set-Cookie',cookie('session','',0));
          json(res, { ok: true });
        } else if (path === '/api/preferences') {
          await preferences(id,await fields(req));
          json(res,{ok:true});
        } else if (path === '/api/billing/checkout') json(res,{ url: await checkout(id,(await fields(req)).plan) });
        else if (path === '/api/billing/portal') json(res,{ url: await portal(id) });
        else if (!await groupRoute(req,res,url,id)) throw new HttpError(404,'Destino não encontrado.');
      }
    }
  } catch (error) {
    if (!(error instanceof HttpError)) console.error('account request failed', { path, type: error instanceof Error ? error.name : 'unknown' });
    json(res,{error: error instanceof HttpError ? error.message : 'Serviço temporariamente indisponível.'}, error instanceof HttpError ? error.status : 500);
  }
  return true;
}

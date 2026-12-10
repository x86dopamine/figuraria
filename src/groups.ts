import type { IncomingMessage, ServerResponse } from 'node:http';
import type { PoolClient } from 'pg';
import { pool, transaction } from './db.ts';
import { graphGet, sendMessage, uploadMedia } from './whatsapp.ts';

type DB = Pick<PoolClient, 'query'>;
type Action = 'link' | 'test' | 'enable' | 'pause' | 'unlink';
const enabled = () => process.env.GROUPS_ENABLED === 'true' && !!process.env.WA_PHONE_NUMBER_ID;
const windowSql = "coalesce(last_inbound_at > clock_timestamp() - interval '24 hours', false)";
const scope = 'account_id=$1 AND business_phone_id=$2 AND group_id=$3';
const resetLink = "linked_at=NULL, paused=true, test_status='untested', test_wamid=NULL";
// An original 512 × 512 transparent, static WebP of a white check mark.
const testSticker = Buffer.from('UklGRnoAAABXRUJQVlA4TG4AAAAv/8F/EBcgEEjiXn4NAUGR/6MJBJI89+d4/gP+FShu2zbKklnSexrN1bci+j8Bgf/rdS6n0/lcTt/Ff4AvLe/Lcr6X5SrndWnnqJ3TZbnLZ43ldP6tnuv5Oo3ndt5pLY/zc/ZGO3/z98R4/sb5AQ==', 'base64');

const digits = (value: unknown) => typeof value === 'string' ? value.replace(/^\+/, '') : '';

export function memberInActiveGroup(group: any, id: string, phone: string): boolean {
  const subscriber = digits(phone);
  return /^\d{6,15}$/.test(subscriber) && group?.id === id && group.messaging_product === 'whatsapp'
    && group.suspended === false && Array.isArray(group.participants)
    && group.participants.some((p: any) => digits(p?.wa_id) === subscriber);
}

// Use the configured business number's own group list. A token can cover several numbers.
async function businessOwnsGroup(id: string): Promise<boolean> {
  let cursor = '';
  const seen = new Set<string>();
  do {
    const params = new URLSearchParams({limit:'1024'});
    if (cursor) params.set('after', cursor);
    const page = await graphGet(process.env.WA_PHONE_NUMBER_ID + '/groups?' + params);
    if (!Array.isArray(page?.data?.groups)) return false;
    if (page.data.groups.some((g: any) => g?.id === id)) return true;
    cursor = page.paging?.next && page.paging?.cursors?.after;
    if (typeof cursor !== 'string' || !cursor || seen.has(cursor)) return false;
    seen.add(cursor);
  } while (seen.size < 11); // 10,000 official groups per number, 1,024 entries per page.
  return false;
}

async function confirmGroup(id: string, phone: string): Promise<boolean> {
  if (!(await businessOwnsGroup(id))) return false;
  const info = await graphGet(encodeURIComponent(id) + '?fields=subject,suspended,participants');
  return memberInActiveGroup(info, id, phone);
}

async function eligibleGroups(client: DB, accountId: string) {
  if (!enabled()) return [];
  const {rows} = await client.query(`
    SELECT d.group_id, a.phone, a.delivery_mode, ${windowSql} AS window_open
    FROM group_destinations d JOIN accounts a ON a.id=d.account_id JOIN plans p ON p.id=a.plan_id
    WHERE a.id=$1 AND d.business_phone_id=$2 AND NOT a.paused AND NOT d.paused
      AND d.linked_at IS NOT NULL AND d.test_status='passed' AND p.auto_publish
      AND a.subscription_status='active' AND a.period_end>clock_timestamp()
    ORDER BY d.linked_at, d.group_id
    LIMIT (SELECT p.max_destinations FROM plans p JOIN accounts a ON a.plan_id=p.id WHERE a.id=$1)
  `, [accountId, process.env.WA_PHONE_NUMBER_ID]);
  return rows;
}

export async function groupTargets(client: DB, accountId: string): Promise<string[]> {
  return (await eligibleGroups(client, accountId)).map(row => row.group_id);
}

export async function groupCanSend(client: DB, accountId: string, id: string): Promise<boolean> {
  const dest = (await eligibleGroups(client, accountId)).find(row => row.group_id === id);
  if (!dest?.window_open || !['both', 'group'].includes(dest.delivery_mode)) return false;
  try { return await confirmGroup(id, dest.phone); }
  catch { return false; }
}

class GroupError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function requestGroupId(req: IncomingMessage): Promise<string> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > 2048) throw new GroupError(413, 'Pedido muito grande.');
    chunks.push(bytes);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* rejected below */ }
  if (typeof body?.id !== 'string' || !/^[A-Za-z0-9_+=/-]{1,512}$/.test(body.id))
    throw new GroupError(400, 'Selecione um grupo autorizado na lista.');
  return body.id;
}

async function changeGroup(client: DB, accountId: string, id: string, action: Action) {
  const args = [accountId, process.env.WA_PHONE_NUMBER_ID, id];
  const account = (await client.query(`SELECT a.phone, NOT a.paused AND a.subscription_status='active'
    AND a.period_end>clock_timestamp() AND p.auto_publish AS entitled, p.max_destinations
    FROM accounts a LEFT JOIN plans p ON p.id=a.plan_id WHERE a.id=$1 FOR UPDATE OF a`, [accountId])).rows[0];
  const dest = (await client.query(`SELECT *, ${windowSql} AS window_open,
    test_requested_at>clock_timestamp()-interval '5 minutes' AS recent FROM group_destinations
    WHERE ${scope} FOR UPDATE`, args)).rows[0];
  if (!account || !dest) throw new GroupError(404, 'Grupo sem autorização para esta conta.');
  if (action === 'pause' || action === 'unlink') {
    const changes = action === 'unlink' ? resetLink : 'paused=true';
    await client.query('UPDATE group_destinations SET ' + changes + ' WHERE ' + scope, args);
    return {message:action === 'unlink' ? 'Destino desvinculado.' : 'Publicação neste grupo pausada.'};
  }
  if (!enabled() || !account.entitled || account.max_destinations < 1)
    throw new GroupError(403, 'Este plano ou conta não tem publicação em grupos disponível.');
  if (action !== 'link' && !dest.linked_at) throw new GroupError(409, 'Vincule o grupo primeiro.');
  if (action === 'enable' && dest.test_status !== 'passed')
    throw new GroupError(409, 'Aguarde a confirmação de entrega da figurinha de teste.');
  if (action === 'test') {
    if (!dest.window_open) throw new GroupError(409, 'Peça a um participante que envie uma mensagem no grupo para abrir a janela de 24 horas.');
    if (dest.recent) throw new GroupError(429, 'Aguarde cinco minutos entre os testes deste destino.');
  }
  if (action === 'link' && !dest.linked_at || action === 'enable' && dest.paused) {
    const countFilter = action === 'enable' ? ' AND NOT paused' : '';
    const {rows} = await client.query(`SELECT count(*)::integer AS used FROM group_destinations
      WHERE account_id=$1 AND business_phone_id=$2 AND linked_at IS NOT NULL ${countFilter}`, args.slice(0,2));
    if (rows[0].used >= account.max_destinations) throw new GroupError(409, 'O limite de destinos do seu plano foi atingido.');
  }
  let permission;
  try { permission = await confirmGroup(id, account.phone); }
  catch { throw new GroupError(502, 'Não foi possível consultar a permissão do grupo no WhatsApp. Tente novamente.'); }
  if (!permission) throw new GroupError(403, 'A empresa, a participação do seu número ou a disponibilidade do grupo não foi confirmada.');

  if (action === 'link') {
    await client.query(`UPDATE group_destinations SET linked_at=coalesce(linked_at,now()) WHERE ${scope}`, args);
    return {message: 'Destino vinculado.'};
  }
  if (action === 'enable') {
    await client.query(`UPDATE group_destinations SET paused=false WHERE ${scope}`, args);
    return {message: 'Publicação neste grupo ativada.'};
  }
  let wamid: string;
  try {
    const media = await uploadMedia(testSticker, 'image/webp');
    wamid = await sendMessage(id, 'group', 'sticker', media);
  } catch {
    await client.query(`UPDATE group_destinations SET paused=true, test_status='failed', test_wamid=NULL,
      test_requested_at=now() WHERE ${scope}`, args);
    return {error:'Não foi possível confirmar o envio do teste. O grupo continua pausado.'};
  }
  await client.query(`UPDATE group_destinations SET paused=true, test_status='pending', test_wamid=$4,
    test_requested_at=now() WHERE ${scope}`, [...args, wamid]);
  return {message:'Figurinha de teste enviada. Atualize a lista para consultar a confirmação de entrega.'};
}

/** Called after authentication and same-origin checks. The request body is still unread. */
export async function groupRoute(req: IncomingMessage, res: ServerResponse, url: URL, accountId: string): Promise<boolean> {
  if (url.pathname !== '/api/groups' && !url.pathname.startsWith('/api/groups/')) return false;
  const reply = (status: number, value: unknown) => {
    res.writeHead(status, {'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store'});
    res.end(JSON.stringify(value));
  };
  try {
    if (req.method === 'GET' && url.pathname === '/api/groups') {
      const {rows} = await pool.query(`SELECT group_id AS id, name, linked_at IS NOT NULL AS linked,
        paused, test_status AS "testStatus", ${windowSql} AS "windowOpen"
        FROM group_destinations WHERE account_id=$1 AND business_phone_id=$2 ORDER BY name, group_id`,
        [accountId, process.env.WA_PHONE_NUMBER_ID]);
      reply(200, {enabled:enabled(), groups:rows});
      return true;
    }
    const action = url.pathname.slice('/api/groups/'.length) as Action;
    if (req.method !== 'POST' || !['link','test','enable','pause','unlink'].includes(action))
      throw new GroupError(404, 'Ação de grupo desconhecida.');
    const id = await requestGroupId(req);
    const result = await transaction(client => changeGroup(client, accountId, id, action));
    if (result.error) reply(502, {error:result.error});
    else reply(200, {ok:true, message:result.message});
  } catch (err) {
    if (!(err instanceof GroupError)) throw err;
    reply(err.status, {error:err.message});
  }
  return true;
}

/** Consume changes only after verifying Meta's signature. No group message content is stored. */
export async function groupInbound(client: DB, change: any): Promise<void> {
  const value = change?.value;
  const business = process.env.WA_PHONE_NUMBER_ID;
  if (!business || value?.metadata?.phone_number_id !== business) return;
  if (change.field === 'messages') {
    for (const message of value.messages || []) {
      const timestamp = Number(message?.timestamp);
      if (!message?.group_id || !message.id || !(message.from || message.from_user_id)
        || !message.type || message.type === 'system' || !Number.isSafeInteger(timestamp)
        || timestamp <= 0 || timestamp > Math.floor(Date.now()/1000)+60) continue;
      await client.query(`UPDATE group_destinations SET last_inbound_at=greatest(last_inbound_at,
        least(to_timestamp($3),clock_timestamp())) WHERE business_phone_id=$1 AND group_id=$2`,
        [business, message.group_id, timestamp]);
    }
    for (const status of value.statuses || []) {
      if (status?.recipient_type !== 'group' || !status.recipient_id || !status.id
        || !['delivered','read','failed'].includes(status.status)) continue;
      // Serialize with a synchronous test send. Meta can post a receipt before our send transaction commits.
      const key = [business, status.recipient_id];
      await client.query('SELECT account_id FROM group_destinations WHERE business_phone_id=$1 AND group_id=$2 ORDER BY account_id FOR UPDATE', key);
      const next = status.status === 'failed' ? 'failed' : 'passed';
      await client.query(`UPDATE group_destinations SET test_status=$4 WHERE business_phone_id=$1
        AND group_id=$2 AND test_wamid=$3 AND test_status='pending'`, [...key,status.id,next]);
    }
  }
  for (const event of value.groups || []) {
    const key = [business,event.group_id];
    if (change.field === 'group_lifecycle_update' && event.type === 'group_delete' && !event.errors?.length) {
      await client.query('DELETE FROM group_destinations WHERE business_phone_id=$1 AND group_id=$2', key);
    } else if (change.field === 'group_status_update' && event.type === 'group_suspend') {
      await client.query(`UPDATE group_destinations SET ${resetLink} WHERE business_phone_id=$1 AND group_id=$2`, key);
    } else if (change.field === 'group_participants_update' && event.type === 'group_participants_remove') {
      const removed = (event.removed_participants || []).map((p: any) => digits(p.wa_id ?? p.input)).filter(Boolean);
      if (removed.length) await client.query(`UPDATE group_destinations d SET ${resetLink}
        FROM accounts a WHERE d.account_id=a.id AND d.business_phone_id=$1 AND d.group_id=$2
        AND ltrim(a.phone, '+')=ANY($3::text[])`, [...key, removed]);
    } else if (change.field === 'group_settings_update' && typeof event.subject === 'string' && !event.errors?.length) {
      await client.query('UPDATE group_destinations SET name=$3 WHERE business_phone_id=$1 AND group_id=$2', [...key,event.subject]);
    }
  }
}

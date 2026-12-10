import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { accountRoute, subscriptionState, verifyStripeSignature } from '../src/account.ts';

test('webhook accepts a rotating signing key and rejects old or modified bytes', () => {
  const body = Buffer.from('{"id":"evt_123"}');
  const timestamp = 1700000000;
  const signature = createHmac('sha256', 'whsec_test').update(timestamp + '.').update(body).digest('hex');
  const header = `t=${timestamp},v1=${'0'.repeat(64)},v1=${signature}`;
  assert.equal(verifyStripeSignature(body, header, 'whsec_test', timestamp), true);
  assert.equal(verifyStripeSignature(Buffer.from('{}'), header, 'whsec_test', timestamp), false);
  assert.equal(verifyStripeSignature(body, header, 'whsec_test', timestamp + 301), false);
});

test('billing chooses the current paid plan after a previous subscription is canceled', () => {
  const item = (price: string) => ({ price: { id: price }, quantity: 1, current_period_start: 100, current_period_end: 200 });
  const sub = (status: string, price: string, created: number) => ({ status, created, items: { data: [item(price)] } });
  const prices = { essencial: 'price_1', estudio: 'price_2' };
  assert.deepEqual(subscriptionState([sub('canceled', 'price_1', 10), sub('active', 'price_2', 20)], prices),
    { status: 'active', plan: 'estudio', start: 100, end: 200 });
  assert.equal(subscriptionState([sub('active', 'price_other', 30)], prices).plan, null);
  assert.equal(subscriptionState([sub('past_due', 'price_1', 40)], prices).status, 'past_due');
});

test('dashboard routes require a session and reject cross-origin account changes', async t => {
  const server = createServer(async (req, res) => {
    await accountRoute(req, res, new URL(req.url!, 'http://localhost'));
  }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const base = 'http://127.0.0.1:' + addr.port;
  const dashboard = await fetch(base + '/api/account');
  assert.equal(dashboard.status, 401);
  const attack = await fetch(base + '/api/auth/start', {
    method: 'POST', headers: { origin: 'https://unrelated.example', 'content-type': 'application/json' }, body: '{}'
  });
  assert.equal(attack.status, 403);
});

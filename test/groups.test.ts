import { strict as assert } from 'node:assert';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import pg from 'pg';

const testUrl = process.env.TEST_DATABASE_URL;
const schema = 'groups_' + randomUUID().replaceAll('-', '');
if (testUrl) {
  process.env.DATABASE_URL = testUrl;
  process.env.PGOPTIONS = '-c search_path=' + schema;
}
const { memberInActiveGroup, groupTargets, groupCanSend, groupInbound, groupRoute } = await import('../src/groups.ts');

test('requires an active official group and the verified subscriber among its participants', () => {
  const official = { id: 'grp1', messaging_product: 'whatsapp', suspended: false, participants: [{ wa_id: '5585999999999' }] };
  assert.equal(memberInActiveGroup(official, 'grp1', '+5585999999999'), true);
  assert.equal(memberInActiveGroup(official, 'other', '+5585999999999'), false);
  assert.equal(memberInActiveGroup(official, 'grp1', '+5585888888888'), false);
  assert.equal(memberInActiveGroup({ ...official, suspended: true }, 'grp1', '+5585999999999'), false);
  assert.equal(memberInActiveGroup({ ...official, suspended: undefined }, 'grp1', '+5585999999999'), false);
  assert.equal(memberInActiveGroup({ ...official, participants: [{ user_id: 'US.123' }] }, 'grp1', '+5585999999999'), false);
});

test('disabled groups produce no automatic targets or eligibility checks', async () => {
  const previous = process.env.GROUPS_ENABLED;
  delete process.env.GROUPS_ENABLED;
  try {
    const db = { query: async () => { throw Error('unexpected group access'); } };
    assert.deepEqual(await groupTargets(db, 'account1'), []);
    assert.equal(await groupCanSend(db, 'account1', 'group1'), false);
  } finally {
    if (previous !== undefined) process.env.GROUPS_ENABLED = previous;
  }
});

test('private messages and messages from another business cannot refresh a group window', async () => {
  process.env.WA_PHONE_NUMBER_ID = '999';
  const db = { query: async () => { throw Error('unexpected group update'); } };
  await groupInbound(db, {field: 'messages', value: {metadata: {phone_number_id: 'another-business'}, messages: [
    {from:'5585999999999', group_id:'g1', timestamp:'1730000000', type:'text'}
  ]}});
  await groupInbound(db, {field: 'messages', value: {metadata: {phone_number_id: '999'}, messages: [
    {id:'original',from:'5585999999999', timestamp:'1730000000', type:'text'}
  ]}});
});

test('group lifecycle enforces grants, receipt, live membership and an independent window', {skip:!testUrl}, async t => {
  const {pool, transaction} = await import('../src/db.ts');
  const admin = new pg.Pool({connectionString:testUrl});
  await admin.query('CREATE SCHEMA ' + schema);
  t.after(async () => {
    await pool.end();
    await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
    await admin.end();
  });
  await (await import('../src/migrate.ts')).migrate();
  const phone='5585999999999', business='999', group='Gx24', outsider='Gy77';
  const account = (await pool.query(`INSERT INTO accounts(phone,plan_id,delivery_mode,subscription_status,period_end)
    VALUES ($1,'estudio','both','active',now()+interval '1 week') RETURNING id`,[phone])).rows[0].id;
  await pool.query('INSERT INTO group_destinations(account_id,business_phone_id,group_id,name) VALUES ($1,$2,$3,$4)',
    [account,business,group,'Grupo de homologação']);
  process.env.GROUPS_ENABLED='true';
  process.env.WA_PHONE_NUMBER_ID=business;
  process.env.WA_ACCESS_TOKEN='simulated-token';
  let member=true, listed=true, apiAvailable=true, sent=0;
  const nativeFetch=globalThis.fetch.bind(globalThis);
  t.mock.method(globalThis,'fetch',async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url=new URL(String(input));
    assert.equal(url.origin,'https://graph.facebook.com');
    if (!apiAvailable) return new Response(null, {status:503});
    const path=url.pathname.split('/').slice(2).join('/');
    if(path===business+'/groups') return Response.json({data:{groups:listed?[{id:group}]:[]}});
    if(path===group) return Response.json({id:group,messaging_product:'whatsapp',suspended:false,participants:member?[{wa_id:phone}]:[]});
    if(path===business+'/media') return Response.json({id:'media-id'});
    if(path===business+'/messages') {
      const body=JSON.parse(String(init?.body));
      assert.deepEqual([body.to,body.recipient_type,body.type,body.sticker.id],[group,'group','sticker','media-id']);
      sent++;
      return Response.json({messages:[{id:'wamid.test.'+sent}]});
    }
    throw Error('Unexpected Graph route');
  });
  const server=createServer(async(req,res)=>{
    try {await groupRoute(req,res,new URL(req.url!, 'http://localhost'),account);}
    catch {res.writeHead(500);res.end();}
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{await new Promise<void>(done=>server.close(()=>done()));});
  const base='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/api/groups';
  const action=(name:string,id=group)=>nativeFetch(base+'/'+name,{method:'POST',body:JSON.stringify({id})});
  const event=(change:object)=>transaction(c=>groupInbound(c,{field:'messages',value:{metadata:{phone_number_id:business},...change}}));
  assert.equal((await action('link',outsider)).status,404);
  listed=false;
  assert.equal((await action('link')).status,403);
  listed=true;
  assert.equal((await action('link')).status,200);
  assert.equal((await action('enable')).status,409);
  assert.equal((await action('test')).status,409);
  await event({messages:[{id:'msg1',group_id:group,from_user_id:'US.123',timestamp:String(Math.floor(Date.now()/1000)),type:'text'}]});
  assert.equal((await action('test')).status,200);
  const status={id:'wamid.test.1',recipient_type:'group',recipient_id:group};
  await event({statuses:[{...status,status:'sent'},{...status,id:'wrong',status:'delivered'}]});
  assert.equal((await action('enable')).status,409);
  assert.deepEqual(await groupTargets(pool,account),[]);
  await event({statuses:[{...status,status:'delivered'}]});
  assert.equal((await action('enable')).status,200);
  assert.deepEqual(await groupTargets(pool,account),[group]);
  assert.equal(await groupCanSend(pool,account,group),true);
  apiAvailable=false;
  assert.equal(await groupCanSend(pool,account,group),false);
  apiAvailable=true;
  member=false;
  assert.equal(await groupCanSend(pool,account,group),false);
  member=true;
  await pool.query("UPDATE group_destinations SET last_inbound_at=now()-interval '25 hours'");
  assert.deepEqual(await groupTargets(pool,account),[group]);
  assert.equal(await groupCanSend(pool,account,group),false);
  assert.equal((await action('pause')).status,200);
  assert.deepEqual(await groupTargets(pool,account),[]);
  assert.equal((await action('unlink')).status,200);
  const panel=await (await nativeFetch(base)).json();
  assert.equal(panel.groups[0].linked,false);
  assert.equal(panel.groups[0].testStatus,'untested');
  assert.equal(sent,1);
});

import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import pg from 'pg'

test('Stripe ativa, renova e suspende com webhooks assinados e estado atual da API', {
  skip: !process.env.TEST_DATABASE_URL,
}, async t => {
  const database = process.env.TEST_DATABASE_URL!
  const schema = 'stripe_' + randomUUID().replaceAll('-', '')
  const admin = new pg.Pool({connectionString:database})
  await admin.query('CREATE SCHEMA ' + schema)
  Object.assign(process.env,{DATABASE_URL:database,PGOPTIONS:'-c search_path='+schema,
    STRIPE_SECRET_KEY:'fake_stripe_key', STRIPE_WEBHOOK_SECRET:'fake_webhook_secret',
    STRIPE_PRICE_ESSENCIAL:'price_test1',STRIPE_PRICE_ESTUDIO:'price_test2'})
  const {pool}=await import('../src/db.ts')
  t.after(async()=>{
    await pool.end()
    await admin.query('DROP SCHEMA ' + schema + ' CASCADE')
    await admin.end()
  })
  await (await import('../src/migrate.ts')).migrate()
  const {createApp}=await import('../src/server.ts')
  const server=createApp().listen(0,'127.0.0.1')
  t.after(()=>new Promise<void>(done=>server.close(()=>done())))
  await once(server,'listening')
  const base='http://127.0.0.1:'+(server.address() as AddressInfo).port
  process.env.APP_BASE_URL=base
  const session=randomBytes(24).toString('hex')
  const id=(await pool.query("INSERT INTO accounts(phone,stripe_customer) VALUES ('5585991112000','cus_test1') RETURNING id")).rows[0].id
  await pool.query('INSERT INTO web_sessions(token_hash,account_id) VALUES($1,$2)',[
    createHash('sha256').update(session).digest('hex'),id,
  ])
  const customer=async()=> (await pool.query("SELECT subscription_status,period_start FROM accounts WHERE stripe_customer='cus_test1'")).rows[0]
  const start=Math.floor(Date.now()/1000)-7
  const month=30*86400
  let cycle=start, status='active', pulls=0, subscribed=false, checkoutRequests=0
  const nativeFetch=globalThis.fetch.bind(globalThis)
  t.mock.method(globalThis,'fetch',async(input:Parameters<typeof fetch>[0],init?:RequestInit)=>{
    const url=new URL(String(input))
    assert.equal(url.origin,'https://api.stripe.com')
    if(url.pathname==='/v1/prices/price_test1') return Response.json({
      active:true, unit_amount:990, currency:'brl', recurring:{interval:'month',interval_count:1},
    })
    const hosted='https://checkout.stripe.com/c/pay/cs_test1'
    if(url.pathname==='/v1/checkout/sessions') {
      const form=init?.body as URLSearchParams
      assert.equal(form.get('line_items[0][price]'),'price_test1')
      assert.equal(form.get('mode'),'subscription')
      assert.equal(form.get('customer'),'cus_test1')
      assert.ok((init?.headers as Record<string,string>)['Idempotency-Key'])
      checkoutRequests++
      return Response.json({id:'cs_test1',status:'open',url:hosted})
    }
    if(url.pathname==='/v1/checkout/sessions/cs_test1') return Response.json({id:'cs_test1',status:'open',url:hosted})
    if(url.pathname==='/v1/billing_portal/sessions') return Response.json({url:'https://billing.stripe.com/p/session/test'})
    assert.equal(url.pathname,'/v1/subscriptions')
    assert.equal(url.searchParams.get('customer'),'cus_test1')
    pulls++
    return Response.json({has_more:false,data:subscribed?[{id:'sub_test1',created:start,status,items:{
      data:[{quantity:1,price:{id:'price_test1'},current_period_start:cycle,current_period_end:cycle+month}],
    }}]:[]})
  })
  const send=async(id:string,type:string,valid=true)=>{
    const body=JSON.stringify({id,type,data:{object:{customer:'cus_test1'}}})
    const time=String(Math.floor(Date.now()/1000))
    const signature=createHmac('sha256',valid?'fake_webhook_secret':'tampered').update(time+'.'+body).digest('hex')
    return nativeFetch(base+'/webhooks/stripe',{method:'POST',body,headers:{'stripe-signature':`t=${time},v1=${signature}`}})
  }
  const checkout=()=>nativeFetch(base+'/api/billing/checkout',{method:'POST',body:'{"plan":"essencial"}',
    headers:{Origin:base,'Content-Type':'application/json',Cookie:'figuraria_session='+session}})
  const checkouts=await Promise.all([checkout(),checkout()])
  for(const response of checkouts) {
    assert.equal(response.status,200)
    assert.match((await response.json()).url,/^https:\/\/checkout\.stripe\.com\//)
  }
  assert.equal(checkoutRequests,1)
  assert.equal((await customer()).subscription_status,'inactive')
  assert.equal((await send('e1','invoice.paid',false)).status,400)
  subscribed=true
  const beforeWebhook=pulls
  assert.equal((await send('e1','invoice.paid')).status,200)
  assert.equal((await customer()).subscription_status,'active')
  assert.equal((await customer()).period_start.getTime(),start*1000)
  assert.equal((await send('e1','invoice.paid')).status,200)
  assert.equal(pulls,beforeWebhook+1)
  const portal=await checkout()
  assert.equal(portal.status,200)
  assert.match((await portal.json()).url,/^https:\/\/billing\.stripe\.com\//)
  cycle+=month
  assert.equal((await send('e2','invoice.paid')).status,200)
  assert.equal((await customer()).period_start.getTime(),cycle*1000)
  status='past_due'
  assert.equal((await send('e3','invoice.payment_failed')).status,200)
  assert.equal((await customer()).subscription_status,'past_due')
  status='canceled'
  assert.equal((await send('e4','customer.subscription.deleted')).status,200)
  assert.equal((await send('older-checkout','checkout.session.completed')).status,200)
  assert.equal((await customer()).subscription_status,'canceled')
})

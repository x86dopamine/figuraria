import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'

const url = process.env.TEST_DATABASE_URL
const schema = 'figuraria_' + randomUUID().replaceAll('-', '')
const phone = '5585990000000'
const calls: string[] = []
let db: typeof import('../src/db.ts')
let flow: typeof import('../src/flow.ts')
let admin: pg.Pool
let account: string
let conversions = 0
const fake = {
  download: async () => Buffer.from('imagem'),
  convert: async () => {
    conversions++
    return [{type: 'sticker' as const, mime:'image/webp', bytes:Buffer.from('figurinha')}]
  },
  upload: async () => 'media123',
  send: async (to:string, recipient:string, type:string, value:string) => {
    calls.push([recipient,to,type,value].join('/'))
    if (recipient === 'group') throw Error('falha simulada')
    return 'wamid.out.' + calls.length
  },
  targets: async () => ['grupo-teste'],
  canSend: async () => true,
}
before(async () => {
  if (!url) return
  admin = new pg.Pool({connectionString:url})
  await admin.query('CREATE SCHEMA ' + schema)
  process.env.DATABASE_URL = url
  process.env.PGOPTIONS = '-c search_path=' + schema
  process.env.WA_PHONE_NUMBER_ID = '123'
  db = await import('../src/db.ts')
  await (await import('../src/migrate.ts')).migrate()
  flow = await import('../src/flow.ts')
  account = (await db.pool.query(`INSERT INTO accounts(phone,plan_id,subscription_status,period_start,period_end)
    VALUES ($1,'estudio','active',now()-interval '1 day',now()+interval '29 days') RETURNING id`,[phone])).rows[0].id
})
after(async () => {
  if (!admin) return
  await db?.pool.end()
  await admin.query('DROP SCHEMA ' + schema + ' CASCADE')
  await admin.end()
})
function message(id:string) {
  return {object:'whatsapp_business_account',entry:[{changes:[{field:'messages',value:{
    metadata:{phone_number_id:'123'},messages:[{id,from:phone,timestamp:String(Math.floor(Date.now()/1000)),
      type:'image',image:{id:'981',mime_type:'image/png'}}]
  }}]}]}
}
test('webhook duplicado gera uma unidade e envia uma vez no privado', {skip:!url}, async () => {
  await Promise.all([flow.ingest(message('one')),flow.ingest(message('one'))])
  await flow.processOne(fake)
  await flow.deliverOne(fake)
  assert.equal(await flow.processOne(fake),false)
  assert.equal(await flow.deliverOne(fake),false)
  assert.equal(conversions,1)
  assert.deepEqual(calls,[`individual/${phone}/sticker/media123`])
  assert.equal((await db.pool.query('SELECT used FROM usage_cycles')).rows[0].used,1)
})
test('assinatura inativa e cota esgotada impedem a conversão', {skip:!url}, async () => {
  await db.pool.query("UPDATE accounts SET subscription_status='inactive' WHERE id=$1",[account])
  await flow.ingest(message('two'))
  await flow.processOne(fake)
  await flow.deliverOne(fake)
  assert.match(calls.at(-1)!,/assinatura/i)
  await db.pool.query("UPDATE accounts SET subscription_status='active' WHERE id=$1",[account])
  await db.pool.query("UPDATE plans SET quota=1 WHERE id='estudio'")
  await flow.ingest(message('three'))
  await flow.processOne(fake)
  await flow.deliverOne(fake)
  assert.match(calls.at(-1)!,/cota/i)
  assert.equal(conversions,1)
})
test('falha no grupo gera aviso privado, sem duplicar a figurinha ou o consumo', {skip:!url}, async () => {
  await db.pool.query("UPDATE plans SET quota=10 WHERE id='estudio'")
  await db.pool.query("UPDATE accounts SET delivery_mode='both'")
  await flow.ingest(message('four'))
  await flow.processOne(fake)
  while (await flow.deliverOne(fake)) {}
  assert.equal(calls.filter(x=>x.startsWith('group/')).length,1)
  assert.match(calls.at(-1)!,/grupo/i)
  assert.equal((await db.pool.query('SELECT used FROM usage_cycles')).rows[0].used,2)
})

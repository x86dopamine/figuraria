import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import pg from 'pg'

test('webhook Meta assinado vincula a conta e devolve uma figurinha real no privado', {
  skip: !process.env.TEST_DATABASE_URL,
}, async t => {
  const database = process.env.TEST_DATABASE_URL!
  const schema = 'figuraria_' + randomUUID().replaceAll('-', '')
  const admin = new pg.Pool({connectionString:database})
  await admin.query('CREATE SCHEMA '+schema)
  Object.assign(process.env,{DATABASE_URL:database,PGOPTIONS:'-c search_path='+schema,
    WA_PHONE_NUMBER_ID:'998', WA_ACCESS_TOKEN:'local-token', WA_APP_SECRET:'local-secret',
    WA_VERIFY_TOKEN:'local-verify', WHATSAPP_BOT_NUMBER:'15551234567', GROUPS_ENABLED:'false'})
  const {pool} = await import('../src/db.ts')
  t.after(async ()=>{
    await pool.end()
    await admin.query('DROP SCHEMA '+schema+' CASCADE')
    await admin.end()
  })
  await (await import('../src/migrate.ts')).migrate()
  const {createApp} = await import('../src/server.ts')
  const {processOne,deliverOne} = await import('../src/flow.ts')
  const server = createApp().listen(0,'127.0.0.1')
  t.after(()=>new Promise<void>(done=>server.close(()=>done())))
  await once(server,'listening')
  const base = 'http://127.0.0.1:'+(server.address() as AddressInfo).port
  process.env.APP_BASE_URL=base
  const phone='5585988774411'
  const png = execFileSync(process.env.FFMPEG_PATH||'ffmpeg',[
    '-v','error','-f','lavfi','-i','color=c=blue:s=100x60','-frames:v','1','-threads','1','-c:v','png','-f','image2pipe','-',
  ],{windowsHide:true})
  const sent: any[]=[]
  let uploads=0
  const localFetch=globalThis.fetch.bind(globalThis)
  t.mock.method(globalThis,'fetch',async (input:Parameters<typeof fetch>[0],init?:RequestInit)=>{
    const u=new URL(String(input))
    assert.equal((init?.headers as Record<string,string>).Authorization,'Bearer local-token')
    if(u.hostname==='lookaside.fbsbx.com') return new Response(new Uint8Array(png))
    assert.equal(u.hostname,'graph.facebook.com')
    if(u.pathname.endsWith('/442')) return Response.json({url:'https://lookaside.fbsbx.com/fixture',file_size:png.length})
    if(u.pathname.endsWith('/media')) {
      const file=(init?.body as FormData).get('file') as File
      assert.equal(file.type,'image/webp')
      const bytes=Buffer.from(await file.arrayBuffer())
      assert.equal(bytes.toString('ascii',8,12),'WEBP')
      assert.ok(bytes.length<=100_000)
      uploads++
      return Response.json({id:'504'})
    }
    assert.match(u.pathname,/\/messages$/)
    sent.push(JSON.parse(String(init?.body)))
    return Response.json({messages:[{id:'wamid.local.'+sent.length}]})
  })
  const post=(path:string,body:object,cookie?:string)=>localFetch(base+path,{method:'POST',
    headers:{'Content-Type':'application/json',Origin:base,...cookie&&{Cookie:cookie}},body:JSON.stringify(body)})
  const start=await post('/api/auth/start',{phone})
  assert.equal(start.status,200)
  const pending=start.headers.get('set-cookie')!.split(';')[0]
  const {command}=await start.json()
  const webhook=(message:object, valid=true)=>{
    const body=JSON.stringify({object:'whatsapp_business_account',entry:[{changes:[{field:'messages',value:{
      metadata:{phone_number_id:'998'},messages:[{from:phone,timestamp:String(Math.floor(Date.now()/1000)),...message}],
    }}]}]})
    const signature=createHmac('sha256',valid?'local-secret':'outro').update(body).digest('hex')
    return localFetch(base+'/webhooks/whatsapp',{method:'POST',body,headers:{'X-Hub-Signature-256':'sha256='+signature}})
  }
  const commandMessage={id:'w1',type:'text',text:{body:command}}
  assert.equal((await webhook(commandMessage,false)).status,401)
  assert.equal(await processOne(),false)
  assert.equal((await webhook(commandMessage)).status,200)
  assert.equal(await processOne(),true)
  assert.equal(await deliverOne(),true)
  const code=(sent[0].text.body as string).match(/\b\d{8}\b/)![0]
  const login=await post('/api/auth/finish',{code},pending)
  assert.equal(login.status,200)
  const session=login.headers.getSetCookie()[0].split(';')[0]
  assert.equal((await post('/api/auth/finish',{code},pending)).status,401)
  await pool.query(`UPDATE accounts SET plan_id='essencial',subscription_status='active',
    period_start=now(),period_end=now()+interval '30 days' WHERE phone=$1`,[phone])
  const photo={id:'w2',type:'image',image:{id:'442',mime_type:'image/png'}}
  const results=await Promise.all([webhook(photo),webhook(photo)])
  assert.deepEqual(results.map(r=>r.status),[200,200])
  assert.equal(await processOne(),true)
  assert.equal(await deliverOne(),true)
  assert.equal(await processOne(),false)
  assert.equal(await deliverOne(),false)
  assert.equal(uploads,1)
  assert.deepEqual([sent[1].to,sent[1].recipient_type,sent[1].type,sent[1].sticker.id],[phone,'individual','sticker','504'])

  const webp=execFileSync(process.env.FFMPEG_PATH||'ffmpeg',[
    '-v','error','-f','lavfi','-i','color=c=green:s=100x60','-frames:v','1','-threads','1','-c:v','libwebp','-quality','75','-f','webp','-',
  ],{windowsHide:true})
  const transfer=await post('/api/whatsapp-transfer',{outputs:[{
    type:'sticker',mime:'image/webp',bytes:webp.toString('base64'),
  }]})
  assert.equal(transfer.status,201)
  const transferBody=await transfer.json()
  assert.match(transferBody.url,/^https:\/\/wa\.me\/15551234567\?text=FIG-/)
  const transferCode=transferBody.code as string
  const codeMessage={id:'w3',type:'text',text:{body:transferCode}}
  assert.equal((await webhook(codeMessage)).status,200)
  assert.equal((await webhook(codeMessage)).status,200)
  assert.equal(await processOne(),true)
  assert.equal(await deliverOne(),true)
  assert.equal(await processOne(),false)
  assert.equal(await deliverOne(),false)
  assert.equal(uploads,2)
  assert.deepEqual([sent[2].to,sent[2].recipient_type,sent[2].type,sent[2].sticker.id],[phone,'individual','sticker','504'])
  const dashboard=await localFetch(base+'/api/account',{headers:{Cookie:session}})
  assert.equal(dashboard.status,200)
  assert.equal((await dashboard.json()).account.used,2)
})

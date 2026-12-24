import {encryptDelivery} from '../src/cakto.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import {CaktoStore} from '../src/cakto.ts'
import {sendAccessEmail,startCaktoDeliveryWorker} from '../src/cakto-delivery.ts'

test('checkout direto entrega o acesso de cada plano uma única vez',()=>{
  process.env.CAKTO_PACK_OFFER_ID='direct-pack'
  process.env.CAKTO_VIP_OFFER_ID='direct-vip'
  const store=new CaktoStore(':memory:')
  try{
    for(const [offer,price,plan] of [['direct-pack',8,'pack_10'],['direct-vip',12.49,'vip_lifetime']] as const){
      const order={id:offer,status:'paid',currency:'BRL',amount:price+0.99,baseAmount:price,
        offer_type:'main',product:{type:'unique'},offer:{id:offer,price},callback:null,
        customer:{phone:'5584988367303',email:'buyer@example.test'}}
      assert.equal(store.apply('purchase_approved',{...order,customer:{}}),'unmatched')
      assert.equal(store.apply('purchase_approved',{...order,callback:'unknown'}),'unmatched')
      assert.equal(store.apply('purchase_approved',order),'approved')
      assert.equal(store.apply('purchase_approved',order),'duplicate')
      const jobs=[store.claimDelivery()!,store.claimDelivery()!]
      assert.ok(jobs.every(job=>job.payload.plan===plan))
      assert.equal(jobs[0].payload.code,jobs[1].payload.code)
      const status=store.status(jobs[0].payload.code)
      assert.equal(status.active,true)
      assert.equal(status.lifetime,plan==='vip_lifetime')
      if(plan==='pack_10')assert.equal(status.credits,10)
      for(const job of jobs)store.finishDelivery(job.id,true)
      store.apply('refund',order)
      assert.equal(store.status(jobs[0].payload.code).active,false)
      assert.equal(store.apply('purchase_approved',order),'ignored')
    }
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM wallets').get()!.n,2)
  }finally{
    store.db.close()
    delete process.env.CAKTO_PACK_OFFER_ID;delete process.env.CAKTO_VIP_OFFER_ID
  }
})

test('entrega: cada canal recebe payload descriptografado sem persistir código ou contato em texto puro',()=>{
  process.env.LOCAL_WHATSAPP_ADMIN_SECRET='delivery-test-secret-'.padEnd(48,'x')
  process.env.CAKTO_PACK_OFFER_ID='delivery-pack'
  const store=new CaktoStore(':memory:')
  try{
    const code=store.createWallet()
    const callback=store.intent(code,'pack_15')
    const order={id:'delivery-order',status:'paid',currency:'BRL',amount:8.99,baseAmount:8,
      offer_type:'main',product:{type:'unique'},offer:{id:'delivery-pack',price:8},callback,
      customer:{phone:'+55 (85) 99999-9999',email:'buyer@example.test'}}
    assert.equal(store.apply('purchase_approved',order),'approved')
    const records=store.db.prepare('SELECT id,channel,encrypted_payload,status FROM delivery_outbox ORDER BY channel').all()
    assert.deepEqual(records.map(x=>x.channel),['email','whatsapp'])
    for(const record of records){
      assert.equal(record.status,'pending')
      assert.equal(String(record.encrypted_payload).includes(code),false)
      assert.equal(String(record.encrypted_payload).includes('buyer@example.test'),false)
    }
    const job=store.claimDelivery()!
    assert.ok(job)
    assert.ok(['email','whatsapp'].includes(job.channel))
    assert.equal(job.payload.code,code)
    if(job.channel==='email')assert.equal(job.payload.email,'buyer@example.test')
    else assert.equal(job.payload.phone,'5585999999999')
    assert.equal(store.apply('purchase_approved',order),'duplicate')
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM delivery_outbox').get()!.n,2)
    store.finishDelivery(job.id,true)
    const sent=store.db.prepare('SELECT encrypted_payload,status FROM delivery_outbox WHERE id=?').get(job.id)
    assert.equal(sent!.status,'sent')
    assert.equal(sent!.encrypted_payload,null)
  }finally{
    store.db.close()
    delete process.env.LOCAL_WHATSAPP_ADMIN_SECRET;delete process.env.CAKTO_PACK_OFFER_ID
  }
})

test('Brevo: envio transacional usa API key do ambiente e texto simples',async()=>{
  process.env.BREVO_API_KEY='brevo-test-key'
  process.env.BREVO_SENDER_EMAIL='no-reply@example.test'
  let request:any
  const send=async(url:string,options:any)=>{request={url,options};return new Response(null,{status:201})}
  try{
    await sendAccessEmail({email:'buyer@example.test',code:'a'.repeat(64),plan:'vip_lifetime',test:false},send as any)
    assert.equal(request.url,'https://api.brevo.com/v3/smtp/email')
    assert.equal(request.options.headers['api-key'],'brevo-test-key')
    const body=JSON.parse(request.options.body)
    assert.equal(body.sender.email,'no-reply@example.test')
    assert.equal(body.to[0].email,'buyer@example.test')
    assert.match(body.textContent,/a{64}/)
    assert.match(body.textContent,/VIP vitalício/)
    assert.equal(body.htmlContent,undefined)
  }finally{delete process.env.BREVO_API_KEY;delete process.env.BREVO_SENDER_EMAIL}
})

test('Brevo: acesso de avaliação usa a mesma mensagem de acesso, sem rótulo de simulação ou falsa confirmação',async()=>{
  process.env.BREVO_API_KEY='brevo-test-key'
  process.env.BREVO_SENDER_EMAIL='no-reply@example.test'
  let request:any
  const send=async(_url:string,options:any)=>{request={options};return new Response(null,{status:201})}
  try{
    await sendAccessEmail({email:'buyer@example.test',code:'b'.repeat(64),plan:'pack_15',test:true},send as any)
    const body=JSON.parse(request.options.body)
    assert.equal(body.subject,'Seu acesso à Figuraria')
    assert.match(body.textContent,/b{64}/)
    assert.match(body.textContent,/Pacote 15/)
    assert.doesNotMatch(body.textContent,/simula|pagamento confirmado|nenhuma cobrança/i)
  }finally{delete process.env.BREVO_API_KEY;delete process.env.BREVO_SENDER_EMAIL}
})

test('entrega: WhatsApp e e-mail têm fila independente para repetição',()=>{
  process.env.LOCAL_WHATSAPP_ADMIN_SECRET='delivery-test-secret-'.padEnd(48,'x')
  const store=new CaktoStore(':memory:')
  try{
    const result=store.simulatePurchase('vip_lifetime',{phone:'5585999999999',email:'buyer@example.test'})
    const jobs=[store.claimDelivery()!,store.claimDelivery()!]
    assert.equal(jobs.length,2)
    assert.ok(jobs.every(job=>job.payload.test===false))
    store.finishDelivery(jobs[0].id,false,'temporarily unavailable')
    store.finishDelivery(jobs[1].id,true)
    const states=store.db.prepare('SELECT status,encrypted_payload FROM delivery_outbox ORDER BY channel').all()
    assert.ok(states.some(x=>x.status==='pending'&&x.encrypted_payload))
    assert.ok(states.some(x=>x.status==='sent'&&x.encrypted_payload===null))
    assert.equal(store.status(result.code).lifetime,true)
  }finally{store.db.close();delete process.env.LOCAL_WHATSAPP_ADMIN_SECRET}
})

test('entrega: envios esgotados podem ser reenfileirados sem perder payload cifrado',()=>{
  process.env.LOCAL_WHATSAPP_ADMIN_SECRET='delivery-test-secret-'.padEnd(48,'x')
  let now=1_800_000_000_000
  const store=new CaktoStore(':memory:',()=>now)
  try{
    store.simulatePurchase('vip_lifetime',{email:'buyer@example.test'})
    for(let attempt=0;attempt<10;attempt++){
      const job=store.claimDelivery()!
      assert.ok(job)
      store.finishDelivery(job.id,false,'temporarily unavailable')
      now+=8*60*60_000
    }
    assert.equal(store.db.prepare("SELECT status FROM delivery_outbox").get()!.status,'failed')
    assert.equal(store.retryFailedDeliveries(),1)
    const row=store.db.prepare('SELECT status,attempts,encrypted_payload FROM delivery_outbox').get()!
    assert.equal(row.status,'pending');assert.equal(row.attempts,0);assert.ok(row.encrypted_payload)
  }finally{store.db.close();delete process.env.LOCAL_WHATSAPP_ADMIN_SECRET}
})


test('compra envia confirmação e tutorial em ordem, com nova tentativa independente',async context=>{
  context.mock.timers.enable({apis:['setTimeout']})
  let now=1_800_000_000_000
  const store=new CaktoStore(':memory:',()=>now)
  const phone='5585999999999'
  process.env.CAKTO_VIP_OFFER_ID='tutorial-vip'
  process.env.CAKTO_PACK_OFFER_ID='tutorial-pack'
  const approve=(offer:string,price:number,email?:string)=>store.apply('purchase_approved',{
    id:offer,status:'paid',currency:'BRL',amount:price+0.99,baseAmount:price,
    offer_type:'main',product:{type:'unique'},offer:{id:offer,price},callback:null,
    customer:{phone,email},
  })
  assert.equal(approve('tutorial-vip',12.49,'buyer@example.test'),'approved')
  assert.equal(approve('tutorial-vip',12.49,'buyer@example.test'),'duplicate')
  const sent:string[]=[],emails:string[]=[]
  let failedTutorial=false
  const stop=startCaktoDeliveryWorker({
    getStore:()=>store,
    getWhatsApp:()=>({sendText:async(to,message)=>{
      assert.equal(to,phone)
      if(message.includes('Como usar o bot')&&!failedTutorial){
        failedTutorial=true
        throw Error('Falha temporária no WhatsApp')
      }
      sent.push(message)
    }}),
    sendEmail:async message=>{emails.push(message.email)},
  })
  try{
    context.mock.timers.tick(2500)
    await new Promise<void>(resolve=>setImmediate(resolve))
    assert.equal(failedTutorial,true)
    assert.equal(sent.length,1)
    assert.match(sent[0],/VIP vitalício/)
    const code=sent[0].match(/[a-f0-9]{64}/)?.[0]
    assert.ok(code)
    assert.deepEqual(emails,['buyer@example.test'])

    now+=31_000
    context.mock.timers.tick(2500)
    await new Promise<void>(resolve=>setImmediate(resolve))
    assert.equal(sent.length,2)
    assert.match(sent[1],/Como usar o bot/)
    assert.match(sent[1],/\.som[\s\S]*\.animada[\s\S]*\.estatica[\s\S]*\.cancelar/)
    assert.match(sent[1],/grupo VIP/)
    assert.ok(!sent[1].includes(code))
    assert.deepEqual(emails,['buyer@example.test'])
    assert.equal(store.claimDelivery(),undefined)

    assert.equal(approve('tutorial-pack',8),'approved')
    context.mock.timers.tick(2500)
    await new Promise<void>(resolve=>setImmediate(resolve))
    assert.equal(sent.length,4)
    assert.match(sent[2],/Pacote 10/)
    assert.match(sent[3],/usa um crédito/)
    assert.doesNotMatch(sent[3],/grupo VIP/)
  }finally{
    stop()
    store.db.close()
    delete process.env.CAKTO_VIP_OFFER_ID
    delete process.env.CAKTO_PACK_OFFER_ID
  }
})

test('a fila mantém a compra pendente enquanto só o slot do grupo está conectado',async context=>{
  context.mock.timers.enable({apis:['setTimeout']})
  const store=new CaktoStore(':memory:',()=>1_800_000_000_000)
  const purchase=store.simulatePurchase('vip_lifetime',{phone:'5585999999999'})
  let privateOnline=false
  const groupMessages:string[]=[]
  const vipMessages:string[]=[]
  const id='referral-progress:fixture:purchase'
  store.db.prepare("INSERT INTO delivery_outbox(id,order_id,channel,encrypted_payload,status,attempts,available_at,created) VALUES(?,?,'whatsapp',?,'pending',0,0,0)")
    .run('group-fixture',id,encryptDelivery({code:'',plan:'invite_credit',test:false,groupNotice:'Progresso do grupo'},`${id}:whatsapp`))
  const stop=startCaktoDeliveryWorker({
    getStore:()=>store,
    getWhatsApp:()=>privateOnline?{sendText:async(_phone,message)=>{vipMessages.push(message)}}:undefined,
    getGroupWhatsApp:()=>({sendReferralProgress:async message=>{groupMessages.push(message)}}),
  })
  try{
    context.mock.timers.tick(2500)
    await new Promise<void>(resolve=>setImmediate(resolve))
    assert.deepEqual(groupMessages,['Progresso do grupo'])
    assert.equal(vipMessages.length,0)
    assert.equal(store.db.prepare("SELECT attempts FROM delivery_outbox WHERE status='pending'").get()?.attempts,0)
    privateOnline=true
    context.mock.timers.tick(2500)
    await new Promise<void>(resolve=>setImmediate(resolve))
    assert.equal(vipMessages.length,2)
    assert.ok(vipMessages[0].includes(purchase.code))
    assert.match(vipMessages[1],/Como usar o bot/)
    assert.equal(groupMessages.length,1)
  }finally{stop();store.db.close()}
})

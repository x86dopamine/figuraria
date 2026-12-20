import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash,createHmac} from 'node:crypto'
import {CaktoStore,validCaktoSignature,caktoReady,setWalletCookie,isChannelOwnerWallet,creditNotice} from '../src/cakto.ts'

test('Cakto: HMAC cobre corpo bruto, rejeita timestamp antigo e assinatura adulterada',()=>{
  const raw=Buffer.from('{"event":"purchase_approved"}')
  const timestamp=String(Math.floor(Date.now()/1000)),secret='test-only-key'
  const signature='v1='+createHmac('sha256',secret).update(timestamp+'.').update(raw).digest('hex')
  assert.ok(validCaktoSignature(raw,timestamp,signature,secret))
  assert.equal(validCaktoSignature(Buffer.from('{}'),timestamp,signature,secret),false)
  assert.equal(validCaktoSignature(raw,timestamp,signature,secret,Date.now()+360000),false)
  assert.equal(validCaktoSignature(raw,'NaN',signature,secret),false)
  assert.equal(validCaktoSignature(raw,timestamp,'ç'.repeat(67),secret),false)
})

test('Pacote 10 compartilha saldo entre carteira e WhatsApp e libera reservas canceladas',()=>{
  process.env.CAKTO_PACK_OFFER_ID='pack-offer'
  const store=new CaktoStore(':memory:')
  try{
    const wallet=store.createWallet(),phone='5584988367303'
    const callback=store.intent(wallet,'pack_10')
    const order={id:'pack-shared',status:'paid',currency:'BRL',amount:8.99,baseAmount:8,offer_type:'main',product:{type:'unique'},offer:{id:'pack-offer',price:8},callback,customer:{phone}}
    assert.equal(store.apply('purchase_approved',order),'approved')
    assert.equal(store.hasPackageForPhone('558488367303'),true)
    const cancelled=store.reserveByPhone(phone);store.finishPhoneReservation(cancelled,false)
    assert.equal(store.status(wallet).credits,10)
    const first=store.reserveByPhone(phone);assert.equal(store.finishPhoneReservation(first,true),9)
    const second=store.reserve(wallet);store.finish(second,true)
    assert.equal(store.status(wallet).credits,8)
    assert.equal(store.finishPhoneReservation(first,true),null)
    assert.match(creditNotice(1),/1 figurinha\*/)
    assert.match(creditNotice(0),/0 figurinhas/)
  }finally{store.db.close();delete process.env.CAKTO_PACK_OFFER_ID}
})

test('Cakto: cookie de acesso persiste por um ano e é seguro atrás do proxy HTTPS',()=>{
  const headers:any={}
  setWalletCookie({headers:{'x-forwarded-proto':'https'},socket:{}} as any,{setHeader:(name:string,value:string)=>headers[name]=value} as any,'a'.repeat(64))
  assert.equal(headers['Set-Cookie'],`figuraria_wallet=${'a'.repeat(64)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000; Secure`)
})

test('Cakto: aprovação real, duplicação, cotas concorrentes, estorno e carteira isolada',()=>{
  process.env.CAKTO_PACK_OFFER_ID='pack-offer'
  process.env.CAKTO_VIP_OFFER_ID='vip-offer'
  const store=new CaktoStore(':memory:')
  try{
    const wallet=store.createWallet(),other=store.createWallet()
    const callback=store.intent(wallet,'pack_15')
    const order={id:'order-1',status:'paid',currency:'BRL',amount:8.99,baseAmount:8,offer_type:'main',product:{type:'unique'},offer:{id:'pack-offer',price:8},callback}
    assert.throws(()=>store.reserve(wallet),/créditos/)
    assert.equal(store.apply('pix_gerado',order),'ignored')
    assert.equal(store.apply('purchase_approved',{...order,status:'waiting_payment'}),'ignored')
    assert.equal(store.apply('purchase_approved',{...order,amount:5.99}),'ignored')
    assert.equal(store.apply('purchase_approved',{...order,id:'wrong-base-price',baseAmount:7.99,offer:{id:'pack-offer',price:7.99}}),'ignored')
    assert.equal(store.apply('purchase_approved',{...order,currency:'USD'}),'ignored')
    assert.equal(store.apply('purchase_approved',{...order,callback:'unknown'}),'unmatched')
    assert.equal(store.apply('purchase_approved',order),'approved')
    assert.equal(store.apply('purchase_approved',order),'duplicate')
    assert.equal(store.status(wallet).credits,15)
    assert.equal(store.status(other).credits,0)
    const failed=store.reserve(wallet);store.finish(failed,false)
    assert.equal(store.status(wallet).credits,15)
    const reservations=Array.from({length:15},()=>store.reserve(wallet))
    assert.throws(()=>store.reserve(wallet),/créditos/)
    for(const id of reservations){store.finish(id,true);store.finish(id,true)}
    assert.equal(store.status(wallet).credits,0)
    const outputs=[{type:'sticker',bytes:Buffer.from('sticker')}]
    const receipt=store.receipt(wallet,outputs)
    assert.ok(store.validReceipt(wallet,receipt,outputs))
    assert.equal(store.validReceipt(other,receipt,outputs),false)
    assert.equal(store.validReceipt(wallet,receipt,[{type:'sticker',bytes:Buffer.from('changed')}]),false)
    const installment={plan_id:'vip-plan-1',mode:'checkout_option',status:'active',installment:1,installments:3,installment_amount:6.67,plan_amount:20,paid_amount:6.67,remaining_amount:13.33}
    const vip={...order,id:'vip-1',amount:6.67,baseAmount:19.01,offer:{id:'vip-offer',price:19.01},smart_installment:installment,callback:store.intent(wallet,'vip_lifetime')}
    assert.equal(store.apply('purchase_approved',vip),'approved')
    assert.equal(store.status(wallet).lifetime,true)
    assert.equal(store.apply('smart_installment_late',{...vip,id:'vip-late',smart_installment:{...installment,status:'overdue'}}),'suspended')
    assert.equal(store.status(wallet).lifetime,false)
    assert.equal(store.apply('smart_installment_late_recovered',{...vip,id:'vip-recovered',smart_installment:{...installment,status:'active'}}),'restored')
    assert.equal(store.status(wallet).lifetime,true)
    assert.equal(store.apply('smart_installment_canceled',{...vip,id:'vip-chargeback',smart_installment:{...installment,status:'canceled',canceled_reason:'chargeback'}}),'revoked')
    assert.equal(store.status(wallet).lifetime,false)
    store.apply('refund',vip)
    store.apply('purchase_approved',vip)
    assert.equal(store.status(wallet).active,false)
    const late={...vip,id:'refund-first'}
    store.apply('chargeback',late);store.apply('purchase_approved',late)
    assert.equal(store.status(wallet).active,false)
    assert.equal(caktoReady(),false)
  }finally{store.db.close();delete process.env.CAKTO_PACK_OFFER_ID;delete process.env.CAKTO_VIP_OFFER_ID}
})

test('Cakto: VIP vitalício do operador não cria venda paga',()=>{
  const store=new CaktoStore(':memory:')
  try{
    const code=store.createLifetimeCode()
    assert.match(code,/^[a-f0-9]{64}$/)
    assert.equal(store.status(code).lifetime,true)
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM purchases').get()!.n,0)
    const first=store.reserve(code);store.finish(first,true)
    assert.equal(store.status(code).lifetime,true)
  }finally{store.db.close()}
})

test('canal: somente a carteira proprietária enfileira a figurinha da geração sem duplicar o recibo',()=>{
  const previous=process.env.FIGURARIA_CHANNEL_OWNER_WALLET_HASH
  const store=new CaktoStore(':memory:')
  try{
    const owner=store.createLifetimeCode(),customer=store.createLifetimeCode()
    process.env.FIGURARIA_CHANNEL_OWNER_WALLET_HASH=createHash('sha256').update(owner).digest('hex')
    assert.equal(isChannelOwnerWallet(owner),true)
    assert.equal(isChannelOwnerWallet(customer),false)
    const outputs=[{type:'sticker',bytes:Buffer.from('RIFF0000WEBPsticker')}]
    const receipt=store.receipt(owner,outputs)
    const first=store.reserve(owner)
    store.finish(first,true,{wallet:owner,receiptId:receipt,outputs})
    assert.deepEqual(store.channelPostSummary(),{queued:1,attempted:0,published:0,uncertain:0,interrupted:0})
    const duplicate=store.reserve(owner)
    store.finish(duplicate,true,{wallet:owner,receiptId:receipt,outputs})
    assert.equal(store.channelPostSummary().queued,1)
    const job=store.claimChannelPost('MSG-ID-1')
    assert.ok(job)
    assert.equal(job!.sticker?.toString(),outputs[0].bytes.toString())
    assert.equal(job!.messageId,'MSG-ID-1')
    store.finishChannelPost(job!.id,false,'Envio incerto')
    assert.equal(store.channelPostSummary().uncertain,1)
    assert.equal(store.claimChannelPost('MSG-ID-2'),undefined)

    const customerReceipt=store.receipt(customer,outputs)
    store.finish(store.reserve(customer),true,{wallet:customer,receiptId:customerReceipt,outputs})
    assert.equal(store.channelPostSummary().queued,0)
    assert.equal(store.channelPostSummary().uncertain,1)
  }finally{
    store.db.close()
    if(previous===undefined)delete process.env.FIGURARIA_CHANNEL_OWNER_WALLET_HASH
    else process.env.FIGURARIA_CHANNEL_OWNER_WALLET_HASH=previous
  }
})

test('Cakto: compra de avaliação mantém o Pacote 15, permite upgrade e não vira venda',()=>{
  let now=1_800_000_000_000
  const store=new CaktoStore(':memory:',()=>now)
  try{
    const simulation=store.simulatePurchase('pack_15',{phone:'5585999999999',email:'buyer@example.test'})
    assert.equal(store.status(simulation.code).credits,15)
    assert.equal(store.status(simulation.code).simulated,false)
    assert.equal(simulation.expiresAt,null)
    assert.equal(store.upgradeEligible(simulation.code),true)
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM purchases').get()!.n,0)
    const reservation=store.reserve(simulation.code);store.finish(reservation,true)
    assert.equal(store.status(simulation.code).credits,14)
    now+=30*60_000+1
    assert.equal(store.status(simulation.code).active,true)
    assert.equal(store.status(simulation.code).credits,14)
    assert.equal(store.upgradeEligible(simulation.code),true)
  }finally{store.db.close()}
})

test('Cakto: upgrade de avaliação transforma apenas o Pacote 15 de teste em VIP sem venda paga',()=>{
  const store=new CaktoStore(':memory:')
  try{
    const pack=store.simulatePurchase('pack_15',{})
    const upgrade=store.simulateUpgrade(pack.code,{phone:'5585999999999'})
    assert.equal(upgrade.code,pack.code)
    assert.equal(upgrade.expiresAt,null)
    assert.equal(store.status(pack.code).lifetime,true)
    assert.equal(store.status(pack.code).simulated,false)
    assert.equal(store.upgradeEligible(pack.code),false)
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM purchases').get()!.n,0)
    assert.throws(()=>store.simulateUpgrade(store.createWallet(),{}),/pacote simulado ativo/)
  }finally{store.db.close()}
})

test('Cakto: elegibilidade e webhook do upgrade preservam compra e créditos do pacote',()=>{
  process.env.CAKTO_PACK_OFFER_ID='pack-offer'
  process.env.CAKTO_VIP_OFFER_ID='vip-offer'
  process.env.CAKTO_UPGRADE_OFFER_ID='upgrade-offer'
  const store=new CaktoStore(':memory:')
  try{
    const wallet=store.createWallet(),packCallback=store.intent(wallet,'pack_15')
    const order={id:'pack-order',status:'paid',currency:'BRL',amount:8.99,baseAmount:8,offer_type:'main',product:{type:'unique'},offer:{id:'pack-offer',price:8},callback:packCallback}
    assert.equal(store.upgradeEligible(wallet),false)
    assert.equal(store.apply('purchase_approved',order),'approved')
    assert.equal(store.upgradeEligible(wallet),true)
    const callback=store.intent(wallet,'vip_upgrade')
    const upgrade={...order,id:'upgrade-order',amount:11.01,baseAmount:10.02,offer:{id:'upgrade-offer',price:10.02},callback}
    assert.equal(store.apply('purchase_approved',upgrade),'approved')
    assert.equal(store.status(wallet).lifetime,true)
    assert.equal(store.status(wallet).credits,null)
    store.apply('refund',upgrade)
    assert.equal(store.status(wallet).lifetime,false)
    assert.equal(store.status(wallet).credits,15)
    assert.equal(store.upgradeEligible(wallet),true)
  }finally{
    store.db.close()
    delete process.env.CAKTO_PACK_OFFER_ID;delete process.env.CAKTO_VIP_OFFER_ID;delete process.env.CAKTO_UPGRADE_OFFER_ID
  }
})

test('Cakto: compra aprovada libera .som com o nono dígito diferente',()=>{
  const previousSecret=process.env.LOCAL_WHATSAPP_ADMIN_SECRET
  process.env.LOCAL_WHATSAPP_ADMIN_SECRET='test-secret-for-phone-hash-tests-0123456789'
  process.env.CAKTO_VIP_OFFER_ID='vip-offer'
  const store=new CaktoStore(':memory:')
  try{
    const wallet=store.createWallet(),callback=store.intent(wallet,'vip_lifetime')
    const purchase={id:'vip-phone-match',status:'paid',currency:'BRL',amount:8.48,baseAmount:7.49,
      offer_type:'main',product:{type:'unique'},offer:{id:'vip-offer',price:7.49},callback,
      customer:{phone:'5584988367303'}}
    assert.equal(store.apply('purchase_approved',purchase),'approved')
    assert.equal(store.hasLifetimeForPhone('558488367303'),true)
    assert.equal(typeof store.reserveByPhone('558488367303'),'string')
  }finally{
    store.db.close()
    if(previousSecret===undefined)delete process.env.LOCAL_WHATSAPP_ADMIN_SECRET
    else process.env.LOCAL_WHATSAPP_ADMIN_SECRET=previousSecret
    delete process.env.CAKTO_VIP_OFFER_ID
  }
})

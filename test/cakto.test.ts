import test from 'node:test'
import assert from 'node:assert/strict'
import {createHmac} from 'node:crypto'
import {CaktoStore,validCaktoSignature,caktoReady} from '../src/cakto.ts'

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

import assert from 'node:assert/strict'
import test from 'node:test'
import { createApp } from '../src/server.ts'

test('catálogo público apresenta preços de pagamento único e não habilita compras nesta etapa',async()=>{
  const server=createApp()
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  try{
    const {port}=server.address() as {port:number}
    const response=await fetch(`http://127.0.0.1:${port}/api/catalog`)
    assert.equal(response.status,200)
    const data=await response.json()
    assert.equal(data.checkout.enabled,false)
    assert.equal(data.checkout.provider,'cakto')
    assert.equal(data.benefitsStatus,'planned')
    assert.deepEqual(data.plans.map((plan:any)=>({id:plan.id,price:plan.priceCents,credits:plan.credits,billing:plan.billing})),[
      {id:'pack_15',price:899,credits:15,billing:'one_time'},
      {id:'vip_lifetime',price:1999,credits:null,billing:'one_time'},
    ])
    assert.equal(data.plans[0].creditsExpire,false)
    assert.equal(data.plans[1].lifetime,true)
    assert.ok(data.plans.every((plan:any)=>plan.directWhatsApp===false))
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()))}
})

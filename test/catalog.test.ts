import assert from 'node:assert/strict'
import test from 'node:test'
import {catalog,renderPlanCatalog} from '../src/catalog.ts'
import {caktoReady,caktoUpgradeReady} from '../src/cakto.ts'

test('catálogo mostra o total com taxa e habilita checkout configurado',()=>{
  const keys=['NODE_ENV','CAKTO_STORAGE_DRIVER','CAKTO_ENABLED','CAKTO_WEBHOOK_SECRET','CAKTO_PACK_OFFER_ID','CAKTO_VIP_OFFER_ID','CAKTO_UPGRADE_OFFER_ID']
  const previous=Object.fromEntries(keys.map(key=>[key,process.env[key]]))
  try{
    process.env.NODE_ENV='test'
    process.env.CAKTO_STORAGE_DRIVER='sqlite'
    process.env.CAKTO_ENABLED='true'
    process.env.CAKTO_WEBHOOK_SECRET='test-only-secret'
    process.env.CAKTO_PACK_OFFER_ID='pack-offer'
    process.env.CAKTO_VIP_OFFER_ID='vip-offer'
    process.env.CAKTO_UPGRADE_OFFER_ID='upgrade-offer'
    assert.deepEqual(catalog.plans.map(plan=>({id:plan.id,price:plan.priceCents,offerPrice:plan.offerPriceCents})),[
      {id:'pack_15',price:899,offerPrice:800},
      {id:'vip_lifetime',price:2000,offerPrice:1901},
    ])
    assert.equal(caktoReady(),true)
    assert.equal(caktoUpgradeReady(),true)
    const html=renderPlanCatalog()
    assert.match(html,/class="plan-price">R\$\s*8,99/)
    assert.match(html,/class="plan-price">R\$\s*20,00/)
    assert.match(html,/taxa de serviço de R\$\s*0,99 incluída/)
    assert.match(html,/data-plan="pack_15"[^>]*>Escolher Pacote 15/)
    assert.match(html,/billing-upgrade-button/)
    assert.match(html,/R\$ 10,02/)
    assert.match(html,/R\$ 11,01/)
  }finally{
    for(const key of keys){
      if(previous[key]===undefined)delete process.env[key]
      else process.env[key]=previous[key]
    }
  }
})

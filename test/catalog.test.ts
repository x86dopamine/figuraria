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
      {id:'pack_10',price:899,offerPrice:800},
      {id:'vip_lifetime',price:1348,offerPrice:1249},
    ])
    assert.equal(caktoReady(),true)
    assert.equal(caktoUpgradeReady(),false)
    const html=renderPlanCatalog()
    assert.match(html,/class="plan-price">R\$\s*13,48/)
    assert.match(html,/data-plan="vip_lifetime"/)
    assert.match(html,/Quero meu VIP vitalício/)
    assert.match(html,/taxa de serviço de R\$\s*0,99 incluída/)
    assert.match(html,/data-plan="pack_10"/)
    assert.match(html,/Comprar Pacote 10/)
    assert.match(html,/href="\/pacote-10"/)
    assert.doesNotMatch(html,/billing-upgrade-button/)
    assert.match(html,/66% OFF/)
    assert.match(html,/Antes <s>R\$\s*40,00<\/s>/)
    const [,packCard,vipCard]=html.split('<article class="plan-card')
    assert.match(packCard,/R\$\s*4,49 a mais no Pix/)
    assert.doesNotMatch(vipCard,/a mais no Pix/)
  }finally{
    for(const key of keys){
      if(previous[key]===undefined)delete process.env[key]
      else process.env[key]=previous[key]
    }
  }
})

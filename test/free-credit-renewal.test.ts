import test from 'node:test'
import assert from 'node:assert/strict'
import {renewFreeCredits} from '../src/free-credit-renewal.ts'
import {freeTrialPhoneHash} from '../src/free-trial-store.ts'
import {freeVipNotice} from '../src/free-vip-notice.ts'

test('renova o bot mesmo sem cadastro de crédito do site',async()=>{
  let botPhone=''
  const result=await renewFreeCredits('5584988367303',{
    renewSite:async()=> 'not-found',
    renewBot:async phone=>{botPhone=phone;return true},
  })
  assert.equal(result.siteRenewed,false)
  assert.equal(result.botRenewed,true)
  assert.equal(botPhone,'5584988367303')
})

test('renova crédito do site com formato brasileiro legado e preserva ausência de uso',async()=>{
  const legacy=freeTrialPhoneHash('558488367303')
  const result=await renewFreeCredits('5584988367303',{
    renewSite:async hash=>hash===legacy?'renewed':'not-found',
    renewBot:async()=>false,
  })
  assert.equal(result.siteRenewed,true)
  assert.equal(result.botRenewed,false)
})

test('aviso após entrega e nova tentativa apontam para as páginas sem checkout direto',()=>{
  for(const delivered of [true,false]){
    const message=freeVipNotice(delivered)
    assert.match(message,/20 segundos/)
    assert.match(message,/13,48 no PIX/)
    assert.doesNotMatch(message,/pay\.cakto\.com\.br|checkout\.example\.test|callback=/)
    assert.match(message,/https:\/\/figuraria\.onrender\.com\/pacote-10/)
    assert.match(message,/https:\/\/figuraria\.onrender\.com\/upsell/)
    assert.ok(message.indexOf('/pacote-10')<message.indexOf('/upsell'))
    assert.match(message,delivered?/foi entregue/:/já foi usado/)
  }
})

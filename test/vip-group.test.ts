import assert from 'node:assert/strict'
import test from 'node:test'
import {freeVipNotice,planWelcomeNotice,vipGroupUrl} from '../src/free-vip-notice.ts'
import {renderPlanCatalog} from '../src/catalog.ts'

test('mensagens e cartão de planos incluem o convite do grupo VIP',()=>{
  for(const message of [freeVipNotice(),freeVipNotice(true),planWelcomeNotice()]){
    assert.ok(message.includes(vipGroupUrl))
    assert.match(message,/grupo VIP/)
  }
  const catalog=renderPlanCatalog()
  assert.ok(catalog.includes(`href="${vipGroupUrl}"`))
  assert.match(catalog,/Já pagou\? Entrar no grupo VIP/)
})

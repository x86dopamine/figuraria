import assert from 'node:assert/strict'
import test from 'node:test'
import {freeVipNotice,freeVipGroupLinksNotice,planWelcomeNotice,vipGroupUrl} from '../src/free-vip-notice.ts'
import {renderPlanCatalog} from '../src/catalog.ts'

test('mensagens de resgate não incluem convite direto e cartão de planos mantém o convite',()=>{
  for(const message of [freeVipNotice(),freeVipNotice(true),planWelcomeNotice()]){
    assert.match(message,/grupo VIP/)
    assert.equal(message.includes(vipGroupUrl),false)
  }
  const catalog=renderPlanCatalog()
  assert.ok(catalog.includes(`href="${vipGroupUrl}"`))
  assert.match(catalog,/Já pagou\? Entrar no grupo VIP/)
})


test('aviso de entrega apresenta as duas opções com links clicáveis e mantém a indicação da compra',()=>{
  const referralCode='a'.repeat(32)
  const message=freeVipGroupLinksNotice(true,referralCode)
  assert.match(message,/Sua figurinha grátis foi entregue/)
  assert.match(message,/limite de 10 para 20 segundos/)
  const links=message.split('\n').filter(line=>line.startsWith('https://')).map(link=>new URL(link))
  assert.equal(links.length,2)
  assert.deepEqual(links.map(url=>url.pathname),Array(2).fill('/convite/'+referralCode))
  assert.deepEqual(links.map(url=>url.searchParams.get('plano')),['vip_lifetime','pack_10'])
})

test('aviso de crédito usado explica a indicação e inclui os dois checkouts',()=>{
  const message=freeVipGroupLinksNotice(false)
  assert.match(message,/Seu crédito grátis já foi usado/)
  assert.match(message,/A cada 2 amigos/)
  assert.match(message,/VIP vitalício/)
  assert.match(message,/Pacote 10/)
  const links=message.split('\n').filter(line=>line.startsWith('https://')).map(link=>new URL(link))
  assert.equal(links.length,2)
  assert.ok(links.every(url=>url.hostname==='pay.cakto.com.br'))
  assert.notEqual(links[0].pathname,links[1].pathname)
})

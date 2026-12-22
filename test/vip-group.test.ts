import assert from 'node:assert/strict'
import test from 'node:test'
import {freeVipNotice,freeVipInteractiveNotice,planWelcomeNotice,vipGroupUrl} from '../src/free-vip-notice.ts'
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


test('aviso de figurinha grátis no grupo usa dois checkouts e um botão de indicação',()=>{
  const message=freeVipInteractiveNotice('a'.repeat(32)) as any
  const interactive=message.interactiveMessage
  assert.match(interactive.body.text,/Sua figurinha grátis foi entregue/)
  assert.equal(interactive.nativeFlowMessage.buttons.length,3)
  const buttons=interactive.nativeFlowMessage.buttons.map((button:any)=>({name:button.name,...JSON.parse(button.buttonParamsJson)}))
  assert.equal(buttons[0].name,'cta_url')
  assert.match(buttons[0].url,/convite\/[a-f0-9]{32}\?plano=vip_lifetime/)
  assert.equal(buttons[1].name,'cta_url')
  assert.match(buttons[1].url,/convite\/[a-f0-9]{32}\?plano=pack_10/)
  assert.deepEqual({name:buttons[2].name,id:buttons[2].id},{name:'quick_reply',id:'.indicar'})
})
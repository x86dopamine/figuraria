import assert from 'node:assert/strict'
import test from 'node:test'
import {freeVipNotice,freeVipInteractiveNotice,planWelcomeNotice,vipGroupUrl} from '../src/free-vip-notice.ts'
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


test('aviso de figurinha grátis no grupo usa dois checkouts e um botão de indicação',()=>{
  const message=freeVipInteractiveNotice(true,'','a'.repeat(32)) as any
  const interactive=message.interactiveMessage
  assert.match(interactive.body.text,/Sua figurinha grátis foi entregue/)
  assert.equal(interactive.nativeFlowMessage.buttons.length,3)
  const buttons=interactive.nativeFlowMessage.buttons.map((button:any)=>({name:button.name,...JSON.parse(button.buttonParamsJson)}))
  assert.equal(buttons[0].name,'cta_url')
  assert.equal(buttons[0].display_text,'Quero criar figurinhas ilimitadas')
  assert.match(buttons[0].url,/convite\/[a-f0-9]{32}\?plano=vip_lifetime/)
  assert.equal(buttons[1].name,'cta_url')
  assert.match(buttons[1].url,/convite\/[a-f0-9]{32}\?plano=pack_10/)
  assert.deepEqual({name:buttons[2].name,id:buttons[2].id,display_text:buttons[2].display_text},{name:'quick_reply',id:'.indicar',display_text:'Link de indicação'})
})



test('aviso de crédito usado oferece convite e mantém os botões dos planos',()=>{
  const message=freeVipInteractiveNotice(false,'b'.repeat(32)) as any
  const interactive=message.interactiveMessage
  assert.match(interactive.body.text,/Seu crédito grátis já foi usado/)
  assert.match(interactive.body.text,/A cada 2 amigos/)
  const buttons=interactive.nativeFlowMessage.buttons.map((button:any)=>({name:button.name,...JSON.parse(button.buttonParamsJson)}))
  assert.equal(buttons.length,3)
  assert.equal(buttons[0].name,'cta_url')
  assert.match(buttons[0].url,/convite\/[a-f0-9]{32}$/)
  assert.deepEqual(buttons.map((button:any)=>button.display_text),['Compartilhar link','Quero criar figurinhas ilimitadas','Pacote criar 10 figurinhas'])
})

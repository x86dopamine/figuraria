import test from 'node:test'
import assert from 'node:assert/strict'
import {catalog,renderPlanCatalog,renderVipOffer} from '../src/catalog.ts'

test('comparação e oferta exibem preço e desconto vitalício consistentes',()=>{
  const vip=catalog.plans.find(plan=>plan.lifetime)!
  assert.equal(vip.previousPriceCents,4000)
  assert.equal(Math.round(100*(1-vip.priceCents/vip.previousPriceCents)),66)
  const catalogHtml=renderPlanCatalog()
  assert.match(catalogHtml,/<table>/)
  assert.match(catalogHtml,/66% OFF/)
  assert.match(catalogHtml,/de áudio por figurinha/)
  assert.match(catalogHtml,/Criações ilimitadas com pagamento único/)
  assert.match(catalogHtml,/WhatsApp/)
  assert.match(catalogHtml,/outros bots/)
  assert.match(catalogHtml,/<th scope="row">Áudio<\/th>/)
  assert.ok(catalogHtml.indexOf('Por que escolher a Figuraria?')<catalogHtml.indexOf('Escolha seu plano.'))
  assert.ok(catalogHtml.replace(/\s/g,' ').includes('R$ 40,00'))
  assert.ok(catalogHtml.replace(/\s/g,' ').includes('R$ 13,48'))
  assert.match(renderVipOffer(),/66% OFF/)
})

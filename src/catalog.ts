import {caktoReady,caktoUpgradeReady} from './cakto.ts'
import {vipGroupUrl} from './free-vip-notice.ts'
const arrowIcon="<svg class=\"ui-icon ui-icon-arrow\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\" focusable=\"false\"><path d=\"M7 17L17 7M8 7h9v9\"/></svg>"
const crownIcon="<svg class=\"ui-icon ui-icon-crown\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\" focusable=\"false\"><path d=\"M3 7l5 5 4-8 4 8 5-5-2 12H5z\"/></svg>"
// Checkout stays disabled until the operator configures real Cakto offers and webhook secret.
export const catalog = {
  currency:'BRL',
  benefitsStatus:'planned',
  checkout:{provider:'cakto',enabled:false,upgradeEnabled:false},
  plans:[
    {
      id:'pack_10',name:'Pacote 10',available:true,priceCents:899,offerPriceCents:800,billing:'one_time',
      credits:10,creditsExpire:false,lifetime:false,
      formats:['static','animated','sound'],maxAudioSeconds:20,
      voiceEffects:['normal','squirrel','distorted','deep','speed_1_4'],directWhatsApp:false,
      description:'Dez criações para guardar suas melhores reações.',
      features:[
        '10 figurinhas com som',
        'Créditos não expiram — use quando quiser',
        'Criação pelo site para Android e iPhone',
        'Figurinhas com áudio de até 20 segundos',
        'Efeitos: Esquilo, Estourado, Grave e 1.4x',
        '512 × 512 e áudio Opus',
        'Liberação automática após confirmação do pagamento',
      ],
    },
    {
      id:'vip_lifetime',name:'VIP vitalício',available:true,priceCents:1348,offerPriceCents:1249,previousPriceCents:4000,previousOfferPriceCents:[1249,1150,749,901,1901,1201],billing:'one_time',
      credits:null,creditsExpire:false,lifetime:true,
      formats:['static','animated','sound'],maxAudioSeconds:20,
      voiceEffects:['normal','squirrel','distorted','deep','speed_1_4'],directWhatsApp:false,
      description:'Crie quantas figurinhas com áudio quiser. É ilimitado, para sempre.',
      features:[
        'Quantas figurinhas com áudio você quiser',
        'Acesso vitalício — sem mensalidade',
        'Criação pelo site para Android e iPhone',
        'Efeitos: Esquilo, Estourado, Grave e 1.4x',
        'Figurinhas de até 20 segundos para assinantes',
        'Atendimento no privado',
        'Acesso ao grupo VIP no WhatsApp',
        'Liberação automática após confirmação do pagamento',
      ],
    },
  ],
} as const

const escape=(text:string)=>text.replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]!))

export function renderVipOffer(){
  const plan=catalog.plans.find(item=>item.lifetime)!
  const money=(cents:number)=>new Intl.NumberFormat('pt-BR',{style:'currency',currency:catalog.currency}).format(cents/100)
  const discount=Math.round(100*(1-plan.priceCents/plan.previousPriceCents))
  const enabled=caktoReady()
  return `<div class="offer-summary">
    <div><p class="offer-previous">De <s>${money(plan.previousPriceCents)}</s></p>
    <p class="offer-price">${money(plan.priceCents)} <small>no PIX</small></p></div>
    <span class="offer-discount">${discount}% OFF</span>
  </div>
  <p class="offer-details">Pagamento único. Taxa de serviço de ${money(plan.priceCents-plan.offerPriceCents)} incluída. No cartão e em parcelas, o total pode variar.</p>
  <button type="button" class="offer-cta" id="vip-checkout" ${enabled?'':'disabled'}>Ir para o checkout ${arrowIcon}</button>
  <p id="offer-status" class="offer-status" role="status">${enabled?'':'Pagamento temporariamente indisponível.'}</p>`
}

export function renderPackAlternative(){
  const plan=catalog.plans.find(item=>item.id==='pack_10')!
  const price=new Intl.NumberFormat('pt-BR',{style:'currency',currency:catalog.currency}).format(plan.priceCents/100)
  return `<div class="alternative-offer"><p class="alternative-label">Outra opção</p><h2>Pacote 10</h2>
    <p>10 figurinhas com áudio, créditos sem vencimento e pagamento único.</p>
    <p class="alternative-price">${price} <small>no PIX · taxa incluída</small></p>
    <button type="button" class="alternative-cta" data-checkout-plan="pack_10" ${caktoReady()?'':'disabled'}>Escolher Pacote 10 ${arrowIcon}</button>
    <p class="offer-status" id="pack-checkout-status" role="status"></p></div>`
}

export function renderPlanCatalog(){
  const enabled=caktoReady()
  const upgradeEnabled=caktoUpgradeReady()
  const [pack,vip]=catalog.plans
  const money=(cents:number)=>new Intl.NumberFormat('pt-BR',{style:'currency',currency:catalog.currency}).format(cents/100)
  const vipDifference=money(vip.priceCents-pack.priceCents)
  const discount=Math.round(100*(1-vip.priceCents/vip.previousPriceCents))
  const comparisonRows=[
    ['Áudio','Figurinha tradicional sem som','Som na própria figurinha'],
    ['Edição','Recorta todo errado','Recorte e efeitos de voz no navegador'],
    ['Duração','Só 5 segundos','Até 20 segundos com áudio'],
    ['Acesso','Planos caros ou que cobram mensalmente','Criações ilimitadas com pagamento único'],
  ]
  const offerFeatures={
    pack_10:['10 figurinhas com áudio de até 20 segundos','Créditos que não expiram','Editor com recorte e efeitos de voz','Liberação após a confirmação do pagamento'],
    vip_lifetime:['Figurinhas ilimitadas com áudio de até 20 segundos','Editor com recorte e efeitos de voz','Grupo VIP no WhatsApp e atendimento no privado','Liberação após a confirmação do pagamento'],
  }
  const cards=catalog.plans.filter(plan=>plan.available).map(plan=>`<article class="plan-card${plan.lifetime?' plan-vip plan-promo':''}" aria-labelledby="${plan.id}-title">
    <div class="plan-offer-label">${plan.lifetime?`<span>Oferta por tempo limitado</span><strong>${discount}% OFF</strong>`:'<span>Para criar de vez em quando</span>'}</div>
    <div class="plan-topline"><h3 id="${plan.id}-title">${escape(plan.name)}</h3><span class="plan-kind">${plan.lifetime?'Ilimitado':`${plan.credits} créditos`}</span></div>
    <p class="plan-description">${plan.lifetime?'Crie hoje e volte sempre que quiser. O acesso é seu para sempre.':'Tenha 10 criações prontas para usar no seu ritmo.'}</p>
    <div class="plan-price-box">
      <p class="plan-price">${money(plan.priceCents)} <small>no Pix</small></p>
      <p class="plan-payment">Pagamento único com taxa de serviço de ${money(plan.priceCents-plan.offerPriceCents)} incluída.</p>
      ${plan.lifetime?`<p class="plan-reference-price">Antes <s>${money(plan.previousPriceCents)}</s></p>`:''}
    </div>
    <p class="plan-value">${plan.lifetime?'<strong>O plano mais completo da Figuraria.</strong> Criações ilimitadas para sempre.':`Com o VIP, por <strong>${vipDifference} a mais no Pix</strong>, você passa de 10 criações para ilimitadas.`}</p>
    <ul class="plan-features">${offerFeatures[plan.id].map(feature=>`<li>${escape(feature)}</li>`).join('')}</ul>
    <button type="button" class="plan-buy" data-plan="${plan.id}" ${enabled?'':'disabled'} aria-describedby="plans-status">${enabled?(plan.lifetime?'Quero meu VIP vitalício':'Comprar Pacote 10'):'Compras em breve'} ${arrowIcon}</button>
  </article>`).join('')
  return `<section class="comparison-section" aria-labelledby="comparison-title">
    <div class="plan-comparison">
      <div class="comparison-heading">
        <div class="comparison-intro"><h2 id="comparison-title">Por que escolher a Figuraria?</h2><p class="comparison-headline">A reação é sua.<br>Até o som.</p><p class="comparison-summary">Escolha o trecho, ajuste a voz e transforme seu vídeo em figurinha para o WhatsApp.</p></div>
        <div class="comparison-sound"><div class="comparison-wave" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div><p><span>Até</span><strong>${vip.maxAudioSeconds}<span>s</span></strong><span>de áudio por figurinha</span></p></div>
      </div>
      <div class="comparison-scroll">
        <table>
          <thead><tr><th scope="col">Recurso</th><th scope="col">WhatsApp e outros bots</th><th scope="col" class="comparison-vip">Figuraria VIP</th></tr></thead>
          <tbody>
            ${comparisonRows.map(([feature,other,benefit])=>`<tr><th scope="row">${escape(feature)}</th><td>${escape(other)}</td><td class="comparison-vip"><div class="comparison-benefit"><span class="comparison-marker" aria-hidden="true">✓</span><span>${escape(benefit)}</span></div></td></tr>`).join('')}
          </tbody>
        </table>
      </div>
    </div>
  </section>
  <section class="pricing" id="planos" aria-labelledby="plans-title">
    <div class="pricing-heading"><div><h2 id="plans-title">Escolha seu plano.</h2><p>Comece com 10 criações ou libere o estúdio para sempre.</p></div></div>
    <p class="pricing-preview" id="plans-status" role="status">${enabled?'Pagamento seguro pelo checkout da Cakto. Seu acesso é liberado após a confirmação do pagamento.':'O checkout da Cakto está sendo configurado.'}</p>
    ${enabled?'<div class="billing-access"><details id="billing-restore-details"><summary>Inserir código de acesso</summary><form id="billing-restore"><label>Código privado de acesso <input name="code" autocomplete="off" required maxlength="64"></label><button type="submit">Recuperar acesso</button></form></details></div>':''}
    <div class="pricing-grid pricing-grid-promo">${cards}</div>
    <p class="account-message" id="billing-status" role="status" aria-live="polite" hidden></p>
    <aside class="vip-group-card" aria-labelledby="vip-group-title">
      <span class="vip-group-icon" aria-hidden="true">${crownIcon}</span>
      <div><h3 id="vip-group-title">Já pagou? Entrar no grupo VIP</h3><p>O VIP vitalício inclui acesso ao grupo exclusivo da Figuraria.</p></div>
      <a href="${vipGroupUrl}" target="_blank" rel="noopener noreferrer">Entrar no grupo VIP ${arrowIcon}</a>
    </aside>
    ${enabled?'<p class="pricing-note"><a href="/pacote-10">Conheça o Pacote 10</a> · <a href="/upsell">Conheça a oferta VIP vitalício</a></p>':''}
    ${upgradeEnabled?'<div class="billing-upgrade" id="billing-upgrade" hidden><div><strong>Já tem um pacote?</strong><p>Complete o upgrade para VIP vitalício. O valor mantém a diferença atual entre os planos; no PIX, total R$ 11,01 com a taxa de serviço. No cartão, o total pode variar.</p></div><button id="billing-upgrade-button" type="button">Fazer upgrade para VIP</button></div>':''}
    <p class="pricing-note">No VIP, a quantidade de criações é ilimitada, sem mensalidade, e cada figurinha pode ter até 20 segundos. No cartão e em parcelas, o total pode variar. A reprodução de som depende da versão do WhatsApp.</p>
  </section>`
}

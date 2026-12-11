import {caktoReady,caktoUpgradeReady} from './cakto.ts'
// Checkout stays disabled until the operator configures real Cakto offers and webhook secret.
export const catalog = {
  currency:'BRL',
  benefitsStatus:'planned',
  checkout:{provider:'cakto',enabled:false},
  plans:[
    {
      id:'pack_10',name:'Pacote 10',priceCents:899,offerPriceCents:800,billing:'one_time',
      credits:10,creditsExpire:false,lifetime:false,
      formats:['static','animated','sound'],maxAudioSeconds:15,
      voiceEffects:['normal','squirrel','distorted','deep','speed_1_4'],directWhatsApp:false,
      description:'Dez criações para guardar suas melhores reações.',
      features:[
        '10 figurinhas: estáticas, animadas ou com som',
        'Créditos não expiram — use quando quiser',
        'Criação pelo site para Android e iPhone',
        'Áudio de até 15 segundos',
        'Efeitos: Esquilo, Estourado, Grave e 1.4x',
        '512 × 512 e áudio Opus',
        'Liberação automática após confirmação do pagamento',
      ],
    },
    {
      id:'vip_lifetime',name:'VIP vitalício',priceCents:2000,offerPriceCents:1901,billing:'one_time',
      credits:null,creditsExpire:false,lifetime:true,
      formats:['static','animated','sound'],maxAudioSeconds:20,
      voiceEffects:['normal','squirrel','distorted','deep','speed_1_4'],directWhatsApp:false,
      description:'Um pagamento para criar quantas figurinhas quiser.',
      features:[
        'Figurinhas ilimitadas com som, sem som ou animadas',
        'Acesso vitalício — sem mensalidade',
        'Criação pelo site para Android e iPhone',
        'Efeitos: Esquilo, Estourado, Grave e 1.4x',
        'Áudio de até 20 segundos, 512 × 512 e Opus',
        'Atendimento no privado',
        'Liberação automática após confirmação do pagamento',
      ],
    },
  ],
} as const

const escape=(text:string)=>text.replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]!))

export function renderPlanCatalog(){
  const enabled=caktoReady()
  const upgradeEnabled=caktoUpgradeReady()
  const cards=catalog.plans.map(plan=>`<article class="plan-card${plan.lifetime?' plan-vip':''}" aria-labelledby="${plan.id}-title">
    <div class="plan-topline"><h3 id="${plan.id}-title">${escape(plan.name)}</h3><span class="plan-kind">${plan.lifetime?'Ilimitado':`${plan.credits} créditos`}</span></div>
    <p class="plan-description">${escape(plan.description)}</p>
    <p class="plan-price">${new Intl.NumberFormat('pt-BR',{style:'currency',currency:catalog.currency}).format(plan.priceCents/100)}</p>
    <p class="plan-payment">Pagamento único no PIX <span>taxa de serviço de R$ 0,99 incluída</span></p>
    <ul class="plan-features">${plan.features.map(feature=>`<li>${escape(feature)}</li>`).join('')}</ul>
    <button type="button" class="plan-buy" data-plan="${plan.id}" ${enabled?'':'disabled'} aria-describedby="plans-status">${enabled?'Escolher '+escape(plan.name):'Compras em breve'}</button>
  </article>`).join('')
  return `<section class="pricing" id="planos" aria-labelledby="plans-title">
    <div class="pricing-heading"><div><h2 id="plans-title">Escolha seu jeito de criar.</h2><p>Uma criação grátis para experimentar. Um pacote com 10 créditos ou VIP ilimitado.</p></div><span class="pricing-tag">Pagamento único</span></div>
    <p class="pricing-preview" id="plans-status" role="status">${enabled?'Pagamento seguro pelo checkout da Cakto. Após pagar, volte a esta página.':'O checkout da Cakto está sendo configurado. A primeira criação grátis pode ser ativada com a confirmação do WhatsApp.'}</p>
    ${enabled?'<div class="billing-access"><details id="billing-restore-details"><summary>Inserir código de acesso</summary><form id="billing-restore"><label>Código privado de acesso <input name="code" autocomplete="off" required maxlength="64"></label><button type="submit">Recuperar acesso</button></form></details></div>':''}
    <div class="pricing-grid">${cards}</div>
    ${upgradeEnabled?'<div class="billing-upgrade" id="billing-upgrade" hidden><div><strong>Já tem um pacote?</strong><p>Complete o upgrade para VIP vitalício. O valor mantém a diferença atual entre os planos; no PIX, total R$ 11,01 com a taxa de serviço. No cartão, o total pode variar.</p></div><button id="billing-upgrade-button" type="button">Fazer upgrade para VIP</button></div>':''}
    <p class="pricing-note">${enabled?'A primeira criação é grátis após confirmar seu número no WhatsApp. Depois, cada criação concluída consome um crédito; o VIP é ilimitado.':'Uma criação grátis será liberada após confirmar seu número no WhatsApp.'} A reprodução de som depende da versão do WhatsApp.</p>
  </section>`
}

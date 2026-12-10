import {caktoReady,caktoUpgradeReady} from './cakto.ts'
// Checkout stays disabled until the operator configures real Cakto offers and webhook secret.
export const catalog = {
  currency:'BRL',
  benefitsStatus:'planned',
  checkout:{provider:'cakto',enabled:false},
  plans:[
    {
      id:'pack_15',name:'Pacote 15',priceCents:899,offerPriceCents:800,billing:'one_time',
      credits:15,creditsExpire:false,lifetime:false,
      formats:['static','animated','sound'],maxAudioSeconds:15,
      voiceEffects:['normal','squirrel','distorted','deep','speed_1_4'],directWhatsApp:false,
      description:'Para experimentar e guardar suas melhores reações.',
      features:[
        '15 figurinhas: estáticas, animadas ou com som',
        'Créditos não expiram — use quando quiser',
        'Criação pelo site para Android e iPhone',
        'Áudio de até 15 segundos',
        'Efeitos: Esquilo, Estourado, Grave e 1.4x',
        '512 × 512 e áudio Opus',
        'Liberação automática após confirmação do PIX',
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
        'Liberação automática após confirmação do PIX',
      ],
    },
  ],
} as const

const escape=(text:string)=>text.replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]!))

export function renderPlanCatalog(){
  const enabled=caktoReady()
  const upgradeEnabled=caktoUpgradeReady()
  const cards=catalog.plans.map(plan=>`<article class="plan-card${plan.lifetime?' plan-vip':''}" aria-labelledby="${plan.id}-title">
    <div class="plan-topline"><h3 id="${plan.id}-title">${escape(plan.name)}</h3><span class="plan-kind">${plan.lifetime?'Ilimitado':'15 créditos'}</span></div>
    <p class="plan-description">${escape(plan.description)}</p>
    <p class="plan-price">${new Intl.NumberFormat('pt-BR',{style:'currency',currency:catalog.currency}).format(plan.priceCents/100)}</p>
    <p class="plan-payment">Pagamento único no PIX <span>taxa de serviço de R$ 0,99 incluída</span></p>
    <ul class="plan-features">${plan.features.map(feature=>`<li>${escape(feature)}</li>`).join('')}</ul>
    <button type="button" class="plan-buy" data-plan="${plan.id}" ${enabled?'':'disabled'} aria-describedby="plans-status">${enabled?'Escolher '+escape(plan.name):'Compras em breve'}</button>
  </article>`).join('')
  return `<section class="pricing" id="planos" aria-labelledby="plans-title">
    <div class="pricing-heading"><div><h2 id="plans-title">Escolha seu jeito de criar.</h2><p>Um pacote para começar. Um VIP para todas as suas ideias.</p></div><span class="pricing-tag">Pagamento único</span></div>
    <p class="pricing-preview" id="plans-status" role="status">${enabled?'Pagamento seguro pelo checkout da Cakto. Após pagar, volte a esta página.':'Prévia dos planos e benefícios. As compras e os benefícios pagos ainda não estão ativados nesta versão de testes.'}</p>
    ${enabled?'<div class="billing-access"><p id="billing-status" role="status"></p><p id="billing-recovery" hidden>Guarde este código para acessar suas compras em outro aparelho: <code id="billing-code"></code></p><details><summary>Já comprei em outro aparelho</summary><form id="billing-restore"><label>Código privado de acesso <input name="code" autocomplete="off" required maxlength="64"></label><button type="submit">Recuperar acesso</button></form></details></div>':''}
    <div class="pricing-grid">${cards}</div>
    ${upgradeEnabled?'<div class="billing-upgrade" id="billing-upgrade" hidden><div><strong>Já tem o Pacote 15?</strong><p>Complete o upgrade para VIP vitalício. Valor base R$ 10,02; no PIX, total R$ 11,01 com a taxa de serviço. No cartão, o total pode variar.</p></div><button id="billing-upgrade-button" type="button">Fazer upgrade para VIP</button></div>':''}
    <p class="pricing-note">${enabled?'A prévia do editor é gratuita. Cada criação concluída consome um crédito; o VIP é ilimitado.':'O criador continua liberado para testes. Os recursos previstos acima serão ativados nas próximas etapas;'} a reprodução de som depende da versão do WhatsApp.</p>
  </section>`
}

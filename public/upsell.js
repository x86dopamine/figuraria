async function openCheckout(checkoutButton,checkoutStatus,plan){
  checkoutButton.disabled=true
  checkoutButton.dataset.opened='true'
  if(checkoutStatus)checkoutStatus.textContent='Abrindo o checkout…'
  try {
    const response = await fetch('/api/cakto/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ plan }),
    })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error || 'O checkout está indisponível.')
    const checkout = new URL(result.url)
    if (checkout.origin !== 'https://pay.cakto.com.br' || !checkout.searchParams.has('callback')) {
      throw new Error('Não foi possível abrir o checkout seguro.')
    }
    window.location.assign(checkout.href)
  } catch (error) {
    if(checkoutStatus)checkoutStatus.textContent = error.message || 'Não foi possível abrir o checkout. Tente novamente.'
    checkoutButton.disabled = false
    checkoutButton.dataset.opened='false'
  }
}
const checkoutButton=document.getElementById('vip-checkout')
const checkoutStatus=document.getElementById('offer-status')
checkoutButton?.addEventListener('click',()=>openCheckout(checkoutButton,checkoutStatus,'vip_lifetime'))
document.querySelectorAll('[data-checkout-plan]').forEach(button=>button.addEventListener('click',()=>
  openCheckout(button,document.getElementById('pack-checkout-status'),button.dataset.checkoutPlan)))

window.addEventListener('pageshow', event => {
  if(event.persisted){
    document.querySelectorAll('[data-checkout-plan]').forEach(button=>{if(button.dataset.opened==='true'){button.disabled=false;button.dataset.opened='false';const status=document.getElementById('pack-checkout-status');if(status)status.textContent=''}})
  }
  if (!event.persisted || !checkoutButton || !checkoutStatus?.textContent.startsWith('Abrindo')) return
  checkoutButton.disabled = false
  checkoutStatus.textContent = ''
})

async function checkSavedRedemption(){
  try{
    const response=await fetch('/api/redemption/status',{cache:'no-store'});
    if(!response.ok||!(await response.json()).pending)return;
    const offer=document.getElementById('redemption-offer');
    if(offer){
      offer.hidden=false;
      document.getElementById('offer-card-title').textContent='Resgate sua figurinha com o VIP';
      const context=document.querySelector('.offer-context:not(#redemption-offer)');
      if(context)context.hidden=true;
    }
    const resume=document.getElementById('resume-redemption');
    if(resume){
      document.querySelector('.thanks-steps')?.setAttribute('hidden','');
      document.querySelector('a[href^="https://wa.me/"]')?.setAttribute('hidden','');
      resume.hidden=false;
      for(let attempt=0;attempt<30;attempt++){
        const access=await fetch('/api/cakto/access',{cache:'no-store'});
        if(access.ok&&(await access.json()).active){location.assign('/?resgatar=1');return;}
        await new Promise(resolve=>setTimeout(resolve,3000));
      }
    }
  }catch{/* The saved creation can be checked again on reload. */}
}
checkSavedRedemption();

(()=>{
  const status=document.getElementById('billing-status');if(!status)return;
  let pending=false,simulated=false,upgradePending=false;
  async function refresh(){
    try{const response=await fetch('/api/cakto/access');const data=await response.json();if(!response.ok)return;
      simulated=Boolean(data.simulated);
      status.textContent=data.simulated?`Simulação gratuita ativa até ${new Date(data.testExpiresAt).toLocaleTimeString('pt-BR')}. Nenhuma cobrança foi feita.`:
        data.lifetime?'VIP vitalício ativo. Crie quantas figurinhas quiser.':data.active?`${data.credits} crédito(s) disponível(is).`:pending?'Aguardando a confirmação do pagamento. O código será enviado ao WhatsApp e ao e-mail do checkout quando os canais estiverem configurados.':'Escolha seu plano para começar.';
      if(data.active){pending=false;document.getElementById('billing-checkout-link')?.remove();}
      const upgrade=document.getElementById('billing-upgrade');if(upgrade)upgrade.hidden=!data.upgradeEligible||upgradePending;
      window.dispatchEvent(new CustomEvent('figuraria:billing',{detail:data}));
    }catch{status.textContent='Não foi possível consultar seu acesso. Atualize a página.';}
  }
  document.querySelectorAll('.plan-buy').forEach(button=>button.addEventListener('click',async()=>{
    button.disabled=true;
    try{
      const response=await fetch('/api/cakto/checkout',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({plan:button.dataset.plan})});
      const data=await response.json();if(!response.ok)throw Error(data.error);
      const link=new URL(data.url);if(link.origin!=='https://pay.cakto.com.br')throw Error('Checkout inválido.');
      document.getElementById('billing-code').textContent=data.accessCode;
      document.getElementById('billing-recovery').hidden=false;
      pending=true;
      status.textContent='Abra o checkout e, depois de pagar, volte aqui.';
      document.getElementById('billing-checkout-link')?.remove();
      const a=document.createElement('a');a.id='billing-checkout-link';a.href=link.href;a.target='_blank';a.rel='noopener noreferrer';a.textContent='Continuar para o pagamento';status.insertAdjacentElement('afterend',a);
      // The deliberate second tap works reliably on iOS without async-popup blocking.
      a.className='hero-cta';
    }catch(error){status.textContent=error.message||'Não foi possível abrir o pagamento.';}
    finally{button.disabled=false;}
  }));
  document.getElementById('billing-upgrade-button')?.addEventListener('click',async event=>{
    const button=event.currentTarget;button.disabled=true;
    try{
      const response=await fetch('/api/cakto/upgrade',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
      const data=await response.json();if(!response.ok)throw Error(data.error);
      const link=new URL(data.url);if(link.origin!=='https://pay.cakto.com.br')throw Error('Checkout inválido.');
      upgradePending=true;pending=true;status.textContent='Abra o checkout para concluir o upgrade. O VIP ativa depois da confirmação.';
      document.getElementById('billing-checkout-link')?.remove();
      const a=document.createElement('a');a.id='billing-checkout-link';a.href=link.href;a.target='_blank';a.rel='noopener noreferrer';a.textContent='Continuar para o upgrade';a.className='hero-cta';status.insertAdjacentElement('afterend',a);
    }catch(error){status.textContent=error.message||'Não foi possível abrir o upgrade.';button.disabled=false;}
  });
  document.getElementById('billing-restore').addEventListener('submit',async event=>{
    event.preventDefault();const form=event.currentTarget;
    try{const response=await fetch('/api/cakto/restore',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code:form.elements.code.value.trim()})});
      const data=await response.json();if(!response.ok)throw Error(data.error);form.reset();await refresh();
    }catch(error){status.textContent=error.message;}
  });
  window.addEventListener('focus',refresh);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
  window.addEventListener('figuraria:created',refresh);
  setInterval(()=>{if(!document.hidden&&(pending||simulated))refresh();},5000);
  refresh();
})();

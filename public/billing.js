(()=>{
  const status=document.getElementById('billing-status');if(!status)return;
  let pending=false;
  async function refresh(){
    try{const response=await fetch('/api/cakto/access');const data=await response.json();if(!response.ok)return;
      status.textContent=data.lifetime?'VIP vitalício ativo. Crie quantas figurinhas quiser.':data.active?`${data.credits} crédito(s) disponível(is).`:data.upgradeEligible?'Seus créditos do Pacote 15 acabaram. Faça upgrade para continuar como VIP.':pending?'Aguardando a confirmação do pagamento. O código será enviado ao WhatsApp e ao e-mail do checkout quando os canais estiverem configurados.':'Escolha seu plano para começar.';
      if(data.active){pending=false;document.getElementById('billing-checkout-link')?.remove();}
      const upgrade=document.getElementById('billing-upgrade');if(upgrade)upgrade.hidden=!data.upgradeEligible;
      window.dispatchEvent(new CustomEvent('figuraria:billing',{detail:data}));
    }catch{status.textContent='Não foi possível consultar seu acesso. Atualize a página.';}
  }
  document.querySelectorAll('.plan-buy').forEach(button=>button.addEventListener('click',async()=>{
    button.disabled=true;
    try{
      const response=await fetch('/api/cakto/checkout',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({plan:button.dataset.plan})});
      const data=await response.json();if(!response.ok)throw Error(data.error);
      const link=new URL(data.url);if(link.origin!=='https://pay.cakto.com.br')throw Error('Checkout inválido.');
      pending=true;
      document.getElementById('billing-checkout-link')?.remove();
      window.location.assign(link.href);
    }catch(error){status.textContent=error.message||'Não foi possível abrir o pagamento.';}
    finally{button.disabled=false;}
  }));
  document.getElementById('billing-upgrade-button')?.addEventListener('click',async event=>{
    const button=event.currentTarget;button.disabled=true;
    try{
      const response=await fetch('/api/cakto/upgrade',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
      const data=await response.json();if(!response.ok)throw Error(data.error);
      const link=new URL(data.url);if(link.origin!=='https://pay.cakto.com.br')throw Error('Checkout inválido.');
      pending=true;
      document.getElementById('billing-checkout-link')?.remove();
      window.location.assign(link.href);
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
  setInterval(()=>{if(!document.hidden&&pending)refresh();},5000);
  refresh();
})();


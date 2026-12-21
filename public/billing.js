(()=>{
  const status=document.getElementById('billing-status');
  const dock=document.getElementById('account-dock');
  const planLabel=document.getElementById('account-plan-label');
  const crown=document.getElementById('account-plan-crown');
  const accountAction=document.getElementById('account-action');
  if(!status||!dock||!planLabel||!crown||!accountAction)return;
  let pending=false;
  let accessRequest=0;
  function message(text='',anchor){
    if(anchor)anchor.after(status);
    status.textContent=text;
    status.hidden=!text;
  }
  function setAccess(data){
    const hasPurchase=Boolean(data.active||data.upgradeEligible);
    crown.hidden=!data.lifetime;
    planLabel.textContent=data.lifetime?'Ilimitado':`${data.credits} ${data.credits===1?'figurinha restante':'figurinhas restantes'}`;
    accountAction.disabled=!hasPurchase;
    dock.hidden=!hasPurchase;
    document.body.classList.toggle('has-account-dock',hasPurchase);
  }
  async function refresh(){
    const request=++accessRequest;
    try{const response=await fetch('/api/cakto/access');const data=await response.json();if(!response.ok)throw Error(data.error||'Acesso temporariamente indisponível.');
      if(request!==accessRequest)return;
      setAccess(data);
      if(data.active){pending=false;document.getElementById('billing-checkout-link')?.remove();}
      const upgrade=document.getElementById('billing-upgrade');if(upgrade)upgrade.hidden=!data.upgradeEligible;
      window.dispatchEvent(new CustomEvent('figuraria:billing',{detail:data}));
      message(pending&&!data.active?'Aguardando a confirmação do pagamento.':'');
    }catch(error){
      if(request!==accessRequest)return;
      setAccess({active:false,lifetime:false,credits:0});
      message(error.message||'Não foi possível consultar seu acesso. Atualize a página.');
    }
  }
  window.figurariaEnsureCreationAccess=async()=>{
    return true;
  };
  accountAction.addEventListener('click',async()=>{
    accountAction.disabled=true;
    try{
      const response=await fetch('/api/cakto/logout',{method:'POST'});
      const data=await response.json();if(!response.ok||!data.loggedOut)throw Error(data.error||'Não foi possível sair da conta.');
      ++accessRequest;pending=false;setAccess({active:false,lifetime:false,credits:0});
      await refresh();message('Acesso desconectado deste navegador. Sua compra continua salva.',document.getElementById('plans-status'));
    }catch(error){message(error.message||'Não foi possível sair da conta.',document.getElementById('plans-status'));accountAction.disabled=false;}
  });
  document.querySelectorAll('.plan-buy').forEach(button=>button.addEventListener('click',async()=>{
    button.disabled=true;
    try{
      const response=await fetch('/api/cakto/checkout',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({plan:button.dataset.plan})});
      const data=await response.json();if(!response.ok)throw Error(data.error);
      const link=new URL(data.url);if(link.origin!=='https://pay.cakto.com.br')throw Error('Checkout inválido.');
      pending=true;
      document.getElementById('billing-checkout-link')?.remove();
      window.location.assign(link.href);
    }catch(error){message(error.message||'Não foi possível abrir o pagamento.',button);}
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
    }catch(error){message(error.message||'Não foi possível abrir o upgrade.',button);button.disabled=false;}
  });
  document.getElementById('billing-restore')?.addEventListener('submit',async event=>{
    event.preventDefault();const form=event.currentTarget;
    try{const response=await fetch('/api/cakto/restore',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code:form.elements.code.value.trim()})});
      const data=await response.json();if(!response.ok)throw Error(data.error);form.reset();await refresh();message('Compra recuperada neste navegador.',form);
    }catch(error){message(error.message||'Não foi possível recuperar a compra.',form);}
  });
  window.addEventListener('focus',refresh);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
  window.addEventListener('figuraria:created',refresh);
  setInterval(()=>{if(!document.hidden&&pending)refresh();},5000);
  refresh();
})();

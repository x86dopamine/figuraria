(()=>{
  const status=document.getElementById('billing-status');
  const planLabel=document.getElementById('account-plan-label');
  const crown=document.getElementById('account-plan-crown');
  const accountAction=document.getElementById('account-action');
  if(!status||!planLabel||!crown||!accountAction)return;
  let pending=false;
  let accessData={active:false,lifetime:false,credits:0,upgradeEligible:false};
  function message(text=''){
    status.textContent=text;
    status.hidden=!text;
  }
  function setAccess(data){
    accessData=data;
    const hasPurchase=Boolean(data.active||data.upgradeEligible);
    crown.hidden=!data.lifetime;
    planLabel.textContent=data.lifetime?'Ilimitado':hasPurchase?`${data.credits} ${data.credits===1?'figurinha restante':'figurinhas restantes'}`:'Nenhum plano ativo';
    accountAction.dataset.action=hasPurchase?'logout':'restore';
    accountAction.classList.toggle('account-action-logout',hasPurchase);
    accountAction.textContent=hasPurchase?'Sair da conta':'Já comprei em outro aparelho';
    accountAction.disabled=false;
  }
  async function refresh(){
    try{const response=await fetch('/api/cakto/access');const data=await response.json();if(!response.ok)throw Error(data.error||'Acesso temporariamente indisponível.');
      setAccess(data);
      if(data.active){pending=false;document.getElementById('billing-checkout-link')?.remove();}
      const upgrade=document.getElementById('billing-upgrade');if(upgrade)upgrade.hidden=!data.upgradeEligible;
      window.dispatchEvent(new CustomEvent('figuraria:billing',{detail:data}));
      message(pending&&!data.active?'Aguardando a confirmação do pagamento.':'');
    }catch(error){
      planLabel.textContent='Acesso indisponível';crown.hidden=true;
      accountAction.dataset.action='restore';accountAction.classList.remove('account-action-logout');
      accountAction.textContent='Já comprei em outro aparelho';accountAction.disabled=false;
      message(error.message||'Não foi possível consultar seu acesso. Atualize a página.');
    }
  }
  window.figurariaEnsureCreationAccess=async()=>{
    try{await refresh();}catch(error){message(error.message||'Não foi possível consultar seu acesso.','error');return false;}
    if(accessData.active)return true;
    message('Escolha o Pacote 10 ou o VIP vitalício para criar figurinhas.');
    document.getElementById('planos')?.scrollIntoView({behavior:'smooth',block:'center'});return false;
  };
  accountAction.addEventListener('click',async()=>{
    if(accountAction.dataset.action==='restore'){
      const details=document.getElementById('billing-restore-details');
      if(!details){message('A recuperação de compras está temporariamente indisponível.');return;}
      details.open=true;details.scrollIntoView({behavior:'smooth',block:'center'});
      window.setTimeout(()=>details.querySelector('input[name="code"]')?.focus({preventScroll:true}),250);
      return;
    }
    accountAction.disabled=true;
    try{
      const response=await fetch('/api/cakto/logout',{method:'POST'});
      const data=await response.json();if(!response.ok||!data.loggedOut)throw Error(data.error||'Não foi possível sair da conta.');
      pending=false;await refresh();message('Acesso desconectado deste navegador. Sua compra continua salva.');
    }catch(error){message(error.message||'Não foi possível sair da conta.');accountAction.disabled=false;}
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
    }catch(error){message(error.message||'Não foi possível abrir o pagamento.');}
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
    }catch(error){message(error.message||'Não foi possível abrir o upgrade.');button.disabled=false;}
  });
  document.getElementById('billing-restore')?.addEventListener('submit',async event=>{
    event.preventDefault();const form=event.currentTarget;
    try{const response=await fetch('/api/cakto/restore',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code:form.elements.code.value.trim()})});
      const data=await response.json();if(!response.ok)throw Error(data.error);form.reset();await refresh();message('Compra recuperada neste navegador.');
    }catch(error){message(error.message||'Não foi possível recuperar a compra.');}
  });
  window.addEventListener('focus',refresh);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
  window.addEventListener('figuraria:created',refresh);
  setInterval(()=>{if(!document.hidden&&pending)refresh();},5000);
  refresh();
})();

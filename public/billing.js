(()=>{
  const status=document.getElementById('billing-status');
  const planLabel=document.getElementById('account-plan-label');
  const crown=document.getElementById('account-plan-crown');
  const accountAction=document.getElementById('account-action');
  if(!status||!planLabel||!crown||!accountAction)return;
  let pending=false;
  let accessData={active:false,lifetime:false,credits:0,upgradeEligible:false};
  let trialData={state:'none',credits:0};
  let resolveTrialDialog;
  function message(text=''){
    status.textContent=text;
    status.hidden=!text;
  }
  function setAccess(data,trial){
    accessData=data;trialData=trial;
    const hasPurchase=Boolean(data.active||data.upgradeEligible);
    crown.hidden=!data.lifetime;
    const trialLabel=trial.state==='available'?'1 figurinha grátis disponível':trial.state==='reserved'?'Criação grátis em andamento · 1 crédito preservado':trial.state==='pending'?'Código grátis pronto · 1 crédito preservado':trial.state==='spent'?'Crédito grátis resgatado':'';
    planLabel.textContent=data.lifetime?'Ilimitado':hasPurchase?`${data.credits} ${data.credits===1?'figurinha restante':'figurinhas restantes'}`:trialLabel||'Nenhum plano ativo';
    accountAction.dataset.action=hasPurchase?'logout':'restore';
    accountAction.classList.toggle('account-action-logout',hasPurchase);
    accountAction.textContent=hasPurchase?'Sair da conta':'Já comprei em outro aparelho';
    accountAction.disabled=false;
    const hideOffer=Boolean(data.active||['reserved','pending','spent'].includes(trial.state));
    document.getElementById('first-sticker-offer')?.toggleAttribute('hidden',hideOffer);
    document.getElementById('editor-free-offer')?.toggleAttribute('hidden',hideOffer);
    const recovery=document.getElementById('free-trial-recovery');
    const recoveryCode=document.getElementById('free-trial-recovery-code');
    const code=trial.state==='pending'&&typeof trial.deliveryCode==='string'?trial.deliveryCode:'';
    document.body.classList.toggle('has-free-trial-recovery',Boolean(code));
    if(recovery&&recoveryCode){
      recovery.hidden=!code;
      recoveryCode.textContent=code;
      const open=document.getElementById('free-trial-recovery-open');
      let safeUrl='';
      try{const candidate=new URL(trial.whatsappUrl);if(candidate.origin==='https://wa.me'&&/^\/\d{8,15}$/.test(candidate.pathname)&&candidate.searchParams.get('text')===code)safeUrl=candidate.href}catch{}
      if(open){open.hidden=!safeUrl;if(safeUrl)open.href=safeUrl;else open.removeAttribute('href');}
    }
  }
  async function refresh(){
    try{const response=await fetch('/api/cakto/access');const data=await response.json();if(!response.ok)throw Error(data.error||'Acesso temporariamente indisponível.');
      let trial={state:'none',credits:0};
      try{const trialResponse=await fetch('/api/free-trial/status');const trialResult=await trialResponse.json();if(trialResponse.ok)trial=trialResult;}catch{}
      setAccess(data,trial);
      if(data.active){pending=false;document.getElementById('billing-checkout-link')?.remove();}
      const upgrade=document.getElementById('billing-upgrade');if(upgrade)upgrade.hidden=!data.upgradeEligible;
      window.dispatchEvent(new CustomEvent('figuraria:billing',{detail:{...data,freeTrial:trial}}));
      message(pending&&!data.active?'Aguardando a confirmação do pagamento.':'');
    }catch(error){
      planLabel.textContent='Acesso indisponível';crown.hidden=true;
      accountAction.dataset.action='restore';accountAction.classList.remove('account-action-logout');
      accountAction.textContent='Já comprei em outro aparelho';accountAction.disabled=false;
      message(error.message||'Não foi possível consultar seu acesso. Atualize a página.');
    }
  }
  const trialDialog=document.getElementById('free-trial-dialog');
  const trialForm=document.getElementById('free-trial-form');
  const phoneStep=document.getElementById('free-trial-phone-step');
  const codeStep=document.getElementById('free-trial-code-step');
  const phoneInput=document.getElementById('free-trial-phone');
  const codeInput=document.getElementById('free-trial-code');
  const trialFeedback=document.getElementById('free-trial-feedback');
  function trialMessage(text='',error=false){trialFeedback.textContent=text;trialFeedback.dataset.state=error?'error':'';}
  function openTrialDialog(){
    if(!trialDialog)return Promise.resolve(false);
    return new Promise(resolve=>{
      resolveTrialDialog=resolve;trialDialog.dataset.allowed='false';
      phoneStep.hidden=false;codeStep.hidden=true;trialMessage('');
      if(!trialDialog.open)trialDialog.showModal();
      window.setTimeout(()=>phoneInput.focus({preventScroll:true}),80);
    });
  }
  function finishTrialDialog(allowed){if(!trialDialog?.open)return;trialDialog.dataset.allowed=allowed?'true':'false';trialDialog.close();}
  trialDialog?.addEventListener('close',()=>{
    const allowed=trialDialog.dataset.allowed==='true';delete trialDialog.dataset.allowed;
    const resolve=resolveTrialDialog;resolveTrialDialog=undefined;resolve?.(allowed);
  });
  document.getElementById('free-trial-close')?.addEventListener('click',()=>finishTrialDialog(false));
  document.getElementById('free-trial-back')?.addEventListener('click',()=>{codeStep.hidden=true;phoneStep.hidden=false;trialMessage('');phoneInput.focus();});
  document.getElementById('free-trial-recovery-copy')?.addEventListener('click',async()=>{
    const code=document.getElementById('free-trial-recovery-code')?.textContent||'';
    const feedback=document.getElementById('free-trial-recovery-status');
    if(!code||!feedback)return;
    try{await navigator.clipboard.writeText(code);feedback.textContent='Código copiado. Envie-o na conversa da Figuraria no WhatsApp.';}
    catch{feedback.textContent='Selecione o código acima e copie para enviar no WhatsApp.';}
  });
  trialForm?.addEventListener('submit',async event=>{
    event.preventDefault();
    const verifying=!codeStep.hidden;
    const button=document.getElementById(verifying?'free-trial-verify':'free-trial-send');
    button.disabled=true;trialMessage(verifying?'Confirmando o número…':'Enviando código pelo WhatsApp…');
    try{
      const response=await fetch(verifying?'/api/free-trial/verify':'/api/free-trial/start',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({phone:phoneInput.value,code:codeInput.value.trim()})
      });
      const data=await response.json();if(!response.ok)throw Error(data.error||'Não foi possível confirmar o WhatsApp.');
      if(!verifying){phoneStep.hidden=true;codeStep.hidden=false;trialMessage('Código enviado. Confira a conversa com a Figuraria no WhatsApp.');codeInput.focus();return;}
      trialData={state:'available',credits:1};
      await refresh();
      finishTrialDialog(true);
      message(data.messageSent===false?(data.confirmationError||'Crédito grátis ativado. A confirmação do bot não chegou; você já pode criar sua figurinha.'):'Crédito grátis ativado. Você já pode criar sua figurinha.','success');
    }catch(error){trialMessage(error.message||'Não foi possível continuar.',true);}
    finally{button.disabled=false;}
  });
  window.figurariaEnsureCreationAccess=async()=>{
    try{await refresh();}catch(error){message(error.message||'Não foi possível consultar seu acesso.','error');return false;}
    if(accessData.active)return true;
    if(trialData.state==='available')return true;
    if(trialData.state==='reserved'||trialData.state==='pending'){
      message(trialData.state==='pending'?'Seu código grátis está salvo no rodapé. Envie-o no WhatsApp para receber a figurinha.':'Sua criação grátis está em andamento. Aguarde a preparação do código.','error');return false;
    }
    if(trialData.state==='spent'){
      message('Sua criação grátis já foi usada. Escolha um plano para continuar.','error');document.getElementById('planos')?.scrollIntoView({behavior:'smooth',block:'center'});return false;
    }
    return await openTrialDialog();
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
  window.addEventListener('figuraria:free-trial-refresh',refresh);
  setInterval(()=>{if(!document.hidden&&pending)refresh();},5000);
  setInterval(()=>{if(!document.hidden&&trialData.state==='pending')refresh();},10000);
  refresh();
})();

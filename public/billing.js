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
  let reconfirmingTrial=false;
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
  const countryButton=document.getElementById('free-trial-country-button');
  const countryMenu=document.getElementById('free-trial-country-picker');
  const countrySearch=document.getElementById('free-trial-country-search');
  const countryList=document.getElementById('free-trial-country-list');
  const countryFlag=document.getElementById('free-trial-country-flag');
  const countryDial=document.getElementById('free-trial-country-dial');
  const countryWrap=countryButton?.parentElement;
  const countryNames=typeof Intl.DisplayNames==='function'?new Intl.DisplayNames(['pt-BR'],{type:'region'}):null;
  const countries=(Array.isArray(window.FigurariaCountryCodes)?window.FigurariaCountryCodes:[])
    .map(([iso2,callingCode,flag,englishName,trunkPrefix])=>{
      let name=englishName;try{name=countryNames?.of(iso2)||englishName;}catch{}
      return {iso2,callingCode,flag,englishName,name,trunkPrefix};
    }).sort((a,b)=>a.iso2==='BR'?-1:b.iso2==='BR'?1:a.name.localeCompare(b.name,'pt-BR'));
  let selectedCountry=countries.find(country=>country.iso2==='BR')||{iso2:'BR',callingCode:'55',flag:'🇧🇷',name:'Brasil',englishName:'Brazil',trunkPrefix:'0'};
  function updateCountryButton(){
    countryFlag.textContent=selectedCountry.flag;countryDial.textContent='+'+selectedCountry.callingCode;
    countryButton.setAttribute('aria-label',selectedCountry.name+', código +'+selectedCountry.callingCode+'. Escolher país');
  }
  function searchKey(value){return String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('pt-BR').trim();}
  function visibleCountryOptions(){return [...countryList.querySelectorAll('.free-trial-country-option')];}
  function renderCountryOptions(){
    const query=searchKey(countrySearch.value),queryDigits=query.replace(/\D/g,'');
    const matches=countries.filter(country=>!query||searchKey(country.name).includes(query)||searchKey(country.englishName).includes(query)||
      searchKey(country.iso2).includes(query)||(queryDigits&&country.callingCode.includes(queryDigits)));
    countryList.replaceChildren();
    if(!matches.length){const empty=document.createElement('p');empty.className='free-trial-country-empty';empty.textContent='Nenhum país encontrado.';countryList.append(empty);return;}
    for(const country of matches){
      const option=document.createElement('button');option.type='button';option.className='free-trial-country-option';
      option.setAttribute('role','option');option.setAttribute('aria-selected',String(country.iso2===selectedCountry.iso2));option.tabIndex=-1;option.dataset.iso2=country.iso2;
      const name=document.createElement('span');name.className='free-trial-country-name';name.textContent=country.flag+' '+country.name;
      const dial=document.createElement('span');dial.className='free-trial-country-code';dial.textContent='+'+country.callingCode;option.append(name,dial);
      option.addEventListener('click',()=>{selectedCountry=country;updateCountryButton();closeCountryPicker();phoneInput.focus();});
      countryList.append(option);
    }
  }
  function openCountryPicker(){countryMenu.hidden=false;countryButton.setAttribute('aria-expanded','true');countrySearch.value='';renderCountryOptions();window.requestAnimationFrame(()=>countrySearch.focus({preventScroll:true}));}
  function closeCountryPicker(){countryMenu.hidden=true;countryButton.setAttribute('aria-expanded','false');}
  countryButton?.addEventListener('click',()=>countryMenu.hidden?openCountryPicker():closeCountryPicker());
  countrySearch?.addEventListener('input',renderCountryOptions);
  countrySearch?.addEventListener('keydown',event=>{
    if(event.key==='Escape'){event.preventDefault();closeCountryPicker();countryButton.focus();return;}
    if(event.key==='ArrowDown'||event.key==='Enter'){const first=visibleCountryOptions()[0];if(first){event.preventDefault();first.focus();}}
  });
  countryList?.addEventListener('keydown',event=>{
    const options=visibleCountryOptions(),current=options.indexOf(document.activeElement);
    if(event.key==='Escape'){event.preventDefault();closeCountryPicker();countryButton.focus();return;}
    if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();const next=(current+(event.key==='ArrowDown'?1:-1)+options.length)%options.length;options[next]?.focus();}
  });
  document.addEventListener('click',event=>{if(countryWrap&&!countryWrap.contains(event.target))closeCountryPicker();});
  function selectedInternationalPhone(){
    const digits=phoneInput.value.replace(/\D/g,'');
    const trunk=selectedCountry.trunkPrefix;
    const national=trunk&&digits.startsWith(trunk)&&digits.length>trunk.length?digits.slice(trunk.length):digits;
    return national?'+'+selectedCountry.callingCode+national:'';
  }
  updateCountryButton();
  function trialMessage(text='',error=false){trialFeedback.textContent=text;trialFeedback.dataset.state=error?'error':'';}
  function openTrialDialog(reconfirm=false){
    if(!trialDialog)return Promise.resolve(false);
    reconfirmingTrial=reconfirm;
    const title=document.getElementById('free-trial-title');
    const description=trialDialog.querySelector('.free-trial-copy');
    if(title)title.textContent=reconfirm?'Reconfirme seu número':'Experimente grátis';
    if(description)description.textContent=reconfirm?'Confirme novamente o mesmo WhatsApp. Seu crédito grátis e o código salvo serão mantidos.':'Confirme seu WhatsApp para ativar 1 crédito grátis. Você não precisa comprar um plano.';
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
    const resolve=resolveTrialDialog;resolveTrialDialog=undefined;reconfirmingTrial=false;resolve?.(allowed);
  });
  document.getElementById('free-trial-close')?.addEventListener('click',()=>finishTrialDialog(false));
  document.getElementById('free-trial-back')?.addEventListener('click',()=>{codeStep.hidden=true;phoneStep.hidden=false;trialMessage('');phoneInput.focus();});
  document.getElementById('free-trial-recovery-reconfirm')?.addEventListener('click',()=>{void openTrialDialog(true);});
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
    const wasReconfirming=reconfirmingTrial;
    const button=document.getElementById(verifying?'free-trial-verify':'free-trial-send');
    button.disabled=true;trialMessage(verifying?'Confirmando o número…':'Enviando código pelo WhatsApp…');
    try{
      const response=await fetch(verifying?'/api/free-trial/verify':'/api/free-trial/start',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({phone:selectedInternationalPhone(),countryCallingCode:selectedCountry.callingCode,code:codeInput.value.trim()})
      });
      const data=await response.json();if(!response.ok)throw Error(data.error||'Não foi possível confirmar o WhatsApp.');
      if(!verifying){phoneStep.hidden=true;codeStep.hidden=false;trialMessage('Código enviado. Confira a conversa com a Figuraria no WhatsApp.');codeInput.focus();return;}
      trialData={state:'available',credits:1};
      await refresh();
      finishTrialDialog(true);
      message(wasReconfirming?'Número confirmado novamente. Envie o código grátis salvo nesta conversa.':data.messageSent===false?(data.confirmationError||'Crédito grátis ativado. A confirmação do bot não chegou; você já pode criar sua figurinha.'):'Crédito grátis ativado. Você já pode criar sua figurinha.','success');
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

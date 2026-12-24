const el=id=>document.getElementById(id);
let current={paused:false,archive:true};
let dirty=false;
let commandPhones=[];
let commandPhonesDirty=false;
let replyDelayDirty=false;
let replyDelayRevision=0;
let somOnlySaving=false;
let somOnlyDirty=false;
const prefix=location.pathname.startsWith('/operator')?'/operator':'';
const labels={pending:'Aguardando código',preparing:'Preparando',attempted:'Enviando',waiting:'Aguardando entrega',
  archived:'Entregue e arquivado',delivered:'Entregue',archive_failed:'Entregue; falha ao arquivar',kept:'Entregue; conversa preservada',
  failed:'Falha no envio',uncertain:'Entrega incerta; sem reenvio',expired:'Expirado',interrupted:'Interrompido; sem reenvio'};
async function request(path,data){
  if(prefix&&path.startsWith('/api/'))path=prefix+path;
  const response=await fetch(path,data===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  let body;
  try{body=await response.json();}catch{throw Error('O servidor não respondeu como esperado. Atualize o painel e tente novamente.');}
  if(!response.ok)throw Error(body.error||'Não foi possível concluir.');return body;
}
if(prefix){el('logout').hidden=false;el('logout').addEventListener('click',async()=>{try{await request('/api/logout',{});location.replace('/operator');}catch(error){el('feedback').textContent=error.message;}});}
const connectionSlots=[{id:1,prefix:'group-'},{id:2,prefix:''}];
function renderConnectionSlot(slot,state){
  const field=name=>el(slot.prefix+name);
  field('status').textContent=state.phone?`+${state.phone} · ${state.message}`:state.message;
  field('pairing').hidden=state.state!=='pairing';
  field('code').textContent=state.code?.replace(/^(.{4})(.{4})$/,'$1-$2')||'';
  field('connect').hidden=state.state==='connected';
  field('connect-button').disabled=['connecting','pairing'].includes(state.state);
  field('disconnect').hidden=state.state==='disconnected';
}
async function refresh(){
  const delayRevision=replyDelayRevision;
  try{
    current=await request('/api/status');
    if(!somOnlySaving&&!somOnlyDirty)el('som-only').checked=Boolean(current.somOnly);
    if(!replyDelayDirty&&delayRevision===replyDelayRevision&&Number.isInteger(current.replyDelaySeconds))el('reply-delay').value=current.replyDelaySeconds;
    for(const slot of connectionSlots){
      const state=current.slots?.[slot.id];
      renderConnectionSlot(slot,state??(slot.id===2?current:{state:'disconnected',message:'Conexão indisponível neste servidor.'}));
    }
    const health=current.health;
    const date=value=>value?new Date(value).toLocaleString('pt-BR'):'sem registro';
    el('health-summary').textContent=health
      ?`Entregas confirmadas: ${health.delivered} · Falhas de entrega: ${health.deliveryFailures} · Desconexões: ${health.disconnects}. Última falha: ${date(health.lastFailureAt)}. Última conexão: ${date(health.lastConnectedAt)}.`
      :'Indicadores temporariamente indisponíveis.';
    el('session-protection').textContent=current.sessionProtection
      ?'Sessão remota configurada com criptografia AES-256-GCM e painel autenticado.'
      :'Confira a configuração de proteção da sessão remota.';
    if(!dirty){el('archive').checked=current.archive;el('paused').checked=current.paused;}
    if(!commandPhonesDirty){commandPhones=current.commandPhones||[];renderCommandPhones();}
    el('limits').textContent=`Últimas 24h: ${current.today}/${current.daily} envios. Por cliente: até ${current.perFiveMinutes} pedidos em 5 minutos. Limites configuráveis no .env.`;
    const rows=current.orders.map(order=>{
      const tr=document.createElement('tr');
      for(const text of [new Date(order.created).toLocaleTimeString('pt-BR'),order.requester||'—',labels[order.state]||order.state,order.error||'']){
        const td=document.createElement('td');td.textContent=text;tr.append(td);
      }return tr;
    });el('orders').replaceChildren(...rows);
    const pending=(current.delivery||[]).filter(item=>item.status==='pending'||item.status==='processing').reduce((sum,item)=>sum+Number(item.count),0);
    const failed=(current.delivery||[]).filter(item=>item.status==='failed').reduce((sum,item)=>sum+Number(item.count),0);
    const channels=`WhatsApp slot 2 ${current.whatsappDeliveryReady?'conectado':'desconectado'} · E-mail ${current.emailDeliveryReady?'Brevo configurado':'aguardando configuração Brevo'}`;
    const billing=`Cakto ${current.caktoConfigured?'configurada':'aguardando configuração'} · upgrade ${current.upgradeConfigured?'ativo':'sem oferta cadastrada'}`;
    el('delivery-config').textContent=`${channels} · ${billing}`;
    el('delivery-queue').textContent=`Fila: ${pending} aguardando/em processamento, ${failed} com falha final. O número e o e-mail não aparecem neste painel.`;
  }catch(error){el('status').textContent=error.message;}
}
function renderCommandPhones(){
  const list=el('command-phone-list');list.replaceChildren();
  if(!commandPhones.length){const empty=document.createElement('p');empty.textContent='Nenhum número autorizado.';list.append(empty);return;}
  for(const phone of commandPhones){
    const row=document.createElement('div');row.className='command-phone-row';
    const value=document.createElement('code');value.textContent=phone;
    const remove=document.createElement('button');remove.type='button';remove.className='remove-command-phone';remove.textContent='Remover';
    remove.setAttribute('aria-label',`Remover ${phone} da lista`);
    remove.addEventListener('click',()=>{commandPhones=commandPhones.filter(item=>item!==phone);commandPhonesDirty=true;renderCommandPhones();});
    row.append(value,remove);list.append(row);
  }
}
el('command-phone-add').addEventListener('click',()=>{
  const input=el('command-phone-input'),raw=input.value.trim(),digits=raw.replace(/\D/g,'');
  const phone=raw.startsWith('+')?'+'+digits:(digits.length===10||digits.length===11)&&!digits.startsWith('55')?'55'+digits:digits;
  if(!/^[1-9]\d{7,14}$/.test(phone)){el('command-phones-feedback').textContent='Digite DDI, DDD e número, somente dígitos. Sem DDI, o painel assume Brasil.';return;}
  if(commandPhones.includes(phone)){el('command-phones-feedback').textContent='Este número já está autorizado.';return;}
  if(commandPhones.length>=20){el('command-phones-feedback').textContent='O painel aceita até 20 números.';return;}
  commandPhones=[...commandPhones,phone].sort();commandPhonesDirty=true;input.value='';el('command-phones-feedback').textContent='';renderCommandPhones();
});
el('command-phones-save').addEventListener('click',async event=>{
  const button=event.currentTarget;button.disabled=true;
  try{const result=await request('/api/command-phones',{phones:commandPhones});commandPhones=result.phones;commandPhonesDirty=false;
    el('command-phones-feedback').textContent='Números autorizados atualizados.';renderCommandPhones();await refresh();}
  catch(error){el('command-phones-feedback').textContent=error.message;}
  finally{button.disabled=false;}
});
el('free-credit-renew').addEventListener('submit',async event=>{
  event.preventDefault();
  const button=el('free-credit-button'),feedback=el('free-credit-feedback'),phone=el('free-credit-phone').value.trim();
  button.disabled=true;feedback.textContent='Renovando…';
  try{
    const result=await request('/api/free-credit/renew',{phone});
    const messages={
      renewed:'Crédito renovado. O número pode fazer mais um resgate grátis.',
      available:'Este número já tem uma renovação disponível.',
      busy:'Há uma entrega em andamento. Aguarde e tente novamente.',
      'not-found':'Nenhum resgate grátis anterior foi encontrado para esse número.'
    };
    feedback.textContent=messages[result.state]||'Não foi possível renovar o crédito.';
    if(result.state==='renewed')el('free-credit-phone').value='';
  }catch(error){feedback.textContent=error.message;}
  finally{button.disabled=false;}
});
function showPrivateCode(container,message,code,expiresAt){
  container.replaceChildren();container.hidden=false;
  const heading=document.createElement('span');heading.textContent=message;container.append(heading);
  const value=document.createElement('code');value.textContent=code;container.append(value);
  if(expiresAt){const expiry=document.createElement('span');expiry.textContent=`Expira em ${new Date(expiresAt).toLocaleTimeString('pt-BR')}.`;container.append(expiry);}
  const copy=document.createElement('button');copy.type='button';copy.className='copy-code';copy.textContent='Copiar código';
  copy.addEventListener('click',async()=>{try{await navigator.clipboard.writeText(code);copy.textContent='Código copiado';}catch{copy.textContent='Selecione e copie o código';}});
  container.append(copy);
}
for(const slot of connectionSlots){
  const field=name=>el(slot.prefix+name);
  field('connect').addEventListener('submit',async event=>{
    event.preventDefault();
    field('connect-button').disabled=true;
    try{
      await request('/api/connect',{slot:slot.id,phone:field('phone').value});
      field('feedback').textContent='';
      await refresh();
    }catch(error){
      field('feedback').textContent=error.message;
      field('connect-button').disabled=false;
    }
  });
  field('disconnect').addEventListener('click',async()=>{
    try{
      await request('/api/disconnect',{slot:slot.id});
      field('feedback').textContent='';
      await refresh();
    }catch(error){field('feedback').textContent=error.message;}
  });
}
for(const id of ['archive','paused'])el(id).addEventListener('change',()=>{dirty=true;});
el('reply-delay').addEventListener('input',()=>{replyDelayDirty=true;});
el('som-only').addEventListener('change',()=>{somOnlyDirty=true;});
el('som-only-save').addEventListener('click',async()=>{
  const button=el('som-only-save');button.disabled=true;somOnlySaving=true;
  try{await request('/api/som-only',{enabled:el('som-only').checked});somOnlyDirty=false;el('som-only-feedback').textContent='Modo atualizado.';}
  catch(error){el('som-only-feedback').textContent=error.message;}
  finally{somOnlySaving=false;button.disabled=false;await refresh();}
});
el('reply-delay-form').addEventListener('submit',async event=>{
  event.preventDefault();
  const field=el('reply-delay'),button=event.currentTarget.querySelector('button[type=submit]');
  const seconds=Number(field.value);
  field.disabled=true;button.disabled=true;replyDelayDirty=true;
  try{
    const saved=await request('/api/reply-delay',{seconds});
    if(!Number.isInteger(saved.replyDelaySeconds))throw Error('O bot não confirmou o atraso salvo.');
    replyDelayRevision++;
    field.value=saved.replyDelaySeconds;
    replyDelayDirty=false;
    el('reply-delay-feedback').textContent=saved.replyDelaySeconds===0?'Respostas automáticas sem atraso extra.':`Atraso ativo de ${saved.replyDelaySeconds} s.`;
  }catch(error){el('reply-delay-feedback').textContent=error.message;}
  finally{field.disabled=false;button.disabled=false;}
});
el('save').addEventListener('click',async()=>{
  try{await request('/api/settings',{archive:el('archive').checked,paused:el('paused').checked});dirty=false;el('feedback').textContent='Opções atualizadas.';await refresh();}
  catch(error){el('feedback').textContent=error.message;}
});
el('vip-code-button').addEventListener('click',async()=>{
  const button=el('vip-code-button');button.disabled=true;
  try{const result=await request('/api/cakto/vip-code',{});showPrivateCode(el('vip-code-result'),'Código VIP permanente do proprietário:',result.code);}
  catch(error){el('vip-code-result').hidden=false;el('vip-code-result').textContent=error.message;}
  finally{button.disabled=false;}
});
const planSelect=el('simulation-plan'),upgradeCode=el('simulation-code'),upgradeLabel=el('upgrade-code-label');
const updateSimulationFields=()=>{const upgrade=planSelect.value==='vip_upgrade';upgradeLabel.hidden=!upgrade;upgradeCode.required=upgrade;};
planSelect.addEventListener('change',updateSimulationFields);updateSimulationFields();
el('purchase-simulation').addEventListener('submit',async event=>{
  event.preventDefault();const button=el('simulation-button');button.disabled=true;
  const contacts={phone:el('simulation-phone').value,email:el('simulation-email').value};
  const data={...contacts,plan:planSelect.value,code:upgradeCode.value.trim()};
  try{
    const result=await request('/api/cakto/simulate',data);
    const plan=planSelect.options[planSelect.selectedIndex].text;
    showPrivateCode(el('simulation-result'),`${plan}: código de acesso:`,result.code,result.expiresAt);
    await refresh();
  }catch(error){el('simulation-result').hidden=false;el('simulation-result').textContent=error.message;}
  finally{button.disabled=false;}
});
el('retry-deliveries').addEventListener('click',async event=>{
  const button=event.currentTarget;button.disabled=true;
  try{const result=await request('/api/cakto/retry-delivery',{});el('delivery-queue').textContent=`${result.retried} envio(s) colocado(s) novamente na fila.`;await refresh();}
  catch(error){el('delivery-queue').textContent=error.message;}
  finally{button.disabled=false;}
});
refresh();setInterval(refresh,2500);


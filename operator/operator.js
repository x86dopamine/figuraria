const el=id=>document.getElementById(id);
let current={paused:false,archive:true};
let dirty=false;
const prefix=location.pathname.startsWith('/operator')?'/operator':'';
const labels={pending:'Aguardando código',preparing:'Preparando',attempted:'Enviando',waiting:'Aguardando entrega',
  archived:'Entregue e arquivado',delivered:'Entregue',archive_failed:'Entregue; falha ao arquivar',kept:'Entregue; conversa preservada',
  failed:'Falha no envio',uncertain:'Entrega incerta; sem reenvio',expired:'Expirado',interrupted:'Interrompido; sem reenvio'};
async function request(path,data){
  if(prefix&&path.startsWith('/api/'))path=prefix+path;
  const response=await fetch(path,data===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  const body=await response.json();if(!response.ok)throw Error(body.error||'Não foi possível concluir.');return body;
}
if(prefix){el('logout').hidden=false;el('logout').addEventListener('click',async()=>{try{await request('/api/logout',{});location.replace('/operator');}catch(error){el('feedback').textContent=error.message;}});}
async function refresh(){
  try{
    current=await request('/api/status');
    el('status').textContent=current.message;
    el('pairing').hidden=current.state!=='pairing';el('code').textContent=current.code?.replace(/^(.{4})(.{4})$/,'$1-$2')||'';
    el('connect').hidden=current.state==='connected';el('connect-button').disabled=['connecting','pairing'].includes(current.state);
    el('disconnect').hidden=current.state==='disconnected';
    if(!dirty){el('archive').checked=current.archive;el('paused').checked=current.paused;}
    el('limits').textContent=`Últimas 24h: ${current.today}/${current.daily} envios. Por cliente: até ${current.perFiveMinutes} pedidos em 5 minutos. Limites configuráveis no .env.`;
    const rows=current.orders.map(order=>{
      const tr=document.createElement('tr');
      for(const text of [new Date(order.created).toLocaleTimeString('pt-BR'),order.requester||'—',labels[order.state]||order.state,order.error||'']){
        const td=document.createElement('td');td.textContent=text;tr.append(td);
      }return tr;
    });el('orders').replaceChildren(...rows);
  }catch(error){el('status').textContent=error.message;}
}
el('connect').addEventListener('submit',async event=>{
  event.preventDefault();el('connect-button').disabled=true;
  try{await request('/api/connect',{phone:el('phone').value});el('feedback').textContent='';await refresh();}
  catch(error){el('feedback').textContent=error.message;el('connect-button').disabled=false;}
});
el('disconnect').addEventListener('click',async()=>{try{await request('/api/disconnect',{});await refresh();}catch(error){el('feedback').textContent=error.message;}});
for(const id of ['archive','paused'])el(id).addEventListener('change',()=>{dirty=true;});
el('save').addEventListener('click',async()=>{
  try{await request('/api/settings',{archive:el('archive').checked,paused:el('paused').checked});dirty=false;el('feedback').textContent='Opções atualizadas.';await refresh();}
  catch(error){el('feedback').textContent=error.message;}
});
refresh();setInterval(refresh,2500);

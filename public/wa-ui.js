let clientPromise;
const element=id=>document.getElementById(id);
const output=element('wa-status');
const form=element('wa-connect-form');
const connectButton=element('wa-connect');
let state='disconnected';
async function load(){
  if(!clientPromise)clientPromise=import('/wa/client.js').catch(error=>{clientPromise=null;throw error;});
  return clientPromise;
}
function errorMessage(error){
  output.textContent=error instanceof Error?error.message:'Não foi possível conectar seu WhatsApp.';
  output.dataset.state='error';
}
window.addEventListener('figuraria:connection',event=>{
  const detail=event.detail;
  state=detail.state;
  output.textContent=detail.message;
  output.dataset.state=state;
  const busy=['connecting','pairing'].includes(state);
  connectButton.disabled=busy;
  connectButton.textContent=busy?'Aguardando confirmação no WhatsApp…':'Conectar este navegador';
  form.hidden=state==='connected';
  element('wa-pairing').hidden=state!=='pairing';
  element('wa-code').textContent=(detail.code||'').replace(/^(.{4})(.{4})$/,'$1-$2');
  element('wa-disconnect').hidden=!['connected','pairing','connecting','error'].includes(state);
  if(state==='connected')localStorage.setItem('figuraria-wa-saved','1');
  if(state==='disconnected')localStorage.removeItem('figuraria-wa-saved');
});
form.addEventListener('submit',async event=>{
  event.preventDefault();
  connectButton.disabled=true;output.textContent='Preparando a conexão deste navegador…';
  try {
    if(!window.isSecureContext)throw Error('Abra o site por HTTPS para conectar seu WhatsApp.');
    if(!/^[1-9]\d{7,14}$/.test(element('wa-phone').value.replace(/\D/g,'')))throw Error('Digite seu número com DDI e DDD. Exemplo: 5585999999999.');
    const client=await load();
    await client.connect(element('wa-phone').value);
  }catch(error){
    errorMessage(error instanceof TypeError?new Error('Não foi possível carregar a conexão. Atualize a página e tente novamente.'):error);
    connectButton.disabled=false;
  }
});
element('wa-disconnect').addEventListener('click',async()=>{
  try {await (await load()).disconnect();localStorage.removeItem('figuraria-wa-saved');}
  catch(error){errorMessage(error);}
});
element('wa-copy-code').addEventListener('click',async()=>{
  try {await navigator.clipboard.writeText(element('wa-code').textContent.replace('-',''));output.textContent='Código copiado. Digite-o no WhatsApp.';}
  catch {output.textContent='Selecione o código acima e copie manualmente.';}
});
window.figurariaWhatsApp={
  async send(items,options={}){
    if(state!=='connected'){
      element('whatsapp-connection').scrollIntoView({behavior:'smooth',block:'start'});
      element('wa-phone').focus({preventScroll:true});
      throw Error('Conecte seu WhatsApp no início da página. Depois, toque em enviar novamente.');
    }
    const sticker=items.find(item=>item.type==='sticker')?.file;
    if(!sticker)throw Error('Crie uma figurinha antes de enviar.');
    const audio=items.find(item=>item.type==='audio')?.file;
    const client=await load();
    return client.sendToSelf({sticker,audio,...options});
  },
};
try {
  if(localStorage.getItem('figuraria-wa-saved')==='1'){
    output.textContent='Restaurando sua conexão…';
    (await load()).restore().catch(errorMessage);
  }
}catch(error){errorMessage(error);}

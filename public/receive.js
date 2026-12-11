const status=document.getElementById('delivery-status');
async function json(response){
  let data;
  try {data=await response.json();}catch{throw Error('Não foi possível consultar a entrega. Tente novamente em instantes.');}
  if(!response.ok)throw Error(data.error||'A entrega está indisponível no momento.');
  return data;
}
fetch('/api/delivery-status').then(json).then(data=>{
  status.textContent=data.available?'Entrega pelo número do serviço disponível. Você confirma o pedido dentro do WhatsApp.':'A entrega pelo número do serviço ainda não está disponível. Você pode criar e baixar seus arquivos.';
}).catch(error=>{status.textContent=error.message;});

window.figurariaWhatsApp={
  transport:'service',
  async send(items,{onProgress=()=>{},duration=5}={}){
    onProgress('Preparando sua entrega…');
    const availability=await json(await fetch('/api/delivery-status'));
    if(!availability.available)throw Error('A entrega pelo número do serviço ainda não está disponível. Você pode baixar seus arquivos.');
    const transferItems=items.filter(item=>availability.transport!=='local-linked'||item.type!=='video');
    const outputs=await Promise.all(transferItems.map(async item=>{
      const bytes=new Uint8Array(await item.file.arrayBuffer());
      let binary='';
      for(let offset=0;offset<bytes.length;offset+=0x8000)binary+=String.fromCharCode(...bytes.subarray(offset,offset+0x8000));
      return {type:item.type,mime:item.file.type,bytes:btoa(binary)};
    }));
    const result=await json(await fetch('/api/whatsapp-transfer',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({outputs,duration,generationReceipt:window.figurariaGenerationReceipt})}));
    const url=new URL(result.url);
    const free=result.free===true;
    const codeValid=free?/^[A-HJ-NP-Z0-9]{3}-[A-HJ-NP-Z0-9]{3}$/.test(result.code):/^FIG-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/.test(result.code);
    if(url.origin!=='https://wa.me'||!/^\/\d{8,15}$/.test(url.pathname)||!codeValid||url.searchParams.get('text')!==result.code){
      throw Error('Não foi possível validar o destino da entrega. Tente novamente.');
    }
    return {url:url.href,code:result.code,statusAvailable:result.statusAvailable===true,free};
  },
};

// Migration only: never restore the previous linked-device session on customer page load.
try {
  if(localStorage.getItem('figuraria-wa-saved')==='1')document.getElementById('previous-connection').hidden=false;
}catch{}
document.getElementById('forget-connection').addEventListener('click',async event=>{
  const button=event.currentTarget;
  const feedback=document.getElementById('forget-status');
  button.disabled=true;
  try {
    const client=await import('/wa/client.js');
    // Do not reconnect a retired session. Remote revocation is done in WhatsApp's device controls.
    await client.disconnect();
    localStorage.removeItem('figuraria-wa-saved');
    feedback.textContent='Chaves locais apagadas. Confira também em WhatsApp → Aparelhos conectados e remova o aparelho do teste, se ainda aparecer.';
    button.textContent='Chaves locais apagadas';
  }catch{feedback.textContent='Remova o aparelho do teste diretamente em WhatsApp → Aparelhos conectados.';button.disabled=false;}
});

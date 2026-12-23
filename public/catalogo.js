'use strict';

const grid=document.getElementById('catalog-grid');
const status=document.getElementById('catalog-status');
const empty=document.getElementById('catalog-empty');
const dialog=document.getElementById('catalog-dialog');
const dialogCode=document.getElementById('dialog-code');
const dialogCommand=document.getElementById('dialog-command');
const dialogStatus=document.getElementById('dialog-status');
const audioPlayers=new Map();
let selectedCode='';

function makeCard(item){
  const card=document.createElement('article');
  card.className='catalog-card';
  const preview=document.createElement('div');
  preview.className='catalog-preview';
  const image=document.createElement('img');
  image.src=item.stickerUrl;
  image.alt='Prévia animada da figurinha '+item.code;
  image.loading='lazy';
  image.decoding='async';
  preview.append(image);
  const duration=document.createElement('span');
  duration.className='catalog-duration';
  duration.textContent='Com áudio · '+Number(item.seconds)+'s';
  preview.append(duration);
  const heading=document.createElement('h2');
  heading.textContent=item.code;
  const play=document.createElement('button');
  play.type='button';
  play.className='catalog-play';
  play.textContent='▶ Ouvir áudio';
  play.setAttribute('aria-label','Ouvir áudio da figurinha '+item.code);
  play.addEventListener('click',async()=>{
    let audio=audioPlayers.get(item.code);
    if(!audio){audio=new Audio(item.audioUrl);audio.preload='none';audioPlayers.set(item.code,audio)}
    if(!audio.paused){audio.pause();play.textContent='▶ Ouvir áudio';return}
    for(const [code,other] of audioPlayers){if(code!==item.code){other.pause();other.currentTime=0;const otherButton=grid.querySelector('[data-audio-code="'+code+'"]');if(otherButton)otherButton.textContent='▶ Ouvir áudio'}}
    try{await audio.play();play.textContent='Ⅱ Pausar áudio';audio.onended=()=>{play.textContent='▶ Ouvir áudio'}}
    catch{status.textContent='Não foi possível reproduzir este áudio no aparelho.'}
  });
  play.dataset.audioCode=item.code;
  const cta=document.createElement('button');
  cta.type='button';
  cta.className='catalog-cta';
  cta.textContent='Pegar no Zap';
  cta.addEventListener('click',()=>openDialog(item.code));
  card.append(preview,heading,play,cta);
  return card
}

function price(cents){
  return new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(Number(cents)/100)
}

function openDialog(code){
  selectedCode=code;
  dialogCode.textContent=code;
  dialogCommand.textContent='.catalogo '+code;
  dialogStatus.textContent=document.querySelector('[data-plan]').disabled?'As compras estão temporariamente indisponíveis.':'';
  if(typeof dialog.showModal==='function')dialog.showModal();
  else dialog.setAttribute('open','')
}

document.getElementById('copy-code').addEventListener('click',async()=>{
  try{
    await navigator.clipboard.writeText(dialogCommand.textContent);
    dialogStatus.textContent='Comando copiado. Cole no privado do bot após o pagamento.'
  }catch{
    dialogStatus.textContent='Copie este comando: '+dialogCommand.textContent
  }
});

document.querySelectorAll('[data-plan]').forEach(button=>button.addEventListener('click',async()=>{
  if(!selectedCode||button.disabled)return;
  button.disabled=true;
  dialogStatus.textContent='Abrindo o checkout seguro…';
  try{
    const response=await fetch('/api/cakto/checkout',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({plan:button.dataset.plan})
    });
    const data=await response.json();
    if(!response.ok||!data.url)throw new Error(data.error||'O checkout não está disponível agora.');
    window.location.assign(data.url)
  }catch(error){
    dialogStatus.textContent=error instanceof Error?error.message:'Não consegui abrir o checkout. Tente novamente.'
    button.disabled=false
  }
}));

async function loadCatalog(){
  try{
    const response=await fetch('/api/sticker-catalog',{headers:{Accept:'application/json'}});
    const data=await response.json();
    if(!response.ok)throw new Error(data.error||'Não foi possível carregar as figurinhas.');
    const plans=new Map((data.plans||[]).map(plan=>[plan.id,plan]));
    const vip=plans.get('vip_lifetime'),pack=plans.get('pack_10');
    document.getElementById('vip-price').textContent=vip?'· '+price(vip.priceCents):'';
    document.getElementById('pack-price').textContent=pack?'· '+price(pack.priceCents):'';
    document.querySelectorAll('[data-plan]').forEach(button=>button.disabled=!data.checkoutEnabled);
    for(const item of data.items||[])grid.append(makeCard(item));
    status.textContent=data.items?.length?'':'';
    if(!data.items?.length){empty.hidden=false;status.textContent='O catálogo ainda está vazio.'}
  }catch(error){
    status.textContent=error instanceof Error?error.message:'Não foi possível carregar o catálogo.'
  }
}

loadCatalog();

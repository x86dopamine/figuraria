const showcaseVideo=document.getElementById('showcase-video');
const showcasePlay=document.getElementById('showcase-play');
showcasePlay?.addEventListener('click',async()=>{
  showcaseVideo.controls=true;
  showcaseVideo.muted=false;
  showcasePlay.hidden=true;
  try{await showcaseVideo.play();}catch{showcasePlay.hidden=false;showcaseVideo.controls=false;}
});
showcaseVideo?.addEventListener('ended',()=>{showcasePlay.hidden=false;showcaseVideo.controls=false;});

const purchaseExample=document.getElementById('purchase-example');
if(purchaseExample){
  const title=document.getElementById('purchase-example-title');
  const payment=document.getElementById('purchase-example-payment');
  const dismiss=document.getElementById('purchase-example-dismiss');
  const names=['Lucas M.','Marina R.','Rafael S.','Beatriz A.','Gabriel L.','Camila P.','André C.','Sofia N.','Vitor F.','Isabela T.','Daniel V.','Júlia B.'];
  const methods=['Pix','Cartão de crédito'];
  let lastName=-1;
  let lastMethod=Math.floor(Math.random()*methods.length);
  let next;
  let close;
  let dismissed=false;

  function showExample(){
    if(dismissed)return;
    if(document.hidden||document.querySelector('dialog[open]')){
      next=setTimeout(showExample,3500);
      return;
    }
    const pool=names.length-(lastName<0?0:1);
    let index=Math.floor(Math.random()*pool);
    if(lastName>=0&&index>=lastName)index++;
    lastName=index;
    lastMethod=(lastMethod+1)%methods.length;
    title.textContent=`${names[index]} · VIP vitalício`;
    payment.textContent=`${methods[lastMethod]} · acesso pelo WhatsApp`;
    purchaseExample.hidden=false;
    close=setTimeout(hideExample,6500);
    next=setTimeout(showExample,26000+Math.floor(Math.random()*18001));
  }

  function hideExample(){
    if(purchaseExample.contains(document.activeElement))return;
    purchaseExample.hidden=true;
  }

  dismiss.addEventListener('blur',()=>{
    if(!dismissed&&!purchaseExample.hidden){
      clearTimeout(close);
      close=setTimeout(hideExample,1500);
    }
  });
  dismiss.addEventListener('click',()=>{
    dismissed=true;
    purchaseExample.hidden=true;
    clearTimeout(next);
    clearTimeout(close);
  });
  next=setTimeout(showExample,3000);
}

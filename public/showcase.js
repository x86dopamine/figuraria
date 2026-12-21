const showcaseVideo=document.getElementById('showcase-video');
const showcasePlay=document.getElementById('showcase-play');
showcasePlay?.addEventListener('click',async()=>{
  showcaseVideo.controls=true;
  showcaseVideo.muted=false;
  showcasePlay.hidden=true;
  try{await showcaseVideo.play();}catch{showcasePlay.hidden=false;showcaseVideo.controls=false;}
});
showcaseVideo?.addEventListener('ended',()=>{showcasePlay.hidden=false;showcaseVideo.controls=false;});

const vipMembers=["Lucas B.","Gabriel M.","Mariana S.","Pedro H.","Juliana C.","Rafael A.","Beatriz R.","Matheus L.","Camila F.","Bruno P.","Larissa G.","Felipe D.","Isabela V.","Gustavo N.","Amanda T.","Vinícius R.","Letícia M.","André S.","Carolina B.","Daniel F.","Fernanda A.","João C.","Patrícia L.","Leonardo G.","Gabriela P.","Thiago V.","Jéssica N.","Henrique D.","Victoria R.","Diego M.","Luana S.","Marcelo B.","Renata H.","Eduardo F.","Natália C.","Ricardo A.","Sofia L.","Rodrigo P.","Alice G.","Guilherme T.","Manuela D.","Arthur V.","Helena N.","Bernardo R.","Laura M.","Miguel S.","Valentina B.","Davi H.","Lorena F.","Samuel C.","Yasmin A.","Nicolas L.","Cecília P.","Heitor G.","Bianca T.","Enzo D.","Ana V.","Murilo N.","Clara R.","Breno M.","Aline S.","Caio B.","Sabrina H.","Vitor F.","Carla C.","Antônio A.","Vanessa L.","Marcos P.","Priscila G.","Alexandre T.","Débora D.","Igor V.","Mônica N.","Renan R.","Tatiane M.","Fábio S.","Luiza B.","César H.","Melissa F.","Otávio C.","Bruna A.","Emanuel L.","Ester P.","Danilo G.","Raquel T.","Paulo D.","Elisa V.","José N.","Adriana R.","Wesley M.","Bárbara S.","Alex B.","Mirella H.","Luiz F.","Giovanna C.","Erick A.","Sarah L.","Christian P.","Rebeca G.","Francisco T."];
const purchaseNotice=document.getElementById('purchase-example');
if(purchaseNotice){
  const title=document.getElementById('purchase-example-title');
  const payment=document.getElementById('purchase-example-payment');
  const dismiss=document.getElementById('purchase-example-dismiss');
  const key='figuraria:vip-notices:shown:v1';
  let shown=new Set();
  try {
    const saved=JSON.parse(sessionStorage.getItem(key)||'[]');
    if(Array.isArray(saved))shown=new Set(saved.filter(name=>vipMembers.includes(name)));
  } catch {}
  let next,close,dismissed=false,hasDisplayed=false;
  let firstAt=3000;
  function randomDelay(){return 4000+Math.floor(Math.random()*10001);}
  function resume(){schedule(hasDisplayed?randomDelay():Math.max(0,firstAt-performance.now()));}
  function schedule(delay){
    clearTimeout(next);
    if(!dismissed&&!document.hidden&&shown.size<vipMembers.length)next=setTimeout(showNotice,delay);
  }
  function showNotice(){
    if(dismissed||document.hidden)return;
    if(document.querySelector('dialog[open]')){schedule(3500);return;}
    const remaining=vipMembers.filter(name=>!shown.has(name));
    if(!remaining.length)return;
    const name=remaining[Math.floor(Math.random()*remaining.length)];
    shown.add(name);
    hasDisplayed=true;
    try{sessionStorage.setItem(key,JSON.stringify([...shown]));}catch{}
    title.textContent=name+' ativou o Acesso Ilimitado';
    payment.textContent='Pix aprovado • liberado no WhatsApp';
    clearTimeout(close);
    purchaseNotice.hidden=false;
    close=setTimeout(()=>{purchaseNotice.hidden=true;},4000);
    schedule(randomDelay());
  }
  function clear(){clearTimeout(next);clearTimeout(close);purchaseNotice.hidden=true;}
  dismiss.addEventListener('click',()=>{dismissed=true;clear();});
  document.addEventListener('visibilitychange',()=>{clear();if(!document.hidden)resume();});
  window.addEventListener('pagehide',clear);
  window.addEventListener('pageshow',event=>{
    if(event.persisted){hasDisplayed=false;firstAt=performance.now()+3000;resume();}
  });
  resume();
}

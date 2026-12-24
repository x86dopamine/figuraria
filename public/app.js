'use strict';

const playbackIcons={"play":"<svg class=\"ui-icon ui-icon-play\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\" focusable=\"false\"><path d=\"M8 5l12 7-12 7z\" fill=\"currentColor\" stroke=\"none\"/></svg>","pause":"<svg class=\"ui-icon ui-icon-pause\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\" focusable=\"false\"><path d=\"M8 5v14M16 5v14\" stroke-width=\"3\"/></svg>"};
function setPlaybackButton(button,paused){
  button.innerHTML=playbackIcons[paused?'play':'pause']+' '+(paused?'Reproduzir trecho':'Pausar prévia');
}

const mediaInput=document.getElementById('media');
const tiktokUrlInput=document.getElementById('tiktok-url');
const tiktokImportButton=document.getElementById('tiktok-import-button');
const tiktokImportStatus=document.getElementById('tiktok-import-status');
const dropzone=document.getElementById('dropzone');
const editor=document.getElementById('editor');
const createButton=document.getElementById('create');
const feedback=document.getElementById('feedback');
const creationProgress=document.getElementById('creation-progress');
const creationProgressTrack=document.getElementById('creation-progress-track');
const creationProgressLabel=document.getElementById('creation-progress-label');
const creationProgressPercent=document.getElementById('creation-progress-percent');
const creationProgressEstimate=document.getElementById('creation-progress-estimate');
const creationProgressIndicator=document.getElementById('creation-progress-indicator');
const creationProgressReducedMotion=window.matchMedia?.('(prefers-reduced-motion: reduce)').matches===true;
const uploadFeedback=document.getElementById('upload-feedback');
const results=document.getElementById('results');
const photoPreview=document.getElementById('photo-preview');
const videoPreview=document.getElementById('video-preview');
const processedPreview=document.getElementById('processed-preview');
const previewStage=document.getElementById('preview-stage');
const stickerFrame=document.getElementById('sticker-frame');
const mediaLayer=document.getElementById('media-layer');
const cropSelection=document.getElementById('crop-selection');
const cropTools=document.getElementById('crop-tools');
const photoTools=document.getElementById('photo-tools');
const audioInput=document.getElementById('audio-input');
const audioPreview=document.getElementById('audio-preview');
const artifacts=[];
let selectedFile=null;
let selectedAudio=null;
const selectedMode='sound';
let previewUrl='';
let audioUrl='';
let fitMode='contain';
let shape='square';
let rotation=0;
let cropRegion=null;
let cropActive=false;
let cropDrag=null;
let cropRatio='free';
let selectedLook='normal';
let redemptionTimer;
let redemptionVersion=0;
let selectedEffect='normal';
let processedUrl='';
let previewRequest;
let clipVersion=0;
let timelineVersion=0;

const names={sticker:'Figurinha WebP',audio:'Áudio separado',video:'Vídeo com som'};
const sizes={sticker:'512 × 512 · até 900 KB animada, com ou sem áudio, ou 100 KB estática',audio:'Arquivo OGG separado',video:'Arquivo MP4 curto com som'};

function message(text,state='') {
  feedback.textContent=text;
  feedback.className='feedback '+state;
  feedback.hidden=!text;
}

const minimumCreationDisplayTime=1250;
let creationInProgress=false;
let pendingCreation;
let creationProgressMode='idle';
let creationProgressFrame=0;
let creationProgressValue=0;
let creationProgressStartedAt=0;
let creationProgressPhaseAt=0;
let creationProgressPhaseBase=0;

function paintCreationProgress(value,complete=false) {
  creationProgressValue=Math.max(0,Math.min(100,value));
  const percent=complete?100:Math.floor(creationProgressValue);
  creationProgressIndicator.style.width=`${creationProgressValue.toFixed(2)}%`;
  creationProgressPercent.textContent=`${percent}%`;
  creationProgressTrack.setAttribute('aria-valuenow',String(percent));
  creationProgressTrack.setAttribute('aria-valuetext',complete?'100%, concluído':`${percent}% estimado`);
  creationProgressEstimate.hidden=complete;
}

function animateCreationProgress(now) {
  if(creationProgressMode==='preparing') {
    const elapsed=Math.max(0,now-creationProgressStartedAt);
    creationProgressValue=16*(1-Math.exp(-elapsed/480));
  } else if(creationProgressMode==='processing') {
    const elapsed=Math.max(0,now-creationProgressPhaseAt);
    creationProgressValue=creationProgressPhaseBase+(94-creationProgressPhaseBase)*(1-Math.exp(-elapsed/980));
  } else {
    creationProgressFrame=0;
    return;
  }
  paintCreationProgress(creationProgressValue);
  creationProgressFrame=requestAnimationFrame(animateCreationProgress);
}

function setCreationProgress(text,phase='preparing') {
  creationProgress.hidden=false;
  creationProgressLabel.textContent=text;
  message('');
  if(phase==='preparing'&&creationProgressMode==='idle') {
    creationProgressMode='preparing';
    creationProgressValue=0;
    creationProgressStartedAt=performance.now();
    paintCreationProgress(0);
  } else if(phase==='processing'&&creationProgressMode!=='processing') {
    creationProgressMode='processing';
    creationProgressPhaseAt=performance.now();
    creationProgressPhaseBase=creationProgressValue;
  }
  if(creationProgressReducedMotion) {
    if(phase==='processing')paintCreationProgress(35);
  } else if(!creationProgressFrame)creationProgressFrame=requestAnimationFrame(animateCreationProgress);
}

async function finishCreationProgress(text) {
  const remaining=minimumCreationDisplayTime-(performance.now()-creationProgressStartedAt);
  if(remaining>0)await new Promise(resolve=>setTimeout(resolve,remaining));
  creationProgressLabel.textContent=text;
  if(creationProgressFrame)cancelAnimationFrame(creationProgressFrame);
  creationProgressFrame=0;
  creationProgressMode='done';
  paintCreationProgress(100,true);
  await new Promise(resolve=>setTimeout(resolve,250));
}

function clearCreationProgress() {
  if(creationProgressFrame)cancelAnimationFrame(creationProgressFrame);
  creationProgressFrame=0;
  creationProgressMode='idle';
  creationProgressValue=0;
  creationProgress.hidden=true;
}

function uploadMessage(text) {
  uploadFeedback.textContent=text;
  uploadFeedback.hidden=!text;
}

function updateStep(step){
  document.querySelectorAll('.studio-steps li').forEach((item,index)=>{
    item.classList.toggle('current',index===step-1);
    if(index===step-1)item.setAttribute('aria-current','step');else item.removeAttribute('aria-current');
  });
}

function isPhoto(file) {
  return Boolean(file?.type.startsWith('image/')&&file.type!=='image/gif');
}

function sourceDimensions(){
  if(selectedFile?.type.startsWith('video/'))return {width:videoPreview.videoWidth,height:videoPreview.videoHeight};
  return {width:photoPreview.naturalWidth,height:photoPreview.naturalHeight};
}

const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
function currentCrop(){
  const {width,height}=sourceDimensions();
  if(!width||!height)return null;
  if(!cropRegion){
    const side=Math.min(width,height);
    cropRegion={x:(width-side)/(2*width),y:(height-side)/(2*height),width:side/width,height:side/height};
  }
  return cropRegion;
}

function syncCropFields(crop,width,height){
  const values={x:Math.round(crop.x*width),y:Math.round(crop.y*height),
    width:Math.round(crop.width*width),height:Math.round(crop.height*height)};
  for(const [key,value] of Object.entries(values)){
    const field=document.getElementById('crop-'+key);
    if(document.activeElement!==field)field.value=String(value);
  }
  document.getElementById('crop-status').textContent=cropActive
    ?`Recorte · ${values.width} × ${values.height} px${fitMode==='cover'?' · bordas cortadas':''}`:'Recorte central · arraste para ajustar';
  document.querySelectorAll('[data-crop-ratio]').forEach(button=>{
    const active=button.dataset.cropRatio===cropRatio;
    button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active));
  });
}

function updateCropSelection(){
  const {width,height}=sourceDimensions();
  cropTools.hidden=!selectedFile;
  const hidden=!selectedFile||!width||!height||
    (selectedFile.type.startsWith('video/')&&videoPreview.hidden)||!processedPreview.hidden;
  cropSelection.hidden=hidden;
  if(hidden)return;
  const crop=currentCrop();
  const bounds=mediaLayer.getBoundingClientRect();
  const scale=Math.min(bounds.width/width,bounds.height/height);
  const imageWidth=width*scale,imageHeight=height*scale;
  cropSelection.style.left=`${(bounds.width-imageWidth)/2+crop.x*width*scale}px`;
  cropSelection.style.top=`${(bounds.height-imageHeight)/2+crop.y*height*scale}px`;
  cropSelection.style.width=`${crop.width*imageWidth}px`;
  cropSelection.style.height=`${crop.height*imageHeight}px`;
  syncCropFields(crop,width,height);
}

function cropQueryValue(){
  const crop=currentCrop();
  return crop?[crop.x,crop.y,crop.width,crop.height].map(value=>value.toFixed(6)).join(','):'';
}

function sourcePointerDelta(dx,dy){
  switch(rotation){
    case 90:return {x:dy,y:-dx};
    case 180:return {x:-dx,y:-dy};
    case 270:return {x:-dy,y:dx};
    default:return {x:dx,y:dy};
  }
}

function markCropChanged(){
  cropActive=true;
  updatePreview();
  invalidateClipPreview();
  results.hidden=true;
}

function clearPreview() {
  invalidateClipPreview();
  timelineVersion++;
  selectedEffect='normal';selectedLook='normal';updateLooks();
  document.getElementById('clip-start').value='0';
  document.getElementById('clip-duration').max=window.figurariaHasAccess?'20':'10';
  document.getElementById('clip-duration').value='5';
  if(previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl='';
  photoPreview.removeAttribute('src');
  photoPreview.hidden=true;
  videoPreview.pause();
  videoPreview.removeAttribute('src');
  videoPreview.load();
  videoPreview.hidden=true;
  if(audioUrl) URL.revokeObjectURL(audioUrl);
  audioUrl='';
  selectedAudio=null;
  audioInput.value='';
  audioPreview.pause();
  audioPreview.removeAttribute('src');
  audioPreview.load();
  audioPreview.hidden=true;
  document.getElementById('audio-name').textContent='Opcional · usar o som original do vídeo';
  document.getElementById('preview-empty').hidden=false;
}

function updateModes() {
  document.getElementById('sound-options').hidden=false;
  document.getElementById('sound-note').hidden=selectedMode!=='sound';
  document.getElementById('sound-options').hidden=selectedMode!=='sound';
  const video=Boolean(selectedFile?.type.startsWith('video/'));
  document.getElementById('preview-panel').classList.toggle('is-video',video);
  document.getElementById('clip-options').hidden=!video;
  document.getElementById('clip-length-controls').hidden=selectedMode==='static';
  document.getElementById('play-clip').hidden=selectedMode==='static';
  document.getElementById('preview-selection').hidden=!video;
  document.getElementById('effect-options').hidden=!video||selectedMode==='static';
  updateEffects();
  updateClipControls();
  createButton.disabled=creationInProgress||!selectedFile;
}

function updateEffects(){
  const supports=effect=>effect==='normal'||(selectedMode!=='static'&&(effect==='speed_1_4'||selectedMode==='sound'));
  if(!supports(selectedEffect))selectedEffect='normal';
  document.querySelectorAll('[data-effect]').forEach(button=>{
    button.disabled=!supports(button.dataset.effect);
    button.classList.toggle('active',button.dataset.effect===selectedEffect);
    button.setAttribute('aria-pressed',String(button.dataset.effect===selectedEffect));
  });
  document.getElementById('effect-hint').textContent=selectedMode==='sound'
    ?'Esquilo e Grave mudam o tom sem alterar a duração. 1.4x acelera vídeo e áudio juntos.'
    :'Sem som, 1.4x acelera a animação. Selecione Com som para usar os efeitos de voz.';
}

function formatTime(seconds) {
  const tenths=Math.max(0,Math.round((Number(seconds)||0)*10));
  return `${Math.floor(tenths/600)}:${String(Math.floor(tenths/10)%60).padStart(2,'0')}.${tenths%10}`;
}

function clipSelection(){
  const total=Number.isFinite(videoPreview.duration)?videoPreview.duration:0;
  const start=Number(document.getElementById('clip-start').value)||0;
  const length=Number(document.getElementById('clip-duration').value)||5;
  const duration=total>0?Math.max(0,Math.min(length,total-start)):length;
  const speed=selectedEffect==='speed_1_4'?1.4:1;
  return {start,end:start+duration,duration,speed,outputDuration:duration/speed,total};
}

function updateClipControls() {
  const duration=Number(videoPreview.duration);
  const length=document.getElementById('clip-duration');
  const start=document.getElementById('clip-start');
  const startMax=Number.isFinite(duration)?Math.min(3600,Math.max(0,duration-(selectedMode==='static'?0.05:1))):0;
  const clipLimit=window.figurariaHasAccess?20:10;
  document.getElementById('clip-limit-note').textContent=window.figurariaHasAccess?'Selecione um trecho de até 20 segundos.':'A primeira figurinha grátis aceita até 10 segundos.';
  length.max=String(clipLimit);
  if(Number(length.value)>clipLimit)length.value=String(clipLimit);
  start.max=String(startMax);
  if(Number(start.value)>startMax)start.value=String(startMax);
  if(Number.isFinite(duration)&&duration>0){
    length.max=String(Math.max(1,Math.min(clipLimit,Math.floor((duration-Number(start.value))*10)/10)));
    if(Number(length.value)>Number(length.max))length.value=length.max;
  }
  document.getElementById('clip-start-value').textContent=formatTime(start.value);
  const selection=clipSelection();
  document.getElementById('clip-duration-value').textContent=`${selection.duration.toFixed(1)} s`;
  document.getElementById('clip-total').textContent=`Vídeo ${formatTime(selection.total)}`;
  const summary=selectedMode==='static'?`Quadro em ${formatTime(selection.start)}`
    :`${formatTime(selection.start)} até ${formatTime(selection.end)} · Resultado: ${selection.outputDuration.toFixed(1)} s`;
  document.getElementById('clip-summary').textContent=summary;
  document.getElementById('preview-selection').textContent=summary;
  const selectionWindow=document.getElementById('clip-window');
  selectionWindow.style.left=(selection.total?selection.start/selection.total*100:0)+'%';
  selectionWindow.style.width=(selection.total?Math.max(1,(selectedMode==='static'?0.1:selection.duration)/selection.total*100):100)+'%';
}

function previewStatus(text){const status=document.getElementById('preview-status');status.textContent=text;status.hidden=!text;}

function invalidateClipPreview(){
  clipVersion++;
  previewRequest?.abort();previewRequest=undefined;
  processedPreview.pause();processedPreview.removeAttribute('src');processedPreview.load();processedPreview.hidden=true;
  if(processedUrl)URL.revokeObjectURL(processedUrl);processedUrl='';
  if(selectedFile?.type.startsWith('video/'))videoPreview.hidden=false;
  document.getElementById('preview-mode-label').textContent='Quadro do vídeo';
  setPlaybackButton(document.getElementById('play-clip'),true);
  document.getElementById('play-clip').disabled=false;
  previewStatus('');
}

function seekSelection(){
  videoPreview.pause();
  if(Number.isFinite(videoPreview.duration))videoPreview.currentTime=Math.min(clipSelection().start,Math.max(0,videoPreview.duration-0.02));
}

async function drawFilmstrip(){
  const version=++timelineVersion;
  const source=document.createElement('video');
  source.muted=true;source.playsInline=true;source.preload='auto';
  const wait=(event)=>new Promise(resolve=>{
    let timer;const done=()=>{clearTimeout(timer);source.removeEventListener(event,done);source.removeEventListener('error',done);resolve();};
    source.addEventListener(event,done,{once:true});source.addEventListener('error',done,{once:true});timer=setTimeout(done,800);
  });
  try{
    const loaded=wait('loadeddata');source.src=previewUrl;source.load();await loaded;
    if(version!==timelineVersion||!Number.isFinite(source.duration)||!source.videoWidth)return;
    const canvas=document.getElementById('video-filmstrip'),ctx=canvas.getContext('2d');
    ctx.clearRect(0,0,canvas.width,canvas.height);
    for(let index=0;index<5;index++){
      if(version!==timelineVersion)return;
      const time=Math.max(0,Math.min(source.duration-0.02,(index+0.5)*source.duration/5));
      const sought=wait('seeked');source.currentTime=time;await sought;
      if(version!==timelineVersion)return;
      const crop=Math.min(source.videoWidth,source.videoHeight);
      ctx.drawImage(source,(source.videoWidth-crop)/2,(source.videoHeight-crop)/2,crop,crop,index*144,0,144,90);
    }
  }catch{/* Source preview and sliders remain available when thumbnails cannot be decoded. */}
  finally{source.pause();source.removeAttribute('src');source.load();}
}

async function playClipPreview(){
  if(previewRequest)return;
  if(processedUrl&&!processedPreview.hidden){
    if(!processedPreview.paused){processedPreview.pause();return;}
    processedPreview.currentTime=0;
    processedPreview.play().catch(()=>previewStatus('Toque em reproduzir no vídeo para assistir ao trecho.'));return;
  }
  if(!selectedFile?.type.startsWith('video/')||selectedMode==='static')return;
  const version=clipVersion,button=document.getElementById('play-clip');
  const controller=new AbortController();previewRequest=controller;
  button.disabled=true;button.textContent='Preparando prévia…';previewStatus('Aplicando o recorte e o efeito escolhido…');
  try{
    const params=new URLSearchParams({mode:selectedMode,fit:fitMode,start:document.getElementById('clip-start').value,
      duration:document.getElementById('clip-duration').value,effect:selectedEffect,look:selectedLook});
    if(cropActive)params.set('crop',cropQueryValue());
    const form=new FormData();form.append('media',selectedFile);
    if(selectedAudio&&selectedMode==='sound')form.append('audio',selectedAudio);
    const response=await fetch('/api/preview?'+params,{method:'POST',body:form,signal:controller.signal});
    const data=await readJsonResponse(response,'Não foi possível preparar a prévia.');
    if(!response.ok)throw Error(data.error||'Não foi possível preparar a prévia.');
    if(version!==clipVersion)return;
    const output=data.outputs?.find(item=>item.type==='video');
    if(!output)throw Error('A prévia do vídeo não foi gerada.');
    processedUrl=URL.createObjectURL(asBlob(output.bytes,output.mime));
    audioPreview.pause();
    processedPreview.src=processedUrl;processedPreview.muted=selectedMode!=='sound';processedPreview.hidden=false;
    videoPreview.pause();videoPreview.hidden=true;
    document.getElementById('preview-mode-label').textContent='Prévia do trecho e efeito';
    previewStatus(selectedMode==='sound'?'Prévia com o som escolhido. Aumente o volume para ouvir.':'Prévia da animação sem som.');
    processedPreview.play().catch(()=>previewStatus('Prévia pronta. Toque em reproduzir no vídeo.'));
    if(window.matchMedia('(max-width:680px)').matches)document.getElementById('preview-panel').scrollIntoView({behavior:'smooth',block:'start'});
  }catch(error){if(error.name!=='AbortError'&&version===clipVersion)previewStatus(error.message||'Não foi possível preparar a prévia.');}
  finally{if(version===clipVersion){previewRequest=undefined;button.disabled=false;setPlaybackButton(button,processedPreview.paused);}}
}
document.getElementById('play-clip').addEventListener('click',playClipPreview);
document.getElementById('play-effect').addEventListener('click',playClipPreview);
processedPreview.addEventListener('play',()=>{setPlaybackButton(document.getElementById('play-clip'),false);});
processedPreview.addEventListener('pause',()=>{setPlaybackButton(document.getElementById('play-clip'),true);});
document.querySelectorAll('[data-effect]').forEach(button=>button.addEventListener('click',()=>{
  if(button.disabled)return;
  selectedEffect=button.dataset.effect;updateEffects();updateClipControls();invalidateClipPreview();seekSelection();results.hidden=true;
}));

const lookFilters={normal:'none',mono:'grayscale(1)',vivid:'saturate(1.35)',warm:'sepia(0.12) saturate(1.12)'};
function updateLooks(){
  document.querySelectorAll('[data-look]').forEach(button=>{
    const active=button.dataset.look===selectedLook;
    button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active));
  });
  for(const media of [photoPreview,videoPreview])media.style.filter=lookFilters[selectedLook];
}
document.querySelectorAll('[data-look]').forEach(button=>button.addEventListener('click',()=>{
  selectedLook=button.dataset.look;updateLooks();invalidateClipPreview();seekSelection();results.hidden=true;
}));

function updatePreview() {
  if(isPhoto(selectedFile))document.getElementById('preview-mode-label').textContent='Prévia ao vivo';
  stickerFrame.dataset.shape=isPhoto(selectedFile)?shape:'square';
  const objectFit=cropActive?'contain':fitMode==='cover'?'cover':'contain';
  mediaLayer.style.transform=`rotate(${isPhoto(selectedFile)?rotation:0}deg)`;
  for(const media of [photoPreview,videoPreview]) {
    media.style.objectFit=objectFit;
    media.style.transform='none';
  }
  document.querySelectorAll('[data-fit]').forEach(button=>{
    const active=button.dataset.fit===fitMode;
    button.classList.toggle('active',active);
    button.setAttribute('aria-pressed',String(active));
  });
  document.querySelectorAll('[data-shape]').forEach(button=>{
    if(button.matches('button')) {
      const active=button.dataset.shape===shape;
      button.classList.toggle('active',active);
      button.setAttribute('aria-pressed',String(active));
    }
  });
  document.getElementById('drag-hint').hidden=true;
  updateCropSelection();
}

function setFile(file) {
  if(!file) return;
  uploadMessage('');
  if(file.size>16*1024*1024) {
    const video=file.type.startsWith('video/');
    const kind=video?'vídeo':'arquivo';
    const size=(file.size/1024/1024).toFixed(1);
    const remedy=video?'Escolha um vídeo menor ou reduza o tamanho do arquivo antes de enviar.':'Escolha um arquivo menor.';
    uploadMessage(file.name+': este '+kind+' tem '+size+' MB e não foi adicionado. O limite é 16 MB. '+remedy);
    message('O limite é 16 MB. Escolha um arquivo menor.','error');
    mediaInput.value='';
    return;
  }
  const accepted=file.type.startsWith('video/');
  if(!accepted) {
    uploadMessage('Este formato não é compatível. Escolha um vídeo para criar uma figurinha com som.');
    message('Escolha um vídeo compatível.','error');
    mediaInput.value='';
    return;
  }
  clearPreview();
  resetShareLink();
  selectedFile=file;
  previewUrl=URL.createObjectURL(file);
  document.getElementById('selected-file').textContent=file.name+' · '+(file.size/1024/1024).toFixed(1)+' MB';
  document.getElementById('selected-file').hidden=false;
  dropzone.querySelector('.drop-title').textContent='Toque para trocar a mídia';
  document.getElementById('preview-empty').hidden=true;
  document.getElementById('preview-caption').textContent=file.name;
  if(file.type.startsWith('video/')) {
    videoPreview.src=previewUrl;
    videoPreview.hidden=false;
    videoPreview.pause();
    updateClipControls();
  } else {
    photoPreview.src=previewUrl;
    photoPreview.hidden=false;
  }
  fitMode='contain';
  shape='square';
  rotation=0;
  cropRegion=null;cropActive=false;cropRatio='free';
  photoTools.hidden=!isPhoto(file);
  editor.hidden=false;
  results.hidden=true;
  message('');
  updateModes();
  updatePreview();
  updateStep(2);
  editor.scrollIntoView({behavior:'smooth',block:'start'});
}

function setTikTokImportStatus(text,state='') {
  tiktokImportStatus.textContent=text;
  tiktokImportStatus.dataset.state=state;
  tiktokImportStatus.hidden=!text;
}

async function importTikTokVideo() {
  const url=tiktokUrlInput.value.trim();
  if(!url) {
    setTikTokImportStatus('Cole um link de vídeo do TikTok para importar.','error');
    tiktokUrlInput.focus();
    return;
  }
  tiktokImportButton.disabled=true;
  tiktokUrlInput.disabled=true;
  tiktokImportButton.setAttribute('aria-busy','true');
  tiktokImportButton.textContent='Importando…';
  setTikTokImportStatus('Buscando o vídeo público do TikTok…','loading');
  try {
    const response=await fetch('/api/tiktok/import',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({url})
    });
    if(!response.ok) {
      let error='Não foi possível importar este vídeo. Tente novamente ou escolha o arquivo da galeria.';
      try {
        const data=await response.json();
        if(typeof data?.error==='string')error=data.error;
      } catch {}
      throw Error(error);
    }
    const blob=await response.blob();
    if(!blob.size)throw Error('O TikTok retornou um vídeo vazio. Tente outro link.');
    const mime=(blob.type||response.headers.get('content-type')||'video/mp4').split(';')[0].trim().toLowerCase();
    if(!mime.startsWith('video/'))throw Error('A resposta do TikTok não contém um vídeo compatível.');
    const file=new File([blob],'video-do-tiktok.mp4',{type:mime});
    setFile(file);
    tiktokUrlInput.value='';
    setTikTokImportStatus('Vídeo importado. Agora escolha o trecho no editor.','success');
  } catch(error) {
    setTikTokImportStatus(error instanceof Error?error.message:'Não foi possível importar este vídeo.','error');
  } finally {
    tiktokImportButton.disabled=false;
    tiktokUrlInput.disabled=false;
    tiktokImportButton.removeAttribute('aria-busy');
    tiktokImportButton.textContent='Importar vídeo';
  }
}

tiktokImportButton.addEventListener('click',importTikTokVideo);
tiktokUrlInput.addEventListener('keydown',event=>{
  if(event.key==='Enter'){event.preventDefault();importTikTokVideo();}
});
tiktokUrlInput.addEventListener('input',()=>{if(tiktokImportStatus.dataset.state==='error')setTikTokImportStatus('');});

audioInput.addEventListener('change',()=>{
  const file=audioInput.files?.[0];
  if(!file) return;
  invalidateClipPreview();seekSelection();
  if(file.size>16*1024*1024||!file.type.startsWith('audio/')) {
    selectedAudio=null;
    audioPreview.pause();
    audioPreview.removeAttribute('src');
    audioPreview.load();
    audioPreview.hidden=true;
    document.getElementById('audio-name').textContent='Opcional · usar o som original do vídeo';
    audioInput.value='';
    message('Escolha um arquivo de áudio compatível de até 16 MB.','error');
    return;
  }
  if(audioUrl) URL.revokeObjectURL(audioUrl);
  selectedAudio=file;
  audioUrl=URL.createObjectURL(file);
  audioPreview.src=audioUrl;
  audioPreview.hidden=false;
  document.getElementById('audio-name').textContent=`${file.name} · ${(file.size/1024/1024).toFixed(1)} MB`;
  message('Som escolhido. Ouça a prévia antes de criar.','success');
});

videoPreview.addEventListener('loadedmetadata',()=>{
  updateClipControls();seekSelection();updateCropSelection();drawFilmstrip();
});
photoPreview.addEventListener('load',updateCropSelection);
document.getElementById('clip-start').addEventListener('input',()=>{
  updateClipControls();invalidateClipPreview();seekSelection();results.hidden=true;
});
document.getElementById('clip-duration').addEventListener('input',()=>{
  updateClipControls();invalidateClipPreview();seekSelection();results.hidden=true;
});

mediaInput.addEventListener('change',()=>setFile(mediaInput.files[0]));
dropzone.addEventListener('keydown',event=>{
  if(event.key==='Enter'||event.key===' '){event.preventDefault();mediaInput.click();}
});
document.querySelectorAll('[data-example]').forEach(button=>button.addEventListener('click',async()=>{
  const status=document.getElementById('example-feedback');
  button.disabled=true;
  const label=button.textContent;
  button.textContent='Abrindo exemplo…';
  try {
    const slug=button.dataset.example;
    if(!['sirene-cachorro','aooo-potencia','cachorro-panela'].includes(slug))return;
    const response=await fetch('/examples/'+slug+'.mp4');
    if(!response.ok)throw Error('Não foi possível abrir o exemplo. Escolha um arquivo da sua galeria ou tente novamente.');
    setFile(new File([await response.blob()],slug+'.mp4',{type:'video/mp4'}));
    updateModes();
    document.querySelectorAll('.example-media video').forEach(video=>video.pause());
    status.hidden=true;
    editor.scrollIntoView({behavior:'smooth',block:'start'});
  }catch(error){status.textContent=error.message;status.hidden=false;status.className='feedback error';}
  finally{button.disabled=false;button.textContent=label;}
}));
document.querySelectorAll('.example-media video').forEach(video=>video.addEventListener('play',()=>{
  document.querySelectorAll('.example-media video').forEach(other=>{if(other!==video)other.pause();});
}));
dropzone.addEventListener('dragover',event=>{
  event.preventDefault();
  dropzone.classList.add('dragging');
});
dropzone.addEventListener('dragleave',()=>dropzone.classList.remove('dragging'));
dropzone.addEventListener('drop',event=>{
  event.preventDefault();
  dropzone.classList.remove('dragging');
  setFile(event.dataTransfer.files[0]);
});

document.querySelectorAll('[data-fit]').forEach(button=>button.addEventListener('click',()=>{
  fitMode=button.dataset.fit;
  updatePreview();
  invalidateClipPreview();seekSelection();
  results.hidden=true;
}));

document.querySelectorAll('.shape-option').forEach(button=>button.addEventListener('click',()=>{
  shape=button.dataset.shape;
  updatePreview();
  results.hidden=true;
}));

document.getElementById('rotate').addEventListener('click',()=>{
  rotation=(rotation+90)%360;
  updatePreview();
  results.hidden=true;
});

// Crop coordinates are always expressed in the unrotated source image.
function cropSourcePoint(clientX,clientY){
  const {width,height}=sourceDimensions(),bounds=mediaLayer.getBoundingClientRect();
  const scale=Math.min(bounds.width/width,bounds.height/height);
  const delta=sourcePointerDelta(clientX-(bounds.left+bounds.width/2),clientY-(bounds.top+bounds.height/2));
  return {x:clamp(width/2+delta.x/scale,0,width),y:clamp(height/2+delta.y/scale,0,height)};
}
function setPixelCrop(x,y,w,h,width,height){
  const minW=Math.min(width,Math.max(2,Math.ceil(width*0.001)));
  const minH=Math.min(height,Math.max(2,Math.ceil(height*0.001)));
  w=clamp(w,minW,width);h=clamp(h,minH,height);
  x=clamp(x,0,width-w);y=clamp(y,0,height-h);
  cropRegion={x:x/width,y:y/height,width:w/width,height:h/height};
  markCropChanged();
}
mediaLayer.addEventListener('pointerdown',event=>{
  const {width,height}=sourceDimensions(),crop=currentCrop();
  if(cropSelection.hidden||!crop||!width||!height||event.button!==0)return;
  const handle=event.target.closest('[data-crop-handle]');
  const inside=Boolean(event.target.closest('#crop-selection'));
  cropDrag={id:event.pointerId,point:cropSourcePoint(event.clientX,event.clientY),width,height,
    region:{x:crop.x*width,y:crop.y*height,w:crop.width*width,h:crop.height*height},
    mode:handle?'resize':inside?'move':'draw',handle:handle?.dataset.cropHandle};
  mediaLayer.setPointerCapture(event.pointerId);
  event.preventDefault();
});
mediaLayer.addEventListener('pointermove',event=>{
  if(!cropDrag||event.pointerId!==cropDrag.id)return;
  const {width,height,region,point,mode,handle}=cropDrag;
  const next=cropSourcePoint(event.clientX,event.clientY);
  const dx=next.x-point.x,dy=next.y-point.y;
  let {x,y,w,h}=region;
  const minW=Math.min(width,Math.max(2,Math.ceil(width*0.001)));
  const minH=Math.min(height,Math.max(2,Math.ceil(height*0.001)));
  if(mode==='move'){
    x=clamp(x+dx,0,width-w);y=clamp(y+dy,0,height-h);
  }else if(mode==='draw'){
    if(Math.abs(dx)+Math.abs(dy)<3)return;
    x=Math.min(point.x,next.x);y=Math.min(point.y,next.y);
    w=Math.max(minW,Math.abs(dx));h=Math.max(minH,Math.abs(dy));
    if(cropRatio!=='free'){
      const ratio=Number(cropRatio);
      h=Math.max(minH,w/ratio);
      if(h>height){h=height;w=h*ratio;}
      if(w>width){w=width;h=w/ratio;}
    }
  }else{
    let left=x,top=y,right=x+w,bottom=y+h;
    if(handle.endsWith('w'))left=clamp(left+dx,0,right-minW);
    else right=clamp(right+dx,left+minW,width);
    if(handle.startsWith('n'))top=clamp(top+dy,0,bottom-minH);
    else bottom=clamp(bottom+dy,top+minH,height);
    w=right-left;h=bottom-top;
    if(cropRatio!=='free'){
      const ratio=Number(cropRatio),anchorX=handle.endsWith('w')?right:left;
      const anchorY=handle.startsWith('n')?bottom:top;
      const maxW=handle.endsWith('w')?anchorX:width-anchorX;
      const maxH=handle.startsWith('n')?anchorY:height-anchorY;
      w=clamp(w,Math.min(maxW,minW),Math.min(maxW,maxH*ratio));
      h=w/ratio;
      x=handle.endsWith('w')?anchorX-w:anchorX;
      y=handle.startsWith('n')?anchorY-h:anchorY;
    }else{x=left;y=top;}
  }
  setPixelCrop(x,y,w,h,width,height);
});
for(const type of ['pointerup','pointercancel','lostpointercapture']){
  mediaLayer.addEventListener(type,()=>{cropDrag=null;});
}
cropSelection.addEventListener('keydown',event=>{
  if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))return;
  const {width,height}=sourceDimensions(),crop=currentCrop();
  if(!crop)return;
  event.preventDefault();
  const amount=event.shiftKey?10:1;
  const dx=event.key==='ArrowLeft'?-amount:event.key==='ArrowRight'?amount:0;
  const dy=event.key==='ArrowUp'?-amount:event.key==='ArrowDown'?amount:0;
  setPixelCrop(crop.x*width+dx,crop.y*height+dy,crop.width*width,crop.height*height,width,height);
});
document.querySelectorAll('[data-crop-ratio]').forEach(button=>button.addEventListener('click',()=>{
  cropRatio=button.dataset.cropRatio;
  const {width,height}=sourceDimensions(),crop=currentCrop();
  if(!crop)return;
  if(cropRatio==='free'){updateCropSelection();return;}
  const ratio=Number(cropRatio);
  let w=Math.min(crop.width*width,crop.height*height*ratio),h=w/ratio;
  const cx=(crop.x+crop.width/2)*width,cy=(crop.y+crop.height/2)*height;
  setPixelCrop(cx-w/2,cy-h/2,w,h,width,height);
}));
document.getElementById('crop-full').addEventListener('click',()=>{
  const {width,height}=sourceDimensions();if(!width||!height)return;
  cropRatio='free';setPixelCrop(0,0,width,height,width,height);
});
for(const key of ['x','y','width','height']){
  document.getElementById('crop-'+key).addEventListener('change',event=>{
    const {width,height}=sourceDimensions(),crop=currentCrop();
    if(!crop)return;
    const values={x:crop.x*width,y:crop.y*height,width:crop.width*width,height:crop.height*height};
    const value=Number(event.target.value);
    if(!Number.isFinite(value)){syncCropFields(crop,width,height);return;}
    values[key]=value;cropRatio='free';
    setPixelCrop(values.x,values.y,values.width,values.height,width,height);
    event.target.value=String(Math.round(cropRegion[key]*({x:width,y:height,width,height}[key])));
  });
}
document.getElementById('reset-crop').addEventListener('click',()=>{
  cropRegion=null;cropActive=false;cropRatio='free';updatePreview();invalidateClipPreview();results.hidden=true;
});

function roundedPath(ctx,x,y,size,radius) {
  const r=Math.min(radius,size/2);
  ctx.beginPath();
  ctx.moveTo(x+r,y);
  ctx.arcTo(x+size,y,x+size,y+size,r);
  ctx.arcTo(x+size,y+size,x,y+size,r);
  ctx.arcTo(x,y+size,x,y,r);
  ctx.arcTo(x,y,x+size,y,r);
  ctx.closePath();
}

function clipSticker(ctx) {
  if(shape==='square') return;
  if(shape==='circle') {
    ctx.beginPath();
    ctx.arc(256,256,256,0,Math.PI*2);
    ctx.clip();
    return;
  }
  roundedPath(ctx,0,0,512,512,92);
  ctx.clip();
}

async function editedPhoto(file) {
  if(!isPhoto(file)) return file;
  const image=new Image();
  image.src=previewUrl;
  await image.decode();
  if(image.naturalWidth*image.naturalHeight>24_000_000) {
    throw Error('A foto tem resolução muito alta. Escolha uma versão menor.');
  }
  const canvas=document.createElement('canvas');
  canvas.width=512;
  canvas.height=512;
  const ctx=canvas.getContext('2d',{alpha:true});
  if(!ctx) throw Error('Não foi possível abrir o editor neste navegador.');
  ctx.save();
  clipSticker(ctx);
  const angle=rotation*Math.PI/180;
  const crop=cropActive?currentCrop():null;
  if(crop){
    const sw=crop.width*image.naturalWidth,sh=crop.height*image.naturalHeight;
    const scale=fitMode==='cover'?Math.max(512/sw,512/sh):Math.min(512/sw,512/sh);
    ctx.translate(256,256);
    ctx.rotate(angle);
    ctx.drawImage(image,crop.x*image.naturalWidth,crop.y*image.naturalHeight,sw,sh,
      -sw*scale/2,-sh*scale/2,sw*scale,sh*scale);
    ctx.restore();
    const croppedBlob=await new Promise((resolve,reject)=>canvas.toBlob(value=>value?resolve(value):reject(Error('Não foi possível preparar a foto.')),'image/png'));
    return new File([croppedBlob],'figuraria-editada.png',{type:'image/png'});
  }
  const rotatedWidth=rotation%180===0?image.naturalWidth:image.naturalHeight;
  const rotatedHeight=rotation%180===0?image.naturalHeight:image.naturalWidth;
  const baseScale=fitMode==='cover'
    ?Math.max(512/rotatedWidth,512/rotatedHeight)
    :Math.min(512/rotatedWidth,512/rotatedHeight);
  const finalScale=baseScale;
  ctx.translate(256,256);
  ctx.rotate(angle);
  ctx.drawImage(image,-image.naturalWidth*finalScale/2,-image.naturalHeight*finalScale/2,
    image.naturalWidth*finalScale,image.naturalHeight*finalScale);
  ctx.restore();
  const blob=await new Promise((resolve,reject)=>canvas.toBlob(value=>value?resolve(value):reject(Error('Não foi possível preparar a foto.')),'image/png'));
  return new File([blob],'figuraria-editada.png',{type:'image/png'});
}

function asBlob(base64,mime) {
  const binary=atob(base64);
  const bytes=new Uint8Array(binary.length);
  for(let i=0;i<binary.length;i++) bytes[i]=binary.charCodeAt(i);
  return new Blob([bytes],{type:mime});
}

function download(file) {
  if(!file) return;
  const link=document.createElement('a');
  link.href=URL.createObjectURL(file.blob);
  link.download=file.name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(()=>URL.revokeObjectURL(link.href),30_000);
}

async function readJsonResponse(response,fallback) {
  const body=await response.text();
  let data;
  try {
    data=JSON.parse(body);
  } catch {
    if(response.status===404) {
      throw Error('Servidor local desatualizado ou parado. Reinicie o app e recarregue esta página.');
    }
    throw Error(body.trim()&&body.length<240?body.trim():fallback);
  }
  if(!data||typeof data!=='object') throw Error(fallback);
  return data;
}

async function openShare(items) {
  const button=document.getElementById('share');
  const hint=document.getElementById('share-hint');
  if(button.dataset.busy==='true'||button.dataset.ready==='true')return;
  button.dataset.busy='true';button.disabled=true;
  button.textContent='Preparando código…';
  try {
    if(!window.figurariaWhatsApp)throw Error('A conexão ainda está carregando. Tente novamente em alguns segundos.');
    const delivery=await window.figurariaWhatsApp.send(items,{
      duration:window.figurariaOutputDuration??(selectedFile?.type.startsWith('video/')?clipSelection().outputDuration:Number(document.getElementById('clip-duration').value)),
      onProgress:text=>{hint.textContent=text;},
    });
    button.dataset.ready='true';
    if(delivery?.url){
      button.textContent='Pedido preparado ✓';
      const link=document.getElementById('wa-open-chat');
      link.href=delivery.url;link.target='_blank';link.rel='noopener noreferrer';
      hint.textContent='O WhatsApp abre em outra aba. Envie o código já preenchido na conversa; a Figuraria continua aberta aqui.';
      document.getElementById('redemption').hidden=false;
      document.getElementById('redemption-title').textContent=delivery.free?'Código grátis de uso único':'Código de uso único';
      document.getElementById('redemption-code').textContent=delivery.code;
      document.getElementById('redemption-status').textContent=delivery.free
        ?'Envie este código no WhatsApp pelo número que você confirmou. Ele vale por 10 minutos e libera uma figurinha.'
        :'Envie o código no WhatsApp para resgatar sua figurinha. Ele vale por 10 minutos.';
      document.getElementById('copy-code').disabled=false;
      document.getElementById('copy-status').hidden=true;
      link.hidden=false;button.hidden=true;
      if(delivery.statusAvailable)watchRedemption(delivery.code);
      message('Pedido preparado. Envie a mensagem no WhatsApp para receber sua figurinha.','success');
      return;
    }
    button.textContent='Figurinha enviada ✓';
    hint.textContent='Enviada para sua conversa “Você”. Abra o WhatsApp, toque na figurinha e adicione aos favoritos.';
    const phone=document.getElementById('wa-phone').value.replace(/\D/g,'');
    if(phone){const link=document.getElementById('wa-open-chat');link.href='https://wa.me/'+phone;link.hidden=false;}
    message('Figurinha enviada para sua conversa no WhatsApp.','success');
  }catch(error){button.textContent='Tentar preparar código novamente';hint.textContent=error instanceof Error?error.message:'Não foi possível enviar. Confira sua conversa antes de tentar novamente.';
    message(hint.textContent,'error');
  }finally{
    delete button.dataset.busy;button.disabled=button.dataset.ready==='true';
    window.dispatchEvent(new Event('figuraria:free-trial-refresh'));
  }
}

let prepareVideoDownload;

function clearArtifacts() {
  prepareVideoDownload=undefined;
  for(const item of artifacts) if(item.previewUrl) URL.revokeObjectURL(item.previewUrl);
  artifacts.splice(0,artifacts.length);
}

function resetShareLink() {
  redemptionVersion++;
  const redeemLink=document.getElementById('redeem-upsell');
  redeemLink.href='/upsell';redeemLink.removeAttribute('target');redeemLink.removeAttribute('rel');redeemLink.removeAttribute('aria-label');redeemLink.classList.remove('free-trial-cta');delete redeemLink.dataset.freeTrial;document.getElementById('redeem-upsell-label').textContent='Resgate agora';
  clearTimeout(redemptionTimer);
  document.getElementById('redemption').hidden=true;
  document.getElementById('free-trial-guide').hidden=true;
  document.querySelector('.result-heading h2').textContent='Pronta para a conversa.';
  document.getElementById('pending-redemption').hidden=true;
  document.querySelector('.share-actions:not(#pending-redemption)').hidden=false;
  document.getElementById('share-hint').hidden=false;
  document.querySelector('.result-heading p').textContent='Confira o resultado e receba no WhatsApp.';
  delete document.getElementById('redemption').dataset.state;
  const share=document.getElementById('share');
  share.disabled=false;share.hidden=false;
  share.textContent=window.figurariaWhatsApp?.transport==='service'?'Preparar código de entrega':'Enviar figurinha para meu WhatsApp';
  document.getElementById('copy-code').textContent='Copiar código';
  document.getElementById('copy-status').hidden=true;
  document.getElementById('wa-open-chat').hidden=true;
  document.getElementById('share-hint').textContent=window.figurariaWhatsApp?.transport==='service'
    ?'Seu código vai aparecer aqui antes de abrir o WhatsApp. A Figuraria continua aberta nesta aba.'
    :'O envio aparece como figurinha na conversa com você. Toque na figurinha no WhatsApp e adicione aos favoritos para guardá-la.';
  share.removeAttribute('aria-disabled');
  delete share.dataset.busy;
  delete share.dataset.ready;
}

async function copyDeliveryCode(){
  const code=document.getElementById('redemption-code');
  const status=document.getElementById('copy-status');
  try{
    await navigator.clipboard.writeText(code.textContent);
    document.getElementById('copy-code').textContent='Copiado ✓';
    status.textContent='Código copiado. Cole-o na conversa indicada para resgatar.';
  }catch{
    code.focus();
    const selection=window.getSelection(),range=document.createRange();
    range.selectNodeContents(code);selection.removeAllRanges();selection.addRange(range);
    status.textContent='Código selecionado. Use Copiar no menu do seu aparelho.';
  }
  status.hidden=false;
}
document.getElementById('copy-code').addEventListener('click',copyDeliveryCode);

function copyFreeTrialCodeAndOpenGroup(event){
  const link=event.currentTarget;
  if(link.dataset.freeTrial!=='true')return Promise.resolve(false);
  const code=document.getElementById('redemption-code');
  const status=document.getElementById('copy-status');
  const value=code.textContent.trim();
  status.hidden=false;
  status.textContent='Copiando o código…';
  const selectForManualCopy=()=>{
    code.focus();
    const selection=window.getSelection(),range=document.createRange();
    range.selectNodeContents(code);selection.removeAllRanges();selection.addRange(range);
    status.textContent='O código foi selecionado. Toque em “Copiar código” e, no grupo do WhatsApp, cole-o e envie a mensagem.';
    return false;
  };
  try{
    return Promise.resolve(navigator.clipboard.writeText(value)).then(()=>{
      status.textContent='Código copiado. No grupo que abriu, cole-o na conversa e toque em enviar para receber a figurinha.';
      return true;
    }).catch(selectForManualCopy);
  }catch{
    return Promise.resolve(selectForManualCopy());
  }
}
document.getElementById('redeem-upsell').addEventListener('click',copyFreeTrialCodeAndOpenGroup);

async function watchRedemption(code,version=++redemptionVersion,started=Date.now()) {
  if(version!==redemptionVersion)return;
  let terminal=false;
  try {
    const response=await fetch('/api/whatsapp-transfer/status',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code})});
    if(response.ok){
      const data=await response.json();
      if(version!==redemptionVersion)return;
      const status=document.getElementById('redemption-status');
      if(data.state==='redeemed'){
        document.getElementById('redemption-title').textContent='Figurinha já resgatada';
        document.getElementById('redemption').dataset.state='redeemed';
        status.textContent='Sua figurinha foi entregue no WhatsApp. Este código já foi utilizado e não pode ser usado novamente.';
        document.getElementById('wa-open-chat').hidden=true;
        document.getElementById('share').textContent='Figurinha já resgatada ✓';
        document.getElementById('share').hidden=false;
        document.getElementById('copy-code').disabled=true;
        document.getElementById('share-hint').textContent='Toque na figurinha recebida no WhatsApp e adicione aos favoritos.';
        window.dispatchEvent(new Event('figuraria:free-trial-refresh'));
        terminal=true;
      }else if(data.state==='processing')status.textContent='Código em uso. Aguardando a confirmação de entrega pelo WhatsApp…';
      else if(data.state==='expired'||data.state==='unavailable'){
        status.textContent=data.state==='expired'?'Código expirado. Crie outra figurinha para gerar um novo código.':'Não foi possível confirmar esta entrega. Confira sua conversa no WhatsApp antes de criar outro pedido.';
        document.getElementById('wa-open-chat').hidden=true;terminal=true;
        document.getElementById('copy-code').disabled=true;
        window.dispatchEvent(new Event('figuraria:free-trial-refresh'));
      }
    }
  }catch{/* A failed status check never implies successful redemption. */}
  if(!terminal&&version===redemptionVersion&&Date.now()-started<660_000)
    redemptionTimer=setTimeout(()=>watchRedemption(code,version,started),5000);
}

function displayFiles(outputs,videoSource) {
  resetShareLink();
  clearArtifacts();
  const list=document.getElementById('artifact-list');
  list.replaceChildren();
  for(const output of outputs) {
    const blob=asBlob(output.bytes,output.mime);
    const file=new File([blob],output.filename,{type:output.mime});
    const item={blob,file,name:output.filename,type:output.type,previewUrl:URL.createObjectURL(blob)};
    artifacts.push(item);
    const card=document.createElement('article');
    card.className='artifact';
    const preview=document.createElement('div');
    preview.className='artifact-preview';
    const media=document.createElement(output.type==='sticker'?'img':output.type);
    media.src=item.previewUrl;
    if(output.type==='sticker') media.alt='Prévia da figurinha criada';
    if(output.type==='video'||output.type==='audio') {
      media.controls=true;
      media.playsInline=true;
    }
    preview.append(media);
    const title=document.createElement('p');
    title.className='artifact-title';
    title.textContent=names[output.type]||'Arquivo';
    const detail=document.createElement('p');
    detail.className='artifact-meta';
    detail.textContent=sizes[output.type]||'';
    const save=document.createElement('button');
    save.className='download-button';
    save.type='button';
    save.textContent='Baixar';
    save.addEventListener('click',()=>download(item));
    const actions=document.createElement('div');
    actions.className='artifact-actions';
    actions.append(save);
    card.append(preview,title,detail,actions);
    list.append(card);
  }
  if(videoSource&&!outputs.some(output=>output.type==='video')){
    const card=document.createElement('article');
    card.className='artifact';
    const title=document.createElement('p');title.className='artifact-title';title.textContent='Vídeo com som';
    const detail=document.createElement('p');detail.className='artifact-meta';detail.textContent='Baixe também a versão em vídeo.';
    const button=document.createElement('button');button.type='button';button.className='download-button';button.textContent='Baixar vídeo com som';
    let ready;
    prepareVideoDownload=async(shouldDownload=true)=>{
      if(ready){if(shouldDownload)download(ready);return;}
      button.disabled=true;button.textContent='Preparando vídeo…';
      try{
        const params=new URLSearchParams(videoSource.params);params.delete('async');params.set('mode','sound');
        const form=new FormData();form.append('media',videoSource.file);
        if(videoSource.audio)form.append('audio',videoSource.audio);
        const response=await fetch('/api/preview?'+params,{method:'POST',body:form});
        const data=await readJsonResponse(response,'Não foi possível preparar o vídeo.');
        if(!response.ok)throw Error(data.error||'Não foi possível preparar o vídeo.');
        const output=data.outputs?.find(item=>item.type==='video');
        if(!output)throw Error('O vídeo não foi preparado.');
        const blob=asBlob(output.bytes,output.mime),file=new File([blob],'video-com-som.mp4',{type:output.mime});
        ready={blob,file,name:'video-com-som.mp4',type:'video'};artifacts.push(ready);
        detail.textContent='Vídeo pronto para baixar.';if(shouldDownload)download(ready);
      }catch(error){detail.textContent=error instanceof Error?error.message:'Não foi possível preparar o vídeo.';}
      finally{button.disabled=false;button.textContent=ready?'Baixar vídeo novamente':'Baixar vídeo com som';}
    };
    button.addEventListener('click',()=>prepareVideoDownload?.());
    card.append(title,detail,button);list.append(card);
  }
  results.hidden=false;
  updateStep(3);
  results.scrollIntoView({behavior:'smooth',block:'start'});
}

function encodeBase64(bytes) {
  let binary='';
  for(let offset=0;offset<bytes.length;offset+=0x8000) {
    binary+=String.fromCharCode(...bytes.subarray(offset,offset+0x8000));
  }
  return btoa(binary);
}

function pauseCreationPolling(ms) {
  return new Promise(resolve=>setTimeout(resolve,ms));
}

async function readCreationStatus(id) {
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),15000);
  try {
    const response=await fetch('/api/creation-jobs/'+encodeURIComponent(id),{
      cache:'no-store',signal:controller.signal
    });
    if(response.status===404)return {response,data:null};
    return {response,data:await readJsonResponse(response,'Não foi possível consultar sua criação.')};
  } finally {
    clearTimeout(timeout);
  }
}

async function checkCreationStatus(id) {
  for(let failures=0;;failures++){
    try {
      const result=await readCreationStatus(id);
      if(result.response.status<500||result.data?.error)return result;
    } catch {
      // A temporary network failure can occur while the server is encoding.
    }
    if(failures>=12)throw Error('A conexão com o conversor caiu. Toque em Criar figurinha para consultar o mesmo envio.');
    setCreationProgress('Reconectando ao conversor…',creationProgressMode);
    await pauseCreationPolling(Math.min(1000+failures*500,5000));
  }
}

async function startCreation(params,headers,body,request) {
  let current;
  if(request.job||request.uploadAttempted){
    current=await checkCreationStatus(request.job||request.id);
    if(current.response.status!==404||request.job)return current;
  }
  const upload=async()=>{
    request.uploadAttempted=true;
    try {
      const response=await fetch('/api/create?'+params.toString(),{method:'POST',headers,body});
      const data=await readJsonResponse(response,'Não foi possível criar a figurinha.');
      if(response.status<500||data.error)return {response,data};
    } catch {
      // Look up the original upload before sending the video again.
    }
    return checkCreationStatus(request.id);
  };
  current=await upload();
  if(current.response.status===404)current=await upload();
  if(current.response.status===404)
    throw Error('O envio foi interrompido. Toque em Criar figurinha para tentar novamente com a mesma mídia.');
  return current;
}

createButton.addEventListener('click',async()=>{
  if(creationInProgress)return;
  if(!selectedFile) {
    message('Escolha um vídeo para começar.','error');
    return;
  }
  if(selectedMode==='animated'&&selectedFile.type!=='image/gif'&&!selectedFile.type.startsWith('video/')) {
    message('Para uma figurinha animada, escolha um GIF ou vídeo.','error');
    return;
  }
  if(selectedMode==='sound'&&!selectedFile.type.startsWith('video/')) {
    message('Para uma figurinha com som, escolha um vídeo com áudio.','error');
    return;
  }
  creationInProgress=true;
  createButton.disabled=true;
  window.figurariaOutputDuration=undefined;
  createButton.textContent='Criando sua figurinha…';
  results.hidden=true;
  clearCreationProgress();
  message('Confirmando o acesso para criar sua figurinha.','loading');
  try {
    if(window.figurariaEnsureCreationAccess&&!(await window.figurariaEnsureCreationAccess())) {
      message('');
      return;
    }
    setCreationProgress('Preparando sua mídia para a conversão.');
    const sourceFile=selectedFile;
    const sourceAudio=selectedAudio;
    const sourceMode=selectedMode;
    const sourceDuration=clipSelection().outputDuration;
    const upload=isPhoto(sourceFile)?await editedPhoto(sourceFile):sourceFile;
    const params=new URLSearchParams({mode:sourceMode,fit:fitMode,
      start:sourceFile.type.startsWith('video/')?document.getElementById('clip-start').value:'0',
      duration:document.getElementById('clip-duration').value,effect:selectedEffect,look:selectedLook});
    if(cropActive&&!isPhoto(sourceFile))params.set('crop',cropQueryValue());
    let body=upload;
    const headers={'Content-Type':upload.type||sourceFile.type};
    if(sourceAudio&&sourceMode==='sound'){
      const form=new FormData();
      form.append('media',upload);
      form.append('audio',sourceAudio);
      body=form;
      delete headers['Content-Type'];
    }
    const selection=params.toString();
    if(!pendingCreation||pendingCreation.file!==sourceFile||pendingCreation.audio!==sourceAudio||
      pendingCreation.selection!==selection||isPhoto(sourceFile)){
      const random=crypto.getRandomValues(new Uint8Array(32));
      const id=Array.from(random,byte=>byte.toString(16).padStart(2,'0')).join('');
      pendingCreation={id,file:sourceFile,audio:sourceAudio,selection};
    }
    const request=pendingCreation;
    params.set('async','1');
    params.set('requestId',request.id);
    setCreationProgress(request.job?'Consultando sua criação.':'Enviando sua mídia.');
    let {response,data}=await startCreation(params,headers,body,request);
    while(response.status===202){
      request.job=data.job||request.job||request.id;
      const queued=data.state==='queued';
      const stage=queued&&data.position>0?`Sua posição na fila é ${data.position}.`:data.stage;
      setCreationProgress(stage||'Criando a figurinha.',queued?'preparing':'processing');
      await pauseCreationPolling(queued?1200:750);
      ({response,data}=await checkCreationStatus(request.job));
    }
    pendingCreation=undefined;
    if(!response.ok){
      throw Error(data?.error||(response.status===404
        ?'A criação expirou ou o servidor reiniciou. Confira seus créditos antes de criar novamente.'
        :'Não foi possível criar a figurinha.'));
    }
    if(data.freeTrial?.code){
      await finishCreationProgress('Figurinha pronta para resgatar.');
      resetShareLink();clearArtifacts();results.hidden=false;
      document.querySelector('.share-actions:not(#pending-redemption)').hidden=true;
      document.getElementById('share-hint').hidden=true;
      document.getElementById('artifact-list').replaceChildren();
      const code=document.getElementById('redemption-code');
      code.textContent=data.freeTrial.code;
      document.getElementById('redemption').hidden=false;
      document.getElementById('redemption-title').textContent='Seu código grátis';
      document.getElementById('redemption-status').textContent='Válido por 30 minutos. Cole e envie o código no grupo para receber a figurinha lá. O som depende de uma versão compatível do WhatsApp.'+(data.qualityAdjusted?' A mídia foi ajustada ao limite de tamanho do WhatsApp.':'');
      const link=document.getElementById('redeem-upsell');
      link.href='https://chat.whatsapp.com/HXtYKGa5vtU8nEnpFJdmCI?s=cl&p=i&iam=2';
      link.target='_blank';link.rel='noopener noreferrer';
      link.dataset.freeTrial='true';
      document.getElementById('redeem-upsell-label').textContent='Copiar código e abrir grupo';
      link.setAttribute('aria-label','Copiar o código e abrir o grupo de resgate no WhatsApp');
      link.classList.add('free-trial-cta');
      document.getElementById('free-trial-guide').hidden=false;
      document.getElementById('pending-redemption').hidden=false;
      document.querySelector('.result-heading h2').textContent='Sua figurinha grátis está pronta!';
      document.querySelector('.result-heading p').textContent='Para recebê-la, entre no grupo e envie o código abaixo.';
      clearCreationProgress();message('');
      results.scrollIntoView({behavior:'smooth',block:'start'});
      return;
    }
    if(data.pendingRedemption){
      await finishCreationProgress('Figurinha pronta.');
      resetShareLink();clearArtifacts();
      results.hidden=false;
      document.getElementById('pending-redemption').hidden=false;
      document.querySelector('.share-actions:not(#pending-redemption)').hidden=true;
      document.getElementById('share-hint').hidden=true;
      document.getElementById('artifact-list').replaceChildren();
      document.querySelector('.result-heading p').textContent='Sua figurinha está pronta para resgatar.';
      clearCreationProgress();
      message('');
      results.scrollIntoView({behavior:'smooth',block:'start'});
      return;
    }
    if(!Array.isArray(data.outputs)||!data.outputs.length) throw Error('Não foi possível criar os arquivos.');
    await finishCreationProgress('Figurinha pronta. Abrindo a prévia…');
    window.figurariaGenerationReceipt=data.generationReceipt;
    window.figurariaOutputDuration=Number.isFinite(Number(data.duration))&&Number(data.duration)>0?Number(data.duration):sourceDuration;
    window.dispatchEvent(new Event('figuraria:created'));
    displayFiles(data.outputs,sourceMode==='sound'?{file:sourceFile,audio:sourceAudio,params:new URLSearchParams(params)}:null);
    clearCreationProgress();
    const completion=data.creditMessage|| (data.channelPublication?.state==='queued'
      ?'Pronto. Confira a prévia; sua figurinha entrou na fila de publicação do Canal Figuraria.'
      :'Pronto. Confira a prévia e toque em enviar para seu WhatsApp.');
    message(completion+(data.qualityAdjusted?' A mídia foi ajustada ao limite de tamanho do WhatsApp.':''));
    if(window.figurariaWhatsApp?.transport==='service')await openShare(artifacts);
  } catch(error) {
    message(error instanceof TypeError?'A conexão falhou. Tente novamente com a mesma mídia.':error instanceof Error?error.message:'Não foi possível criar a figurinha.','error');
  } finally {
    clearCreationProgress();
    creationInProgress=false;
    createButton.disabled=!selectedFile;
    createButton.innerHTML="Criar figurinha <svg class=\"ui-icon ui-icon-arrow\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\" focusable=\"false\"><path d=\"M7 17L17 7M8 7h9v9\"/></svg>";
  }
});

document.getElementById('reset').addEventListener('click',()=>{
  mediaInput.value='';
  selectedFile=null;
  clearPreview();
  clearArtifacts();
  document.getElementById('selected-file').hidden=true;
  document.getElementById('preview-caption').textContent='Escolha uma mídia para começar.';
  dropzone.querySelector('.drop-title').textContent='Toque para escolher sua mídia';
  editor.hidden=true;
  results.hidden=true;
  resetShareLink();
  fitMode='contain'; shape='square'; rotation=0; cropRegion=null; cropActive=false;
  createButton.disabled=true;
  message('');
  updateStep(1);
  dropzone.scrollIntoView({behavior:'smooth',block:'center'});
});

document.getElementById('download-all').addEventListener('click',async()=>{
  await prepareVideoDownload?.(false);
  artifacts.forEach((item,index)=>setTimeout(()=>download(item),index*250));
});

document.getElementById('share').addEventListener('click',async event=>{
  if(event.currentTarget.dataset.ready==='true') return;
  event.preventDefault();
  await openShare(artifacts);
});

// Resume the saved creation after the VIP payment is confirmed.
if(new URLSearchParams(location.search).get('resgatar')==='1'){
  (async()=>{
    try{
      const response=await fetch('/api/redemption/redeem',{method:'POST'});
      const data=await readJsonResponse(response,'Não foi possível recuperar a figurinha.');
      if(!response.ok)throw Error(data.error||'Não foi possível recuperar a figurinha.');
      if(!Array.isArray(data.outputs)||!data.outputs.length)throw Error('Figurinha não encontrada.');
      window.figurariaGenerationReceipt=data.generationReceipt;
      window.figurariaOutputDuration=data.duration;
      displayFiles(data.outputs);
      if(window.figurariaWhatsApp?.transport==='service')await openShare(artifacts);
      history.replaceState(null,'',location.pathname);
    }catch(error){
      message(error instanceof Error?error.message:'Não foi possível recuperar a figurinha.','error');
    }
  })();
}

window.addEventListener('figuraria:billing',event=>{
  window.figurariaHasAccess=event.detail?.active===true;
  updateClipControls();
});


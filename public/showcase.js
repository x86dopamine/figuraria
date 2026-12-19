const showcaseVideo=document.getElementById('showcase-video');
const showcasePlay=document.getElementById('showcase-play');
showcasePlay?.addEventListener('click',async()=>{
  showcaseVideo.controls=true;
  showcaseVideo.muted=false;
  showcasePlay.hidden=true;
  try{await showcaseVideo.play();}catch{showcasePlay.hidden=false;showcaseVideo.controls=false;}
});
showcaseVideo?.addEventListener('ended',()=>{showcasePlay.hidden=false;showcaseVideo.controls=false;});

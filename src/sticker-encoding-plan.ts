export type StickerProfile={fps:number,detail:number,quality:number,pictureSize?:number}
type StickerGeometry=Omit<StickerProfile,'quality'>

export function stickerProfiles(sourceFps:number,longClip:boolean):StickerGeometry[]{
  const rates=longClip
    ?[[sourceFps,512],[sourceFps,448],[sourceFps,384],[sourceFps,320],
      [Math.min(sourceFps,15),384],[Math.min(sourceFps,15),320],
      [Math.min(sourceFps,12),320],[Math.min(sourceFps,12),256],
      [Math.min(sourceFps,10),192],[Math.min(sourceFps,8),160],
      [Math.min(sourceFps,8),128],[Math.min(sourceFps,6),96],
      [Math.min(sourceFps,6),80],[Math.min(sourceFps,6),64],[Math.min(sourceFps,5),64],
      [Math.min(sourceFps,4),48],[Math.min(sourceFps,3),32]]
    :[[sourceFps,512],[sourceFps,448],[sourceFps,384],[sourceFps,320],
      [Math.min(sourceFps,15),384],[Math.min(sourceFps,12),320],
      [Math.min(sourceFps,10),256],[Math.min(sourceFps,8),192],[Math.min(sourceFps,6),160],
      [Math.min(sourceFps,6),128],[Math.min(sourceFps,6),96],[Math.min(sourceFps,5),64],
      [Math.min(sourceFps,4),48]]
  const seen=new Set<string>()
  return rates.filter(([fps,detail])=>{
    const key=fps+':'+detail
    if(seen.has(key))return false
    seen.add(key);return true
  }).map(([fps,detail])=>({fps,detail}))
}

function compactProfiles(sourceFps:number):StickerGeometry[]{
  const settings=[
    [15,192,320],[15,160,288],[15,144,256],
    [12,160,288],[12,144,256],[12,144,240],[12,144,224],[12,144,192],
    [12,128,192],[12,112,176],
    [10,96,160],[8,80,144],[6,64,128],[4,48,112],
  ]
  return settings.map(([fps,detail,pictureSize])=>({fps:Math.min(sourceFps,fps),detail,pictureSize}))
}

export function preferCompactSticker(profile:StickerProfile,sourceFps:number):StickerProfile{
  if(profile.pictureSize||profile.fps>=Math.min(sourceFps,12)&&profile.detail>=144)return profile
  return {fps:Math.min(sourceFps,12),detail:144,pictureSize:256,quality:28}
}

function sameGeometry(a:StickerGeometry,b:StickerGeometry):boolean{
  return a.fps===b.fps&&a.detail===b.detail&&a.pictureSize===b.pictureSize
}

// Use the measured size of the current profile to predict a better one.
// The conservative margin covers differences between the sample and the clip.
export function tuneStickerProfile(
  current:StickerProfile,sourceFps:number,longClip:boolean,estimatedBytes:number,budget:number
):StickerProfile{
  if(!Number.isFinite(estimatedBytes)||estimatedBytes<=0)
    return {...current,quality:Math.min(current.quality,36)}
  const profiles=current.pictureSize?compactProfiles(sourceFps):stickerProfiles(sourceFps,longClip)
  for(const profile of profiles){
    const pictureRatio=(profile.pictureSize??512)/(current.pictureSize??512)
    const predicted=estimatedBytes*(profile.detail/current.detail)**1.7*(profile.fps/current.fps)*pictureRatio
    const quality=Math.floor(current.quality*Math.pow(budget*0.91/Math.max(1,predicted),0.75))
    if(quality>=22||profile===profiles[profiles.length-1])
      return {...profile,quality:Math.max(5,Math.min(100,quality))}
  }
  return {...current,quality:Math.max(5,current.quality-1)}
}

export function lowerStickerProfile(
  current:StickerProfile,sourceFps:number,longClip:boolean,timedOut=false
):StickerProfile|undefined{
  const profiles=current.pictureSize?compactProfiles(sourceFps):stickerProfiles(sourceFps,longClip)
  const index=profiles.findIndex(profile=>sameGeometry(profile,current))
  const next=profiles.slice(Math.max(0,index+1)).find(p=>!timedOut||p.fps<current.fps)
  return next?{...next,quality:Math.min(36,current.quality)}:undefined
}

export function sameStickerProfile(a:StickerProfile,b:StickerProfile):boolean{
  return sameGeometry(a,b)&&Math.abs(a.quality-b.quality)<3
}

// Once quantization gets aggressive, balancing it with less spatial detail
// avoids spending more full encodes on almost identical file sizes.
export function nextOversizedProfile(
  current:StickerProfile,sourceFps:number,longClip:boolean,bytes:number,budget:number
):StickerProfile|undefined{
  if(current.quality>16){
    const tuned=tuneStickerProfile(current,sourceFps,longClip,bytes,budget)
    if(tuned.fps<=current.fps&&tuned.detail<=current.detail&&
      (tuned.pictureSize??512)<=(current.pictureSize??512)&&!sameStickerProfile(current,tuned))return tuned
    return {...current,quality:current.quality-4}
  }

  const ratio=budget/bytes
  const detail=ratio<0.9 ? current.detail*Math.sqrt(ratio) : current.detail
  const profiles=current.pictureSize?compactProfiles(sourceFps):stickerProfiles(sourceFps,longClip)
  const smaller=profiles.find(profile=>
    profile.fps<=current.fps&&profile.detail<=detail&&(profile.pictureSize??512)<=(current.pictureSize??512)&&
    (profile.detail<current.detail||profile.fps<current.fps||(profile.pictureSize??512)<(current.pictureSize??512)))
  if(smaller)return {...smaller,quality:Math.min(24,current.quality+6)}
  if(current.quality>1)return {...current,quality:Math.max(1,current.quality-4)}
}

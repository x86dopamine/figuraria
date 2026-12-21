export type StickerProfile={fps:number,detail:number,quality:number}

export function stickerProfiles(sourceFps:number,longClip:boolean):Array<{fps:number,detail:number}>{
  const rates=longClip
    ?[[sourceFps,512],[sourceFps,448],[sourceFps,384],[sourceFps,320],
      [Math.min(sourceFps,15),384],[Math.min(sourceFps,15),320],
      [Math.min(sourceFps,12),320],[Math.min(sourceFps,12),256],
      [Math.min(sourceFps,10),192],[Math.min(sourceFps,8),160],
      [Math.min(sourceFps,8),128],[Math.min(sourceFps,6),96]]
    :[[sourceFps,512],[sourceFps,448],[sourceFps,384],[sourceFps,320],
      [Math.min(sourceFps,15),384],[Math.min(sourceFps,12),320],
      [Math.min(sourceFps,10),256],[Math.min(sourceFps,8),192],[Math.min(sourceFps,6),160]]
  const seen=new Set<string>()
  return rates.filter(([fps,detail])=>{
    const key=fps+':'+detail
    if(seen.has(key))return false
    seen.add(key);return true
  }).map(([fps,detail])=>({fps,detail}))
}

// Use the measured size of the current profile to predict a better one.
// The conservative margin covers differences between the sample and the clip.
export function tuneStickerProfile(
  current:StickerProfile,sourceFps:number,longClip:boolean,estimatedBytes:number,budget:number
):StickerProfile{
  if(!Number.isFinite(estimatedBytes)||estimatedBytes<=0)
    return {...current,quality:Math.min(current.quality,36)}
  const profiles=stickerProfiles(sourceFps,longClip)
  for(const profile of profiles){
    const predicted=estimatedBytes*(profile.detail/current.detail)**1.7*(profile.fps/current.fps)
    const quality=Math.floor(current.quality*Math.pow(budget*0.91/Math.max(1,predicted),0.75))
    if(quality>=22||profile===profiles[profiles.length-1])
      return {...profile,quality:Math.max(5,Math.min(100,quality))}
  }
  return {...current,quality:Math.max(5,current.quality-1)}
}

export function lowerStickerProfile(
  current:StickerProfile,sourceFps:number,longClip:boolean,timedOut=false
):StickerProfile|undefined{
  const profiles=stickerProfiles(sourceFps,longClip)
  const index=profiles.findIndex(p=>p.fps===current.fps&&p.detail===current.detail)
  const next=profiles.slice(Math.max(0,index+1)).find(p=>!timedOut||p.fps<current.fps)
  return next?{...next,quality:Math.min(36,current.quality)}:undefined
}

export function sameStickerProfile(a:StickerProfile,b:StickerProfile):boolean{
  return a.fps===b.fps&&a.detail===b.detail&&Math.abs(a.quality-b.quality)<3
}

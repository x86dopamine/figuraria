export const mediaEffects={
  normal:{speed:1,audio:'anull'},
  squirrel:{speed:1,audio:'aresample=48000,asetrate=72000,aresample=48000,atempo=0.6666667'},
  distorted:{speed:1,audio:'volume=5,asoftclip=type=hard:threshold=0.25:output=2.8,alimiter=limit=0.85:level=false:latency=true'},
  deep:{speed:1,audio:'aresample=48000,asetrate=36000,aresample=48000,atempo=1.3333333'},
  speed_1_4:{speed:1.4,audio:'atempo=1.4'},
} as const
export type MediaEffect=keyof typeof mediaEffects
export function isMediaEffect(value:unknown):value is MediaEffect{return typeof value==='string'&&Object.hasOwn(mediaEffects,value)}

export const mediaLooks={
  normal:{filter:'',css:'none'},
  mono:{filter:'hue=s=0',css:'grayscale(1)'},
  vivid:{filter:'eq=saturation=1.35',css:'saturate(1.35)'},
  warm:{filter:'colorbalance=rs=0.06:bs=-0.04',css:'sepia(0.12) saturate(1.12)'},
} as const
export type MediaLook=keyof typeof mediaLooks
export function isMediaLook(value:unknown):value is MediaLook{return typeof value==='string'&&Object.hasOwn(mediaLooks,value)}

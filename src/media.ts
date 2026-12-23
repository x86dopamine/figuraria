import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import {isMediaEffect,mediaEffects,isMediaLook,mediaLooks,type MediaEffect,type MediaLook} from './effects.ts'

const execute = promisify(execFile)
const maxInput = 16 * 1024 * 1024
const maxPixels = 24_000_000
const maxSide = 12_000
const maxVideo = 8_000_000
const maxAudio = 1_000_000
export const animatedStickerMaxBytes = 900_000
export const soundStickerMaxBytes = animatedStickerMaxBytes
export const staticStickerMaxBytes = 100_000

export type AudioMode = 'silent' | 'separate' | 'video'
export type MediaOutput = { type: 'sticker' | 'audio' | 'video', mime: string, bytes: Buffer, duration?: number, qualityAdjusted?: boolean }
export type CropRegion={x:number,y:number,size:number}|{x:number,y:number,width:number,height:number}
type Stream = { codec_type: string, width?: number, height?: number, avg_frame_rate?:string, r_frame_rate?:string, disposition?: { attached_pic?: number } }
type Format = { demuxer: string, animated: boolean, duration?: number }
class MediaError extends Error {}

function isMediaTimeout(error:unknown):boolean{
  if(error instanceof MediaError)return error.message.includes('muito tempo')
  if(!error||typeof error!=='object')return false
  const failure=error as NodeJS.ErrnoException & {killed?:boolean,signal?:string}
  return failure.code==='ETIMEDOUT'||(failure.killed===true&&failure.signal==='SIGKILL')
}

function identify(bytes: Buffer, mime: string): Format {
  const label = mime.split(';')[0].trim().toLowerCase()
  const signature = (offset: number, size: number) => bytes.toString('latin1', offset, offset + size)
  switch (label) {
    case 'image/png':
      if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
        return { demuxer: 'png_pipe', animated: false }
      }
      break
    case 'image/jpeg':
      if (signature(0, 3) === '\xff\xd8\xff') return { demuxer: 'jpeg_pipe', animated: false }
      break
    case 'image/webp':
      if (signature(0, 4) === 'RIFF' && signature(8, 4) === 'WEBP') {
        if (signature(12, 4) === 'VP8X' && (bytes[20] & 2)) {
          throw new MediaError('Envie a animação em GIF ou vídeo.')
        }
        return { demuxer: 'webp_pipe', animated: false }
      }
      break
    case 'image/gif':
      if (['GIF89a', 'GIF87a'].includes(signature(0, 6))) return { demuxer: 'gif', animated: true }
      break
    case 'video/mp4':
    case 'video/quicktime':
    case 'video/3gpp':
    case 'video/3gpp2': {
      if (signature(4, 4) === 'ftyp') {
        // Browsers often label MOV and MP4 containers differently.
        // Both are validated and decoded with the same bounded MOV demuxer.
        return { demuxer: 'mov', animated: true }
      }
      if (['moov', 'mdat', 'wide'].includes(signature(4, 4))) {
        return { demuxer: 'mov', animated: true }
      }
      break
    }
    case 'video/webm':
      break
  }
  if(label.startsWith('video/')&&bytes.subarray(0,4).equals(Buffer.from('1a45dfa3','hex'))){
    // The EBML DocType length is a variable-length integer.
    const header=bytes.subarray(0,256),offset=header.indexOf(Buffer.from([0x42,0x82]))
    if(offset>=0&&offset+3<header.length){
      const lengthByte=header[offset+2]
      if((lengthByte&0x80)!==0){
        const length=lengthByte&0x7f
        if(length===4&&header.toString('ascii',offset+3,offset+7)==='webm')return {demuxer:'matroska',animated:true}
      }
    }
  }
  throw new MediaError('O formato do arquivo é incompatível com a mídia informada.')
}

async function run(binary: string, args: string[], deadline: number): Promise<string> {
  const timeout = Math.min(120_000, deadline - Date.now())
  if (timeout <= 0) throw new MediaError('Essa mídia levou muito tempo para converter. Envie um arquivo menor.')
  const { stdout } = await execute(binary, args, {
    encoding: 'utf8', timeout, killSignal: 'SIGKILL', maxBuffer: 256 * 1024, windowsHide: true,
  })
  return stdout
}

async function artifact(file: string, type: MediaOutput['type'], mime: string, limit: number): Promise<MediaOutput> {
  const { size } = await stat(file)
  if (size === 0 || size > limit) throw new MediaError('Não foi possível ajustar a mídia ao tamanho permitido.')
  return { type, mime, bytes: await readFile(file) }
}

// Preserve the full image by default; the editor can instead fill the square and crop its edges.
const contain = 'scale=512:512:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,setsar=1'
const cover = 'scale=512:512:force_original_aspect_ratio=increase:force_divisible_by=2,crop=512:512,setsar=1'

function cropFilter(crop:CropRegion,width:number,height:number,target=512,scaleFlags='lanczos',framing:'contain'|'cover'='contain'){
  if('size' in crop){
    const side=Math.max(2,Math.min(Math.min(width,height),Math.round(crop.size*Math.min(width,height))))
    const x=Math.max(0,Math.min(width-side,Math.round(crop.x*width)))
    const y=Math.max(0,Math.min(height-side,Math.round(crop.y*height)))
    return `crop=${side}:${side}:${x}:${y},scale=${target}:${target}:flags=${scaleFlags},setsar=1`
  }
  const w=Math.min(width,Math.max(2,Math.round(crop.width*width)))
  const h=Math.min(height,Math.max(2,Math.round(crop.height*height)))
  const x=Math.max(0,Math.min(width-w,Math.round(crop.x*width)))
  const y=Math.max(0,Math.min(height-h,Math.round(crop.y*height)))
  if(framing==='cover'){
    const side=Math.min(w,h)
    return `crop=${side}:${side}:${x+Math.floor((w-side)/2)}:${y+Math.floor((h-side)/2)}:exact=1,scale=${target}:${target}:flags=${scaleFlags},setsar=1`
  }
  const scale=target/Math.max(w,h)
  const sw=Math.max(2,Math.round(w*scale/2)*2),sh=Math.max(2,Math.round(h*scale/2)*2)
  return `crop=${w}:${h}:${x}:${y}:exact=1,scale=${sw}:${sh}:flags=${scaleFlags},setsar=1`
}

// libwebp folds identical frames into a still. Keep the animation container for
// WhatsApp by reusing that encoded frame twice with the source's display time.
function keepAnimation(bytes: Buffer, seconds: number, fullFrames=false): Buffer {
  const frameParts: Buffer[] = []
  const frames: Buffer[] = []
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const tag = bytes.toString('ascii', offset, offset + 4)
    const size = bytes.readUInt32LE(offset + 4)
    const end = offset + 8 + size + size % 2
    if (tag === 'ANMF') frames.push(bytes.subarray(offset + 8, offset + 8 + size))
    if (['ALPH', 'VP8 ', 'VP8L'].includes(tag)) frameParts.push(bytes.subarray(offset, end))
    offset = end
  }
  if (frames.length > 1 && !fullFrames) return bytes
  if (frames.length > 1) {
    // The non-optimizing encoder emits complete canvas frames. Replace the
    // canvas on each frame so transparent pixels cannot retain old edges.
    const result=Buffer.from(bytes)
    for(let offset=12;offset+8<=result.length;){
      const size=result.readUInt32LE(offset+4)
      if(result.toString('ascii',offset,offset+4)==='ANMF'&&size>=16&&
        result.readUIntLE(offset+8,3)===0&&result.readUIntLE(offset+11,3)===0&&
        result.readUIntLE(offset+14,3)===511&&result.readUIntLE(offset+17,3)===511)
        result[offset+23]=(result[offset+23]&~1)|2
      offset+=8+size+(size&1)
    }
    return result
  }
  if (!frames.length && !frameParts.length) throw new MediaError('O arquivo não gerou quadros para a figurinha.')
  function chunk(tag: string, data: Buffer): Buffer {
    const header = Buffer.alloc(8)
    header.write(tag)
    header.writeUInt32LE(data.length, 4)
    return Buffer.concat([header, data, Buffer.alloc(data.length % 2)])
  }
  const canvas = Buffer.alloc(10)
  canvas[0] = 0x12 // animation and alpha
  canvas.writeUIntLE(511, 4, 3)
  canvas.writeUIntLE(511, 7, 3)
  const frame = frames.length ? Buffer.from(frames[0]) : Buffer.concat([Buffer.alloc(16), ...frameParts])
  if (!frames.length) {
    frame.writeUIntLE(511, 6, 3)
    frame.writeUIntLE(511, 9, 3)
    frame[15] = 2 // replace the full canvas without blending
  }
  if(fullFrames&&frame.readUIntLE(0,3)===0&&frame.readUIntLE(3,3)===0&&
    frame.readUIntLE(6,3)===511&&frame.readUIntLE(9,3)===511)frame[15]=(frame[15]&~1)|2
  const duration = Math.max(200, Math.min(20000, Math.round(seconds * 1000) || 200))
  frame.writeUIntLE(Math.floor(duration / 2), 12, 3)
  const first = chunk('ANMF', frame)
  frame.writeUIntLE(Math.ceil(duration / 2), 12, 3)
  const second = chunk('ANMF', frame)
  return chunk('RIFF', Buffer.concat([Buffer.from('WEBP'), chunk('VP8X', canvas),
    chunk('ANIM', Buffer.alloc(6)), first, second]))
}

type SoundStickerChunk={fourcc:string,data:Buffer}
type SoundStickerMeta=Record<string,unknown>

function parseSoundStickerChunks(input:Buffer):SoundStickerChunk[]{
  if(!Buffer.isBuffer(input)||input.length<12||input.toString('ascii',0,4)!=='RIFF'||
    input.toString('ascii',8,12)!=='WEBP'||input.readUInt32LE(4)+8!==input.length)
    throw new MediaError('A figurinha sonora não é um WebP válido.')
  const chunks:SoundStickerChunk[]=[]
  const end=input.length
  for(let offset=12;offset+8<=end;){
    const fourcc=input.toString('ascii',offset,offset+4)
    const size=input.readUInt32LE(offset+4)
    const dataStart=offset+8,dataEnd=dataStart+size
    if(dataEnd>end)throw new MediaError('O WebP da figurinha sonora está incompleto.')
    chunks.push({fourcc,data:Buffer.from(input.subarray(dataStart,dataEnd))})
    offset=dataEnd+(size&1)
  }
  return chunks
}

function extractSoundStickerMeta(chunks:SoundStickerChunk[]):SoundStickerMeta{
  const exif=chunks.find(chunk=>chunk.fourcc==='EXIF')?.data
  if(!exif||exif.length<27)return {}
  try{
    if(exif[0]===0x4d&&exif[1]===0x4d&&exif.readUInt16BE(10)===0x5741){
      const length=exif.readUInt32BE(14),offset=exif.readUInt32BE(18)
      if(offset+length<=exif.length){
        const value=JSON.parse(exif.subarray(offset,offset+length).toString('utf8'))
        if(value&&typeof value==='object'&&!Array.isArray(value))return value as SoundStickerMeta
      }
    }
    const jsonStart=exif.indexOf(Buffer.from('{'))
    if(jsonStart>=0){
      const value=JSON.parse(exif.subarray(jsonStart).toString('utf8'))
      if(value&&typeof value==='object'&&!Array.isArray(value))return value as SoundStickerMeta
    }
  }catch{}
  return {}
}

function makeSoundStickerChunk(fourcc:string,data:Buffer):Buffer{
  const header=Buffer.alloc(8)
  header.write(fourcc,0,4,'ascii')
  header.writeUInt32LE(data.length,4)
  return Buffer.concat([header,data,Buffer.alloc(data.length&1)])
}

function makeSoundStickerExif(meta:SoundStickerMeta):Buffer{
  const json=Buffer.from(JSON.stringify(meta),'utf8')
  const tiff=Buffer.alloc(26)
  tiff[0]=0x4d;tiff[1]=0x4d;tiff[2]=0;tiff[3]=0x2a
  tiff.writeUInt32BE(8,4)
  tiff.writeUInt16BE(1,8);tiff.writeUInt16BE(0x5741,10);tiff.writeUInt16BE(7,12)
  tiff.writeUInt32BE(json.length,14);tiff.writeUInt32BE(26,18);tiff.writeUInt32BE(0,22)
  return Buffer.concat([tiff,json])
}

function withSoundHash(input:Buffer,audioHash:string,sourceMeta?:SoundStickerMeta):Buffer{
  const chunks=parseSoundStickerChunks(input)
  const original=sourceMeta||extractSoundStickerMeta(chunks)
  const meta:SoundStickerMeta={...original}
  const audioDigest=Buffer.from(audioHash,'base64')
  const idBytes=Buffer.from(createHash('sha256').update('figuraria:sound-sticker:').update(audioDigest).digest().subarray(0,16))
  idBytes[6]=(idBytes[6]&0x0f)|0x40
  idBytes[8]=(idBytes[8]&0x3f)|0x80
  const idHex=idBytes.toString('hex')
  if(typeof meta['sticker-pack-id']!=='string'||!meta['sticker-pack-id'])
    meta['sticker-pack-id']=[idHex.slice(0,8),idHex.slice(8,12),idHex.slice(12,16),idHex.slice(16,20),idHex.slice(20)].join('-')
  if(typeof meta['sticker-pack-name']!=='string')meta['sticker-pack-name']='👻 Figuraria ✨'
  if(typeof meta['sticker-pack-publisher']!=='string')meta['sticker-pack-publisher']='✨ produzida por 𝗚𝗵𝗼𝘀𝘁 𝗕𝗼𝘁 - 𝗙𝗶𝗴𝘂𝗿𝗮𝗿𝗶𝗮 👻💚'
  meta.emojis=['🔊','👻','✨']
  meta['sound-sha256']=audioHash

  const oldVp8x=chunks.find(chunk=>chunk.fourcc==='VP8X')
  const animated=chunks.some(chunk=>chunk.fourcc==='ANIM')&&chunks.some(chunk=>chunk.fourcc==='ANMF')
  let vp8x=oldVp8x?Buffer.from(oldVp8x.data):Buffer.alloc(10)
  if(vp8x.length<10)throw new MediaError('O WebP da figurinha tem um cabeçalho inválido.')
  if(!oldVp8x){
    vp8x.writeUIntLE(511,4,3)
    vp8x.writeUIntLE(511,7,3)
    if(chunks.some(chunk=>chunk.fourcc==='ALPH'))vp8x[0]|=0x10
  }
  vp8x[0]|=0x08
  if(animated)vp8x[0]|=0x02
  else vp8x[0]&=~0x02
  const xmp=chunks.filter(chunk=>chunk.fourcc==='XMP ')
  const rest=chunks.filter(chunk=>chunk.fourcc!=='VP8X'&&chunk.fourcc!=='EXIF'&&chunk.fourcc!=='XMP ')
  const body=Buffer.concat([
    makeSoundStickerChunk('VP8X',vp8x),
    ...rest.map(chunk=>makeSoundStickerChunk(chunk.fourcc,chunk.data)),
    makeSoundStickerChunk('EXIF',makeSoundStickerExif(meta)),
    ...xmp.map(chunk=>makeSoundStickerChunk(chunk.fourcc,chunk.data)),
  ])
  const header=Buffer.alloc(12)
  header.write('RIFF',0,4,'ascii')
  header.writeUInt32LE(4+body.length,4)
  header.write('WEBP',8,4,'ascii')
  return Buffer.concat([header,body])
}

// Bind the exact uploaded Opus file to the WebP, including older saved orders.
// This only rewrites metadata and leaves every encoded animation frame intact.
export function bindStickerAudio(sticker:Buffer,audio:Buffer):Buffer{
  if(!Buffer.isBuffer(audio)||audio.length<32||audio.length>maxAudio||
    audio.toString('ascii',0,4)!=='OggS'||!audio.includes(Buffer.from('OpusHead')))
    throw new MediaError('O áudio da figurinha não é um arquivo Opus/Ogg válido.')
  const meta=extractSoundStickerMeta(parseSoundStickerChunks(sticker))
  const hash=createHash('sha256').update(audio).digest('base64')
  return meta['sound-sha256']===hash?sticker:withSoundHash(sticker,hash,meta)
}

export function prepareStickerAttribution(input:Buffer):Buffer{
  if(!Buffer.isBuffer(input)||!input.length||input.length>16*1024*1024)
    throw new MediaError('A figurinha para atribuição está vazia ou excede 16 MiB.')
  const chunks=parseSoundStickerChunks(input)
  const meta=extractSoundStickerMeta(chunks)
  const packIdBytes=createHash('sha256').update('figuraria:ghost-bot-sticker-pack:v1').digest().subarray(0,16)
  packIdBytes[6]=(packIdBytes[6]&0x0f)|0x50
  packIdBytes[8]=(packIdBytes[8]&0x3f)|0x80
  const id=packIdBytes.toString('hex')
  meta['sticker-pack-id']=[id.slice(0,8),id.slice(8,12),id.slice(12,16),id.slice(16,20),id.slice(20)].join('-')
  meta['sticker-pack-name']='👻 Figuraria ✨'
  meta['sticker-pack-publisher']='✨ produzida por 𝗚𝗵𝗼𝘀𝘁 𝗕𝗼𝘁 - 𝗙𝗶𝗴𝘂𝗿𝗮𝗿𝗶𝗮 👻💚'
  meta.emojis=['👻','✨']
  const oldVp8x=chunks.find(chunk=>chunk.fourcc==='VP8X')
  const animated=chunks.some(chunk=>chunk.fourcc==='ANIM')&&chunks.some(chunk=>chunk.fourcc==='ANMF')
  let vp8x=oldVp8x?Buffer.from(oldVp8x.data):Buffer.alloc(10)
  if(vp8x.length<10)throw new MediaError('O WebP da figurinha tem um cabeçalho inválido.')
  if(!oldVp8x){
    vp8x.writeUIntLE(511,4,3)
    vp8x.writeUIntLE(511,7,3)
    if(chunks.some(chunk=>chunk.fourcc==='ALPH'))vp8x[0]|=0x10
  }
  vp8x[0]|=0x08
  if(animated)vp8x[0]|=0x02
  else vp8x[0]&=~0x02
  const xmp=chunks.filter(chunk=>chunk.fourcc==='XMP ')
  const rest=chunks.filter(chunk=>chunk.fourcc!=='VP8X'&&chunk.fourcc!=='EXIF'&&chunk.fourcc!=='XMP ')
  const body=Buffer.concat([
    makeSoundStickerChunk('VP8X',vp8x),
    ...rest.map(chunk=>makeSoundStickerChunk(chunk.fourcc,chunk.data)),
    makeSoundStickerChunk('EXIF',makeSoundStickerExif(meta)),
    ...xmp.map(chunk=>makeSoundStickerChunk(chunk.fourcc,chunk.data)),
  ])
  const header=Buffer.alloc(12)
  header.write('RIFF',0,4,'ascii')
  header.writeUInt32LE(4+body.length,4)
  header.write('WEBP',8,4,'ascii')
  return Buffer.concat([header,body])
}

function isIndependentSoundFrame(data:Buffer):boolean{
  return data.length>=16&&data.readUIntLE(0,6)===0&&data.readUIntLE(6,3)===511&&
    data.readUIntLE(9,3)===511&&(data[15]&3)===2
}

// Holding an identical full frame longer saves bytes without making any
// displayed pixels or their timing depend on the previous scene.
function mergeIdenticalSoundFrames(input:Buffer):Buffer{
  const chunks=parseSoundStickerChunks(input)
  const frames=chunks.filter(chunk=>chunk.fourcc==='ANMF')
  if(frames.length<2||!frames.every(({data})=>isIndependentSoundFrame(data)))
    throw new MediaError('A figurinha com som não gerou quadros completos.')
  const merged:Buffer[]=[]
  for(const {data} of frames){
    const previous=merged.at(-1)
    if(previous&&previous.subarray(16).equals(data.subarray(16))){
      previous.writeUIntLE(previous.readUIntLE(12,3)+data.readUIntLE(12,3),12,3)
    }else merged.push(data)
  }
  if(merged.length===frames.length)return input
  if(merged.length===1){
    const final=Buffer.from(merged[0])
    const duration=final.readUIntLE(12,3)
    const firstDuration=Math.floor(duration/2)
    merged[0].writeUIntLE(firstDuration,12,3)
    final.writeUIntLE(duration-firstDuration,12,3)
    merged.push(final)
  }
  const parts:Buffer[]=[Buffer.from('WEBP')]
  let frameIndex=0
  for(const chunk of chunks){
    const data=chunk.fourcc==='ANMF'?merged[frameIndex++]:chunk.data
    if(data)parts.push(makeSoundStickerChunk(chunk.fourcc,data))
  }
  return makeSoundStickerChunk('RIFF',Buffer.concat(parts))
}

// Previously saved sound stickers may have complete, independent frames.
// Keep those frames sharp and preserve the timeline when dropping some.
function fitIndependentSoundFrames(input:Buffer,limit:number,minFps=4):Buffer|undefined{
  const chunks=parseSoundStickerChunks(input)
  const frames=chunks.filter(chunk=>chunk.fourcc==='ANMF')
  if(frames.length<3||!frames.every(({data})=>isIndependentSoundFrame(data)))return
  const elapsed=[0]
  const frameSizes=frames.map(({data})=>{
    elapsed.push(elapsed.at(-1)!+data.readUIntLE(12,3))
    return 8+data.length+(data.length&1)
  })
  const metadataSize=input.length-frameSizes.reduce((sum,size)=>sum+size,0)
  const minFrames=Math.max(2,Math.ceil(elapsed.at(-1)!/1000*minFps))
  const last=frames.length-1
  const cheapest=frameSizes.slice(1,-1).sort((x,y)=>x-y)
  let optimisticSize=metadataSize+frameSizes[0]+frameSizes[last]
  let maxFrames=2
  for(const bytes of cheapest){
    if(optimisticSize+bytes>limit)break
    optimisticSize+=bytes
    maxFrames++
  }

  // Test larger counts first and keep both ends of the animation. Varying
  // the rounding tests different even cadences without favouring cheap scenes.
  for(let count=Math.min(last,maxFrames);count>=minFrames;count--){
    for(const phase of [0.5,0,0.999]){
      const indices=Array.from({length:count},(_,i)=>Math.floor(i*last/(count-1)+phase))
      const size=indices.reduce((sum,index)=>sum+frameSizes[index],metadataSize)
      if(size>limit)continue
      const kept=new Map(indices.map((index,i)=>{
        const data=Buffer.from(frames[index].data)
        const next=indices[i+1]??frames.length
        data.writeUIntLE(elapsed[next]-elapsed[index],12,3)
        return [index,data]
      }))
      let frameIndex=0
      const parts:Buffer[]=[Buffer.from('WEBP')]
      for(const chunk of chunks){
        const data=chunk.fourcc==='ANMF'?kept.get(frameIndex++):chunk.data
        if(data)parts.push(makeSoundStickerChunk(chunk.fourcc,data))
      }
      return makeSoundStickerChunk('RIFF',Buffer.concat(parts))
    }
  }
}

export function checkStickerDeliverySize(bytes:Buffer,hasAudio=false){
  const animated=bytes.includes(Buffer.from('ANMF'))
  const max=animated?(hasAudio?soundStickerMaxBytes:animatedStickerMaxBytes):staticStickerMaxBytes
  if(bytes.length>max)throw new MediaError(`A figurinha ultrapassa o limite de ${max/1000} KB. Gere novamente com um trecho menor.`)
}

export async function prepareSoundStickerImage(
  input:Buffer,audio:Buffer,duration:number,maxAnimatedBytes=soundStickerMaxBytes,
):Promise<{bytes:Buffer,compressed:boolean,metadataRepaired:boolean}>{
  if(!Buffer.isBuffer(input)||!input.length||input.length>16*1024*1024)
    throw new MediaError('A imagem da figurinha sonora excede 16 MiB.')
  if(!Buffer.isBuffer(audio)||!audio.length||audio.length>1_000_000)
    throw new MediaError('O áudio original da figurinha sonora é inválido ou excede 1 MB.')
  const sourceChunks=parseSoundStickerChunks(input)
  const sourceMeta=extractSoundStickerMeta(sourceChunks)
  const audioHash=createHash('sha256').update(audio).digest('base64')
  const metadataRepaired=sourceMeta['sound-sha256']!==audioHash
  let candidate=metadataRepaired?withSoundHash(input,audioHash,sourceMeta):input
  const animated=sourceChunks.some(chunk=>chunk.fourcc==='ANIM')&&sourceChunks.some(chunk=>chunk.fourcc==='ANMF')
  const limit=animated?maxAnimatedBytes:Math.min(staticStickerMaxBytes,maxAnimatedBytes)
  if(candidate.length<=limit)
    return {bytes:candidate,compressed:false,metadataRepaired}
  const thinned=animated?fitIndependentSoundFrames(candidate,limit):undefined
  if(thinned)return {bytes:thinned,compressed:true,metadataRepaired}
  const directory=await mkdtemp(join(tmpdir(),'wa-sound-sticker-'))
  try{
    const source=join(directory,'source.webp')
    await writeFile(source,input)
    const deadline=Date.now()+60_000
    const ffmpeg=process.env.FFMPEG_PATH||'ffmpeg'
    const durationSeconds=Math.max(1,Math.min(20,Number(duration)||10))
    const settings=animated
      ?[[15,60,512],[12,48,512],[10,35,512],[8,25,384],[6,18,320]]
      :[[1,55,512],[1,35,384],[1,20,256]]
    for(let index=0;index<settings.length;index++){
      const [fps,quality,detail]=settings[index]
      const output=join(directory,'candidate-'+index+'.webp')
      const filter=(animated?'fps='+fps+':round=up,':'')+
        'scale='+detail+':'+detail+':flags=area,scale=512:512:flags=bilinear,format=yuva420p'
      await run(ffmpeg,['-nostdin','-y','-v','error','-filter_threads','1','-xerror',
        '-protocol_whitelist','file','-i',source,'-map','0:v:0','-an','-sn','-dn',
        '-t',String(durationSeconds),'-vf',filter,'-c:v',animated?'libwebp_anim':'libwebp',
        '-threads','1','-quality',String(quality),'-compression_level','4',
        ...(animated?['-loop','0']:['-frames:v','1']),'-f','webp',output],deadline)
      const encoded=await readFile(output)
      const withMetadata=withSoundHash(encoded,audioHash,sourceMeta)
      if(withMetadata.length<=limit)
        return {bytes:withMetadata,compressed:true,metadataRepaired:true}
    }
    throw new MediaError(`Não foi possível reduzir a animação abaixo de ${maxAnimatedBytes/1000} KB mantendo o áudio original.`)
  }catch(error){
    if(error instanceof MediaError)throw error
    if((error as NodeJS.ErrnoException).code==='ENOENT')
      throw new MediaError('FFmpeg não está disponível para ajustar a animação ao iPhone.')
    throw new MediaError('Não foi possível preparar uma versão compatível da figurinha para iPhone.')
  }finally{
    await rm(directory,{recursive:true,force:true,maxRetries:2,retryDelay:80})
  }
}

export async function normalizeStickerAudio(input:Buffer):Promise<{bytes:Buffer,duration:number}>{
  if(!Buffer.isBuffer(input)||!input.length||input.length>16*1024*1024)
    throw new MediaError('O áudio de origem excede 16 MiB.')
  const directory=await mkdtemp(join(tmpdir(),'wa-sticker-audio-'))
  try{
    const source=join(directory,'source.media')
    const stereo=join(directory,'stereo.ogg')
    const output=join(directory,'sticker.ogg')
    await writeFile(source,input)
    const deadline=Date.now()+30_000
    const ffmpeg=process.env.FFMPEG_PATH||'ffmpeg'
    const inputArgs=['-nostdin','-y','-v','error','-filter_threads','1','-xerror',
      '-protocol_whitelist','file','-i',source,'-map','0:a:0','-vn','-sn','-dn','-t','9.9',
      '-map_metadata','-1','-map_chapters','-1']
    await run(ffmpeg,[...inputArgs,'-ac','2','-ar','48000','-c:a','libopus','-b:a','64k',
      '-application','audio','-f','ogg',stereo],deadline)
    await run(ffmpeg,['-nostdin','-y','-v','error','-filter_threads','1','-xerror',
      '-protocol_whitelist','file','-i',stereo,'-map','0:a:0','-vn','-sn','-dn','-t','9.9',
      '-map_metadata','-1','-map_chapters','-1','-ac','1','-ar','48000','-c:a','libopus',
      '-b:a','32k','-application','audio','-f','ogg',output],deadline)
    const bytes=await readFile(output)
    if(!bytes.length||bytes.length>maxAudio||bytes.toString('ascii',0,4)!=='OggS'||
      !bytes.includes(Buffer.from('OpusHead')))
      throw new MediaError('O áudio não pôde ser convertido para Opus/Ogg válido.')
    const json=await run(process.env.FFPROBE_PATH||'ffprobe',[
      '-v','error','-protocol_whitelist','file','-i',output,
      '-show_entries','format=duration:stream=codec_name,sample_rate,channels','-of','json'
    ],deadline)
    const metadata=JSON.parse(json) as {format?:{duration?:string},streams?:Array<{codec_name?:string,sample_rate?:string,channels?:number}>}
    const stream=metadata.streams?.find(item=>item.codec_name==='opus')
    const seconds=Number(metadata.format?.duration)
    if(!stream||Number(stream.sample_rate)!==48_000||Number(stream.channels)!==1||
      !Number.isFinite(seconds)||seconds<=0||seconds>10.1)
      throw new MediaError('O áudio convertido não atende ao formato de figurinha do WhatsApp.')
    return {bytes,duration:Math.max(1,Math.min(10,Math.ceil(seconds)))}
  }catch(error){
    if(error instanceof MediaError)throw error
    if((error as NodeJS.ErrnoException).code==='ENOENT')
      throw new MediaError('FFmpeg/FFprobe não está disponível para normalizar o áudio.')
    throw new MediaError('Não foi possível normalizar o áudio para Opus/Ogg.')
  }finally{
    await rm(directory,{recursive:true,force:true,maxRetries:2,retryDelay:80})
  }
}

let conversionTail:Promise<void>=Promise.resolve()

export async function convertMedia(...args:Parameters<typeof convertMediaImpl>):Promise<MediaOutput[]>{
  const previous=conversionTail
  let release!:()=>void
  conversionTail=new Promise<void>(resolve=>{release=resolve})
  args[8]?.onProgress?.('Aguardando o conversor ficar disponível.')
  const queuedAt=Date.now()
  await previous
  // Queueing time must not consume the encoder's processing budget.
  if(args[8]?.quick&&args[8].deadlineAt){
    args[8]={...args[8],deadlineAt:args[8].deadlineAt+Date.now()-queuedAt}
  }
  try{return await convertMediaImpl(...args)}finally{release()}
}

async function convertMediaImpl(
  input: Buffer, mime: string, audioMode: AudioMode, stickerMode: 'source' | 'static' = 'source',
  framing: 'contain' | 'cover' = 'contain',
  externalAudio?: { bytes: Buffer, mime: string }, startSeconds = 0, durationSeconds = 10,
  options:{effect?:MediaEffect,look?:MediaLook,preview?:boolean,requireAudio?:boolean,maxDurationSeconds?:number,crop?:CropRegion,fast?:boolean,quick?:boolean,singleLongSound?:boolean,deadlineAt?:number,onProgress?:(stage:string)=>void}={},
): Promise<MediaOutput[]> {
  if (!Buffer.isBuffer(input) || !input.length || input.length > maxInput) {
    throw new MediaError('Envie um arquivo de mídia de até 16 MiB.')
  }
  const format = identify(input, mime)
  const effect=options.effect??'normal'
  if(!isMediaEffect(effect))throw new MediaError('Escolha um efeito de vídeo válido.')
  const modifier=mediaEffects[effect]
  const look=options.look??'normal'
  if(!isMediaLook(look))throw new MediaError('Escolha uma aparência válida.')
  const lookFilter=mediaLooks[look].filter
  const quickProfile=options.quick===true
  const singleLongSound = options.singleLongSound === true && audioMode === 'separate' && !externalAudio
  const deadline = options.deadlineAt ?? Date.now() + (singleLongSound ? 180_000 : 90_000)
  let directory: string | undefined
  try {
    directory = await mkdtemp(join(tmpdir(), 'wa-media-'))
    const source = join(directory, 'input')
    await writeFile(source, input)
    const clipStart = Math.max(0, Math.min(3600, Number(startSeconds) || 0))
    const clipDuration = Math.max(1, Math.min(Math.max(1,Math.min(20,options.maxDurationSeconds??10)), Number(durationSeconds) || 10))
    const probeOptions = ['-v', 'error', '-max_alloc', '134217728', '-protocol_whitelist', 'file',
      '-probesize', '4194304', '-analyzeduration', '3000000', '-threads', '1', '-max_pixels', String(maxPixels),
      '-f', format.demuxer, '-i', source]
    const inputOptions = ['-v', 'error', '-max_alloc', '134217728', '-protocol_whitelist', 'file',
      '-probesize', '4194304', '-analyzeduration', '3000000', '-threads', quickProfile?'2':'1', '-max_pixels', String(maxPixels),
      '-ss', String(clipStart), '-f', format.demuxer, '-i', source]
    const json = await run(process.env.FFPROBE_PATH || 'ffprobe', [
      ...probeOptions, '-show_entries', 'format=duration:stream=codec_type,width,height,avg_frame_rate,r_frame_rate:stream_disposition=attached_pic',
      '-of', 'json',
    ], deadline)
    const metadata = JSON.parse(json) as { streams: Stream[], format?: { duration?: string } }
    const streams = metadata.streams as Stream[]
    const sourceDuration = Number(metadata.format?.duration)
    if(format.animated&&Number.isFinite(sourceDuration)&&clipStart>=sourceDuration)
      throw new MediaError('O início do trecho precisa ficar dentro do vídeo.')
    const outputDuration = Number.isFinite(sourceDuration) && sourceDuration > 0
      ? Math.max(0.2, Math.min(clipDuration, sourceDuration - clipStart))
      : clipDuration
    const renderedDuration=outputDuration/modifier.speed
    const index = streams.findIndex(s => s.codec_type === 'video' && !s.disposition?.attached_pic)
    const { width, height } = streams[index] || {}
    const parseFrameRate=(value?:string)=>{
      const [numerator,denominator]=String(value||'').split('/').map(Number)
      const rate=denominator?numerator/denominator:numerator
      return Number.isFinite(rate)&&rate>0&&rate<=120?rate:0
    }
    const sourceFrameRate=parseFrameRate(streams[index]?.avg_frame_rate)||parseFrameRate(streams[index]?.r_frame_rate)
    const targetFrameRate=Math.max(1,Math.min(30,(sourceFrameRate||30)*modifier.speed))
    const frameRateFor=(cap:number)=>Math.max(1,Math.floor(Math.min(sourceFrameRate||cap,cap)))
    if (!width || !height || width > maxSide || height > maxSide || width * height > maxPixels) {
      throw new MediaError('O arquivo precisa ter uma imagem ou vídeo com dimensões válidas.')
    }
    const crop=options.crop
    if(crop){
      const dimensions='size' in crop?[crop.size]:[crop.width,crop.height]
      if(!Number.isFinite(crop.x)||!Number.isFinite(crop.y)||crop.x<0||crop.x>1||crop.y<0||crop.y>1||
        dimensions.some(value=>!Number.isFinite(value)||value<('size' in crop?0.05:0.001)||value>1)||
        (!('size' in crop)&&(crop.x+crop.width>1.000001||crop.y+crop.height>1.000001))){
        throw new MediaError('Ajuste o recorte antes de criar a figurinha.')
      }
    }
    let audioInput: string[] = []
    if (externalAudio) {
      if (!Buffer.isBuffer(externalAudio.bytes) || !externalAudio.bytes.length || externalAudio.bytes.length > maxInput ||
        !externalAudio.mime.startsWith('audio/')) throw new MediaError('Escolha um arquivo de áudio compatível de até 16 MB.')
      const audioExtension: Record<string,string> = {
        'audio/aac':'aac','audio/flac':'flac','audio/mp4':'m4a','audio/m4a':'m4a','audio/x-m4a':'m4a',
        'audio/mpeg':'mp3','audio/mp3':'mp3','audio/ogg':'ogg','audio/opus':'ogg','audio/wav':'wav',
        'audio/x-wav':'wav','audio/webm':'webm','audio/3gpp':'3gp','audio/amr':'amr',
      }
      const audioSource = join(directory, 'chosen-audio.'+(audioExtension[externalAudio.mime]||'audio'))
      await writeFile(audioSource, externalAudio.bytes)
      audioInput = ['-protocol_whitelist', 'file', '-i', audioSource]
    }
    const hasAudio = Boolean(externalAudio) || streams.some(s => s.codec_type === 'audio')
    if(options.requireAudio&&!hasAudio)
      throw new MediaError('Não encontramos som no vídeo. Escolha uma faixa de áudio para continuar.')
    const audioMap = externalAudio ? ['-map', '1:a:0'] : ['-map', '0:a:0']
    const encode = (args: string[], attemptDeadline=deadline,seekStart=clipStart,clipLength=renderedDuration) => run(process.env.FFMPEG_PATH || 'ffmpeg', [
      '-nostdin', '-y', '-filter_threads', quickProfile?'2':'1', '-xerror', ...inputOptions.map((value,index)=>inputOptions[index-1]==='-ss'?String(seekStart):value), ...audioInput,
      '-t', String(clipLength), '-map_metadata', '-1', '-map_chapters', '-1', '-sn', '-dn', ...args,
    ], attemptDeadline)
    const frameFit = crop?cropFilter(crop,width,height,512,'lanczos',framing):framing === 'cover' ? cover : contain
    const previewFrameFit=frameFit+(lookFilter?','+lookFilter:'')+(crop&&!('size' in crop)?',format=bgra,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black':'')
    const timing=modifier.speed===1?'':`setpts=(PTS-STARTPTS)/${modifier.speed},`
    const audioFilter=modifier.audio+',aresample=48000:async=1:first_pts=0,apad'

    if(options.preview&&(!format.animated||stickerMode==='static'))throw new MediaError('Escolha um vídeo animado para reproduzir o trecho.')
    if(options.preview&&audioMode!=='silent'&&!hasAudio)throw new MediaError('Não encontramos som no vídeo. Escolha uma faixa de áudio para continuar.')
    if (format.animated && (options.preview || (hasAudio && audioMode === 'video' && stickerMode === 'source'))) {
      const file = join(directory, 'video.mp4')
      const includeAudio=hasAudio&&audioMode!=='silent'
      const videoSettings:Array<[number,number,string]>=quickProfile
        ?[[frameRateFor(18),28,'ultrafast'],[frameRateFor(12),31,'ultrafast']]
        :[[frameRateFor(25),24,'veryfast'],[frameRateFor(20),27,'superfast'],[frameRateFor(15),30,'ultrafast']]
      let videoOutput:MediaOutput|undefined
      let videoTimedOut=false
      for(const [fps,crf,preset] of videoSettings){
        try{
          await encode(['-map', '0:' + index, ...(includeAudio?audioMap:['-an']), '-vf', timing+'fps='+fps+',' + previewFrameFit, '-c:v', 'libx264',
            '-threads', '2', '-preset', preset, '-profile:v', 'baseline', '-bf', '0',
            '-pix_fmt', 'yuv420p', '-crf', String(crf), '-maxrate', '1800k',
            '-bufsize', '3600k', ...(includeAudio?['-c:a','aac','-ac','1','-ar','48000','-b:a','64k','-af',audioFilter]:[]),
            '-movflags', '+faststart', '-fs', String(maxVideo), file])
          videoOutput=await artifact(file,'video','video/mp4',maxVideo)
          break
        }catch(error){
          if(isMediaTimeout(error)){videoTimedOut=true;continue}
          if(error instanceof MediaError&&error.message.includes('tamanho permitido'))continue
          throw error
        }
      }
      if(videoOutput)return [videoOutput]
      if(videoTimedOut)throw new MediaError('A conversão do vídeo demorou mais do que o servidor permite. Tente um trecho menor.')
      throw new MediaError('Não foi possível ajustar o vídeo. Tente um trecho menor.')
    }

    const file = join(directory, 'sticker.webp')
    const animatedSticker = format.animated && stickerMode === 'source'
    const hasSoundOutput=hasAudio&&audioMode==='separate'
    const limit = animatedSticker ? (hasSoundOutput?soundStickerMaxBytes:animatedStickerMaxBytes) : staticStickerMaxBytes
    const rate=(cap:number)=>Math.max(1,Math.min(targetFrameRate,cap))
    const stickerFilter = (fps: number, detail: number, clean=false) => {
      const scaleFlags=quickProfile&&detail<512&&!clean?'bilinear':'lanczos'
      const fastFrameFit=animatedSticker
        ? crop?cropFilter(crop,width,height,detail,scaleFlags,framing)
          : framing==='cover'
            ? `scale=${detail}:${detail}:force_original_aspect_ratio=increase:force_divisible_by=2:flags=${scaleFlags},crop=${detail}:${detail},setsar=1`
            : `scale=${detail}:${detail}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=${scaleFlags},setsar=1`
        : frameFit
      // Resize the picture before adding transparent margins. Scaling across
      // transparent black can introduce thin dark edges in the animation.
      // WebP's lossy color plane uses 2x2 chroma blocks. Keep the image
      // edges and transparent margins on block boundaries throughout scaling.
      const upscaleFlags=clean&&detail<=224?'bilinear':scaleFlags
      const upscale=detail<512&&animatedSticker?`,scale=2*ceil(iw*256/${detail}):2*ceil(ih*256/${detail}):flags=${upscaleFlags}`
        :detail<512?`,scale=2*ceil(iw*${detail}/1024):2*ceil(ih*${detail}/1024):flags=area,scale=2*ceil(iw*256/${detail}):2*ceil(ih*256/${detail}):flags=lanczos`:''
      return (animatedSticker ? timing+'fps=' + fps + ':round=near:eof_action=pass,' : '') + fastFrameFit + (lookFilter?','+lookFilter:'') +
        (clean?(detail<=320?',hqdn3d=3:2.3:0.001:0.001':',hqdn3d=1.4:1.0:0.001:0.001'):'') +
        (animatedSticker?'':',format=bgra') + upscale +
        `,format=bgra,pad=512:512:2*floor((ow-iw)/4):2*floor((oh-ih)/4):color=black@0`
    }
    const audioFile = join(directory, 'audio.ogg')
    const encodeAudio = async (seekStart: number, duration: number): Promise<MediaOutput> => {
      await encode([...audioMap, '-vn', '-c:a', 'libopus', '-ac', '1', '-ar', '48000',
        '-af', audioFilter, '-avoid_negative_ts', 'make_zero', '-b:a', '40k', '-fs', String(maxAudio), audioFile], deadline, seekStart, duration)
      return { ...(await artifact(audioFile, 'audio', 'audio/ogg', maxAudio)), duration }
    }
    if(animatedSticker){
      const audio=hasSoundOutput?await encodeAudio(clipStart,renderedDuration):undefined
      const fullFrames=Boolean(audio)||renderedDuration<=2
      // Reserve more of the byte budget for motion on heavy clips while
      // keeping the 512px canvas and reducing the detail of each frame.
      const profiles=[
        [30,512,58],[27,512,53],[24,480,49],[22,448,46],[20,416,42],
        [18,384,39],[16,352,36],[15,320,33],[14,288,31],[13,256,28],
        [12,224,25],[11,192,23],[10,176,21],[9,160,19],[8,136,15],
        [7,128,15],[6,112,13],[4,96,11],[3,80,9],
      ].map(([fps,detail,quality])=>({fps:rate(fps),detail,quality}))
      const lastProfile=profiles.length-1
      const sampleFile=join(directory,'sticker-sample.webp')
      let compression=fullFrames?2:3
      const encodeAnimation=async(target:string,profile:number,seek:number,seconds:number,until:number,
        quality=profiles[profile].quality)=>{
        const {fps,detail}=profiles[profile]
        await encode(['-map','0:'+index,'-an','-vf',stickerFilter(fps,detail,fullFrames&&detail<512),
          '-c:v',fullFrames?'libwebp':'libwebp_anim','-threads','1','-quality',String(quality),
          '-compression_level',String(compression),'-loop','0',target],until,seek,seconds)
      }
      const encodeCandidate=async(profile:number,until:number,quality=profiles[profile].quality)=>{
        await encodeAnimation(file,profile,clipStart,renderedDuration,until,quality)
        const animation=keepAnimation(await readFile(file),renderedDuration,fullFrames)
        const picture=prepareStickerAttribution(fullFrames?mergeIdenticalSoundFrames(animation):animation)
        return audio?bindStickerAudio(picture,audio.bytes):picture
      }
      const estimateSize=(bytes:number,from:number,to:number)=>{
        const source=profiles[from],target=profiles[to]
        return bytes*(target.fps/source.fps)*(target.detail/source.detail)**1.2*(target.quality/source.quality)**0.65
      }

      let profile=0
      let timedOut=false
      if(renderedDuration>2){
        options.onProgress?.('Analisando o movimento e os detalhes do vídeo.')
        const sampleDeadline=Math.min(deadline-8_000,Date.now()+6_000)
        const samples:number[]=[]
        const fractions=renderedDuration>=5?[0.14,0.50,0.80]:[0.25,0.65]
        for(const fraction of fractions){
          if(sampleDeadline-Date.now()<750)break
          try{
            await encodeAnimation(sampleFile,0,clipStart+outputDuration*fraction,0.45,sampleDeadline)
            const bytes=await readFile(sampleFile)
            const animation=fullFrames?mergeIdenticalSoundFrames(keepAnimation(bytes,0.45,true)):bytes
            const frames=parseSoundStickerChunks(animation).filter(chunk=>chunk.fourcc==='ANMF')
            if(frames.length<2){
              samples.push(animation.length)
              continue
            }
            const first=8+frames[0].data.length+(frames[0].data.length&1)
            // The first frame fills the canvas. Extrapolate subsequent
            // frames separately so quiet scenes don't skew the estimate.
            const delta=(animation.length-first)/(frames.length-1)
            samples.push(first+delta*(frames.length-1)*renderedDuration/0.45)
          }catch(error){
            if(!isMediaTimeout(error))throw error
            timedOut=true
          }
        }
        if(samples.length){
          const mean=samples.reduce((sum,size)=>sum+size,0)/samples.length
          const estimate=Math.max(mean,0.8*Math.max(...samples))
          while(profile<lastProfile&&estimateSize(estimate,0,profile)>limit*0.98)profile++
        }else{
          profile=renderedDuration>10?9:6
        }
      }

      let best:{bytes:Buffer;profile:number;quality:number}|undefined
      let largestMiss=-1
      const maxAttempts=6
      let retriedCadence=false
      for(let attempt=0;attempt<maxAttempts&&deadline-Date.now()>500;attempt++){
        const started=Date.now()
        const {fps,detail,quality}=profiles[profile]
        options.onProgress?.(attempt?'Ajustando nitidez e fluidez ao tamanho permitido.':'Codificando a figurinha.')
        try{
          const attemptMs=Math.min(40_000,Math.max(8_000,renderedDuration*2_800))
          const bytes=await encodeCandidate(profile,Math.min(deadline,started+attemptMs))
          console.info('[mídia] Perfil equilibrado',{attempt:attempt+1,fps,detail,quality,bytes:bytes.length,duration:renderedDuration})
          if(bytes.length<=limit){
            if(!best||profile<best.profile)best={bytes,profile,quality}
            const first=largestMiss+1
            if(profile===first || deadline-Date.now()<(Date.now()-started)*1.5+1_000)break
            // Step back toward the original settings while keeping the
            // best measured result available if the next encode is too big.
            let next=profile-1
            while(next>first&&estimateSize(bytes.length,profile,next-1)<=limit*0.99)next--
            profile=next
            continue
          }
          // For a close miss, lower quantizer quality slightly and encode at
          // the same constant cadence. Dropping isolated frames produces
          // long holds even when the average FPS stays almost the same.
          if(!retriedCadence&&attempt<maxAttempts-1&&bytes.length<=limit*1.12&&
            deadline-Date.now()>(Date.now()-started)*1.5+1_000){
            retriedCadence=true
            const refinedQuality=Math.max(8,Math.round(quality*(limit*0.965/bytes.length)**2*4)/4)
            const revised=await encodeCandidate(profile,Math.min(deadline,Date.now()+attemptMs),refinedQuality)
            console.info('[mídia] Ajuste sem retirar quadros',{fps,quality:refinedQuality,bytes:revised.length})
            if(revised.length<=limit){
              best={bytes:revised,profile,quality:refinedQuality}
              break
            }
          }
          largestMiss=Math.max(largestMiss,profile)
          if(profile===lastProfile||best?.profile===largestMiss+1)break
          if(best){
            profile=Math.floor((largestMiss+best.profile)/2)
            continue
          }
          let next=profile+1
          while(next<lastProfile&&estimateSize(bytes.length,profile,next)>limit*0.96)next++
          profile=attempt===maxAttempts-2?lastProfile:next
        }catch(error){
          if(!isMediaTimeout(error))throw error
          timedOut=true
          if(best||profile===lastProfile)break
          compression=1
          largestMiss=Math.max(largestMiss,profile)
          profile=attempt===maxAttempts-2?lastProfile:Math.min(lastProfile,profile+2)
        }
      }
      if(best&&best.bytes.length<limit*0.993){
        // Reuse measured output to spend the remaining bytes without
        // lowering FPS or detail. Retain the last fit on a miss or timeout.
        const refinementDeadline=Math.min(deadline,Date.now()+(renderedDuration<=3?5_000:4_000))
        const target=limit*0.997
        let low={quality:best.quality,bytes:best.bytes.length}
        let high:{quality:number;bytes:number}|undefined
        let previous:typeof low|undefined
        for(let attempt=0;attempt<5&&refinementDeadline-Date.now()>400;attempt++){
          const reference=high??previous
          const step=reference&&reference.bytes!==low.bytes
            ? Math.log(target/low.bytes)*(reference.quality-low.quality)/Math.log(reference.bytes/low.bytes)
            : 65*Math.log(target/low.bytes)
          const ceiling=high?high.quality-0.25:Math.min(96,low.quality+(reference?12:38))
          if(ceiling<=low.quality)break
          const quality=Math.max(low.quality+0.25,Math.min(ceiling,Math.round((low.quality+Math.max(0.25,step))*4)/4))
          try{
            const bytes=await encodeCandidate(best.profile,refinementDeadline,quality)
            console.info('[mídia] Refinamento',{quality,bytes:bytes.length})
            if(bytes.length>limit){
              high={quality,bytes:bytes.length}
              continue
            }
            best={bytes,profile:best.profile,quality}
            previous=low
            low={quality,bytes:bytes.length}
            if(bytes.length>=limit*0.993)break
          }catch(error){
            if(!isMediaTimeout(error))console.warn('[mídia] Refinamento interrompido, preservando a última versão válida.')
            break
          }
        }
      }
      const sticker=best?.bytes
      if(!sticker){
        if(timedOut)throw new MediaError('A conversão demorou mais do que o servidor permite. Tente um trecho menor.')
        throw new MediaError(`Não foi possível ajustar a figurinha ao limite de ${limit/1000} KB. Tente um trecho menor.`)
      }
      checkStickerDeliverySize(sticker,Boolean(audio))
      const output:MediaOutput={type:'sticker',mime:'image/webp',bytes:sticker,duration:renderedDuration,
        qualityAdjusted:best?.profile!==0||(best?.quality??0)<profiles[0].quality}
      return audio?[output,audio]:[output]
    }

    let conversionTimedOut=false
    for(const [quality,detail] of [[80,512],[45,512],[20,384]]){
      try{
        await encode(['-map','0:'+index,'-an','-vf',stickerFilter(1,detail),'-c:v','libwebp',
          '-threads','1','-quality',String(quality),'-compression_level','1','-frames:v','1',file],
          Math.min(deadline,Date.now()+18_000))
        const sticker=prepareStickerAttribution(await readFile(file))
        if(sticker.length<=limit)return [{type:'sticker',mime:'image/webp',bytes:sticker,duration:renderedDuration}]
      }catch(error){
        if(!isMediaTimeout(error))throw error
        conversionTimedOut=true
      }
    }
    if(conversionTimedOut)throw new MediaError('A conversão demorou mais do que o servidor permite. Tente um trecho menor.')
    throw new MediaError('Não foi possível ajustar a mídia ao tamanho permitido.')
  } catch (error) {
    if (error instanceof MediaError) throw error
    const failure=error as NodeJS.ErrnoException & {stderr?:Buffer|string}
    const stderr=Buffer.isBuffer(failure.stderr)?failure.stderr.toString('utf8'):String(failure.stderr||'')
    console.error('[mídia] Conversão falhou:',{
      code:failure.code||'unknown',
      message:failure.message||'unknown error',
      stderr:stderr.slice(-800),
    })
    if (failure.code === 'ENOENT') {
      throw new MediaError('O conversor de mídia está indisponível.')
    }
    throw new MediaError('Não foi possível converter essa mídia. Confira o arquivo ou envie uma versão menor.')
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 2, retryDelay: 80 })
  }
}


import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {convertMedia} from '../src/media.ts'

const ffmpeg=process.env.FFMPEG_PATH||'ffmpeg'
const ffprobe=process.env.FFPROBE_PATH||'ffprobe'

test('prévia respeita o recorte e aplica tom, distorção e velocidade ao vídeo e ao áudio',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'figuraria-effects-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const source=join(dir,'source.mp4')
  execFileSync(ffmpeg,['-v','error','-f','lavfi','-i','color=red:size=80x40:rate=20:duration=2',
    '-f','lavfi','-i','color=blue:size=80x40:rate=20:duration=2','-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=4',
    '-filter_complex','[0:v][1:v]concat=n=2:v=1:a=0[v]','-map','[v]','-map','2:a',
    '-c:v','libx264','-c:a','aac','-y',source],{windowsHide:true})
  const bytes=await readFile(source)
  const metrics=new Map<string,{frequency:number,ratio:number,duration:number}>()
  for(const effect of ['normal','squirrel','distorted','deep','speed_1_4'] as const){
    const outputs=await convertMedia(bytes,'video/mp4','video','source','contain',undefined,2.1,1.5,{effect,preview:true})
    assert.deepEqual(outputs.map(output=>output.type),['video'])
    const path=join(dir,effect+'.mp4');await writeFile(path,outputs[0].bytes)
    const info=JSON.parse(execFileSync(ffprobe,['-v','error','-show_entries','format=duration','-of','json',path],{encoding:'utf8',windowsHide:true}))
    const pcm=execFileSync(ffmpeg,['-v','error','-ss','0.15','-i',path,'-t','0.5','-vn','-ac','1','-ar','48000','-f','f32le','pipe:1'],{windowsHide:true})
    let crossings=0,squares=0,peak=0,previous=0
    for(let offset=0;offset<pcm.length;offset+=4){const value=pcm.readFloatLE(offset);if(previous<0&&value>=0)crossings++;previous=value;squares+=value*value;peak=Math.max(peak,Math.abs(value))}
    metrics.set(effect,{frequency:crossings/(pcm.length/4/48000),ratio:Math.sqrt(squares/(pcm.length/4))/peak,duration:Number(info.format.duration)})
    const frame=execFileSync(ffmpeg,['-v','error','-i',path,'-frames:v','1','-vf','scale=1:1','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],{windowsHide:true})
    assert.ok(frame[2]>frame[0]+80,'O recorte deve começar na cena azul, após os dois segundos vermelhos')
  }
  assert.ok(Math.abs(metrics.get('normal')!.frequency-440)<20)
  assert.ok(Math.abs(metrics.get('squirrel')!.frequency-660)<30)
  assert.ok(Math.abs(metrics.get('deep')!.frequency-330)<25)
  assert.ok(metrics.get('distorted')!.ratio>metrics.get('normal')!.ratio+0.08)
  assert.ok(metrics.get('speed_1_4')!.duration<metrics.get('normal')!.duration*0.8)
  assert.ok(Math.abs(metrics.get('speed_1_4')!.frequency-440)<25)
  const [silent]=await convertMedia(bytes,'video/mp4','silent','source','contain',undefined,2.1,1.5,{effect:'speed_1_4',preview:true})
  const silentPath=join(dir,'silent.mp4');await writeFile(silentPath,silent.bytes)
  const silentInfo=JSON.parse(execFileSync(ffprobe,['-v','error','-show_entries','stream=codec_type','-of','json',silentPath],{encoding:'utf8',windowsHide:true}))
  assert.deepEqual(silentInfo.streams.map((stream:any)=>stream.codec_type),['video'])
  const [sticker]=await convertMedia(bytes,'video/mp4','silent','source','contain',undefined,2.1,1.5,{effect:'speed_1_4'})
  let animationMs=0
  for(let pos=12;pos+8<=sticker.bytes.length;){
    const size=sticker.bytes.readUInt32LE(pos+4)
    if(sticker.bytes.toString('ascii',pos,pos+4)==='ANMF')animationMs+=sticker.bytes.readUIntLE(pos+20,3)
    pos+=8+size+size%2
  }
  assert.ok(animationMs>950&&animationMs<1250,'A animação precisa ter a mesma velocidade da prévia')
})

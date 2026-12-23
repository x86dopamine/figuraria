import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { animatedStickerMaxBytes, bindStickerAudio, checkStickerDeliverySize, convertMedia, prepareSoundStickerImage, soundStickerMaxBytes } from '../src/media.ts'

const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg'
const ffprobe = process.env.FFPROBE_PATH || 'ffprobe'
let dir: string

before(async () => { dir = await mkdtemp(join(tmpdir(), 'media-test-')) })
after(async () => { if (dir) await rm(dir, { recursive: true, force: true }) })

async function fixture(name: string, options: string[]): Promise<Buffer> {
  const file = join(dir, name)
  execFileSync(ffmpeg, ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i',
    'testsrc2=size=80x40:rate=10', ...options, '-y', file], { windowsHide: true })
  return readFile(file)
}

for (const [ext, mime] of [['png', 'image/png'], ['jpg', 'image/jpeg'], ['webp', 'image/webp']]) {
  test(`foto ${ext} gera figurinha estática quadrada com margens transparentes`, async () => {
    const input = await fixture('orig.' + ext, ['-frames:v', '1'])
    const [out] = await convertMedia(input, mime, 'video')
    assert.equal(out.type, 'sticker')
    assert.equal(out.mime, 'image/webp')
    assert.ok(out.bytes.length <= 100000)
    const file = join(dir, 'sticker.webp')
    await writeFile(file, out.bytes)
    const rgba = execFileSync(ffmpeg, ['-v', 'error', '-i', file, '-pix_fmt', 'rgba',
      '-f', 'rawvideo', 'pipe:1'], { maxBuffer: 2_000_000, windowsHide: true })
    assert.equal(rgba.length, 512 * 512 * 4)
    const alpha = (x: number, y: number) => rgba[4 * (y * 512 + x) + 3]
    assert.equal(alpha(256, 110), 0)
    assert.equal(alpha(256, 140), 255)
    assert.equal(alpha(256, 370), 255)
    assert.equal(alpha(256, 400), 0)
  })
}

function checkAnimation(bytes: Buffer, maxDurationMs = 10000, minFrames = 2, maxBytes = 500 * 1024, maxFrameMs?: number) {
  assert.ok(bytes.length <= maxBytes)
  assert.equal(bytes.toString('ascii', 8, 12), 'WEBP')
  const durations: number[] = []
  for (let pos = 12; pos + 8 <= bytes.length;) {
    const size = bytes.readUInt32LE(pos + 4)
    if (bytes.toString('ascii', pos, pos + 4) === 'ANMF') durations.push(bytes.readUIntLE(pos + 20, 3))
    if (bytes.toString('ascii', pos, pos + 4) === 'VP8X') {
      assert.equal(bytes.readUIntLE(pos + 12, 3) + 1, 512)
      assert.equal(bytes.readUIntLE(pos + 15, 3) + 1, 512)
    }
    pos += 8 + size + size % 2
  }
  assert.ok(durations.length >= minFrames, String(durations.length))
  if(maxFrameMs!==undefined)assert.ok(Math.max(...durations.slice(0,-1))<=maxFrameMs, String(Math.max(...durations)))
  const duration = durations.reduce((sum, ms) => sum + ms, 0)
  assert.ok(duration > 0 && duration <= maxDurationMs, String(duration))
  return duration
}

test('GIF e MP4 silencioso continuam figurinhas animadas no modo vídeo', async () => {
  for (const [ext, mime] of [['gif', 'image/gif'], ['mp4', 'video/mp4']]) {
    const input = await fixture('anim.' + ext, ['-t', '0.9'])
    const outputs = await convertMedia(input, mime, 'video')
    assert.deepEqual(outputs.map(x => x.type), ['sticker'])
    checkAnimation(outputs[0].bytes)
  }
})

test('modo rápido mantém quadros completos e o áudio sem recompor pixels antigos',async()=>{
  const input=await fixture('quick-full-frames.mp4',['-f','lavfi','-i','sine=frequency=400',
    '-t','1.4','-c:v','libx264','-c:a','aac'])
  const [sticker,audio]=await convertMedia(input,'video/mp4','separate','source','contain',
    undefined,0,1.4,{quick:true})
  assert.ok(checkAnimation(sticker.bytes,1500,13,soundStickerMaxBytes)>=1300)
  for(let pos=12;pos+8<=sticker.bytes.length;){
    const size=sticker.bytes.readUInt32LE(pos+4),frame=pos+8
    if(sticker.bytes.toString('ascii',pos,pos+4)==='ANMF'){
      assert.equal(sticker.bytes.readUIntLE(frame,6),0)
      assert.equal(sticker.bytes.readUIntLE(frame+6,3),511)
      assert.equal(sticker.bytes.readUIntLE(frame+9,3),511)
      assert.equal(sticker.bytes[frame+15]&3,2)
    }
    pos=frame+size+(size&1)
  }
  assert.deepEqual(bindStickerAudio(sticker.bytes,audio.bytes),sticker.bytes)
})

test('site e bot mantêm 20 FPS em uma figurinha com som quando cabe no limite',async()=>{
  const file=join(dir,'source-fps.mp4')
  execFileSync(ffmpeg,['-v','error','-f','lavfi','-i','testsrc2=size=192x192:rate=20:duration=2',
    '-f','lavfi','-i','sine=frequency=440:duration=2',
    '-c:v','libx264','-threads','2','-c:a','aac','-shortest',file],{windowsHide:true})
  const input=await readFile(file)
  for(const options of [{quick:true},{fast:true}]){
    const [sticker,audio]=await convertMedia(input,'video/mp4','separate','source','contain',undefined,0,2,options)
    assert.ok(checkAnimation(sticker.bytes,2_050,39,soundStickerMaxBytes)>=1_950)
    assert.ok(sticker.bytes.length>=470_000, String(sticker.bytes.length))
    assert.equal(sticker.qualityAdjusted,false)
    assert.equal(audio.bytes.toString('ascii',0,4),'OggS')
    assert.deepEqual(bindStickerAudio(sticker.bytes,audio.bytes),sticker.bytes)
  }
})

test('vídeo com áudio respeita os três modos e o recorte de dez segundos', async () => {
  const input = await fixture('sound.mp4', ['-f', 'lavfi', '-i', 'sine=frequency=400',
    '-t', '12', '-c:v', 'libx264', '-c:a', 'aac'])
  for (const mode of ['silent', 'separate', 'video'] as const) {
    const outputs = await convertMedia(input, 'video/mp4', mode)
    const types = { silent: ['sticker'], separate: ['sticker', 'audio'], video: ['video'] }
    assert.deepEqual(outputs.map(o => o.type), types[mode])
    for (const output of outputs) {
      if (output.type === 'sticker') {
        assert.ok(checkAnimation(output.bytes,10_000,2,mode==='separate'?soundStickerMaxBytes:animatedStickerMaxBytes) >= 9000)
        if(mode==='separate'){
          const audio=outputs.find(item=>item.type==='audio')!
          const hash=createHash('sha256').update(audio.bytes).digest('base64')
          assert.ok(output.bytes.includes(Buffer.from(`\"sound-sha256\":\"${hash}\"`)))
          assert.deepEqual(bindStickerAudio(output.bytes,audio.bytes),output.bytes)
          const audioFile=join(dir,'sound-sticker.ogg')
          await writeFile(audioFile,audio.bytes)
          const audioInfo=JSON.parse(execFileSync(ffprobe,['-v','error','-show_format','-show_streams','-of','json',audioFile],{encoding:'utf8',windowsHide:true}))
          assert.deepEqual(audioInfo.streams.map((stream:{codec_name:string,sample_rate:string,channels:number})=>[stream.codec_name,Number(stream.sample_rate),stream.channels]),[['opus',48000,1]])
          assert.ok(Number(audioInfo.format.duration)>=9.9&&Number(audioInfo.format.duration)<=10.05)
          assert.throws(()=>bindStickerAudio(output.bytes,Buffer.from('invalid audio')),/Opus\/Ogg/)
        }
        continue
      }
      const file = join(dir, output.type === 'video' ? 'converted.mp4' : 'converted.ogg')
      await writeFile(file, output.bytes)
      const info = JSON.parse(execFileSync(ffprobe, ['-v', 'error', '-show_format', '-show_streams',
        '-of', 'json', file], { encoding: 'utf8', windowsHide: true }))
      assert.match(output.mime, output.type === 'video' ? /^video\/mp4$/ : /^audio\/ogg/)
      assert.deepEqual(info.streams.map((s: {codec_name: string}) => s.codec_name),
        output.type === 'video' ? ['h264', 'aac'] : ['opus'])
      if (output.type === 'video') {
        assert.match(info.streams[0].profile, /Baseline/)
        assert.equal(info.streams[0].has_b_frames, 0)
      }
      assert.ok(Number(info.format.duration) >= 9.9 && Number(info.format.duration) <= 10.02)
    }
  }
})

test('vídeos muito curtos e cenas paradas continuam animados', async () => {
  for (const [name, frames] of [['breve', '1'], ['parado', '50']]) {
    const file = join(dir, name + '.mp4')
    execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i',
      'color=red:size=80x40:rate=50', '-frames:v', frames, '-c:v', 'libx264', file], { windowsHide: true })
    const [out] = await convertMedia(await readFile(file), 'video/mp4', 'silent')
    const duration = checkAnimation(out.bytes)
    if (name === 'parado') assert.ok(duration >= 900 && duration <= 1100)
  }
})

test('margens transparentes não criam linhas escuras no quadro da animação',async()=>{
  const file=join(dir,'wide-red.mp4')
  execFileSync(ffmpeg,['-v','error','-f','lavfi','-i','color=red:size=638x358:rate=15',
    '-t','1','-c:v','libx264',file],{windowsHide:true})
  const [sticker]=await convertMedia(await readFile(file),'video/mp4','silent')
  const bytes=sticker.bytes
  let frame:Buffer|undefined
  for(let p=12;p+8<=bytes.length;){
    const size=bytes.readUInt32LE(p+4)
    if(bytes.toString('ascii',p,p+4)==='ANMF'){frame=bytes.subarray(p+8,p+8+size);break}
    p+=8+size+(size&1)
  }
  assert.ok(frame)
  assert.equal(frame.readUIntLE(0,3),0)
  assert.equal(frame.readUIntLE(3,3),0)
  assert.equal(frame.readUIntLE(6,3)+1,512)
  assert.equal(frame.readUIntLE(9,3)+1,512)
  assert.equal(frame[15]&2,2)
  const width=frame.readUIntLE(6,3)+1,height=frame.readUIntLE(9,3)+1
  const payload=frame.subarray(16)
  const header=Buffer.alloc(12)
  const vp8x=Buffer.alloc(18)
  vp8x.write('VP8X');vp8x.writeUInt32LE(10,4);vp8x[8]=0x10
  vp8x.writeUIntLE(width-1,12,3);vp8x.writeUIntLE(height-1,15,3)
  header.write('RIFF');header.writeUInt32LE(payload.length+4+vp8x.length,4);header.write('WEBP',8)
  const still=join(dir,'first-frame.webp')
  await writeFile(still,Buffer.concat([header,vp8x,payload]))
  const rgba=execFileSync(ffmpeg,['-v','error','-i',still,'-pix_fmt','rgba','-f','rawvideo','pipe:1'],
    {maxBuffer:2_000_000,windowsHide:true})
  assert.equal(rgba.length,width*height*4)
  for(let y=Math.floor(height*0.25);y<Math.floor(height*0.75);y++)for(const x of [3,Math.floor(width/2),width-4]){
    const i=4*(y*width+x)
    assert.ok(rgba[i]>180&&rgba[i+3]>240,`pixel escuro em ${x},${y}: ${rgba.subarray(i,i+4)}`)
  }
})

test('recusa URL, conteúdo corrompido e MIME incorreto e remove temporários', async () => {
  const png = await fixture('mismatch.png', ['-frames:v', '1'])
  const previous = await readdir(tmpdir())
  for (const [input, mime] of [
    [Buffer.from('https://example.org/image'), 'image/png'],
    [png.subarray(0, 32), 'image/png'], [png, 'video/mp4'], [png, 'application/pdf'],
    [Buffer.alloc(0), 'image/webp'],
  ] as const) {
    await assert.rejects(convertMedia(input, mime, 'silent'), /arquivo|mídia|formato|imagem/i)
  }
  const leaked = (await readdir(tmpdir())).filter(name => name.startsWith('wa-media-') && !previous.includes(name))
  assert.deepEqual(leaked, [])
})

test('vídeo quadrado complexo conserva 10 segundos dentro do limite nos perfis do site e do bot', async () => {
  const file = join(dir, 'detailed.mp4')
  execFileSync(ffmpeg, ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i',
    'color=gray:size=512x512:rate=10,noise=alls=70:allf=t+u', '-t', '10', '-c:v',
    'libx264', '-preset', 'veryfast', '-crf', '24', file], { windowsHide: true })
  const input = await readFile(file)
  const [result] = await convertMedia(input, 'video/mp4', 'silent')
  assert.ok(checkAnimation(result.bytes) >= 9000)
  const [fastResult] = await convertMedia(input, 'video/mp4', 'silent','source','contain',undefined,0,10,
    {maxDurationSeconds:10,fast:true})
  assert.ok(checkAnimation(fastResult.bytes) >= 9000)
  const [siteResult]=await convertMedia(input,'video/mp4','silent','source','contain',undefined,0,10,
    {maxDurationSeconds:10,quick:true,deadlineAt:Date.now()+75_000})
  assert.ok(checkAnimation(siteResult.bytes)>=9000)
})

test('som VIP preserva os 20 s e o perfil em uma única figurinha com áudio', async () => {
  for (const complex of [false, true]) {
    const file = join(dir, complex ? 'vip-motion.mp4' : 'vip-still.mp4')
    execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i',
      complex ? 'testsrc2=size=640x480:rate=30,noise=alls=35:allf=t+u' : 'color=blue:size=320x240:rate=30',
      '-f', 'lavfi', '-i', 'sine=frequency=550:sample_rate=48000',
      '-t', '21', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '24',
      '-maxrate', '3500k', '-bufsize', '7000k', '-c:a', 'aac', file], { windowsHide: true })
    const outputs = await convertMedia(await readFile(file), 'video/mp4', 'separate', 'source', 'contain', undefined, 0, 20,
      { maxDurationSeconds: 20, fast: true, singleLongSound: true })
    assert.deepEqual(outputs.map(item => [item.type, item.duration]), [['sticker', 20], ['audio', 20]])
    const [sticker, audio] = outputs
    const hash=createHash('sha256').update(audio.bytes).digest('base64')
    assert.ok(sticker.bytes.includes(Buffer.from(`\"sound-sha256\":\"${hash}\"`)))
    checkStickerDeliverySize(sticker.bytes,true)
    const videoMs = checkAnimation(sticker.bytes, 20_100, complex ? 135 : 2, soundStickerMaxBytes, complex ? 145 : undefined)
    const audioFile = join(dir, 'vip.ogg')
    await writeFile(audioFile, audio.bytes)
    const { streams, format } = JSON.parse(execFileSync(ffprobe, ['-v', 'error', '-show_format', '-show_streams',
      '-of', 'json', audioFile], { encoding: 'utf8', windowsHide: true }))
    assert.equal(streams[0].codec_name, 'opus')
    const audioSeconds = Number(format.duration)
    assert.ok(Math.abs(videoMs - 20_000) <= 84, String(videoMs))
    assert.ok(Math.abs(audioSeconds - 20) < 0.1, String(audioSeconds))
  }
})

test('perfil do site preserva o trecho animado e aceita MOV rotulado como MP4',async()=>{
  const input=await fixture('quick.mov',['-t','4','-c:v','libx264','-f','mov'])
  const [result]=await convertMedia(input,'video/mp4','silent','source','contain',undefined,0,4,
    {quick:true,maxDurationSeconds:10,deadlineAt:Date.now()+60_000})
  assert.ok(checkAnimation(result.bytes,4100,20)>=3800)
  assert.equal(result.duration,4)
})

test('efeito rápido do site respeita a duração selecionada',async()=>{
  const input=await fixture('speed.mp4',['-t','4','-c:v','libx264'])
  const [result]=await convertMedia(input,'video/mp4','silent','source','contain',undefined,0,4,
    {quick:true,effect:'speed_1_4',maxDurationSeconds:10,deadlineAt:Date.now()+60_000})
  const duration=checkAnimation(result.bytes,3100,15)
  assert.ok(duration>=2700,String(duration))
  assert.ok(Math.abs((result.duration||0)-4/1.4)<0.01)
})


test('recorte livre preserva a área escolhida e as proporções',async()=>{
  const pixels=Buffer.alloc(80*40*3)
  for(let y=0;y<40;y++)for(let x=0;x<80;x++){
    const i=(y*80+x)*3
    pixels[i]=x<40?255:0
    pixels[i+2]=x>=40?255:0
  }
  const input=execFileSync(ffmpeg,['-v','error','-f','rawvideo','-pix_fmt','rgb24','-s','80x40','-i','pipe:0',
    '-frames:v','1','-threads','1','-f','image2pipe','-c:v','png','pipe:1'],{input:pixels,windowsHide:true})
  const [result]=await convertMedia(input,'image/png','silent','static','contain',undefined,0,1,
    {quick:true,crop:{x:0.5,y:0.25,width:0.5,height:0.5}})
  const file=join(dir,'rect.webp')
  await writeFile(file,result.bytes)
  const rgba=execFileSync(ffmpeg,['-v','error','-i',file,'-pix_fmt','rgba','-f','rawvideo','pipe:1'],
    {maxBuffer:2_000_000,windowsHide:true})
  const pixel=(x:number,y:number)=>Array.from(rgba.subarray((y*512+x)*4,(y*512+x)*4+4))
  assert.equal(pixel(256,80)[3],0)
  assert.equal(pixel(256,160)[3],255)
  assert.ok(pixel(256,256)[2]>200&&pixel(256,256)[0]<40)
  assert.equal(pixel(256,430)[3],0)
  const [filled]=await convertMedia(input,'image/png','silent','static','cover',undefined,0,1,
    {quick:true,crop:{x:0.5,y:0.25,width:0.5,height:0.5}})
  await writeFile(file,filled.bytes)
  const cover=execFileSync(ffmpeg,['-v','error','-i',file,'-pix_fmt','rgba','-f','rawvideo','pipe:1'],
    {maxBuffer:2_000_000,windowsHide:true})
  assert.equal(cover[4*(80*512+256)+3],255)
})

test('filtro visual opcional funciona com recorte e rejeita regiões inválidas',async()=>{
  const input=await fixture('look.png',['-frames:v','1'])
  const [result]=await convertMedia(input,'image/png','silent','static','contain',undefined,0,1,
    {quick:true,look:'mono',crop:{x:0.1,y:0.1,width:0.6,height:0.7}})
  const file=join(dir,'mono.webp')
  await writeFile(file,result.bytes)
  const rgba=execFileSync(ffmpeg,['-v','error','-i',file,'-pix_fmt','rgba','-f','rawvideo','pipe:1'],
    {maxBuffer:2_000_000,windowsHide:true})
  for(let i=0;i<rgba.length;i+=4){
    if(rgba[i+3]>250)assert.ok(Math.max(rgba[i],rgba[i+1],rgba[i+2])-Math.min(rgba[i],rgba[i+1],rgba[i+2])<12)
  }
  await assert.rejects(()=>convertMedia(input,'image/png','silent','static','contain',undefined,0,1,
    {crop:{x:0.8,y:0,width:0.5,height:1}}),/recorte/)
})


test('prévia e animação usam o recorte retangular e os filtros visuais',async()=>{
  const input=await fixture('looks.mp4',['-t','0.8','-c:v','libx264'])
  for(const look of ['mono','vivid','warm'] as const){
    const options={quick:true,look,crop:{x:0.25,y:0,width:0.75,height:0.5},deadlineAt:Date.now()+60_000}
    const [preview]=await convertMedia(input,'video/mp4','silent','source','contain',undefined,0,0.8,
      {...options,preview:true})
    assert.equal(preview.type,'video')
    const file=join(dir,'preview-'+look+'.mp4')
    await writeFile(file,preview.bytes)
    const dimensions=execFileSync(ffprobe,['-v','error','-select_streams','v:0','-show_entries',
      'stream=width,height','-of','csv=p=0',file],{windowsHide:true}).toString().trim()
    assert.equal(dimensions,'512,512')
    const [sticker]=await convertMedia(input,'video/mp4','silent','source','contain',undefined,0,0.8,options)
    checkAnimation(sticker.bytes,1000,2)
  }
})


test('bordas transparentes ficam alinhadas aos blocos de cor do WebP',async()=>{
  const input=execFileSync(ffmpeg,['-v','error','-f','lavfi','-i','color=c=red:size=80x46',
    '-frames:v','1','-threads','1','-f','image2pipe','-c:v','png','pipe:1'],{windowsHide:true})
  const [result]=await convertMedia(input,'image/png','silent','static','contain',undefined,0,1,{quick:true})
  const file=join(dir,'aligned.webp')
  await writeFile(file,result.bytes)
  const rgba=execFileSync(ffmpeg,['-v','error','-i',file,'-pix_fmt','rgba','-f','rawvideo','pipe:1'],
    {maxBuffer:2_000_000,windowsHide:true})
  const rows=Array.from({length:512},(_,y)=>rgba[(y*512+256)*4+3])
  const first=rows.findIndex(alpha=>alpha>128)
  const last=rows.findLastIndex(alpha=>alpha>128)
  assert.ok(first>0&&last<511)
  assert.equal(first%2,0)
  assert.equal((last+1)%2,0)
})

test('perfil do site mantém áudio e duração quando o movimento aumenta no fim do vídeo',async()=>{
  const file=join(dir,'late-motion.mp4')
  execFileSync(ffmpeg,['-v','error','-nostdin','-f','lavfi','-i','color=gray:size=512x512:rate=15:duration=5',
    '-f','lavfi','-i','testsrc2=size=512x512:rate=15:duration=5,noise=alls=18:allf=t+u',
    '-f','lavfi','-i','sine=frequency=440:duration=10',
    '-filter_complex_threads','1','-filter_complex','[0:v][1:v]concat=n=2:v=1:a=0[v]',
    '-map','[v]','-map','2:a:0','-c:v','libx264','-threads','2','-preset','veryfast','-pix_fmt','yuv420p',
    '-c:a','aac','-shortest',file],{windowsHide:true})
  const [sticker,audio]=await convertMedia(await readFile(file),'video/mp4','separate','source','contain',
    undefined,0,10,{quick:true,requireAudio:true,deadlineAt:Date.now()+75_000})
  assert.equal(sticker.duration,10)
  assert.ok(checkAnimation(sticker.bytes,10_050,25,soundStickerMaxBytes)>=9_900)
  assert.equal(audio.bytes.toString('ascii',0,4),'OggS')
  assert.deepEqual(bindStickerAudio(sticker.bytes,audio.bytes),sticker.bytes)
})

test('site ajusta cenas escuras ao limite sem cortar imagem, áudio ou duração',async()=>{
  const file=join(dir,'dark-motion.mp4')
  execFileSync(ffmpeg,['-v','error','-nostdin','-f','lavfi','-i',
    'testsrc2=size=512x512:rate=15,eq=brightness=-0.22:saturation=0.6,noise=alls=20:allf=t+u',
    '-f','lavfi','-i','sine=frequency=440:duration=8',
    '-c:v','libx264','-threads','2','-preset','veryfast','-crf','24','-c:a','aac','-shortest',file],
    {windowsHide:true})
  const [sticker,audio]=await convertMedia(await readFile(file),'video/mp4','separate','source','contain',
    undefined,0,8,{quick:true,requireAudio:true})
  assert.ok(checkAnimation(sticker.bytes,8_100,56,soundStickerMaxBytes)>=7_900)
  assert.ok(sticker.bytes.length>=soundStickerMaxBytes*0.9,String(sticker.bytes.length))
  assert.deepEqual(bindStickerAudio(sticker.bytes,audio.bytes),sticker.bytes)
  assert.equal(audio.duration,8)

  const old=join(dir,'dark-legacy.webp')
  execFileSync(ffmpeg,['-v','error','-i',file,'-an','-c:v','libwebp','-threads','1',
    '-t','8','-quality','27','-compression_level','1','-loop','0',old],{windowsHide:true})
  const legacy=await readFile(old)
  for(let offset=12;offset+8<=legacy.length;){
    const size=legacy.readUInt32LE(offset+4)
    if(legacy.toString('ascii',offset,offset+4)==='ANMF')legacy[offset+23]=2
    offset+=8+size+(size&1)
  }
  const oversized=Buffer.alloc(animatedStickerMaxBytes+1)
  legacy.copy(oversized)
  assert.throws(()=>checkStickerDeliverySize(oversized),/900 KB/)
  const repaired=await prepareSoundStickerImage(legacy,audio.bytes,8,300_000)
  assert.ok(repaired.compressed)
  checkStickerDeliverySize(repaired.bytes,true)
  assert.ok(checkAnimation(repaired.bytes,8_100,32,animatedStickerMaxBytes)>=7_900)
  assert.deepEqual(bindStickerAudio(repaired.bytes,audio.bytes),repaired.bytes)
})

test('cortes e transições substituem o quadro inteiro sem misturar cenas',async()=>{
  const source=join(dir,'transitions.mp4')
  execFileSync(ffmpeg,['-v','error','-nostdin','-filter_complex_threads','1',
    '-f','lavfi','-i','testsrc2=size=512x512:rate=15:duration=3,drawbox=x=0:y=0:w=96:h=96:c=red:t=fill',
    '-f','lavfi','-i','testsrc2=size=512x512:rate=15:duration=3,hflip,drawbox=x=0:y=0:w=96:h=96:c=green:t=fill',
    '-f','lavfi','-i','testsrc2=size=512x512:rate=15:duration=3,vflip,drawbox=x=0:y=0:w=96:h=96:c=blue:t=fill',
    '-f','lavfi','-i','sine=frequency=440:duration=8.5',
    '-filter_complex','[0:v][1:v]xfade=transition=fade:duration=0.5:offset=2.5[f];[f][2:v]concat=n=2:v=1:a=0[v]',
    '-map','[v]','-map','3:a','-t','8.5','-c:v','libx264','-threads','2','-preset','veryfast',
    '-pix_fmt','yuv420p','-c:a','aac',source],{windowsHide:true})
  const [sticker,audio]=await convertMedia(await readFile(source),'video/mp4','separate','source','contain',
    undefined,0,8.4,{quick:true,requireAudio:true})
  assert.ok(checkAnimation(sticker.bytes,8_550,92,soundStickerMaxBytes,95)>=8_250)
  assert.equal(audio.duration,8.4)
  assert.deepEqual(bindStickerAudio(sticker.bytes,audio.bytes),sticker.bytes)

  const selected=new Map<number,Buffer>()
  const checkpoints=[1000,3400,6000]
  let elapsed=0
  for(let offset=12;offset+8<=sticker.bytes.length;){
    const size=sticker.bytes.readUInt32LE(offset+4)
    if(sticker.bytes.toString('ascii',offset,offset+4)==='ANMF'){
      const frame=sticker.bytes.subarray(offset+8,offset+8+size)
      assert.equal(frame.readUIntLE(0,6),0)
      assert.equal(frame.readUIntLE(6,3),511)
      assert.equal(frame.readUIntLE(9,3),511)
      assert.equal(frame[15]&3,2)
      const end=elapsed+frame.readUIntLE(12,3)
      for(const at of checkpoints)if(at>=elapsed&&at<end)selected.set(at,frame.subarray(16))
      elapsed=end
    }
    offset+=8+size+(size&1)
  }

  for(const [channel,at] of checkpoints.entries()){
    const payload=selected.get(at)
    assert.ok(payload)
    const hasAlpha=payload.toString('ascii',0,4)==='ALPH'
    const extended=hasAlpha?Buffer.alloc(18):Buffer.alloc(0)
    if(hasAlpha){
      extended.write('VP8X')
      extended.writeUInt32LE(10,4)
      extended[8]=0x10
      extended.writeUIntLE(511,12,3)
      extended.writeUIntLE(511,15,3)
    }
    const header=Buffer.alloc(12)
    header.write('RIFF',0)
    header.writeUInt32LE(4+extended.length+payload.length,4)
    header.write('WEBP',8)
    const file=join(dir,`transition-frame-${at}.webp`)
    await writeFile(file,Buffer.concat([header,extended,payload]))
    const rgb=execFileSync(ffmpeg,['-v','error','-i',file,'-frames:v','1','-pix_fmt','rgb24',
      '-f','rawvideo','pipe:1'],{maxBuffer:1024*1024,windowsHide:true})
    const pixel=rgb.subarray((40*512+40)*3,(40*512+40)*3+3)
    assert.ok([...pixel].every((value,index)=>index===channel||pixel[channel]>value+35),
      `cor da cena incorreta em ${at} ms: ${[...pixel]}`)
  }
})

test('ajuste de tamanho preserva o maior número de quadros que cabe na sequência regular',async()=>{
  const source=await fixture('frame-budget.mp4',['-f','lavfi','-i','sine=frequency=400',
    '-t','1.9','-c:v','libx264','-c:a','aac'])
  const [sticker,audio]=await convertMedia(source,'video/mp4','separate','source','contain',
    undefined,0,1.9,{quick:true,requireAudio:true})
  const readFrames=(bytes:Buffer)=>{
    const frames:Buffer[]=[]
    for(let offset=12;offset+8<=bytes.length;){
      const size=bytes.readUInt32LE(offset+4)
      if(bytes.toString('ascii',offset,offset+4)==='ANMF')
        frames.push(bytes.subarray(offset,offset+8+size+(size&1)))
      offset+=8+size+(size&1)
    }
    return frames
  }
  const original=readFrames(sticker.bytes)
  assert.ok(original.length>=15)
  const metadataSize=sticker.bytes.length-original.reduce((sum,frame)=>sum+frame.length,0)
  const last=original.length-1
  const wanted=last-1
  const sizeFor=(count:number,phase:number)=>Array.from({length:count},
    (_,index)=>original[Math.floor(index*last/(count-1)+phase)].length).reduce((sum,bytes)=>sum+bytes,metadataSize)
  const budget=Math.min(...[0.5,0,0.999].map(phase=>sizeFor(wanted,phase)))
  const maxFrames=Array.from({length:last-1},(_,index)=>last-index).find(count=>
    [0.5,0,0.999].some(phase=>sizeFor(count,phase)<=budget))
  assert.ok(maxFrames&&maxFrames>=wanted)
  const result=await prepareSoundStickerImage(sticker.bytes,audio.bytes,1.9,budget)
  const selected=readFrames(result.bytes)
  assert.ok(result.bytes.length<=budget)
  assert.equal(selected.length,maxFrames)
  assert.equal(checkAnimation(result.bytes,2_050,maxFrames,budget),checkAnimation(sticker.bytes,2_050))
  assert.deepEqual(selected[0].subarray(24),original[0].subarray(24))
  assert.deepEqual(selected.at(-1)!.subarray(24),original.at(-1)!.subarray(24))
  for(const frame of selected)
    assert.ok(original.some(item=>item.subarray(24).equals(frame.subarray(24))))
  assert.deepEqual(bindStickerAudio(result.bytes,audio.bytes),result.bytes)
})

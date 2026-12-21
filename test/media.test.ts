import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { bindStickerAudio, convertMedia } from '../src/media.ts'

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

function checkAnimation(bytes: Buffer, maxDurationMs = 10000, minFrames = 2, maxBytes = 500 * 1024) {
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

test('vídeo com áudio respeita os três modos e o recorte de dez segundos', async () => {
  const input = await fixture('sound.mp4', ['-f', 'lavfi', '-i', 'sine=frequency=400',
    '-t', '12', '-c:v', 'libx264', '-c:a', 'aac'])
  for (const mode of ['silent', 'separate', 'video'] as const) {
    const outputs = await convertMedia(input, 'video/mp4', mode)
    const types = { silent: ['sticker'], separate: ['sticker', 'audio'], video: ['video'] }
    assert.deepEqual(outputs.map(o => o.type), types[mode])
    for (const output of outputs) {
      if (output.type === 'sticker') {
        assert.ok(checkAnimation(output.bytes) >= 9000)
        if(mode==='separate'){
          const audio=outputs.find(item=>item.type==='audio')!
          const hash=createHash('sha256').update(audio.bytes).digest('base64')
          assert.ok(output.bytes.includes(Buffer.from(`\"sound-sha256\":\"${hash}\"`)))
          assert.deepEqual(bindStickerAudio(output.bytes,audio.bytes),output.bytes)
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
    assert.equal(sticker.bytes.length > 500 * 1024, complex)
    const videoMs = checkAnimation(sticker.bytes, 20_100, complex ? 239 : 2, 4 * 1024 * 1024)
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

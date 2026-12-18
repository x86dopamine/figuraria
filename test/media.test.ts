import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { convertMedia } from '../src/media.ts'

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

function checkAnimation(bytes: Buffer, maxDurationMs = 10000, minFrames = 2) {
  assert.ok(bytes.length <= 500 * 1024)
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
})

test('som VIP entrega os 20 s como WebP e Opus, divididos quando o limite de tamanho exige', async () => {
  for (const complex of [false, true]) {
    const file = join(dir, complex ? 'vip-motion.mp4' : 'vip-still.mp4')
    execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i',
      complex ? 'testsrc2=size=640x480:rate=30,noise=alls=35:allf=t+u' : 'color=blue:size=320x240:rate=30',
      '-f', 'lavfi', '-i', 'sine=frequency=550:sample_rate=48000',
      '-t', '21', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '24',
      '-maxrate', '3500k', '-bufsize', '7000k', '-c:a', 'aac', file], { windowsHide: true })
    const outputs = await convertMedia(await readFile(file), 'video/mp4', 'separate', 'source', 'contain', undefined, 0, 20,
      { maxDurationSeconds: 20, fast: true, splitLongSound: true })
    assert.equal(outputs.length > 2, complex)
    let videoMs = 0
    let audioSeconds = 0
    for (let i = 0; i < outputs.length; i += 2) {
      const [sticker, audio] = outputs.slice(i, i + 2)
      assert.deepEqual([sticker.type, audio.type], ['sticker', 'audio'])
      assert.equal(audio.duration, sticker.duration)
      videoMs += checkAnimation(sticker.bytes, 20_100, complex ? Math.floor(sticker.duration! * 12) - 1 : 2)
      const audioFile = join(dir, 'vip-part.ogg')
      await writeFile(audioFile, audio.bytes)
      const { streams, format } = JSON.parse(execFileSync(ffprobe, ['-v', 'error', '-show_format', '-show_streams',
        '-of', 'json', audioFile], { encoding: 'utf8', windowsHide: true }))
      assert.equal(streams[0].codec_name, 'opus')
      audioSeconds += Number(format.duration)
    }
    assert.ok(Math.abs(videoMs - 20_000) <= 84, String(videoMs))
    assert.ok(Math.abs(audioSeconds - 20) < 0.1, String(audioSeconds))
  }
})

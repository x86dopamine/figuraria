import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeTransferCode, parseTransferOutputs, transferCodeHash } from '../src/transfers.ts'
import {animatedStickerMaxBytes,soundStickerMaxBytes} from '../src/media.ts'

function webp(...chunks: string[]) {
  const bytes = Buffer.alloc(12 + chunks.join('').length)
  bytes.write('RIFF', 0)
  bytes.write('WEBP', 8)
  bytes.write(chunks.join(''), 12)
  return bytes
}

test('validates the sticker and optional sound files before saving a WhatsApp transfer', () => {
  const sticker = webp('ANIM', 'ANMF')
  const audio = Buffer.from('OggSdata')
  const video = Buffer.from('0000ftypmp42')
  const result = parseTransferOutputs([
    { type: 'sticker', mime: 'image/webp', bytes: sticker.toString('base64') },
    { type: 'audio', mime: 'audio/ogg', bytes: audio.toString('base64') },
    { type: 'video', mime: 'video/mp4', bytes: video.toString('base64') },
  ])

  assert.equal(result.animated, true)
  assert.deepEqual(result.outputs.map(item => item.type), ['sticker', 'audio', 'video'])
  assert.deepEqual(result.outputs.map(item => item.bytes), [sticker, audio, video])
})

test('rejects a malformed or oversized transfer before it reaches storage', () => {
  assert.throws(() => parseTransferOutputs([{ type: 'sticker', mime: 'image/png', bytes: 'aGVsbG8=' }]), /inválidos/i)
  const oversized = Buffer.alloc(500 * 1024 + 1)
  oversized.write('RIFF', 0)
  oversized.write('WEBP', 8)
  assert.throws(() => parseTransferOutputs([{ type: 'sticker', mime: 'image/webp', bytes: oversized.toString('base64') }]), /limite/i)
})

test('normalizes one-time codes and hashes only their canonical form', () => {
  const code = normalizeTransferCode(' fig-abcd-2345 ')
  assert.equal(code, 'FIG-ABCD-2345')
  assert.equal(transferCodeHash(code!), transferCodeHash('FIG-ABCD-2345'))
  assert.equal(normalizeTransferCode('FIG-ABCI-2345'), null)
})

test('aceita até 900 KB em figurinha animada com ou sem áudio',()=>{
  const bytes=Buffer.alloc(soundStickerMaxBytes)
  webp('ANIM','ANMF').copy(bytes)
  const sticker={type:'sticker',mime:'image/webp',bytes:bytes.toString('base64')}
  const audio={type:'audio',mime:'audio/ogg',bytes:Buffer.from('OggSdata').toString('base64')}
  assert.equal(parseTransferOutputs([sticker,audio]).outputs[0].bytes.length,soundStickerMaxBytes)
  assert.equal(parseTransferOutputs([sticker]).outputs[0].bytes.length,soundStickerMaxBytes)
  const tooLargeBytes=Buffer.alloc(soundStickerMaxBytes+1)
  webp('ANIM','ANMF').copy(tooLargeBytes)
  const tooLarge={...sticker,bytes:tooLargeBytes.toString('base64')}
  assert.throws(()=>parseTransferOutputs([tooLarge,audio]),/900 KB|limite/i)
  const animatedTooLargeBytes=Buffer.alloc(animatedStickerMaxBytes+1)
  webp('ANIM','ANMF').copy(animatedTooLargeBytes)
  const animatedTooLarge={...sticker,bytes:animatedTooLargeBytes.toString('base64')}
  assert.throws(()=>parseTransferOutputs([animatedTooLarge]),/limite/i)
})

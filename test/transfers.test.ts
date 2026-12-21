import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeTransferCode, parseTransferOutputs, transferCodeHash } from '../src/transfers.ts'

function webp(...chunks: string[]) {
  const bytes = Buffer.alloc(12 + chunks.length*8)
  bytes.write('RIFF', 0)
  bytes.writeUInt32LE(bytes.length-8,4)
  bytes.write('WEBP', 8)
  chunks.forEach((tag,index)=>bytes.write(tag,12+index*8))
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

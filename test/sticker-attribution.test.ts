import assert from 'node:assert/strict'
import test from 'node:test'
import {bindStickerAudio,prepareStickerAttribution} from '../src/media.ts'

function webpChunk(type:string,data:Buffer){
  const header=Buffer.alloc(8)
  header.write(type,0,4,'ascii')
  header.writeUInt32LE(data.length,4)
  return Buffer.concat([header,data,Buffer.alloc(data.length&1)])
}

function webp(){
  const body=webpChunk('VP8X',Buffer.alloc(10))
  const header=Buffer.alloc(12)
  header.write('RIFF',0,4,'ascii')
  header.writeUInt32LE(4+body.length,4)
  header.write('WEBP',8,4,'ascii')
  return Buffer.concat([header,body])
}

test('a descrição da figurinha inclui o link do site em mídia nova e legada',()=>{
  const source=webp()
  const audio=Buffer.alloc(64)
  audio.write('OggS',0,4,'ascii')
  audio.write('OpusHead',30,8,'ascii')
  for(const sticker of [prepareStickerAttribution(source),bindStickerAudio(source,audio)]){
    assert.ok(sticker.includes(Buffer.from('https://figuraria.onrender.com')))
    assert.ok(sticker.includes(Buffer.from('produzida por')))
  }
})

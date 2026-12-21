import assert from 'node:assert/strict'
import test from 'node:test'
import {ConversionQueue} from '../src/conversion-queue.ts'
import {tuneStickerProfile,lowerStickerProfile,nextOversizedProfile,preferCompactSticker,sameStickerProfile,stickerProfiles} from '../src/sticker-encoding-plan.ts'

test('bot recebe prioridade sem deixar pedidos normais esperando indefinidamente',async()=>{
  const queue=new ConversionQueue()
  const first=await queue.acquire()
  const order:string[]=[]
  const job=(name:string,priority=false)=>queue.acquire(priority).then(release=>{order.push(name);release();release()})
  const tasks=[job('normal-1'),job('bot-1',true),job('bot-2',true),job('bot-3',true),job('normal-2')]
  first()
  await Promise.all(tasks)
  assert.deepEqual(order,['bot-1','bot-2','normal-1','bot-3','normal-2'])
})

test('ajusta qualidade para cima e para baixo sem alterar a duração',()=>{
  const original={fps:20,detail:512,quality:58}
  for(const long of [false,true]){
    const smaller=tuneStickerProfile(original,20,long,1_500_000,499_744)
    const larger=tuneStickerProfile(original,20,long,100_000,499_744)
    assert.ok(smaller.quality<original.quality||smaller.detail<original.detail||smaller.fps<original.fps)
    assert.ok(larger.quality>original.quality)
    const timeout=lowerStickerProfile(original,20,long,true)
    assert.ok(timeout&&timeout.fps<original.fps)
    assert.ok(sameStickerProfile(original,{...original,quality:59}))
    assert.ok(stickerProfiles(20,long).length>1)
  }
})

test('arquivo de 534 KB ainda tem uma opção que preserva os quadros por segundo',()=>{
  const current={fps:6,detail:96,quality:5}
  const next=nextOversizedProfile(current,20,true,534_274,499_744)
  assert.deepEqual(next,{fps:6,detail:80,quality:11})
})

test('vídeos difíceis começam com a área visível ampliada e preservam a fluidez',()=>{
  const full={fps:15,detail:320,quality:35}
  assert.equal(preferCompactSticker(full,20),full)
  const compact=preferCompactSticker({fps:4,detail:48,quality:37},20)
  assert.deepEqual(compact,{fps:12,detail:144,pictureSize:256,quality:28})
  assert.equal(preferCompactSticker(compact,20),compact)
})

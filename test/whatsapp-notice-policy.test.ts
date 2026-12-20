import test from 'node:test'
import assert from 'node:assert/strict'
import {AutomaticTextDedup,claimPromotionNotice,automaticReplyDelayMs,promotionCooldownMs,
  getAutomaticReplyDelayMs,setAutomaticReplyDelaySeconds} from '../src/whatsapp-notice-policy.ts'

test('atraso aceita segundos inteiros e rejeita valores inválidos',()=>{
  try{
    assert.equal(getAutomaticReplyDelayMs(),5000)
    setAutomaticReplyDelaySeconds(12)
    assert.equal(getAutomaticReplyDelayMs(),12000)
    for(const value of [-1,61,1.5,'5',null])assert.throws(()=>setAutomaticReplyDelaySeconds(value))
    assert.equal(getAutomaticReplyDelayMs(),12000)
  }finally{setAutomaticReplyDelaySeconds(5)}
})

test('text deduplication is scoped to the conversation and expires',()=>{
  const dedup=new AutomaticTextDedup()
  assert.equal(dedup.claim('a','oi',1000),true)
  assert.equal(dedup.claim('a','oi',2000),false)
  assert.equal(dedup.claim('b','oi',2000),true)
  assert.equal(dedup.claim('a','outro',2000),true)
  dedup.release('a','oi')
  assert.equal(dedup.claim('a','oi',2000),true)
  assert.equal(dedup.claim('a','oi',12000),true)
})

test('promotion is sent once across Brazilian phone variants',async()=>{
  const previous=process.env.LOCAL_WHATSAPP_REMOTE_ADMIN
  delete process.env.LOCAL_WHATSAPP_REMOTE_ADMIN
  try{
    assert.equal(await claimPromotionNotice('5584988367303'),true)
    assert.equal(await claimPromotionNotice('558488367303'),false)
    assert.equal(await claimPromotionNotice('5585988367303'),true)
    assert.equal(automaticReplyDelayMs,5000)
    assert.equal(promotionCooldownMs,86_400_000)
  }finally{
    if(previous===undefined)delete process.env.LOCAL_WHATSAPP_REMOTE_ADMIN
    else process.env.LOCAL_WHATSAPP_REMOTE_ADMIN=previous
  }
})

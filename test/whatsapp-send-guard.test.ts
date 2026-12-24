import assert from 'node:assert/strict'
import test from 'node:test'
import { WhatsAppSendGuard } from '../src/whatsapp-send-guard.ts'

test('starts only one send at a time with an interval between sends', async () => {
  const guard = new WhatsAppSendGuard()
  const starts: number[] = []
  await Promise.all([1, 2].map(() => guard.send(async () => {
    starts.push(Date.now())
  })))
  assert.equal(starts.length, 2)
  assert.ok(starts[1] - starts[0] >= 1_490)
})

test('429 rejects the affected send and keeps other requests in the normal queue', async () => {
  const guard = new WhatsAppSendGuard()
  const firstSend = guard.send(async () => { throw { output: { statusCode: 429 } } })
  const nextSend = guard.send(async () => 'sent')
  const results = await Promise.allSettled([firstSend, nextSend])
  assert.equal(results[0].status, 'rejected')
  assert.deepEqual(results[1], { status: 'fulfilled', value: 'sent' })
})

test('notice intervals apply only to the same conversation and type of notice', t => {
  const clock = t.mock.method(Date, 'now', () => 1_000)
  const guard = new WhatsAppSendGuard()
  assert.equal(guard.claimNotice('group:one', 900_000), true)
  assert.equal(guard.claimNotice('group:one', 900_000), false)
  assert.equal(guard.claimNotice('group:two', 900_000), true)
  assert.equal(guard.claimNotice('offer:one', 600_000), true)
  clock.mock.mockImplementation(() => 601_000)
  assert.equal(guard.claimNotice('offer:one', 600_000), true)
  assert.equal(guard.claimNotice('group:one', 900_000), false)
})

test('a limpeza progride quando há respostas normais esperando',async()=>{
  const guard=new WhatsAppSendGuard()
  const started:string[]=[]
  const send=(value:string,priority:'normal'|'background'='normal')=>guard.send(async()=>{started.push(value)},priority)
  const work=[send('normal-1'),send('cleanup','background'),...Array.from({length:5},(_,n)=>send('normal-'+(n+2)))]
  await Promise.all(work)
  assert.deepEqual(started,['normal-1','normal-2','normal-3','normal-4','cleanup','normal-5','normal-6'])
})

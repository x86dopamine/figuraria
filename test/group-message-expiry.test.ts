import assert from 'node:assert/strict'
import test from 'node:test'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {groupMessageExpiryAt,groupMessageRetentionMs,isFreshGroupCleanupEvent} from '../src/group-message-expiry.ts'

test('mensagem de grupo vence 30 minutos depois do horário de envio',()=>{
  assert.equal(groupMessageRetentionMs,30*60_000)
  const sentAt=1_700_000_000_000
  assert.equal(groupMessageExpiryAt(sentAt),sentAt+groupMessageRetentionMs)
  assert.equal(groupMessageExpiryAt(sentAt/1000),sentAt+groupMessageRetentionMs)
  assert.equal(groupMessageExpiryAt(Number.NaN,1234),1234+groupMessageRetentionMs)
  assert.equal(isFreshGroupCleanupEvent(sentAt/1000,sentAt+60_000),true)
  assert.equal(isFreshGroupCleanupEvent(sentAt,sentAt+300_001),false)
  assert.equal(isFreshGroupCleanupEvent(undefined,sentAt),false)
})

test('fila persistente libera mensagens vencidas, aplica retentativa e remove após confirmar',()=>{
  const directory=mkdtempSync(join(tmpdir(),'figuraria-message-expiry-'))
  const moduleUrl=new URL('../src/group-message-expiry.ts',import.meta.url).href
  const script=`
    import assert from 'node:assert/strict'
    const m=await import(${JSON.stringify(moduleUrl)})
    const now=1_700_000_000_000
    const key={remoteJid:'120363000000000000@g.us',id:'MSG-1',fromMe:false,participant:'5584123456789@s.whatsapp.net'}
    const expiry=now+m.groupMessageRetentionMs
    await m.scheduleGroupMessageExpiry(key,now)
    await m.scheduleGroupMessageExpiry(key,now+10_000)
    assert.equal((await m.claimExpiredGroupMessageExpirations(expiry-1)).length,0)
    const first=await m.claimExpiredGroupMessageExpirations(expiry)
    assert.equal(first.length,1)
    assert.deepEqual(first[0].key,key)
    assert.equal(first[0].attempts,1)
    await m.retryGroupMessageExpiry(key.remoteJid,key.id,first[0].attempts,expiry)
    assert.equal((await m.claimExpiredGroupMessageExpirations(expiry+4_999)).length,0)
    const retry=await m.claimExpiredGroupMessageExpirations(expiry+5_000)
    assert.equal(retry.length,1)
    assert.equal(retry[0].attempts,2)
    await m.completeGroupMessageExpiry(key.remoteJid,key.id)
    assert.equal((await m.claimExpiredGroupMessageExpirations(expiry+100_000)).length,0)
    const old={...key,id:'MSG-OLD'}
    await m.scheduleGroupMessageExpiry(old,now-m.groupMessageRetentionMs-1)
    const overdue=await m.claimExpiredGroupMessageExpirations(now,10)
    assert.equal(overdue.length,1)
    assert.equal(overdue[0].messageId,'MSG-OLD')
    await m.completeGroupMessageExpiry(old.remoteJid,old.id)
    const stalled={...key,id:'MSG-STALLED'}
    const recent={...key,id:'MSG-RECENT'}
    await m.scheduleGroupMessageExpiry(stalled,now-3*60*60_000)
    await m.scheduleGroupMessageExpiry(recent,now)
    assert.equal(await m.discardStalledGroupMessageExpirations(now),1)
    assert.equal((await m.claimExpiredGroupMessageExpirations(now)).length,0)
    assert.equal((await m.claimExpiredGroupMessageExpirations(expiry))[0].messageId,recent.id)
  `
  try{
    const result=spawnSync(process.execPath,['--input-type=module','-e',script],{
      cwd:directory,encoding:'utf8',env:{...process.env,NODE_ENV:'test',DATABASE_URL:''}
    })
    assert.equal(result.status,0,result.stderr||result.error?.message)
  }finally{rmSync(directory,{recursive:true,force:true})}
})

test('a limpeza ignora eventos de revogação sem confundir mídia com evento de sistema',async()=>{
  const {isGroupControlContent}=await import('../src/group-moderation.ts')
  assert.equal(isGroupControlContent({protocolMessage:{type:0}}),true)
  assert.equal(isGroupControlContent({senderKeyDistributionMessage:{}}),true)
  assert.equal(isGroupControlContent({senderKeyDistributionMessage:{},stickerMessage:{}}),false)
  assert.equal(isGroupControlContent({conversation:'FGN-CODIGO'}),false)
})

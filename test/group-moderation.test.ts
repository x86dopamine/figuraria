import assert from 'node:assert/strict'
import test from 'node:test'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {FreeTrialModerationState,freeTrialModerationFloodLimit,freeTrialModerationFloodWindowMs,freeTrialModerationStrikeWindowMs,freeTrialModerationGraceLimit,freeTrialModerationWarningLimit,isWhatsAppGroupSystemEvent,classifyGroupMessage} from '../src/group-moderation.ts'

test('ignora eventos de entrada e saída sem ignorar mensagens comuns',()=>{
  assert.equal(isWhatsAppGroupSystemEvent({messageStubType:27,messageStubParameters:['user joined']}),true)
  assert.equal(isWhatsAppGroupSystemEvent({messageStubType:32,messageStubParameters:['user left']}),true)
  assert.equal(isWhatsAppGroupSystemEvent({message:{conversation:'olá'}}),false)
  assert.equal(isWhatsAppGroupSystemEvent({message:{conversation:'mensagem paralela'}}),false)
  assert.equal(isWhatsAppGroupSystemEvent(null),false)
})

test('reconhece figurinhas comuns e com som mesmo com metadados de controle',()=>{
  const sticker={stickerMessage:{audioMessage:{seconds:7}}}
  const soundSticker={audioStickerMessage:{message:sticker}}
  const protocolMessage={type:0}

  assert.equal(classifyGroupMessage({message:{stickerMessage:{}}},{stickerMessage:{}}),'sticker')
  assert.equal(classifyGroupMessage({message:soundSticker},soundSticker),'sticker')
  assert.equal(classifyGroupMessage({message:{...soundSticker,protocolMessage}}, {protocolMessage}),'sticker')
  assert.equal(classifyGroupMessage({
    messageStubType:2,
    message:{ephemeralMessage:{message:{associatedChildMessage:{message:soundSticker}}}},
  },undefined),'sticker')
})

test('não confunde avisos do WhatsApp ou figurinhas citadas com novos envios',()=>{
  const quotedSticker={stickerMessage:{}}
  const reaction={reactionMessage:{contextInfo:{quotedMessage:quotedSticker}}}
  assert.equal(classifyGroupMessage({messageStubType:27},undefined),'control')
  assert.equal(classifyGroupMessage({messageStubType:32},undefined),'control')
  assert.equal(classifyGroupMessage({messageStubType:2},undefined),'control')
  assert.equal(classifyGroupMessage({message:{protocolMessage:{type:0}}},{protocolMessage:{type:0}}),'control')
  assert.equal(classifyGroupMessage({message:reaction},reaction),'control')
  const request={extendedTextMessage:{text:'.indicar',contextInfo:{quotedMessage:quotedSticker}}}
  assert.equal(classifyGroupMessage({message:request},request),'message')
})

test('detecta flood por participante sem contar eventos duplicados',()=>{
  const state=new FreeTrialModerationState()
  const group='120363000000000000@g.us',participant='5584123456789@s.whatsapp.net'
  const now=1_700_000_000_000
  for(let i=1;i<freeTrialModerationFloodLimit;i++)assert.equal(state.recordGroupMessage(group,participant,'MSG-'+i,now+i*100),false)
  assert.equal(state.recordGroupMessage(group,participant,'MSG-5',now+500),false)
  assert.equal(state.recordGroupMessage(group,participant,'MSG-6',now+600),true)
  assert.equal(state.recordGroupMessage(group,participant,'MSG-6',now+700),false)
  assert.equal(state.recordGroupMessage(group,'5584999999999@s.whatsapp.net','MSG-7',now+700),false)
  assert.equal(state.recordGroupMessage(group,participant,'MSG-7',now+freeTrialModerationFloodWindowMs+601),false)
  state.markBanned(group,participant)
  assert.equal(state.isBanned(group,participant),true)
  assert.equal(state.recordGroupMessage(group,participant,'MSG-8',now+freeTrialModerationFloodWindowMs+2),false)
})

test('mantém escalada de avisos em memória e reinicia após 24 horas',()=>{
  const state=new FreeTrialModerationState()
  const group='120363000000000000@g.us',participant='5584123456789@s.whatsapp.net'
  const now=1_700_000_000_000
  assert.equal(state.recordOffTopic(group,participant,now),1)
  assert.equal(state.recordOffTopic(group,participant,now+1),2)
  assert.equal(state.recordOffTopic(group,participant,now+2),3)
  for(let count=4;count<=freeTrialModerationGraceLimit+freeTrialModerationWarningLimit;count++)
    assert.equal(state.recordOffTopic(group,participant,now+count),count)
  assert.equal(state.recordOffTopic(group,participant,now+freeTrialModerationStrikeWindowMs+1),1)
})

test('persiste avis e reseta a janela de 24 horas',()=>{
  const directory=mkdtempSync(join(tmpdir(),'figuraria-group-moderation-'))
  const moduleUrl=new URL('../src/group-moderation.ts',import.meta.url).href
  const script=`
    import assert from 'node:assert/strict'
    const m=await import(${JSON.stringify(moduleUrl)})
    const group='120363000000000000@g.us',participant='5584123456789@s.whatsapp.net'
    const now=1_700_000_000_000
    for(let count=1;count<m.freeTrialModerationGraceLimit+m.freeTrialModerationWarningLimit;count++){
      const result=await m.registerFreeTrialOffTopicStrike(group,participant,now+count)
      assert.equal(result.strikes,count)
      assert.equal(result.shouldBan,false)
    }
    const beforeRemoval=await m.registerFreeTrialOffTopicStrike(group,participant,now+m.freeTrialModerationGraceLimit+m.freeTrialModerationWarningLimit)
    assert.equal(beforeRemoval.strikes,m.freeTrialModerationGraceLimit+m.freeTrialModerationWarningLimit)
    assert.equal(beforeRemoval.shouldBan,false)
    const next=await m.registerFreeTrialOffTopicStrike(group,participant,now+m.freeTrialModerationGraceLimit+m.freeTrialModerationWarningLimit+1)
    assert.equal(next.strikes,m.freeTrialModerationGraceLimit+m.freeTrialModerationWarningLimit+1)
    assert.equal(next.shouldBan,true)
    const reset=await m.registerFreeTrialOffTopicStrike(group,participant,now+m.freeTrialModerationStrikeWindowMs+5)
    assert.equal(reset.strikes,1)
    assert.equal(reset.shouldBan,false)
  `
  try{
    const result=spawnSync(process.execPath,['--input-type=module','-e',script],{
      cwd:directory,encoding:'utf8',env:{...process.env,NODE_ENV:'test',DATABASE_URL:''}
    })
    assert.equal(result.status,0,result.stderr||result.error?.message)
  }finally{rmSync(directory,{recursive:true,force:true})}
})

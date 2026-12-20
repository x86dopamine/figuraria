import assert from 'node:assert/strict'
import test from 'node:test'
import {createHash} from 'node:crypto'
import {CaktoStore} from '../src/cakto.ts'
import {channelCanPublish,channelInviteCode,processChannelPost} from '../src/channel-publishing.ts'

test('Canal Figuraria: valida o link do canal e rejeita outros destinos',()=>{
  assert.equal(channelInviteCode('https://whatsapp.com/channel/0029VbDx0HH7NoZsxiZuib3B'),'0029VbDx0HH7NoZsxiZuib3B')
  assert.equal(channelInviteCode('https://www.whatsapp.com/channel/0029VbDx0HH7NoZsxiZuib3B/'),'0029VbDx0HH7NoZsxiZuib3B')
  assert.equal(channelInviteCode('https://example.com/channel/0029VbDx0HH7NoZsxiZuib3B'),null)
  assert.equal(channelInviteCode('https://whatsapp.com/channel/../../admin'),null)
  assert.equal(channelInviteCode('not a URL'),null)
})

test('Canal Figuraria: só OWNER e ADMIN podem publicar',()=>{
  assert.equal(channelCanPublish('OWNER'),true)
  assert.equal(channelCanPublish('ADMIN'),true)
  assert.equal(channelCanPublish('SUBSCRIBER'),false)
  assert.equal(channelCanPublish('GUEST'),false)
  assert.equal(channelCanPublish(undefined),false)
})

test('Canal Figuraria: mantém a fila sem permissão e publica a figurinha quando o bot é admin',async()=>{
  const previous=process.env.FIGURARIA_CHANNEL_OWNER_WALLET_HASH
  const store=new CaktoStore(':memory:')
  try{
    const owner=store.createLifetimeCode()
    process.env.FIGURARIA_CHANNEL_OWNER_WALLET_HASH=createHash('sha256').update(owner).digest('hex')
    const outputs=[{type:'sticker',bytes:Buffer.from('RIFF0000WEBPsticker')}]
    const receiptId=store.receipt(owner,outputs)
    store.finish(store.reserve(owner),true,{wallet:owner,receiptId,outputs})
    let published=0,isAdmin=false
    const sender={
      async channelStatus(){return isAdmin
        ?{canPublish:true,role:'ADMIN',state:'ready',target:{jid:'123@newsletter',role:'ADMIN'}}
        :{canPublish:false,role:'SUBSCRIBER',state:'admin-required'}},
      channelMessageId(){return 'MSG-CHANNEL-1'},
      async publishStickerToChannel(){published++},
      async publishTextToChannel(){throw Error('Publicação de texto inesperada.')},
    }
    assert.equal(await processChannelPost(store,sender),false)
    assert.equal(store.channelPostSummary().queued,1)
    isAdmin=true
    assert.equal(await processChannelPost(store,sender),true)
    assert.equal(published,1)
    assert.equal(store.channelPostSummary().published,1)
  }finally{
    store.db.close()
    if(previous===undefined)delete process.env.FIGURARIA_CHANNEL_OWNER_WALLET_HASH
    else process.env.FIGURARIA_CHANNEL_OWNER_WALLET_HASH=previous
  }
})


import test from 'node:test'
import assert from 'node:assert/strict'
import {WhatsAppStickerCommands,catalogStickerCode,stickerCommand} from '../src/whatsapp-commands.ts'

const owner='5584921769767',ownerJid=owner+'@s.whatsapp.net'
const outputs=[{type:'sticker',mime:'image/webp',bytes:Buffer.from('webp')},{type:'audio',mime:'audio/ogg',bytes:Buffer.from('opus')}] as any
const msg=(id:string,text:string,phone:string)=>({key:{id,fromMe:false,remoteJid:phone+'@s.whatsapp.net'},message:{conversation:text}})
function fixture(options:{allowed?:boolean,pack?:boolean,failSend?:boolean}={}){
  const sent:any[]=[],texts:string[]=[],published:any[]=[],finished:any[]=[],reserved:string[]=[]
  const commands=new WhatsAppStickerCommands({
    allowed:async()=>Boolean(options.allowed),
    hasPackage:async()=>Boolean(options.pack),
    reservePaid:async()=>{reserved.push('pack-reservation');return 'pack-reservation'},
    finishPaid:async(id,success)=>{finished.push({id,success});return success?9:10},
    download:async(_message,media)=>({...media,bytes:Buffer.from('video')}),
    convert:async()=>outputs,
    send:async(jid,items,seconds)=>{if(options.failSend)throw Error('delivery failed');sent.push({jid,items,seconds})},
    sendText:async(_jid,text)=>{texts.push(text)},
    report:()=>undefined,
    reserveGroupSom:async()=>({reservationId:'group'}),
    completeGroupSom:async()=>true,
    releaseGroupSom:async()=>undefined,
    publishCatalog:async(items,seconds)=>{published.push({items,seconds});return 'FIG-ABC123'},
    getCatalogSticker:async code=>code==='FIG-ABC123'?{outputs,seconds:8}:null
  })
  return {commands,sent,texts,published,finished,reserved}
}
const video=(id:string,duration=7)=>({key:{id,fromMe:false,remoteJid:ownerJid},message:{videoMessage:{mimetype:'video/mp4',fileLength:10,seconds:duration}}})

test('apenas o número autorizado publica o último .som concluído',async()=>{
  assert.equal(stickerCommand('.catalogo'),'catalogo')
  assert.equal(catalogStickerCode('.catalogo fig-abc123'),'FIG-ABC123')
  const f=fixture()
  const media=video('media')
  assert.equal(await f.commands.rememberMedia(media,ownerJid,owner,true,[]),true)
  await f.commands.handle(msg('som','.som',owner),ownerJid,owner,true,[])
  assert.equal(f.sent.length,0)
  assert.match(f.texts.at(-1)!,/Digite um tempo de 1 a 20 segundos/)
  await f.commands.handle(msg('duration','10',owner),ownerJid,owner,true,[])
  assert.equal(f.sent.length,1)
  assert.equal(f.sent[0].seconds,7)
  assert.match(f.texts.at(-1)!,/Envie \.catalogo/)
  await f.commands.handle(msg('publish','.catalogo',owner),ownerJid,owner,true,[])
  assert.equal(f.published.length,1)
  assert.equal(f.published[0].seconds,7)
  assert.match(f.texts.at(-1)!,/FIG-ABC123/)
  const other='5511999999999',otherJid=other+'@s.whatsapp.net',blocked=fixture()
  await blocked.commands.handle(msg('foreign','.catalogo',other),otherJid,other,true,[])
  assert.equal(blocked.published.length,0)
  assert.match(blocked.texts[0],/código recebido no site/)
})

test('resgate de código com Pacote 10 entrega e consome um crédito',async()=>{
  const phone='5511888888888',jid=phone+'@s.whatsapp.net',f=fixture({pack:true})
  await f.commands.handle(msg('redeem','.catalogo FIG-ABC123',phone),jid,phone,true,[])
  assert.equal(f.sent.length,1)
  assert.deepEqual(f.reserved,['pack-reservation'])
  assert.deepEqual(f.finished,[{id:'pack-reservation',success:true}])
  assert.match(f.texts.at(-1)!,/9 figurinhas/)
})

test('falha de entrega libera a reserva do Pacote 10',async()=>{
  const phone='5511888888888',jid=phone+'@s.whatsapp.net',f=fixture({pack:true,failSend:true})
  await f.commands.handle(msg('redeem-fail','.catalogo FIG-ABC123',phone),jid,phone,true,[])
  assert.equal(f.sent.length,0)
  assert.deepEqual(f.finished,[{id:'pack-reservation',success:false}])
  assert.match(f.texts.at(-1)!,/Não consegui enviar/)
})

test('código inexistente não consome crédito',async()=>{
  const phone='5511888888888',jid=phone+'@s.whatsapp.net',f=fixture({pack:true})
  await f.commands.handle(msg('redeem-missing','.catalogo FIG-FFFFAA',phone),jid,phone,true,[])
  assert.equal(f.reserved.length,0)
  assert.equal(f.finished.length,0)
  assert.match(f.texts.at(-1)!,/não existe mais/)
})

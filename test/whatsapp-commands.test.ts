import test from 'node:test'
import assert from 'node:assert/strict'
import {WhatsAppStickerCommands,liveStickerCommandEvent,liveNewsletterStickerCommandEvent,stickerCommandAuthorJids,stickerCommand,stickerDuration} from '../src/whatsapp-commands.ts'

const phone='5511999999999',own=phone+'@s.whatsapp.net',peer='5511888888888@s.whatsapp.net'
const stamp=()=>Math.floor(Date.now()/1000)
const msg=(id:string,text:string,fromMe=true,jid=own)=>({key:{id,fromMe,remoteJid:jid},message:{conversation:text},messageTimestamp:stamp()})
function fixture(allowed=true,paid=false){
  const texts:string[]=[],sends:any[]=[],downloads:any[]=[],conversions:any[]=[]
  let commands:WhatsAppStickerCommands
  let freeSomUsed=false
  let paidUsed=0,paidReserved=false
  commands=new WhatsAppStickerCommands({
    allowed:async number=>allowed&&number===phone,
    hasPackage:async()=>paid,
    reservePaid:async()=>{if(paidUsed>=10||paidReserved)throw Error('Seus créditos acabaram.');paidReserved=true;return 'paid-reservation'},
    finishPaid:async(_id,success)=>{if(paidReserved&&success)paidUsed++;paidReserved=false;return 10-paidUsed},
    download:async(message,media)=>{downloads.push(message);return {...media,bytes:Buffer.from('video')}},
    convert:async(...args)=>{conversions.push(args);return [{type:'sticker',mime:'image/webp',bytes:Buffer.from('sticker')},{type:'audio',mime:'audio/ogg',bytes:Buffer.from('audio')}]},
    send:async(jid,outputs,seconds)=>{sends.push({jid,outputs,seconds});commands.trackOutgoing('sent-sticker')},
    reserveGroupSom:async()=>freeSomUsed?{reason:'used'}:{reservationId:'free-som-reservation'},
    completeGroupSom:async()=>{freeSomUsed=true;return true},
    releaseGroupSom:async()=>{freeSomUsed=false},
    sendText:async(jid,text)=>{
      const id='sent-text-'+texts.length;commands.trackOutgoing(id);texts.push(text)
      assert.equal(commands.shouldInspect(msg(id,text,true,jid),jid,true),false,'automatic response echo cannot become a command')
    },
    report:error=>{throw error},
  })
  return {commands,texts,sends,downloads,conversions,get freeSomUsed(){return freeSomUsed},get paidUsed(){return paidUsed}}
}
const video=(id='caption',jid=own)=>({key:{id,fromMe:true,remoteJid:jid},message:{videoMessage:{caption:'.som',mimetype:'video/mp4',fileLength:5}},messageTimestamp:stamp()})

test('aceita variações de comandos e durações sem interpretar frases comuns',()=>{
  for(const text of ['som','Som','SOM','.Som','som.','!som','/som','\\som','barra som',' !SOM! '])assert.equal(stickerCommand(text),'som',text)
  for(const text of ['estática','.ESTATICA','!estática','/estatica'])assert.equal(stickerCommand(text),'estatica',text)
  for(const text of ['animada','!Animada','/ANIMADA'])assert.equal(stickerCommand(text),'animada',text)
  for(const text of ['cancelar','!CANCELAR','.cancelar'])assert.equal(stickerCommand(text),'cancelar',text)
  for(const text of ['10','10s','10 S','10 segundos','10 segundo','10 seg','10 segs.'])assert.equal(stickerDuration(text),10,text)
  for(const text of ['que som bonito','somente','som de música','!sombra','10abc','10.5']){
    assert.equal(stickerCommand(text),null,text);assert.equal(stickerDuration(text),null,text)
  }
})

test('comando e duração alternativos funcionam em uma conversa',async()=>{
  const f=fixture(),media=video('variant-video')
  media.message.videoMessage.caption='!SoM'
  await f.commands.handle(media,own,phone,true,[own])
  await f.commands.handle(msg('variant-time','10 segundos'),own,phone,true,[own])
  assert.equal(f.sends.length,1);assert.equal(f.sends[0].seconds,10)
})

test('Pacote 10 usa saldo pago no privado e avisa após cada criação',async()=>{
  const f=fixture(false,true),customer='5511888888888',jid=customer+'@s.whatsapp.net'
  for(let n=1;n<=10;n++){
    const incoming={...video('paid-video-'+n,jid),key:{id:'paid-video-'+n,fromMe:false,remoteJid:jid}}
    await f.commands.handle(incoming,jid,customer,true,[own])
    assert.match(f.texts.at(-1)!,/1 a 20 segundos/)
    await f.commands.handle(msg('paid-time-'+n,'20',false,jid),jid,customer,true,[own])
    assert.equal(f.paidUsed,n)
    assert.match(f.texts.at(-1)!,new RegExp(`Restam \\*${10-n} `))
  }
  assert.equal(f.freeSomUsed,false)
  await f.commands.handle({...video('paid-extra',jid),key:{id:'paid-extra',fromMe:false,remoteJid:jid}},jid,customer,true,[own])
  assert.equal(f.sends.length,10)
  assert.equal(f.paidUsed,10)
})

test('authorized account can send its own sound command, duration, and receive one sticker',async()=>{
  const f=fixture()
  assert.equal(f.commands.shouldInspect(video(),own,true),true)
  assert.equal(await f.commands.handle(video(),own,phone,true,[own]),true)
  assert.match(f.texts[0],/1 a 20 segundos/)
  assert.equal(f.commands.shouldInspect(msg('ordinary','Mensagem comum'),own,true),false)
  assert.equal(await f.commands.handle(msg('seconds','5'),own,phone,true,[own]),true)
  assert.equal(f.sends.length,1);assert.equal(f.sends[0].jid,own);assert.equal(f.sends[0].seconds,5)
  assert.deepEqual(f.sends[0].outputs.map((o:any)=>o.type),['sticker','audio'])
  assert.equal(f.conversions[0][7],5)
  await f.commands.handle(msg('seconds','5'),own,phone,true,[own]);assert.equal(f.sends.length,1)
  assert.equal(f.commands.shouldInspect(msg('sent-sticker','.som'),own,true),false)
})

test('som VIP envia o trecho de 20 segundos como uma figurinha com áudio',async()=>{
  const f=fixture()
  await f.commands.handle(video(),own,phone,true,[own])
  await f.commands.handle(msg('vip-duration','20'),own,phone,true,[own])
  assert.equal(f.conversions[0][8].singleLongSound,true)
  assert.deepEqual(f.sends.map(sent=>[sent.seconds,...sent.outputs.map((output:{type:string})=>output.type)]),
    [[20,'sticker','audio']])
})

test('own device commands are trusted even when its number is absent from the allowlist',async()=>{
  const f=fixture(false)
  const message=video('own-other-chat',peer)
  assert.deepEqual(stickerCommandAuthorJids(message,[own,'123@lid']),[own,'123@lid'])
  assert.equal(await f.commands.handle(message,peer,phone,true,[own]),true)
  assert.match(f.texts[0],/1 a 10 segundos/)
  assert.equal(f.downloads.length,1)
  const incoming=msg('incoming','.som',false,peer)
  assert.deepEqual(stickerCommandAuthorJids(incoming,[own]),[peer,''])
  assert.equal(await f.commands.handle(incoming,peer,'5511888888888',true,[own]),true)
  assert.match(f.texts.at(-1)!,/Envie o vídeo com \.som/)
})

test('private .som uses one free credit only after the sticker is sent',async()=>{
  const f=fixture(false),customer='5511888888888',jid=customer+'@s.whatsapp.net'
  const inboundVideo={key:{id:'customer-video-1',fromMe:false,remoteJid:jid},message:{videoMessage:{mimetype:'video/mp4',fileLength:5}},messageTimestamp:stamp()}
  assert.equal(await f.commands.rememberMedia(inboundVideo,jid,customer,true,[own]),true)
  assert.equal(await f.commands.handle(msg('customer-som-1','.som',false,jid),jid,customer,true,[own]),true)
  assert.match(f.texts.at(-1)!,/único uso grátis/)
  assert.match(f.texts.at(-1)!,/VIP vitalício.*20 segundos/)
  assert.equal(await f.commands.handle(msg('customer-duration-1','4',false,jid),jid,customer,true,[own]),true)
  assert.equal(f.sends.length,1);assert.equal(f.sends[0].jid,jid);assert.equal(f.sends[0].seconds,4)
  assert.equal(f.freeSomUsed,true)
  assert.match(f.texts.at(-1)!,/figurinha grátis foi entregue/)
  assert.match(f.texts.at(-1)!,/20 segundos/)
  assert.match(f.texts.at(-1)!,/R\$ 13,48 no PIX/)
  assert.ok(f.texts.at(-1)!.includes('https://pay.cakto.com.br/tcqdbwy_1444596?sck=pagina-de-vendas'))
  assert.ok(f.texts.at(-1)!.includes('https://pay.cakto.com.br/7iineny_1444616?sck=pagina-de-vendas'))
  assert.doesNotMatch(f.texts.at(-1)!,/callback=/)
  await f.commands.rememberMedia({...inboundVideo,key:{...inboundVideo.key,id:'customer-video-2'}},jid,customer,true,[own])
  assert.equal(await f.commands.handle(msg('customer-som-2','.som',false,jid),jid,customer,true,[own]),true)
  assert.match(f.texts.at(-1)!,/R\$ 13,48 no PIX/)
  assert.match(f.texts.at(-1)!,/33% OFF/)
  assert.ok(f.texts.at(-1)!.includes('https://pay.cakto.com.br/tcqdbwy_1444596?sck=pagina-de-vendas'))
  assert.ok(f.texts.at(-1)!.includes('https://pay.cakto.com.br/7iineny_1444616?sck=pagina-de-vendas'))
  assert.doesNotMatch(f.texts.at(-1)!,/callback=/)
  assert.equal(f.sends.length,1)
})

for(const command of ['estatica','animada'] as const){
  for(const inGroup of [false,true]){
    for(const vip of [false,true]){
      test(`.${command} atende ${vip?'VIP':'grátis'} ${inGroup?'no grupo':'no privado'}`,async()=>{
        const f=fixture(vip),jid=inGroup?'123@g.us':own
        const key={id:'source',fromMe:false,remoteJid:jid,...(inGroup?{participant:own}:{})}
        const message={key,message:command==='estatica'
          ?{imageMessage:{mimetype:'image/jpeg',fileLength:5}}
          :{videoMessage:{mimetype:'video/mp4',fileLength:5}},messageTimestamp:stamp()}
        assert.equal(await f.commands.rememberMedia(message,jid,phone,true,[peer],false,inGroup),true)
        assert.equal(await f.commands.handle(msg('create','.'+command,false,jid),jid,phone,true,[peer],false,inGroup),true)
        if(command==='animada'){
          assert.equal(f.freeSomUsed,false)
          assert.match(f.texts.at(-1)!,vip?/1 a 20 segundos/:/1 a 10 segundos/)
          await f.commands.handle(msg('length','5',false,jid),jid,phone,true,[peer],false,inGroup)
        }
        assert.equal(f.sends.length,1)
        assert.equal(f.freeSomUsed,!vip)
        assert.equal(f.conversions[0][2],'silent')
        assert.equal(f.conversions[0][3],command==='estatica'?'static':'source')
        if(!vip){
          const otherChat=inGroup?own:'123@g.us'
          await f.commands.handle({...video('different-format',otherChat),
            key:{id:'different-format',fromMe:false,remoteJid:otherChat}},otherChat,phone,true,[peer],false,!inGroup)
          assert.match(f.texts.at(-1)!,/crédito grátis já foi usado/)
          assert.equal(f.sends.length,1)
        }
      })
    }
  }
}

test('authorized sender can issue the command immediately after sending media',async()=>{
  const f=fixture()
  const media={key:{id:'media-first',fromMe:true,remoteJid:own},message:{videoMessage:{mimetype:'video/mp4',fileLength:5}},messageTimestamp:stamp()}
  assert.equal(await f.commands.rememberMedia(media,own,phone,true,[own]),true)
  assert.equal(await f.commands.handle(msg('command-after-media','.som'),own,phone,true,[own]),true)
  assert.match(f.texts[0],/1 a 20 segundos/)
  await f.commands.handle(msg('duration-after-media','4'),own,phone,true,[own])
  assert.equal(f.sends.length,1);assert.equal(f.sends[0].seconds,4)
  assert.deepEqual(f.sends[0].outputs.map((o:any)=>o.type),['sticker','audio'])
})

test('own command in another private conversation replies to that conversation',async()=>{
  const f=fixture()
  await f.commands.handle(video('other-chat',peer),peer,phone,true,[own])
  await f.commands.handle(msg('other-duration','3',true,peer),peer,phone,true,[own])
  assert.equal(f.sends.length,1);assert.equal(f.sends[0].jid,peer)
})

test('fresh own-device append events are accepted, history and incoming append are rejected',()=>{
  const now=Date.now(),connectedAt=now-10_000
  const fresh=msg('fresh','.som')
  assert.equal(liveStickerCommandEvent(fresh,'append',connectedAt,now),true)
  assert.equal(liveStickerCommandEvent({...fresh,messageTimestamp:{toNumber:()=>stamp()}},'append',connectedAt,now),true)
  assert.equal(liveStickerCommandEvent(fresh,'notify',connectedAt,now),true)
  const old={...fresh,messageTimestamp:Math.floor((connectedAt-60_000)/1000)}
  assert.equal(liveStickerCommandEvent(old,'append',connectedAt,now),false)
  assert.equal(liveStickerCommandEvent(old,'notify',connectedAt,now),false)
  assert.equal(liveStickerCommandEvent({...fresh,key:{...fresh.key,fromMe:false}},'append',connectedAt,now),false)
  assert.equal(liveStickerCommandEvent({...fresh,messageTimestamp:NaN},'append',connectedAt,now),false)
})

test('self-chat quoted own media retains its fromMe key for download',async()=>{
  const f=fixture()
  const message={key:{id:'quoted',fromMe:true,remoteJid:own},message:{extendedTextMessage:{text:'.som',contextInfo:{stanzaId:'original',quotedMessage:{videoMessage:{mimetype:'video/mp4',fileLength:5}}}}},messageTimestamp:stamp()}
  await f.commands.handle(message,own,phone,true,[own])
  assert.equal(f.downloads[0].key.fromMe,true);assert.equal(f.downloads[0].key.id,'original')
  await f.commands.handle(msg('cancel','.cancelar'),own,phone,true,[own])
})


test('admin channel updates can use .som even when WhatsApp marks the newsletter event as not-from-me',async()=>{
  const f=fixture()
  const channel='0029VbDx0HH7NoZsxiZuib3B@newsletter'
  const media={key:{id:'channel-video',fromMe:false,remoteJid:channel},message:{videoMessage:{caption:'.som',mimetype:'video/mp4',fileLength:5}},messageTimestamp:stamp()}
  assert.equal(liveNewsletterStickerCommandEvent(media,'append',Date.now()-1000),true)
  assert.equal(liveNewsletterStickerCommandEvent(media,'append',Date.now()+1000_000),false)
  assert.equal(f.commands.shouldInspect(media,channel,true),false,'newsletter commands stay opt-in')
  assert.equal(f.commands.shouldInspect(media,channel,true,true),true)
  assert.equal(await f.commands.handle(media,channel,'',true,[own],true),true)
  assert.match(f.texts[0],/1 a 10 segundos/)
  const duration={key:{id:'channel-duration',fromMe:false,remoteJid:channel},message:{conversation:'5'},messageTimestamp:stamp()}
  assert.equal(await f.commands.handle(duration,channel,'',true,[own],true),true)
  assert.equal(f.sends.length,1);assert.equal(f.sends[0].jid,channel);assert.equal(f.sends[0].seconds,5)
  assert.deepEqual(f.sends[0].outputs.map((o:any)=>o.type),['sticker','audio'])
})


for(const command of ['som','animada']){
  test(`.${command} informa o limite correto para cada acesso`,async()=>{
    for(const unlimited of [false,true]){
      const f=fixture(unlimited)
      const media=video('experimental-duration',own)
      media.message.videoMessage.caption='.'+command
      assert.equal(await f.commands.handle(media,own,phone,true,[own]),true)
      assert.match(f.texts[0],unlimited?/1 a 20 segundos/:/1 a 10 segundos/)
      await f.commands.handle(msg('experimental-too-long','21'),own,phone,true,[own])
      assert.equal(f.conversions.length,0)
      await f.commands.handle(msg('experimental-20','20'),own,phone,true,[own])
      if(!unlimited){
        assert.equal(f.conversions.length,0)
        await f.commands.handle(msg('ordinary-10','10'),own,phone,true,[own])
      }
      assert.equal(f.sends[0].seconds,unlimited?20:10)
      assert.equal(f.conversions[0][8].maxDurationSeconds,unlimited?20:10)
    }
  })
}

test('no grupo, só número ilimitado pode converter 20 segundos e o grátis fica intacto',async()=>{
  const group='123@g.us',ownJids=[peer],participant=phone+'@s.whatsapp.net'
  for(const unlimited of [false,true]){
    const f=fixture(unlimited)
    const media=video('group-experimental',group)
    const key={...media.key,fromMe:false,participant}
    assert.equal(await f.commands.handle({...media,key},group,phone,true,ownJids,false,true),true)
    const duration={...msg('group-duration','20',false,group),key:{...key,id:'group-duration'}}
    assert.equal(await f.commands.handle(duration,group,phone,true,ownJids,false,true),true)
    assert.equal(f.freeSomUsed,false)
    assert.equal(f.conversions.length,unlimited?1:0)
    if(unlimited)assert.equal(f.conversions[0][8].maxDurationSeconds,20)
    else assert.match(f.texts.at(-1)!,/1 a 10 segundos/)
  }
})

test('group and channel commands remain outside private command scope',()=>{
  const f=fixture()
  assert.equal(f.commands.shouldInspect(video('group','123@g.us'),'123@g.us',true),false)
  assert.equal(f.commands.shouldInspect(video('channel','123@newsletter'),'123@newsletter',true),false)
})

test('fila processa uma criação por vez e prioriza números autorizados',async()=>{
  let release!:()=>void
  let started!:()=>void
  const startedPromise=new Promise<void>(resolve=>{started=resolve})
  const gate=new Promise<void>(resolve=>{release=resolve})
  const order:string[]=[]
  const commands=new WhatsAppStickerCommands({
    allowed:async number=>number===phone,
    download:async(_message,media)=>({...media,bytes:Buffer.from('video')}),
    convert:async()=>[{type:'sticker',mime:'image/webp',bytes:Buffer.from('sticker')},{type:'audio',mime:'audio/ogg',bytes:Buffer.from('audio')}],
    send:async jid=>{
      order.push(jid)
      if(order.length===1){started();await gate}
    },
    sendText:async()=>{},
    report:error=>{throw error},
    reserveGroupSom:async()=>({reservationId:'free'}),
    completeGroupSom:async()=>true,
    releaseGroupSom:async()=>{},
  })
  const submit=(id:string,number:string)=>{
    const jid=number+'@s.whatsapp.net'
    const media={...video(id,jid),key:{id,fromMe:false,remoteJid:jid},
      message:{videoMessage:{caption:'.som',mimetype:'video/mp4',fileLength:5}}}
    return commands.handle(media,jid,number,true,[])
  }
  // Free users can use .som; use .som with an audio output for those requests.
  const first=submit('first',phone)
  await new Promise(resolve=>setImmediate(resolve))
  const duration=(number:string,id:string)=>commands.handle(msg(id,'5',false,number+'@s.whatsapp.net'),number+'@s.whatsapp.net',number,true,[])
  const firstResult=duration(phone,'first-duration')
  await startedPromise
  const free='5511777777777',vip='5511666666666'
  // The panel's authorized number is represented by the fixture's phone.
  const freeSubmit=submit('free',free)
  await new Promise(resolve=>setImmediate(resolve))
  const freeResult=duration(free,'free-duration')
  await new Promise(resolve=>setImmediate(resolve))
  const vipSubmit=submit('vip',phone)
  await new Promise(resolve=>setImmediate(resolve))
  const vipResult=duration(phone,'vip-duration')
  await new Promise(resolve=>setImmediate(resolve))
  release()
  await Promise.all([first,firstResult,freeSubmit,freeResult,vipSubmit,vipResult])
  assert.deepEqual(order,[phone+'@s.whatsapp.net',phone+'@s.whatsapp.net',free+'@s.whatsapp.net'])
})

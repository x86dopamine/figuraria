import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp,rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join,resolve,dirname,basename } from 'node:path'
import { LocalOrders,LocalOrderFlow,defaultPolicy,type LocalTransport,type MessageRef } from '../src/local-orders.ts'

const now=1_800_000_000_000
const jid='5585999999999@s.whatsapp.net'
const ref:MessageRef={key:{id:'request-1',remoteJid:jid,fromMe:false},messageTimestamp:now/1000}
test('resgate público exige confirmação da entrega e não expõe dados da conversa',async t=>{
  const {orders,flow,code}=setup();t.after(()=>orders.close())
  assert.deepEqual(orders.publicStatus(code),{state:'pending'})
  await flow.incoming(jid,code,ref)
  assert.deepEqual(orders.publicStatus(code),{state:'processing'})
  await flow.receipt('outbound-1',2)
  assert.deepEqual(orders.publicStatus(code),{state:'processing'})
  await flow.receipt('outbound-1',3)
  assert.deepEqual(orders.publicStatus(code),{state:'redeemed'})
  assert.deepEqual(orders.publicStatus('FIG-AAAA-AAAA'),{state:'unavailable'})
})
function setup(overrides:Partial<LocalTransport>={},options:Partial<typeof defaultPolicy>={}){
  const orders=new LocalOrders(':memory:',()=>now)
  let outbound=0
  const calls:{type:string,jid?:string,refs?:MessageRef[],content?:unknown}[]=[]
  const io:LocalTransport={prepare:async()=>{calls.push({type:'prepare'});return {stickerMessage:{}}},
    relay:async(target,content)=>{calls.push({type:'send',jid:target,content})},archive:async(target,refs)=>{calls.push({type:'archive',jid:target,refs})},
    messageId:()=> `outbound-${++outbound}`,...overrides}
  const flow=new LocalOrderFlow(orders,io,{...defaultPolicy,...options,excluded:options.excluded??new Set()},async()=>{})
  const code=orders.create([{type:'sticker',mime:'image/webp',bytes:Buffer.from('RIFF0000WEBPdata')}])
  return {orders,flow,calls,code}
}

test('pedido só é arquivado após confirmação de entrega; servidor ACK e eventos repetidos não arquivam duas vezes',async t=>{
  const {orders,flow,calls,code}=setup();t.after(()=>orders.close())
  assert.equal(await flow.incoming(jid,code,ref),true)
  assert.deepEqual(calls.map(x=>x.type),['prepare','send'])
  await flow.receipt('outbound-1',2)
  assert.equal(calls.length,2)
  assert.equal(await flow.receipt('outbound-1',3),true)
  await flow.receipt('outbound-1',4)
  assert.deepEqual(calls.map(x=>x.type),['prepare','send','archive'])
  assert.equal(calls[2].jid,jid)
  assert.equal(calls[2].refs![0].key.fromMe,true)
  assert.deepEqual(calls[2].refs![1],ref)
  assert.equal(orders.find(code)!.state,'archived')
  assert.equal(orders.find(code)!.sticker,null)
})

test('mensagens pessoais, códigos inexistentes, grupos e mensagens antigas não geram resposta nem arquivamento',async t=>{
  const {orders,flow,calls,code}=setup();t.after(()=>orders.close())
  await flow.incoming(jid,'Oi, tudo bem?',ref)
  await flow.incoming(jid,'FIG-AAAA-AAAA',ref)
  const group='123@g.us'
  await flow.incoming(group,code,{...ref,key:{...ref.key,remoteJid:group}})
  await flow.incoming(jid,code,{...ref,messageTimestamp:now/1000-601})
  assert.equal(calls.length,0)
  assert.equal(orders.find(code)!.state,'pending')
})

test('duas cópias do evento e tentativa de outro contato não repetem o envio',async t=>{
  const {orders,flow,calls,code}=setup();t.after(()=>orders.close())
  await Promise.all([flow.incoming(jid,code,ref),flow.incoming(jid,code,ref)])
  const other='5511999999999@s.whatsapp.net'
  await flow.incoming(other,code,{...ref,key:{...ref.key,remoteJid:other}})
  assert.equal(calls.filter(x=>x.type==='send'&&(x.content as any)?.stickerMessage).length,1)
  assert.equal(orders.find(code)!.requester,jid)
})

test('novo envio de código resgatado responde no WhatsApp sem reenviar a figurinha nem repetir avisos do mesmo evento',async t=>{
  const {orders,flow,calls,code}=setup();t.after(()=>orders.close())
  await flow.incoming(jid,code,ref)
  await flow.receipt('outbound-1',3)
  const repeated={...ref,key:{...ref.key,id:'request-repeat'}}
  await Promise.all([flow.incoming(jid,code,repeated),flow.incoming(jid,code,repeated)])
  await flow.incoming(jid,code,ref)
  assert.equal(calls.filter(x=>x.type==='send').length,2)
  const messages=(calls as Array<{type:string,content?:any}>).filter(x=>x.type==='send').map(x=>x.content)
  assert.ok(messages[0].stickerMessage)
  assert.match(messages[1].extendedTextMessage.text,/Figurinha já resgatada/)
  assert.match(messages[1].extendedTextMessage.text,/uso único/)
  assert.equal(orders.find(code)!.state,'archived')
})

test('repetição enquanto aguarda confirmação avisa que o código está em uso sem afirmar entrega',async t=>{
  const {orders,flow,calls,code}=setup();t.after(()=>orders.close())
  await flow.incoming(jid,code,ref)
  await flow.incoming(jid,code,{...ref,key:{...ref.key,id:'waiting-repeat'}})
  const messages=(calls as Array<{type:string,content?:any}>).filter(x=>x.type==='send').map(x=>x.content)
  assert.equal(messages.length,2)
  assert.match(messages[1].extendedTextMessage.text,/já está em uso/)
  assert.doesNotMatch(messages[1].extendedTextMessage.text,/já resgatada/)
  assert.equal(orders.find(code)!.state,'waiting')
})

test('avisos respeitam o limite por contato e uma falha de envio não repete a resposta do mesmo evento',async t=>{
  const run=setup({}, {perFiveMinutes:2});t.after(()=>run.orders.close())
  await run.flow.incoming(jid,run.code,ref);await run.flow.receipt('outbound-1',3)
  await run.flow.incoming(jid,run.code,{...ref,key:{...ref.key,id:'repeat-1'}})
  await run.flow.incoming(jid,run.code,{...ref,key:{...ref.key,id:'repeat-2'}})
  assert.equal(run.calls.filter(x=>x.type==='send').length,2)
  assert.equal(run.orders.isServiceMessage('outbound-2'),true)
  const failed=setup();t.after(()=>failed.orders.close())
  await failed.flow.incoming(jid,failed.code,ref);await failed.flow.receipt('outbound-1',3)
  let attempts=0
  failed.flow.io.relay=async()=>{attempts++;throw Error('Conexão interrompida')}
  const repeat={...ref,key:{...ref.key,id:'failed-notice'}}
  await failed.flow.incoming(jid,failed.code,repeat)
  await failed.flow.incoming(jid,failed.code,repeat)
  assert.equal(attempts,1)
  assert.equal(failed.orders.find(failed.code)!.state,'archived')
})

test('dois pedidos no mesmo chat aguardam a última entrega e usam a última mensagem recebida no arquivamento',async t=>{
  let id=0
  const {orders,flow,calls,code}=setup({messageId:()=>`outbound-${++id}`});t.after(()=>orders.close())
  await flow.incoming(jid,code,ref)
  const second=orders.create([{type:'sticker',mime:'image/webp',bytes:Buffer.from('second-media')}])
  const last={...ref,key:{...ref.key,id:'request-2'}}
  await flow.incoming(jid,second,last)
  await flow.receipt('outbound-1',3)
  assert.equal(calls.filter(x=>x.type==='archive').length,0)
  await flow.receipt('outbound-2',3)
  const archives=calls.filter(x=>x.type==='archive')
  assert.equal(archives.length,1)
  assert.equal(archives[0].refs![0].key.id,'outbound-2')
  assert.equal(archives[0].refs![1].key.id,'request-2')
})

test('falha e resultado incerto não arquivam e não provocam reenvio automático',async t=>{
  for(const stage of ['prepare','relay'] as const){
    const {orders,flow,calls,code}=setup({[stage]:async()=>{throw Error('Falha de rede')}})
    t.after(()=>orders.close())
    await flow.incoming(jid,code,ref)
    await flow.incoming(jid,code,ref)
    assert.equal(calls.filter(x=>x.type==='archive').length,0)
    assert.equal(orders.find(code)!.state,stage==='prepare'?'failed':'uncertain')
  }
})

test('nova mensagem pessoal durante o pedido preserva a conversa na tela principal',async t=>{
  const {orders,flow,calls,code}=setup();t.after(()=>orders.close())
  await flow.incoming(jid,code,ref)
  await flow.incoming(jid,'Vamos conversar sobre outra coisa',{...ref,messageTimestamp:ref.messageTimestamp+1,key:{...ref.key,id:'personal-2'}})
  await flow.receipt('outbound-1',3)
  assert.equal(calls.filter(x=>x.type==='archive').length,0)
  assert.equal(orders.find(code)!.state,'kept')
})

test('mensagem pessoal enviada pelo operador durante o pedido também preserva a conversa',async t=>{
  const {orders,flow,calls,code}=setup();t.after(()=>orders.close())
  await flow.incoming(jid,code,ref)
  flow.activity(jid,ref.messageTimestamp+1)
  await flow.receipt('outbound-1',3)
  assert.equal(orders.find(code)!.state,'kept')
  assert.equal(calls.filter(x=>x.type==='archive').length,0)
})

test('contatos excluídos e arquivamento desativado continuam recebendo sem ocultar a conversa',async t=>{
  for(const options of [{excluded:new Set(['5585999999999'])},{archive:false}]){
    const {orders,flow,calls,code}=setup({},options);t.after(()=>orders.close())
    await flow.incoming(jid,code,ref);await flow.receipt('outbound-1',3)
    assert.equal(calls.filter(x=>x.type==='send').length,1)
    assert.equal(calls.filter(x=>x.type==='archive').length,0)
    assert.equal(orders.find(code)!.state,'kept')
  }
  const run=setup({}, {excluded:new Set(['5585999999999'])});t.after(()=>run.orders.close())
  const lid='123456789@lid'
  await run.flow.incoming(lid,run.code,{...ref,key:{...ref.key,remoteJid:lid,remoteJidAlt:jid}})
  await run.flow.receipt('outbound-1',3)
  assert.equal(run.orders.find(run.code)!.state,'kept')
})

test('falha no arquivamento e status de falha da entrega não repetem a figurinha',async t=>{
  const {orders,flow,calls,code}=setup({archive:async()=>{throw Error('Falha de sincronização')}});t.after(()=>orders.close())
  await flow.incoming(jid,code,ref);await flow.receipt('outbound-1',3)
  assert.equal(orders.find(code)!.state,'archive_failed')
  await flow.incoming(jid,code,ref)
  assert.equal(calls.filter(x=>x.type==='send').length,1)
  const failed=setup();t.after(()=>failed.orders.close())
  await failed.flow.incoming(jid,failed.code,ref);await failed.flow.receipt('outbound-1',0)
  assert.equal(failed.orders.find(failed.code)!.state,'failed')
  assert.equal(failed.calls.filter(x=>x.type==='archive').length,0)
})

test('expiração limpa a mídia e limite por contato impede rajadas sem afetar contatos diferentes',async t=>{
  let clock=now
  const expired=new LocalOrders(':memory:',()=>clock);t.after(()=>expired.close())
  const code=expired.create([{type:'sticker',mime:'image/webp',bytes:Buffer.from('data')}])
  clock+=600_001;expired.purge()
  assert.equal(expired.find(code)!.state,'expired');assert.equal(expired.find(code)!.sticker,null)
  const run=setup({}, {perFiveMinutes:1});t.after(()=>run.orders.close())
  await run.flow.incoming(jid,run.code,ref)
  const second=run.orders.create([{type:'sticker',mime:'image/webp',bytes:Buffer.from('another')}])
  await run.flow.incoming(jid,second,ref)
  assert.equal(run.calls.filter(x=>x.type==='send').length,1)
  assert.equal(run.orders.find(second)!.state,'pending')
})

test('fila persistente não reenvia um pedido com tentativa registrada após reiniciar',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'figuraria-local-test-'))
  t.after(async()=>{
    const target=resolve(dir),parent=resolve(tmpdir())
    assert.equal(dirname(target),parent);assert.ok(basename(target).startsWith('figuraria-local-test-'))
    await rm(target,{recursive:true,force:true})
  })
  const file=join(dir,'orders.sqlite')
  const first=new LocalOrders(file,()=>now)
  first.setSettings(true,false)
  const code=first.create([{type:'sticker',mime:'image/webp',bytes:Buffer.from('media')}])
  const order=first.claim(code,jid,ref)!
  first.attempted(order,'outbound-persisted',now);first.close()
  const restored=new LocalOrders(file,()=>now)
  assert.deepEqual(restored.settings(),{paused:true,archive:false})
  assert.equal(restored.find(code)!.state,'interrupted')
  assert.equal(restored.claim(code,jid,ref),undefined)
  assert.equal(restored.find(code)!.sticker,null)
  const repeat={...ref,key:{...ref.key,id:'persisted-repeat'}}
  assert.equal(restored.recordNotice(jid,repeat,'notice-persisted'),true)
  restored.close()
  const reopened=new LocalOrders(file,()=>now)
  assert.equal(reopened.recordNotice(jid,repeat,'notice-new-id'),false)
  assert.equal(reopened.isServiceMessage('notice-persisted'),true)
  reopened.close()
})

test('resgate grátis oferece VIP depois da confirmação e em nova tentativa do código',async t=>{
  const notices:string[]=[]
  const run=setup({
    authorizeFree:async()=>'authorized',
    completeFree:async()=>true,
    afterFreeRedemption:async()=>{notices.push('entregue')},
    freeOfferText:async()=> 'VIP vitalício · 20 segundos · R$ 13,48 · https://checkout.example.test/vip',
  })
  t.after(()=>run.orders.close())
  const code=run.orders.createFree([{type:'sticker',mime:'image/webp',bytes:Buffer.from('sticker')}],5,'ABC-123','reservation')
  await run.flow.incoming(jid,code,ref)
  await run.flow.receipt('outbound-1',2)
  assert.deepEqual(notices,[])
  await run.flow.receipt('outbound-1',3)
  await run.flow.receipt('outbound-1',4)
  assert.deepEqual(notices,['entregue'])
  await run.flow.incoming(jid,code,{...ref,key:{...ref.key,id:'new-attempt'}})
  const messages=run.calls.filter(x=>x.type==='send').map(x=>x.content as any)
  assert.match(messages.at(-1).extendedTextMessage.text,/20 segundos.*13,48/)
  assert.match(messages.at(-1).extendedTextMessage.text,/https:\/\/checkout\.example\.test\/vip/)
})

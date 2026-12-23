import {test} from 'node:test'
import {strict as assert} from 'node:assert'
import {retryGroupDelivery,waitForGroupDeliveryAck} from '../src/group-delivery-retry.ts'

test('repete erros transitórios e respeita a espera maior em caso de limite do WhatsApp',async()=>{
  const delays:number[]=[]
  let calls=0
  const sent=await retryGroupDelivery(async()=>{
    calls++
    if(calls===1)throw Object.assign(Error('Connection Closed'),{output:{statusCode:428}})
    if(calls===2)throw Object.assign(Error('Too many requests'),{output:{statusCode:429}})
    return 'sent'
  },()=>true,async delay=>{delays.push(delay)})
  assert.equal(sent,'sent')
  assert.equal(calls,3)
  assert.deepEqual(delays,[1250,12000])
})

test('não repete erros definitivos nem tenta enviar durante uma desconexão',async()=>{
  let calls=0
  await assert.rejects(retryGroupDelivery(async()=>{calls++;throw Error('Arquivo inválido')},()=>true),/Arquivo inválido/)
  assert.equal(calls,1)
  let online=true
  await assert.rejects(retryGroupDelivery(async()=>{
    calls++
    throw Object.assign(Error('socket hang up'),{code:'ECONNRESET'})
  },()=>online,async()=>{online=false}),/socket hang up/)
  assert.equal(calls,2)
})

test('só confirma o envio quando o WhatsApp responde com o mesmo ID no grupo correto',async()=>{
  const {EventEmitter}=await import('node:events')
  const ws=new EventEmitter()
  const event='CB:ack,class:message'
  const ack=waitForGroupDeliveryAck(ws,'group@g.us','sticker')
  ws.emit(event,{attrs:{id:'unrelated',from:'group@g.us',error:'500'}})
  ws.emit(event,{attrs:{id:'sticker',from:'other@g.us',error:'500'}})
  ws.emit(event,{attrs:{id:'sticker',from:'group@g.us'}})
  await ack.result
  assert.equal(ws.listenerCount(event),0)
  const rejection=waitForGroupDeliveryAck(ws,'group@g.us','sticker')
  ws.emit(event,{attrs:{id:'sticker',from:'group@g.us',error:'429'}})
  await assert.rejects(rejection.result,{statusCode:429})
  const timeout=waitForGroupDeliveryAck(ws,'group@g.us','sticker',1)
  await assert.rejects(timeout.result,{statusCode:408})
  assert.equal(ws.listenerCount(event),0)
})

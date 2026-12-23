import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import { createApp } from '../src/server.ts'

async function creator(send:(items:unknown[])=>Promise<unknown>,state=()=> 'pending',writeClipboard:(text:string)=>Promise<void>=async()=>{}) {
  const source=await readFile(new URL('../public/app.js',import.meta.url),'utf8')
  const elements=new Map<string,any>()
  const document={
    getElementById(id:string){
      if(!elements.has(id))elements.set(id,{addEventListener(){},classList:{add(){},remove(){},toggle(){}},
        dataset:{},style:{},value:id==='clip-duration'?'5':'',hidden:false,setAttribute(){},removeAttribute(){}})
      return elements.get(id)
    },querySelectorAll(){return []},
  }
  const context=vm.createContext({document,window:{figurariaWhatsApp:{send},addEventListener(){}},
    fetch:async()=>({ok:true,json:async()=>({state:state()})}),
    navigator:{share(){throw Error('A figurinha não deve ser compartilhada como imagem.')},clipboard:{writeText:writeClipboard}},
    Error,URL,URLSearchParams,Uint8Array,setTimeout:()=>1,clearTimeout(){}})
  vm.runInContext(source,context)
  return {elements,openShare:context.openShare as (items:unknown[])=>Promise<void>,watchRedemption:context.watchRedemption as (code:string)=>Promise<void>,copyFreeTrialCodeAndOpenGroup:context.copyFreeTrialCodeAndOpenGroup as (event:any)=>Promise<boolean>}
}

test('resgate grátis deixa claro que é preciso entrar no grupo, colar o código e enviar',async()=>{
  const html=await readFile(new URL('../public/criador.html',import.meta.url),'utf8')
  const app=await readFile(new URL('../public/app.js',import.meta.url),'utf8')
  const css=await readFile(new URL('../public/app.css',import.meta.url),'utf8')
  assert.match(html,/id="free-trial-guide"/)
  assert.match(html,/Para receber sua figurinha, entre no grupo e envie o código\./)
  assert.match(html,/Cole e envie o código/)
  assert.match(html,/O bot vai enviar a figurinha no próprio grupo\./)
  assert.match(app,/Copiar código e abrir grupo/)
  assert.match(css,/#pending-redemption \.free-trial-cta/)
})

test('aviso de código único só muda para figurinha já resgatada após confirmação',async()=>{
  let state='processing'
  const app=await creator(async()=>({url:'https://wa.me/5585999999999?text=FIG-ABCD-2345',code:'FIG-ABCD-2345'}),()=>state)
  await app.openShare([{type:'sticker',file:{}}])
  assert.equal(app.elements.get('redemption-title').textContent,'Código de uso único')
  await app.watchRedemption('FIG-ABCD-2345')
  assert.doesNotMatch(app.elements.get('redemption-title').textContent,/já resgatada/)
  state='redeemed'
  await app.watchRedemption('FIG-ABCD-2345')
  assert.equal(app.elements.get('redemption-title').textContent,'Figurinha já resgatada')
  assert.equal(app.elements.get('wa-open-chat').hidden,true)
})

test('envia pela conta conectada uma vez e informa a conversa com você',async()=>{
  const requests:unknown[]=[]
  const app=await creator(async items=>{requests.push(items);return {id:'sent'}})
  const outputs=[{type:'sticker',file:{name:'figuraria.webp',type:'image/webp'}}]
  await app.openShare(outputs)
  await app.openShare(outputs)
  assert.equal(requests.length,1)
  assert.equal(requests[0],outputs)
  assert.equal(app.elements.get('share').disabled,true)
  assert.match(app.elements.get('share-hint').textContent,/Enviada para sua conversa/)
  assert.equal(app.elements.get('share').textContent,'Figurinha enviada ✓')
})

test('entrega indisponível permite baixar e tentar novamente sem pedir pareamento',async()=>{
  const app=await creator(async()=>{throw Error('A entrega está indisponível. Você pode baixar seus arquivos.')})
  await app.openShare([{type:'sticker',file:{}}])
  assert.match(app.elements.get('share-hint').textContent,/Você pode baixar/)
  assert.equal(app.elements.get('share').disabled,false)
  assert.equal(app.elements.get('share').dataset.ready,undefined)
})

test('pedido do serviço abre a conversa com código sem anunciar uma entrega que ainda não ocorreu',async()=>{
  const app=await creator(async()=>({url:'https://wa.me/5585999999999?text=FIG-ABCD-2345',code:'FIG-ABCD-2345'}))
  await app.openShare([{type:'sticker',file:{}}])
  assert.equal(app.elements.get('share').textContent,'Pedido preparado ✓')
  assert.equal(app.elements.get('wa-open-chat').hidden,false)
  assert.match(app.elements.get('share-hint').textContent,/[Ee]nvie o código/)
  assert.doesNotMatch(app.elements.get('share-hint').textContent,/Enviada/)
  assert.equal(app.elements.get('wa-open-chat').target,'_blank')
  assert.match(app.elements.get('wa-open-chat').rel,/noopener/)
  assert.equal(app.elements.get('redemption').hidden,false)
  assert.equal(app.elements.get('redemption-code').textContent,'FIG-ABCD-2345')
})

test('o botão de resgate grátis copia o código e abre o convite sem bloquear o link',async()=>{
  const copied:string[]=[]
  const app=await creator(async()=>({}),()=> 'pending',async text=>{copied.push(text)})
  const code=app.elements.get('redemption-code')
  code.textContent='FGN-ABCD123456789012345678'
  const link=app.elements.get('redeem-upsell')
  link.dataset.freeTrial='true'
  link.href='https://chat.whatsapp.com/JBPZEf5eTdr4DKIV0HEsX3'
  link.target='_blank'
  let prevented=false
  await app.copyFreeTrialCodeAndOpenGroup({currentTarget:link,preventDefault(){prevented=true}})
  assert.deepEqual(copied,['FGN-ABCD123456789012345678'])
  assert.equal(app.elements.get('copy-status').hidden,false)
  assert.match(app.elements.get('copy-status').textContent,/Código copiado/)
  assert.match(app.elements.get('copy-status').textContent,/grupo.*cole.*envie/i)
  assert.equal(link.target,'_blank')
  assert.equal(prevented,false)
})

test('servidor entrega o módulo JavaScript e permite a criptografia WebAssembly',async()=>{
  const server=createApp()
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  try {
    const address=server.address() as {port:number}
    const response=await fetch(`http://127.0.0.1:${address.port}/wa/client.js`)
    assert.equal(response.status,200)
    assert.match(response.headers.get('content-type')||'',/javascript/)
    assert.match(response.headers.get('content-security-policy')||'',/wasm-unsafe-eval/)
    assert.ok((await response.text()).length>1000)
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()))}
})

test('exemplos suportam a leitura parcial de vídeo usada pelo Safari e recusam intervalos inválidos',async()=>{
  const server=createApp()
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  try{
    const {port}=server.address() as {port:number}
    const url=`http://127.0.0.1:${port}/examples/sirene-cachorro.mp4`
    const poster=await fetch(`http://127.0.0.1:${port}/examples/sirene-cachorro.png`)
    assert.equal(poster.status,200)
    assert.equal(poster.headers.get('content-type'),'image/png')
    assert.ok((await poster.arrayBuffer()).byteLength>0)
    const partial=await fetch(url,{headers:{Range:'bytes=0-1'}})
    assert.equal(partial.status,206)
    assert.match(partial.headers.get('content-range')||'',/^bytes 0-1\/\d+$/)
    assert.equal((await partial.arrayBuffer()).byteLength,2)
    assert.equal(partial.headers.get('content-type'),'video/mp4')
    const invalid=await fetch(url,{headers:{Range:'bytes=90000000-'}})
    assert.equal(invalid.status,416)
    const status=await fetch(`http://127.0.0.1:${port}/api/whatsapp-transfer/status`,{method:'POST',headers:{Origin:'https://outro.example','Content-Type':'application/json'},body:JSON.stringify({code:'FIG-AAAA-AAAA'})})
    assert.equal(status.status,403)
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()))}
})

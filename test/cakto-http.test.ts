import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,readFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHmac} from 'node:crypto'
import {createApp} from '../src/server.ts'
import {CaktoStore,caktoStore} from '../src/cakto.ts'

test('checkout HTTP: webhook assinado libera acesso, geração consome uma vez e estorno revoga',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'figuraria-cakto-'))
  Object.assign(process.env,{CAKTO_ENABLED:'true',CAKTO_WEBHOOK_SECRET:'only-a-test-secret',CAKTO_PACK_OFFER_ID:'testpack',CAKTO_VIP_OFFER_ID:'testvip',CAKTO_DATABASE_PATH:join(directory,'billing.sqlite')})
  const server=createApp();await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  const origin=`http://127.0.0.1:${(server.address() as any).port}`
  try{
    const response=await fetch(origin+'/api/cakto/checkout',{method:'POST',headers:{origin,'Content-Type':'application/json'},body:JSON.stringify({plan:'pack_15'})})
    assert.equal(response.status,201)
    const purchase=await response.json();assert.equal(new URL(purchase.url).origin,'https://pay.cakto.com.br')
    const cookie=response.headers.get('set-cookie')!.split(';')[0]
    const order={id:'http-order',callback:new URL(purchase.url).searchParams.get('callback'),amount:8.99,currency:'BRL',offer_type:'main',product:{type:'unique'},offer:{id:'testpack'},status:'paid'}
    const webhook=async(event:string,valid=true)=>{
      const timestamp=String(Math.floor(Date.now()/1000));const raw=JSON.stringify({event,data:order})
      const signature='v1='+createHmac('sha256','only-a-test-secret').update(timestamp+'.').update(raw).digest('hex')
      return fetch(origin+'/webhooks/cakto',{method:'POST',headers:{'Content-Type':'application/json','X-Cakto-Timestamp':timestamp,'X-Cakto-Signature':valid?signature:'invalid'},body:raw})
    }
    const status=async()=>await(await fetch(origin+'/api/cakto/access',{headers:{cookie}})).json()
    assert.equal((await webhook('purchase_approved',false)).status,401)
    assert.equal((await status()).credits,0)
    assert.equal((await webhook('purchase_approved')).status,200)
    assert.equal((await status()).credits,15)
    const image=await readFile(new URL('../public/examples/sirene-cachorro.jpg',import.meta.url))
    const denied=await fetch(origin+'/api/create?mode=static',{method:'POST',headers:{origin,'Content-Type':'image/jpeg'},body:image})
    assert.equal(denied.status,402)
    const generated=await fetch(origin+'/api/create?mode=static',{method:'POST',headers:{origin,cookie,'Content-Type':'image/jpeg'},body:image})
    assert.equal(generated.status,200,await generated.clone().text())
    const result=await generated.json();assert.ok(result.generationReceipt);assert.equal(result.outputs[0].type,'sticker')
    assert.equal((await status()).credits,14)
    await webhook('purchase_approved');assert.equal((await status()).credits,14)
    await webhook('refund');assert.equal((await status()).active,false)
  }finally{
    await new Promise<void>(resolve=>server.close(()=>resolve()))
    const store=caktoStore();if(store instanceof CaktoStore)store.db.close();await rm(directory,{recursive:true,force:true})
    for(const key of ['CAKTO_ENABLED','CAKTO_WEBHOOK_SECRET','CAKTO_PACK_OFFER_ID','CAKTO_VIP_OFFER_ID','CAKTO_DATABASE_PATH'])delete process.env[key]
  }
})

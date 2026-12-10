import test from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import {createHmac} from 'node:crypto'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {caktoRoute,CaktoStore,caktoStore} from '../src/cakto.ts'

test('checkout e upgrade elegível usam o webhook pago e preservam o Pacote 15 no reembolso',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'figuraria-cakto-route-'))
  const keys=['NODE_ENV','CAKTO_STORAGE_DRIVER','CAKTO_ENABLED','CAKTO_WEBHOOK_SECRET','CAKTO_PACK_OFFER_ID','CAKTO_VIP_OFFER_ID','CAKTO_UPGRADE_OFFER_ID','CAKTO_DATABASE_PATH','LOCAL_WHATSAPP_ADMIN_SECRET']
  const previous=Object.fromEntries(keys.map(key=>[key,process.env[key]]))
  Object.assign(process.env,{NODE_ENV:'test',CAKTO_STORAGE_DRIVER:'sqlite',CAKTO_ENABLED:'true',CAKTO_WEBHOOK_SECRET:'route-test-secret',
    CAKTO_PACK_OFFER_ID:'route-pack',CAKTO_VIP_OFFER_ID:'route-vip',CAKTO_UPGRADE_OFFER_ID:'route-upgrade',
    CAKTO_DATABASE_PATH:join(directory,'billing.sqlite'),LOCAL_WHATSAPP_ADMIN_SECRET:'route-delivery-secret-'.padEnd(48,'x')})
  const call=async(path:string,method:string,body?:unknown,cookie?:string,extraHeaders:Record<string,string>={},rawBody?:string)=>{
    const headers:any={host:'figuraria.test',origin:'https://figuraria.test',...extraHeaders}
    if(cookie)headers.cookie=cookie
    if(body!==undefined||rawBody!==undefined)headers['content-type']='application/json'
    const bytes=rawBody??(body===undefined?undefined:JSON.stringify(body))
    const req=Object.assign(Readable.from(bytes===undefined?[]:[Buffer.from(bytes)]),{method,headers,socket:{remoteAddress:'127.0.0.1',encrypted:false}})
    const res:any={headers:{},status:200,body:'',setHeader(name:string,value:string){this.headers[name.toLowerCase()]=value},
      writeHead(status:number,values?:Record<string,string>){this.status=status;for(const [k,v] of Object.entries(values||{}))this.headers[k.toLowerCase()]=v;return this},end(value=''){this.body=String(value);return this}}
    await caktoRoute(req as any,res,new URL(path,'https://figuraria.test'))
    return {...res,json:()=>JSON.parse(res.body)}
  }
  const webhook=async(event:string,data:any)=>{
    const payload=JSON.stringify({event,data}),timestamp=String(Math.floor(Date.now()/1000))
    const signature='v1='+createHmac('sha256','route-test-secret').update(timestamp+'.').update(payload).digest('hex')
    return call('/webhooks/cakto','POST',undefined,undefined,{'x-cakto-timestamp':timestamp,'x-cakto-signature':signature},payload)
  }
  try{
    const checkout=await call('/api/cakto/checkout','POST',{plan:'pack_15'},undefined,{'x-forwarded-proto':'https'})
    assert.equal(checkout.status,201)
    const cookie=checkout.headers['set-cookie'].split(';')[0]
    assert.match(checkout.headers['set-cookie'],/Max-Age=31536000; Secure/)
    const packUrl=new URL(checkout.json().url),packCallback=packUrl.searchParams.get('callback')!
    const pack={id:'route-pack-order',callback:packCallback,status:'paid',currency:'BRL',baseAmount:8,amount:8.99,offer_type:'main',
      product:{type:'unique'},offer:{id:'route-pack',price:8},customer:{email:'buyer@example.test',phone:'5585999999999'}}
    const approved=await webhook('purchase_approved',pack)
    assert.equal(approved.status,200)
    const access=await call('/api/cakto/access','GET',undefined,cookie)
    assert.equal(access.json().credits,15)
    assert.equal(access.json().upgradeEligible,true)
    const upgrade=await call('/api/cakto/upgrade','POST',{},cookie)
    assert.equal(upgrade.status,201)
    const upgradeUrl=new URL(upgrade.json().url),callback=upgradeUrl.searchParams.get('callback')!
    const paidUpgrade={...pack,id:'route-upgrade-order',callback,baseAmount:10.02,amount:11.01,offer:{id:'route-upgrade',price:10.02}}
    assert.equal((await webhook('purchase_approved',paidUpgrade)).status,200)
    assert.equal((await call('/api/cakto/access','GET',undefined,cookie)).json().lifetime,true)
    await webhook('refund',paidUpgrade)
    const refunded=await call('/api/cakto/access','GET',undefined,cookie)
    assert.equal(refunded.json().lifetime,false)
    assert.equal(refunded.json().credits,15)
    assert.equal(storeDeliveryCount(),4)
  }finally{
    const store=caktoStore();if(store instanceof CaktoStore)store.db.close()
    await rm(directory,{recursive:true,force:true})
    for(const key of keys){if(previous[key]===undefined)delete process.env[key];else process.env[key]=previous[key]!}
  }
  function storeDeliveryCount(){const store=caktoStore();return store instanceof CaktoStore?Number(store.db.prepare('SELECT count(*) AS n FROM delivery_outbox').get()!.n):0}
})

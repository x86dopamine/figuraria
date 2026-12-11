import test from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import {createRemoteOperatorRoute} from '../src/local-whatsapp.ts'
import {CaktoStore} from '../src/cakto.ts'

test('painel: acesso gratuito de avaliação espelha o Pacote 15 sem iniciar checkout Cakto',async()=>{
  const secret='operator-simulation-secret-'.padEnd(48,'x')
  const store=new CaktoStore(':memory:')
  const route=createRemoteOperatorRoute(()=>({
    state:{state:'connected',message:'connected',phone:'5585000000000',code:'',paused:false},
    orders:{today:()=>0,list:()=>[]},flow:{policy:{archive:true,daily:200,perFiveMinutes:10}},
    connect:async()=>{},disconnect:async()=>{},configure:()=>{},sendText:async()=>{},
  } as any),()=>secret,()=>store)
  const request=async(path:string,body?:unknown,cookie?:string)=>{
    const headers:any={host:'figuraria.test',origin:'https://figuraria.test','x-forwarded-proto':'https'}
    if(cookie)headers.cookie=cookie
    if(body!==undefined)headers['content-type']='application/json'
    const req=Object.assign(Readable.from(body===undefined?[]:[Buffer.from(JSON.stringify(body))]),{method:body===undefined?'GET':'POST',headers,url:path,socket:{remoteAddress:'127.0.0.1'}})
    const response:any={headers:{},status:200,body:'',headersSent:false,
      setHeader(name:string,value:string){this.headers[name.toLowerCase()]=value},
      writeHead(status:number,headers?:Record<string,string>){this.status=status;for(const [k,v] of Object.entries(headers||{}))this.headers[k.toLowerCase()]=v;return this},
      end(value=''){this.body=String(value);this.headersSent=true;return this}}
    await route(req as any,response,new URL(path,'https://figuraria.test'))
    return {...response,json:()=>JSON.parse(response.body)}
  }
  try{
    const login=await request('/operator/api/login',{secret})
    assert.equal(login.status,200)
    const cookie=login.headers['set-cookie']!.split(';')[0]
    const response=await request('/operator/api/cakto/simulate',{plan:'pack_15',phone:'5585999999999',email:'buyer@example.test'},cookie)
    assert.equal(response.status,200)
    const data=response.json()
    assert.match(data.code,/^[a-f0-9]{64}$/)
    assert.match(response.headers['set-cookie']!,/Max-Age=31536000; Secure/)
    assert.equal(data.expiresAt,null)
    assert.equal(store.status(data.code).credits,15)
    assert.equal(store.status(data.code).simulated,false)
    assert.equal(store.upgradeEligible(data.code),true)
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM purchases').get()!.n,0)
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM delivery_outbox').get()!.n,2)
    const upgrade=await request('/operator/api/cakto/simulate',{plan:'vip_upgrade',code:data.code,email:'buyer@example.test'},cookie)
    assert.equal(upgrade.status,200)
    assert.equal(store.status(data.code).lifetime,true)
    assert.equal(store.status(data.code).simulated,false)
    const owner=await request('/operator/api/cakto/vip-code',{},cookie)
    assert.equal(owner.status,200)
    assert.equal(store.status(owner.json().code).lifetime,true)
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM purchases').get()!.n,0)
  }finally{store.db.close()}
})


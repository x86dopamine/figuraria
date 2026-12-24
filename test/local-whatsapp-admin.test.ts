import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import type { IncomingMessage,ServerResponse } from 'node:http'
import { test } from 'node:test'
import { LocalWhatsApp, createRemoteOperatorRoute } from '../src/local-whatsapp.ts'

const origin='https://figuraria.test'
function request(method:string,path:string,body?:unknown,headers:Record<string,string>={}){
  const input=body===undefined?[]:[Buffer.from(typeof body==='string'?body:JSON.stringify(body))]
  const req=Readable.from(input) as unknown as IncomingMessage
  Object.assign(req,{method,url:path,headers:{host:'figuraria.test',...headers},socket:{remoteAddress:'127.0.0.1'}})
  return req
}
function response(){
  const result={statusCode:200,headers:new Map<string,string>(),body:'',
    setHeader(name:string,value:string){this.headers.set(name.toLowerCase(),value);return this},
    writeHead(status:number,headers?:Record<string,string>){this.statusCode=status;for(const [key,value] of Object.entries(headers||{}))this.headers.set(key.toLowerCase(),value);return this},
    end(value?:string|Buffer){this.body=value?.toString()||'';return this}}
  return result as typeof result&ServerResponse
}

test('remote operator panel requires login and protects state-changing requests',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'figuraria-operator-'))
  const bot=new LocalWhatsApp(directory)
  const route=createRemoteOperatorRoute(()=>bot,()=>'z'.repeat(48),undefined,async()=>[])
  try{
    const page=response()
    await route(request('GET','/operator'),page, new URL(origin+'/operator'))
    assert.equal(page.statusCode,200)
    assert.match(page.body,/Senha do painel/)
    const privateStatus=response()
    await route(request('GET','/operator/api/status'),privateStatus,new URL(origin+'/operator/api/status'))
    assert.equal(privateStatus.statusCode,401)

    const login=response()
    await route(request('POST','/operator/api/login',{secret:'z'.repeat(48)},
      {origin,'content-type':'application/json'}),login,new URL(origin+'/operator/api/login'))
    assert.equal(login.statusCode,200)
    const cookie=login.headers.get('set-cookie')?.split(';')[0]
    assert.ok(cookie)

    const status=response()
    await route(request('GET','/operator/api/status',undefined,{cookie}),status,new URL(origin+'/operator/api/status'))
    assert.equal(status.statusCode,200)
    assert.equal(JSON.parse(status.body).state,'disconnected')

    const unauthRenew=response()
    await route(request('POST','/operator/api/free-credit/renew',{phone:'5584999999999'},
      {origin,'content-type':'application/json'}),unauthRenew,new URL(origin+'/operator/api/free-credit/renew'))
    assert.equal(unauthRenew.statusCode,401)
    const invalidRenew=response()
    await route(request('POST','/operator/api/free-credit/renew',{phone:'abc'},
      {origin,cookie,'content-type':'application/json'}),invalidRenew,new URL(origin+'/operator/api/free-credit/renew'))
    assert.equal(invalidRenew.statusCode,400)
    const renewCsrf=response()
    await route(request('POST','/operator/api/free-credit/renew',{phone:'5584999999999'},
      {origin:'https://attacker.example',cookie,'content-type':'application/json'}),renewCsrf,new URL(origin+'/operator/api/free-credit/renew'))
    assert.equal(renewCsrf.statusCode,403)

    const csrf=response()
    await route(request('POST','/operator/api/settings',{paused:true,archive:false},
      {origin:'https://attacker.example',cookie,'content-type':'application/json'}),csrf,new URL(origin+'/operator/api/settings'))
    assert.equal(csrf.statusCode,403)

    const save=response()
    await route(request('POST','/operator/api/settings',{paused:true,archive:false},
      {origin,cookie,'content-type':'application/json'}),save,new URL(origin+'/operator/api/settings'))
    assert.equal(save.statusCode,200)
    assert.equal(bot.state.paused,true)

    const delay=response()
    await route(request('POST','/operator/api/reply-delay',{seconds:12},
      {origin,cookie,'content-type':'application/json'}),delay,new URL(origin+'/operator/api/reply-delay'))
    assert.equal(delay.statusCode,200)
    assert.equal(JSON.parse(delay.body).replyDelaySeconds,12)
    assert.equal(bot.orders.db.prepare("SELECT value FROM settings WHERE key='reply-delay'").get()?.value,'12')
    const invalidDelay=response()
    await route(request('POST','/operator/api/reply-delay',{seconds:61},
      {origin,cookie,'content-type':'application/json'}),invalidDelay,new URL(origin+'/operator/api/reply-delay'))
    assert.equal(invalidDelay.statusCode,400)
    await bot.setReplyDelay(5)

    const mode=response()
    await route(request('POST','/operator/api/som-only',{enabled:true},
      {origin,cookie,'content-type':'application/json'}),mode,new URL(origin+'/operator/api/som-only'))
    assert.equal(mode.statusCode,200)
    assert.equal(JSON.parse(mode.body).ok,true)
    assert.equal(bot.orders.db.prepare("SELECT value FROM settings WHERE key='som-only'").get()?.value,'true')
    const invalidMode=response()
    await route(request('POST','/operator/api/som-only',{enabled:'true'},
      {origin,cookie,'content-type':'application/json'}),invalidMode,new URL(origin+'/operator/api/som-only'))
    assert.equal(invalidMode.statusCode,400)
    await bot.setSomOnly(false)

    const logout=response()
    await route(request('POST','/operator/api/logout',{},
      {origin,cookie,'content-type':'application/json'}),logout,new URL(origin+'/operator/api/logout'))
    assert.equal(logout.statusCode,200)
    const loggedOut=response()
    await route(request('GET','/operator/api/status',undefined,{cookie}),loggedOut,new URL(origin+'/operator/api/status'))
    assert.equal(loggedOut.statusCode,401)
  }finally{
    bot.orders.close();rmSync(directory,{recursive:true,force:true})
  }
})

test('remote operator login throttles repeated failures',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'figuraria-operator-'))
  const bot=new LocalWhatsApp(directory)
  const route=createRemoteOperatorRoute(()=>bot,()=>'r'.repeat(48))
  try{
    let last=response()
    for(let i=0;i<6;i++){
      last=response()
      await route(request('POST','/operator/api/login',{secret:'wrong'},
        {origin,'content-type':'application/json'}),last,new URL(origin+'/operator/api/login'))
    }
    assert.equal(last.statusCode,429)
  }finally{
    bot.orders.close();rmSync(directory,{recursive:true,force:true})
  }
})

test('o texto automático no grupo usa o atraso salvo e aceita zero',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'figuraria-delay-'))
  const bot=new LocalWhatsApp(directory)
  const sender=(bot as any)
  const socket={sendMessage:async()=>true}
  sender.socket=socket
  sender.freeTrialGroupJid='test@g.us'
  bot.state.state='connected'
  try{
    await bot.setReplyDelay(1)
    const start=performance.now()
    await bot.sendReferralProgress('primeira resposta','test-1')
    assert.ok(performance.now()-start>=950)
    await bot.setReplyDelay(0)
    // A new bot send guard avoids measuring the separate WhatsApp rate limit.
    const {WhatsAppSendGuard}=await import('../src/whatsapp-send-guard.ts')
    sender.sends=new WhatsAppSendGuard()
    const next=performance.now()
    await bot.sendReferralProgress('segunda resposta','test-2')
    assert.ok(performance.now()-next<900)
  }finally{
    await bot.setReplyDelay(5)
    bot.orders.close()
    rmSync(directory,{recursive:true,force:true})
  }
})

test('o painel conecta e desconecta cada slot de forma independente',async context=>{
  const directory=mkdtempSync(join(tmpdir(),'figuraria-whatsapp-slots-'))
  const group=new LocalWhatsApp(directory,1)
  const vipDirectory=mkdtempSync(join(tmpdir(),'figuraria-whatsapp-vip-'))
  const vip=new LocalWhatsApp(vipDirectory,2)
  const calls:string[]=[]
  context.mock.method(group,'connect',async()=>{calls.push('connect-group')})
  context.mock.method(group,'disconnect',async()=>{calls.push('disconnect-group')})
  context.mock.method(vip,'connect',async()=>{calls.push('connect-vip')})
  context.mock.method(vip,'disconnect',async()=>{calls.push('disconnect-vip')})
  const secret='s'.repeat(48)
  const route=createRemoteOperatorRoute(()=>vip,()=>secret,undefined,async()=>[],()=>group)
  const invoke=async(method:string,path:string,body?:unknown,cookie?:string)=>{
    const result=response()
    await route(request(method,path,body,{origin,'content-type':'application/json',...(cookie?{cookie}:{})}),result,new URL(origin+path))
    return result
  }
  try{
    const login=await invoke('POST','/operator/api/login',{secret})
    const cookie=login.headers.get('set-cookie')?.split(';')[0]
    assert.ok(cookie)
    const status=await invoke('GET','/operator/api/status',undefined,cookie)
    assert.deepEqual(Object.keys(JSON.parse(status.body).slots),['1','2'])
    assert.equal((await invoke('POST','/operator/api/connect',{slot:1,phone:'5511999999999'},cookie)).statusCode,200)
    assert.equal((await invoke('POST','/operator/api/connect',{slot:2,phone:'5511888888888'},cookie)).statusCode,200)
    assert.equal((await invoke('POST','/operator/api/disconnect',{slot:1},cookie)).statusCode,200)
    assert.equal((await invoke('POST','/operator/api/disconnect',{slot:3},cookie)).statusCode,400)
    assert.deepEqual(calls,['connect-group','connect-vip','disconnect-group'])
  }finally{group.orders.close();vip.orders.close();rmSync(directory,{recursive:true,force:true});rmSync(vipDirectory,{recursive:true,force:true})}
})

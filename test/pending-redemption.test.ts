import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

test('resgate pendente fica associado à carteira e não entrega sem VIP',async()=>{
  process.env.CAKTO_STORAGE_DRIVER='sqlite'
  process.env.CAKTO_DATABASE_PATH=join(mkdtempSync(join(tmpdir(),'figuraria-redemption-')),'test.sqlite')
  const {caktoStore}=await import('../src/cakto.ts')
  const {savePending,hasPending}=await import('../src/pending-redemption.ts')
  const {createServer}=await import('node:http')
  const {pendingRedemptionRoute}=await import('../src/pending-redemption.ts')
  const store=caktoStore(),wallet=await store.createWallet()
  await savePending(wallet,[{type:'sticker',mime:'image/webp',filename:'figuraria.webp',bytes:Buffer.from('test')}],5)
  assert.equal(await hasPending(wallet),true)
  assert.equal(await hasPending(await store.createWallet()),false)
  const server=createServer((req,res)=>{void pendingRedemptionRoute(req,res,new URL(req.url!,'http://localhost'))})
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  try{
    const address=server.address();assert.ok(address&&typeof address==='object')
    const origin=`http://127.0.0.1:${address.port}`
    const response=await fetch(origin+'/api/redemption/redeem',{method:'POST',headers:{origin,cookie:`figuraria_wallet=${wallet}`}})
    assert.equal(response.status,403)
    assert.equal(await hasPending(wallet),true)
  }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()))}
})

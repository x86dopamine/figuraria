import assert from 'node:assert/strict'
import test from 'node:test'
import {createServer} from 'node:http'
import {creatorRoute} from '../src/creator.ts'

test('criação gratuita acima de 10 segundos pede plano antes de converter',async()=>{
  const server=createServer((req,res)=>{
    void creatorRoute(req,res,new URL(req.url||'/','http://localhost')).catch(()=>res.writeHead(500).end())
  })
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  const address=server.address()
  assert.ok(address&&typeof address!=='string')
  try{
    const origin=`http://127.0.0.1:${address.port}`
    const response=await fetch(`${origin}/api/create?mode=sound&duration=20`,{
      method:'POST',headers:{origin,'content-type':'video/mp4'},body:new Uint8Array([1]),
    })
    assert.equal(response.status,402)
    assert.match((await response.json()).error,/acima de 10 segundos/)
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()))}
})


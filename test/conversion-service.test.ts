import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {convertMediaRemotely} from '../src/conversion-service.ts'
import {conversionServiceRoute} from '../src/conversion-service.ts'

test('remote helper forwards authenticated conversion parameters and rejects unauthenticated requests',async()=>{
  const oldToken=process.env.CONVERSION_SERVICE_TOKEN
  const oldRemoteToken=process.env.REMOTE_CONVERSION_TOKEN
  const oldRemoteUrl=process.env.REMOTE_CONVERSION_URL
  const token='conversion-test-token-with-at-least-32-bytes'
  process.env.CONVERSION_SERVICE_TOKEN=token
  process.env.REMOTE_CONVERSION_TOKEN=token
  const server=createServer((req,res)=>{
    void conversionServiceRoute(req,res,new URL(req.url||'/','http://localhost'),
      async(input,mime,audioMode,stickerMode,framing,audio,start,duration,options)=>{
        assert.deepEqual(input,Buffer.from([1,2,3,4,5]))
        assert.equal(mime,'video/mp4')
        assert.equal(audioMode,'separate')
        assert.equal(stickerMode,'source')
        assert.equal(framing,'cover')
        assert.deepEqual(audio,{bytes:Buffer.from([6,7]),mime:'audio/ogg'})
        assert.equal(start,1.5)
        assert.equal(duration,2)
        assert.equal(options?.effect,'normal')
        return [{type:'sticker',mime:'image/webp',bytes:Buffer.from([8,9]),duration:2,qualityAdjusted:false}]
      }).catch(()=>{if(!res.headersSent)res.writeHead(500);res.end()})
  })
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  const address=server.address()
  assert.ok(address&&typeof address!=='string')
  process.env.REMOTE_CONVERSION_URL=`http://127.0.0.1:${address.port}`
  try{
    const denied=await fetch(`http://127.0.0.1:${address.port}/internal/conversion`,{
      method:'POST',headers:{'content-type':'application/octet-stream'},body:new Uint8Array([1]),
    })
    assert.equal(denied.status,404)

    const outputs=await convertMediaRemotely(Buffer.from([1,2,3,4,5]),'video/mp4','separate','source','cover',
      {bytes:Buffer.from([6,7]),mime:'audio/ogg'},1.5,2,{quick:true,effect:'normal'})
    assert.equal(outputs[0].type,'sticker')
    assert.equal(outputs[0].mime,'image/webp')
    assert.deepEqual(outputs[0].bytes,Buffer.from([8,9]))
  }finally{
    await new Promise<void>(resolve=>server.close(()=>resolve()))
    if(oldToken===undefined)delete process.env.CONVERSION_SERVICE_TOKEN
    else process.env.CONVERSION_SERVICE_TOKEN=oldToken
    if(oldRemoteToken===undefined)delete process.env.REMOTE_CONVERSION_TOKEN
    else process.env.REMOTE_CONVERSION_TOKEN=oldRemoteToken
    if(oldRemoteUrl===undefined)delete process.env.REMOTE_CONVERSION_URL
    else process.env.REMOTE_CONVERSION_URL=oldRemoteUrl
  }
})


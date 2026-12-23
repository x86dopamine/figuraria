import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { downloadTikTokVideo, findTikTokUrl,ownTikTokRequest,tiktokRoute } from '../src/tiktok.ts'

test('links enviados pela conta conectada funcionam no próprio chat e em outras conversas',()=>{
  const now=Date.now(),url='https://www.tiktok.com/@autor/video/12345'
  const message={key:{id:'own',fromMe:true,remoteJid:'5511999999999@s.whatsapp.net'},
    message:{extendedTextMessage:{text:url}},messageTimestamp:Math.floor(now/1000)}
  for(const jid of ['5511999999999@s.whatsapp.net','5511888888888@s.whatsapp.net','123@lid','123@g.us']){
    for(const event of ['notify','append'])assert.equal(ownTikTokRequest({...message,key:{...message.key,remoteJid:jid}},event,now-1000,now),url)
  }
  assert.equal(ownTikTokRequest({...message,key:{...message.key,fromMe:false}},'notify',now-1000,now),undefined)
  assert.equal(ownTikTokRequest(message,'append',now+60_000,now+60_000),undefined)
})

test('aceita links diretos e curtos do TikTok sem aceitar outros hosts', () => {
  assert.equal(findTikTokUrl('Veja https://vm.tiktok.com/ABC123/'), 'https://vm.tiktok.com/ABC123/')
  assert.equal(findTikTokUrl('https://www.tiktok.com/@autor/video/12345?share=1'), 'https://www.tiktok.com/@autor/video/12345')
  assert.equal(findTikTokUrl('https://www.tiktok.com/share/video/12345'), 'https://www.tiktok.com/share/video/12345')
  assert.equal(findTikTokUrl('https://tiktok.com.example.org/@autor/video/12345'), undefined)
})

test('resolve link curto e tenta outra versão quando a primeira falha, inclusive acima de 60 s', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'figuraria-test-tiktok-'))
  const originalFetch = globalThis.fetch
  const calls: string[] = []
  try {
    const file = join(directory, 'long.mp4')
    execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', [
      '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=32x32:r=1',
      '-t', '65', '-c:v', 'mpeg4', '-y', file,
    ])
    const bytes = await readFile(file)
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input)
      calls.push(url)
      if (url.startsWith('https://vm.tiktok.com/')) return new Response(null, { status: 302, headers: { location: 'https://www.tiktok.com/@autor/video/12345' } })
      if (url.startsWith('https://www.tikwm.com/api/')) {
        assert.equal(new URL(url).searchParams.get('url'), 'https://www.tiktok.com/@autor/video/12345')
        return Response.json({ code: 0, data: { duration: 65, hdplay: 'https://cdn.tikwm.com/hd', play: 'https://cdn.tikwm.com/normal' } })
      }
      if (url.endsWith('/hd')) return new Response(null, { status: 403 })
      if (url.endsWith('/normal')) return new Response(bytes, { headers: { 'content-type': 'video/mp4' } })
      throw Error('unexpected fetch')
    }) as typeof fetch
    const result = await downloadTikTokVideo('https://vm.tiktok.com/ABC123/', '5584921769767')
    assert.deepEqual(result.bytes, bytes)
    assert.ok(result.duration >= 65)
    assert.ok(calls.some(url => url.endsWith('/hd')) && calls.some(url => url.endsWith('/normal')))
  } finally {
    globalThis.fetch = originalFetch
    await rm(directory, { recursive: true, force: true })
  }
})

test('editor importa um link do TikTok pelo endpoint JSON e devolve o vídeo pronto',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'figuraria-tiktok-route-test-'))
  const originalFetch=globalThis.fetch
  const file=join(directory,'editor-video.mp4')
  let server:import('node:http').Server|undefined
  try{
    execFileSync(process.env.FFMPEG_PATH||'ffmpeg',[
      '-v','error','-f','lavfi','-i','color=c=black:s=32x32:r=8','-t','2','-c:v','mpeg4','-y',file,
    ])
    const video=await readFile(file)
    const httpServer=createServer((req,res)=>{
      void tiktokRoute(req,res,new URL(req.url||'/','http://'+req.headers.host)).then(handled=>{
        if(!handled){res.writeHead(404);res.end()}
      }).catch(()=>{if(!res.headersSent)res.writeHead(500);res.end()})
    })
    server=httpServer
    await new Promise<void>((resolve,reject)=>{
      httpServer.once('error',reject)
      httpServer.listen(0,'127.0.0.1',resolve)
    })
    const address=httpServer.address()
    assert.ok(address&&typeof address!=='string')
    const origin='http://127.0.0.1:'+address.port
    globalThis.fetch=(async(input:string|URL|Request,init?:RequestInit)=>{
      const target=String(input)
      if(target.startsWith('https://www.tikwm.com/api/'))
        return Response.json({code:0,data:{duration:2,play:'https://cdn.tikwm.com/editor-video'}})
      if(target==='https://cdn.tikwm.com/editor-video')
        return new Response(video,{headers:{'content-type':'video/mp4'}})
      return originalFetch(input,init)
    }) as typeof fetch
    const response=await originalFetch(origin+'/api/tiktok/import',{
      method:'POST',
      headers:{origin,'content-type':'application/json'},
      body:JSON.stringify({url:'https://www.tiktok.com/@autor/video/12345'}),
    })
    assert.equal(response.status,200)
    assert.match(response.headers.get('content-type')||'',/video\/mp4/)
    assert.ok(Number(response.headers.get('x-video-duration'))>=1)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),video)
  }finally{
    globalThis.fetch=originalFetch
    if(server){const activeServer=server;await new Promise<void>(resolve=>activeServer.close(()=>resolve()))}
    await rm(directory,{recursive:true,force:true})
  }
})

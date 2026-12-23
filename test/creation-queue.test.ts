import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtemp,readFile,rm} from 'node:fs/promises'
import {createServer} from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {test} from 'node:test'
import {creatorRoute} from '../src/creator.ts'
import {claimGroupFreeTrial} from '../src/group-free-trial.ts'
import {checkStickerDeliverySize} from '../src/media.ts'

test('enfileira uploads na ordem e reconecta pelo mesmo identificador',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'figuraria-queue-'))
  const previousPath=process.env.CAKTO_DATABASE_PATH
  process.env.CAKTO_DATABASE_PATH=join(directory,'queue.sqlite')
  const originalDirectory=process.cwd()
  process.chdir(directory)

  const server=createServer((req,res)=>{
    void creatorRoute(req,res,new URL(req.url||'/','http://localhost')).then(handled=>{
      if(!handled){res.writeHead(404);res.end()}
    }).catch(error=>{res.writeHead(500);res.end(String(error))})
  })
  try{
    const videoPath=join(directory,'sample.mp4')
    execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-f','lavfi','-i',
      'testsrc2=size=640x480:rate=24:duration=6','-f','lavfi','-i','sine=frequency=440:duration=6',
      '-c:v','libx264','-threads','2','-c:a','aac','-shortest',videoPath])
    const video=await readFile(videoPath)
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
    const address=server.address()
    assert.ok(address&&typeof address!=='string')
    const origin='http://127.0.0.1:'+address.port
    const submit=async(id:string,media:Buffer=video)=>{
      const response=await fetch(origin+'/api/create?async=1&mode=sound&duration=6&requestId='+id,{
        method:'POST',headers:{origin,'Content-Type':'video/mp4'},body:new Uint8Array(media),
      })
      return {status:response.status,data:await response.json()}
    }
    const read=async(id:string)=>{
      const response=await fetch(origin+'/api/creation-jobs/'+id)
      return {status:response.status,data:await response.json()}
    }
    const wait=async(id:string)=>{
      for(let i=0;i<200;i++){
        const state=await read(id)
        if(state.status!==202)return state
        await delay(100)
      }
      throw Error('A criação não encerrou.')
    }

    const firstId='1'.repeat(64),failedId='2'.repeat(64),lastId='3'.repeat(64)
    const first=await submit(firstId)
    assert.equal(first.status,202)
    assert.equal(first.data.job,firstId)
    assert.equal(first.data.state,'processing')
    const failed=await submit(failedId,Buffer.from('invalid MP4'))
    assert.equal(failed.status,202)
    assert.equal(failed.data.state,'queued')
    assert.equal(failed.data.position,1)
    const last=await submit(lastId)
    assert.equal(last.status,202)
    assert.equal(last.data.position,2)
    const retry=await submit(lastId)
    assert.equal(retry.data.job,lastId)
    assert.equal(retry.data.position,2)
    assert.equal((await read(lastId)).data.position,2)
    const completedFirst=await wait(firstId)
    assert.equal(completedFirst.status,200,JSON.stringify(completedFirst.data))
    assert.ok(completedFirst.data.freeTrial.code)
    assert.equal((await wait(failedId)).status,400)
    const completedLast=await wait(lastId)
    assert.equal(completedLast.status,200,JSON.stringify(completedLast.data))
    assert.ok(completedLast.data.freeTrial.code)
    const claim=await claimGroupFreeTrial(completedLast.data.freeTrial.code,'5511999991234')
    assert.equal(claim.state,'claimed')
    if(claim.state==='claimed'){
      const image=claim.outputs.find(output=>output.type==='sticker')
      assert.ok(image)
      checkStickerDeliverySize(image.bytes,true)
      assert.ok(claim.outputs.some(output=>output.type==='audio'))
    }
    assert.equal((await submit(lastId)).data.freeTrial.code,completedLast.data.freeTrial.code)
  }finally{
    await new Promise<void>(resolve=>server.close(()=>resolve()))
    process.chdir(originalDirectory)
    if(previousPath===undefined)delete process.env.CAKTO_DATABASE_PATH
    else process.env.CAKTO_DATABASE_PATH=previousPath
    await rm(directory,{recursive:true,force:true}).catch(error=>{
      if(process.platform!=='win32')throw error
    })
  }
})

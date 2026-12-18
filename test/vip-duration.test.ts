import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises'
import {createServer} from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {CaktoStore,caktoStore} from '../src/cakto.ts'
import {creatorRoute} from '../src/creator.ts'
import {freeTrialCodeHash,freeTrialPhoneHash,freeTrialStore} from '../src/free-trial-store.ts'

function webpDuration(bytes:Buffer){
  let duration=0
  for(let offset=12;offset+8<=bytes.length;){
    const size=bytes.readUInt32LE(offset+4)
    if(bytes.toString('ascii',offset,offset+4)==='ANMF')duration+=bytes.readUIntLE(offset+20,3)
    offset+=8+size+size%2
  }
  return duration/1000
}

test('editor VIP aceita 20 s publicamente e mantém o limite normal de 10 s',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'figuraria-vip-duration-'))
  process.env.CAKTO_DATABASE_PATH=join(directory,'billing.sqlite')
  process.env.FREE_TRIAL_DATABASE_PATH=':memory:'
  const server=createServer((req,res)=>{
    void creatorRoute(req,res,new URL(req.url||'/','http://localhost')).catch(()=>res.writeHead(500).end())
  })
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  const address=server.address()
  assert.ok(address&&typeof address!=='string')
  const origin=`http://127.0.0.1:${address.port}`
  const store=caktoStore()
  assert.ok(store instanceof CaktoStore)
  try{
    const vip=store.createLifetimeCode()
    const pack=store.simulatePurchase('pack_10',{}).code
    const media=join(directory,'input.mp4')
    execFileSync(process.env.FFMPEG_PATH||'ffmpeg',[
      '-v','error','-f','lavfi','-i','color=red:size=64x64:rate=10:duration=11',
      '-f','lavfi','-i','color=blue:size=64x64:rate=10:duration=11',
      '-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=22',
      '-filter_complex','[0:v][1:v]concat=n=2:v=1:a=0[v]','-map','[v]','-map','2:a',
      '-c:v','libx264','-c:a','aac','-y',media,
    ])
    const input=new Uint8Array(await readFile(media))
    const post=(path:string,duration:number,code='',experimental=false)=>fetch(
      `${origin}/api/${path}?mode=sound&duration=${duration}${experimental?'&teste20=1':''}`,
      {method:'POST',headers:{origin,'Content-Type':'video/mp4',cookie:`figuraria_wallet=${code}`},body:input}
    )
    assert.equal((await post('create',20,vip)).status,200)
    assert.equal((await post('create',20,'')).status,400)
    assert.equal((await post('create',20,pack)).status,400)
    assert.equal((await post('create',21,vip)).status,400)
    const preview=await post('preview',20,vip)
    assert.equal(preview.status,200,await preview.clone().text())
    assert.equal((await preview.json()).outputs[0].type,'video')
    const response=await post('create',20,vip)
    assert.equal(response.status,200,await response.clone().text())
    const {duration,outputs}=await response.json()
    assert.equal(duration,20)
    const sticker=Buffer.from(outputs.find((output:{type:string})=>output.type==='sticker').bytes,'base64')
    assert.ok(Math.abs(webpDuration(sticker)-20)<0.15)
    assert.ok(sticker.length<=500*1024)
    const sound=join(directory,'audio.ogg')
    await writeFile(sound,Buffer.from(outputs.find((output:{type:string})=>output.type==='audio').bytes,'base64'))
    const audioDuration=Number(execFileSync(process.env.FFPROBE_PATH||'ffprobe',[
      '-v','error','-show_entries','format=duration','-of','csv=p=0',sound,
    ]).toString().trim())
    assert.ok(Math.abs(audioDuration-20)<0.1)
    for (const [index, mode] of ['static','animated'].entries()){
      const session=String(index+1).repeat(64)
      const phoneHash=freeTrialPhoneHash('558499999000'+index)
      const codeHash=freeTrialCodeHash('12345678')
      const trials=freeTrialStore()
      assert.equal(await trials.startChallenge(phoneHash,codeHash,'test-'+index),'created')
      assert.equal(await trials.verifyChallenge(phoneHash,codeHash,session),'verified')
      for (const cookie of [`figuraria_free_trial=${session}`,`figuraria_wallet=${vip}`]){
        const created=await fetch(`${origin}/api/create?mode=${mode}&duration=2`,
          {method:'POST',headers:{origin,'Content-Type':'video/mp4',cookie},body:input})
        assert.equal(created.status,200,await created.clone().text())
        const {outputs}=await created.json()
        assert.deepEqual(outputs.map((output:{type:string})=>output.type),['sticker'])
        const animation=webpDuration(Buffer.from(outputs[0].bytes,'base64'))
        assert.ok(mode==='animated'?animation>0:animation===0)
      }
      assert.equal((await trials.status(session)).state,'reserved')
    }
  }finally{
    await new Promise<void>(resolve=>server.close(()=>resolve()))
    store.db.close()
    await rm(directory,{recursive:true,force:true})
  }
})

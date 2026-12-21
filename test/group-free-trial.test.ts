import {test} from 'node:test'
import {strict as assert} from 'node:assert'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

test('resgate grátis limita duração, código e número',()=>{
  const directory=mkdtempSync(join(tmpdir(),'figuraria-free-test-'))
  const moduleUrl=new URL('../src/group-free-trial.ts',import.meta.url).href
  const script=`
    import {strict as assert} from 'node:assert'
    const m=await import(${JSON.stringify(moduleUrl)})
    const outputs=[{type:'sticker',mime:'image/webp',filename:'figuraria.webp',bytes:Buffer.from('teste')}]
    await assert.rejects(()=>m.createGroupFreeTrial(outputs,11))
    const first=await m.createGroupFreeTrial(outputs,10)
    assert.equal(m.normalizeGroupTrialCode('Meu código: '+first.code+'\u200b'),first.code)
    assert.equal(m.normalizeGroupTrialCode(first.code+'A'),'')
    const second=await m.createGroupFreeTrial(outputs,5)
    const claim=await m.claimGroupFreeTrial(first.code,'5584123456789')
    assert.equal(claim.state,'claimed')
    assert.equal((await m.claimGroupFreeTrial(second.code,'5584123456789')).state,'busy')
    assert.equal((await m.claimGroupFreeTrial(first.code,'5584123456789')).state,'busy')
    const realNow=Date.now
    Date.now=()=>realNow()+91_000
    const retry=await m.claimGroupFreeTrial(first.code,'5584123456789')
    Date.now=realNow
    assert.equal(retry.state,'claimed')
    assert.equal(retry.resumed,true)
    await m.completeGroupFreeTrial(claim.codeHash,claim.phoneHash)
    assert.equal((await m.claimGroupFreeTrial(first.code,'5584987654321')).state,'invalid')
    assert.equal((await m.claimGroupFreeTrial(second.code,'5584123456789')).state,'used')
    const other=await m.claimGroupFreeTrial(second.code,'5584987654321')
    assert.equal(other.state,'claimed')
    await m.releaseGroupFreeTrial(other.codeHash,other.phoneHash)
    assert.equal((await m.claimGroupFreeTrial(second.code,'5584987654321')).state,'claimed')
  `
  try{
    const result=spawnSync(process.execPath,['--input-type=module','-e',script],{
      cwd:directory,encoding:'utf8',env:{...process.env,NODE_ENV:'test',DATABASE_URL:''}
    })
    assert.equal(result.status,0,result.stderr||result.error?.message)
  }finally{rmSync(directory,{recursive:true,force:true})}
})

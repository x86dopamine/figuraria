import {test} from 'node:test'
import {strict as assert} from 'node:assert'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {freeVipNotice} from '../src/free-vip-notice.ts'
import {isAllowedFreeTrialGroupMessage,isModeratableFreeTrialGroupMessage} from '../src/group-free-trial.ts'

test('grupo grátis só permite códigos de resgate e o comando .indicar',()=>{
  assert.equal(isAllowedFreeTrialGroupMessage('FGN-0123456789ABCDEF01234567'),true)
  assert.equal(isAllowedFreeTrialGroupMessage('Código: fgn-0123456789abcdef01234567'),true)
  assert.equal(isAllowedFreeTrialGroupMessage('.indicar'),false)
  assert.equal(isAllowedFreeTrialGroupMessage('.indicar',true),true)
  assert.equal(isAllowedFreeTrialGroupMessage('bom dia'),false)
  assert.equal(isAllowedFreeTrialGroupMessage(''),false)
})

test('moderação do grupo ignora entradas, saídas e notificações do WhatsApp',()=>{
  const text={conversation:'bom dia'}
  assert.equal(isModeratableFreeTrialGroupMessage({messageStubType:undefined},text),true)
  assert.equal(isModeratableFreeTrialGroupMessage({messageStubType:0},text),true)
  assert.equal(isModeratableFreeTrialGroupMessage({messageStubType:6},text),false)
  assert.equal(isModeratableFreeTrialGroupMessage({messageStubType:9},text),false)
  assert.equal(isModeratableFreeTrialGroupMessage({},null),false)
  assert.equal(isModeratableFreeTrialGroupMessage({},{}),false)
  assert.equal(isModeratableFreeTrialGroupMessage({},{protocolMessage:{type:0}}),false)
  assert.equal(isModeratableFreeTrialGroupMessage({},{groupStatusMessage:{}}),false)
  assert.equal(isModeratableFreeTrialGroupMessage({},{senderKeyDistributionMessage:{}}),false)
})

test('resgate grátis limita duração, código e número',()=>{
  const directory=mkdtempSync(join(tmpdir(),'figuraria-free-test-'))
  const moduleUrl=new URL('../src/group-free-trial.ts',import.meta.url).href
  const script=`
    import {strict as assert} from 'node:assert'
    const m=await import(${JSON.stringify(moduleUrl)})
    const outputs=[{type:'sticker',mime:'image/webp',filename:'figuraria.webp',bytes:Buffer.from('teste')}]
    await assert.rejects(()=>m.createGroupFreeTrial(outputs,11))
    assert.equal(await m.loadPendingGroupFreeTrialForPreparation('a'.repeat(64)),null)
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
    assert.equal(await m.renewGroupFreeTrial('5584000000000'),'not-found')
    assert.equal(await m.renewGroupFreeTrial('+55 84 1234-56789'),'renewed')
    assert.equal(await m.renewGroupFreeTrial('5584123456789'),'available')
    assert.equal((await m.claimGroupFreeTrial(first.code,'5584123456789')).state,'invalid')
    const third=await m.createGroupFreeTrial(outputs,4)
    const renewed=await m.claimGroupFreeTrial(third.code,'5584123456789')
    assert.equal(renewed.state,'claimed')
    await m.releaseGroupFreeTrial(renewed.codeHash,renewed.phoneHash)
    const again=await m.claimGroupFreeTrial(third.code,'5584123456789')
    assert.equal(again.state,'claimed')
    await m.completeGroupFreeTrial(again.codeHash,again.phoneHash)
    const fourth=await m.createGroupFreeTrial(outputs,4)
    assert.equal((await m.claimGroupFreeTrial(fourth.code,'5584123456789')).state,'used')
    const mobile=await m.claimGroupFreeTrial(fourth.code,'5584998765432')
    assert.equal(mobile.state,'claimed')
    await m.completeGroupFreeTrial(mobile.codeHash,mobile.phoneHash)
    assert.equal(await m.renewGroupFreeTrial('558498765432'),'renewed')
    const fifth=await m.createGroupFreeTrial(outputs,4)
    const mobileAgain=await m.claimGroupFreeTrial(fifth.code,'5584998765432')
    assert.equal(mobileAgain.state,'claimed')
    await m.completeGroupFreeTrial(mobileAgain.codeHash,mobileAgain.phoneHash)
    assert.equal((await m.claimGroupFreeTrial((await m.createGroupFreeTrial(outputs,4)).code,'558498765432')).state,'used')
    const expiredPhone='5584990002211'
    const expired=await m.createGroupFreeTrial(outputs,4)
    const oldClaim=await m.claimGroupFreeTrial(expired.code,expiredPhone)
    assert.equal(oldClaim.state,'claimed')
    const busy=await m.claimGroupFreeTrial(expired.code,expiredPhone)
    assert.equal(busy.state,'busy')
    assert.ok(busy.retryInMs>0&&busy.retryInMs<=90_000)
    Date.now=()=>realNow()+31*60_000
    const newCode=await m.createGroupFreeTrial(outputs,4)
    const afterExpiration=await m.claimGroupFreeTrial(newCode.code,expiredPhone)
    assert.equal(afterExpiration.state,'claimed')
    assert.equal(afterExpiration.resumed,false)
    assert.equal((await m.claimGroupFreeTrial(expired.code,expiredPhone)).state,'invalid')
    await m.completeGroupFreeTrial(afterExpiration.codeHash,afterExpiration.phoneHash,expiredPhone)
    const afterSent=await m.createGroupFreeTrial(outputs,4)
    assert.equal((await m.claimGroupFreeTrial(afterSent.code,expiredPhone)).state,'used')
    Date.now=realNow
    const validKey=process.env.CAKTO_DELIVERY_ENCRYPTION_KEY
    process.env.CAKTO_DELIVERY_ENCRYPTION_KEY='chave-do-site-para-teste'
    const blocked=await m.createGroupFreeTrial(outputs,4)
    const recoverPhone='5584990001122'
    process.env.CAKTO_DELIVERY_ENCRYPTION_KEY='chave-diferente-no-bot'
    assert.equal((await m.claimGroupFreeTrial(blocked.code,recoverPhone)).state,'unavailable')
    assert.equal((await m.claimGroupFreeTrial(blocked.code,recoverPhone)).state,'unavailable')
    process.env.CAKTO_DELIVERY_ENCRYPTION_KEY='chave-do-site-para-teste'
    const recovered=await m.claimGroupFreeTrial(blocked.code,recoverPhone)
    assert.equal(recovered.state,'claimed')
    assert.equal(recovered.resumed,false)
    assert.deepEqual(recovered.outputs[0].bytes,outputs[0].bytes)
    await m.completeGroupFreeTrial(recovered.codeHash,recovered.phoneHash,recoverPhone)
    if(validKey===undefined)delete process.env.CAKTO_DELIVERY_ENCRYPTION_KEY
    else process.env.CAKTO_DELIVERY_ENCRYPTION_KEY=validKey
    const {DatabaseSync}=await import('node:sqlite')
    const {freeTrialPhoneHash}=await import(${JSON.stringify(moduleUrl.replace('group-free-trial.ts','free-trial-store.ts'))})
    const old=new DatabaseSync('.local-billing/free-trials.sqlite')
    old.exec('CREATE TABLE free_trials(phone_hash TEXT PRIMARY KEY,state TEXT)')
    old.prepare('INSERT INTO free_trials VALUES(?,?)').run(freeTrialPhoneHash('5584991112233'),'spent')
    old.close()
    const legacy=await m.createGroupFreeTrial(outputs,4)
    assert.equal((await m.claimGroupFreeTrial(legacy.code,'5584991112233')).state,'used')
    assert.equal(await m.renewGroupFreeTrial('5584991112233'),'renewed')
    const legacyClaim=await m.claimGroupFreeTrial(legacy.code,'5584991112233')
    assert.equal(legacyClaim.state,'claimed')
    await m.completeGroupFreeTrial(legacyClaim.codeHash,legacyClaim.phoneHash)
    assert.equal((await m.claimGroupFreeTrial((await m.createGroupFreeTrial(outputs,4)).code,'5584991112233')).state,'used')
  `
  try{
    const result=spawnSync(process.execPath,['--input-type=module','-e',script],{
      cwd:directory,encoding:'utf8',env:{...process.env,NODE_ENV:'test',DATABASE_URL:'',LOCAL_WHATSAPP_ADMIN_SECRET:'test-group-admin-secret-stable'}
    })
    assert.equal(result.status,0,result.stderr||result.error?.message)
  }finally{rmSync(directory,{recursive:true,force:true})}
})

test('oferta após resgate mantém a indicação original separada do convite pessoal',()=>{
  const inviter='a'.repeat(32)
  const buyer='b'.repeat(32)
  const text=freeVipNotice(true,buyer,inviter)
  const links=[...text.matchAll(/https:\/\/figuraria\.onrender\.com\/convite\/\S+/g)].map(match=>new URL(match[0]))
  assert.deepEqual(links.map(link=>[link.pathname,link.searchParams.get('plano')]),[
    ['/convite/'+buyer,null],
    ['/convite/'+inviter,'pack_10'],
    ['/convite/'+inviter,'vip_lifetime'],
  ])
  assert.ok(text.indexOf('Compartilhe seu link e ganhe créditos')<text.indexOf('Conheça os planos'))
  assert.doesNotMatch(text,/chat\.whatsapp\.com|Já pagou o VIP/)
  assert.match(freeVipNotice(true,buyer),/https:\/\/pay\.cakto\.com\.br\//)
})

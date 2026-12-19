import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clearPostgresAuthState, createPostgresAuthState, type AuthRepository, type EncryptedAuthValue } from '../src/local-whatsapp-auth.ts'

function memoryRepository(): { repository: AuthRepository; rows: Map<string,EncryptedAuthValue> } {
  const rows=new Map<string,EncryptedAuthValue>()
  const id=(kind:string,key:string)=>kind+'\0'+key
  return {rows,repository:{
    async get(kind,key){return rows.get(id(kind,key))??null},
    async apply(changes){
      for(const change of changes){
        if(change.value)rows.set(id(change.kind,change.key),change.value)
        else rows.delete(id(change.kind,change.key))
      }
    },
    async clear(){rows.clear()},
  }}
}

test('persists encrypted Baileys credentials and signal keys across instances',async()=>{
  const {repository,rows}=memoryRepository()
  const first=await createPostgresAuthState('a'.repeat(43),repository)
  first.state.creds.accountSyncCounter=42
  first.state.creds.advSecretKey='private-credential-marker'
  await first.saveCreds()
  await first.state.keys.set({session:{'15551234567:1@s.whatsapp.net':Buffer.from('signal-key-marker')}})

  for(const stored of rows.values()){
    assert.equal(stored.ciphertext.includes(Buffer.from('private-credential-marker')),false)
    assert.equal(stored.ciphertext.includes(Buffer.from('signal-key-marker')),false)
  }
  const restored=await createPostgresAuthState('a'.repeat(43),repository)
  assert.equal(restored.state.creds.accountSyncCounter,42)
  assert.equal(restored.state.creds.advSecretKey,'private-credential-marker')
  const keys=await restored.state.keys.get('session',['15551234567:1@s.whatsapp.net'])
  assert.deepEqual(keys['15551234567:1@s.whatsapp.net'],Buffer.from('signal-key-marker'))
})

test('removing a signal key persists the removal',async()=>{
  const {repository}=memoryRepository()
  const first=await createPostgresAuthState('b'.repeat(43),repository)
  await first.state.keys.set({session:{'contact@s.whatsapp.net':Buffer.from('key')}})
  await first.state.keys.set({session:{'contact@s.whatsapp.net':null}})
  const restored=await createPostgresAuthState('b'.repeat(43),repository)
  assert.deepEqual(await restored.state.keys.get('session',['contact@s.whatsapp.net']),{})
})

test('clears a saved session without needing to decrypt it',async()=>{
  const {repository,rows}=memoryRepository()
  const first=await createPostgresAuthState('c'.repeat(43),repository)
  first.state.creds.registered=true
  await first.saveCreds()
  assert.equal(rows.size,1)
  await clearPostgresAuthState(repository)
  assert.equal(rows.size,0)
})

test('rejects a weak or missing encryption secret',async()=>{
  const {repository}=memoryRepository()
  await assert.rejects(createPostgresAuthState('too-short',repository),/32 caracteres/)
})

test('rejects tampered encrypted session without replacing it',async()=>{
  const {repository,rows}=memoryRepository()
  const session=await createPostgresAuthState('d'.repeat(43),repository)
  await session.saveCreds()
  const stored=rows.get('creds\0creds')!
  stored.tag=Buffer.from(stored.tag);stored.tag[0]^=1
  await assert.rejects(createPostgresAuthState('d'.repeat(43),repository),/abrir a sessão/)
  assert.equal(rows.size,1)
})

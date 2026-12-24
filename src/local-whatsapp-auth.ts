import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { initAuthCreds, BufferJSON } from 'baileys/lib/Utils/index.js'
import { proto, type AuthenticationCreds, type AuthenticationState, type SignalDataSet, type SignalDataTypeMap } from 'baileys'
import { pool, transaction } from './db.ts'

export type EncryptedAuthValue={iv:Buffer,tag:Buffer,ciphertext:Buffer}
export type AuthChange={kind:string,key:string,value:EncryptedAuthValue|null}
export type AuthRepository={
  get(kind:string,key:string):Promise<EncryptedAuthValue|null>,
  apply(changes:AuthChange[]):Promise<void>,
  clear():Promise<void>,
}

export function whatsappAuthRepository(slot:1|2):AuthRepository{
  const table=slot===1?'local_whatsapp_group_auth':'local_whatsapp_auth'
  return {
    async get(kind,key){
      const {rows:[row]}=await pool.query<EncryptedAuthValue>(
        `SELECT iv,tag,ciphertext FROM ${table} WHERE kind=$1 AND auth_key=$2`,[kind,key])
      return row??null
    },
    async apply(changes){
      await transaction(async client=>{
        for(const change of changes){
          if(!change.value){
            await client.query(`DELETE FROM ${table} WHERE kind=$1 AND auth_key=$2`,[change.kind,change.key])
            continue
          }
          await client.query(`INSERT INTO ${table}(kind,auth_key,iv,tag,ciphertext)
            VALUES($1,$2,$3,$4,$5) ON CONFLICT(kind,auth_key) DO UPDATE SET
            iv=excluded.iv,tag=excluded.tag,ciphertext=excluded.ciphertext,updated_at=now()`,
          [change.kind,change.key,change.value.iv,change.value.tag,change.value.ciphertext])
        }
      })
    },
    async clear(){await pool.query(`DELETE FROM ${table}`)},
  }
}

const postgresRepository=whatsappAuthRepository(2)

export async function clearPostgresAuthState(repository:AuthRepository=postgresRepository){await repository.clear()}

function encryptionKey(secret:string){
  if(typeof secret!=='string'||secret.length<32)throw Error('LOCAL_WHATSAPP_ADMIN_SECRET precisa ter pelo menos 32 caracteres.')
  return createHash('sha256').update('figuraria-baileys-auth\0').update(secret).digest()
}

function encrypt(value:unknown,key:Buffer):EncryptedAuthValue{
  const iv=randomBytes(12)
  const cipher=createCipheriv('aes-256-gcm',key,iv)
  const plaintext=Buffer.from(JSON.stringify(value,BufferJSON.replacer))
  const ciphertext=Buffer.concat([cipher.update(plaintext),cipher.final()])
  return {iv,tag:cipher.getAuthTag(),ciphertext}
}

function decrypt(value:EncryptedAuthValue,key:Buffer):unknown{
  try{
    const decipher=createDecipheriv('aes-256-gcm',key,value.iv)
    decipher.setAuthTag(value.tag)
    const plaintext=Buffer.concat([decipher.update(value.ciphertext),decipher.final()])
    return JSON.parse(plaintext.toString('utf8'),BufferJSON.reviver)
  }catch{throw Error('Não foi possível abrir a sessão WhatsApp salva. Confira o segredo do painel.')}
}

export async function createPostgresAuthState(secret:string,repository:AuthRepository=postgresRepository):Promise<{
  state:AuthenticationState;saveCreds:()=>Promise<void>
}>{
  const key=encryptionKey(secret)
  const saved=await repository.get('creds','creds')
  const creds=saved?decrypt(saved,key) as AuthenticationCreds:initAuthCreds()
  const keys:AuthenticationState['keys']={
    async get<T extends keyof SignalDataTypeMap>(type:T,ids:string[]){
      const values=await Promise.all(ids.map(async id=>({id,row:await repository.get(String(type),id)})))
      const result:Record<string,SignalDataTypeMap[T]>={}
      for(const {id,row} of values){
        if(!row)continue
        let value=decrypt(row,key)
        if(type==='app-state-sync-key'&&value)value=proto.Message.AppStateSyncKeyData.fromObject(value as object)
        result[id]=value as SignalDataTypeMap[T]
      }
      return result
    },
    async set(data:SignalDataSet){
      const changes:AuthChange[]=[]
      for(const [type,items] of Object.entries(data))for(const [id,value] of Object.entries(items??{}))
        changes.push({kind:type,key:id,value:value===null?null:encrypt(value,key)})
      if(changes.length)await repository.apply(changes)
    },
    async clear(){await clearPostgresAuthState(repository)},
  }
  return {
    state:{creds,keys},
    async saveCreds(){await repository.apply([{kind:'creds',key:'creds',value:encrypt(creds,key)}])},
  }
}

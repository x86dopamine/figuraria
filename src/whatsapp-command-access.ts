import { pool, transaction } from './db.ts'
import { freeTrialPhoneHash } from './free-trial-store.ts'

export const defaultCommandPhones=['5584921769767']
const validPhone=(phone:string)=>/^[1-9]\d{7,14}$/.test(phone)

export function hasCommandUnlimitedAccess(phone:string,phones:readonly string[]){
  const normalized=phone.replace(/\D/g,'')
  return validPhone(normalized)&&phones.some(candidate=>candidate.replace(/\D/g,'')===normalized)
}

export function normalizeCommandPhones(value:unknown):string[]{
  if(!Array.isArray(value)||value.length<1||value.length>20||value.some(phone=>typeof phone!=='string'))
    throw Error('Informe de 1 a 20 números com DDI, somente dígitos.')
  const phones=[...new Set((value as string[]).map(phone=>phone.replace(/\D/g,'')))].sort()
  if(phones.some(phone=>!validPhone(phone)))throw Error('Confira os números: use DDI, DDD e telefone, somente dígitos.')
  return phones
}

export function commandPhoneHash(phone:string){
  const normalized=phone.replace(/\D/g,'')
  if(!validPhone(normalized))throw Error('Número do WhatsApp inválido para consultar créditos.')
  return freeTrialPhoneHash(normalized)
}

export async function listCommandPhones():Promise<string[]>{
  const result=await pool.query<{phone:string}>('SELECT phone FROM figuraria_whatsapp_command_phones ORDER BY phone')
  return result.rows.map(row=>row.phone)
}

export async function replaceCommandPhones(value:unknown):Promise<string[]>{
  const phones=normalizeCommandPhones(value)
  return transaction(async client=>{
    await client.query('DELETE FROM figuraria_whatsapp_command_phones')
    for(const phone of phones)await client.query('INSERT INTO figuraria_whatsapp_command_phones(phone,created_at) VALUES($1,$2)',[phone,Date.now()])
    return phones
  })
}

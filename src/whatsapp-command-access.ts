import { pool, transaction } from './db.ts'
import { freeTrialPhoneHash } from './free-trial-store.ts'

export const defaultCommandPhones=['5584921769767']
const validPhone=(phone:string)=>/^[1-9]\d{7,14}$/.test(phone)

/**
 * Brasil is the default in the Figuraria phone forms. Treat 10- and 11-digit
 * numbers as Brazilian national numbers and map the optional ninth digit so
 * checkout and WhatsApp can match older stored phone formats.
 */
function brazilNationalVariants(national:string){
  const variants=new Set([national])
  if(national.length===10&&/^[1-9]\d$/.test(national.slice(0,2))&&/^[6-9]\d{7}$/.test(national.slice(2)))
    variants.add(national.slice(0,2)+'9'+national.slice(2))
  if(national.length===11&&/^[1-9]\d$/.test(national.slice(0,2))&&national[2]==='9'&&/^[6-9]\d{7}$/.test(national.slice(3)))
    variants.add(national.slice(0,2)+national.slice(3))
  return [...variants]
}

export function commandPhoneVariants(value:string):string[]{
  const digits=value.replace(/\D/g,'')
  if(!validPhone(digits))return []
  const brazilE164=digits.startsWith('55')&&(digits.length===12||digits.length===13)
  const explicitForeign=/^\s*\+/.test(value)&&!brazilE164
  if(explicitForeign)return [digits]
  const national=brazilE164?digits.slice(2):(digits.length===10||digits.length===11?digits:'')
  if(!national)return [digits]
  const variants=new Set([digits])
  for(const local of brazilNationalVariants(national)){
    variants.add(local)
    variants.add('55'+local)
  }
  return [...variants]
}

function canonicalCommandPhone(value:string){
  const variants=commandPhoneVariants(value)
  if(!variants.length) return ''
  const brazil=variants.find(phone=>phone.startsWith('55')&&phone.length===13)||variants.find(phone=>phone.startsWith('55')&&phone.length===12)
  if(/^\s*\+/.test(value))return brazil?'+'+brazil:'+'+variants[0]
  return brazil||variants[0]
}

export function hasCommandUnlimitedAccess(phone:string,phones:readonly string[]){
  const candidates=new Set(commandPhoneVariants(phone))
  return candidates.size>0&&phones.some(candidate=>commandPhoneVariants(candidate).some(value=>candidates.has(value)))
}

export function normalizeCommandPhones(value:unknown):string[]{
  if(!Array.isArray(value)||value.length<1||value.length>20||value.some(phone=>typeof phone!=='string'))
    throw Error('Informe de 1 a 20 números com DDI, somente dígitos.')
  const phones=[...new Set((value as string[]).map(canonicalCommandPhone))].sort()
  if(phones.some(phone=>!phone))throw Error('Confira os números: use DDI, DDD e telefone, somente dígitos. Sem DDI, o painel assume Brasil.')
  return phones
}

export function commandPhoneHash(phone:string){
  const normalized=phone.replace(/\D/g,'')
  if(!validPhone(normalized))throw Error('Número do WhatsApp inválido para consultar créditos.')
  return freeTrialPhoneHash(normalized)
}

export function commandPhoneHashVariants(phone:string){
  const variants=commandPhoneVariants(phone)
  if(!variants.length)throw Error('Número do WhatsApp inválido para consultar créditos.')
  return [...new Set(variants.map(freeTrialPhoneHash))]
}

export async function listCommandPhones():Promise<string[]>{
  const result=await pool.query<{phone:string}>('SELECT phone FROM figuraria_whatsapp_command_phones ORDER BY phone')
  return [...new Set(result.rows.map(row=>canonicalCommandPhone(row.phone)).filter(Boolean))].sort()
}

export async function replaceCommandPhones(value:unknown):Promise<string[]>{
  const phones=normalizeCommandPhones(value)
  return transaction(async client=>{
    await client.query('DELETE FROM figuraria_whatsapp_command_phones')
    for(const phone of phones)await client.query('INSERT INTO figuraria_whatsapp_command_phones(phone,created_at) VALUES($1,$2)',[phone,Date.now()])
    return phones
  })
}

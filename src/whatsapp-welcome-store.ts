import { randomUUID } from 'node:crypto'
import { pool } from './db.ts'
import { freeTrialHash } from './free-trial-store.ts'
import { commandPhoneVariants } from './whatsapp-command-access.ts'

export type WelcomeReservationResult={reservationId:string}|{reason:'sent'|'busy'}

function phoneHash(phone:string){
  const normalized=phone.replace(/\D/g,'')
  if(!/^[1-9]\d{7,14}$/.test(normalized))throw Error('Número de WhatsApp inválido.')
  const variants=commandPhoneVariants(normalized)
  const canonical=variants.find(value=>value.startsWith('55')&&value.length===13)||variants[0]||normalized
  return freeTrialHash('plan-welcome-v1',canonical)
}

export async function reserveFirstContactWelcome(phone:string):Promise<WelcomeReservationResult>{
  const hash=phoneHash(phone)
  const reservationId=randomUUID()
  const result=await pool.query(
    `INSERT INTO whatsapp_first_contact_welcomes(phone_hash,state,reservation_id,reserved_until)
     VALUES($1,'pending',$2,now()+interval '10 minutes')
     ON CONFLICT(phone_hash) DO UPDATE
       SET state='pending',reservation_id=EXCLUDED.reservation_id,
           reserved_until=EXCLUDED.reserved_until,sent_at=NULL
       WHERE whatsapp_first_contact_welcomes.state='pending'
         AND whatsapp_first_contact_welcomes.reserved_until<=now()
     RETURNING reservation_id`,
    [hash,reservationId]
  )
  if(result.rowCount)return {reservationId}
  const existing=await pool.query<{state:string}>(
    'SELECT state FROM whatsapp_first_contact_welcomes WHERE phone_hash=$1',[hash]
  )
  return {reason:existing.rows[0]?.state==='sent'?'sent':'busy'}
}

export async function completeFirstContactWelcome(phone:string,reservationId:string):Promise<boolean>{
  const result=await pool.query(
    `UPDATE whatsapp_first_contact_welcomes
       SET state='sent',reservation_id=NULL,reserved_until=NULL,sent_at=now()
     WHERE phone_hash=$1 AND reservation_id=$2 AND state='pending'`,
    [phoneHash(phone),reservationId]
  )
  return result.rowCount===1
}

export async function releaseFirstContactWelcome(phone:string,reservationId:string):Promise<void>{
  await pool.query(
    "DELETE FROM whatsapp_first_contact_welcomes WHERE phone_hash=$1 AND reservation_id=$2 AND state='pending'",
    [phoneHash(phone),reservationId]
  )
}

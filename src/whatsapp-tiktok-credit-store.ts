import { randomUUID } from 'node:crypto'
import { pool } from './db.ts'
import { freeTrialPhoneHash } from './free-trial-store.ts'

export type TikTokCreditReservation={reservationId:string}
export type TikTokCreditReservationResult=TikTokCreditReservation|{reason:'used'|'busy'}

function phoneHash(phone:string){
  const normalized=phone.replace(/\D/g,'')
  if(!/^[1-9]\d{7,14}$/.test(normalized))throw Error('Número de WhatsApp inválido.')
  return freeTrialPhoneHash(normalized)
}

export async function reserveTikTokFreeCredit(phone:string):Promise<TikTokCreditReservationResult>{
  const hash=phoneHash(phone)
  const reservationId=randomUUID()
  const result=await pool.query(
    `INSERT INTO whatsapp_tiktok_free_uses(phone_hash,state,reservation_id,reserved_until)
     VALUES($1,'pending',$2,now()+interval '1 hour')
     ON CONFLICT(phone_hash) DO UPDATE
       SET state='pending',reservation_id=EXCLUDED.reservation_id,
           reserved_until=EXCLUDED.reserved_until,used_at=NULL
       WHERE whatsapp_tiktok_free_uses.state='pending'
         AND whatsapp_tiktok_free_uses.reserved_until<=now()
     RETURNING reservation_id`,
    [hash,reservationId]
  )
  if(result.rowCount)return {reservationId}
  const existing=await pool.query<{state:string}>(
    'SELECT state FROM whatsapp_tiktok_free_uses WHERE phone_hash=$1',[hash]
  )
  return {reason:existing.rows[0]?.state==='used'?'used':'busy'}
}

export async function completeTikTokFreeCredit(phone:string,reservationId:string):Promise<boolean>{
  const result=await pool.query(
    `UPDATE whatsapp_tiktok_free_uses
       SET state='used',reservation_id=NULL,reserved_until=NULL,used_at=now()
     WHERE phone_hash=$1 AND reservation_id=$2 AND state='pending'`,
    [phoneHash(phone),reservationId]
  )
  return result.rowCount===1
}

export async function releaseTikTokFreeCredit(phone:string,reservationId:string):Promise<void>{
  await pool.query(
    "DELETE FROM whatsapp_tiktok_free_uses WHERE phone_hash=$1 AND reservation_id=$2 AND state='pending'",
    [phoneHash(phone),reservationId]
  )
}

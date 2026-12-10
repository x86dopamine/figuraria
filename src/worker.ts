import { setTimeout as sleep } from 'node:timers/promises'
import { pool, transaction } from './db.ts'
import { deliverOne, processOne } from './flow.ts'

function retentionDays() {
  const days = Number(process.env.RETENTION_DAYS || 30)
  if (!Number.isInteger(days) || days < 8 || days > 365) throw Error('RETENTION_DAYS deve estar entre 8 e 365.')
  return days
}
export async function cleanExpired(days=retentionDays()) {
  await transaction(async c=>{
    await c.query("UPDATE deliveries SET state='unknown',content='',updated_at=now() WHERE state='sending' AND updated_at<now()-interval '5 minutes'")
    await c.query("UPDATE deliveries SET state='failed',content='',updated_at=now() WHERE state='ready' AND created_at<now()-interval '7 days'")
    await c.query("UPDATE inbox SET completed_at=now(),body=NULL,media_id=NULL WHERE completed_at IS NULL AND sent_at<now()-interval '7 days'")
    await c.query("DELETE FROM inbox WHERE created_at<now()-make_interval(days=>$1::int)",[days])
    await c.query("DELETE FROM conversations WHERE last_inbound<now()-make_interval(days=>$1::int)",[days])
    await c.query("DELETE FROM usage_cycles u USING accounts a WHERE u.account_id=a.id AND u.period_start IS DISTINCT FROM a.period_start AND u.period_start<now()-make_interval(days=>$1::int)",[days])
    await c.query("DELETE FROM stripe_events WHERE processed_at<now()-make_interval(days=>$1::int)",[days])
    await c.query("DELETE FROM sticker_transfers WHERE expires_at<now()")
    await c.query("DELETE FROM web_sessions WHERE expires_at<now()")
    await c.query("DELETE FROM login_challenges WHERE expires_at<now()")
    await c.query("DELETE FROM login_limits WHERE expires_at<now()")
  })
}

if (import.meta.main) {
  const days=retentionDays()
  let running=true
  process.once('SIGINT',()=>{running=false})
  process.once('SIGTERM',()=>{running=false})
  async function poll(label:string, run:()=>Promise<boolean>, pause:number) {
    while(running) {
      try {
        if(!await run()) await sleep(pause)
      } catch {
        console.error('Falha temporária em '+label+'.')
        await sleep(Math.min(5000,pause))
      }
    }
  }
  let nextCleanup=0
  let nextTransferCleanup=0
  await Promise.all([
    poll('conversão',processOne,250),
    poll('entrega',deliverOne,250),
    poll('retenção',async()=>{
      if(Date.now()>=nextCleanup) {
        await cleanExpired(days)
        nextCleanup=Date.now()+3600000
      }
      return false
    },1000),
    poll('expiração de códigos',async()=>{
      if(Date.now()<nextTransferCleanup) return false
      await pool.query('DELETE FROM sticker_transfers WHERE expires_at<now()')
      nextTransferCleanup=Date.now()+30_000
      return true
    },1000),
  ])
  await pool.end()
}

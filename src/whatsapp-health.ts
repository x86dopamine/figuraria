import {createHash,randomUUID} from 'node:crypto'
import {pool} from './db.ts'

export type WhatsAppHealthKind='connected'|'disconnected'|'connection_refused'|'send_failed'|'delivery_failed'|'delivered'
type Event={kind:WhatsAppHealthKind,at:number}
const recent:Event[]=[]
const seen=new Map<string,number>()

// Monitoring is best effort and never controls the delivery path.
export function recordWhatsAppHealth(kind:WhatsAppHealthKind,identity?:string){
  const at=Date.now()
  const key=identity?createHash('sha256').update(kind+'\0'+identity).digest('hex'):randomUUID()
  if(identity){
    if(seen.has(key))return
    if(seen.size>=2000)seen.delete(seen.keys().next().value!)
    seen.set(key,at)
  }
  recent.push({kind,at})
  if(recent.length>100)recent.shift()
  if(!process.env.DATABASE_URL)return
  void pool.query('INSERT INTO whatsapp_health_events(event_key,kind,occurred_at) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[key,kind,at])
    .catch(()=>console.warn('[monitoramento] Não foi possível registrar um evento.'))
}

export async function whatsappHealthSummary(){
  const cutoff=Date.now()-86_400_000
  if(!process.env.DATABASE_URL){
    const events=recent.filter(e=>e.at>=cutoff)
    return summarizeWhatsAppHealth(events)
  }
  const result=await pool.query<{kind:WhatsAppHealthKind,count:string,last_at:string}>(
    'SELECT kind,count(*) AS count,max(occurred_at) AS last_at FROM whatsapp_health_events WHERE occurred_at >= $1 GROUP BY kind',[cutoff])
  return summarizeWhatsAppHealth(result.rows.map(row=>({kind:row.kind,at:Number(row.last_at),count:Number(row.count)})))
}
export function summarizeWhatsAppHealth(events:(Event&{count?:number})[]){
  const count=(kinds:WhatsAppHealthKind[])=>events.filter(e=>kinds.includes(e.kind)).reduce((n,e)=>n+(e.count??1),0)
  const last=(kinds:WhatsAppHealthKind[])=>events.filter(e=>kinds.includes(e.kind)).reduce<number|null>((n,e)=>n===null?e.at:Math.max(n,e.at),null)
  return {delivered:count(['delivered']),deliveryFailures:count(['delivery_failed','send_failed']),
    disconnects:count(['disconnected']),lastFailureAt:last(['disconnected','connection_refused','send_failed','delivery_failed']),
    lastConnectedAt:last(['connected'])}
}

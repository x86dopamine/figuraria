import {createHash} from 'node:crypto'
import {mkdirSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import type {IncomingMessage,ServerResponse} from 'node:http'
import {caktoStore,decryptDelivery,encryptDelivery,walletFromRequest} from './cakto.ts'
import {pool} from './db.ts'

type Output={type:string,mime:string,filename:string,bytes:Buffer}
type Payload={outputs:{type:string,mime:string,filename:string,bytes:string}[],duration:number}
const digest=(raw:string)=>createHash('sha256').update(raw).digest('hex')
const postgres=()=>Boolean(process.env.DATABASE_URL||process.env.NODE_ENV==='production')
let sqlite:DatabaseSync|undefined
function local(){
  if(!sqlite){
    mkdirSync('.local-billing',{recursive:true})
    sqlite=new DatabaseSync(process.env.CAKTO_DATABASE_PATH||'.local-billing/cakto.sqlite')
    sqlite.exec('CREATE TABLE IF NOT EXISTS figuraria_pending_redemptions(wallet TEXT PRIMARY KEY,payload TEXT NOT NULL,expires INTEGER NOT NULL,lease INTEGER NOT NULL DEFAULT 0,receipt TEXT)')
  }
  return sqlite
}
export async function savePending(raw:string,outputs:Output[],duration:number){
  const wallet=digest(raw),expires=Date.now()+86400000
  const payload=encryptDelivery({outputs:outputs.map(x=>({...x,bytes:x.bytes.toString('base64')})),duration},'pending:'+wallet)
  if(postgres()){
    await pool.query('DELETE FROM figuraria_pending_redemptions WHERE expires<=$1',[Date.now()])
    await pool.query('INSERT INTO figuraria_pending_redemptions(wallet,payload,expires) VALUES($1,$2,$3) ON CONFLICT(wallet) DO UPDATE SET payload=EXCLUDED.payload,expires=EXCLUDED.expires,receipt=NULL',[wallet,payload,expires])
  }else{
    local().prepare('DELETE FROM figuraria_pending_redemptions WHERE expires<=?').run(Date.now())
    local().prepare('INSERT INTO figuraria_pending_redemptions(wallet,payload,expires) VALUES(?,?,?) ON CONFLICT(wallet) DO UPDATE SET payload=excluded.payload,expires=excluded.expires,receipt=NULL').run(wallet,payload,expires)
  }
}
async function pending(raw:string):Promise<Payload|null>{
  if(!raw||!await caktoStore().hasWallet(raw))return null
  const wallet=digest(raw)
  const row=postgres()?(await pool.query<{payload:string}>('SELECT payload FROM figuraria_pending_redemptions WHERE wallet=$1 AND expires>$2',[wallet,Date.now()])).rows[0]
    :local().prepare('SELECT payload FROM figuraria_pending_redemptions WHERE wallet=? AND expires>?').get(wallet,Date.now()) as {payload:string}|undefined
  return row?decryptDelivery<Payload>(row.payload,'pending:'+wallet):null
}
export async function hasPending(raw:string){
  if(!raw||!await caktoStore().hasWallet(raw))return false
  const wallet=digest(raw),now=Date.now()
  if(postgres())return Boolean((await pool.query('SELECT 1 FROM figuraria_pending_redemptions WHERE wallet=$1 AND expires>$2',[wallet,now])).rowCount)
  return Boolean(local().prepare('SELECT 1 FROM figuraria_pending_redemptions WHERE wallet=? AND expires>?').get(wallet,now))
}
export async function consumePending(raw:string,receipt:unknown){
  if(!raw||typeof receipt!=='string')return
  const wallet=digest(raw)
  if(postgres())await pool.query('DELETE FROM figuraria_pending_redemptions WHERE wallet=$1 AND receipt=$2',[wallet,receipt])
  else local().prepare('DELETE FROM figuraria_pending_redemptions WHERE wallet=? AND receipt=?').run(wallet,receipt)
}
export async function pendingRedemptionRoute(req:IncomingMessage,res:ServerResponse,url:URL){
  if(!['/api/redemption/status','/api/redemption/redeem'].includes(url.pathname))return false
  const reply=(status:number,data:unknown)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data))}
  if(url.pathname==='/api/redemption/status'&&req.method==='GET'){
    try{reply(200,{pending:await hasPending(walletFromRequest(req))})}catch{reply(503,{error:'Não foi possível consultar o resgate.'})}
    return true
  }
  if(req.method!=='POST'){reply(405,{error:'Método inválido.'});return true}
  let sameOrigin=false
  try{sameOrigin=Boolean(req.headers.origin&&new URL(req.headers.origin).host===req.headers.host)}catch{}
  if(!sameOrigin){reply(403,{error:'Atualize a página.'});return true}
  try{
    let raw=walletFromRequest(req)
    const access=await caktoStore().status(raw)
    if(!access.active){reply(403,{error:'Escolha um plano para resgatar sua figurinha.'});return true}
    const saved=await pending(raw)
    if(!saved){reply(404,{error:'Este resgate expirou ou não foi encontrado.'});return true}
    const outputs=saved.outputs.map(x=>({...x,bytes:Buffer.from(x.bytes,'base64')}))
    const wallet=digest(raw)
    const now=Date.now()
    const claim=postgres()
      ?(await pool.query<{receipt:string|null}>('UPDATE figuraria_pending_redemptions SET lease=$1 WHERE wallet=$2 AND (lease<$3 OR receipt IS NOT NULL) RETURNING receipt',[now+30000,wallet,now])).rows[0]
      :local().prepare('UPDATE figuraria_pending_redemptions SET lease=? WHERE wallet=? AND (lease<? OR receipt IS NOT NULL) RETURNING receipt').get(now+30000,wallet,now) as {receipt:string|null}|undefined
    if(!claim){reply(409,{error:'Seu resgate está sendo preparado. Tente novamente em instantes.'});return true}
    let generationReceipt=claim.receipt
    if(!generationReceipt){
      const reservation=await caktoStore().reserve(raw)
      try{
        generationReceipt=await caktoStore().receipt(raw,outputs)
        await caktoStore().finish(reservation,true)
        if(postgres())await pool.query('UPDATE figuraria_pending_redemptions SET receipt=$1,lease=0 WHERE wallet=$2',[generationReceipt,wallet])
        else local().prepare('UPDATE figuraria_pending_redemptions SET receipt=?,lease=0 WHERE wallet=?').run(generationReceipt,wallet)
      }catch(error){await caktoStore().finish(reservation,false);throw error}
    }
    reply(200,{...saved,generationReceipt});return true
  }catch{reply(503,{error:'Não foi possível preparar o resgate agora.'});return true}
}

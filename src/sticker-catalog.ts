import { randomBytes } from 'node:crypto'
import type { IncomingMessage,ServerResponse } from 'node:http'
import type { MediaOutput } from './media.ts'
import { pool } from './db.ts'
import { catalog } from './catalog.ts'
import { caktoReady } from './cakto.ts'

const codePattern=/^FIG-[A-F0-9]{6}$/
type CatalogRow={code:string,sticker:Buffer,audio:Buffer,duration:number,created_at:Date}
const json=(res:ServerResponse,status:number,data:unknown)=>{
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'})
  res.end(JSON.stringify(data))
}

export async function publishCatalogSticker(outputs:MediaOutput[],seconds:number){
  const sticker=outputs.find(output=>output.type==='sticker')?.bytes
  const audio=outputs.find(output=>output.type==='audio')?.bytes
  if(!sticker?.length||sticker.length>900*1024||!audio?.length||audio.length>1_000_000)
    throw Error('A figurinha precisa conter imagem e áudio dentro dos limites do catálogo.')
  if(!Number.isFinite(seconds)||seconds<1||seconds>20)throw Error('A duração da figurinha do catálogo é inválida.')
  for(let attempt=0;attempt<5;attempt++){
    const code='FIG-'+randomBytes(3).toString('hex').toUpperCase()
    try{
      await pool.query('INSERT INTO figuraria_sticker_catalog(code,sticker,audio,duration) VALUES($1,$2,$3,$4)',
        [code,sticker,audio,Math.round(seconds)])
      return code
    }catch(error){
      if((error as {code?:string})?.code==='23505'&&attempt<4)continue
      throw error
    }
  }
  throw Error('Não foi possível gerar um código único para a figurinha.')
}

export async function getCatalogSticker(code:string){
  const normalized=code.trim().toUpperCase()
  if(!codePattern.test(normalized))return null
  const result=await pool.query<CatalogRow>('SELECT code,sticker,audio,duration FROM figuraria_sticker_catalog WHERE code=$1',[normalized])
  const row=result.rows[0]
  if(!row)return null
  return {code:row.code,seconds:Number(row.duration),outputs:[
    {type:'sticker',mime:'image/webp',bytes:Buffer.from(row.sticker)},
    {type:'audio',mime:'audio/ogg',bytes:Buffer.from(row.audio)}
  ] as MediaOutput[]}
}

export async function stickerCatalogRoute(req:IncomingMessage,res:ServerResponse,url:URL){
  if(url.pathname==='/api/sticker-catalog'){
    if(req.method!=='GET'){json(res,405,{error:'Método inválido.'});return true}
    try{
      const result=await pool.query<{code:string,duration:number,created_at:number|string}>('SELECT code,duration,(extract(epoch FROM created_at)*1000)::bigint AS created_at FROM figuraria_sticker_catalog ORDER BY created_at DESC LIMIT 120')
      const plans=catalog.plans.filter(plan=>plan.available).map(plan=>({
        id:plan.id,name:plan.name,priceCents:plan.priceCents,lifetime:plan.lifetime,credits:plan.credits
      }))
      json(res,200,{items:result.rows.map(row=>({
        code:row.code,seconds:Number(row.duration),createdAt:Number(row.created_at),
        stickerUrl:'/api/sticker-catalog/'+row.code+'/sticker',audioUrl:'/api/sticker-catalog/'+row.code+'/audio'
      })),plans,checkoutEnabled:caktoReady()})
    }catch{
      json(res,503,{error:'O catálogo está temporariamente indisponível.'})
    }
    return true
  }
  const asset=/^\/api\/sticker-catalog\/(FIG-[A-F0-9]{6})\/(sticker|audio)$/.exec(url.pathname)
  if(!asset)return false
  if(req.method!=='GET'&&req.method!=='HEAD'){json(res,405,{error:'Método inválido.'});return true}
  try{
    const result=await pool.query<{bytes:Buffer}>(asset[2]==='sticker'
      ?'SELECT sticker AS bytes FROM figuraria_sticker_catalog WHERE code=$1'
      :'SELECT audio AS bytes FROM figuraria_sticker_catalog WHERE code=$1',[asset[1]])
    const bytes=result.rows[0]?.bytes
    if(!bytes){json(res,404,{error:'Figurinha não encontrada.'});return true}
    res.writeHead(200,{
      'Content-Type':asset[2]==='sticker'?'image/webp':'audio/ogg',
      'Content-Length':bytes.length,
      'Cache-Control':'public, max-age=31536000, immutable',
      'X-Content-Type-Options':'nosniff'
    })
    res.end(req.method==='HEAD'?undefined:bytes)
  }catch{
    json(res,503,{error:'Não foi possível carregar a mídia do catálogo.'})
  }
  return true
}

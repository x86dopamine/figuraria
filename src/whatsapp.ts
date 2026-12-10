import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

const maxBytes = 16_000_000
function secret(name:string) {
  const v=process.env[name]
  if (!v) throw Error('Integração do WhatsApp pendente de configuração.')
  return v
}
export function validSignature(raw:Buffer, header:string | undefined) {
  if (!header || !/^sha256=[0-9a-f]{64}$/.test(header) || !process.env.WA_APP_SECRET) return false
  const mac = createHmac('sha256',process.env.WA_APP_SECRET).update(raw).digest()
  return timingSafeEqual(mac,Buffer.from(header.slice(7),'hex'))
}
const version=process.env.WA_GRAPH_VERSION || 'v27.0'
function phoneId(){return encodeURIComponent(secret('WA_PHONE_NUMBER_ID'))}
async function authenticated(url:string,init:RequestInit={}) {
  return fetch(url,{...init,redirect:'error',signal:AbortSignal.timeout(18000),
    headers:{...init.headers,Authorization:'Bearer '+secret('WA_ACCESS_TOKEN')}})
}
async function graph(path:string,init:RequestInit={}) {
  const response=await authenticated('https://graph.facebook.com/'+version+'/'+path,init)
  if (!response.ok) throw Error('A Meta recusou a solicitação (HTTP '+response.status+').')
  return await response.json()
}
export async function graphGet(path:string){return graph(path)}
export async function downloadMedia(id:string) {
  const info=await graphGet(encodeURIComponent(id)+'?phone_number_id='+phoneId())
  if (Number(info.file_size)>maxBytes) throw Error('A mídia ultrapassa o limite de 16 MB.')
  const url=new URL(info.url)
  if (url.protocol!=='https:' || !(url.hostname==='lookaside.fbsbx.com' || url.hostname.endsWith('.fbcdn.net'))) {
    throw Error('URL de mídia inválida.')
  }
  const response=await authenticated(url.href)
  if (!response.ok || !response.body) throw Error('Não foi possível baixar a mídia.')
  const reader=response.body.getReader(), chunks:Buffer[]=[]
  let size=0
  for (;;) {
    const {done,value}=await reader.read()
    if(done) break
    size+=value.byteLength
    if(size>maxBytes) {await reader.cancel();throw Error('A mídia ultrapassa o limite de 16 MB.')}
    chunks.push(Buffer.from(value))
  }
  const bytes=Buffer.concat(chunks)
  const digest=createHash('sha256').update(bytes).digest()
  if(info.sha256 && ![digest.toString('hex'),digest.toString('base64')].includes(info.sha256)) {
    throw Error('Falha de integridade ao baixar a mídia.')
  }
  return bytes
}
export async function uploadMedia(bytes:Buffer,mime:string) {
  const form=new FormData()
  const ext:Record<string,string>={'image/webp':'webp','video/mp4':'mp4','audio/ogg':'ogg','audio/mpeg':'mp3','audio/mp4':'m4a','audio/aac':'aac'}
  form.set('messaging_product','whatsapp')
  form.set('type',mime)
  form.set('file',new Blob([new Uint8Array(bytes)],{type:mime}),'resultado.'+(ext[mime.split(';')[0]]||'bin'))
  const data=await graph(phoneId()+'/media',{method:'POST',body:form})
  if (!data.id) throw Error('A Meta não confirmou o upload.')
  return String(data.id)
}
export type MessageKind='text'|'sticker'|'video'|'audio'
export async function sendMessage(to:string,recipient:'individual'|'group',type:MessageKind,value:string,callback?:string) {
  const data=await graph(phoneId()+'/messages',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({messaging_product:'whatsapp',recipient_type:recipient,to,type,
      biz_opaque_callback_data:callback,[type]:type==='text'?{body:value}:{id:value}})})
  if(!data.messages?.[0]?.id) throw Error('A Meta não confirmou o envio.')
  return String(data.messages[0].id)
}

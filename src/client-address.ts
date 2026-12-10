import { isIP } from 'node:net'
import type { IncomingMessage } from 'node:http'
export function clientAddress(req:IncomingMessage){
  const address=req.socket.remoteAddress||'local'
  const forwarded=req.headers['cf-connecting-ip']
  if(process.env.TRUST_CLOUDFLARE_TUNNEL==='true'&&['127.0.0.1','::1','::ffff:127.0.0.1'].includes(address)
    &&typeof forwarded==='string'&&isIP(forwarded))return forwarded
  return address
}

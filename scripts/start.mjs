import {spawn} from 'node:child_process'
import {patchBaileysNewsletter} from './patch-baileys-newsletter.mjs'

await patchBaileysNewsletter()

const server=spawn(process.execPath,['src/server.ts'],{
  cwd:process.cwd(),
  env:process.env,
  stdio:'inherit',
})

for(const signal of ['SIGINT','SIGTERM']){
  process.on(signal,()=>server.kill(signal))
}

server.once('error',error=>{
  console.error('Não foi possível iniciar o servidor da Figuraria.',error)
})
server.once('close',(code,signal)=>{
  process.exitCode=code??(signal==='SIGINT'?130:signal==='SIGTERM'?143:1)
})


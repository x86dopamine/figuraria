import './runtime.js';
import makeWASocket,{BufferJSON,initAuthCreds,proto,Browsers,DisconnectReason,generateMessageIDV2,
  getMediaKeys,MEDIA_PATH_MAP,encodeBase64EncodedStringForUpload,jidNormalizedUser} from 'baileys';
import { Buffer } from 'buffer';
import { createStore,get,set,setMany,del,clear } from 'idb-keyval';

const storage=createStore('figuraria-whatsapp','keys');
const encode=value=>JSON.stringify(value,BufferJSON.replacer);
const decode=value=>value?JSON.parse(value,BufferJSON.reviver):undefined;
const logger={level:'silent',child(){return this;},trace(){},debug(){},info(){},warn(){},error(){},fatal(){}};
let socket=null,stopped=false,retries=0,retryTimer,pairTimer;
let phone='',requested=false,registered=false;
let connection={state:'disconnected',message:'Conecte sua conta para enviar figurinhas.',code:''};
const notify=(state,message,extra={})=>{
  connection={...connection,state,message,...extra};
  window.dispatchEvent(new CustomEvent('figuraria:connection',{detail:connection}));
};
export const status=()=>({...connection});

async function authState(){
  const creds=decode(await get('credentials',storage))||initAuthCreds();
  return {state:{creds,keys:{
    async get(type,ids){
      const entries=await Promise.all(ids.map(async id=>{
        let value=decode(await get(type+':'+id,storage));
        if(value&&type==='app-state-sync-key')value=proto.Message.AppStateSyncKeyData.fromObject(value);
        return [id,value];
      }));
      return Object.fromEntries(entries);
    },
    async set(values){
      const writes=[],removals=[];
      for(const [type,entries] of Object.entries(values))for(const [id,value] of Object.entries(entries)){
        const key=type+':'+id;
        if(value!=null)writes.push([key,encode(value)]);else removals.push(del(key,storage));
      }
      if(writes.length)await setMany(writes,storage);
      await Promise.all(removals);
    },
  }},save:()=>set('credentials',encode(creds),storage)};
}

async function open(){
  notify('connecting','Conectando ao WhatsApp…',{code:''});
  const auth=await authState();
  if(stopped)return;
  registered=Boolean(auth.state.creds.registered);
  const current=makeWASocket({auth:auth.state,logger,browser:Browsers.ubuntu('Chrome'),
    markOnlineOnConnect:false,syncFullHistory:false,shouldSyncHistoryMessage:()=>false,
    generateHighQualityLinkPreview:false,getMessage:async()=>undefined,
    connectTimeoutMs:25_000,defaultQueryTimeoutMs:25_000});
  socket=current;requested=false;
  clearTimeout(pairTimer);
  pairTimer=setTimeout(()=>{
    if(current===socket&&connection.state!=='connected'){
      stopped=true;current.end(undefined);socket=null;
      notify('error','A conexão expirou. Gere outro código e tente novamente.',{code:''});
    }
  },120_000);
  current.ev.on('creds.update',()=>auth.save().catch(()=>notify('error','Não foi possível salvar a conexão neste navegador.')));
  current.ev.on('connection.update',async update=>{
    if(current!==socket||stopped)return;
    if(update.qr&&phone&&!requested&&!auth.state.creds.registered){
      requested=true;
      try {
        const code=await current.requestPairingCode(phone);
        if(current===socket)notify('pairing','Digite este código em Aparelhos conectados no WhatsApp.',{code});
      }catch{
        if(current===socket){stopped=true;current.end(undefined);socket=null;clearTimeout(pairTimer);
          notify('error','O WhatsApp recusou o pareamento. Confira o número e tente novamente.',{code:''});}
      }
    }
    if(update.connection==='open'){
      registered=true;retries=0;clearTimeout(pairTimer);
      notify('connected','WhatsApp conectado. Você já pode enviar para sua conversa.',{code:'',name:current.user?.name||''});
    }
    if(update.connection==='close'){
      clearTimeout(pairTimer);socket=null;
      const reason=update.lastDisconnect?.error?.output?.statusCode;
      if(reason===DisconnectReason.loggedOut){
        await clear(storage);registered=false;
        notify('disconnected','Conexão removida no WhatsApp. Conecte novamente.',{code:''});return;
      }
      if(reason===DisconnectReason.connectionReplaced){
        notify('error','Esta conexão foi aberta em outra aba. Use uma aba por vez.',{code:''});return;
      }
      if(reason===DisconnectReason.restartRequired||(registered&&retries<3)){
        retries++;notify('connecting','Restabelecendo sua conexão…',{code:''});
        retryTimer=setTimeout(()=>{if(!stopped)open().catch(failed);},reason===DisconnectReason.restartRequired?100:1500*retries);
      }else notify('error','Não foi possível conectar. Gere um novo código.',{code:''});
    }
  });
}
function failed(){notify('error','Não foi possível conectar neste navegador. Confira a internet e tente novamente.',{code:''});}

export async function connect(number){
  if(!globalThis.isSecureContext)throw Error('Abra o site por HTTPS para conectar seu WhatsApp.');
  if(['connecting','pairing','connected'].includes(connection.state))return;
  phone=String(number).replace(/\D/g,'');
  if(!/^[1-9]\d{7,14}$/.test(phone))throw Error('Digite seu número com DDI e DDD. Exemplo: 5585999999999.');
  stopped=true;clearTimeout(retryTimer);clearTimeout(pairTimer);socket?.end(undefined);socket=null;
  await clear(storage);registered=false;stopped=false;retries=0;
  await open();
}
export async function restore(){
  if(!globalThis.isSecureContext)return;
  if(decode(await get('credentials',storage))?.registered){stopped=false;await open();}
}
export async function disconnect(){
  stopped=true;clearTimeout(retryTimer);clearTimeout(pairTimer);
  const current=socket;socket=null;
  try {if(current&&connection.state==='connected')await current.logout();else current?.end(undefined);}catch{}
  await clear(storage);registered=false;phone='';
  notify('disconnected','Desconectado. As chaves foram apagadas deste navegador.',{code:'',name:''});
}

const digest=async bytes=>Buffer.from(await crypto.subtle.digest('SHA-256',bytes));
async function upload(current,bytes,type){
  const mediaKey=crypto.getRandomValues(new Uint8Array(32));
  const keys=await getMediaKeys(Buffer.from(mediaKey),type);
  const aes=await crypto.subtle.importKey('raw',keys.cipherKey,'AES-CBC',false,['encrypt']);
  const encrypted=new Uint8Array(await crypto.subtle.encrypt({name:'AES-CBC',iv:keys.iv},aes,bytes));
  const hmac=await crypto.subtle.importKey('raw',keys.macKey,{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const mac=new Uint8Array(await crypto.subtle.sign('HMAC',hmac,Buffer.concat([keys.iv,encrypted])));
  const payload=Buffer.concat([encrypted,mac.subarray(0,10)]);
  const fileSha256=await digest(bytes),fileEncSha256=await digest(payload);
  const media=await current.refreshMediaConn(false);
  const token=encodeBase64EncodedStringForUpload(fileEncSha256.toString('base64'));
  for(const host of media.hosts){
    // Only use WhatsApp-owned upload endpoints received over the authenticated connection.
    if(!/^(?:[a-z0-9-]+\.)*(?:whatsapp\.net|whatsapp\.com)$/i.test(host.hostname))continue;
    try {
      const response=await fetch(`https://${host.hostname}${MEDIA_PATH_MAP[type]}/${token}?auth=${encodeURIComponent(media.auth)}&token=${token}`,
        {method:'POST',headers:{'Content-Type':'application/octet-stream'},body:payload,signal:AbortSignal.timeout(30_000)});
      if(!response.ok)continue;
      const data=await response.json();
      if(data.url||data.direct_path)return {url:data.url,directPath:data.direct_path,mediaKey:Buffer.from(mediaKey),
        fileSha256,fileEncSha256,fileLength:bytes.byteLength,mediaKeyTimestamp:Math.floor(Date.now()/1000)};
    }catch{}
  }
  throw Error('Não foi possível enviar o arquivo ao WhatsApp. Confira a conexão.');
}

// Extend only fields absent from this pinned Baileys protocol. Never duplicate an encoded field.
if(!Object.hasOwn(proto.Message.StickerMessage.prototype,'audioMessage')){
  const original=proto.Message.StickerMessage.encode;
  proto.Message.StickerMessage.encode=function(value,writer){
    const result=original.call(this,value,writer);
    if(value.audioMessage)proto.Message.AudioMessage.encode(value.audioMessage,result.uint32(210).fork()).ldelim();
    return result;
  };
}
if(!Object.hasOwn(proto.Message.prototype,'audioStickerMessage')){
  const original=proto.Message.encode;
  proto.Message.encode=function(value,writer){
    const result=original.call(this,value,writer);
    if(value.audioStickerMessage)proto.Message.FutureProofMessage.encode(value.audioStickerMessage,result.uint32(1074).fork()).ldelim();
    return result;
  };
}

let sending=false;
const sent=new Set();
export async function sendToSelf({sticker,audio,duration=5,onProgress=()=>{}}){
  if(connection.state!=='connected'||!socket?.user)throw Error('Conecte seu WhatsApp primeiro.');
  if(sending)throw Error('Aguarde o envio atual terminar.');
  const bytes=new Uint8Array(await sticker.arrayBuffer());
  const audioBytes=audio?new Uint8Array(await audio.arrayBuffer()):null;
  const key=(await digest(Buffer.concat([bytes,...(audioBytes?[audioBytes]:[])]))).toString('hex');
  if(sent.has(key))throw Error('Esta figurinha já foi enviada. Abra a conversa com você no WhatsApp.');
  const current=socket;
  sending=true;
  try {
    onProgress('Enviando a figurinha…');
    const animated=new TextDecoder('latin1').decode(bytes).includes('ANMF');
    const stickerMessage={...await upload(current,bytes,'sticker'),mimetype:'image/webp',
      width:512,height:512,isAnimated:animated,stickerSentTs:Date.now()};
    if(audioBytes){
      onProgress('Enviando o som…');
      stickerMessage.audioMessage={...await upload(current,audioBytes,'audio'),
        mimetype:'audio/ogg; codecs=opus',seconds:Math.max(1,Math.round(duration)),ptt:false};
    }
    const jid=jidNormalizedUser(current.user.id);
    const messageId=generateMessageIDV2(current.user.id);
    // No automatic resend: an interrupted acknowledgement may still mean it was delivered.
    onProgress('Confirmando o envio…');
    const content=audioBytes?{audioStickerMessage:{message:{stickerMessage}}}:{stickerMessage};
    await current.relayMessage(jid,content,{messageId});
    sent.add(key);
    return {id:messageId};
  }finally{sending=false;}
}

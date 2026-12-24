import {readFile,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

const root=process.cwd()

async function patch(relative,steps,base='node_modules/baileys/lib'){
  const path=resolve(root,base,relative)
  const original=(await readFile(path,'utf8')).replaceAll('\r\n','\n')
  let source=original
  for(const [before,after,label] of steps){
    if(source.includes(after))continue
    const count=source.split(before).length-1
    if(count!==1)throw Error(`Baileys 7.0.2 mudou em ${relative}; não foi possível aplicar ${label}.`)
    source=source.replace(before,after)
  }
  if(source!==original)await writeFile(path,source)
}

async function patchStickerAudioDecoder(){
  const path=resolve(root,'node_modules/baileys/WAProto/index.js')
  const original=(await readFile(path,'utf8')).replaceAll('\r\n','\n')
  if(original.includes('m.audioMessage = $root.proto.Message.AudioMessage.decode(r, r.uint32());'))return
  const start=original.indexOf('Message.StickerMessage.decode = function decode')
  const end=original.indexOf('Message.StickerMessage.verify = function verify',start)
  const section=original.slice(start,end<0?undefined:end)
  const defaultOffset=section.indexOf('default:')
  if(start<0||defaultOffset<0)throw Error('Baileys 7.0.2 mudou em WAProto/index.js; não foi possível aplicar áudio em StickerMessage.')
  const absolute=start+defaultOffset
  const insertion='case 26: {\n                        m.audioMessage = $root.proto.Message.AudioMessage.decode(r, r.uint32());\n                        break;\n                    }\n                    '
  await writeFile(path,original.slice(0,absolute)+insertion+original.slice(absolute))
}

async function patchAudioStickerSending(){
  const path=resolve(root,'node_modules/baileys/lib/Utils/messages.js')
  const original=(await readFile(path,'utf8')).replaceAll('\r\n','\n')
  const start=original.indexOf('generateWAMessageContent = async')
  if(start<0)throw Error('Baileys 7.0.2 mudou em Utils/messages.js; não foi possível enviar áudio de figurinha ao Canal.')
  const tail=original.slice(start)
  if(tail.slice(0,3000).includes("hasNonNullishProperty(message, 'audioStickerMessage')"))return
  const marker=tail.match(/([\t ]*)let m = \{\};?/)
  if(!marker||marker.index===undefined)throw Error('Baileys 7.0.2 mudou em Utils/messages.js; não foi possível preparar áudio de figurinha ao Canal.')
  const at=start+marker.index
  const indent=marker[1]
  const branch="if (hasNonNullishProperty(message, 'audioStickerMessage')) {\n"+indent+"    return { audioStickerMessage: message.audioStickerMessage }\n"+indent+"}\n"+indent
  await writeFile(path,original.slice(0,at)+branch+original.slice(at))
}
// Retries go straight to relayMessage, so it never receives the original send options.
function groupRetryOptions(message, revokeType){
  const protocol=message.protocolMessage
  if(protocol?.type===revokeType&&protocol.key){
    return {additionalAttributes:{edit:protocol.key.fromMe?'7':'8'}}
  }
  const buttons=message.interactiveMessage?.nativeFlowMessage?.buttons
  if(!buttons?.length||!buttons.every(button=>button.name==='cta_url'))return {}
  return {additionalNodes:[{
    tag:'biz',attrs:{},content:[{
      tag:'interactive',attrs:{type:'native_flow',v:'1'},
      content:[{tag:'native_flow',attrs:{v:'9',name:'mixed'}}],
    }],
  }]}
}

export async function patchBaileysNewsletter(){
  await patchStickerAudioDecoder()
  await patchAudioStickerSending()
  await patch('index.js',[[
    "                case 114: {\n                        m.pollResultSnapshotMessageV3 = $root.proto.Message.PollResultSnapshotMessage.decode(r, r.uint32());\n                        break;\n                    }\n                default:\n",
    "                case 114: {\n                        m.pollResultSnapshotMessageV3 = $root.proto.Message.PollResultSnapshotMessage.decode(r, r.uint32());\n                        break;\n                    }\n                case 134: {\n                        m.audioStickerMessage = $root.proto.Message.FutureProofMessage.decode(r, r.uint32());\n                        break;\n                    }\n                default:\n",
    'audio sticker message decoding'
  ]],'node_modules/baileys/WAProto')

  await patch('Defaults/index.js',[[
    'export const MEDIA_HKDF_KEY_MAPPING = {',
    `export const NEWSLETTER_MEDIA_PATH_MAP = {
    image: '/newsletter/newsletter-image',
    video: '/newsletter/newsletter-video',
    document: '/newsletter/newsletter-document',
    audio: '/newsletter/newsletter-audio',
    gif: '/newsletter/newsletter-gif',
    ptt: '/newsletter/newsletter-ptt',
    ptv: '/newsletter/newsletter-ptv',
    sticker: '/newsletter/newsletter-sticker-pack',
    'thumbnail-link': '/newsletter/newsletter-image'
};
export const MEDIA_HKDF_KEY_MAPPING = {`,
    'newsletter upload routes'
  ]])

  await patch('Utils/messages-media.js',[
    [
      "import { DEFAULT_ORIGIN, MEDIA_HKDF_KEY_MAPPING, MEDIA_PATH_MAP } from '../Defaults/index.js';",
      "import { DEFAULT_ORIGIN, MEDIA_HKDF_KEY_MAPPING, MEDIA_PATH_MAP, NEWSLETTER_MEDIA_PATH_MAP } from '../Defaults/index.js';",
      'newsletter route import'
    ],
    [
      'return async (filePath, { mediaType, fileEncSha256B64, timeoutMs }) => {',
      'return async (filePath, { mediaType, fileEncSha256B64, timeoutMs, newsletter }) => {',
      'newsletter upload flag'
    ],
    [
      '            const url = `https://${hostname}${MEDIA_PATH_MAP[mediaType]}/${fileEncSha256B64}?auth=${auth}&token=${fileEncSha256B64}`;',
      `            const mediaPath = (newsletter ? NEWSLETTER_MEDIA_PATH_MAP[mediaType] : undefined) || MEDIA_PATH_MAP[mediaType];
            let url = \`https://\${hostname}\${mediaPath}/\${fileEncSha256B64}?auth=\${auth}&token=\${fileEncSha256B64}\`;
            if (newsletter) {
                url += '&server_thumb_gen=1';
                if (mediaType === 'video' || mediaType === 'gif' || mediaType === 'ptv')
                    url += '&server_transcode=1';
            }`,
      'newsletter media URL'
    ],
    [
      `                        mediaUrl: result.url,
                        directPath: result.direct_path,
                        meta_hmac: result.meta_hmac,
                        fbid: result.fbid,
                        ts: result.ts`,
      `                        mediaUrl: result.url || result.direct_path,
                        directPath: result.direct_path,
                        meta_hmac: result.meta_hmac,
                        fbid: result.fbid,
                        ts: result.ts,
                        thumbnailDirectPath: result.thumbnail_info?.thumbnail_direct_path,
                        thumbnailSha256: result.thumbnail_info?.thumbnail_sha256`,
      'newsletter media metadata'
    ]
  ])

  await patch('Utils/messages.js',[
    [
      `        return (message?.ephemeralMessage ||\n            message?.viewOnceMessage ||`,
      `        return (message?.audioStickerMessage?.message ||\n            message?.ephemeralMessage ||\n            message?.viewOnceMessage ||`,
      'audio sticker normalization'
    ],
    [
      `        const { mediaUrl, directPath } = await options.upload(filePath, {
            fileEncSha256B64: fileSha256B64,
            mediaType: mediaType,
            timeoutMs: options.mediaUploadTimeoutMs
        });`,
      `        const { directPath, thumbnailDirectPath, thumbnailSha256 } = await options.upload(filePath, {
            fileEncSha256B64: fileSha256B64,
            mediaType: mediaType,
            timeoutMs: options.mediaUploadTimeoutMs,
            newsletter: true
        });`,
      'newsletter upload mode'
    ],
    [
      `                url: mediaUrl,
                directPath,
                fileSha256,
                fileLength,
                ...uploadData,`,
      `                url: undefined,
                directPath,
                fileSha256,
                fileLength,
                thumbnailDirectPath,
                thumbnailSha256: thumbnailSha256 ? Buffer.from(thumbnailSha256, 'base64') : undefined,
                ...uploadData,`,
      'newsletter media message fields'
    ]
  ])

  await patch('Socket/messages-send.js',[[
    `                    tag: 'plaintext',
                    attrs: {},
                    content: bytes`,
    `                    tag: 'plaintext',
                    attrs: mediaType ? { mediatype: mediaType } : {},
                    content: bytes`,
    'newsletter media type attribute'
  ]])

  await patch('Socket/messages-recv.js',[
    [
      'export const makeMessagesRecvSocket = (config) => {',
      `${groupRetryOptions.toString()}\nexport const makeMessagesRecvSocket = (config) => {`,
      'group retry metadata helper'
    ],
    [
      '                const msgRelayOpts = { messageId: ids[i] };',
      `                const msgRelayOpts = {
                    messageId: ids[i],
                    ...(isJidGroup(remoteJid) ? groupRetryOptions(msg, proto.Message.ProtocolMessage.Type.REVOKE) : {})
                };`,
      'group button and revoke retry metadata'
    ],
    [
      `    const handleBadAck = async ({ attrs }) => {
        const key = { remoteJid: attrs.from, fromMe: true, id: attrs.id };`,
      `    const handleBadAck = async ({ attrs }) => {
        ev.emit('newsletter.ack', { id: attrs.id, jid: attrs.from, error: attrs.error });
        const key = { remoteJid: attrs.from, fromMe: true, id: attrs.id };`,
      'newsletter acknowledgement event'
    ]
  ])
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  await patchBaileysNewsletter()
  process.stdout.write('Baileys newsletter patch ready.\n')
}


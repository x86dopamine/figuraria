import type { IncomingMessage, ServerResponse } from 'node:http'
import { spawn } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { clientAddress } from './client-address.ts'

const MAX_FILE_BYTES = 16 * 1024 * 1024
const MAX_BODY_BYTES = 8 * 1024
const MAX_IMPORTS = 2
const activeClients = new Set<string>()
const recentImports = new Map<string, number[]>()
const activeWhatsAppDownloads = new Set<string>()
const recentWhatsAppDownloads = new Map<string, number[]>()
const mimeByExtension: Record<string, string> = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm',
  '.mov': 'video/quicktime',
}
let activeImports = 0

function reply(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(value))
}

function normalizeTikTokUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2048) return
  let url: URL
  try { url = new URL(value.trim()) } catch { return }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return
  const host = url.hostname.toLowerCase()
  const shortHosts = new Set(['vm.tiktok.com', 'vt.tiktok.com'])
  const normalHosts = new Set(['tiktok.com', 'www.tiktok.com', 'm.tiktok.com'])
  if (!shortHosts.has(host) && !normalHosts.has(host)) return

  const path = url.pathname
  const directVideo = /^\/@[^/]+\/video\/\d+\/?$/.test(path) || /^\/(?:share\/)?video\/\d+\/?$/.test(path)
  const shortPath = /^\/t\/[\w-]+\/?$/.test(path)
  const shortHostPath = /^\/[\w-]+\/?$/.test(path)
  if (shortHosts.has(host) ? !shortHostPath : !(directVideo || shortPath)) return
  url.search = ''
  url.hash = ''
  return url.href
}

// Resolve share links only through TikTok hosts. Never follow arbitrary redirects.
async function resolveTikTokShareUrl(url: string): Promise<string> {
  let current = new URL(url)
  const isDirect = (path: string) => /^\/@[^/]+\/video\/\d+\/?$|^\/(?:share\/)?video\/\d+\/?$/.test(path)
  if (isDirect(current.pathname)) return url
  for (let hop = 0; hop < 4; hop++) {
    try {
      const response = await fetch(current, {
        redirect: 'manual', signal: AbortSignal.timeout(6_000),
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Figuraria/1.0)' },
      })
      await response.body?.cancel().catch(() => undefined)
      const location = response.headers.get('location')
      if (![301, 302, 303, 307, 308].includes(response.status) || !location) break
      const next = normalizeTikTokUrl(new URL(location, current).href)
      if (!next || next === current.href) break
      current = new URL(next)
      if (isDirect(current.pathname)) return current.href
    } catch { break }
  }
  return url
}

async function readUrl(req: IncomingMessage): Promise<string | undefined> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    const chunk = Buffer.from(part)
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new Error('body-too-large')
    chunks.push(chunk)
  }
  if (!size) return
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { url?: unknown }
    return normalizeTikTokUrl(value.url)
  } catch {
    return
  }
}

type CommandOptions = {
  cwd: string
  timeoutMs: number
  maxOutputBytes?: number
  maxDirectoryBytes?: number
}

async function directoryBytes(directory: string) {
  let total = 0
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isFile()) continue
    try { total += (await stat(join(directory, entry.name))).size } catch { /* file may be in transition */ }
  }
  return total
}

function runCommand(command: string, args: string[], options: CommandOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: options.cwd, stdio: ['ignore', 'pipe', 'ignore'] })
    const output: Buffer[] = []
    let outputBytes = 0
    let failure: 'timeout' | 'too-large' | 'output-too-large' | 'unavailable' | undefined
    let checkingSize = false
    const timeout = setTimeout(() => {
      failure = 'timeout'
      child.kill('SIGKILL')
    }, options.timeoutMs)
    const sizeMonitor = options.maxDirectoryBytes === undefined ? undefined : setInterval(async () => {
      if (checkingSize) return
      checkingSize = true
      try {
        if (await directoryBytes(options.cwd) > options.maxDirectoryBytes!) {
          failure = 'too-large'
          child.kill('SIGKILL')
        }
      } catch { /* cleanup follows process completion */ }
      finally { checkingSize = false }
    }, 250)
    timeout.unref?.()
    sizeMonitor?.unref?.()

    child.stdout.on('data', (part: Buffer) => {
      outputBytes += part.length
      if (options.maxOutputBytes !== undefined && outputBytes > options.maxOutputBytes) {
        failure = 'output-too-large'
        child.kill('SIGKILL')
        return
      }
      output.push(Buffer.from(part))
    })
    child.on('error', () => { failure = 'unavailable' })
    child.on('close', code => {
      clearTimeout(timeout)
      if (sizeMonitor) clearInterval(sizeMonitor)
      if (failure) reject(new Error(failure))
      else if (code !== 0) reject(new Error('unavailable'))
      else resolve(Buffer.concat(output).toString('utf8'))
    })
  })
}

async function probeDuration(file: string, directory: string): Promise<number> {
  const output = await runCommand(process.env.FFPROBE_PATH || 'ffprobe', [
    '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', file,
  ], { cwd: directory, timeoutMs: 10_000, maxOutputBytes: 1024 })
  const duration = Number(output.trim())
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('duration-unknown')
  return duration
}

type TikTokDownload={bytes:Buffer,mime:string,duration:number}

const tikTokMediaDomains = [
  'tikwm.com', 'tiktok.com', 'tiktokcdn.com', 'tiktokv.com', 'byteoversea.com',
  'ibytedtos.com', 'bytefcdn-oversea.com', 'bytefcdn-ttpeu.com', 'bytefcdn.com',
  'tiktokcdn-us.com', 'tiktokcdn-eu.com',
]

function isTikTokMediaHost(hostname: string): boolean {
  const host = hostname.toLowerCase()
  return tikTokMediaDomains.some(domain => host === domain || host.endsWith('.' + domain))
}

async function fetchTikWMData(url: string): Promise<any> {
  let endpoint = new URL('https://www.tikwm.com/api/')
  endpoint.searchParams.set('url', url)
  endpoint.searchParams.set('hd', '1')
  for (let redirects = 0; redirects <= 4; redirects++) {
    if (endpoint.protocol !== 'https:' || !isTikTokMediaHost(endpoint.hostname) ||
        endpoint.hostname !== 'www.tikwm.com' && endpoint.hostname !== 'tikwm.com' ||
        endpoint.username || endpoint.password || (endpoint.port && endpoint.port !== '443')) {
      throw new Error('unavailable')
    }
    const response = await fetch(endpoint, {
      redirect: 'manual',
      headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0 Figuraria/1.0' },
      signal: AbortSignal.timeout(15_000),
    })
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location')
      if (!location || redirects === 4) throw new Error('unavailable')
      endpoint = new URL(location, endpoint)
      continue
    }
    if (!response.ok) throw new Error('unavailable')
    const contentLength = Number(response.headers.get('content-length') || 0)
    if (Number.isFinite(contentLength) && contentLength > 1024 * 1024) throw new Error('unavailable')
    const body = await response.text()
    if (body.length > 1024 * 1024) throw new Error('unavailable')
    const result = JSON.parse(body)
    if (Number(result?.code) !== 0 || !result?.data || Array.isArray(result.data.images) && result.data.images.length) {
      throw new Error('unavailable')
    }
    return result.data
  }
  throw new Error('unavailable')
}

async function downloadTikWMVideo(url: string, directory: string): Promise<TikTokDownload> {
  let data: any
  try {
    data = await fetchTikWMData(url)
  } catch (error) {
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      throw new Error('timeout')
    }
    throw new Error('unavailable')
  }

  const candidates = [
    { url: data.hdplay, size: Number(data.hd_size) },
    { url: data.play, size: Number(data.size) },
  ].filter((candidate, index, all) =>
    typeof candidate.url === 'string' && candidate.url.length <= 4096 &&
    candidate.url.startsWith('https://') &&
    all.findIndex(other => other.url === candidate.url) === index &&
    (!Number.isFinite(candidate.size) || candidate.size <= MAX_FILE_BYTES)
  )
  if (!candidates.length && (data.hdplay || data.play)) throw new Error('too-large')
  if (!candidates.length) throw new Error('unavailable')

  let tooLarge = false
  for (const candidate of candidates) {
    try {
      const bytes = await fetchTikTokMedia(candidate.url)
      const file = join(directory, 'video.mp4')
      await writeFile(file, bytes)
      const duration = await probeDuration(file, directory)
      return { bytes, mime: 'video/mp4', duration }
    } catch (error) {
      if (error instanceof Error && error.message === 'too-large') tooLarge = true
      // A CDN variant can expire or fail independently of the other variants.
    }
  }
  throw new Error(tooLarge ? 'too-large' : 'unavailable')
}

async function fetchTikTokMedia(value: string): Promise<Buffer> {
    let mediaURL = new URL(value)
    for (let redirects = 0; redirects <= 5; redirects++) {
      if (mediaURL.protocol !== 'https:' || !isTikTokMediaHost(mediaURL.hostname) ||
          mediaURL.username || mediaURL.password || (mediaURL.port && mediaURL.port !== '443')) {
        throw new Error('unavailable')
      }
      const response = await fetch(mediaURL, {
        redirect: 'manual',
        headers: {
          'User-Agent': 'Mozilla/5.0 Figuraria/1.0',
          Referer: 'https://www.tikwm.com/',
        },
        signal: AbortSignal.timeout(30_000),
      })
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location')
        if (!location || redirects === 5) throw new Error('unavailable')
        mediaURL = new URL(location, mediaURL)
        continue
      }
      if (!response.ok || !response.body) throw new Error('unavailable')
      const contentType = (response.headers.get('content-type') || '').toLowerCase()
      if (contentType && !contentType.startsWith('video/') &&
          !contentType.includes('application/octet-stream') &&
          !contentType.includes('binary/octet-stream')) {
        throw new Error('unavailable')
      }
      const declaredSize = Number(response.headers.get('content-length') || 0)
      if (Number.isFinite(declaredSize) && declaredSize > MAX_FILE_BYTES) {
        await response.body.cancel().catch(() => undefined)
        throw new Error('too-large')
      }
      const chunks: Buffer[] = []
      let size = 0
      const reader = response.body.getReader()
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          const chunk = Buffer.from(value)
          size += chunk.length
          if (size > MAX_FILE_BYTES) {
            await reader.cancel().catch(() => undefined)
            throw new Error('too-large')
          }
          chunks.push(chunk)
        }
      } finally {
        reader.releaseLock()
      }
      if (!size) throw new Error('unavailable')
      return Buffer.concat(chunks, size)
    }
    throw new Error('unavailable')
}

async function clearDownloadDirectory(directory: string): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isFile() || entry.isSymbolicLink()) {
      await unlink(join(directory, entry.name)).catch(() => undefined)
    }
  }
}

async function downloadWithYtDlp(url: string, directory: string): Promise<TikTokDownload> {
  const ytdlp = process.env.YT_DLP_BIN || 'yt-dlp'
  const common = ['--no-config', '--no-update', '--no-playlist', '--no-warnings', '--no-progress', '--socket-timeout', '10', '--no-cache-dir']
  const outputTemplate = join(directory, 'video.%(ext)s')
  try {
    // TikTok's extractor ranks its unwatermarked stream above its watermarked download_addr.
    // Using its default ranking avoids rejecting formats whose format_note is absent.
    await runCommand(ytdlp, [
      ...common, '--format', 'best[ext=mp4]/best', '--merge-output-format', 'mp4',
      '--max-filesize', '16M', '--no-write-info-json', '--no-write-thumbnail', '--no-write-subs',
      '--no-write-comments', '--output', outputTemplate, url,
    ], { cwd: directory, timeoutMs: 60_000, maxDirectoryBytes: MAX_FILE_BYTES })
  } catch (error) {
    if (error instanceof Error && ['timeout', 'too-large'].includes(error.message)) throw error
    throw new Error('unavailable')
  }

  const files = await readdir(directory, { withFileTypes: true })
  const candidate = files.find(entry => entry.isFile() && mimeByExtension[extname(entry.name).toLowerCase()] && !entry.name.endsWith('.part'))
  if (!candidate) throw new Error('unavailable')
  const file = join(directory, candidate.name)
  const details = await stat(file)
  if (!details.size || details.size > MAX_FILE_BYTES) throw new Error('too-large')
  const duration = await probeDuration(file, directory)
  const bytes = await readFile(file)
  return { bytes, mime: mimeByExtension[extname(candidate.name).toLowerCase()], duration }
}

async function downloadTikTokFile(url: string, directory: string): Promise<TikTokDownload> {
  const resolvedUrl = await resolveTikTokShareUrl(url)
  let sizeExceeded = false
  try {
    return await downloadTikWMVideo(resolvedUrl, directory)
  } catch (primaryError) {
    const primaryReason = primaryError instanceof Error ? primaryError.message : 'unavailable'
    sizeExceeded = primaryReason === 'too-large'
    console.warn('[TikTok] API alternativa indisponível; tentando yt-dlp:', primaryReason)
    await clearDownloadDirectory(directory)
  }
  try {
    return await downloadWithYtDlp(resolvedUrl, directory)
  } catch (fallbackError) {
    const reason = fallbackError instanceof Error ? fallbackError.message : 'unavailable'
    console.warn('[TikTok] Fallback yt-dlp também falhou:', reason)
    if (sizeExceeded || reason === 'too-large') throw new Error('too-large')
    throw fallbackError
  }
}

async function importTikTok(url: string, res: ServerResponse, directory: string) {
  const video=await downloadTikTokFile(url,directory)
  res.writeHead(200, {
    'Content-Type': video.mime,
    'Content-Length': String(video.bytes.length),
    'X-Content-Type-Options': 'nosniff',
    'X-Video-Duration': String(video.duration),
    'Cache-Control': 'no-store',
  })
  res.end(video.bytes)
}

export function findTikTokUrl(value:string):string|undefined{
  if(typeof value!=='string'||value.length>8_000)return
  const normalizedText=value.split(String.fromCharCode(10)).join(' ').split(String.fromCharCode(13)).join(' ').split(String.fromCharCode(9)).join(' ')
  for(const raw of normalizedText.split(' ')){
    let candidate=raw.trim()
    while(candidate&&'([{<'.includes(candidate[0]))candidate=candidate.slice(1)
    while(candidate&&'),.;!?}]>'.includes(candidate[candidate.length-1]))candidate=candidate.slice(0,-1)
    if(!candidate.toLowerCase().startsWith('https://'))continue
    const normalized=normalizeTikTokUrl(candidate)
    if(normalized)return normalized
  }
}

export function ownTikTokRequest(message:any,eventType:string,connectedAt:number,now=Date.now()):string|undefined{
  const jid=String(message?.key?.remoteJid||'')
  if(!message?.key?.fromMe||!message?.key?.id||
    !(jid.endsWith('@s.whatsapp.net')||jid.endsWith('@lid')||jid.endsWith('@g.us')))return
  const raw=message.messageTimestamp
  const seconds=typeof raw==='number'||typeof raw==='string'?Number(raw):typeof raw?.toNumber==='function'?Number(raw.toNumber()):NaN
  if((eventType!=='notify'&&eventType!=='append')||!Number.isFinite(seconds)||seconds*1000<connectedAt-5000||seconds*1000>now+300_000)return
  const content=message.message
  return findTikTokUrl(String(content?.conversation||content?.extendedTextMessage?.text||content?.imageMessage?.caption||content?.videoMessage?.caption||''))
}

export async function downloadTikTokVideo(value:string,requester:string):Promise<TikTokDownload>{
  const url=normalizeTikTokUrl(value)
  if(!url)throw new Error('invalid-url')
  const actor=Array.from(requester).filter(char=>char>='0'&&char<='9').join('')
  if(actor.length<8||actor.length>15||actor[0]==='0')throw new Error('forbidden')
  const now=Date.now()
  const recent=(recentWhatsAppDownloads.get(actor)||[]).filter(time=>now-time<60_000)
  if(recent.length>=4)throw new Error('rate-limited')
  if(activeWhatsAppDownloads.has(actor)||activeImports>=MAX_IMPORTS)throw new Error('busy')
  if(recentWhatsAppDownloads.size>=2_000&&!recentWhatsAppDownloads.has(actor)){
    const oldest=recentWhatsAppDownloads.keys().next().value
    if(oldest)recentWhatsAppDownloads.delete(oldest)
  }
  recent.push(now)
  recentWhatsAppDownloads.set(actor,recent)
  activeWhatsAppDownloads.add(actor)
  activeImports++
  let directory:string|undefined
  try{
    directory=await mkdtemp(join(tmpdir(),'figuraria-tiktok-whatsapp-'))
    return await downloadTikTokFile(url,directory)
  }finally{
    if(directory)await rm(directory,{recursive:true,force:true}).catch(()=>undefined)
    activeWhatsAppDownloads.delete(actor)
    activeImports=Math.max(0,activeImports-1)
  }
}

export async function tiktokRoute(req: IncomingMessage, res: ServerResponse, url: URL) {
  if (url.pathname !== '/api/tiktok/import') return false
  if (req.method !== 'POST') { reply(res, 405, { error: 'Use o formulário para importar um link do TikTok.' }); return true }
  const origin = req.headers.origin
  try {
    if (!origin || new URL(origin).host !== req.headers.host) {
      reply(res, 403, { error: 'Atualize a página antes de importar um vídeo.' }); return true
    }
  } catch {
    reply(res, 403, { error: 'Atualize a página antes de importar um vídeo.' }); return true
  }
  if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
    reply(res, 415, { error: 'Envie o link do TikTok pelo formulário da Figuraria.' }); return true
  }
  let tiktokUrl: string | undefined
  try { tiktokUrl = await readUrl(req) }
  catch (error) {
    reply(res, error instanceof Error && error.message === 'body-too-large' ? 413 : 400,
      { error: 'O link enviado não pôde ser lido.' })
    return true
  }
  if (!tiktokUrl) {
    reply(res, 400, { error: 'Cole um link direto de vídeo do TikTok.' }); return true
  }

  const address = clientAddress(req)
  const now = Date.now()
  const recent = (recentImports.get(address) || []).filter(time => now - time < 60_000)
  if (recent.length >= 4) { reply(res, 429, { error: 'Aguarde um minuto antes de importar outro vídeo.' }); return true }
  if (activeClients.has(address) || activeImports >= MAX_IMPORTS) {
    reply(res, 503, { error: 'O importador está ocupado. Tente novamente em alguns segundos.' }); return true
  }
  recent.push(now)
  if (recentImports.size >= 2000) recentImports.delete(recentImports.keys().next().value!)
  recentImports.set(address, recent)
  activeClients.add(address)
  activeImports++
  let directory: string | undefined
  try {
    directory = await mkdtemp(join(tmpdir(), 'figuraria-tiktok-'))
    await importTikTok(tiktokUrl, res, directory)
  } catch (error) {
    if (res.headersSent) { res.destroy(); return true }
    const code = error instanceof Error ? error.message : 'unavailable'
    if (code === 'duration-unknown') reply(res, 422, { error: 'Não foi possível ler a duração deste vídeo do TikTok.' })
    else if (code === 'too-large') reply(res, 413, { error: 'O vídeo do TikTok ultrapassa o limite de 16 MB.' })
    else if (code === 'invalid-url') reply(res, 400, { error: 'Cole um link de um vídeo individual do TikTok.' })
    else if (code === 'timeout') reply(res, 504, { error: 'A importação demorou demais. Tente novamente ou escolha o vídeo da galeria.' })
    else if (code === 'unavailable') reply(res, 422, { error: 'Não foi possível importar este vídeo. Confirme que ele é público e tente novamente ou envie o arquivo da galeria.' })
    else {
      console.error('Falha ao importar vídeo do TikTok.')
      reply(res, 503, { error: 'A importação está temporariamente indisponível.' })
    }
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true }).catch(() => undefined)
    activeClients.delete(address)
    activeImports = Math.max(0, activeImports - 1)
  }
  return true
}


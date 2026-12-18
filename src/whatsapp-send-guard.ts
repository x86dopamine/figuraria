import { setTimeout as wait } from 'node:timers/promises'

const sendIntervalMs = 1_500
const maxWaiting = 16

export class WhatsAppSendGuard {
  private tail = Promise.resolve()
  private waiting = 0
  private nextSend = 0
  private lastNotice = new Map<string, number>()

  claimNotice(key: string, intervalMs: number) {
    const now = Date.now()
    if ((this.lastNotice.get(key) ?? 0) > now) return false
    if (this.lastNotice.size >= 2_000) {
      for (const [notice, expires] of this.lastNotice) {
        if (expires <= now) this.lastNotice.delete(notice)
      }
      if (this.lastNotice.size >= 2_000) return false
    }
    this.lastNotice.set(key, now + intervalMs)
    return true
  }

  async send<T>(operation: () => Promise<T>): Promise<T> {
    if (this.waiting >= maxWaiting) throw Error('A fila de envio do WhatsApp está cheia.')
    this.waiting++
    const previous = this.tail
    let release!: () => void
    this.tail = new Promise<void>(resolve => { release = resolve })
    await previous
    try {
      const delay = this.nextSend - Date.now()
      if (delay > 0) await wait(delay)
      this.nextSend = Date.now() + sendIntervalMs
      try {
        return await operation()
      } catch (error) {
        const failure = error as { output?: { statusCode?: number }, statusCode?: number } | undefined
        if ((failure?.output?.statusCode ?? failure?.statusCode) === 429) {
          console.warn('[whatsapp] O WhatsApp sinalizou excesso de requisições (HTTP 429).')
        }
        throw error
      }
    } finally {
      this.waiting--
      release()
    }
  }
}

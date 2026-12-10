import assert from 'node:assert/strict'
import { test } from 'node:test'

test('local WhatsApp test access is exact-number only and disabled in production', async () => {
  const modulePath = '../src/whatsapp-test-mode.ts'
  const testMode = await import(modulePath).catch(() => ({})) as {
    isConfiguredWhatsAppTestPhone?: (phone: string) => boolean
  }
  const previous = {
    enabled: process.env.WHATSAPP_TEST_MODE,
    phone: process.env.WHATSAPP_TEST_PHONE,
    environment: process.env.NODE_ENV,
  }
  try {
    process.env.WHATSAPP_TEST_MODE = 'true'
    process.env.WHATSAPP_TEST_PHONE = '5511999999999'
    delete process.env.NODE_ENV
    assert.equal(testMode.isConfiguredWhatsAppTestPhone?.('5511999999999'), true)
    assert.equal(testMode.isConfiguredWhatsAppTestPhone?.('5511888888888'), false)
    process.env.NODE_ENV = 'production'
    assert.equal(testMode.isConfiguredWhatsAppTestPhone?.('5511999999999'), false)
  } finally {
    if (previous.enabled === undefined) delete process.env.WHATSAPP_TEST_MODE
    else process.env.WHATSAPP_TEST_MODE = previous.enabled
    if (previous.phone === undefined) delete process.env.WHATSAPP_TEST_PHONE
    else process.env.WHATSAPP_TEST_PHONE = previous.phone
    if (previous.environment === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = previous.environment
  }
})

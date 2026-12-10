export function isConfiguredWhatsAppTestPhone(phone: string): boolean {
  const configured = process.env.WHATSAPP_TEST_PHONE || ''
  return process.env.WHATSAPP_TEST_MODE === 'true' && process.env.NODE_ENV !== 'production' &&
    /^\d{8,15}$/.test(configured) && phone === configured
}

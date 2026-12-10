import assert from 'node:assert/strict'
import test from 'node:test'
import { createAppleRootCertificateProfile } from '../src/apple-profile.ts'

test('builds an iPhone profile with an identified root certificate payload', () => {
  const certificate = Buffer.from('public test certificate')
  const profile = createAppleRootCertificateProfile(certificate)

  assert.match(profile, /<key>PayloadCertificateFileName<\/key><string>figuraria-local-ca\.cer<\/string>/)
  assert.match(profile, new RegExp(`<key>PayloadContent</key><data>${certificate.toString('base64')}</data>`))
  assert.match(profile, /<key>PayloadType<\/key><string>com\.apple\.security\.root<\/string>/)
  assert.equal((profile.match(/<key>PayloadUUID<\/key>/g) || []).length, 2)
})

import { randomUUID } from 'node:crypto'

export function createAppleRootCertificateProfile(certificate: Uint8Array): string {
  const encodedCertificate = Buffer.from(certificate).toString('base64')
  const certificatePayloadId = randomUUID()
  const profileId = randomUUID()

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>PayloadContent</key><array><dict>
    <key>PayloadCertificateFileName</key><string>figuraria-local-ca.cer</string>
    <key>PayloadContent</key><data>${encodedCertificate}</data>
    <key>PayloadDescription</key><string>Certificado HTTPS local para testar o Figuraria.</string>
    <key>PayloadDisplayName</key><string>Figuraria Local Test CA</string>
    <key>PayloadIdentifier</key><string>local.figuraria.test.root-ca</string>
    <key>PayloadUUID</key><string>${certificatePayloadId}</string>
    <key>PayloadType</key><string>com.apple.security.root</string>
    <key>PayloadVersion</key><integer>1</integer>
  </dict></array>
  <key>PayloadDescription</key><string>Confiança HTTPS para o teste local do Figuraria.</string>
  <key>PayloadDisplayName</key><string>Figuraria local HTTPS</string>
  <key>PayloadIdentifier</key><string>local.figuraria.test.profile</string>
  <key>PayloadOrganization</key><string>Figuraria local test</string>
  <key>PayloadRemovalDisallowed</key><false/>
  <key>PayloadUUID</key><string>${profileId}</string>
  <key>PayloadType</key><string>Configuration</string>
  <key>PayloadVersion</key><integer>1</integer>
</dict></plist>`
}

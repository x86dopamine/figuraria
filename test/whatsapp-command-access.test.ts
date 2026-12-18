import assert from 'node:assert/strict'
import test from 'node:test'
import {commandPhoneHashVariants,hasCommandUnlimitedAccess,normalizeCommandPhones} from '../src/whatsapp-command-access.ts'

test('números autorizados mantêm acesso ilimitado mesmo com formatação no remetente',()=>{
  assert.equal(hasCommandUnlimitedAccess('5584921769767',['5584921769767']),true)
  assert.equal(hasCommandUnlimitedAccess('+55 (84) 92176-9767',['5584921769767']),true)
  assert.equal(hasCommandUnlimitedAccess('5584999999999',['5584921769767']),false)
  assert.equal(hasCommandUnlimitedAccess('',[]),false)
})

test('números brasileiros sem DDI correspondem ao mesmo número com DDI',()=>{
  const local='84921769767'
  const international='5584921769767'
  assert.equal(hasCommandUnlimitedAccess(local,[international]),true)
  assert.equal(hasCommandUnlimitedAccess(international,[local]),true)
  assert.deepEqual(normalizeCommandPhones([local]),[international])
  assert.deepEqual(normalizeCommandPhones(['+14155552671']),['+14155552671'])
})

test('nono dígito móvel brasileiro é tratado como o mesmo telefone',()=>{
  const withNinth='5584988367303'
  const withoutNinth='558488367303'
  assert.equal(hasCommandUnlimitedAccess(withNinth,[withoutNinth]),true)
  assert.equal(hasCommandUnlimitedAccess(withoutNinth,[withNinth]),true)
  assert.deepEqual(normalizeCommandPhones([withoutNinth]),[withNinth])
  assert.deepEqual(
    commandPhoneHashVariants(withNinth).sort(),
    commandPhoneHashVariants(withoutNinth).sort()
  )

})

test('hashes de acesso consultam compras antigas com e sem DDI',()=>{
  process.env.LOCAL_WHATSAPP_ADMIN_SECRET='test-secret-for-phone-hash-tests-0123456789'
  assert.deepEqual(
    commandPhoneHashVariants('84921769767').sort(),
    commandPhoneHashVariants('5584921769767').sort()
  )
})

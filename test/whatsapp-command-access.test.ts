import assert from 'node:assert/strict'
import test from 'node:test'
import {hasCommandUnlimitedAccess} from '../src/whatsapp-command-access.ts'

test('números autorizados mantêm acesso ilimitado mesmo com formatação no remetente',()=>{
  assert.equal(hasCommandUnlimitedAccess('5584921769767',['5584921769767']),true)
  assert.equal(hasCommandUnlimitedAccess('+55 (84) 92176-9767',['5584921769767']),true)
  assert.equal(hasCommandUnlimitedAccess('5584999999999',['5584921769767']),false)
  assert.equal(hasCommandUnlimitedAccess('',[]),false)
})

import test from 'node:test'
import assert from 'node:assert/strict'
import {summarizeWhatsAppHealth} from '../src/whatsapp-health.ts'

test('health summary counts confirmed deliveries and failures separately',()=>{
  const result=summarizeWhatsAppHealth([
    {kind:'connected',at:100},{kind:'disconnected',at:200,count:2},
    {kind:'connection_refused',at:300},{kind:'delivered',at:400,count:8},
    {kind:'send_failed',at:250},{kind:'delivery_failed',at:350,count:2}
  ])
  assert.deepEqual(result,{delivered:8,deliveryFailures:3,disconnects:2,lastFailureAt:350,lastConnectedAt:100})
  assert.deepEqual(summarizeWhatsAppHealth([]),{delivered:0,deliveryFailures:0,disconnects:0,lastFailureAt:null,lastConnectedAt:null})
})

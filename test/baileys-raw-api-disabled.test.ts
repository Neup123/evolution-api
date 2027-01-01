import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { BaileysController } from '../src/api/integrations/channel/whatsapp/baileys.controller';
import { isRawBaileysApiMethod } from '../src/api/integrations/channel/whatsapp/baileys-raw-api';

test('public raw protocol methods reject before accessing an instance or provider', async () => {
  let calls = 0;
  const monitor = { waInstances: new Proxy({}, { get() { calls++; throw new Error('unexpected instance'); } }) };
  const localRead = { execute: async () => { calls++; throw new Error('unexpected provider'); } };
  const controller = new BaileysController(monitor as any, localRead as any);
  const rejected = (error: any) => error?.status === 400 && error?.message?.[0]?.includes('Raw protocol APIs are disabled');
  for (const method of ['sendMessage', 'relayMessage', 'sendPeerDataOperationMessage', 'appPatch', 'query', 'sendRawMessage', 'sendWAMBuffer'] as const) {
    assert.equal(isRawBaileysApiMethod(method), true);
    await assert.rejects(controller.invoke({ instanceName: 'fixture' }, method, [{}]), rejected);
  }
  await assert.rejects(controller.sendNode({ instanceName: 'fixture' }, {}), rejected);
  await assert.rejects(controller.createParticipantNodes({ instanceName: 'fixture' }, {}), rejected);
  assert.equal(calls, 0);
  assert.equal(isRawBaileysApiMethod('getCatalog'), false);
  const methods = controller.listMethods();
  assert.ok(methods.disabledRawMethods.includes('relayMessage'));
  assert.equal((methods.metadata.relayMessage as any).disabled, true);
  assert.equal((methods.metadata.getCatalog as any).disabled, undefined);
  const admitted = new BaileysController({ waInstances: {} } as any, { execute: async () => ({ value: { method: 'getCatalog', result: [] }, source: 'local' }) } as any);
  const response = await admitted.invoke({ instanceName: 'fixture' }, 'getCatalog');
  assert.equal(response.response.method, 'getCatalog');
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import { getBaileysNamedBodySchema, mapBaileysNamedBodyToArgs } from '../src/api/integrations/channel/whatsapp/baileys.metadata';
import { isBaileysApiMethod } from '../src/api/integrations/channel/whatsapp/baileys.methods';
import { isGatedApiTransport } from '../src/utils/native-send-gate';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const keys = [
  { id: 'MESSAGE-1', remoteJid: '111@lid', fromMe: false },
  { id: 'MESSAGE-2', remoteJid: '120363000000000001@g.us', participant: '222@lid', fromMe: false },
];

function fixture() {
  const calls: unknown[] = [], storageCalls: unknown[] = [], gateCalls: unknown[] = [];
  const socket = {
    async sendReceipts(...args: unknown[]) { calls.push(['receipts', ...args]); },
    async readMessages(...args: unknown[]) { calls.push(['read', ...args]); },
  };
  const Service = fixtureClass(path, 'BaileysStartupService', [
    'baileysInvoke', 'deserializeBaileysApiValue', 'serializeBaileysApiValue',
  ], { isBaileysApiMethod, isGatedApiTransport, BadRequestException: Error });
  const service = Object.assign(new Service(), {
    client: socket, instanceId: 'fixture', endSession: false, nativeStopping: false,
    runNativeTransport: async (...args: unknown[]) => { gateCalls.push(args); throw new Error('unexpected gate'); },
    prismaRepository: { message: { updateMany: async (...args: unknown[]) => { storageCalls.push(args); return { count: 0 }; } } },
  });
  return { service, socket, calls, storageCalls, gateCalls };
}

test('named batch receipt preserves LID and group participant keys without entering the send gate', async () => {
  const f = fixture();
  const body = { keys, type: 'read' };
  assert.equal(validate(body, getBaileysNamedBodySchema('sendReceipts')).valid, true);
  const result = await f.service.baileysInvoke('sendReceipts', mapBaileysNamedBodyToArgs('sendReceipts', body));
  assert.deepEqual(result, { method: 'sendReceipts', result: null });
  assert.deepEqual(f.calls, [['receipts', keys, 'read']]);
  assert.deepEqual(f.gateCalls, []);
  assert.deepEqual(f.storageCalls, []);
});

test('named readMessages passes the full ordered key array without entering the send gate', async () => {
  const f = fixture();
  const body = { keys };
  assert.equal(validate(body, getBaileysNamedBodySchema('readMessages')).valid, true);
  const result = await f.service.baileysInvoke('readMessages', mapBaileysNamedBodyToArgs('readMessages', body));
  assert.deepEqual(result, { method: 'readMessages', result: null });
  assert.deepEqual(f.calls, [['read', keys]]);
  assert.deepEqual(f.gateCalls, []);
  assert.deepEqual(f.storageCalls, []);
});

test('named receipt schema rejects an unsupported type and missing keys', () => {
  const f = fixture();
  assert.equal(validate({ keys, type: 'unknown' }, getBaileysNamedBodySchema('sendReceipts')).valid, false);
  assert.equal(validate({ type: 'read' }, getBaileysNamedBodySchema('sendReceipts')).valid, false);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.gateCalls, []);
  assert.deepEqual(f.storageCalls, []);
});

test('unavailable receipt method fails before socket, gate or storage work', async () => {
  const f = fixture();
  (f.socket as any).sendReceipts = undefined;
  await assert.rejects(f.service.baileysInvoke('sendReceipts', [keys, 'read']),
    /Baileys method is unavailable on this connection: sendReceipts/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.gateCalls, []);
  assert.deepEqual(f.storageCalls, []);
});

// This exercises the existing named adapter and transport selection using a
// mocked socket and storage. It does not test native receipt construction,
// account read state, delivery or a connected WhatsApp account.

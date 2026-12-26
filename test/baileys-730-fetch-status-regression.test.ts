import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import { getBaileysNamedBodySchema, mapBaileysNamedBodyToArgs } from '../src/api/integrations/channel/whatsapp/baileys.metadata';
import { isBaileysApiMethod } from '../src/api/integrations/channel/whatsapp/baileys.methods';
import { isGatedApiTransport } from '../src/utils/native-send-gate';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const lid = '111@lid';
const pn = '15550001@s.whatsapp.net';

function fixture(response: unknown[] = []) {
  const calls: unknown[] = [], storageCalls: unknown[] = [];
  const socket = {
    async fetchStatus(...jids: string[]) { calls.push(jids); return response; },
  };
  const Service = fixtureClass(path, 'BaileysStartupService', [
    'baileysInvoke', 'deserializeBaileysApiValue', 'serializeBaileysApiValue',
  ], { isBaileysApiMethod, isGatedApiTransport, BadRequestException: Error });
  const service = Object.assign(new Service(), {
    client: socket, instanceId: 'fixture', endSession: false, nativeStopping: false,
    prismaRepository: { contact: { findMany: async (...args: unknown[]) => { storageCalls.push(args); return []; } } },
  });
  return { service, socket, calls, storageCalls };
}

test('named status read spreads PN and LID arguments in order and preserves observed results', async () => {
  const response = [
    { id: lid, status: 'Available', setAt: new Date('2026-01-02T03:04:05.000Z') },
    { id: pn, status: '' },
  ];
  const f = fixture(response);
  const body = { jids: [lid, pn] };
  assert.equal(validate(body, getBaileysNamedBodySchema('fetchStatus')).valid, true);
  const result = await f.service.baileysInvoke('fetchStatus', mapBaileysNamedBodyToArgs('fetchStatus', body));
  assert.deepEqual(result, { method: 'fetchStatus', result: [
    { id: lid, status: 'Available', setAt: '2026-01-02T03:04:05.000Z' },
    { id: pn, status: '' },
  ] });
  assert.deepEqual(f.calls, [[lid, pn]]);
  assert.deepEqual(f.storageCalls, []);
});

test('empty status query and empty native result remain empty', async () => {
  const f = fixture();
  const body = { jids: [] };
  assert.equal(validate(body, getBaileysNamedBodySchema('fetchStatus')).valid, true);
  const result = await f.service.baileysInvoke('fetchStatus', mapBaileysNamedBodyToArgs('fetchStatus', body));
  assert.deepEqual(result, { method: 'fetchStatus', result: [] });
  assert.deepEqual(f.calls, [[]]);
  assert.deepEqual(f.storageCalls, []);
});

test('named status schema rejects non-array JIDs before invocation', () => {
  const f = fixture();
  assert.equal(validate({ jids: lid }, getBaileysNamedBodySchema('fetchStatus')).valid, false);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

test('unavailable status method fails before socket or storage work', async () => {
  const f = fixture();
  (f.socket as any).fetchStatus = undefined;
  await assert.rejects(
    f.service.baileysInvoke('fetchStatus', [lid]),
    /Baileys method is unavailable on this connection: fetchStatus/,
  );
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

// This exercises the existing named adapter and serializer with a mocked
// socket and storage. It does not test native status discovery, privacy rules,
// persistent caches or a connected WhatsApp account.

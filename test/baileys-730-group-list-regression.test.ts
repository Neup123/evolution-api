import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import { getBaileysNamedBodySchema, mapBaileysNamedBodyToArgs } from '../src/api/integrations/channel/whatsapp/baileys.metadata';
import { isBaileysApiMethod } from '../src/api/integrations/channel/whatsapp/baileys.methods';
import { isGatedApiTransport } from '../src/utils/native-send-gate';
import { normalizeParticipantIdentity } from '../src/utils/whatsappIdentity';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const first = '120363000000000001@g.us';
const second = '120363000000000002@g.us';

function fixture() {
  const calls: unknown[] = [], storageCalls: unknown[] = [];
  const groups: Record<string, any> = {
    [first]: { id: first, subject: 'First', participants: [{ id: '111@lid', phoneNumber: '15550001@s.whatsapp.net' }] },
    [second]: { id: second, subject: 'Second', participants: [{ id: '222@lid' }] },
  };
  const socket = {
    async groupFetchAllParticipating(...args: unknown[]) { calls.push(args); return groups; },
  };
  const Service = fixtureClass(path, 'BaileysStartupService', [
    'baileysInvoke', 'deserializeBaileysApiValue', 'serializeBaileysApiValue', 'clarifyGroupParticipantIdentifiers',
  ], { isBaileysApiMethod, isGatedApiTransport, normalizeParticipantIdentity, BadRequestException: Error });
  const service = Object.assign(new Service(), {
    client: socket, instanceId: 'fixture', endSession: false, nativeStopping: false,
    prismaRepository: { group: { findMany: async (...args: unknown[]) => { storageCalls.push(args); return []; } } },
  });
  return { service, socket, groups, calls, storageCalls };
}

test('default group list retains metadata and clarifies observed participant identities', async () => {
  const f = fixture();
  const body = {};
  assert.equal(validate(body, getBaileysNamedBodySchema('groupFetchAllParticipating')).valid, true);
  const result = await f.service.baileysInvoke('groupFetchAllParticipating', mapBaileysNamedBodyToArgs('groupFetchAllParticipating', body));
  assert.equal(result.method, 'groupFetchAllParticipating');
  assert.equal(result.result[first].subject, 'First');
  assert.equal(result.result[first].participants[0].lid, '111@lid');
  assert.equal(result.result[first].participants[0].phoneNumber, '15550001@s.whatsapp.net');
  assert.equal(result.result[second].participants[0].lid, '222@lid');
  assert.equal(result.result[second].participants[0].phoneNumber, null);
  assert.deepEqual(f.calls, [[]]);
  assert.deepEqual(f.storageCalls, []);
});

test('compact group list omits participant arrays without mutating native snapshots', async () => {
  const f = fixture();
  const body = { includeParticipants: false };
  assert.equal(validate(body, getBaileysNamedBodySchema('groupFetchAllParticipating')).valid, true);
  const result = await f.service.baileysInvoke('groupFetchAllParticipating', mapBaileysNamedBodyToArgs('groupFetchAllParticipating', body));
  assert.deepEqual(result.result, {
    [first]: { id: first, subject: 'First' },
    [second]: { id: second, subject: 'Second' },
  });
  assert.equal(f.groups[first].participants[0].id, '111@lid');
  assert.equal(f.groups[second].participants[0].id, '222@lid');
  assert.deepEqual(f.calls, [[]]);
  assert.deepEqual(f.storageCalls, []);
});

test('an empty native group list stays empty in compact mode', async () => {
  const f = fixture();
  f.socket.groupFetchAllParticipating = async () => { f.calls.push([]); return {}; };
  const result = await f.service.baileysInvoke('groupFetchAllParticipating', [false]);
  assert.deepEqual(result, { method: 'groupFetchAllParticipating', result: {} });
  assert.deepEqual(f.calls, [[]]);
  assert.deepEqual(f.storageCalls, []);
});

test('unavailable group list method fails before socket or storage work', async () => {
  const f = fixture();
  (f.socket as any).groupFetchAllParticipating = undefined;
  await assert.rejects(
    f.service.baileysInvoke('groupFetchAllParticipating', [false]),
    /Baileys method is unavailable on this connection: groupFetchAllParticipating/,
  );
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

// This exercises the existing named adapter, identity projection and mocked
// socket with synthetic metadata. It does not test native discovery, persistent
// caches, membership changes or a connected WhatsApp account.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import { getBaileysNamedBodySchema, mapBaileysNamedBodyToArgs } from '../src/api/integrations/channel/whatsapp/baileys.metadata';
import { isBaileysApiMethod } from '../src/api/integrations/channel/whatsapp/baileys.methods';
import { isGatedApiTransport } from '../src/utils/native-send-gate';
import { AuthoritativeLidRegistry, normalizeGroupJoinRequestIdentity } from '../src/utils/whatsappIdentity';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const group = '120363000000000001@g.us';

function fixture(requests: any[] = []) {
  const calls: unknown[] = [], storageCalls: unknown[] = [];
  const registry = new AuthoritativeLidRegistry();
  const socket = {
    async groupRequestParticipantsList(...args: unknown[]) { calls.push(args); return requests; },
  };
  const Service = fixtureClass(path, 'BaileysStartupService', [
    'baileysInvoke', 'deserializeBaileysApiValue', 'serializeBaileysApiValue',
  ], { isBaileysApiMethod, isGatedApiTransport, normalizeGroupJoinRequestIdentity, BadRequestException: Error });
  const service = Object.assign(new Service(), {
    client: socket, instanceId: 'fixture', endSession: false, nativeStopping: false, authoritativeLids: registry,
    prismaRepository: { localReadSnapshot: {
      findMany: async (...args: unknown[]) => { storageCalls.push(args); return []; },
    } },
  });
  return { service, socket, registry, calls, storageCalls };
}

test('named pending-request list preserves LID, username and phone identities', async () => {
  const f = fixture([
    { jid: '111@lid', username: 'alice', request_method: 'invite_link' },
    { jid: '15550001@s.whatsapp.net', request_method: 'non_admin_add' },
  ]);
  const body = { jid: group };
  assert.equal(validate(body, getBaileysNamedBodySchema('groupRequestParticipantsList')).valid, true);
  const result = await f.service.baileysInvoke('groupRequestParticipantsList', mapBaileysNamedBodyToArgs('groupRequestParticipantsList', body));
  assert.equal(result.method, 'groupRequestParticipantsList');
  assert.equal(result.result[0].jid, '111@lid');
  assert.equal(result.result[0].username, 'alice');
  assert.equal(result.result[0].lid, '111@lid');
  assert.equal(result.result[0].phoneNumber, null);
  assert.equal(result.result[0].resolutionReason, 'username_lid_available');
  assert.equal(result.result[1].phoneNumber, '15550001@s.whatsapp.net');
  assert.equal(result.result[1].resolutionReason, 'phone_number_available');
  assert.equal(f.registry.has('111@lid'), true);
  assert.equal(f.registry.has('222@lid'), false);
  assert.deepEqual(f.calls, [[group]]);
  assert.deepEqual(f.storageCalls, []);
});

test('a username without an observed JID stays unresolved and is not registered', async () => {
  const f = fixture([{ username: 'unresolved' }]);
  const result = await f.service.baileysInvoke('groupRequestParticipantsList', [group]);
  assert.equal(result.result[0].username, 'unresolved');
  assert.equal(result.result[0].canonicalJid, null);
  assert.equal(result.result[0].identityResolved, false);
  assert.equal(result.result[0].resolutionReason, 'jid_unavailable');
  assert.equal(f.registry.has('111@lid'), false);
  assert.deepEqual(f.storageCalls, []);
});

test('observed LIDs stay in the registry of the instance that received them', async () => {
  const first = fixture([{ jid: '111@lid' }]);
  const second = fixture([]);
  await first.service.baileysInvoke('groupRequestParticipantsList', [group]);
  const result = await second.service.baileysInvoke('groupRequestParticipantsList', [group]);
  assert.deepEqual(result.result, []);
  assert.equal(first.registry.has('111@lid'), true);
  assert.equal(second.registry.has('111@lid'), false);
  assert.deepEqual(first.storageCalls, []);
  assert.deepEqual(second.storageCalls, []);
});

test('unavailable pending-request method fails before socket or storage work', async () => {
  const f = fixture();
  (f.socket as any).groupRequestParticipantsList = undefined;
  await assert.rejects(
    f.service.baileysInvoke('groupRequestParticipantsList', [group]),
    /Baileys method is unavailable on this connection: groupRequestParticipantsList/,
  );
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

// This exercises the existing named adapter and identity registry with a mocked
// socket and storage. It does not test native request discovery, moderation,
// persistent snapshots or a connected WhatsApp account.

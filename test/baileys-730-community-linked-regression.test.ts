import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import { getBaileysNamedBodySchema, mapBaileysNamedBodyToArgs } from '../src/api/integrations/channel/whatsapp/baileys.metadata';
import { isBaileysApiMethod } from '../src/api/integrations/channel/whatsapp/baileys.methods';
import { isGatedApiTransport } from '../src/utils/native-send-gate';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const community = '120363000000000001@g.us';
const group = '120363000000000002@g.us';
const missing = '120363000000000003@g.us';

function fixture() {
  const calls: any[] = [], storageCalls: any[] = [];
  let linked: any[] = [];
  const metadata = new Map<string, any>([[group, {
    id: group, subject: 'Full group', creation: 1800000000, owner: '111@lid',
    participants: [{ id: '222@lid' }],
  }]]);
  const socket = {
    async communityFetchLinkedGroups(jid: string) { calls.push(['linked', jid]); return { communityJid: jid, isCommunity: true, linkedGroups: linked }; },
    async groupMetadata(jid: string) {
      calls.push(['metadata', jid]);
      if (!metadata.has(jid)) throw new Error('synthetic unavailable');
      return metadata.get(jid);
    },
  };
  const Service = fixtureClass(path, 'BaileysStartupService', [
    'baileysInvoke', 'deserializeBaileysApiValue', 'serializeBaileysApiValue',
  ], { isBaileysApiMethod, isGatedApiTransport, BadRequestException: Error });
  const service = Object.assign(new Service(), {
    client: socket, instanceId: 'fixture', endSession: false, nativeStopping: false,
    prismaRepository: { group: { findMany: async (...args: unknown[]) => { storageCalls.push(args); return []; } } },
  });
  return { service, socket, calls, storageCalls, metadata, setLinked: (value: any[]) => { linked = value; } };
}

test('named linked-group read enriches partial metadata without returning participants', async () => {
  const f = fixture();
  f.setLinked([{ id: group, subject: 'Partial' }]);
  const body = { jid: community };
  assert.equal(validate(body, getBaileysNamedBodySchema('communityFetchLinkedGroups')).valid, true);
  const result = await f.service.baileysInvoke('communityFetchLinkedGroups', mapBaileysNamedBodyToArgs('communityFetchLinkedGroups', body));
  assert.deepEqual(result, { method: 'communityFetchLinkedGroups', result: {
    communityJid: community, isCommunity: true, linkedGroups: [{
      id: group, subject: 'Full group', creation: 1800000000, owner: '111@lid', metadataComplete: true,
    }],
  } });
  assert.deepEqual(f.calls, [['linked', community], ['metadata', group]]);
  assert.equal(f.metadata.get(group).participants[0].id, '222@lid');
  assert.deepEqual(f.storageCalls, []);
});

test('failed enrichment preserves the observed partial group and marks it incomplete', async () => {
  const f = fixture();
  f.setLinked([{ id: missing, subject: 'Observed' }]);
  const result = await f.service.baileysInvoke('communityFetchLinkedGroups', [community]);
  assert.deepEqual(result.result.linkedGroups, [{ id: missing, subject: 'Observed', metadataComplete: false }]);
  assert.deepEqual(f.calls, [['linked', community], ['metadata', missing]]);
  assert.deepEqual(f.storageCalls, []);
});

test('complete and unidentified rows are returned without extra native lookups', async () => {
  const f = fixture();
  const linked = [{ id: group, creation: 1800000000, owner: '111@lid' }, { subject: 'Unidentified' }];
  f.setLinked(linked);
  const result = await f.service.baileysInvoke('communityFetchLinkedGroups', [community]);
  assert.deepEqual(result.result.linkedGroups, linked);
  assert.deepEqual(f.calls, [['linked', community]]);
  assert.deepEqual(f.storageCalls, []);
});

test('unavailable linked-group method fails before socket or storage work', async () => {
  const f = fixture();
  (f.socket as any).communityFetchLinkedGroups = undefined;
  await assert.rejects(
    f.service.baileysInvoke('communityFetchLinkedGroups', [community]),
    /Baileys method is unavailable on this connection: communityFetchLinkedGroups/,
  );
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

// This exercises the existing named adapter and enrichment boundary with a
// mocked socket and storage. It does not test native community discovery,
// persistent cache behavior, membership changes or a connected account.

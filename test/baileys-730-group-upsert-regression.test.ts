import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeParticipantIdentity } from '../src/utils/whatsappIdentity';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const group = '120363000000000001@g.us';
const otherGroup = '120363000000000002@g.us';
const Events = {
  GROUPS_UPSERT: 'groups.upsert',
  LABELS_ASSOCIATION: 'labels.association',
  LABELS_EDIT: 'labels.edit',
};
const invalidatedMethods = [
  'groupFetchAllParticipating', 'communityFetchAllParticipating', 'communityFetchLinkedGroups', 'group.fetchAllGroups',
];

function fixture(groupsIgnore = false) {
  const hooks: any[] = [], stores: any[] = [], invalidations: any[] = [];
  const cache = new Map<string, unknown>();
  const cacheKey = (instance: string, method: string, args: unknown[]) => JSON.stringify([instance, method, args]);
  cache.set(cacheKey('other', 'groupMetadata', [group]), { preserved: true });
  let receive: (events: any) => Promise<void>;
  const socket = { ev: { process: (handler: typeof receive) => { receive = handler; } } };
  const Service = fixtureClass(path, 'BaileysStartupService', [
    'eventHandler', 'groupHandler', 'clarifyGroupParticipantIdentifiers',
  ], {
    Events, normalizeParticipantIdentity,
    localReadService: {
      store: async (instance: string, method: string, args: unknown[], value: unknown) => {
        stores.push({ instance, method, args, value });
        cache.set(cacheKey(instance, method, args), value);
      },
      invalidate: async (instance: string, methods: string[]) => { invalidations.push({ instance, methods }); },
    },
  });
  const service = Object.assign(new Service(), {
    client: socket, instance: { authState: {} }, instanceId: 'fixture', endSession: false,
    eventProcessingQueue: Promise.resolve(), findSettings: async () => ({ groupsIgnore }),
    configService: { get: () => ({}) },
    sendDataWebhook: (event: string, data: unknown) => { hooks.push({ event, data }); },
    logger: { error: (error: unknown) => { throw error; } },
  });
  service.eventHandler();
  return { hooks, stores, invalidations, cache, cacheKey, service, emit: async (groups: object[]) => {
    await receive({ 'groups.upsert': groups });
    await service.eventProcessingQueue;
  } };
}

test('group snapshots preserve the webhook payload and cache explicit LID and PN identities', async () => {
  const f = fixture();
  const snapshots = [
    { id: group, subject: 'First', participants: [{ id: '111@lid', phoneNumber: '15550001@s.whatsapp.net' }] },
    { id: otherGroup, subject: 'Second', participants: [{ id: '222@lid' }] },
  ];
  await f.emit(snapshots);
  assert.deepEqual(f.hooks, [{ event: 'groups.upsert', data: snapshots }]);
  assert.equal(f.stores.length, 2);
  assert.deepEqual(f.stores.map(s => [s.instance, s.method, s.args]), [
    ['fixture', 'groupMetadata', [group]], ['fixture', 'groupMetadata', [otherGroup]],
  ]);
  const first: any = f.cache.get(f.cacheKey('fixture', 'groupMetadata', [group]));
  const second: any = f.cache.get(f.cacheKey('fixture', 'groupMetadata', [otherGroup]));
  assert.equal(first.result.subject, 'First');
  assert.equal(first.result.participants[0].lid, '111@lid');
  assert.equal(first.result.participants[0].phoneNumber, '15550001@s.whatsapp.net');
  assert.equal(second.result.participants[0].lid, '222@lid');
  assert.equal(second.result.participants[0].phoneNumber, null);
  assert.deepEqual(f.cache.get(f.cacheKey('other', 'groupMetadata', [group])), { preserved: true });
  assert.deepEqual(f.invalidations, [{ instance: 'fixture', methods: invalidatedMethods }]);
});

test('empty group batch forwards the snapshot and invalidates aggregate reads', async () => {
  const f = fixture();
  await f.emit([]);
  assert.deepEqual(f.hooks, [{ event: 'groups.upsert', data: [] }]);
  assert.deepEqual(f.stores, []);
  assert.deepEqual(f.invalidations, [{ instance: 'fixture', methods: invalidatedMethods }]);
  assert.equal(f.cache.size, 1);
});

test('groupsIgnore suppresses group snapshots and cache changes', async () => {
  const f = fixture(true);
  await f.emit([{ id: group, participants: [] }]);
  assert.deepEqual(f.hooks, []);
  assert.deepEqual(f.stores, []);
  assert.deepEqual(f.invalidations, []);
  assert.equal(f.cache.size, 1);
});

test('a replaced socket cannot forward or cache a queued group snapshot', async () => {
  const f = fixture();
  f.service.findSettings = async () => { f.service.client = {}; return {}; };
  await f.emit([{ id: group, participants: [] }]);
  assert.deepEqual(f.hooks, []);
  assert.deepEqual(f.stores, []);
  assert.deepEqual(f.invalidations, []);
  assert.equal(f.cache.size, 1);
});

// Synthetic snapshots exercise the existing event handler, identity projection
// and local-read boundary with mocked socket and storage. Native group discovery,
// persistent cache behavior and webhook delivery are not tested.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scopedGroupCacheKey } from '../src/utils/app-state-cache-delta';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const group = '120363000000000001@g.us';
const otherGroup = '120363000000000002@g.us';
const methods = [
  'groupMetadata', 'communityMetadata', 'groupFetchAllParticipating', 'communityFetchAllParticipating',
  'group.findGroupInfos', 'group.fetchAllGroups', 'group.participants',
];
const Events = {
  GROUP_MEMBER_TAG_UPDATE: 'group.member-tag.update',
  LABELS_ASSOCIATION: 'labels.association',
  LABELS_EDIT: 'labels.edit',
};

async function fixture(groupsIgnore = false) {
  const { isJidGroup } = await import('baileys');
  const hooks: any[] = [], invalidations: any[] = [], deletes: string[] = [];
  const cache = new Map([
    [scopedGroupCacheKey('fixture', group), { tag: 'old' }],
    [scopedGroupCacheKey('other', group), { tag: 'other instance' }],
    [scopedGroupCacheKey('fixture', otherGroup), { tag: 'other group' }],
  ]);
  let receive: (events: any) => Promise<void>;
  const socket = { ev: { process: (handler: typeof receive) => { receive = handler; } } };
  const Service = fixtureClass(path, 'BaileysStartupService', ['eventHandler'], {
    Events, isJidGroup, scopedGroupCacheKey,
    groupMetadataCache: { delete: async (key: string) => { deletes.push(key); cache.delete(key); } },
    localReadService: { invalidate: async (instance: string, names: string[]) => {
      invalidations.push({ instance, methods: names });
    } },
  });
  const service = Object.assign(new Service(), {
    client: socket, instance: { authState: {} }, instanceId: 'fixture', endSession: false,
    eventProcessingQueue: Promise.resolve(), findSettings: async () => ({ groupsIgnore }),
    configService: { get: () => ({}) },
    sendDataWebhook: (event: string, data: unknown) => { hooks.push({ event, data }); },
    logger: { error: (error: unknown) => { throw error; } },
  });
  service.eventHandler();
  return { hooks, invalidations, deletes, cache, service, emit: async (payload: object) => {
    await receive({ 'group.member-tag.update': payload });
    await service.eventProcessingQueue;
  } };
}

test('member tag set and removal forward both identities and invalidate only the scoped group cache', async () => {
  const f = await fixture();
  const key = scopedGroupCacheKey('fixture', group);
  for (const label of ['Organizer', '']) {
    f.cache.set(key, { tag: 'old' });
    const payload = { groupId: group, participant: '111@lid', participantAlt: '15550001@s.whatsapp.net',
      label, messageTimestamp: 1800000000 };
    await f.emit(payload);
    assert.deepEqual(f.hooks.at(-1), { event: 'group.member-tag.update', data: payload });
    assert.equal(f.cache.has(key), false);
  }
  assert.deepEqual(f.deletes, [key, key]);
  assert.deepEqual(f.invalidations, [
    { instance: 'fixture', methods }, { instance: 'fixture', methods },
  ]);
  assert.deepEqual(f.cache.get(scopedGroupCacheKey('other', group)), { tag: 'other instance' });
  assert.deepEqual(f.cache.get(scopedGroupCacheKey('fixture', otherGroup)), { tag: 'other group' });
});

test('non-group member tag is forwarded without invalidating unrelated metadata', async () => {
  const f = await fixture();
  const payload = { groupId: '111@lid', participant: '111@lid', label: 'Observed' };
  await f.emit(payload);
  assert.deepEqual(f.hooks, [{ event: 'group.member-tag.update', data: payload }]);
  assert.deepEqual(f.deletes, []);
  assert.deepEqual(f.invalidations, []);
  assert.equal(f.cache.size, 3);
});

test('groupsIgnore suppresses member tag notification and cache changes', async () => {
  const f = await fixture(true);
  await f.emit({ groupId: group, participant: '111@lid', label: '' });
  assert.deepEqual(f.hooks, []);
  assert.deepEqual(f.deletes, []);
  assert.deepEqual(f.invalidations, []);
  assert.equal(f.cache.size, 3);
});

test('replaced socket cannot forward a queued member tag or invalidate cache', async () => {
  const f = await fixture();
  f.service.findSettings = async () => { f.service.client = {}; return {}; };
  await f.emit({ groupId: group, participant: '111@lid', label: 'New' });
  assert.deepEqual(f.hooks, []);
  assert.deepEqual(f.deletes, []);
  assert.deepEqual(f.invalidations, []);
  assert.equal(f.cache.size, 3);
});

// Synthetic events exercise Evolution's event dispatch using Baileys JID
// classification, a mocked socket and in-memory caches. They do not prove native
// event generation, persistent storage, webhook delivery or live group state.

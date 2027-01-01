import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isJidGroup } from 'baileys';
import { scopedGroupCacheKey } from '../src/utils/app-state-cache-delta';
import { fixtureClass } from './helpers/production-method-fixture';

const group = '100@g.us';

function adapter(instanceId: string, cached: Map<string, string>, invalidated: string[], ignored = false) {
  const events: any[] = [];
  let receive: (events: any) => Promise<void>;
  const Adapter = fixtureClass('src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts', 'BaileysStartupService', ['eventHandler'], { BAILEYS_VERSION: '7.3.1',
    Events: { GROUP_MEMBER_TAG_UPDATE: 'group.member-tag.update', LABELS_ASSOCIATION: 'labels.association', LABELS_EDIT: 'labels.edit' },
    isJidGroup, scopedGroupCacheKey,
    groupMetadataCache: { delete: async (key: string) => cached.delete(key) },
    localReadService: { invalidate: async (id: string, methods: string[]) => { assert.equal(id, instanceId); assert.ok(methods.includes('groupMetadata')); assert.ok(methods.includes('group.participants')); invalidated.push(id); } },
  });
  const socket = { ev: { process: (handler: typeof receive) => { receive = handler; } } };
  const service = Object.assign(new Adapter(), {
    client: socket, instance: { authState: {} }, instanceId, endSession: false, eventProcessingQueue: Promise.resolve(),
    configService: { get: () => ({}) }, findSettings: async () => ({ groupsIgnore: ignored }),
    sendDataWebhook: async (name: string, data: any) => { events.push({ name, data }); },
    logger: { error: (error: unknown) => { throw error; } },
  });
  service.eventHandler();
  return { service, events, emit: async (tag: any) => { await receive({ 'group.member-tag.update': tag }); await service.eventProcessingQueue; } };
}

test('actual group member tag adapter invalidates only the owning instance, including empty removal and replay', async () => {
  const aKey = scopedGroupCacheKey('a', group), bKey = scopedGroupCacheKey('b', group);
  const cached = new Map([[aKey, 'old-a'], [bKey, 'old-b']]);
  const invalidated: string[] = [];
  const a = adapter('a', cached, invalidated), b = adapter('b', cached, invalidated);
  const set = { groupId: group, participant: '1@lid', label: 'New' };
  const remove = { ...set, label: '' };
  await a.emit(set);
  assert.equal(cached.has(aKey), false);
  assert.equal(cached.get(bKey), 'old-b');
  cached.set(aKey, 'New');
  await a.emit(remove);
  await a.emit(remove);
  assert.equal(cached.has(aKey), false);
  assert.equal(cached.get(bKey), 'old-b');
  assert.deepEqual(invalidated, ['a', 'a', 'a']);
  assert.deepEqual(a.events.map(e => e.data.label), ['New', '', '']);
  assert.equal(a.events[1].data.participant, '1@lid');
  await b.emit(remove);
  assert.equal(cached.has(bKey), false);
  assert.deepEqual(invalidated, ['a', 'a', 'a', 'b']);
});

test('ignored groups and retired sockets cannot invalidate or emit member tag events', async () => {
  const key = scopedGroupCacheKey('a', group);
  const cached = new Map([[key, 'retained']]);
  const invalidated: string[] = [];
  const ignored = adapter('a', cached, invalidated, true);
  await ignored.emit({ groupId: group, participant: '1@lid', label: '' });
  assert.equal(cached.get(key), 'retained');
  assert.deepEqual(ignored.events, []);
  const retired = adapter('a', cached, invalidated);
  retired.service.client = {};
  await retired.emit({ groupId: group, participant: '1@lid', label: '' });
  assert.deepEqual(retired.events, []);
  assert.deepEqual(invalidated, []);
  assert.equal(cached.get(key), 'retained');
});

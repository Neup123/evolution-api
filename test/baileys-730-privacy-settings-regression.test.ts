import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const Events = {
  SETTINGS_UPDATE: 'settings.update', CHATS_LOCK: 'chats.lock',
  MESSAGE_CAPPING_UPDATE: 'message-capping.update',
  LABELS_ASSOCIATION: 'labels.association', LABELS_EDIT: 'labels.edit',
};
const privacyMethods = ['fetchPrivacySettings', 'fetchDisappearingDuration', 'chat.fetchPrivacySettings'];

function fixture() {
  const hooks: any[] = [], invalidations: any[] = [];
  const cache = new Map<string, unknown>();
  const key = (instance: string, method: string) => JSON.stringify([instance, method]);
  let receive: (events: any) => Promise<void>;
  const socket = { ev: { process: (handler: typeof receive) => { receive = handler; } } };
  const Service = fixtureClass(path, 'BaileysStartupService', ['eventHandler'], {
    Events, localReadService: { invalidate: async (instance: string, methods: string[]) => {
      invalidations.push({ instance, methods });
      for (const method of methods) cache.delete(key(instance, method));
    } },
  });
  const service = Object.assign(new Service(), {
    client: socket, instance: { authState: {} }, instanceId: 'fixture', endSession: false,
    eventProcessingQueue: Promise.resolve(), findSettings: async () => ({}), configService: { get: () => ({}) },
    sendDataWebhook: (event: string, data: unknown) => { hooks.push({ event, data }); },
    logger: { error: (error: unknown) => { throw error; } },
  });
  service.eventHandler();
  return { service, hooks, invalidations, cache, key,
    emit: async (events: object) => { await receive(events); await service.eventProcessingQueue; } };
}

test('privacy settings delta invalidates all privacy reads without fabricating a full snapshot', async () => {
  const f = fixture();
  for (const method of privacyMethods) f.cache.set(f.key('fixture', method), { stale: true });
  const payload = { setting: 'last', value: 'contacts' };
  await f.emit({ 'settings.update': payload });
  assert.deepEqual(f.hooks, [{ event: Events.SETTINGS_UPDATE, data: payload }]);
  assert.deepEqual(f.invalidations, [{ instance: 'fixture', methods: privacyMethods }]);
  assert.equal(f.cache.size, 0);
});

test('message cap update invalidates only the cap read for its own instance', async () => {
  const f = fixture();
  const method = 'fetchNewChatMessageCap';
  f.cache.set(f.key('fixture', method), 10);
  f.cache.set(f.key('other', method), 20);
  f.cache.set(f.key('fixture', 'fetchPrivacySettings'), { stale: false });
  const payload = { remaining: 0 };
  await f.emit({ 'message-capping.update': payload });
  assert.deepEqual(f.hooks, [{ event: Events.MESSAGE_CAPPING_UPDATE, data: payload }]);
  assert.deepEqual(f.invalidations, [{ instance: 'fixture', methods: [method] }]);
  assert.equal(f.cache.has(f.key('fixture', method)), false);
  assert.equal(f.cache.get(f.key('other', method)), 20);
  assert.deepEqual(f.cache.get(f.key('fixture', 'fetchPrivacySettings')), { stale: false });
});

test('chat lock and unlock preserve observed LID and false flag without touching privacy cache', async () => {
  const f = fixture();
  f.cache.set(f.key('fixture', 'fetchPrivacySettings'), { stale: false });
  for (const locked of [true, false]) {
    const payload = { id: '111@lid', locked };
    await f.emit({ 'chats.lock': payload });
    assert.deepEqual(f.hooks.at(-1), { event: Events.CHATS_LOCK, data: payload });
  }
  assert.equal(f.hooks.length, 2);
  assert.deepEqual(f.invalidations, []);
  assert.equal(f.cache.size, 1);
});

test('replaced socket cannot forward settings or invalidate current reads', async () => {
  const f = fixture();
  f.cache.set(f.key('fixture', 'fetchPrivacySettings'), { stale: false });
  f.service.findSettings = async () => { f.service.client = {}; return {}; };
  await f.emit({ 'settings.update': { setting: 'last', value: 'none' },
    'message-capping.update': { remaining: 0 }, 'chats.lock': { id: '111@lid', locked: true } });
  assert.deepEqual(f.hooks, []);
  assert.deepEqual(f.invalidations, []);
  assert.equal(f.cache.size, 1);
});

// Synthetic payloads test production forwarding and cache invalidation,
// not the native stanza decoder, actual privacy settings or account limits.

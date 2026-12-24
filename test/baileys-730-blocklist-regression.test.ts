import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const lid = '111@lid';
const pn = '15550001@s.whatsapp.net';
const Events = { BLOCKLIST_SET: 'blocklist.set', BLOCKLIST_UPDATE: 'blocklist.update',
  MESSAGE_CAPPING_UPDATE: 'message-capping.update', LABELS_ASSOCIATION: 'labels.association', LABELS_EDIT: 'labels.edit' };

function fixture() {
  const hooks: any[] = [], operations: any[] = [];
  const cache = new Map<string, unknown>();
  const cacheKey = (instance: string, method: string) => JSON.stringify([instance, method]);
  let receive: (events: any) => Promise<void>;
  const socket = { ev: { process: (handler: typeof receive) => { receive = handler; } } };
  const Service = fixtureClass(path, 'BaileysStartupService', ['eventHandler'], {
    Events,
    localReadService: {
      store: async (instance: string, method: string, args: unknown[], value: unknown) => {
        operations.push(['store', instance, method, args, value]);
        cache.set(cacheKey(instance, method), value);
      },
      invalidate: async (instance: string, methods: string[]) => {
        operations.push(['invalidate', instance, methods]);
        for (const method of methods) cache.delete(cacheKey(instance, method));
      },
    },
  });
  const service = Object.assign(new Service(), {
    client: socket, instance: { authState: {} }, instanceId: 'fixture', endSession: false,
    eventProcessingQueue: Promise.resolve(), findSettings: async () => ({}), configService: { get: () => ({}) },
    sendDataWebhook: (event: string, data: unknown) => { hooks.push({ event, data }); },
    logger: { error: (error: unknown) => { throw error; } },
  });
  service.eventHandler();
  return { service, hooks, operations, cache, cacheKey,
    emit: async (events: object) => { await receive(events); await service.eventProcessingQueue; } };
}

test('blocklist snapshot preserves native PN and LID and replaces cached snapshot', async () => {
  const f = fixture();
  for (const blocklist of [[pn, lid], [lid], []]) {
    const payload = { blocklist };
    await f.emit({ 'blocklist.set': payload });
    assert.deepEqual(f.hooks.at(-1), { event: Events.BLOCKLIST_SET, data: payload });
    assert.deepEqual(f.cache.get(f.cacheKey('fixture', 'fetchBlocklist')), { method: 'fetchBlocklist', result: blocklist });
  }
  assert.equal(f.operations.length, 3);
});

test('block and unblock deltas invalidate snapshot without fabricating a full blocklist', async () => {
  const f = fixture();
  await f.emit({ 'blocklist.set': { blocklist: [pn] } });
  for (const type of ['add', 'remove']) {
    const payload = { blocklist: [lid], type };
    await f.emit({ 'blocklist.update': payload });
    assert.deepEqual(f.hooks.at(-1), { event: Events.BLOCKLIST_UPDATE, data: payload });
    assert.deepEqual(f.operations.at(-1), ['invalidate', 'fixture', ['fetchBlocklist']]);
    assert.equal(f.cache.has(f.cacheKey('fixture', 'fetchBlocklist')), false);
  }
  assert.equal(f.operations.filter(op => op[0] === 'store').length, 1);
});

test('blocklist invalidation is account scoped and preserves unrelated local reads', async () => {
  const f = fixture();
  const other = f.cacheKey('other', 'fetchBlocklist');
  const unrelated = f.cacheKey('fixture', 'newsletterMetadata');
  f.cache.set(other, [pn]);
  f.cache.set(unrelated, { id: 'synthetic' });
  await f.emit({ 'blocklist.set': { blocklist: [lid] } });
  await f.emit({ 'blocklist.update': { blocklist: [lid], type: 'remove' } });
  assert.deepEqual(f.cache.get(other), [pn]);
  assert.deepEqual(f.cache.get(unrelated), { id: 'synthetic' });
  assert.equal(f.cache.has(f.cacheKey('fixture', 'fetchBlocklist')), false);
});

test('stale socket cannot replace or invalidate a blocklist snapshot', async () => {
  const f = fixture();
  await f.emit({ 'blocklist.set': { blocklist: [pn] } });
  f.service.findSettings = async () => { f.service.client = {}; return {}; };
  await f.emit({ 'blocklist.set': { blocklist: [lid] }, 'blocklist.update': { blocklist: [pn], type: 'remove' } });
  assert.equal(f.hooks.length, 1);
  assert.equal(f.operations.length, 1);
  assert.deepEqual(f.cache.get(f.cacheKey('fixture', 'fetchBlocklist')), { method: 'fetchBlocklist', result: [pn] });
});

// Production forwards socket-observed blocklist deltas and invalidates local
// reads; it does not resolve PN/LID aliases or mutate a durable contact table
// here. The cache and socket are mocked; server-side block operations are not.

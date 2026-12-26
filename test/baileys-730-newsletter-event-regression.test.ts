import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const id = '123456789@newsletter';
const Events = {
  NEWSLETTER_REACTION: 'newsletter.reaction', NEWSLETTER_VIEW: 'newsletter.view',
  NEWSLETTER_PARTICIPANTS_UPDATE: 'newsletter-participants.update',
  NEWSLETTER_SETTINGS_UPDATE: 'newsletter-settings.update',
  LABELS_ASSOCIATION: 'labels.association', LABELS_EDIT: 'labels.edit',
};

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

test('newsletter reaction and view events forward observed payloads without changing read cache', async () => {
  const f = fixture();
  const reaction = { id, server_id: '42', reaction: { code: '👍', count: 2 } };
  const view = { id, server_id: '42', count: 10 };
  await f.emit({ 'newsletter.reaction': reaction, 'newsletter.view': view });
  assert.deepEqual(f.hooks, [
    { event: Events.NEWSLETTER_REACTION, data: reaction },
    { event: Events.NEWSLETTER_VIEW, data: view },
  ]);
  assert.deepEqual(f.invalidations, []);
});

test('newsletter participant update invalidates subscriber, metadata and admin reads only in owner instance', async () => {
  const f = fixture();
  const methods = ['newsletterSubscribers', 'newsletterMetadata', 'newsletterAdminCount'];
  for (const method of [...methods, 'fetchBlocklist']) {
    f.cache.set(f.key('fixture', method), method);
    f.cache.set(f.key('other', method), method);
  }
  const payload = { id, author: '111@lid', action: 'promote', participants: ['222@lid'] };
  await f.emit({ 'newsletter-participants.update': payload });
  assert.deepEqual(f.hooks, [{ event: Events.NEWSLETTER_PARTICIPANTS_UPDATE, data: payload }]);
  assert.deepEqual(f.invalidations, [{ instance: 'fixture', methods }]);
  for (const method of methods) {
    assert.equal(f.cache.has(f.key('fixture', method)), false);
    assert.equal(f.cache.get(f.key('other', method)), method);
  }
  assert.equal(f.cache.get(f.key('fixture', 'fetchBlocklist')), 'fetchBlocklist');
});

test('newsletter settings update invalidates metadata without fabricating subscriber changes', async () => {
  const f = fixture();
  f.cache.set(f.key('fixture', 'newsletterMetadata'), { id });
  f.cache.set(f.key('fixture', 'newsletterSubscribers'), 4);
  const payload = { id, update: { name: 'Synthetic channel' } };
  await f.emit({ 'newsletter-settings.update': payload });
  assert.deepEqual(f.hooks, [{ event: Events.NEWSLETTER_SETTINGS_UPDATE, data: payload }]);
  assert.deepEqual(f.invalidations, [{ instance: 'fixture', methods: ['newsletterMetadata'] }]);
  assert.equal(f.cache.has(f.key('fixture', 'newsletterMetadata')), false);
  assert.equal(f.cache.get(f.key('fixture', 'newsletterSubscribers')), 4);
});

test('stale newsletter event cannot publish webhook or invalidate current socket cache', async () => {
  const f = fixture();
  f.cache.set(f.key('fixture', 'newsletterMetadata'), { id });
  f.service.findSettings = async () => { f.service.client = {}; return {}; };
  await f.emit({ 'newsletter-settings.update': { id, update: { name: 'Stale' } } });
  assert.deepEqual(f.hooks, []);
  assert.deepEqual(f.invalidations, []);
  assert.deepEqual(f.cache.get(f.key('fixture', 'newsletterMetadata')), { id });
});

// Synthetic event payloads exercise the actual Evolution forwarding and
// invalidation boundary, not the upstream newsletter stanza decoder or a
// live subscription. No durable newsletter membership interface is mocked.

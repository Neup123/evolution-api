import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const lid = '111@lid';
const group = '120363000000000001@g.us';

async function fixture(groupsIgnore = false) {
  const { isJidGroup } = await import('baileys');
  const hooks: any[] = [], calls: unknown[] = [];
  let receive: (events: any) => Promise<void>;
  const socket = {
    ev: { process: (handler: typeof receive) => { receive = handler; } },
    presenceSubscribe: async (jid: string) => { calls.push(['subscribe', jid]); },
    sendPresenceUpdate: async (...args: unknown[]) => { calls.push(['presence', ...args]); },
  };
  const settings = new Map([['fixture', { groupsIgnore }]]);
  const Service = fixtureClass(path, 'BaileysStartupService', [
    'eventHandler', 'applyOutboundPresence', 'sendPresence',
  ], {
    Events: { PRESENCE_UPDATE: 'presence.update', LABELS_ASSOCIATION: 'labels.association', LABELS_EDIT: 'labels.edit' },
    isJidGroup, BadRequestException: Error,
    delay: async (ms: number) => { calls.push(['delay', ms]); },
  });
  const service = Object.assign(new Service(), {
    client: socket, instance: { authState: {} }, instanceId: 'fixture', endSession: false,
    eventProcessingQueue: Promise.resolve(), configService: { get: () => ({}) },
    findSettings: async () => settings.get('fixture'),
    whatsappNumber: async () => [{ jid: lid, exists: true }],
    sendDataWebhook: (event: string, data: unknown) => { hooks.push({ event, data }); },
    logger: { error: (error: unknown) => { throw error; }, verbose: () => {} },
  });
  service.eventHandler();
  return { service, hooks, calls, settings, emit: async (payload: object) => {
    await receive({ 'presence.update': payload }); await service.eventProcessingQueue;
  } };
}

test('direct LID presence preserves composing, paused and last-seen shapes', async () => {
  const f = await fixture();
  for (const presence of [{ lastKnownPresence: 'composing' }, { lastKnownPresence: 'paused', lastSeen: 1800000000 }]) {
    const payload = { id: lid, presences: { [lid]: presence } };
    await f.emit(payload);
    assert.deepEqual(f.hooks.at(-1), { event: 'presence.update', data: payload });
  }
  assert.equal(f.hooks.length, 2);
});

test('group presence retains participant LIDs separately from direct presence and honors groupsIgnore', async () => {
  const f = await fixture();
  const groupPayload = { id: group, presences: { [lid]: { lastKnownPresence: 'composing' }, '222@lid': { lastKnownPresence: 'paused' } } };
  const directPayload = { id: lid, presences: { [lid]: { lastKnownPresence: 'available' } } };
  await f.emit(groupPayload);
  await f.emit(directPayload);
  assert.deepEqual(f.hooks.map(h => h.data), [groupPayload, directPayload]);
  f.settings.set('fixture', { groupsIgnore: true });
  await f.emit(groupPayload);
  await f.emit(directPayload);
  assert.deepEqual(f.hooks.map(h => h.data), [groupPayload, directPayload, directPayload]);
});

test('presence from replaced socket is ignored even during settings lookup', async () => {
  const f = await fixture();
  f.service.findSettings = async () => { f.service.client = {}; return { groupsIgnore: false }; };
  await f.emit({ id: lid, presences: { [lid]: { lastKnownPresence: 'composing' } } });
  assert.deepEqual(f.hooks, []);
});

test('outbound typing preserves LID recipient and pauses after each bounded segment', async () => {
  const f = await fixture();
  await f.service.applyOutboundPresence(lid, 21000, 'composing');
  assert.deepEqual(f.calls, [
    ['subscribe', lid], ['presence', 'composing', lid], ['delay', 20000], ['presence', 'paused', lid],
    ['subscribe', lid], ['presence', 'composing', lid], ['delay', 1000], ['presence', 'paused', lid],
  ]);
  f.calls.length = 0;
  await f.service.sendPresence({ number: lid, presence: 'recording', delay: 500 });
  assert.deepEqual(f.calls, [['subscribe', lid], ['presence', 'recording', lid], ['delay', 500], ['presence', 'paused', lid]]);
});

// Evolution forwards presence events rather than persisting a presence cache.
// Settings storage above is mocked; native stanza decoding, delivery and
// upstream presence generation have no standalone Evolution interface.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const Events = {
  MESSAGING_HISTORY_STATUS: 'messaging-history.status',
  MESSAGING_HISTORY_SET: 'messaging-history.set',
  LABELS_ASSOCIATION: 'labels.association',
  LABELS_EDIT: 'labels.edit',
};

function fixture() {
  const hooks: any[] = [], imported: any[] = [], storageCalls: any[] = [];
  let receive: (events: any) => Promise<void>;
  const socket = { ev: { process: (handler: typeof receive) => { receive = handler; } } };
  const Service = fixtureClass(path, 'BaileysStartupService', ['eventHandler'], { Events });
  const service = Object.assign(new Service(), {
    client: socket, instance: { authState: {} }, instanceId: 'fixture', endSession: false,
    eventProcessingQueue: Promise.resolve(), findSettings: async () => ({}),
    configService: { get: () => ({}) },
    prismaRepository: { message: {
      createMany: async (args: unknown) => { storageCalls.push(args); return { count: 0 }; },
    } },
    messageHandle: {
      'messaging-history.set': async (payload: unknown) => { imported.push(payload); },
    },
    sendDataWebhook: (event: string, data: unknown) => { hooks.push({ event, data }); },
    logger: { error: (error: unknown) => { throw error; } },
  });
  service.eventHandler();
  return { hooks, imported, storageCalls, service, emit: async (events: object) => {
    await receive(events);
    await service.eventProcessingQueue;
  } };
}

test('bootstrap completion forwards sync type zero and explicit true without importing history', async () => {
  const f = fixture();
  const status = { syncType: 0, status: 'complete', explicit: true };
  await f.emit({ 'messaging-history.status': status });
  assert.deepEqual(f.hooks, [{ event: 'messaging-history.status', data: status }]);
  assert.deepEqual(f.imported, []);
  assert.deepEqual(f.storageCalls, []);
});

test('recent paused and inferred completion preserve false explicit flags', async () => {
  const f = fixture();
  for (const status of ['paused', 'complete']) {
    await f.emit({ 'messaging-history.status': { syncType: 3, status, explicit: false } });
  }
  assert.deepEqual(f.hooks, [
    { event: 'messaging-history.status', data: { syncType: 3, status: 'paused', explicit: false } },
    { event: 'messaging-history.status', data: { syncType: 3, status: 'complete', explicit: false } },
  ]);
  assert.deepEqual(f.imported, []);
  assert.deepEqual(f.storageCalls, []);
});

test('status preceding a later history chunk is forwarded separately from import', async () => {
  const f = fixture();
  const status = { syncType: 3, status: 'complete', explicit: true };
  const chunk = { chats: [], contacts: [], messages: [{ key: { id: 'HISTORY-1' } }], syncType: 3 };
  await f.emit({ 'messaging-history.status': status });
  assert.deepEqual(f.imported, []);
  await f.emit({ 'messaging-history.set': chunk });
  assert.deepEqual(f.hooks, [
    { event: 'messaging-history.status', data: status },
    { event: 'messaging-history.set', data: chunk },
  ]);
  assert.deepEqual(f.imported, [chunk]);
});

test('replaced socket cannot forward a queued history status', async () => {
  const f = fixture();
  f.service.findSettings = async () => { f.service.client = {}; return {}; };
  await f.emit({ 'messaging-history.status': { syncType: 3, status: 'paused', explicit: false } });
  assert.deepEqual(f.hooks, []);
  assert.deepEqual(f.imported, []);
  assert.deepEqual(f.storageCalls, []);
});

// Synthetic socket events exercise the Evolution dispatch boundary with an
// in-memory import stub. They do not prove native sync timing, database writes,
// webhook delivery or history completeness on a connected WhatsApp account.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const Events = {
  MESSAGES_MEDIA_UPDATE: 'messages.media-update',
  LABELS_ASSOCIATION: 'labels.association',
  LABELS_EDIT: 'labels.edit',
};

function fixture() {
  const hooks: any[] = [], storageCalls: unknown[] = [];
  let receive: (events: any) => Promise<void>;
  const socket = { ev: { process: (handler: typeof receive) => { receive = handler; } } };
  const Service = fixtureClass(path, 'BaileysStartupService', ['eventHandler'], { Events });
  const service = Object.assign(new Service(), {
    client: socket, instance: { authState: {} }, instanceId: 'fixture', endSession: false,
    eventProcessingQueue: Promise.resolve(), findSettings: async () => ({}),
    configService: { get: () => ({}) },
    prismaRepository: { message: {
      findMany: async (...args: unknown[]) => { storageCalls.push(args); return []; },
      updateMany: async (...args: unknown[]) => { storageCalls.push(args); return { count: 0 }; },
    } },
    sendDataWebhook: (event: string, data: unknown) => { hooks.push({ event, data }); },
    logger: { error: (error: unknown) => { throw error; } },
  });
  service.eventHandler();
  return { hooks, storageCalls, service, emit: async (events: object) => {
    await receive(events);
    await service.eventProcessingQueue;
  } };
}

test('media update forwards observed LID key and binary payload without a storage write', async () => {
  const f = fixture();
  const payload = [{
    key: { remoteJid: '111@lid', id: 'MEDIA-1', fromMe: false },
    media: { ciphertext: Buffer.from([1, 2, 3]), iv: Buffer.from([4, 5]) },
  }];
  await f.emit({ 'messages.media-update': payload });
  assert.deepEqual(f.hooks, [{ event: 'messages.media-update', data: payload }]);
  assert.deepEqual(f.hooks[0].data[0].media.ciphertext, Buffer.from([1, 2, 3]));
  assert.deepEqual(f.hooks[0].data[0].media.iv, Buffer.from([4, 5]));
  assert.deepEqual(f.storageCalls, []);
});

test('media update forwards error details without inventing media', async () => {
  const f = fixture();
  const error = Object.assign(new Error('synthetic media unavailable'), {
    output: { statusCode: 404 },
  });
  const payload = [{ key: { remoteJid: '111@lid', id: 'MEDIA-2', fromMe: true }, error }];
  await f.emit({ 'messages.media-update': payload });
  assert.equal(f.hooks.length, 1);
  assert.equal(f.hooks[0].data[0].error, error);
  assert.equal(f.hooks[0].data[0].error.output.statusCode, 404);
  assert.equal(f.hooks[0].data[0].media, undefined);
  assert.deepEqual(f.storageCalls, []);
});

test('media update batch preserves keys, ordering and per-item outcomes', async () => {
  const f = fixture();
  const payload = [
    { key: { remoteJid: '120363000000000001@g.us', participant: '111@lid', id: 'A', fromMe: false },
      media: { ciphertext: Buffer.from([9]), iv: Buffer.from([8]) } },
    { key: { remoteJid: '15550001@s.whatsapp.net', id: 'B', fromMe: true },
      error: new Error('synthetic failure') },
  ];
  await f.emit({ 'messages.media-update': payload });
  assert.deepEqual(f.hooks, [{ event: 'messages.media-update', data: payload }]);
  assert.deepEqual(f.hooks[0].data.map((item: any) => item.key.id), ['A', 'B']);
  assert.deepEqual(f.storageCalls, []);
});

test('replaced socket cannot forward a queued media update', async () => {
  const f = fixture();
  f.service.findSettings = async () => { f.service.client = {}; return {}; };
  await f.emit({ 'messages.media-update': [{ key: { remoteJid: '111@lid', id: 'STALE' } }] });
  assert.deepEqual(f.hooks, []);
  assert.deepEqual(f.storageCalls, []);
});

// Synthetic socket events exercise the existing Evolution dispatch boundary.
// They do not test native retry generation, webhook serialization or delivery,
// database persistence, media recovery, or a connected WhatsApp account.

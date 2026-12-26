import assert from 'node:assert/strict';
import { test } from 'node:test';
import Long from 'long';
import { messageArchiveStateFromStatus } from '../src/api/services/message-archive.service';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const lid = '111@lid';
const pn = '15550001@s.whatsapp.net';

async function fixture() {
  const { proto, getContentType, getDevice } = await import('baileys');
  const hooks: any[] = [], chats: any[] = [], messages: any[] = [], mappings: any[] = [], invalidations: any[] = [], updates: any[] = [];
  const pending: Promise<unknown>[] = [];
  let receive: (events: any) => Promise<void>;
  let cached: Set<string> | null = null;
  const Events = { MESSAGING_HISTORY_SET: 'messaging-history.set', CHATS_SET: 'chats.set', MESSAGES_SET: 'messages.set',
    CHATS_UPSERT: 'chats.upsert', CHATS_UPDATE: 'chats.update', LABELS_ASSOCIATION: 'labels.association', LABELS_EDIT: 'labels.edit' };
  const Service = fixtureClass(path, 'BaileysStartupService', [
    'eventHandler', 'messageHandle', 'chatHandle', 'prepareMessage', 'deserializeMessageBuffers',
  ], {
    Events, Long, getContentType, getDevice, statusKind: () => undefined, status: { 3: 'DELIVERY_ACK' },
    messageArchiveStateFromStatus,
    saveOnWhatsappCache: async (rows: unknown, instance: string) => { mappings.push({ rows, instance }); },
    localReadService: { invalidate: async (instance: string, methods: string[]) => { invalidations.push({ instance, methods }); } },
    chatwootImport: { getRepositoryMessagesCache: () => cached, setRepositoryMessagesCache: (_instance: unknown, value: Set<string>) => { cached = value; } },
  });
  const socket = { ev: { process: (handler: typeof receive) => { receive = handler; } } };
  const service = Object.assign(new Service(), {
    client: socket, instance: { name: 'fixture', authState: {} }, instanceId: 'fixture', endSession: false,
    eventProcessingQueue: Promise.resolve(), findSettings: async () => ({}),
    configService: { get: () => ({ ENABLED: false, SAVE_DATA: { HISTORIC: true, CHATS: true } }) },
    prismaRepository: {
      chat: { findMany: async () => chats, createMany: async ({ data }: any) => { chats.push(...data); },
        updateMany: async (value: any) => { updates.push(value); } },
      message: { findMany: async () => messages, createMany: async ({ data }: any) => { messages.push(...data); } },
    },
    contactHandle: { 'contacts.upsert': async () => {} },
    sendDataWebhook: (event: string, data: unknown, ...extra: unknown[]) => { hooks.push({ event, data, extra }); },
    logger: { error: (error: unknown) => { throw error; } },
  });
  // Chat events are dispatched without awaiting their handlers in production.
  // Track the actual returned promises rather than changing the dispatch logic.
  for (const name of ['chats.upsert', 'chats.update']) {
    const original = service.chatHandle[name];
    service.chatHandle[name] = (...args: unknown[]) => {
      const result = original(...args); pending.push(result); return result;
    };
  }
  service.eventHandler();
  async function emit(events: object) {
    await receive(events); await service.eventProcessingQueue;
    await Promise.all(pending.splice(0));
  }
  function message(id = 'HISTORY-1') {
    const value = proto.WebMessageInfo.fromObject({ key: { id, remoteJid: lid, fromMe: false },
      messageTimestamp: 1800000000, message: { conversation: 'Fixture history' } });
    const decoded = proto.WebMessageInfo.decode(proto.WebMessageInfo.encode(value).finish());
    // Alternate JID is socket metadata; do not assume the wire codec retains it.
    return { ...decoded, key: { ...decoded.key, remoteJidAlt: pn } };
  }
  return { emit, message, hooks, chats, messages, mappings, invalidations, updates, service };
}

test('history set retains LID chat and alternate PN in persisted message and webhook', async () => {
  const f = await fixture();
  await f.emit({ 'messaging-history.set': { chats: [{ id: lid, name: 'Fixture' }], contacts: [],
    messages: [f.message()], isLatest: true, progress: 100, lidPnMappings: [{ lid, pn }] } });
  assert.equal(f.chats[0].remoteJid, lid);
  assert.equal(f.messages[0].remoteJid, lid);
  assert.equal(f.messages[0].remoteJidAlt, pn);
  assert.equal(f.messages[0].archiveOrigin, 'HISTORY_SYNC');
  assert.equal(f.messages[0].messageTimestamp, 1800000000);
  assert.equal(f.hooks.find(h => h.event === 'messages.set').data[0].key.remoteJidAlt, pn);
  assert.deepEqual(f.mappings, [{ instance: 'fixture', rows: [{ remoteJid: pn, remoteJidAlt: lid, lid, exists: true }] }]);
  assert.equal(f.invalidations[0].instance, 'fixture');
});

test('history replay and duplicate IDs do not duplicate archived rows', async () => {
  const f = await fixture();
  const payload = { chats: [{ id: lid }], contacts: [], messages: [f.message(), f.message()] };
  await f.emit({ 'messaging-history.set': payload });
  await f.emit({ 'messaging-history.set': payload });
  assert.equal(f.chats.length, 1);
  assert.equal(f.messages.length, 1);
});

test('chat upsert and update retain native LID and instance scope', async () => {
  const f = await fixture();
  await f.emit({ 'chats.upsert': [{ id: lid, name: 'Fixture', unreadCount: 2 }] });
  await f.emit({ 'chats.update': [{ id: lid, name: 'Fixture', unreadCount: 0 }] });
  assert.deepEqual(f.chats, [{ remoteJid: lid, instanceId: 'fixture', name: 'Fixture', unreadMessages: 2 }]);
  assert.deepEqual(f.updates, [{ where: { instanceId: 'fixture', remoteJid: lid, name: 'Fixture' }, data: { remoteJid: lid } }]);
  assert.deepEqual(f.hooks.find(h => h.event === 'chats.update').data, [{ remoteJid: lid, instanceId: 'fixture' }]);
});

test('replaced socket cannot import history or upsert chats', async () => {
  const f = await fixture();
  f.service.client = {};
  await f.emit({ 'messaging-history.set': { chats: [{ id: lid }], contacts: [], messages: [f.message()] },
    'chats.upsert': [{ id: lid }] });
  assert.equal(f.chats.length + f.messages.length + f.hooks.length, 0);
});

// Evolution consumes history events; upstream history download, decryption and
// native event generation have no standalone Evolution interface. This fixture
// injects synthetic event payloads and in-memory repositories, not a live socket.

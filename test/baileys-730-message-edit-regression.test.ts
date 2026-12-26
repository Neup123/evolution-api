import assert from 'node:assert/strict';
import { test } from 'node:test';
import Long from 'long';
import { isArchivedMessageDeleted, messageUpdateIdentity } from '../src/api/services/message-archive.service';
import { inboundEventReplayKey, RecentInboundReplayGuard } from '../src/utils/inbound-replay-guard';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const key = { id: 'EDIT-1', remoteJid: '111@lid', fromMe: true };
const Events = {
  MESSAGES_EDITED: 'messages.edited',
  MESSAGES_UPDATE: 'messages.update',
  LABELS_ASSOCIATION: 'labels.association',
  LABELS_EDIT: 'labels.edit',
};

async function fixture() {
  const { proto, getContentType, getDevice } = await import('baileys');
  const hooks: any[] = [], writes: any[] = [], updates: any[] = [], warnings: string[] = [];
  const row: any = {
    id: 'row-1', instanceId: 'fixture', key: { ...key }, status: 'SERVER_ACK',
    messageTimestamp: 1800000000, message: { conversation: 'Original', messageContextInfo: { deviceListMetadataVersion: 2 } },
  };
  let receive: (events: any) => Promise<void>;
  const socket = { ev: { process: (handler: typeof receive) => { receive = handler; } } };
  const Service = fixtureClass(path, 'BaileysStartupService', [
    'eventHandler', 'messageHandle', 'prepareMessage', 'deserializeMessageBuffers',
  ], {
    Events, proto, getContentType, getDevice, Long, isArchivedMessageDeleted, messageUpdateIdentity,
    inboundEventReplayKey, statusKind: () => undefined, status: { 3: 'DELIVERY_ACK' },
  });
  const service = Object.assign(new Service(), {
    client: socket, instance: { authState: {} }, instanceId: 'fixture', endSession: false,
    eventProcessingQueue: Promise.resolve(), findSettings: async () => ({}), inboundReplay: new RecentInboundReplayGuard(),
    configService: { get: () => ({ ENABLED: false, SAVE_DATA: { HISTORIC: true, MESSAGE_UPDATE: true } }) },
    baileysCache: { get: async () => undefined },
    getMessage: async (observed: any) => observed.id === key.id && observed.remoteJid === key.remoteJid ? row : undefined,
    prismaRepository: {
      message: { update: async ({ where, data }: any) => {
        assert.equal(where.id, row.id);
        writes.push(data);
        Object.assign(row, data);
      } },
      messageUpdate: { upsert: async (value: any) => { updates.push(value); } },
      chat: { findFirst: async () => undefined },
    },
    sendDataWebhook: async (event: string, data: unknown) => { hooks.push({ event, data }); },
    logger: { verbose: () => {}, warn: (message: string) => { warnings.push(message); }, error: (error: unknown) => { throw error; } },
  });
  service.eventHandler();
  const edit = (text: string, timestamp = 1800000001) => ({
    key: { ...key }, update: { message: { editedMessage: { message: { conversation: text } } }, messageTimestamp: timestamp },
  });
  return { row, writes, updates, hooks, warnings, service, edit, proto, emit: async (items: unknown[]) => {
    await receive({ 'messages.update': items });
    await service.eventProcessingQueue;
  } };
}

test('edit persists new content and retains the original timestamp and message context', async () => {
  const f = await fixture();
  await f.emit([f.edit('Edited once')]);
  assert.equal(f.writes.length, 1);
  assert.equal(f.row.message.conversation, 'Edited once');
  assert.deepEqual(f.row.message.messageContextInfo, { deviceListMetadataVersion: 2 });
  assert.equal(f.row.messageTimestamp, 1800000000);
  assert.equal(f.row.status, 'EDITED');
  assert.equal(f.updates.length, 1);
  assert.equal(f.updates[0].where.instanceId_updateIdentity.instanceId, 'fixture');
  assert.deepEqual(f.hooks.map(h => h.event), ['messages.edited', 'messages.update']);
  assert.deepEqual(f.hooks[0].data.key, key);
  assert.equal(f.hooks[0].data.type, f.proto.Message.ProtocolMessage.Type.MESSAGE_EDIT);
  assert.equal(f.hooks[0].data.editedMessage.conversation, 'Edited once');
  assert.equal(f.hooks[0].data.timestampMs, 1800000001000);
  assert.deepEqual(f.warnings, []);
});

test('exact replay is suppressed while a later different edit is persisted', async () => {
  const f = await fixture();
  const first = f.edit('First');
  await f.emit([first, first]);
  await f.emit([f.edit('Second', 1800000002)]);
  assert.equal(f.writes.length, 2);
  assert.equal(f.updates.length, 2);
  assert.equal(f.row.message.conversation, 'Second');
  assert.deepEqual(f.hooks.map(h => h.event), ['messages.edited', 'messages.update', 'messages.edited', 'messages.update']);
  assert.deepEqual(f.warnings, []);
});

test('an edit cannot restore an already deleted archived message', async () => {
  const f = await fixture();
  f.row.status = 'DELETED';
  await f.emit([f.edit('Must not restore')]);
  assert.equal(f.row.status, 'DELETED');
  assert.equal(f.row.message.conversation, 'Original');
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.updates, []);
  assert.deepEqual(f.hooks, []);
});

test('a replaced socket cannot persist or forward a queued edit', async () => {
  const f = await fixture();
  f.service.findSettings = async () => { f.service.client = {}; return {}; };
  await f.emit([f.edit('Stale')]);
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.updates, []);
  assert.deepEqual(f.hooks, []);
  assert.equal(f.row.message.conversation, 'Original');
});

// Synthetic socket updates exercise the existing message handler, archive writes
// and Baileys content inspection with in-memory storage. They do not prove native
// event generation, database concurrency, webhook delivery or live device state.

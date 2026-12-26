import assert from 'node:assert/strict';
import { test } from 'node:test';
import { status } from '../src/utils/renderStatus';
import { inboundEventReplayKey, RecentInboundReplayGuard } from '../src/utils/inbound-replay-guard';
import { selectArchivedMessage, hydrateArchivedMessageSecret } from '../src/api/services/message-key.service';
import { acknowledgementTimestamps, alternateJid, messageUpdateIdentity, messageArchiveStateFromStatus, mergeMessageArchiveState, isArchivedMessageDeleted } from '../src/api/services/message-archive.service';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const lid = '111@lid';
const pn = '15550001@s.whatsapp.net';
const key = { id: 'FIXTURE', remoteJid: lid, fromMe: true };

async function fixture() {
  const { proto } = await import('baileys');
  const row: any = { id: 'row', instanceId: 'fixture', waMessageId: key.id, key: { ...key, remoteJidAlt: pn },
    remoteJid: lid, remoteJidAlt: pn, status: 'SERVER_ACK', archiveState: 'SERVER_ACCEPTED', messageTimestamp: 1800000000 };
  const writes: any[] = [], hooks: any[] = [], mappings: any[] = [], warnings: string[] = [];
  const updates = new Map<string, any>();
  let receive: (events: any) => Promise<void>;
  const socket = { ev: { process: (handler: typeof receive) => { receive = handler; } } };
  const Service = fixtureClass(path, 'BaileysStartupService', ['eventHandler', 'messageHandle', 'getMessage'], {
    Events: { MESSAGES_UPDATE: 'messages.update', MESSAGES_DELETE: 'messages.delete',
      LABELS_ASSOCIATION: 'labels.association', LABELS_EDIT: 'labels.edit' },
    proto, status, inboundEventReplayKey, selectArchivedMessage, hydrateArchivedMessageSecret, isArchivedMessageDeleted,
    acknowledgementTimestamps, alternateJid, messageUpdateIdentity, messageArchiveStateFromStatus, mergeMessageArchiveState,
    statusKind: () => undefined,
    saveOnWhatsappCache: async (data: unknown, instanceId: string) => { mappings.push({ data, instanceId }); },
  });
  const service = Object.assign(new Service(), {
    client: socket, instance: { authState: {} }, instanceId: 'fixture', endSession: false,
    eventProcessingQueue: Promise.resolve(), findSettings: async () => ({}), inboundReplay: new RecentInboundReplayGuard(),
    configService: { get: () => ({ PROVIDER: 'postgresql', ENABLED: false, SAVE_DATA: { HISTORIC: true, MESSAGE_UPDATE: true } }) },
    baileysCache: { get: async () => undefined },
    prismaRepository: {
      message: { findMany: async () => [row], update: async ({ where, data }: any) => {
        assert.equal(where.id, row.id); writes.push(data); Object.assign(row, data);
      }, updateMany: async ({ where, data }: any) => {
        assert.equal(where.id, row.id); writes.push(data); Object.assign(row, data); return { count: 1 };
      } },
      messageUpdate: { upsert: async ({ where, create }: any) => { updates.set(where.instanceId_updateIdentity.updateIdentity, create); } },
      chat: { findFirst: async () => undefined },
      contact: { create: async () => assert.fail('unexpected contact creation'), upsert: async () => assert.fail('unexpected contact upsert') },
    },
    sendDataWebhook: async (event: string, data: unknown) => { hooks.push({ event, data }); },
    logger: { verbose: () => {}, warn: (message: string) => { warnings.push(message); }, error: (error: unknown) => { throw error; } },
  });
  service.eventHandler();
  return { row, writes, hooks, mappings, updates, warnings, proto, emit: async (items: unknown[]) => {
    await receive({ 'messages.update': items }); await service.eventProcessingQueue;
  } };
}

test('PN and LID delivery updates resolve one archived message and one update identity', async () => {
  const f = await fixture();
  const status = f.proto.WebMessageInfo.Status.DELIVERY_ACK;
  await f.emit([{ key: { ...key, remoteJid: pn }, update: { status } }, { key, update: { status } }]);
  assert.equal(f.writes.length, 1);
  assert.equal(f.updates.size, 1);
  assert.equal(f.hooks.length, 1);
  assert.equal(f.hooks[0].data.remoteJid, lid);
  assert.equal(f.hooks[0].data.messageId, f.row.id);
  assert.equal(f.row.archiveState, 'DELIVERED');
  assert.deepEqual(f.mappings, [{ instanceId: 'fixture', data: [{ remoteJid: pn, remoteJidAlt: lid, lid, exists: true }] }]);
  assert.deepEqual(f.warnings, []);
});

test('read state survives a delayed delivery update addressed through alternate PN', async () => {
  const f = await fixture();
  await f.emit([{ key, update: { status: f.proto.WebMessageInfo.Status.READ } }]);
  const readAt = f.row.readAt;
  await f.emit([{ key: { ...key, remoteJid: pn }, update: { status: f.proto.WebMessageInfo.Status.DELIVERY_ACK } }]);
  assert.equal(f.row.archiveState, 'READ');
  assert.equal(f.row.status, 'READ');
  assert.equal(f.row.readAt, readAt);
  assert.equal(f.hooks.length, 2);
});

test('unknown LID cannot redirect update using caller-supplied alternate or create contact', async () => {
  const f = await fixture();
  await f.emit([{ key: { ...key, remoteJid: '222@lid', remoteJidAlt: pn }, update: { status: f.proto.WebMessageInfo.Status.READ } }]);
  assert.equal(f.writes.length, 0);
  assert.equal(f.updates.size, 0);
  assert.equal(f.hooks.length, 0);
  assert.equal(f.mappings.length, 0);
  assert.deepEqual(f.warnings, ['Original message not found for update; skipping']);
});

test('delete through PN alias remains terminal when late LID status arrives', async () => {
  const f = await fixture();
  await f.emit([{ key: { ...key, remoteJid: pn }, update: { message: null } }]);
  await f.emit([{ key, update: { status: f.proto.WebMessageInfo.Status.READ } }]);
  assert.equal(f.row.status, 'DELETED');
  assert.equal(f.row.key.deleted, true);
  assert.equal(f.row.key.remoteJid, lid);
  assert.equal(f.writes.length, 1);
  assert.equal(f.hooks.length, 1);
  assert.equal(f.hooks[0].event, 'messages.delete');
});

// Tests exercise actual messages.update dispatch and archive status handling,
// with synthetic socket events and storage. Native receipt decoding and a
// unified durable Contact alias merge are not exercised by this interface.

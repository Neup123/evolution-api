import assert from 'node:assert/strict';
import { test } from 'node:test';
import { revokeArchiveLookup } from '../src/api/services/message-key.service';
import { inboundReplayKey, RecentInboundReplayGuard } from '../src/utils/inbound-replay-guard';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const group = '120363000000000001@g.us';
const author = '111@lid';
const admin = '222@lid';
const Events = { LABELS_ASSOCIATION: 'labels.association', LABELS_EDIT: 'labels.edit' };

async function fixture() {
  const { proto } = await import('baileys');
  const lookups: any[] = [], updates: any[] = [], cacheWrites: any[] = [], hooks: any[] = [], warnings: string[] = [];
  const stored = { key: { id: 'TARGET', remoteJid: group, participant: author, fromMe: false } };
  let receive: (events: any) => Promise<void>;
  const socket = { ev: { process: (handler: typeof receive) => { receive = handler; } } };
  const Service = fixtureClass(path, 'BaileysStartupService', ['eventHandler', 'messageHandle'], {
    Events, proto, inboundReplayKey, revokeArchiveLookup,
  });
  const service = Object.assign(new Service(), {
    client: socket, instance: { authState: {} }, instanceId: 'fixture', endSession: false,
    eventProcessingQueue: Promise.resolve(), findSettings: async () => ({}), inboundReplay: new RecentInboundReplayGuard(),
    configService: { get: () => ({}) },
    getMessage: async (lookup: any, raw: boolean) => {
      lookups.push({ lookup, raw });
      return lookup.id === 'TARGET' && lookup.remoteJid === group && lookup.participant === author ? stored : undefined;
    },
    baileysCache: { set: async (...args: unknown[]) => { cacheWrites.push(args); } },
    sendDataWebhook: (event: string, data: unknown) => { hooks.push({ event, data }); },
    logger: { warn: (message: string) => { warnings.push(message); }, error: (error: unknown) => { throw error; } },
  });
  service.messageHandle['messages.update'] = async (items: unknown, settings: unknown) => {
    updates.push({ items, settings });
  };
  service.eventHandler();
  return { proto, stored, lookups, updates, cacheWrites, hooks, warnings, service,
    emit: async (message: object) => {
      await receive({ 'messages.upsert': { messages: [message], type: 'notify' } });
      await service.eventProcessingQueue;
    } };
}

test('group admin revoke resolves the target author before routing deletion', async () => {
  const f = await fixture();
  const outer = { id: 'REVOKE-1', remoteJid: group, participant: admin, fromMe: false };
  const protocol = { type: f.proto.Message.ProtocolMessage.Type.REVOKE,
    key: { id: 'TARGET', remoteJid: group, participant: author, fromMe: false } };
  await f.emit({ key: outer, message: { protocolMessage: protocol }, messageTimestamp: 1800000000 });
  assert.deepEqual(f.lookups, [{ lookup: { id: 'TARGET', remoteJid: group, participant: author }, raw: true }]);
  assert.deepEqual(f.updates, [{ items: [{ key: f.stored.key, update: { message: null, key: outer }, protocol }], settings: {} }]);
  assert.deepEqual(f.cacheWrites, []);
  assert.deepEqual(f.hooks, []);
  assert.deepEqual(f.warnings, []);
});

test('cross-group revoke target is rejected without archive lookup or deletion', async () => {
  const f = await fixture();
  const outer = { id: 'REVOKE-2', remoteJid: group, participant: admin, fromMe: false };
  const protocol = { type: f.proto.Message.ProtocolMessage.Type.REVOKE,
    key: { id: 'TARGET', remoteJid: '120363000000000002@g.us', participant: author } };
  await f.emit({ key: outer, message: { protocolMessage: protocol }, messageTimestamp: 1800000000 });
  assert.deepEqual(f.lookups, []);
  assert.deepEqual(f.updates, []);
  assert.deepEqual(f.cacheWrites, []);
  assert.deepEqual(f.warnings, []);
});

test('protocol edit maps the envelope to its target and converts milliseconds to seconds', async () => {
  const f = await fixture();
  const outer = { id: 'EDIT-ENVELOPE', remoteJid: group, participant: author, fromMe: false };
  const protocol = { type: f.proto.Message.ProtocolMessage.Type.MESSAGE_EDIT,
    key: { id: 'TARGET', remoteJid: group, participant: author }, editedMessage: { conversation: 'Changed' },
    timestampMs: 1800000002345 };
  await f.emit({ key: outer, message: { protocolMessage: protocol }, messageTimestamp: 1800000000 });
  assert.deepEqual(f.cacheWrites, [['protocol_fixture_EDIT-ENVELOPE', 'TARGET', 86400]]);
  assert.deepEqual(f.updates, [{ items: [{
    key: { ...outer, id: 'TARGET' },
    update: { message: { editedMessage: { message: protocol.editedMessage } }, messageTimestamp: 1800000002 },
    protocol,
  }], settings: {} }]);
  assert.deepEqual(f.lookups, []);
  assert.deepEqual(f.warnings, []);
});

test('replaced socket cannot route a queued protocol revoke', async () => {
  const f = await fixture();
  f.service.findSettings = async () => { f.service.client = {}; return {}; };
  await f.emit({ key: { id: 'STALE', remoteJid: group, participant: admin, fromMe: false },
    message: { protocolMessage: { type: f.proto.Message.ProtocolMessage.Type.REVOKE,
      key: { id: 'TARGET', remoteJid: group, participant: author } } } });
  assert.deepEqual(f.lookups, []);
  assert.deepEqual(f.updates, []);
  assert.deepEqual(f.cacheWrites, []);
  assert.deepEqual(f.hooks, []);
});

// Synthetic socket envelopes exercise the existing protocol-routing handler and
// archive lookup using mocked storage and update handling. They do not prove
// native stanza decoding, database writes, webhook delivery or live device state.

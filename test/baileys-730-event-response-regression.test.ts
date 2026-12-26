import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isArchivedMessageDeleted, messageUpdateIdentity } from '../src/api/services/message-archive.service';
import { inboundEventReplayKey, RecentInboundReplayGuard } from '../src/utils/inbound-replay-guard';
import { mergeNewsletterAckKey } from '../src/utils/newsletter-send';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const group = '120363000000000001@g.us';
const key = { id: 'EVENT-1', remoteJid: group, fromMe: true };
const Events = {
  MESSAGES_UPDATE: 'messages.update',
  LABELS_ASSOCIATION: 'labels.association',
  LABELS_EDIT: 'labels.edit',
};

async function fixture() {
  const { proto } = await import('baileys');
  const hooks: any[] = [], upserts: any[] = [], lookups: any[] = [], warnings: string[] = [];
  const row: any = { id: 'row-1', instanceId: 'fixture', key: { ...key }, status: 'SERVER_ACK',
    messageTimestamp: 1800000000, message: { eventMessage: { name: 'Synthetic event' } } };
  let receive: (events: any) => Promise<void>;
  const socket = { ev: { process: (handler: typeof receive) => { receive = handler; } } };
  const Service = fixtureClass(path, 'BaileysStartupService', ['eventHandler', 'messageHandle'], {
    Events, isArchivedMessageDeleted, messageUpdateIdentity, inboundEventReplayKey, mergeNewsletterAckKey,
    statusKind: () => undefined, status: { 3: 'DELIVERY_ACK' },
  });
  const service = Object.assign(new Service(), {
    client: socket, instance: { authState: {} }, instanceId: 'fixture', endSession: false,
    eventProcessingQueue: Promise.resolve(), findSettings: async () => ({}), inboundReplay: new RecentInboundReplayGuard(),
    configService: { get: () => ({ ENABLED: false, SAVE_DATA: { HISTORIC: true, MESSAGE_UPDATE: true } }) },
    baileysCache: { get: async () => undefined },
    getMessage: async (observed: any) => {
      lookups.push(observed);
      return observed.id === key.id && observed.remoteJid === key.remoteJid ? row : undefined;
    },
    prismaRepository: {
      messageUpdate: { upsert: async (value: any) => { upserts.push(value); } },
      chat: { findFirst: async () => undefined },
    },
    sendDataWebhook: async (event: string, data: unknown) => { hooks.push({ event, data }); },
    logger: { verbose: () => {}, warn: (message: string) => { warnings.push(message); }, error: (error: unknown) => { throw error; } },
  });
  service.eventHandler();
  const response = (choice: number, id = 'RESPONSE-1') => ({
    eventResponseMessageKey: { id, remoteJid: group, participant: '111@lid', fromMe: false },
    timestampMs: 1800000001000, response: { response: choice },
  });
  return { proto, row, hooks, upserts, lookups, warnings, service, response, emit: async (items: unknown[]) => {
    await receive({ 'messages.update': items });
    await service.eventProcessingQueue;
  } };
}

test('event response forwards the responder and answer while storing the update identity', async () => {
  const f = await fixture();
  const reply = f.response(f.proto.Message.EventResponseMessage.EventResponseType.GOING);
  await f.emit([{ key, update: { eventResponses: [reply] } }]);
  assert.equal(f.hooks.length, 1);
  assert.equal(f.hooks[0].event, 'messages.update');
  assert.equal(f.hooks[0].data.remoteJid, group);
  assert.equal(f.hooks[0].data.keyId, key.id);
  assert.deepEqual(f.hooks[0].data.eventResponses, [reply]);
  assert.equal(f.upserts.length, 1);
  assert.equal(f.upserts[0].where.instanceId_updateIdentity.instanceId, 'fixture');
  assert.equal(f.upserts[0].create.messageId, 'row-1');
  assert.equal('eventResponses' in f.upserts[0].create, false);
  assert.equal(f.row.message.eventMessage.name, 'Synthetic event');
  assert.deepEqual(f.warnings, []);
});

test('exact response replay is suppressed but a changed answer gets a distinct update identity', async () => {
  const f = await fixture();
  const first = { key, update: { eventResponses: [f.response(f.proto.Message.EventResponseMessage.EventResponseType.GOING)] } };
  const changed = { key, update: { eventResponses: [f.response(f.proto.Message.EventResponseMessage.EventResponseType.NOT_GOING)] } };
  await f.emit([first, first, changed]);
  assert.equal(f.hooks.length, 2);
  assert.equal(f.upserts.length, 2);
  assert.notEqual(f.upserts[0].create.updateIdentity, f.upserts[1].create.updateIdentity);
  assert.deepEqual(f.warnings, []);
});

test('unknown parent does not store or forward an event response', async () => {
  const f = await fixture();
  await f.emit([{ key: { ...key, id: 'UNKNOWN' }, update: { eventResponses: [f.response(1)] } }]);
  assert.deepEqual(f.hooks, []);
  assert.deepEqual(f.upserts, []);
  assert.deepEqual(f.warnings, ['Original message not found for update; skipping']);
});

test('replaced socket cannot process a queued event response', async () => {
  const f = await fixture();
  f.service.findSettings = async () => { f.service.client = {}; return {}; };
  await f.emit([{ key, update: { eventResponses: [f.response(1)] } }]);
  assert.deepEqual(f.lookups, []);
  assert.deepEqual(f.upserts, []);
  assert.deepEqual(f.hooks, []);
});

// Synthetic socket updates exercise Evolution's event dispatch, archive lookup,
// replay guard and webhook projection with in-memory storage. They do not prove
// native event processing, persistent response aggregation or webhook delivery.

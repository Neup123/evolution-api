import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import { directReceiptEvidence, isArchivedMessageDeleted } from '../src/api/services/message-archive.service';
import { hydrateArchivedMessageSecret, selectArchivedMessage } from '../src/api/services/message-key.service';
import { getBaileysNamedBodySchema, mapBaileysNamedBodyToArgs } from '../src/api/integrations/channel/whatsapp/baileys.metadata';
import { isBaileysApiMethod } from '../src/api/integrations/channel/whatsapp/baileys.methods';
import { isGatedApiTransport } from '../src/utils/native-send-gate';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const lid = '111@lid';
const pn = '15550001@s.whatsapp.net';
const key = { id: 'FIXTURE', remoteJid: lid, fromMe: true };
const timestamp = 1800000000;

function fixture() {
  const row: any = { id: 'fixture-row', instanceId: 'fixture', waMessageId: key.id,
    key: { ...key, remoteJidAlt: pn }, archiveState: 'SERVER_ACCEPTED', status: 'SERVER_ACK',
    messageTimestamp: timestamp, message: { conversation: 'Synthetic retry content' } };
  const writes: any[] = [], hooks: any[] = [], requests: any[] = [];
  let receive: (events: any) => Promise<void>;
  const socket = {
    ev: { process: (handler: typeof receive) => { receive = handler; } },
    async sendRetryRequest(...args: unknown[]) { requests.push(args); },
  };
  const Service = fixtureClass(path, 'BaileysStartupService', [
    'eventHandler', 'persistDirectReceipt', 'getMessage', 'baileysInvoke',
    'deserializeBaileysApiValue', 'serializeBaileysApiValue',
  ], {
    Events: { MESSAGE_RECEIPT_UPDATE: 'message-receipt.update', LABELS_ASSOCIATION: 'labels.association', LABELS_EDIT: 'labels.edit' },
    directReceiptEvidence, isArchivedMessageDeleted, hydrateArchivedMessageSecret, selectArchivedMessage,
    isBaileysApiMethod, isGatedApiTransport, BadRequestException: Error,
  });
  const service = Object.assign(new Service(), {
    client: socket, instance: { authState: {} }, instanceId: 'fixture', endSession: false,
    eventProcessingQueue: Promise.resolve(), findSettings: async () => ({}),
    configService: { get: () => ({ PROVIDER: 'postgresql', SAVE_DATA: { MESSAGE_UPDATE: true } }) },
    prismaRepository: { message: {
      findMany: async () => [row],
      updateMany: async (value: any) => { writes.push(value); Object.assign(row, value.data); return { count: 1 }; },
    } },
    sendDataWebhook: (event: string, data: unknown) => { hooks.push({ event, data }); },
    logger: { error: (error: unknown) => { throw error; }, warn: () => {} },
  });
  service.eventHandler();
  return { row, writes, hooks, requests, service, emit: async (events: object) => {
    await receive(events); await service.eventProcessingQueue;
  } };
}

test('direct LID receipt preserves webhook identity and persists read evidence', async () => {
  const f = fixture();
  const event = { key, receipt: { userJid: lid, receiptTimestamp: timestamp + 1, readTimestamp: timestamp + 2 } };
  await f.emit({ 'message-receipt.update': [event] });
  assert.deepEqual(f.hooks, [{ event: 'message-receipt.update', data: [event] }]);
  assert.equal(f.writes[0].where.instanceId, 'fixture');
  assert.equal(f.row.archiveState, 'READ');
  assert.equal(f.row.readAt.getTime(), (timestamp + 2) * 1000);
  assert.equal(f.row.key.remoteJidAlt, pn);
});

test('group receipt remains webhook-only and late delivery cannot downgrade direct read', async () => {
  const f = fixture();
  await f.emit({ 'message-receipt.update': [{ key, receipt: { readTimestamp: timestamp + 3 } }] });
  await f.emit({ 'message-receipt.update': [
    { key: { ...key, remoteJid: '120363000000000001@g.us' }, receipt: { readTimestamp: timestamp + 4 } },
    { key, receipt: { receiptTimestamp: timestamp + 1 } },
  ] });
  assert.equal(f.hooks.length, 2);
  assert.equal(f.writes.length, 2);
  assert.equal(f.row.archiveState, 'READ');
});

test('retry archive lookup accepts observed PN alias but rejects unrelated or deleted content', async () => {
  const f = fixture();
  assert.deepEqual(await f.service.getMessage({ ...key, remoteJid: pn }, false, true), f.row.message);
  assert.equal(await f.service.getMessage({ ...key, remoteJid: '999@lid' }, false, true), undefined);
  assert.equal(await f.service.getMessage({ id: key.id }, false, true), undefined);
  f.row.status = 'DELETED';
  assert.equal(await f.service.getMessage(key, false, true), undefined);
});

test('named retry request preserves device LID and binary payload through production adapter', async () => {
  const f = fixture();
  const body = { node: { tag: 'message', attrs: { id: key.id, from: '111:2@lid' }, content: { $base64: 'AQID' } }, forceIncludeKeys: false };
  assert.equal(validate(body, getBaileysNamedBodySchema('sendRetryRequest')).valid, true);
  assert.deepEqual(await f.service.baileysInvoke('sendRetryRequest', mapBaileysNamedBodyToArgs('sendRetryRequest', body)), { method: 'sendRetryRequest', result: null });
  assert.deepEqual(f.requests, [[{ ...body.node, content: Buffer.from([1, 2, 3]) }, false, undefined, undefined]]);
});

// The socket owns retry stanza construction, device selection and retransmission.
// Evolution exposes request forwarding and archive lookup, not a standalone
// native retry scheduler. This fixture verifies those boundaries, not delivery.

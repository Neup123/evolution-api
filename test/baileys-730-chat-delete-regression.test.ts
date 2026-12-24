import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const Events = {
  CHATS_DELETE: 'chats.delete',
  LABELS_ASSOCIATION: 'labels.association',
  LABELS_EDIT: 'labels.edit',
};

function fixture() {
  const rows = [
    { instanceId: 'fixture', remoteJid: '111@lid' },
    { instanceId: 'fixture', remoteJid: '15550001@s.whatsapp.net' },
    { instanceId: 'other', remoteJid: '111@lid' },
  ];
  const deletes: any[] = [], hooks: any[] = [], pending: Promise<unknown>[] = [];
  let receive: (events: any) => Promise<void>;
  const socket = { ev: { process: (handler: typeof receive) => { receive = handler; } } };
  const Service = fixtureClass(path, 'BaileysStartupService', ['eventHandler', 'chatHandle'], { Events });
  const service = Object.assign(new Service(), {
    client: socket, instance: { authState: {} }, instanceId: 'fixture', endSession: false,
    eventProcessingQueue: Promise.resolve(), findSettings: async () => ({}),
    configService: { get: () => ({}) },
    prismaRepository: { chat: { deleteMany: ({ where }: any) => {
      deletes.push(where);
      const operation = Promise.resolve().then(() => {
        for (let i = rows.length - 1; i >= 0; i--) {
          if (rows[i].instanceId === where.instanceId && rows[i].remoteJid === where.remoteJid) rows.splice(i, 1);
        }
      });
      pending.push(operation);
      return operation;
    } } },
    sendDataWebhook: (event: string, data: unknown) => { hooks.push({ event, data }); },
    logger: { error: (error: unknown) => { throw error; } },
  });
  service.eventHandler();
  return { rows, deletes, hooks, service, emit: async (events: object) => {
    await receive(events);
    await service.eventProcessingQueue;
    await Promise.all(pending.splice(0));
  } };
}

test('chat deletion removes the observed LID only in the current instance', async () => {
  const f = fixture();
  await f.emit({ 'chats.delete': ['111@lid'] });
  assert.deepEqual(f.deletes, [{ instanceId: 'fixture', remoteJid: '111@lid' }]);
  assert.deepEqual(f.rows, [
    { instanceId: 'fixture', remoteJid: '15550001@s.whatsapp.net' },
    { instanceId: 'other', remoteJid: '111@lid' },
  ]);
  assert.deepEqual(f.hooks, [{ event: 'chats.delete', data: ['111@lid'] }]);
});

test('batch deletion preserves each native JID and webhook order', async () => {
  const f = fixture();
  const ids = ['15550001@s.whatsapp.net', '111@lid'];
  await f.emit({ 'chats.delete': ids });
  assert.deepEqual(f.deletes, ids.map(remoteJid => ({ instanceId: 'fixture', remoteJid })));
  assert.deepEqual(f.rows, [{ instanceId: 'other', remoteJid: '111@lid' }]);
  assert.deepEqual(f.hooks, [{ event: 'chats.delete', data: ids }]);
});

test('an empty deletion batch makes no storage calls and preserves its webhook payload', async () => {
  const f = fixture();
  await f.emit({ 'chats.delete': [] });
  assert.deepEqual(f.deletes, []);
  assert.equal(f.rows.length, 3);
  assert.deepEqual(f.hooks, [{ event: 'chats.delete', data: [] }]);
});

test('a replaced socket cannot delete chats or forward its queued event', async () => {
  const f = fixture();
  f.service.findSettings = async () => { f.service.client = {}; return {}; };
  await f.emit({ 'chats.delete': ['111@lid'] });
  assert.deepEqual(f.deletes, []);
  assert.deepEqual(f.hooks, []);
  assert.equal(f.rows.length, 3);
});

// Synthetic events exercise Evolution's existing event dispatch and chat delete
// handler with in-memory storage and a mocked socket. They do not prove native
// event generation, database transaction behavior, delivery or live device behavior.

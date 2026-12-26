import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const lid = '111@lid';
const pn = '15550001@s.whatsapp.net';
const Events = { LABELS_EDIT: 'labels.edit', LABELS_ASSOCIATION: 'labels.association' };

function fixture() {
  const labels = new Map<string, any>();
  const hooks: any[] = [], sql: any[] = [], writes: any[] = [];
  const pending: Promise<unknown>[] = [];
  let receive: (events: any) => Promise<void>;
  const socket = { ev: { process: (handler: typeof receive) => { receive = handler; } } };
  const Service = fixtureClass(path, 'BaileysStartupService', [
    'eventHandler', 'labelHandle', 'addLabel', 'removeLabel',
  ], { Events, cuid: () => 'synthetic-chat-id' });
  const service = Object.assign(new Service(), {
    client: socket, instance: { name: 'fixture', authState: {} }, instanceId: 'fixture', endSession: false,
    eventProcessingQueue: Promise.resolve(), findSettings: async () => ({}),
    configService: { get: () => ({ PROVIDER: 'postgresql', SAVE_DATA: { LABELS: true, CHATS: true } }) },
    prismaRepository: {
      label: {
        findMany: async ({ where }: any) => [...labels.values()].filter(row => row.instanceId === where.instanceId),
        upsert: async ({ where, create, update }: any) => {
          const identity = where.labelId_instanceId;
          const key = JSON.stringify([identity.instanceId, identity.labelId]);
          labels.set(key, labels.has(key) ? { ...labels.get(key), ...update } : create);
          writes.push(['upsert', identity]);
        },
        delete: async ({ where }: any) => {
          const identity = where.labelId_instanceId;
          labels.delete(JSON.stringify([identity.instanceId, identity.labelId]));
          writes.push(['delete', identity]);
        },
      },
      $executeRawUnsafe: async (query: string, ...args: unknown[]) => { sql.push({ query, args }); return 1; },
    },
    sendDataWebhook: (event: string, data: unknown) => { hooks.push({ event, data }); },
    logger: { info: () => {}, error: (error: unknown) => { throw error; } },
  });
  // Production dispatch does not await label handlers; drain their actual
  // promises explicitly without replacing the implementation.
  for (const name of Object.values(Events)) {
    const original = service.labelHandle[name];
    service.labelHandle[name] = (...args: unknown[]) => {
      const result = original(...args); pending.push(result); return result;
    };
  }
  service.eventHandler();
  return { service, labels, hooks, sql, writes, emit: async (event: string, payload: unknown) => {
    await receive({ [event]: payload }); await service.eventProcessingQueue;
    await Promise.all(pending.splice(0));
  } };
}

test('label edit replay is idempotent and changed name/color updates same instance label', async () => {
  const f = fixture();
  const original = { id: 'L1', name: 'Original', color: 1 };
  await f.emit(Events.LABELS_EDIT, original);
  await f.emit(Events.LABELS_EDIT, original);
  await f.emit(Events.LABELS_EDIT, { ...original, name: 'Changed', color: 2 });
  assert.equal(f.labels.size, 1);
  assert.equal(f.writes.length, 2);
  assert.equal(f.labels.get(JSON.stringify(['fixture', 'L1'])).name, 'Changed');
  assert.equal(f.labels.get(JSON.stringify(['fixture', 'L1'])).color, '2');
});

test('label deletion is instance scoped and preserves other instance labels', async () => {
  const f = fixture();
  f.labels.set(JSON.stringify(['other', 'L1']), { instanceId: 'other', labelId: 'L1', name: 'Other', color: '1' });
  await f.emit(Events.LABELS_EDIT, { id: 'L1', name: 'Fixture', color: 1 });
  await f.emit(Events.LABELS_EDIT, { id: 'L1', name: 'Fixture', color: 1, deleted: true });
  assert.equal(f.labels.size, 1);
  assert.equal(f.labels.get(JSON.stringify(['other', 'L1'])).name, 'Other');
  assert.deepEqual(f.writes.at(-1), ['delete', { instanceId: 'fixture', labelId: 'L1' }]);
});

test('chat label add/remove preserves LID or PN exactly and binds SQL identity parameters', async () => {
  const f = fixture();
  for (const chatId of [lid, pn]) {
    for (const type of ['add', 'remove']) {
      await f.emit(Events.LABELS_ASSOCIATION, { type, association: { type: 'label_jid', chatId, labelId: 'L1' } });
      assert.deepEqual(f.sql.at(-1).args, ['L1', 'fixture', chatId, 'synthetic-chat-id']);
      assert.deepEqual(f.hooks.at(-1), { event: Events.LABELS_ASSOCIATION,
        data: { instance: 'fixture', type, chatId, labelId: 'L1' } });
    }
  }
  assert.equal(f.sql.length, 4);
  assert.match(f.sql[0].query, /ON CONFLICT/);
  assert.match(f.sql[0].query, /DISTINCT elem/);
  assert.match(f.sql[1].query, /WHERE elem <> \$1/);
});

test('stale label event cannot write after socket replacement', async () => {
  const f = fixture();
  f.service.findSettings = async () => { f.service.client = {}; return {}; };
  await f.emit(Events.LABELS_ASSOCIATION, { type: 'add', association: { type: 'label_jid', chatId: lid, labelId: 'L1' } });
  assert.deepEqual(f.sql, []);
  assert.deepEqual(f.hooks, []);
});

// The native app-state label decoder and database engine are outside this
// fixture. SQL is captured at the production PostgreSQL adapter boundary;
// actual JSON array mutation and MySQL parity require separate DB tests.
// No PN/LID alias merge or native account is simulated.

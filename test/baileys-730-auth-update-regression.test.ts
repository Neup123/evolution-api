import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useMultiFileAuthStateRedisDb } from '../src/utils/use-multi-file-auth-state-redis-db';
import { decodeStoredCredentials } from '../src/utils/auth-state-durability';
import { fixtureClass } from './helpers/production-method-fixture';

async function fixture() {
  const { BufferJSON, initAuthCreds } = await import('baileys');
  const encode = (value: unknown) => JSON.stringify(value, BufferJSON.replacer);
  const decode = (value: string) => JSON.parse(value, BufferJSON.reviver);
  const records = new Map<string, string>();
  let failWrite = false;
  const cache = {
    hGetStrict: async (_instance: string, field: string) => records.has(field) ? decode(records.get(field)!) : null,
    hSetStrict: async (_instance: string, field: string, value: unknown) => {
      if (failWrite) throw new Error('synthetic storage failure');
      records.set(field, encode(value));
    },
    hDeleteStrict: async (_instance: string, field: string) => { records.delete(field); },
    async *hFields(_instance: string, prefix: string) {
      for (const field of records.keys()) if (field.startsWith(prefix)) yield field;
    },
  };
  const initial = initAuthCreds();
  initial.registered = true;
  records.set('creds', encode(initial));
  const open = () => useMultiFileAuthStateRedisDb('fixture', cache as any);
  const auth = await open();
  let handler: (events: Record<string, unknown>) => Promise<void>;
  const socket = {
    authState: auth.state,
    ev: { process: (callback: typeof handler) => { handler = callback; } },
  };
  const hooks: unknown[] = [];
  const errors: string[] = [];
  const Service = fixtureClass('src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts',
    'BaileysStartupService', ['eventHandler'], {
      Events: { CREDS_UPDATE: 'creds.update', LABELS_ASSOCIATION: 'labels.association', LABELS_EDIT: 'labels.edit' },
    });
  const service = Object.assign(new Service(), {
    client: socket, instance: { name: 'fixture', authState: auth },
    endSession: false, eventProcessingQueue: Promise.resolve(),
    configService: { get: () => ({}) }, findSettings: async () => ({}),
    nativeLifecycleEnabled: () => true,
    sendDataWebhook: (event: string, data: unknown) => { hooks.push({ event, data }); },
    logger: { error: (error: Error) => { errors.push(error.name); } },
  });
  service.eventHandler();
  // The upstream socket applies its partial credential update before emitting.
  // Evolution exposes no standalone credential-merge interface: simulate only
  // that upstream mutation, then invoke the actual production event handler.
  async function emit(update: Partial<typeof initial>) {
    Object.assign(socket.authState.creds, update);
    await handler({ 'creds.update': update });
    await service.eventProcessingQueue;
  }
  return { auth, open, initial, encode, decode, records, hooks, errors, service, emit,
    failWrites: (value: boolean) => { failWrite = value; } };
}

test('partial credentials update persists complete auth state and emits no credential fields', async () => {
  const f = await fixture();
  await f.emit({ nextPreKeyId: 51 });
  const reopened = await f.open();
  assert.equal(reopened.state.creds.nextPreKeyId, 51);
  assert.equal(reopened.state.creds.registered, true);
  assert.equal(reopened.state.creds.registrationId, f.initial.registrationId);
  assert.ok(Buffer.from(reopened.state.creds.noiseKey.public).equals(Buffer.from(f.initial.noiseKey.public)));
  assert.deepEqual(f.hooks, [{ event: 'creds.update', data: { instance: 'fixture' } }]);
  assert.equal(f.errors.length, 0);
});

test('failed credential save emits no success webhook and subsequent update can recover', async () => {
  const f = await fixture();
  f.failWrites(true);
  await f.emit({ nextPreKeyId: 52 });
  assert.equal(f.hooks.length, 0);
  assert.equal(f.errors.length, 1);
  assert.equal((await f.open()).state.creds.nextPreKeyId, f.initial.nextPreKeyId);
  f.failWrites(false);
  await f.emit({ nextPreKeyId: 53 });
  assert.equal((await f.open()).state.creds.nextPreKeyId, 53);
  assert.equal(f.hooks.length, 1);
});

test('stale socket credential event cannot persist or notify after owner replacement', async () => {
  const f = await fixture();
  f.service.client = {};
  await f.emit({ nextPreKeyId: 54 });
  assert.equal(f.hooks.length, 0);
  assert.equal((await f.open()).state.creds.nextPreKeyId, f.initial.nextPreKeyId);
});

test('historical double-wrapped credential encoding and app-state key protobuf survive reopen', async () => {
  const f = await fixture();
  const historical = decodeStoredCredentials(JSON.stringify(f.encode(f.initial)), f.decode);
  assert.equal(historical.registrationId, f.initial.registrationId);
  assert.ok(Buffer.from(historical.noiseKey.public).equals(Buffer.from(f.initial.noiseKey.public)));
  await f.auth.state.keys.set({ 'app-state-sync-key': { fixture: { keyData: Buffer.alloc(32, 3) } } } as any);
  const reopened = await f.open();
  const keys = await reopened.state.keys.get('app-state-sync-key', ['fixture']);
  assert.ok(Buffer.from(keys.fixture.keyData!).equals(Buffer.alloc(32, 3)));
});

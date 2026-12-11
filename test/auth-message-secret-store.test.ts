import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createFileMessageSecretStore, createIndexedProviderMessageSecretStore, createMessageSecretStore, messageSecretField, messageSecretId, MESSAGE_SECRET_CATEGORY } from '../src/utils/auth-message-secret-store.ts';

const idA = '123@lid_123@lid_message%5fA';
const idB = '1555@s.whatsapp.net_1555@s.whatsapp.net_message%25B';
const record = { secret: Buffer.alloc(32, 7), timestampS: 100, expiresAtS: 200 };
const codec = {
  encode: (value: any) => JSON.stringify(value),
  decode: (value: string) => JSON.parse(value, (_key, v) => v?.type === 'Buffer' ? Buffer.from(v.data) : v),
};
async function ids(store: ReturnType<typeof createMessageSecretStore>) {
  const values = [];
  for await (const id of store.listIds(MESSAGE_SECRET_CATEGORY)) values.push(id);
  return values.sort();
}

test('IDs preserve upstream escapes and reject traversal or unrelated categories', () => {
  assert.equal(messageSecretId(messageSecretField(idA)), idA);
  assert.equal(messageSecretId(messageSecretField(idB)), idB);
  assert.equal(messageSecretId('pre-key-1'), undefined);
  for (const id of ['../other', 'chat_sender_../id', 'chat_sender_id:bad', 'chat_sender_id\\bad', 'chat__id', 'chat_sender_id_extra']) {
    assert.throws(() => messageSecretField(id), /Invalid message-secret/);
  }
});

test('file-backed secret records survive restart, enumerate and delete within one instance', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'evolution-secret-'));
  try {
    const a = createFileMessageSecretStore(join(dir, 'A'), codec);
    const b = createFileMessageSecretStore(join(dir, 'B'), codec);
    await a.set(idA, record);
    await a.set(idB, { ...record, timestampS: 300 });
    await b.set(idA, { ...record, timestampS: 400 });
    await writeFile(join(dir, 'A', 'pre-key-1.json'), 'other-key');
    const restarted = createFileMessageSecretStore(join(dir, 'A'), codec);
    assert.deepEqual(await restarted.get(idA), record);
    assert.deepEqual(await ids(restarted), [idA, idB].sort());
    await restarted.set(idA, null);
    assert.equal(await restarted.get(idA), null);
    assert.deepEqual(await ids(restarted), [idB]);
    assert.equal((await b.get(idA)).timestampS, 400);
    await restarted.set(idA, null);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

function memoryBackend() {
  const records = new Map<string, any>();
  let failure: 'write-record' | 'remove-record' | undefined;
  return {
    records,
    fail(value?: typeof failure) { failure = value; },
    async read(key: string) { return records.has(key) ? codec.decode(records.get(key)) : null; },
    async write(key: string, value: any) {
      if (failure === 'write-record' && key.startsWith('message-secret-record-v1-')) throw new Error('backend payload must not leak');
      records.set(key, codec.encode(value));
    },
    async remove(key: string) {
      if (failure === 'remove-record' && key.startsWith('message-secret-record-v1-')) throw new Error('backend payload must not leak');
      records.delete(key);
    },
    async *fields(prefix: string) { for (const key of records.keys()) if (key.startsWith(prefix)) yield key; },
  };
}

test('strict hash failures propagate safely and scan only requested prefix', async () => {
  const backend = memoryBackend();
  const a = createMessageSecretStore(backend);
  await backend.write('pre-key-1', record);
  await a.set(idA, record);
  assert.deepEqual(await a.get(idA), record);
  assert.deepEqual(await ids(a), [idA]);
  await a.set(idA, null);
  assert.deepEqual(await ids(a), []);
  const failing = createMessageSecretStore({ ...backend, write: async () => { throw new Error('raw backend payload'); } });
  await assert.rejects(() => failing.set(idA, record), /^Error: Message-secret storage write failed$/);
});

test('remote provider index is durable across restart and ordered around failures', async () => {
  const backend = memoryBackend();
  const store = createIndexedProviderMessageSecretStore(backend);
  await Promise.all([store.set(idA, record), store.set(idB, record)]);
  const restarted = createIndexedProviderMessageSecretStore(backend);
  assert.deepEqual(await ids(restarted), [idA, idB].sort());
  assert.deepEqual(await restarted.get(idA), record);
  backend.fail('remove-record');
  await assert.rejects(() => restarted.set(idA, null), /^Error: Message-secret storage delete failed$/);
  assert.ok((await ids(restarted)).includes(idA));
  assert.deepEqual(await restarted.get(idA), record);
  backend.fail();
  await restarted.set(idA, null);
  assert.deepEqual(await ids(restarted), [idB]);
  backend.fail('write-record');
  await assert.rejects(() => restarted.set(idA, record), /^Error: Message-secret storage write failed$/);
  assert.ok((await ids(restarted)).includes(idA), 'index must precede record write');
  assert.equal(await restarted.get(idA), null);
  backend.fail();
  await restarted.set(idA, record);
  assert.deepEqual(await restarted.get(idA), record);
  assert.deepEqual(await ids(restarted), [idA, idB].sort());
  assert.ok([...backend.records.keys()].every(key => /^[A-Za-z0-9_-]+$/.test(key)));
});

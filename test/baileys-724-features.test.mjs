import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useSqliteAuthState } from 'baileys';
import { encryptScheduledMessage, decryptConditionalRevealMessage, getUnschedulableReason } from 'baileys/lib/Utils/scheduled-messages.js';
import { MAX_STICKERS_PER_PACK, prepareStickerPackMessage } from 'baileys/lib/Utils/sticker-pack.js';

test('Node SQLite adapter persists synthetic auth and signal keys across reopen', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'evolution-724-fixture-'));
  const options = { dbPath: join(dir, 'auth.sqlite'), driver: 'node:sqlite' };
  let store;
  try {
    store = await useSqliteAuthState(options);
    store.state.creds.registered = true;
    await store.saveCreds();
    const key = Buffer.alloc(32, 7);
    await store.state.keys.set({ 'sender-key': { fixture: key } });
    store.close();
    store = await useSqliteAuthState(options);
    assert.equal(store.state.creds.registered, true);
    assert.deepEqual(Buffer.from((await store.state.keys.get('sender-key', ['fixture'])).fixture), key);
  } finally { store?.close(); await rm(dir, { recursive: true, force: true }); }
});

test('native scheduled message reveal round trip is local and preserves text', () => {
  const original = { conversation: 'synthetic scheduled text' };
  assert.equal(getUnschedulableReason(original), undefined);
  const result = encryptScheduledMessage(original);
  const revealed = decryptConditionalRevealMessage(result.wrapped.conditionalRevealMessage, result.revealKey, result.messageSecret);
  assert.equal(revealed.conversation, original.conversation);
  assert.ok(getUnschedulableReason({ stickerMessage: {} }));
});

test('native sticker-pack bounds reject invalid size before upload', async () => {
  assert.equal(MAX_STICKERS_PER_PACK, 60);
  let uploaded = false;
  const options = { upload: async () => { uploaded = true; throw Error('unexpected upload'); } };
  for (const stickers of [[], Array.from({ length: 61 }, () => ({ data: Buffer.alloc(1) }))]) {
    await assert.rejects(prepareStickerPackMessage({ name: 'fixture', publisher: 'fixture', cover: Buffer.alloc(1), stickers }, options));
  }
  assert.equal(uploaded, false);
});

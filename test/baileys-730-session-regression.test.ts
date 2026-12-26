import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildDeleteMessageKey, preserveMessageKey, reconcileArchivedKey, selectArchivedMessage } from '../src/api/services/message-key.service';
import { AuthStateProvider } from '../src/utils/use-multi-file-auth-state-provider-files';

test('persisted auth credentials and Signal keys survive a fresh provider and mocked socket', async () => {
  const { BufferJSON, initAuthCreds } = await import('baileys');
  const records = new Map<string, string>();
  const credentials = initAuthCreds();
  // Synthetic fixture only: use the historical JSON byte representation.
  credentials.registered = true;
  records.set('creds', JSON.stringify(credentials, BufferJSON.replacer));
  const provider = {
    create: async () => [{ status: 200 }, null],
    read: async (_instance: string, key: string) => [
      records.has(key) ? { status: 200, data: records.get(key) } : { status: 404 },
      null,
    ],
    write: async (_instance: string, key: string, payload: { data: string }) => {
      records.set(key, payload.data);
      return [{ status: 200 }, null];
    },
    delete: async (_instance: string, key: string) => {
      records.delete(key);
      return [{ status: 200 }, null];
    },
  };
  const open = () => new AuthStateProvider(provider as any).authStateProvider('fixture');
  const first = await open();
  const socket = { authState: first.state, saveCreds: first.saveCreds };
  assert.equal(socket.authState.creds.registered, true);
  assert.equal(socket.authState.creds.registrationId, credentials.registrationId);
  assert.ok(Buffer.from(socket.authState.creds.noiseKey.public).equals(Buffer.from(credentials.noiseKey.public)));
  const preKey = { public: Buffer.alloc(32, 7), private: Buffer.alloc(32, 8) };
  await socket.authState.keys.set({ 'pre-key': { '42': preKey } });
  socket.authState.creds.nextPreKeyId = 43;
  await socket.saveCreds();
  const reopened = await open();
  assert.equal(reopened.state.creds.registered, true);
  assert.equal(reopened.state.creds.nextPreKeyId, 43);
  assert.ok(Buffer.from(reopened.state.creds.noiseKey.public).equals(Buffer.from(credentials.noiseKey.public)));
  const keys = await reopened.state.keys.get('pre-key', ['42']);
  assert.ok(Buffer.from(keys['42'].public).equals(preKey.public));
  assert.ok(Buffer.from(keys['42'].private).equals(preKey.private));
  await reopened.state.keys.set({ 'pre-key': { '42': null } });
  assert.equal((await (await open()).state.keys.get('pre-key', ['42']))['42'], null);
});

test('mocked group socket preserves PN and LID aliases and uses original participant for revoke', async () => {
  const group = '120363000000000000@g.us';
  const pn = '15550000001@s.whatsapp.net';
  const lid = '123456789@lid';
  const key = { id: 'FIXTURE', remoteJid: group, fromMe: false, participant: lid, participantAlt: pn, addressingMode: 'lid' };
  const row = { instanceId: 'fixture', waMessageId: key.id, key: preserveMessageKey(key) };
  const socket = {
    received: [row],
    sent: [] as unknown[],
    async sendMessage(jid: string, content: unknown) {
      this.sent.push({ jid, content });
    },
  };
  const request = { id: key.id, remoteJid: group, fromMe: false, participant: pn };
  const found = selectArchivedMessage(socket.received, 'fixture', request, true);
  assert.equal(found, row);
  const observed = reconcileArchivedKey(row, { ...key, participant: pn, participantAlt: lid });
  assert.equal(observed?.participant, lid);
  assert.equal(observed?.participantAlt, pn);
  assert.equal(observed?.addressingMode, 'lid');
  assert.equal(selectArchivedMessage(socket.received, 'fixture', { ...request, participant: '999999@lid' }, true), undefined);
  assert.equal(reconcileArchivedKey(row, { ...key, participant: '999999@lid', participantAlt: undefined }), undefined);
  await socket.sendMessage(group, { delete: buildDeleteMessageKey(request, found?.key) });
  assert.deepEqual(socket.sent, [{ jid: group, content: { delete: { id: key.id, remoteJid: group, fromMe: false, participant: lid } } }]);
});

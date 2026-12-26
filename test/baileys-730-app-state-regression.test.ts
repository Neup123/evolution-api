import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validate } from 'jsonschema';

import { getBaileysNamedBodySchema, mapBaileysNamedBodyToArgs } from '../src/api/integrations/channel/whatsapp/baileys.metadata';
import { isBaileysApiMethod } from '../src/api/integrations/channel/whatsapp/baileys.methods';
import { createJid } from '../src/utils/createJid';
import { isGatedApiTransport } from '../src/utils/native-send-gate';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const jid = '111@lid';

function fixture() {
  const calls: unknown[] = [];
  const storage = new Map<string, unknown>();
  const socket = {
    async appPatch(patch: any) { calls.push(['patch', patch]); storage.set('patch', patch); },
    async resyncAppState(collections: string[], initial: boolean) { calls.push(['resync', collections, initial]); },
    async chatModify(mod: unknown, target: string) { calls.push(['chat', mod, target]); storage.set(target, mod); },
  };
  const Service = fixtureClass(path, 'BaileysStartupService', [
    'baileysInvoke', 'deserializeBaileysApiValue', 'serializeBaileysApiValue', 'archiveChat', 'markChatUnread',
  ], { isBaileysApiMethod, isGatedApiTransport, createJid, BadRequestException: Error,
    NotFoundException: Error, InternalServerErrorException: Error });
  const last = { key: { remoteJid: jid, id: 'FIXTURE', fromMe: false }, messageTimestamp: 1800000000 };
  const service = Object.assign(new Service(), { client: socket, endSession: false, nativeStopping: false,
    getLastMessage: async () => last });
  return { service, calls, storage, last };
}

test('app-state patch uses named contract, native protobuf action and unchanged index', async () => {
  const { proto } = await import('baileys');
  const f = fixture();
  const action = proto.SyncActionValue.decode(proto.SyncActionValue.encode({
    timestamp: 1800000000, archiveChatAction: { archived: true },
  }).finish());
  const patch = { syncAction: proto.SyncActionValue.toObject(action, { longs: Number }),
    index: ['archive', jid], type: 'regular_low', apiVersion: 3, operation: 0 };
  assert.equal(validate({ patchCreate: patch }, getBaileysNamedBodySchema('appPatch')).valid, true);
  const result = await f.service.baileysInvoke('appPatch', mapBaileysNamedBodyToArgs('appPatch', { patchCreate: patch }));
  assert.deepEqual(result, { method: 'appPatch', result: null });
  assert.deepEqual(f.storage.get('patch'), patch);
  assert.equal(f.calls.length, 1);
});

test('app-state resync preserves collection order and explicit false flag', async () => {
  const f = fixture();
  const body = { collections: ['regular_high', 'regular_low'], isInitialSync: false };
  assert.equal(validate(body, getBaileysNamedBodySchema('resyncAppState')).valid, true);
  assert.deepEqual(await f.service.baileysInvoke('resyncAppState', mapBaileysNamedBodyToArgs('resyncAppState', body)),
    { method: 'resyncAppState', result: null });
  assert.deepEqual(f.calls, [['resync', body.collections, false]]);
});

test('legacy chat mutations preserve last message key and explicit unarchive or unread flags', async () => {
  const f = fixture();
  await f.service.archiveChat({ chat: jid, archive: false });
  await f.service.markChatUnread({ lastMessage: { ...f.last } });
  assert.deepEqual(f.calls, [
    ['chat', { archive: false, lastMessages: [f.last] }, jid],
    ['chat', { markRead: false, lastMessages: [f.last] }, jid],
  ]);
  assert.deepEqual(f.storage.get(jid), { markRead: false, lastMessages: [f.last] });
});

test('named chatModify preserves LID target and pin removal shape', async () => {
  const f = fixture();
  const body = { mod: { pin: false }, jid };
  assert.equal(validate(body, getBaileysNamedBodySchema('chatModify')).valid, true);
  assert.deepEqual(await f.service.baileysInvoke('chatModify', mapBaileysNamedBodyToArgs('chatModify', body)),
    { method: 'chatModify', result: null });
  assert.deepEqual(f.calls, [['chat', body.mod, jid]]);
});

// Scope: Evolution forwards patches to the upstream socket; it has no local
// patch encryption, hash verification or collection-version replay interface.
// The in-memory map captures dispatched shapes, not actual app-state storage.
// These checks do not certify upstream synchronization or cryptographic state.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const group = '120363000000000001@g.us';
const Events = {
  GROUP_JOIN_REQUEST: 'group.join-request',
  LABELS_ASSOCIATION: 'labels.association',
  LABELS_EDIT: 'labels.edit',
};

function fixture(groupsIgnore = false) {
  const hooks: any[] = [], socketCalls: any[] = [], storageCalls: any[] = [];
  let receive: (events: any) => Promise<void>;
  const socket = {
    ev: { process: (handler: typeof receive) => { receive = handler; } },
    groupRequestParticipantsUpdate: async (...args: unknown[]) => { socketCalls.push(args); },
    groupRequestParticipantsList: async (...args: unknown[]) => { socketCalls.push(args); return []; },
  };
  const Service = fixtureClass(path, 'BaileysStartupService', ['eventHandler'], { Events });
  const service = Object.assign(new Service(), {
    client: socket, instance: { authState: {} }, instanceId: 'fixture', endSession: false,
    eventProcessingQueue: Promise.resolve(), findSettings: async () => ({ groupsIgnore }),
    configService: { get: () => ({}) },
    prismaRepository: { group: {
      updateMany: async (...args: unknown[]) => { storageCalls.push(args); return { count: 0 }; },
    } },
    sendDataWebhook: (event: string, data: unknown) => { hooks.push({ event, data }); },
    logger: { error: (error: unknown) => { throw error; } },
  });
  service.eventHandler();
  return { hooks, socketCalls, storageCalls, service, emit: async (payload: object) => {
    await receive({ 'group.join-request': payload });
    await service.eventProcessingQueue;
  } };
}

test('created join request forwards group, LID and PN identities without approving it', async () => {
  const f = fixture();
  const payload = {
    id: group, author: '222@lid', authorPn: '15550002@s.whatsapp.net',
    participant: '111@lid', participantPn: '15550001@s.whatsapp.net',
    action: 'created', method: 'invite_link',
  };
  await f.emit(payload);
  assert.deepEqual(f.hooks, [{ event: 'group.join-request', data: payload }]);
  assert.deepEqual(f.socketCalls, []);
  assert.deepEqual(f.storageCalls, []);
});

test('revoked and rejected requests retain action, method and event order', async () => {
  const f = fixture();
  const revoked = { id: group, author: '222@lid', participant: '111@lid',
    action: 'revoked', method: 'linked_group_join' };
  const rejected = { id: group, author: '222@lid', participant: '111@lid',
    action: 'rejected', method: 'non_admin_add' };
  await f.emit(revoked);
  await f.emit(rejected);
  assert.deepEqual(f.hooks, [
    { event: 'group.join-request', data: revoked },
    { event: 'group.join-request', data: rejected },
  ]);
  assert.deepEqual(f.socketCalls, []);
  assert.deepEqual(f.storageCalls, []);
});

test('groupsIgnore suppresses join request forwarding and side effects', async () => {
  const f = fixture(true);
  await f.emit({ id: group, author: '222@lid', participant: '111@lid',
    action: 'created', method: 'invite_link' });
  assert.deepEqual(f.hooks, []);
  assert.deepEqual(f.socketCalls, []);
  assert.deepEqual(f.storageCalls, []);
});

test('replaced socket cannot forward a queued join request', async () => {
  const f = fixture();
  f.service.findSettings = async () => { f.service.client = {}; return {}; };
  await f.emit({ id: group, author: '222@lid', participant: '111@lid',
    action: 'created', method: 'invite_link' });
  assert.deepEqual(f.hooks, []);
  assert.deepEqual(f.socketCalls, []);
  assert.deepEqual(f.storageCalls, []);
});

// Synthetic events exercise Evolution's existing dispatch using mocked socket
// and storage boundaries. They do not prove native stanza decoding, webhook
// delivery, server approval state or a connected WhatsApp account.

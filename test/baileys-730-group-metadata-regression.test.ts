import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectGroupParticipantEvent } from '../src/utils/whatsappIdentity';
import { scopedGroupCacheKey } from '../src/utils/app-state-cache-delta';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const a = '120363000000000001@g.us';
const b = '120363000000000002@g.us';
const lid = '111@lid';
const pn = '15550001@s.whatsapp.net';

async function fixture() {
  const { isJidGroup, jidNormalizedUser } = await import('baileys');
  const hooks: any[] = [], reads: string[] = [], invalidations: any[] = [], errors: string[] = [];
  const cache = new Map<string, any>();
  const pending: Promise<unknown>[] = [];
  let receive: (events: any) => Promise<void>;
  const metadata = new Map([
    [a, { id: a, addressingMode: 'lid', participants: [{ id: lid, phoneNumber: pn, name: 'Group A' }] }],
    [b, { id: b, addressingMode: 'lid', participants: [{ id: lid, name: 'Group B' }] }],
  ]);
  const socket = {
    ev: { process: (handler: typeof receive) => { receive = handler; } },
    user: { id: '123:2@s.whatsapp.net' },
    groupMetadata: async (id: string) => { reads.push(id); const value = metadata.get(id); if (!value) throw new Error('unknown group'); return value; },
  };
  const Service = fixtureClass(path, 'BaileysStartupService', [
    'eventHandler', 'groupHandler', 'findParticipants', 'updateGroupMetadataCache',
  ], {
    Events: { GROUPS_UPDATE: 'groups.update', GROUP_PARTICIPANTS_UPDATE: 'group-participants.update', LABELS_ASSOCIATION: 'labels.association', LABELS_EDIT: 'labels.edit' },
    isJidGroup, jidNormalizedUser, projectGroupParticipantEvent, scopedGroupCacheKey, NotFoundException: Error,
    saveOnWhatsappCache: async () => {},
    groupMetadataCache: { set: async (key: string, value: unknown) => { cache.set(key, value); } },
    localReadService: { invalidate: async (instance: string, methods: string[]) => { invalidations.push({ instance, methods }); } },
  });
  const service = Object.assign(new Service(), {
    client: socket, instance: { authState: {} }, instanceId: 'fixture', endSession: false,
    eventProcessingQueue: Promise.resolve(), findSettings: async () => ({}),
    configService: { get: () => ({ LOCAL: { ENABLED: true } }) },
    prismaRepository: { contact: { findMany: async () => [] } },
    sendDataWebhook: (event: string, data: unknown) => { hooks.push({ event, data }); },
    logger: { error: (error: unknown) => { errors.push(String(error)); }, warn: () => {}, verbose: () => {} },
  });
  // Production schedules metadata refresh without awaiting it; drain the exact
  // method promise to make cache assertions deterministic.
  const refresh = service.updateGroupMetadataCache.bind(service);
  service.updateGroupMetadataCache = (id: string) => { const p = refresh(id); pending.push(p); return p; };
  service.eventHandler();
  async function emit(event: string, payload: unknown) {
    await receive({ [event]: payload });
    await service.eventProcessingQueue;
    await Promise.all(pending.splice(0));
  }
  return { service, socket, hooks, reads, invalidations, cache, emit, metadata, errors };
}

test('participant actions preserve observed LID alongside PN after metadata changes', async () => {
  const f = await fixture();
  for (const action of ['add', 'remove', 'promote', 'demote']) {
    await f.emit('group-participants.update', { id: a, action, participants: [{ id: lid, phoneNumber: pn }] });
    const data = f.hooks.at(-1).data;
    assert.equal(data.action, action);
    assert.equal(data.id, a);
    assert.deepEqual(data.participants, [lid]);
    assert.equal(data.participantsData[0].lid, lid);
    assert.equal(data.participantsData[0].phoneNumber, pn);
  }
  assert.equal(f.errors.length, 0);
});

test('partial subject and description updates preserve payload and refresh authoritative metadata', async () => {
  const f = await fixture();
  const key = scopedGroupCacheKey('fixture', a);
  const old = { ...f.metadata.get(a), subject: 'Old', desc: 'Old description' };
  f.cache.set(key, { data: old });
  const current = { ...old, subject: 'New', desc: 'New description' };
  f.metadata.set(a, current);
  const updates = [{ id: a, subject: 'New' }, { id: a, desc: 'New description' }];
  await f.emit('groups.update', updates);
  assert.deepEqual(f.hooks, [{ event: 'groups.update', data: updates }]);
  assert.deepEqual(f.cache.get(key).data, current);
  assert.equal(f.cache.get(key).data.participants[0].id, lid);
  assert.equal(f.invalidations[0].instance, 'fixture');
  assert.ok(f.invalidations[0].methods.includes('groupMetadata'));
  assert.equal(f.errors.length, 0);
});

test('unknown group lookup failure forwards observed delta without inventing cached metadata', async () => {
  const f = await fixture();
  const missing = '120363000000000003@g.us';
  const delta = [{ id: missing, subject: 'Observed only' }];
  await f.emit('groups.update', delta);
  assert.deepEqual(f.hooks, [{ event: 'groups.update', data: delta }]);
  assert.deepEqual(f.reads, [missing]);
  assert.equal(f.cache.has(scopedGroupCacheKey('fixture', missing)), false);
  assert.equal(f.metadata.has(missing), false);
  assert.equal(f.errors.length, 1);
  await f.emit('groups.update', [{ id: a, subject: 'Known' }]);
  assert.equal(f.cache.get(scopedGroupCacheKey('fixture', a)).data.id, a);
  assert.equal(f.hooks.length, 2);
});

test('metadata refresh cannot publish cached result after socket ownership changes', async () => {
  const f = await fixture();
  const original = f.socket.groupMetadata;
  f.socket.groupMetadata = async (id: string) => {
    const value = await original(id);
    f.service.client = {};
    return value;
  };
  await f.emit('groups.update', [{ id: a, desc: '' }]);
  assert.equal(f.cache.size, 0);
  assert.deepEqual(f.hooks[0].data, [{ id: a, desc: '' }]);
});

// Evolution forwards observed partial group updates and refreshes metadata;
// it does not own native server mutation or stanza decoding. Unknown-group
// coverage models a rejected socket metadata lookup, not a malformed success
// response or a durable group-table insert interface.

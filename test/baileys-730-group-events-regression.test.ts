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
  const hooks: any[] = [], reads: string[] = [], invalidations: any[] = [];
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
    groupMetadata: async (id: string) => { reads.push(id); return metadata.get(id); },
  };
  const Service = fixtureClass(path, 'BaileysStartupService', [
    'eventHandler', 'groupHandler', 'findParticipants', 'updateGroupMetadataCache',
  ], {
    Events: { GROUP_PARTICIPANTS_UPDATE: 'group-participants.update', LABELS_ASSOCIATION: 'labels.association', LABELS_EDIT: 'labels.edit' },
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
    logger: { error: (error: unknown) => { throw error; }, warn: () => {}, verbose: () => {} },
  });
  // Production schedules metadata refresh without awaiting it; drain the exact
  // method promise to make cache assertions deterministic.
  const refresh = service.updateGroupMetadataCache.bind(service);
  service.updateGroupMetadataCache = (id: string) => { const p = refresh(id); pending.push(p); return p; };
  service.eventHandler();
  async function emit(payload: object) {
    await receive({ 'group-participants.update': payload });
    await service.eventProcessingQueue;
    await Promise.all(pending.splice(0));
  }
  return { service, socket, hooks, reads, invalidations, cache, emit };
}

test('add remove promote and demote preserve action and native LID participant identity', async () => {
  const f = await fixture();
  for (const action of ['add', 'remove', 'promote', 'demote']) {
    await f.emit({ id: a, action, participants: [{ id: lid, phoneNumber: pn }] });
    const data = f.hooks.at(-1).data;
    assert.equal(data.id, a);
    assert.equal(data.action, action);
    assert.deepEqual(data.participants, [lid]);
    assert.equal(data.participantsData[0].phoneNumber, pn);
    assert.equal(data.participantsData[0].lid, lid);
  }
  assert.equal(f.hooks.length, 4);
  assert.equal(f.invalidations.length, 4);
});

test('two groups keep participant enrichment and metadata cache separate', async () => {
  const f = await fixture();
  await f.emit({ id: a, action: 'add', participants: [lid] });
  const first = f.cache.get(scopedGroupCacheKey('fixture', a));
  await f.emit({ id: b, action: 'promote', participants: [lid] });
  assert.equal(f.cache.get(scopedGroupCacheKey('fixture', a)), first);
  assert.equal(f.cache.get(scopedGroupCacheKey('fixture', b)).data.id, b);
  assert.equal(f.hooks[0].data.participantsData[0].phoneNumber, pn);
  assert.equal(f.hooks[1].data.participantsData[0].phoneNumber, null);
  assert.deepEqual(f.reads, [a, a, b, b]);
});

test('metadata lookup failure preserves socket-observed participant identifiers', async () => {
  const f = await fixture();
  f.service.findParticipants = async () => { throw new Error('synthetic unavailable'); };
  await f.emit({ id: a, action: 'remove', participants: [{ id: lid, phoneNumber: pn }] });
  assert.deepEqual(f.hooks[0].data.participants, [lid]);
  assert.equal(f.hooks[0].data.participantsData[0].phoneNumber, pn);
});

test('queued stale participant event from replaced socket cannot enrich or notify', async () => {
  const f = await fixture();
  f.service.findSettings = async () => { f.service.client = {}; return {}; };
  await f.emit({ id: a, action: 'demote', participants: [lid] });
  assert.deepEqual(f.hooks, []);
  assert.deepEqual(f.reads, []);
  assert.deepEqual(f.invalidations, []);
  assert.equal(f.cache.size, 0);
});

// Baileys owns native participant stanza decoding and server membership state.
// Evolution projects events and refreshes metadata; this fixture does not
// simulate server mutations. Stale-event coverage is before dispatch, not
// replacement during an already-started participant metadata lookup.

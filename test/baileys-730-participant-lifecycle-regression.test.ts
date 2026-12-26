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
  const hooks: any[] = [], reads: string[] = [], invalidations: any[] = [], contactReads: any[] = [], contactWrites: any[] = [];
  const contacts = [{ remoteJid: lid, instanceId: 'fixture', pushName: 'Known' }];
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
    prismaRepository: { contact: {
      findMany: async ({ where }: any) => { contactReads.push(where); return contacts.filter(c => c.instanceId === where.instanceId && where.remoteJid.in.includes(c.remoteJid)); },
      create: async (args: unknown) => { contactWrites.push(args); throw new Error('unexpected contact creation'); },
      upsert: async (args: unknown) => { contactWrites.push(args); throw new Error('unexpected contact upsert'); },
    } },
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
  return { service, socket, hooks, reads, invalidations, cache, emit, metadata, contactReads, contactWrites, contacts };
}

test('participant lifecycle deduplicates PN and LID aliases within each event', async () => {
  const f = await fixture();
  for (const [action, participants] of [
    ['add', [lid, pn]],
    ['promote', [pn, lid]],
    ['demote', [{ id: lid, phoneNumber: pn }, { id: pn, lid }]],
    ['remove', [{ id: pn, lid }, { id: lid, phoneNumber: pn }]],
  ] as const) {
    await f.emit({ id: a, action, participants });
    const data = f.hooks.at(-1).data;
    assert.equal(data.action, action);
    assert.equal(data.id, a);
    assert.equal(data.participants.length, 1);
    assert.equal(data.participantsData.length, 1);
    assert.equal(data.participantsData[0].canonicalJid, pn);
    assert.equal(data.participantsData[0].lid, lid);
    assert.equal(data.participantsData[0].phoneNumber, pn);
  }
  assert.equal(f.hooks.length, 4);
  assert.equal(f.contactWrites.length, 0);
});

test('removed participant retains explicit aliases even after membership metadata disappears', async () => {
  const f = await fixture();
  await f.emit({ id: a, action: 'add', participants: [lid, pn] });
  f.metadata.set(a, { id: a, addressingMode: 'lid', participants: [] });
  await f.emit({ id: a, action: 'remove', participants: [{ id: lid, phoneNumber: pn }, { id: pn, lid }] });
  assert.equal(f.hooks[1].data.participantsData.length, 1);
  assert.equal(f.hooks[1].data.participantsData[0].canonicalJid, f.hooks[0].data.participantsData[0].canonicalJid);
  assert.deepEqual(f.cache.get(scopedGroupCacheKey('fixture', a)).data.participants, []);
});

test('unknown LID remains unresolved without inventing phone contact', async () => {
  const f = await fixture();
  const unknown = '333@lid';
  await f.emit({ id: a, action: 'add', participants: [unknown] });
  const identity = f.hooks[0].data.participantsData[0];
  assert.equal(identity.canonicalJid, unknown);
  assert.equal(identity.phoneNumber, null);
  assert.equal(identity.identityResolved, false);
  assert.equal(f.contacts.length, 1);
  assert.equal(f.contactWrites.length, 0);
});

test('conflicting explicit alias cannot collapse into known participant identity', async () => {
  const f = await fixture();
  const otherPn = '15550002@s.whatsapp.net';
  await f.emit({ id: a, action: 'promote', participants: [{ id: lid, phoneNumber: pn }, { id: lid, phoneNumber: otherPn }] });
  const identities = f.hooks[0].data.participantsData;
  assert.equal(identities.length, 2);
  assert.deepEqual(identities.map((identity: any) => identity.phoneNumber), [pn, otherPn]);
  assert.equal(f.contactWrites.length, 0);
});

// The service projects participant events and refreshes group metadata; it
// does not own server membership mutation or a unified durable Contact alias
// merge interface. These tests cover event-level resolution and no writes to
// mocked contact storage, not real database deduplication.

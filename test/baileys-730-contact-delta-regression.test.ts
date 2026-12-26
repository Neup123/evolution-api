import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contactDelta } from '../src/utils/app-state-cache-delta';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const lid = '111@lid';
const pn = '15550001@s.whatsapp.net';

function fixture() {
  const rows = new Map<string, any>();
  const hooks: any[] = [], writes: any[] = [], invalidations: any[] = [], mappings: any[] = [];
  let receive: (events: any) => Promise<void>;
  const socket = { ev: { process: (handler: typeof receive) => { receive = handler; } } };
  const Service = fixtureClass(path, 'BaileysStartupService', ['eventHandler', 'contactHandle'], {
    Events: { CONTACTS_UPSERT: 'contacts.upsert', CONTACTS_UPDATE: 'contacts.update',
      LABELS_ASSOCIATION: 'labels.association', LABELS_EDIT: 'labels.edit' },
    contactDelta,
    saveOnWhatsappCache: async (data: unknown, instanceId: string) => { mappings.push({ data, instanceId }); },
    localReadService: { invalidate: async (instanceId: string, methods: string[]) => { invalidations.push({ instanceId, methods }); } },
  });
  const service = Object.assign(new Service(), {
    client: socket, instance: { authState: {} }, instanceId: 'fixture', endSession: false,
    eventProcessingQueue: Promise.resolve(), findSettings: async () => ({}),
    configService: { get: () => ({ ENABLED: false, SAVE_DATA: { CONTACTS: true } }) },
    prismaRepository: {
      contact: { upsert: async ({ where, create, update }: any) => {
        const identity = where.remoteJid_instanceId;
        const key = JSON.stringify([identity.instanceId, identity.remoteJid]);
        const row = rows.has(key) ? { ...rows.get(key), ...update } : { ...create };
        rows.set(key, row); writes.push({ where, create, update }); return row;
      } },
      $transaction: async (operations: Promise<unknown>[]) => Promise.all(operations),
    },
    sendDataWebhook: (event: string, data: unknown) => { hooks.push({ event, data }); },
    logger: { error: (error: unknown) => { throw error; } },
  });
  service.eventHandler();
  return { service, rows, hooks, writes, invalidations, mappings,
    get: (id: string, instance = 'fixture') => rows.get(JSON.stringify([instance, id])),
    emit: async (event: string, payload: unknown) => { await receive({ [event]: payload }); await service.eventProcessingQueue; } };
}

test('native contact upsert delta preserves LID name and photo across username-only replay', async () => {
  const f = fixture();
  await f.emit('contacts.upsert', [{ id: lid, name: 'Fixture', imgUrl: 'https://example.invalid/photo' }]);
  await f.emit('contacts.upsert', [{ id: lid, username: 'fixture-user' }]);
  assert.equal(f.rows.size, 1);
  assert.equal(f.get(lid).pushName, 'Fixture');
  assert.equal(f.get(lid).profilePicUrl, 'https://example.invalid/photo');
  assert.equal(f.get(lid).username, 'fixture-user');
  assert.equal(f.get(lid).remoteJid, lid);
  assert.deepEqual(f.mappings, []);
  assert.equal(f.hooks.length, 2);
});

test('photo changed invalidates reads without clearing stored photo; removed explicitly clears it', async () => {
  const f = fixture();
  await f.emit('contacts.upsert', [{ id: lid, name: 'Fixture', imgUrl: 'https://example.invalid/photo' }]);
  await f.emit('contacts.update', [{ id: lid, imgUrl: 'changed' }]);
  assert.equal(f.get(lid).profilePicUrl, 'https://example.invalid/photo');
  assert.equal(f.hooks.at(-1).data[0].profilePictureChanged, true);
  assert.ok(f.invalidations.at(-1).methods.includes('chat.fetchProfilePictureUrl'));
  await f.emit('contacts.update', [{ id: lid, imgUrl: 'removed', username: null }]);
  assert.equal(f.get(lid).profilePicUrl, null);
  assert.equal(f.get(lid).username, null);
  assert.equal(f.get(lid).pushName, 'Fixture');
});

test('contact events without authoritative ID never invent a contact from username or phone hint', async () => {
  const f = fixture();
  await f.emit('contacts.upsert', [{ username: 'unknown', phoneNumber: pn }]);
  await f.emit('contacts.update', [{ name: 'Unknown', lid }]);
  assert.equal(f.rows.size, 0);
  assert.equal(f.writes.length, 0);
  assert.equal(f.mappings.length, 0);
});

test('explicit LID contact remains native and instance scoped; stale socket delta is ignored', async () => {
  const f = fixture();
  f.rows.set(JSON.stringify(['other', lid]), { remoteJid: lid, instanceId: 'other', pushName: 'Other' });
  await f.emit('contacts.upsert', [{ id: lid, name: 'Fixture' }]);
  assert.equal(f.get(lid).remoteJid, lid);
  assert.equal(f.get(lid, 'other').pushName, 'Other');
  assert.equal(f.get(pn), undefined);
  f.service.findSettings = async () => { f.service.client = {}; return {}; };
  await f.emit('contacts.update', [{ id: lid, name: 'Stale' }]);
  assert.equal(f.get(lid).pushName, 'Fixture');
  assert.equal(f.writes.length, 1);
});

// An explicit socket contact ID is authoritative for contact delta persistence.
// Missing IDs are not resolved from usernames or arbitrary PN hints. Native
// discovery and unified PN/LID Contact merging are not exposed by this handler;
// this fixture exercises actual delta dispatch, not upstream discovery.

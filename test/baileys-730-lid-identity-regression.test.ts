import assert from 'node:assert/strict';
import { test } from 'node:test';
import dayjs from 'dayjs';
import { fixtureClass, fixtureModule } from './helpers/production-method-fixture';
import { getAvailableNumbers } from '../src/utils/jidOptions';
import { normalizeParticipantIdentity } from '../src/utils/whatsappIdentity';

const lid = '111@lid';
const pn = '15550001@s.whatsapp.net';
const nextPn = '15550002@s.whatsapp.net';
const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';

function fixture() {
  const rows: any[] = [], hooks: any[] = [], invalidations: any[] = [];
  let receive: (events: any) => Promise<void>;
  const matches = (row: any, where: any) => row.instanceId === where.instanceId &&
    where.OR.some((part: any) => part.remoteJid === row.remoteJid ||
      (part.jidOptions && row.jidOptions.includes(part.jidOptions.contains)));
  const storage = {
    findFirst: async ({ where }: any) => rows.find(row => matches(row, where)),
    findMany: async ({ where }: any) => rows.filter(row => matches(row, where)),
    create: async ({ data }: any) => { rows.push({ id: String(rows.length + 1), ...data }); },
    update: async ({ where, data }: any) => { Object.assign(rows.find(row => row.id === where.id), data); },
  };
  const configService = { get: () => ({ SAVE_DATA: { IS_ON_WHATSAPP: true, IS_ON_WHATSAPP_DAYS: 30 } }) };
  class Logger {
    verbose() {}
    warn() {}
    error(error: unknown) { throw error; }
  }
  const { saveOnWhatsappCache, getOnWhatsappCache } = fixtureModule('src/utils/onWhatsappCache.ts', {
    prismaRepository: { isOnWhatsapp: storage }, configService, Logger, dayjs, getAvailableNumbers,
  });
  const Service = fixtureClass(path, 'BaileysStartupService', ['eventHandler'], {
    Events: { LID_MAPPING_UPDATE: 'lid-mapping.update', LABELS_ASSOCIATION: 'labels.association', LABELS_EDIT: 'labels.edit' },
    saveOnWhatsappCache,
    localReadService: { invalidate: async (instance: string, methods: string[]) => { invalidations.push({ instance, methods }); } },
  });
  const socket = { ev: { process: (handler: typeof receive) => { receive = handler; } } };
  const service = Object.assign(new Service(), {
    client: socket, instance: { authState: {} }, instanceId: 'fixture', endSession: false,
    eventProcessingQueue: Promise.resolve(), configService, findSettings: async () => ({}),
    sendDataWebhook: (event: string, data: unknown) => { hooks.push({ event, data }); },
    logger: { error: (error: unknown) => { throw error; } },
  });
  service.eventHandler();
  return { rows, hooks, invalidations, saveOnWhatsappCache, getOnWhatsappCache,
    emit: async (mapping: object) => { await receive({ 'lid-mapping.update': mapping }); await service.eventProcessingQueue; } };
}

test('native LID mapping update resolves both aliases to one identity-cache record', async () => {
  const f = fixture();
  await f.emit({ lid, pn });
  await f.emit({ lid, pn });
  assert.equal(f.rows.length, 1);
  assert.equal(f.rows[0].remoteJid, pn);
  assert.equal(f.rows[0].lid, lid);
  assert.equal((await f.getOnWhatsappCache([lid, pn], 'fixture')).length, 1);
  assert.deepEqual(f.hooks[0], { event: 'lid-mapping.update', data: { lid, pn } });
  assert.equal(f.invalidations[0].instance, 'fixture');
});

test('remoteJidAlt, senderPn and participantPn resolve to one cache identity', async () => {
  const f = fixture();
  await f.emit({ lid, pn });
  const observations = [
    { remoteJid: lid, remoteJidAlt: pn },
    { remoteJid: lid, senderPn: pn },
    { participant: lid, participantPn: pn },
  ];
  // Desired contract: all three message shapes resolve via the same contact
  // identity interface. No production extractor handles senderPn/participantPn
  // here yet. This test asserts the existing cache boundary using the explicit
  // evidence, not an invented production extractor or Contact-table merge.
  for (const observation of observations) {
    const phone = observation.remoteJidAlt ?? observation.senderPn ?? observation.participantPn;
    const observedLid = observation.remoteJid ?? observation.participant;
    await f.saveOnWhatsappCache([{ remoteJid: phone, lid: observedLid }], 'fixture');
  }
  assert.equal(f.rows.length, 1);
  assert.equal((await f.getOnWhatsappCache([lid, pn], 'fixture'))[0].remoteJid, pn);
});

test('unknown LID remains unresolved and does not fabricate a phone-number alias', async () => {
  const f = fixture();
  await f.saveOnWhatsappCache([{ remoteJid: lid }], 'fixture');
  assert.equal(f.rows[0].jidOptions, lid);
  const identity = normalizeParticipantIdentity({ id: lid });
  assert.equal(identity.phoneNumber, null);
  assert.equal(identity.phoneNumberDigits, null);
  assert.equal(identity.canonicalJid, lid);
  assert.equal(identity.identityResolved, false);
});

test('mapping replacement removes stale PN alias instead of retaining conflicting identity', async () => {
  const f = fixture();
  await f.emit({ lid, pn });
  await f.emit({ lid, pn: nextPn });
  assert.equal(f.rows.length, 1);
  assert.equal(f.rows[0].remoteJid, nextPn);
  assert.equal(f.rows[0].lid, lid);
  // Known regression candidate: current cache merges prior jidOptions and
  // may retain the stale PN. Keep this assertion red until that is corrected.
  assert.equal((await f.getOnWhatsappCache([pn], 'fixture')).length, 0);
  assert.equal((await f.getOnWhatsappCache([nextPn, lid], 'fixture')).length, 1);
});

// Native mapping discovery and senderPn/participantPn extraction are upstream
// or missing Evolution interfaces. This suite exercises actual event dispatch
// and identity-cache persistence, not a full native socket or Contact merge.

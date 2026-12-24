import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveGroupParticipantAddresses, projectGroupParticipantEvent, normalizeParticipantIdentity } from '../src/utils/whatsappIdentity';
import { selectArchivedMessage, reconcileArchivedKey, hydrateArchivedMessageSecret } from '../src/api/services/message-key.service';
import { acknowledgementTimestamps, messageArchiveStateFromStatus, mergeMessageArchiveState, isArchivedMessageDeleted } from '../src/api/services/message-archive.service';
import { scopedGroupCacheKey } from '../src/utils/app-state-cache-delta';
import { inboundEventReplayKey, RecentInboundReplayGuard } from '../src/utils/inbound-replay-guard';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const group = '120363000000000001@g.us';
const lid = '111@lid';
const pn = '15550001@s.whatsapp.net';
const unknown = '222@lid';

async function fixture() {
  const { isJidGroup, jidNormalizedUser } = await import('baileys');
  const mappings = new Map([[lid, pn], [pn, lid]]);
  const rows: any[] = [], hooks: any[] = [], calls: any[] = [];
  let receive: (events: any) => Promise<void>;
  let mode = 'pn';
  const socket = {
    user: { id: '123@s.whatsapp.net' },
    ev: { process: (handler: typeof receive) => { receive = handler; } },
    groupMetadata: async (id: string) => ({ id, addressingMode: mode, participants: [] }),
    signalRepository: { lidMapping: {
      getPNForLID: async (id: string) => { calls.push(['pn', id]); return mappings.get(id); },
      getLIDForPN: async (id: string) => { calls.push(['lid', id]); return mappings.get(id); },
    } },
    groupParticipantsUpdate: async (...args: unknown[]) => { calls.push(['mutation', ...args]); return []; },
  };
  const lookup = (where: any) => rows.find(row => row.waMessageId === where.instanceId_waMessageId.waMessageId &&
    row.instanceId === where.instanceId_waMessageId.instanceId);
  const Service = fixtureClass(path, 'BaileysStartupService', [
    'eventHandler', 'groupHandler', 'mutateGroupParticipants', 'getMessage', 'persistArchivedMessage',
  ], {
    Events: { GROUP_PARTICIPANTS_UPDATE: 'group-participants.update', MESSAGES_REACTION: 'messages.reaction',
      LABELS_ASSOCIATION: 'labels.association', LABELS_EDIT: 'labels.edit' },
    isJidGroup, jidNormalizedUser, resolveGroupParticipantAddresses, projectGroupParticipantEvent, scopedGroupCacheKey,
    groupMetadataCache: undefined, localReadService: { invalidate: async () => {} },
    selectArchivedMessage, reconcileArchivedKey, hydrateArchivedMessageSecret, acknowledgementTimestamps,
    messageArchiveStateFromStatus, mergeMessageArchiveState, isArchivedMessageDeleted, statusKind: () => undefined,
    inboundEventReplayKey,
  });
  const service = Object.assign(new Service(), {
    client: socket, instance: { authState: {} }, instanceId: 'fixture', endSession: false,
    eventProcessingQueue: Promise.resolve(), findSettings: async () => ({}),
    configService: { get: () => ({ PROVIDER: 'postgresql' }) }, inboundReplay: new RecentInboundReplayGuard(),
    findParticipants: async () => ({ participants: [{ id: lid, phoneNumber: pn }] }),
    updateGroupMetadataCache: async () => {},
    prismaRepository: { message: {
      findMany: async () => rows,
      findUnique: async ({ where }: any) => lookup(where),
      findUniqueOrThrow: async ({ where }: any) => lookup(where),
      create: async ({ data }: any) => { const row = { ...data, id: String(rows.length + 1) }; rows.push(row); return row; },
      updateMany: async ({ where, data }: any) => { const row = rows.find(row => row.id === where.id); if (!row) return { count: 0 }; Object.assign(row, data); return { count: 1 }; },
    } },
    sendDataWebhook: async (event: string, data: unknown) => { hooks.push({ event, data }); },
    logger: { error: (error: unknown) => { throw error; }, warn: () => {} },
  });
  service.eventHandler();
  return { service, socket, rows, hooks, calls, setMode: (value: string) => { mode = value; },
    emit: async (events: object) => { await receive(events); await service.eventProcessingQueue; } };
}

test('LID to PN uses native reverse lookup and deduplicates aliases for a PN group', async () => {
  const f = await fixture();
  await f.service.mutateGroupParticipants(f.socket, 'groupParticipantsUpdate', group, [lid, pn], 'promote');
  assert.deepEqual(f.calls, [['pn', lid], ['mutation', group, [pn], 'promote']]);
});

test('PN to LID uses native forward lookup and preserves LID addressing', async () => {
  const f = await fixture();
  f.setMode('lid');
  await f.service.mutateGroupParticipants(f.socket, 'groupParticipantsUpdate', group, [pn, lid], 'demote');
  assert.deepEqual(f.calls, [['lid', pn], ['mutation', group, [lid], 'demote']]);
});

test('unknown LID fails closed without inventing phone identity or dispatching a mutation', async () => {
  const f = await fixture();
  await assert.rejects(f.service.mutateGroupParticipants(f.socket, 'groupParticipantsUpdate', group, [unknown], 'add'), /could not be resolved/);
  assert.deepEqual(f.calls, [['pn', unknown]]);
  await f.emit({ 'group-participants.update': { id: group, action: 'add', participants: [unknown] } });
  const projected = f.hooks[0].data.participantsData[0];
  assert.equal(projected.phoneNumber, null);
  assert.equal(projected.canonicalJid, unknown);
  assert.equal(normalizeParticipantIdentity({ id: unknown }).identityResolved, false);
  assert.equal(f.rows.length, 0);
});

test('participant and message events retain the same explicit LID PN pair and one archive row', async () => {
  const f = await fixture();
  await f.emit({ 'group-participants.update': { id: group, action: 'add', participants: [lid, pn] } });
  const participant = f.hooks[0].data.participantsData[0];
  assert.equal(f.hooks[0].data.participantsData.length, 1);
  const key = { id: 'FIXTURE', remoteJid: group, fromMe: false, participant: lid, participantAlt: pn };
  const message = { instanceId: 'fixture', key, message: { conversation: 'Synthetic' }, messageTimestamp: 1800000000 };
  await f.service.persistArchivedMessage(message, 'WHATSAPP_EVENT');
  await f.service.persistArchivedMessage({ ...message, key: { ...key, participant: pn, participantAlt: lid } }, 'WHATSAPP_EVENT');
  await f.emit({ 'messages.reaction': [{ key: { ...key, participant: pn }, reaction: { text: 'ok' } }] });
  assert.equal(f.rows.length, 1);
  assert.equal(f.rows[0].key.participant, participant.lid);
  assert.equal(f.rows[0].key.participantAlt, participant.phoneNumber);
  assert.deepEqual(f.hooks[1].data[0].key, f.rows[0].key);
});

// Native mapping discovery is mocked at the socket store. Evolution has no
// unified contact-resolution interface across participant and message events;
// the unknown-LID assertion covers identity projection and mutation refusal,
// not Contact-table creation. Archive persistence is invoked directly as the
// existing message storage boundary, not a full messages.upsert pipeline.

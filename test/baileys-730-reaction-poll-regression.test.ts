import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { inboundEventReplayKey, RecentInboundReplayGuard } from '../src/utils/inbound-replay-guard';
import { selectArchivedMessage, hydrateArchivedMessageSecret } from '../src/api/services/message-key.service';
import { isArchivedMessageDeleted } from '../src/api/services/message-archive.service';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const lid = '111@lid';
const pn = '15550001@s.whatsapp.net';
const key = { id: 'FIXTURE', remoteJid: lid, fromMe: true };
const group = '120363000000000001@g.us';

async function fixture() {
  const { getAggregateVotesInPollMessage, jidNormalizedUser, proto } = await import('baileys');
  const hooks: any[] = [], warnings: string[] = [];
  const rows = [
    { instanceId: 'fixture', waMessageId: key.id, key: { ...key, remoteJidAlt: pn }, message: { conversation: 'Synthetic' } },
    { instanceId: 'fixture', waMessageId: 'POLL', key: { id: 'POLL', remoteJid: group, fromMe: true },
      message: { pollCreationMessage: { name: 'Fixture poll', options: [{ optionName: 'A' }, { optionName: 'B' }], selectableOptionsCount: 1 } } },
  ];
  let receive: (events: any) => Promise<void>;
  const socket = { user: { lid: '999@lid' }, ev: { process: (handler: typeof receive) => { receive = handler; } } };
  const Service = fixtureClass(path, 'BaileysStartupService', [
    'eventHandler', 'getMessage', 'projectPollAggregate', 'pollCreationForProjection',
    'isPollVoter', 'pollAuthorCandidates', 'pollChatMatches',
  ], {
    Events: { MESSAGES_REACTION: 'messages.reaction', LABELS_ASSOCIATION: 'labels.association', LABELS_EDIT: 'labels.edit' },
    inboundEventReplayKey, selectArchivedMessage, hydrateArchivedMessageSecret, isArchivedMessageDeleted,
    createHash, getAggregateVotesInPollMessage, jidNormalizedUser,
  });
  const service = Object.assign(new Service(), {
    client: socket, instance: { authState: {}, wuid: '15550009@s.whatsapp.net' }, instanceId: 'fixture',
    endSession: false, eventProcessingQueue: Promise.resolve(), findSettings: async () => ({}),
    configService: { get: () => ({ PROVIDER: 'postgresql' }) }, inboundReplay: new RecentInboundReplayGuard(),
    prismaRepository: { message: { findMany: async () => rows } },
    sendDataWebhook: async (event: string, data: unknown) => { hooks.push({ event, data }); },
    logger: { error: (error: unknown) => { throw error; }, warn: (message: string) => { warnings.push(message); } },
  });
  service.eventHandler();
  return { proto, service, rows, hooks, warnings, emit: async (events: object) => {
    await receive(events); await service.eventProcessingQueue;
  } };
}

test('reaction add and empty-text removal retain canonical LID key and suppress exact replay', async () => {
  const f = await fixture();
  for (const text of ['👍', '']) {
    const reaction = f.proto.ReactionMessage.decode(f.proto.ReactionMessage.encode({
      key: { id: 'REACTION', remoteJid: pn, fromMe: false }, text, senderTimestampMs: 1800000000000,
    }).finish());
    const event = { key: { ...key, remoteJid: pn }, reaction };
    await f.emit({ 'messages.reaction': [event, event] });
    assert.deepEqual(f.hooks.at(-1).data[0].key, f.rows[0].key);
    assert.equal(f.hooks.at(-1).data[0].reaction.text, text);
  }
  assert.equal(f.hooks.length, 2);
});

test('unknown-message reaction preserves observed key and does not invent an archive row', async () => {
  const f = await fixture();
  const unknown = { ...key, id: 'MISSING' };
  const event = { key: unknown, reaction: { key: { id: 'R', remoteJid: lid, fromMe: false }, text: '👍' } };
  await f.emit({ 'messages.reaction': [event] });
  assert.deepEqual(f.hooks, [{ event: 'messages.reaction', data: [event] }]);
  assert.equal(f.rows.length, 2);
  assert.deepEqual(f.warnings, []);
});

test('changed poll vote counts the voter only for the latest selection', async () => {
  const f = await fixture();
  const parent = { id: 'POLL', remoteJid: group, fromMe: true };
  const vote = (id: string, option: string, timestamp: number) => ({
    pollUpdateMessageKey: { id, remoteJid: group, participant: lid, fromMe: false },
    vote: { selectedOptions: [createHash('sha256').update(option).digest()] },
    senderTimestampMs: timestamp,
  });
  const result = await f.service.projectPollAggregate(parent, [
    vote('V1', 'A', 1800000000000), vote('V2', 'B', 1800000001000),
  ]);
  assert.deepEqual(result.find((option: any) => option.name === 'A').voters, []);
  assert.deepEqual(result.find((option: any) => option.name === 'B').voters, [lid]);
});

test('poll aggregation rejects unrelated chats and invalid option hashes', async () => {
  const f = await fixture();
  const result = await f.service.projectPollAggregate({ id: 'POLL', remoteJid: group, fromMe: true }, [
    { pollUpdateMessageKey: { id: 'OTHER', remoteJid: '120363000000000002@g.us', participant: lid, fromMe: false },
      vote: { selectedOptions: [createHash('sha256').update('A').digest()] } },
    { pollUpdateMessageKey: { id: 'BAD', remoteJid: group, participant: lid, fromMe: false },
      vote: { selectedOptions: [createHash('sha256').update('not an option').digest()] } },
  ]);
  assert.ok(result.every((option: any) => option.voters.length === 0));
});

// The production aggregate delegates vote accumulation to Baileys. The changed
// vote assertion exercises that actual helper, not a mock replacement algorithm.
// No standalone Evolution reaction persistence or native encrypted poll event
// generation interface exists here; this fixture verifies projection only.

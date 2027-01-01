import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

import {
  buildPollVoteMessage,
  decryptPollVote,
  generateWAMessageContent,
  isJidGroup,
  isJidNewsletter,
  jidNormalizedUser,
  proto,
} from 'baileys';

import { isArchivedMessageDeleted } from '../src/api/services/message-archive.service';
import { selectArchivedMessage } from '../src/api/services/message-key.service';
import {
  observeStoredPollContentDigest,
  prepareStoredPollVoteProof,
  StoredPollVoteProofError,
  validateStoredPollVoteRequest,
  verifiedStoredPollVoteSecret,
  verifyStoredPollVoteProof,
} from '../src/api/services/stored-poll-vote-proof.service';
import {
  CurrentStoredReceiptEvidence,
  sameStoredReceiptScope,
} from '../src/api/services/stored-message-receipt.service';
import { CampaignQueueWindowError } from '../src/campaigns/pre-transport-error';
import { validateStatusOptions } from '../src/utils/baileys-status';
import { boundedRead } from '../src/utils/bounded-read';
import { requireHistoryMembership } from '../src/utils/group-history-control';
import { isLinkedMedia } from '../src/utils/linked-media';
import { projectObservedMessageKey } from '../src/utils/native-message-evidence';
import {
  DeliveryUnknownError,
  NativeSendGate,
  PreTransportTimeoutError,
  SendBusyError,
} from '../src/utils/native-send-gate';
import { isTypedOrdinaryRecipient } from '../src/utils/typed-poll-event';
import { boundedTypingDuration } from '../src/utils/typing-duration';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const author = '15550000001@s.whatsapp.net';
const self = '15550000002@s.whatsapp.net';
const group = '120363000000000002@g.us';
const secret = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const instanceId = 'synthetic-instance';
const parentRowId = 'synthetic-stored-poll';
const parentNativeId = 'synthetic-parent-native';
const logger = {
  trace() {},
  verbose() {},
  debug() {},
  info() {},
  warn() {},
  error() {},
  child() {
    return this;
  },
};

class BadRequestException {
  constructor(...message: unknown[]) {
    throw { status: 400, error: 'Bad Request', message };
  }
}
class TooManyRequestsException {
  constructor(...message: unknown[]) {
    throw { status: 429, error: 'Too Many Requests', message };
  }
}

async function fixture(recipient = author) {
  const calls: string[] = [];
  const prepared = await generateWAMessageContent(
    { poll: { name: 'Synthetic question', values: ['A', 'B'], selectableCount: 1, messageSecret: secret } },
    { logger } as any,
  );
  const raw = {
    key: {
      id: parentNativeId,
      remoteJid: recipient,
      fromMe: false,
      ...(isJidGroup(recipient) ? { participant: author } : {}),
    },
    message: prepared,
    messageTimestamp: 123,
  };
  const makeRow = (message: typeof raw) => ({
    id: parentRowId,
    instanceId,
    waMessageId: message.key.id,
    key: { ...message.key },
    archiveOrigin: 'WHATSAPP_EVENT',
    archiveState: 'AUTHORITATIVE',
    status: 'DELIVERY_ACK',
    statusKind: null,
    messageType: 'pollCreationMessageV3',
    messageTimestamp: message.messageTimestamp,
    // Synthetic persisted archive form. Test native exact bytes vs JSON bytes
    // using the production digest, not a fixture-created authority hash.
    message: {
      pollCreationMessageV3: structuredClone(message.message.pollCreationMessageV3),
      messageContextInfo: {
        messageSecret: Buffer.from(message.message.messageContextInfo.messageSecret).toString('base64'),
      },
    },
  });
  let row: ReturnType<typeof makeRow> | undefined;
  let onBatch: (events: unknown) => Promise<void>;
  const flags = {
    block: false,
    mutateEvent: false,
    mutateAfterPacing: false,
    ownerLossAtInvocation: false,
    nativeLookupMissing: false,
    member: true,
    authorMember: true,
    announce: false,
    resultMode: 'ok' as
      | 'ok'
      | 'parent-id'
      | 'wrong-target'
      | 'wrong-direction'
      | 'wrong-parent'
      | 'error-status'
      | 'owner-loss'
      | 'exception',
  };

  const Fixture = fixtureClass(
    path,
    'BaileysStartupService',
    [
      'eventHandler',
      'storedReceiptEvidence',
      'captureStoredPollContentDigest',
      'storedReceiptScope',
      'nativeSendGate',
      'sendDeadlineMs',
      'instanceMinimumGapMs',
      'isSendReady',
      'assertSendReady',
      'getMessage',
      'failStoredPollVote',
      'baileysPollVoteStored',
      'sendRawBaileysMessageWithSafety',
      'applyOutboundPresence',
      'runNativeTransport',
      'sendBaileysMessageAfterCheck',
    ],
    {
      BAILEYS_VERSION: '7.4.0',
      TARGET_NATIVE_BAILEYS_VERSION: '7.4.0',
      process: { env: { EVOLUTION_INSTANCE_MINIMUM_INTERVAL_MS: '0', EVOLUTION_SEND_TIMEOUT_MS: '1000' } },
      Events: { LABELS_ASSOCIATION: 'labels.association', LABELS_EDIT: 'labels.edit' },
      proto,
      isArchivedMessageDeleted,
      selectArchivedMessage,
      observeStoredPollContentDigest,
      prepareStoredPollVoteProof,
      StoredPollVoteProofError,
      validateStoredPollVoteRequest,
      verifiedStoredPollVoteSecret,
      verifyStoredPollVoteProof,
      CurrentStoredReceiptEvidence,
      sameStoredReceiptScope,
      NativeSendGate,
      CampaignQueueWindowError,
      DeliveryUnknownError,
      SendBusyError,
      PreTransportTimeoutError,
      BadRequestException,
      TooManyRequestsException,
      boundedRead,
      boundedTypingDuration,
      isTypedOrdinaryRecipient,
      requireHistoryMembership,
      projectObservedMessageKey,
      isJidGroup,
      isJidNewsletter,
      jidNormalizedUser,
      isLinkedMedia,
      validateStatusOptions,
      delay: async () => {
        calls.push('pacing');
        if (flags.mutateAfterPacing && row) row.message.pollCreationMessageV3.name = 'Edited after admission';
      },
    },
  );
  const decoded: Uint8Array[][] = [];
  const sent: { jid: string; key: unknown; submittedParent: unknown }[] = [];
  const socket = {
    user: { id: self.replace('@', ':1@') },
    getStatus: () => 'open',
    ev: {
      process(fn: typeof onBatch) {
        onBatch = fn;
      },
    },
    groupMetadata: async (target: string) => {
      calls.push('group');
      return {
        id: target,
        isCommunity: false,
        isCommunityAnnounce: flags.announce,
        participants: [
          { id: flags.member ? self : '15550000002@lid' },
          { id: flags.authorMember ? author : '15550000001@lid' },
        ],
      };
    },
    presenceSubscribe: async () => undefined,
    sendPresenceUpdate: async () => undefined,
    sendMessage: async (jid: string, content: any) => {
      calls.push('native');
      if (flags.resultMode === 'exception') throw new Error('synthetic private provider detail');
      assert.deepEqual(Object.keys(content), ['pollVote']);
      assert.deepEqual(Buffer.from(content.pollVote.messageSecret), Buffer.from(secret));
      // Exact native library pure add-on builder and decryptor; this fake socket
      // does not connect or prove provider acceptance.
      const native = buildPollVoteMessage(content.pollVote, content.pollVote.messageSecret, {
        originalSender: author,
        addonSender: self,
      });
      const parent = native.pollUpdateMessage.pollCreationMessageKey;
      const decodedVote = decryptPollVote(native.pollUpdateMessage.vote as any, {
        pollCreatorJid: author,
        pollMsgId: parent.id,
        pollEncKey: content.pollVote.messageSecret,
        voterJid: self,
      });
      decoded.push(decodedVote.selectedOptions);
      assert.deepEqual(parent, raw.key);
      const key = {
        id: flags.resultMode === 'parent-id' ? parentNativeId : 'synthetic-vote-' + (sent.length + 1),
        remoteJid: flags.resultMode === 'wrong-target' ? self : jid,
        fromMe: flags.resultMode !== 'wrong-direction',
      };
      if (flags.resultMode === 'wrong-parent') parent.id = 'other-parent';
      sent.push({ jid, key, submittedParent: { ...parent } });
      if (flags.resultMode === 'owner-loss') socket.user.id = '15550000009:1@s.whatsapp.net';
      return {
        key,
        message: native,
        status:
          flags.resultMode === 'error-status' ? proto.WebMessageInfo.Status.ERROR : proto.WebMessageInfo.Status.PENDING,
      };
    },
  };

  const service = Object.assign(new Fixture(), {
    client: socket,
    sendReadinessGeneration: 1,
    pendingNotificationsSocket: socket,
    stateConnection: { state: 'open' },
    endSession: false,
    nativeStopping: false,
    instanceId,
    instance: { name: 'synthetic', wuid: self },
    eventProcessingQueue: Promise.resolve(),
    logger,
    configService: { get: () => ({ PROVIDER: 'postgresql' }) },
    findSettings: async () => {
      // The physical notify entry has already happened, but integration/DB
      // persistence has not. Mutating the shared event must not grant proof.
      if (flags.mutateEvent) raw.message.pollCreationMessageV3.name = 'Changed by integration';
      return {};
    },
    messageHandle: {
      'messages.upsert': async (
        payload: { messages: (typeof raw)[]; type: string },
        _settings: unknown,
        _failure: unknown,
        observe: any,
      ) => {
        for (const received of payload.messages) {
          row = makeRow(received);
          observe?.(row, received);
        }
      },
    },
    prismaRepository: {
      message: {
        findFirst: async ({ where }: any) => {
          calls.push('primary');
          assert.deepEqual(where, { id: parentRowId, instanceId });
          return row ? structuredClone(row) : null;
        },
        findMany: async ({ where }: any) => {
          calls.push('strict-native-lookup');
          assert.equal(where.instanceId, instanceId);
          assert.deepEqual(where.OR[0], { waMessageId: parentNativeId });
          return row && !flags.nativeLookupMissing ? [structuredClone(row)] : [];
        },
      },
    },
    localSettings: {},
    settingsTemplates: {
      resolve: async (_instance: string, target: string) => {
        calls.push('settings');
        assert.equal(target, recipient);
        return undefined;
      },
    },
    outboundSafety: {
      begin: async (_instance: string, target: string, message: any) => {
        calls.push('safety');
        assert.equal(target, recipient);
        assert.equal(Object.hasOwn(message.pollVote, 'messageSecret'), false);
        assert.equal(Object.hasOwn(message.pollVote, 'remoteJidAlt'), false);
        return flags.block
          ? { allowed: false, code: 'sender_protection_hold' }
          : { allowed: true, delayMs: 7, presence: 'composing', auditId: 'synthetic-audit' };
      },
      sent: async (_instance: string, _audit: string, id: string) => {
        assert.notEqual(id, parentNativeId);
        calls.push('audit-submitted');
      },
      failed: async (_instance: string, _audit: string, _reason: string, knownNotSent: boolean) => {
        assert.equal(knownNotSent, true);
        calls.push('audit-known-not-sent');
      },
      uncertain: async () => {
        calls.push('audit-uncertain');
      },
    },
  });
  // Preserve the actual gate. Inject owner change at its last operation
  // callback, after the awaited final check, before synchronous native call.
  const realRun = service.nativeSendGate.run.bind(service.nativeSendGate);
  service.nativeSendGate.run = (operation: () => Promise<unknown>, ...args: unknown[]) =>
    realRun(
      () => {
        if (flags.ownerLossAtInvocation) socket.user.id = '15550000009:1@s.whatsapp.net';
        return operation();
      },
      ...args,
    );
  service.eventHandler();
  return {
    service,
    raw,
    calls,
    flags,
    sent,
    decoded,
    observe: async (type = 'notify') => {
      await onBatch({ 'messages.upsert': { messages: [raw], type } });
      await service.eventProcessingQueue;
    },
  };
}

const input = { messageId: parentRowId, selectedOptions: ['B'] };
const code = (expected: string) => (error: any) =>
  error?.message?.[0]?.code === expected && error.message[0].retryable === false;

test('7.4 stored poll vote uses exact current observed parent, common safety and native encrypted vote', async () => {
  const f = await fixture();
  await f.observe();
  const result = await f.service.baileysPollVoteStored(input);
  assert.deepEqual(result, {
    method: 'pollVoteStored',
    result: { nativeMessageId: 'synthetic-vote-1', submitted: true, deliveryVerified: false },
  });
  assert.deepEqual(f.calls, [
    'primary',
    'strict-native-lookup',
    'settings',
    'safety',
    'pacing',
    'primary',
    'strict-native-lookup',
    'native',
    'audit-submitted',
  ]);
  assert.deepEqual(
    f.decoded[0].map((hash) => Buffer.from(hash).toString('hex')),
    [createHash('sha256').update('B').digest('hex')],
  );
  const clear = await f.service.baileysPollVoteStored({ ...input, selectedOptions: [] });
  assert.equal(clear.result.nativeMessageId, 'synthetic-vote-2');
  assert.deepEqual(f.decoded[1], []);

  const changedAtEntry = await fixture();
  changedAtEntry.flags.mutateEvent = true;
  await changedAtEntry.observe();
  await assert.rejects(changedAtEntry.service.baileysPollVoteStored(input), code('stored_owner_unproven'));
  assert.equal(changedAtEntry.sent.length, 0);
  assert.equal(changedAtEntry.calls.includes('safety'), false);

  const old = await fixture();
  await old.observe('append');
  await assert.rejects(old.service.baileysPollVoteStored(input), code('stored_owner_unproven'));
  assert.equal(old.calls.includes('safety'), false);

  const blocked = await fixture();
  await blocked.observe();
  blocked.flags.block = true;
  await assert.rejects(blocked.service.baileysPollVoteStored(input), code('stored_poll_vote_safety_blocked'));
  assert.equal(blocked.sent.length, 0);
  assert.equal(blocked.calls.includes('native'), false);

  const changedAfterPacing = await fixture();
  await changedAfterPacing.observe();
  changedAfterPacing.flags.mutateAfterPacing = true;
  await assert.rejects(
    changedAfterPacing.service.baileysPollVoteStored(input),
    code('stored_poll_vote_parent_changed'),
  );
  assert.equal(changedAfterPacing.sent.length, 0);
  assert.ok(changedAfterPacing.calls.includes('audit-known-not-sent'));
  assert.equal(changedAfterPacing.calls.includes('audit-uncertain'), false);

  const ownerLossAtInvocation = await fixture();
  await ownerLossAtInvocation.observe();
  ownerLossAtInvocation.flags.ownerLossAtInvocation = true;
  await assert.rejects(
    ownerLossAtInvocation.service.baileysPollVoteStored(input),
    code('stored_poll_vote_parent_changed'),
  );
  assert.ok(ownerLossAtInvocation.calls.includes('strict-native-lookup'));
  assert.equal(ownerLossAtInvocation.calls.includes('native'), false);
  assert.ok(ownerLossAtInvocation.calls.includes('audit-known-not-sent'));
  assert.equal(ownerLossAtInvocation.calls.includes('audit-uncertain'), false);
});

test('7.4 stored poll vote requires exact ordinary current group self and author and never routes a direct LID', async () => {
  const g = await fixture(group);
  await g.observe();
  g.flags.authorMember = false;
  await assert.rejects(g.service.baileysPollVoteStored(input), code('stored_poll_vote_target_unverified'));
  assert.equal(g.calls.includes('safety'), false);
  g.flags.authorMember = true;
  g.flags.announce = true;
  await assert.rejects(g.service.baileysPollVoteStored(input), code('stored_poll_vote_target_unverified'));
  g.flags.announce = false;
  const before = g.calls.filter((call) => call === 'group').length;
  const accepted = await g.service.baileysPollVoteStored(input);
  assert.equal(accepted.result.nativeMessageId, 'synthetic-vote-1');
  assert.equal(g.sent[0].jid, group);
  assert.equal(g.calls.filter((call) => call === 'group').length - before, 2);

  const lid = await fixture('15550000001@lid');
  await lid.observe();
  await assert.rejects(lid.service.baileysPollVoteStored(input), code('stored_poll_vote_target_unverified'));
  assert.equal(lid.calls.includes('safety'), false);
  const missing = await fixture();
  await missing.observe();
  missing.flags.nativeLookupMissing = true;
  await assert.rejects(missing.service.baileysPollVoteStored(input), code('stored_poll_vote_target_unverified'));
  assert.equal(missing.calls.includes('safety'), false);
});

test('7.4 stored poll vote treats malformed native submission or owner loss as uncertain before audit, with no replay', async () => {
  for (const mode of [
    'parent-id',
    'wrong-target',
    'wrong-direction',
    'wrong-parent',
    'error-status',
    'owner-loss',
    'exception',
  ] as const) {
    const f = await fixture();
    await f.observe();
    f.flags.resultMode = mode;
    await assert.rejects(f.service.baileysPollVoteStored(input), code('stored_poll_vote_outcome_unknown'));
    assert.equal(f.calls.filter((call) => call === 'native').length, 1, mode);
    assert.ok(f.calls.includes('audit-uncertain'), mode);
    assert.equal(f.calls.includes('audit-submitted'), false, mode);
  }
});

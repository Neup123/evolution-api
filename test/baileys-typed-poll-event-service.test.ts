import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  generateWAMessageContent,
  isJidGroup,
  isJidNewsletter,
  isPnUser,
  jidNormalizedUser,
  proto,
  validateEvent,
  validatePoll,
} from 'baileys';
import Long from 'long';

import { CumulativeMistakesService } from '../src/api/services/cumulative-mistakes.service';
import { applyMistakesToMessage } from '../src/api/services/mistakes-generator.service';
import { CampaignQueueWindowError } from '../src/campaigns/pre-transport-error';
import { sameStoredReceiptScope } from '../src/api/services/stored-message-receipt.service';
import { validateStatusOptions } from '../src/utils/baileys-status';
import { boundedRead } from '../src/utils/bounded-read';
import { createJid } from '../src/utils/createJid';
import { requireHistoryMembership } from '../src/utils/group-history-control';
import { hasLegacyImagePoll, isLinkedMedia, legacyImagePollContent } from '../src/utils/linked-media';
import { projectObservedMessageKey } from '../src/utils/native-message-evidence';
import { outgoingInteractiveError } from '../src/utils/native-interactive';
import {
  DELIVERY_UNKNOWN,
  DeliveryUnknownError,
  NativeSendGate,
  PreTransportTimeoutError,
  SendBusyError,
} from '../src/utils/native-send-gate';
import { newsletterMutationKey, validateNewsletterPublication } from '../src/utils/newsletter-send';
import {
  buildTypedEventContent,
  buildTypedPollContent,
  buildTypedTextPollContent,
  hasTypedPollOptions,
  isTypedOrdinaryRecipient,
  parseTypedEventRequest,
  parseTypedTextPollRequest,
  validateTypedPollRequest,
} from '../src/utils/typed-poll-event';
import { validateOutboundIdentifier } from '../src/utils/whatsappIdentity';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const recipient = '15550000001@s.whatsapp.net';
const self = '15550000002@s.whatsapp.net';
const channel = '120363000000000001@newsletter';
const group = '120363000000000002@g.us';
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
class NotFoundException {
  constructor(...message: unknown[]) {
    throw { status: 404, error: 'Not Found', message };
  }
}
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

function fixture() {
  const calls: string[] = [];
  const sent: any[] = [];
  const archive: any[] = [];
  const env = {
    EVOLUTION_INSTANCE_MINIMUM_INTERVAL_MS: '0',
    EVOLUTION_SEND_TIMEOUT_MS: '1000',
    EVOLUTION_NATIVE_NEWSLETTER: 'false',
  };
  const flags = {
    resolved: undefined as string | undefined,
    role: 'ADMIN',
    groupMember: true,
    community: false,
    announce: false,
    block: false,
    resultKeyMissing: false,
    resultErrorStatus: false,
    ownerLossAfterNative: false,
    transportFailure: undefined as Error | undefined,
  };
  const Fixture = fixtureClass(
    path,
    'BaileysStartupService',
    [
      'nativeSendGate',
      'sendDeadlineMs',
      'instanceMinimumGapMs',
      'runNativeTransport',
      'isSendReady',
      'assertSendReady',
      'storedReceiptScope',
      'sendBaileysMessageAfterCheck',
      'sendMessage',
      'sendMessageWithTyping',
      'sendRawBaileysMessageWithSafety',
      'typedPublicationReceipt',
      'rejectTypedPublication',
      'eventMessage',
      'typedPollMessage',
      'pollMessage',
    ],
    {
      BAILEYS_VERSION: '7.4.0',
      TARGET_NATIVE_BAILEYS_VERSION: '7.4.0',
      process: { env },
      CHECKED_MANUAL_CAMPAIGN_REPLY: Symbol('fixture private manual capability'),
      CHECKED_TYPED_TEXT_POLL: Symbol('fixture private checked text poll capability'),
      proto,
      BadRequestException,
      TooManyRequestsException,
      NotFoundException,
      NativeSendGate,
      sameStoredReceiptScope,
      boundedRead,
      PreTransportTimeoutError,
      DeliveryUnknownError,
      SendBusyError,
      DELIVERY_UNKNOWN,
      CampaignQueueWindowError,
      validateOutboundIdentifier,
      createJid,
      isJidGroup,
      isJidNewsletter,
      isPnUser,
      jidNormalizedUser,
      CumulativeMistakesService,
      applyMistakesToMessage,
      Long,
      requireHistoryMembership,
      hasLegacyImagePoll,
      legacyImagePollContent,
      isLinkedMedia,
      validateStatusOptions,
      newsletterMutationKey,
      validateNewsletterPublication,
      buildTypedEventContent,
      buildTypedPollContent,
      buildTypedTextPollContent,
      hasTypedPollOptions,
      isTypedOrdinaryRecipient,
      parseTypedEventRequest,
      parseTypedTextPollRequest,
      validateTypedPollRequest,
      projectObservedMessageKey,
      validateEvent,
      validatePoll,
      Events: { SEND_MESSAGE: 'send.message' },
      delay: async (ms: number) => {
        calls.push('pacing:' + ms);
      },
    },
  );
  const socket = {
    user: { id: self.replace('@', ':1@'), lid: '99999@lid' },
    getStatus: () => 'open',
    onWhatsApp: async (target: string) => {
      calls.push('live-recipient-lookup');
      return [{ exists: true, jid: flags.resolved ?? target }];
    },
    newsletterMetadata: async (_kind: string, id: string) => {
      calls.push('channel-authority');
      return { id, viewer_metadata: { role: flags.role } };
    },
    groupMetadata: async (id: string) => {
      calls.push('fresh-group');
      return {
        id,
        subject: 'synthetic ordinary group',
        isCommunity: flags.community,
        isCommunityAnnounce: flags.announce,
        participants: [{ id: flags.groupMember ? self : '15550000002@lid' }],
      };
    },
    sendMessage: async (jid: string, content: any, options: any) => {
      calls.push('native');
      if (flags.transportFailure) throw flags.transportFailure;
      // Exact installed Baileys offline generator, not a connected socket.
      const native = await generateWAMessageContent(content, { logger } as any);
      const key = {
        id: flags.resultKeyMissing ? undefined : 'synthetic-' + (sent.length + 1),
        remoteJid: jid,
        fromMe: true,
      };
      sent.push({ jid, content, options, native, key });
      if (flags.ownerLossAfterNative) socket.user.id = '15550000009:1@s.whatsapp.net';
      return {
        key,
        message: native,
        messageTimestamp: 123,
        status: flags.resultErrorStatus ? proto.WebMessageInfo.Status.ERROR : proto.WebMessageInfo.Status.PENDING,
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
    instanceId: 'fixture',
    instance: { name: 'fixture', wuid: self },
    localSettings: {},
    localWebhook: { enabled: false },
    localChatwoot: { enabled: false },
    logger,
    settingsTemplates: {
      resolve: async (_instance: string, target: string, template?: string) => {
        calls.push('settings:' + target + ':' + (template ?? ''));
        return undefined;
      },
    },
    outboundSafety: {
      preflightBlockCode: () => undefined,
      begin: async (_instance: string, target: string) => {
        calls.push('safety:' + target);
        return flags.block
          ? { allowed: false, code: 'sender_protection_hold', retryAfterSeconds: 30 }
          : { allowed: true, delayMs: 7, presence: 'composing', auditId: 'synthetic-audit' };
      },
      sent: async () => {
        calls.push('accepted');
      },
      failed: async () => {
        calls.push('failed');
      },
      uncertain: async () => {
        calls.push('uncertain');
      },
    },
    whatsappNumber: async ({ numbers }: { numbers: string[] }) => {
      calls.push('recipient-lookup');
      return [{ exists: true, jid: flags.resolved ?? createJid(numbers[0]) }];
    },
    applyOutboundPresence: async (_recipient: string, ms: number) => {
      calls.push('pacing:' + ms);
    },
    configService: {
      get: (name: string) => (name === 'DATABASE' ? { SAVE_DATA: { NEW_MESSAGE: true } } : { ENABLED: false }),
    },
    prismaRepository: {},
    prepareMessage: (message: unknown) => message,
    persistArchivedMessage: async (message: unknown, origin: string) => {
      calls.push('archive:' + origin);
      archive.push(message);
      return { id: 'synthetic-db-row' };
    },
    sendDataWebhook: async () => {
      calls.push('webhook');
    },
  });
  return { service, env, flags, calls, sent, archive };
}

const poll = { number: recipient, name: 'Synthetic question', selectableCount: 1, values: ['A', 'B'] };
const event = {
  number: recipient,
  name: 'Synthetic event',
  description: 'Fixture detail',
  startDate: '2027-01-02T18:00:00+02:00',
  endDate: '2027-01-02T19:00:00+02:00',
  extraGuestsAllowed: true,
  reminderOffsetSec: 120,
  delay: 3,
  settingsTemplateId: 'fixture-template',
};
const code = (expected: string) => (error: any) => error?.message?.[0]?.code === expected;

test('7.4 typed poll and event creations use existing guarded paths, real native content and bounded acceptance', async () => {
  const f = fixture();
  const ordinary = await f.service.pollMessage({ ...poll, number: '15550000001' });
  const explicitFalse = await f.service.pollMessage({ ...poll, number: '15550000001', allowAddOption: false });
  // Unmodified legacy response/path, including its established archive shape.
  assert.ok(ordinary.message.pollCreationMessageV3);
  assert.ok(explicitFalse.message.pollCreationMessageV3);
  assert.equal(Object.hasOwn(ordinary, 'deliveryVerified'), false);
  assert.equal(Object.hasOwn(explicitFalse, 'deliveryVerified'), false);
  const added = await f.service.pollMessage({
    ...poll,
    allowAddOption: true,
    delay: 2,
    settingsTemplateId: 'fixture-template',
  });
  assert.deepEqual(added, { key: f.sent[2].key, accepted: true, deliveryVerified: false });
  assert.equal(f.sent[2].native.pollCreationMessageV6.allowAddOption, true);
  assert.deepEqual(
    f.sent[2].native.pollCreationMessageV6.options.map((option: any) => option.optionName),
    ['A', 'B'],
  );
  assert.equal(Object.hasOwn(added, 'message'), false);
  assert.equal(Object.hasOwn(added, 'messageId'), false);

  const created = await f.service.eventMessage(event);
  const nativeEvent = f.sent[3].native.eventMessage;
  assert.ok(nativeEvent);
  assert.ok(f.sent[3].content.event.startDate instanceof Date);
  assert.ok(f.sent[3].content.event.endDate instanceof Date);
  assert.equal(Object.hasOwn(f.sent[3].content, 'forward'), false);
  assert.equal(Number(nativeEvent.startTime), Date.parse('2027-01-02T16:00:00Z') / 1000);
  assert.equal(Number(nativeEvent.endTime), Date.parse('2027-01-02T17:00:00Z') / 1000);
  assert.equal(nativeEvent.extraGuestsAllowed, true);
  assert.equal(Number(nativeEvent.reminderOffsetSec), 120);
  assert.deepEqual(created, { key: f.sent[3].key, accepted: true, deliveryVerified: false });
  assert.equal(f.calls.filter((call) => call === 'native').length, 4);
  assert.equal(f.calls.filter((call) => call === 'archive:LOCAL_OUTBOUND').length, 4);
  assert.equal(f.calls.filter((call) => call === 'pacing:7').length, 4);
  assert.ok(f.calls.includes('settings:' + recipient + ':fixture-template'));

  // Existing guarded channel path stays default-off and cannot publish on
  // a non-admin account. No ordinary number resolution of @newsletter.
  const quiz = { ...poll, number: channel, correctAnswer: 'B' };
  await assert.rejects(f.service.pollMessage(quiz), code('baileys_operation_failed'));
  assert.equal(f.calls.filter((call) => call === 'channel-authority').length, 0);
  f.env.EVOLUTION_NATIVE_NEWSLETTER = 'true';
  f.flags.role = 'SUBSCRIBER';
  await assert.rejects(f.service.pollMessage(quiz), code('baileys_operation_failed'));
  assert.equal(f.sent.length, 4);
  f.flags.role = 'ADMIN';
  const channelQuiz = await f.service.pollMessage(quiz);
  const nativeQuiz = f.sent[4].native.pollCreationMessageV3;
  assert.equal(nativeQuiz.pollType, proto.Message.PollType.QUIZ);
  assert.equal(nativeQuiz.correctAnswer.optionName, 'B');
  assert.equal(f.sent[4].jid, channel);
  assert.equal(f.sent[4].options.awaitServerAck, true);
  assert.deepEqual(channelQuiz, { key: f.sent[4].key, accepted: true, deliveryVerified: false });
  assert.equal(f.calls.filter((call) => call === 'recipient-lookup').length, 2);
  assert.equal(f.calls.filter((call) => call === 'live-recipient-lookup').length, 2);
  assert.equal(f.calls.filter((call) => call === 'archive:LOCAL_OUTBOUND').length, 5);
});

test('7.4 typed publication refuses remapped recipient, unproven group and hard policy without native send', async () => {
  const f = fixture();
  f.flags.resolved = '15550000001@lid';
  await assert.rejects(f.service.eventMessage(event), code('typed_recipient_unverified'));
  await assert.rejects(f.service.pollMessage({ ...poll, allowAddOption: true }), code('typed_recipient_unverified'));
  assert.equal(f.calls.filter((call) => call.startsWith('safety:')).length, 0);
  assert.equal(f.sent.length, 0);
  f.flags.resolved = undefined;
  // Same socket object, changed receiving account during the live lookup.
  // This cannot inherit previously captured current-owner proof.
  const actualLookup = f.service.client.onWhatsApp;
  const originalOwner = f.service.client.user.id;
  f.service.client.onWhatsApp = async (target: string) => {
    f.service.client.user.id = '15550000009:1@s.whatsapp.net';
    return [{ exists: true, jid: target }];
  };
  await assert.rejects(f.service.eventMessage(event), code('baileys_connection_unavailable'));
  f.service.client.user.id = originalOwner;
  f.service.client.onWhatsApp = actualLookup;
  assert.equal(f.calls.filter((call) => call.startsWith('safety:')).length, 0);
  assert.equal(f.sent.length, 0);
  const proofCount = f.calls.filter((call) => call === 'live-recipient-lookup').length;
  await assert.rejects(f.service.eventMessage({ ...event, number: '99999@lid' }));
  assert.equal(f.calls.filter((call) => call === 'live-recipient-lookup').length, proofCount);
  f.flags.groupMember = false;
  await assert.rejects(f.service.eventMessage({ ...event, number: group }), code('typed_group_unverified'));
  assert.ok(f.calls.includes('fresh-group'));
  assert.equal(f.calls.filter((call) => call.startsWith('safety:')).length, 0);
  assert.equal(f.sent.length, 0);
  f.flags.groupMember = true;
  f.flags.announce = true;
  await assert.rejects(
    f.service.pollMessage({ ...poll, number: group, allowAddOption: true }),
    code('typed_group_unverified'),
  );
  assert.equal(f.sent.length, 0);
  f.flags.announce = false;
  f.flags.block = true;
  await assert.rejects(
    f.service.eventMessage(event),
    (error: any) =>
      error.status === 429 &&
      error.message[0].code === 'sender_protection_hold' &&
      error.message[0].retryAfterSeconds === 30,
  );
  assert.equal(f.sent.length, 0);
  f.flags.block = false;
  const beforeGroupReads = f.calls.filter((call) => call === 'fresh-group').length;
  const accepted = await f.service.eventMessage({ ...event, number: group });
  assert.equal(f.calls.filter((call) => call === 'fresh-group').length - beforeGroupReads, 2);
  assert.deepEqual(accepted, { key: f.sent[0].key, accepted: true, deliveryVerified: false });
  assert.equal(f.sent[0].jid, group);
});

test('7.4 typed publication maps ambiguous native outcome without replay or provider details', async () => {
  const f = fixture();
  f.env.EVOLUTION_NATIVE_NEWSLETTER = 'true';
  const quiz = { ...poll, number: channel, correctAnswer: 'B' };
  f.flags.transportFailure = new DeliveryUnknownError();
  await assert.rejects(
    f.service.pollMessage(quiz),
    (error: any) => error.message[0].code === DELIVERY_UNKNOWN && error.message[0].retryable === false,
  );
  assert.equal(f.calls.filter((call) => call === 'native').length, 1);
  assert.ok(f.calls.includes('uncertain'));
  f.flags.transportFailure = undefined;
  f.flags.resultKeyMissing = true;
  await assert.rejects(
    f.service.eventMessage(event),
    (error: any) => error.message[0].code === DELIVERY_UNKNOWN && error.message[0].retryable === false,
  );
  assert.equal(f.calls.filter((call) => call === 'native').length, 2);
  assert.equal(f.calls.filter((call) => call === 'uncertain').length, 2);
  assert.equal(f.calls.includes('accepted'), false);
});

test('7.4 generic send and relay refuse newly native typed poll and parent operations without blocking historical content', () => {
  for (const payload of [
    { poll: { name: 'Q', values: ['A', 'B'], allowAddOption: true } },
    { poll: { name: 'Q', values: ['A', 'B'], correctAnswer: 'A' } },
    { poll: { hideParticipantName: true } },
    { eventEdit: { key: { id: 'fixture' }, isCancelled: true } },
    { editCaption: { key: { id: 'fixture' }, caption: 'fixture' } },
    { comment: { key: { id: 'fixture' }, text: 'fixture' } },
    { forward: { message: { pollCreationMessageV6: { allowAddOption: true } } } },
    { ephemeralMessage: { message: { pollCreationMessageV3: { pollType: 1 } } } },
    { secretEncryptedMessage: { secretEncType: 'EVENT_EDIT', encPayload: 'fixture' } },
    { protocolMessage: { editedMessage: { eventMessage: { name: 'fixture' } } } },
  ]) {
    for (const method of ['sendMessage', 'relayMessage'] as const)
      assert.match(outgoingInteractiveError(method, payload) ?? '', /not admitted/);
  }
  for (const payload of [
    { poll: { name: 'Old poll', values: ['A', 'B'] } },
    { event: { name: 'Old event' } },
    { addPollOption: { key: { id: 'fixture' }, optionName: 'C' } },
    { pollVote: { key: { id: 'fixture' }, selectedOptions: ['A'] } },
    { eventResponse: { key: { id: 'fixture' }, response: 'going' } },
    { pollCreationMessageV3: { name: 'Old poll', correctAnswer: null, allowAddOption: false } },
    { text: 'fixture', contextInfo: { quotedMessage: { pollCreationMessageV6: { allowAddOption: true } } } },
  ]) {
    assert.equal(outgoingInteractiveError('sendMessage', payload), undefined);
    assert.equal(outgoingInteractiveError('relayMessage', payload), undefined);
  }
});

test('7.4 new typed event, add-option poll and channel quiz fence exact owner at synchronous native invocation', async () => {
  for (const kind of ['event', 'add-option', 'quiz'] as const) {
    const f = fixture();
    f.env.EVOLUTION_NATIVE_NEWSLETTER = 'true';
    // Mutate same-socket owner after awaited pretransport checks, exactly
    // at the actual gate operation callback. No provider/socket replacement
    // or generation reset can hide the missing synchronous owner fence.
    const realRun = f.service.nativeSendGate.run.bind(f.service.nativeSendGate);
    f.service.nativeSendGate.run = (operation: () => Promise<unknown>, ...args: unknown[]) =>
      realRun(
        () => {
          f.service.client.user.id = '15550000009:1@s.whatsapp.net';
          return operation();
        },
        ...args,
      );
    const attempt =
      kind === 'event'
        ? f.service.eventMessage(event)
        : kind === 'add-option'
          ? f.service.pollMessage({ ...poll, allowAddOption: true })
          : f.service.pollMessage({ ...poll, number: channel, correctAnswer: 'B' });
    await assert.rejects(attempt, code('baileys_connection_unavailable'));
    assert.equal(f.calls.filter((call) => call === 'native').length, 0, kind);
    assert.ok(f.calls.includes('failed'), kind);
    assert.equal(f.calls.includes('uncertain'), false, kind);
  }
});

test('7.4 checked standard text poll preserves native flag semantics, exact owner policy and verified pre-audit receipt', async () => {
  const f = fixture();
  // Existing plain endpoint must not implicitly enter the new checked lane
  // or change its established raw result when the flag is absent or false.
  const legacy = await f.service.pollMessage({ ...poll, number: '15550000001' });
  assert.ok(legacy.message.pollCreationMessageV3);
  assert.equal(Object.hasOwn(legacy, 'deliveryVerified'), false);
  assert.equal(f.calls.filter((call) => call === 'recipient-lookup').length, 1);
  assert.equal(f.calls.filter((call) => call === 'live-recipient-lookup').length, 0);

  const omitted = await f.service.typedPollMessage(poll);
  const explicitFalse = await f.service.typedPollMessage({ ...poll, allowAddOption: false });
  const explicitTrue = await f.service.typedPollMessage({ ...poll, allowAddOption: true });
  for (const [result, index] of [
    [omitted, 1],
    [explicitFalse, 2],
    [explicitTrue, 3],
  ] as const) {
    assert.deepEqual(result, { key: f.sent[index].key, accepted: true, deliveryVerified: false });
    assert.equal(Object.hasOwn(result, 'message'), false);
  }
  for (const index of [1, 2]) {
    assert.ok(f.sent[index].native.pollCreationMessageV3);
    assert.equal(Object.hasOwn(f.sent[index].content.poll, 'allowAddOption'), false);
    assert.notEqual(f.sent[index].native.pollCreationMessageV3.allowAddOption, true);
    assert.ok(!f.sent[index].native.pollCreationMessageV6);
  }
  assert.equal(f.sent[3].native.pollCreationMessageV6.allowAddOption, true);
  assert.equal(f.calls.filter((call) => call === 'live-recipient-lookup').length, 3);
  assert.equal(f.calls.filter((call) => call === 'recipient-lookup').length, 1);
  assert.equal(f.calls.filter((call) => call === 'archive:LOCAL_OUTBOUND').length, 4);

  const multi = await f.service.typedPollMessage({ ...poll, selectableCount: 0 });
  assert.deepEqual(multi, { key: f.sent[4].key, accepted: true, deliveryVerified: false });
  assert.ok(f.sent[4].native.pollCreationMessage);
  assert.equal(f.sent[4].native.pollCreationMessage.selectableOptionsCount, 0);

  const refused = fixture();
  refused.flags.resolved = '15550000001@lid';
  await assert.rejects(refused.service.typedPollMessage(poll), code('typed_recipient_unverified'));
  assert.equal(
    refused.calls.some((call) => call.startsWith('safety:')),
    false,
  );
  refused.flags.resolved = undefined;
  refused.flags.groupMember = false;
  await assert.rejects(refused.service.typedPollMessage({ ...poll, number: group }), code('typed_group_unverified'));
  refused.flags.groupMember = true;
  const beforeGroup = refused.calls.filter((call) => call === 'fresh-group').length;
  const groupResult = await refused.service.typedPollMessage({ ...poll, number: group });
  assert.deepEqual(groupResult, { key: refused.sent[0].key, accepted: true, deliveryVerified: false });
  assert.equal(refused.calls.filter((call) => call === 'fresh-group').length - beforeGroup, 2);
  refused.flags.block = true;
  await assert.rejects(
    refused.service.typedPollMessage(poll),
    (error: any) => error?.status === 429 && error.message[0].code === 'sender_protection_hold',
  );
  assert.equal(refused.calls.filter((call) => call === 'native').length, 1);
  await assert.rejects(refused.service.typedPollMessage({ ...poll, messageSecret: 'not admitted' }));
  assert.equal(refused.calls.filter((call) => call === 'native').length, 1);

  // The actual common typed transport must not misrecord an invalid native
  // submission as SENT. The same concrete gap is closed for the previous
  // direct add-option and event lanes, while plain legacy stays unchanged.
  for (const kind of ['checked-standard', 'add-option', 'event'] as const) {
    for (const mode of ['key-missing', 'native-error', 'owner-loss'] as const) {
      const bad = fixture();
      bad.flags.resultKeyMissing = mode === 'key-missing';
      bad.flags.resultErrorStatus = mode === 'native-error';
      bad.flags.ownerLossAfterNative = mode === 'owner-loss';
      const result =
        kind === 'checked-standard'
          ? bad.service.typedPollMessage(poll)
          : kind === 'add-option'
            ? bad.service.pollMessage({ ...poll, allowAddOption: true })
            : bad.service.eventMessage(event);
      await assert.rejects(
        result,
        (error: any) => error?.message?.[0]?.code === DELIVERY_UNKNOWN && error.message[0].retryable === false,
      );
      assert.equal(bad.calls.filter((call) => call === 'native').length, 1, kind + ':' + mode);
      assert.ok(bad.calls.includes('uncertain'), kind + ':' + mode);
      assert.equal(bad.calls.includes('accepted'), false, kind + ':' + mode);
      assert.equal(bad.archive.length, 0, kind + ':' + mode);
    }
  }
});

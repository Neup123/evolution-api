import assert from 'node:assert/strict';
import { test } from 'node:test';

import { generateWAMessageContent, isJidGroup, jidNormalizedUser, proto } from 'baileys';
import { makeEventBuffer } from 'baileys/lib/Utils/event-buffer.js';
import Long from 'long';

import { CumulativeMistakesService } from '../src/api/services/cumulative-mistakes.service';
import { applyMistakesToMessage } from '../src/api/services/mistakes-generator.service';
import {
  CHECKED_MANUAL_CAMPAIGN_REPLY,
  CHECKED_STORED_LOCATION_REQUEST,
  isStoredLocationNativeMessageId,
} from '../src/api/services/outbound-safety.service';
import {
  prepareStoredLocationRequestProof,
  StoredLocationRequestProofError,
  verifyStoredLocationRequestProof,
} from '../src/api/services/stored-location-request-proof.service';
import {
  captureStoredLocationInboundEvidence,
  CurrentStoredReceiptEvidence,
  sameStoredReceiptScope,
} from '../src/api/services/stored-message-receipt.service';
import { CampaignQueueWindowError } from '../src/campaigns/pre-transport-error';
import { BadRequestException, NotFoundException, TooManyRequestsException } from '../src/exceptions';
import { boundedRead } from '../src/utils/bounded-read';
import { createJid } from '../src/utils/createJid';
import { requireHistoryMembership } from '../src/utils/group-history-control';
import { projectObservedMessageKey } from '../src/utils/native-message-evidence';
import {
  DELIVERY_UNKNOWN,
  DeliveryUnknownError,
  NativeSendGate,
  PreTransportTimeoutError,
  SendBusyError,
} from '../src/utils/native-send-gate';
import { isTypedOrdinaryRecipient } from '../src/utils/typed-poll-event';
import { validateOutboundIdentifier } from '../src/utils/whatsappIdentity';
import {
  baileysStoredLocationRequestErrorDetail,
  parseBaileysStoredLocationRequest,
} from '../src/validate/baileys.schema';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const recipient = '15550000001@s.whatsapp.net';
const self = '15550000002@s.whatsapp.net';
const other = '15550000003@s.whatsapp.net';
const selfLid = '900001:2@lid';
const parentId = 'synthetic-inbound-native-id';
const request = { messageId: 'fixture-inbound-row', confirmRequest: true };
const logger = {
  trace() {},
  verbose() {},
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
  child() {
    return this;
  },
};

function fixture() {
  const calls: string[] = [];
  const sent: { jid: string; content: unknown; options: unknown; native: any }[] = [];
  const timestamp = Math.floor(Date.now() / 1000) - 5;
  const key = {
    id: parentId,
    remoteJid: recipient,
    remoteJidAlt: '900002@lid',
    addressingMode: 'pn',
    fromMe: false,
  };
  let parentRow: any = {
    id: request.messageId,
    instanceId: 'fixture-instance',
    key: { ...key },
    waMessageId: parentId,
    remoteJid: recipient,
    remoteJidAlt: key.remoteJidAlt,
    status: null,
    statusKind: null,
    archiveOrigin: 'WHATSAPP_EVENT',
    archiveState: 'AUTHORITATIVE',
    messageTimestamp: timestamp,
    messageType: 'conversation',
    message: { conversation: 'Synthetic incoming message' },
  };
  let reads = 0;
  let service: any;
  let releaseQueue!: () => void;
  const blockedQueue = new Promise<void>((resolve) => {
    releaseQueue = resolve;
  });
  const flags = {
    remapped: false,
    parentChanged: false,
    warmLost: false,
    preflightTransient: false,
    safetyCode: undefined as string | undefined,
    nativeFailure: undefined as Error | undefined,
    nativeSameId: false,
    nativeWrongRecipient: false,
    nativeWrongType: false,
    nativeErrorStatus: false,
    ownerAfterNative: false,
    archiveFailure: false,
    finalizeStale: false,
    ownerAfterCommit: false,
  };
  const changeOwner = () => {
    socket.user.id = other.replace('@', ':1@');
    service.instance.wuid = other;
  };
  const socket = {
    user: { id: self.replace('@', ':1@'), lid: selfLid },
    getStatus: () => 'open',
    ev: makeEventBuffer(logger as any),
    async onWhatsApp(target: string) {
      calls.push('live-PN');
      assert.equal(target, recipient);
      return [{ exists: true, jid: flags.remapped ? other : target }];
    },
    async sendMessage(jid: string, content: any, options: unknown) {
      calls.push('native');
      assert.equal(jid, recipient);
      assert.deepEqual(content, { requestLocation: true });
      assert.deepEqual(options, {});
      if (flags.nativeFailure) throw flags.nativeFailure;
      // Exact installed Baileys offline generator, never a provider connection.
      const native = await generateWAMessageContent(
        flags.nativeWrongType ? { text: 'Synthetic unrelated result' } : content,
        { logger } as any,
      );
      sent.push({ jid, content, options, native });
      if (flags.ownerAfterNative) changeOwner();
      return {
        key: {
          id: flags.nativeSameId ? parentId : 'synthetic-location-' + sent.length,
          remoteJid: flags.nativeWrongRecipient ? other : jid,
          fromMe: true,
        },
        message: native,
        messageTimestamp: timestamp + 1,
        status: flags.nativeErrorStatus ? proto.WebMessageInfo.Status.ERROR : proto.WebMessageInfo.Status.PENDING,
      };
    },
  };
  const Fixture = fixtureClass(
    path,
    'BaileysStartupService',
    [
      'storedReceiptEvidence',
      'statusMuteOwnerJid',
      'statusMuteSelfLid',
      'statusMuteObservationScope',
      'eventHandler',
      'captureStoredLocationInboundObservation',
      'nativeSendGate',
      'sendDeadlineMs',
      'instanceMinimumGapMs',
      'runNativeTransport',
      'isSendReady',
      'assertSendReady',
      'storedReceiptScope',
      'sendBaileysMessageAfterCheck',
      'sendBaileysMessageAfterChecks',
      'sendMessage',
      'sendMessageWithTyping',
      'typedPublicationReceipt',
      'failStoredLocationRequest',
      'checkStoredLocationAdmissionFailure',
      'requestLocationMessage',
    ],
    {
      BAILEYS_VERSION: '7.4.0',
      TARGET_NATIVE_BAILEYS_VERSION: '7.4.0',
      process: { env: { EVOLUTION_INSTANCE_MINIMUM_INTERVAL_MS: '0', EVOLUTION_SEND_TIMEOUT_MS: '2000' } },
      CHECKED_MANUAL_CAMPAIGN_REPLY,
      CHECKED_STORED_LOCATION_REQUEST,
      CHECKED_TYPED_TEXT_POLL: Symbol('fixture private checked text poll capability'),
      CurrentStoredReceiptEvidence,
      captureStoredLocationInboundEvidence,
      prepareStoredLocationRequestProof,
      verifyStoredLocationRequestProof,
      StoredLocationRequestProofError,
      sameStoredReceiptScope,
      parseBaileysStoredLocationRequest,
      baileysStoredLocationRequestErrorDetail,
      isStoredLocationNativeMessageId,
      proto,
      Long,
      BadRequestException,
      TooManyRequestsException,
      NotFoundException,
      NativeSendGate,
      boundedRead,
      PreTransportTimeoutError,
      DeliveryUnknownError,
      SendBusyError,
      DELIVERY_UNKNOWN,
      CampaignQueueWindowError,
      validateOutboundIdentifier,
      createJid,
      isJidGroup,
      jidNormalizedUser,
      requireHistoryMembership,
      CumulativeMistakesService,
      applyMistakesToMessage,
      isTypedOrdinaryRecipient,
      projectObservedMessageKey,
      Events: {
        SEND_MESSAGE: 'send.message',
        LABELS_ASSOCIATION: 'labels.association',
        LABELS_EDIT: 'labels.edit',
      },
    },
  );
  service = Object.assign(new Fixture(), {
    client: socket,
    selectedProviderSocket: { socket, instanceId: 'fixture-instance' },
    sendReadinessGeneration: 1,
    pendingNotificationsSocket: socket,
    stateConnection: { state: 'open' },
    endSession: false,
    nativeStopping: false,
    instanceId: 'fixture-instance',
    instance: { name: 'fixture', wuid: self, authState: {} },
    // This textless lane must not start a cumulative character stream.
    localSettings: { mistakesGenerator: { enabled: true, mode: 'cumulative', charactersPerMistake: 5 } },
    localWebhook: { enabled: false },
    localChatwoot: { enabled: false },
    logger,
    eventProcessingQueue: blockedQueue,
    findSettings: async () => ({}),
    messageHandle: {
      'messages.upsert': async (
        payload: any,
        _settings: unknown,
        _failure: unknown,
        observe?: (row: unknown, observed: unknown) => void,
      ) => {
        // Exact production event entry/callback; synthetic archive-write
        // result, never a live database or real incoming account.
        observe?.(parentRow, payload.messages[0]);
      },
    },
    settingsTemplates: {
      resolve: async (instance: string, target: string, template?: string) => {
        assert.equal(instance, 'fixture-instance');
        assert.equal(target, recipient);
        assert.equal(template, undefined);
        calls.push('settings');
        return undefined;
      },
    },
    outboundSafety: {
      preflightBlockCode: () => (flags.preflightTransient ? 'quiet_hours' : undefined),
      begin: async (...args: unknown[]) => {
        calls.push('begin');
        assert.equal(args[0], 'fixture-instance');
        assert.equal(args[1], recipient);
        assert.deepEqual(args[2], { requestLocation: true });
        assert.deepEqual(args.slice(4, 7), [undefined, undefined, undefined]);
        assert.deepEqual(args[7], { marker: CHECKED_STORED_LOCATION_REQUEST, inboundTimestamp: timestamp });
        return flags.safetyCode
          ? { allowed: false, code: flags.safetyCode }
          : {
              allowed: true,
              auditId: 'synthetic-location-audit',
              delayMs: 0,
              presence: 'composing',
              storedLocationEngagementDeadline: Date.now() + 60_000,
            };
      },
      verifyStoredLocationRequestEngagement: async (
        instance: string,
        target: string,
        admission: unknown,
        deadline: number,
      ) => {
        calls.push('warm-final');
        assert.equal(instance, 'fixture-instance');
        assert.equal(target, recipient);
        assert.deepEqual(admission, { marker: CHECKED_STORED_LOCATION_REQUEST, inboundTimestamp: timestamp });
        return flags.warmLost ? undefined : deadline;
      },
      sent: async () => {
        calls.push('legacy-sent');
        throw new Error('Stored request must not finalize through legacy sent');
      },
      failed: async (_instance: string, _auditId: string, _reason: string, knownNotSent: boolean) => {
        assert.equal(knownNotSent, true);
        calls.push('failed');
      },
      uncertain: async () => {
        calls.push('uncertain');
      },
      finalizeStoredLocationRequest: async (
        instance: string,
        target: string,
        auditId: string,
        nativeId: string,
        assertCurrent: () => void,
      ) => {
        calls.push('finalize');
        assert.equal(instance, 'fixture-instance');
        assert.equal(target, recipient);
        assert.equal(auditId, 'synthetic-location-audit');
        assert.equal(nativeId, 'synthetic-location-1');
        assertCurrent();
        if (flags.finalizeStale) {
          changeOwner();
          assertCurrent();
        }
        calls.push('finalize-committed');
        if (flags.ownerAfterCommit) changeOwner();
      },
    },
    whatsappNumber: async () => {
      calls.push('legacy-recipient-lookup');
      throw new Error('No cached/alias recipient lookup');
    },
    applyOutboundPresence: async (_target: string, duration: number) => {
      assert.equal(duration, 0);
      calls.push('pacing');
    },
    configService: {
      get: (name: string) => (name === 'DATABASE' ? { SAVE_DATA: { NEW_MESSAGE: true } } : { ENABLED: false }),
    },
    prismaRepository: {
      message: {
        async findFirst({ where, select }: any) {
          calls.push('parent');
          assert.deepEqual(where, { id: request.messageId, instanceId: 'fixture-instance' });
          assert.equal(Object.hasOwn(select, 'message'), false);
          assert.equal(select.messageTimestamp, true);
          assert.equal(select.remoteJid, true);
          reads++;
          if (flags.parentChanged && reads > 1)
            return { ...parentRow, messageTimestamp: parentRow.messageTimestamp - 1 };
          return parentRow;
        },
      },
    },
    prepareMessage: (message: unknown) => message,
    persistArchivedMessage: async (_message: unknown, origin: string) => {
      assert.equal(origin, 'LOCAL_OUTBOUND');
      calls.push('archive');
      if (flags.archiveFailure) throw new Error('Synthetic local archive failure');
      return { id: 'synthetic-outbound-row' };
    },
    sendDataWebhook: async () => {
      calls.push('webhook');
    },
  });
  service.eventHandler();
  async function observe(type: 'notify' | 'append' = 'notify', mismatch = false) {
    const received = {
      key: { ...key },
      message: { conversation: 'Synthetic physical inbound' },
      messageTimestamp: Long.fromNumber(timestamp),
    };
    socket.ev.emit('messages.upsert', { type, messages: [received] } as any);
    // Mutate the physical event object only after its synchronous entry.
    // The independently persisted snapshot must still match the original.
    received.key.remoteJid = other;
    received.messageTimestamp = Long.fromNumber(timestamp - 1);
    if (mismatch) parentRow = { ...parentRow, messageTimestamp: timestamp - 1 };
    releaseQueue();
    await service.eventProcessingQueue;
    calls.length = 0;
  }
  async function close() {
    releaseQueue();
    await service.eventProcessingQueue;
    socket.ev.destroy();
  }
  return { service, socket, flags, calls, sent, observe, close, changeOwner };
}

const code = (expected: string) => (error: any) => error?.message?.[0]?.code === expected;

test('7.4 stored location request uses physical inbound proof, checked native content and one final acceptance', async () => {
  const success = fixture();
  try {
    await success.observe();
    const result = await success.service.requestLocationMessage(request);
    assert.deepEqual(result, { nativeMessageId: 'synthetic-location-1', submitted: true, deliveryVerified: false });
    assert.equal(success.sent.length, 1);
    assert.ok(success.sent[0].native.requestLocationMessage);
    assert.equal(Object.hasOwn(success.sent[0].native, 'locationMessage'), false);
    assert.equal(Object.hasOwn(success.sent[0].native, 'conversation'), false);
    assert.deepEqual(success.calls, [
      'parent',
      'settings',
      'live-PN',
      'begin',
      'pacing',
      'settings',
      'warm-final',
      'parent',
      'native',
      'archive',
      'webhook',
      'finalize',
      'finalize-committed',
    ]);
  } finally {
    await success.close();
  }

  for (const mode of ['unobserved', 'append', 'timestamp-mismatch', 'self-LID-changed', 'owner-LID-only'] as const) {
    const f = fixture();
    try {
      if (mode !== 'unobserved')
        await f.observe(mode === 'append' ? 'append' : 'notify', mode === 'timestamp-mismatch');
      else await f.observe('append'); // no current notify proof
      if (mode === 'self-LID-changed') f.socket.user.lid = '900001:3@lid';
      if (mode === 'owner-LID-only') {
        f.socket.user.id = '900001:2@lid';
        f.service.instance.wuid = '900001@lid';
      }
      await assert.rejects(
        f.service.requestLocationMessage(request),
        code(mode === 'owner-LID-only' ? 'stored_location_request_unavailable' : 'stored_owner_unproven'),
      );
      assert.equal(f.calls.includes('live-PN'), false, mode);
      assert.equal(f.calls.includes('native'), false, mode);
    } finally {
      await f.close();
    }
  }

  for (const mode of [
    'invalid',
    'PN-remap',
    'changed-parent',
    'warm-lost',
    'transient-preflight',
    'sync-owner',
    'unresolved',
  ] as const) {
    const f = fixture();
    try {
      await f.observe();
      f.flags.remapped = mode === 'PN-remap';
      f.flags.parentChanged = mode === 'changed-parent';
      f.flags.warmLost = mode === 'warm-lost';
      f.flags.preflightTransient = mode === 'transient-preflight';
      if (mode === 'unresolved') f.flags.safetyCode = 'stored_location_request_reconciliation_required';
      if (mode === 'sync-owner') {
        const run = f.service.nativeSendGate.run.bind(f.service.nativeSendGate);
        f.service.nativeSendGate.run = (operation: () => Promise<unknown>, ...args: unknown[]) =>
          run(
            () => {
              f.changeOwner();
              return operation();
            },
            ...args,
          );
      }
      const expected = {
        invalid: 'stored_location_request_invalid_request',
        'PN-remap': 'stored_location_request_target_unverified',
        'changed-parent': 'stored_location_request_parent_changed',
        'warm-lost': 'stored_location_request_engagement_unproven',
        'transient-preflight': 'stored_location_request_unavailable',
        'sync-owner': 'stored_location_request_parent_changed',
        unresolved: 'stored_location_request_reconciliation_required',
      }[mode];
      await assert.rejects(
        f.service.requestLocationMessage(mode === 'invalid' ? { ...request, confirmRequest: false } : request),
        code(expected),
        mode,
      );
      assert.equal(f.calls.includes('native'), false, mode);
      assert.equal(f.calls.includes('uncertain'), false, mode);
      assert.equal(f.calls.includes('finalize'), false, mode);
      if (['changed-parent', 'warm-lost', 'transient-preflight', 'sync-owner'].includes(mode)) {
        assert.equal(f.calls.filter((call) => call === 'failed').length, 1, mode);
        assert.equal(f.calls.filter((call) => call === 'begin').length, 1, mode);
      }
      if (mode === 'invalid') assert.deepEqual(f.calls, []);
      if (mode === 'PN-remap') assert.equal(f.calls.includes('begin'), false);
    } finally {
      await f.close();
    }
  }

  for (const mode of [
    'same-id',
    'wrong-PN',
    'wrong-type',
    'error-status',
    'owner-after-native',
    'native-local-error-class',
    'archive-failure',
    'finalize-stale',
    'owner-after-commit',
  ] as const) {
    const f = fixture();
    try {
      await f.observe();
      f.flags.nativeSameId = mode === 'same-id';
      f.flags.nativeWrongRecipient = mode === 'wrong-PN';
      f.flags.nativeWrongType = mode === 'wrong-type';
      f.flags.nativeErrorStatus = mode === 'error-status';
      f.flags.ownerAfterNative = mode === 'owner-after-native';
      f.flags.archiveFailure = mode === 'archive-failure';
      f.flags.finalizeStale = mode === 'finalize-stale';
      f.flags.ownerAfterCommit = mode === 'owner-after-commit';
      if (mode === 'native-local-error-class') f.flags.nativeFailure = new CampaignQueueWindowError({ kind: 'hold' });
      await assert.rejects(
        f.service.requestLocationMessage(request),
        code('stored_location_request_outcome_unknown'),
        mode,
      );
      assert.equal(f.calls.filter((call) => call === 'native').length, 1, mode);
      assert.equal(f.calls.includes('failed'), false, mode);
      assert.equal(f.calls.includes('legacy-sent'), false, mode);
      if (mode === 'finalize-stale' || mode === 'owner-after-commit') {
        assert.equal(f.calls.filter((call) => call === 'finalize').length, 1, mode);
        assert.equal(f.calls.includes('uncertain'), false, mode); // finalizer owns release/rollback
        assert.equal(f.calls.includes('finalize-committed'), mode === 'owner-after-commit');
      } else {
        assert.equal(f.calls.filter((call) => call === 'uncertain').length, 1, mode);
        assert.equal(f.calls.includes('finalize'), false, mode);
      }
    } finally {
      await f.close();
    }
  }
});

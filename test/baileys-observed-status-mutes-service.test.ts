import assert from 'node:assert/strict';
import { test } from 'node:test';

import { makeEventBuffer } from 'baileys/lib/Utils/event-buffer.js';

import { isBaileysApiMethod } from '../src/api/integrations/channel/whatsapp/baileys.methods';
import { sameStoredReceiptScope } from '../src/api/services/stored-message-receipt.service';
import { BadRequestException } from '../src/exceptions';
import { CurrentObservedStatusMutes } from '../src/utils/baileys-observed-status-mutes';
import { isGatedApiTransport } from '../src/utils/native-send-gate';
import {
  baileysStatusMuteObservationErrorDetail,
  parseBaileysObservedStatusMutes,
} from '../src/validate/baileys.schema';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const owner = '15550000001@s.whatsapp.net';
const nextOwner = '15550000002@s.whatsapp.net';
const selfLid = '900001@lid';
const poster = '15550000003@s.whatsapp.net';
const otherPoster = '15550000003@lid';
const group = '120363000000000001@g.us';

function fixture(version = '7.4.0') {
  const calls: string[] = [];
  const genericChatCalls: { mod: unknown; jid: unknown }[] = [];
  const warnings: unknown[] = [];
  let releaseQueue!: () => void;
  const blockedQueue = new Promise<void>((resolve) => {
    releaseQueue = resolve;
  });
  const logger = {
    trace() {},
    debug() {},
    info() {},
    warn(value: unknown) {
      warnings.push(value);
    },
    error(value: unknown) {
      warnings.push(value);
    },
    fatal(value: unknown) {
      warnings.push(value);
    },
    child() {
      return this;
    },
  };
  const makeSocket = () => ({
    user: { id: owner.replace('@', ':1@'), lid: selfLid },
    status: 'open',
    getStatus() {
      return this.status;
    },
    ev: makeEventBuffer(logger as any),
    chatModify(mod: unknown, jid: unknown) {
      // Synthetic legacy call only; no real native provider operation.
      genericChatCalls.push({ mod, jid });
    },
    query() {
      calls.push('provider-query');
      throw new Error('No provider query in an observation read');
    },
    updateStatusMute() {
      calls.push('provider-setter');
      throw new Error('No provider setter in an observation read');
    },
    fetchStatus() {
      calls.push('provider-status');
      throw new Error('No provider status read in an observation read');
    },
  });
  const socket = makeSocket();
  const Fixture = fixtureClass(
    path,
    'BaileysStartupService',
    [
      'observedStatusMutes',
      'invalidateSendReadiness',
      'storedReceiptScope',
      'statusMuteOwnerJid',
      'statusMuteSelfLid',
      'statusMuteObservationScope',
      'observeStatusMuteAtEventEntry',
      'eventHandler',
      'failBaileysStatusMuteObservation',
      'baileysGetObservedStatusMutes',
      'deserializeBaileysApiValue',
      'serializeBaileysApiValue',
      'baileysInvoke',
    ],
    {
      BAILEYS_VERSION: version,
      TARGET_NATIVE_BAILEYS_VERSION: '7.4.0',
      CurrentObservedStatusMutes,
      sameStoredReceiptScope,
      BadRequestException,
      isBaileysApiMethod,
      isGatedApiTransport,
      baileysStatusMuteObservationErrorDetail,
      parseBaileysObservedStatusMutes,
      Events: { LABELS_ASSOCIATION: 'labels.association', LABELS_EDIT: 'labels.edit' },
    },
  );
  const service: any = Object.assign(new Fixture(), {
    client: socket,
    instance: { wuid: owner, name: 'synthetic', authState: {} },
    instanceId: 'synthetic-instance',
    selectedProviderSocket: { socket, instanceId: 'synthetic-instance' },
    sendReadinessGeneration: 7,
    endSession: false,
    nativeStopping: false,
    eventProcessingQueue: blockedQueue,
    configService: { get: () => ({}) },
    findSettings: async () => ({}),
    logger,
    // These are pre-existing connection effects, not status-mute operations.
    observeProviderConnection: () => undefined,
    connectionUpdate: async () => undefined,
    observeSendReadiness: () => undefined,
    stopOutboundQueueWorker: () => undefined,
    isSendReady: () => false,
    sendDataWebhook: () => {
      calls.push('webhook');
    },
  });
  service.eventHandler();
  return { service, socket, makeSocket, releaseQueue, calls, warnings, genericChatCalls };
}

function read(service: any) {
  const result = service.baileysGetObservedStatusMutes({});
  assert.equal(result.method, 'getObservedStatusMutes');
  return result.result.observations;
}

function code(status: number, expectedCode: string) {
  return (value: any) =>
    value?.status === status && value?.message?.[0]?.code === expectedCode && value?.message?.[0]?.retryable === false;
}

test('7.4 status-mute observations bind physical event entry and current owner without native reads or webhooks', async () => {
  const { service, socket, makeSocket, releaseQueue, calls, warnings, genericChatCalls } = fixture();
  const replacement = makeSocket();
  try {
    assert.deepEqual(read(service), []); // only no recorded current observations
    // Actual native event buffer delivers this non-buffered event to the
    // production eventHandler. Its application queue is still held.
    const physical = {
      id: poster,
      muted: true,
      get idAlt(): string {
        throw new Error('Do not access a private native alias');
      },
    };
    socket.ev.emit('status-mute.update', physical);
    physical.id = group;
    physical.muted = false;
    assert.deepEqual(read(service), [{ id: poster, muted: true }]);
    socket.ev.emit('status-mute.update', { id: otherPoster, muted: true });
    socket.ev.emit('status-mute.update', { id: poster, muted: false });
    socket.ev.emit('status-mute.update', { id: group, muted: false });
    socket.ev.emit('status-mute.update', { id: poster, muted: 'false' as any });
    assert.deepEqual(read(service), [
      { id: otherPoster, muted: true },
      { id: poster, muted: false },
      { id: group, muted: false },
    ]);
    const detached = read(service);
    detached[0].muted = false;
    assert.equal(read(service)[0].muted, true);
    assert.deepEqual(calls, []);

    // Existing event processing continues, but the new observation is not a
    // webhook event, a setter, a provider query, or a persisted cache.
    releaseQueue();
    await service.eventProcessingQueue;
    assert.deepEqual(calls, []);
    assert.deepEqual(warnings, []);

    // Even an unrelated physical event at a changed same-socket owner
    // discards old observations; changing back cannot revive them.
    socket.user.id = nextOwner.replace('@', ':1@');
    service.instance.wuid = nextOwner;
    socket.ev.emit('connection.update', { isOnline: true });
    socket.user.id = owner.replace('@', ':1@');
    service.instance.wuid = owner;
    assert.deepEqual(read(service), []);
    socket.ev.emit('status-mute.update', { id: poster, muted: true });
    socket.user.lid = '900002@lid';
    assert.deepEqual(read(service), []);
    socket.user.lid = selfLid;
    assert.deepEqual(read(service), []);
    socket.user.lid = '900001:2@lid';
    socket.ev.emit('status-mute.update', { id: poster, muted: true });
    assert.deepEqual(read(service), [{ id: poster, muted: true }]);
    // The raw private self LID changes, even when the primary digits do not.
    socket.user.lid = '900001:3@lid';
    socket.ev.emit('connection.update', { isOnline: true });
    assert.deepEqual(read(service), []);
    socket.user.lid = '900001:2@lid';
    assert.deepEqual(read(service), []);
    socket.user.lid = '900001:invalid@lid';
    assert.throws(() => read(service), code(400, 'status_mute_observation_unavailable'));
    socket.user.lid = selfLid;
    assert.deepEqual(read(service), []);

    socket.ev.emit('status-mute.update', { id: poster, muted: true });
    socket.status = 'close';
    socket.ev.emit('connection.update', { connection: 'close' });
    assert.throws(() => read(service), code(400, 'status_mute_observation_unavailable'));
    socket.status = 'open';
    socket.ev.emit('connection.update', { connection: 'open' });
    assert.deepEqual(read(service), []);
    assert.equal(service.sendReadinessGeneration, 8);

    // Replacing a physical socket clears its ledger. A late old-socket
    // event or close cannot overwrite or erase the actual current ledger.
    service.invalidateSendReadiness();
    service.client = replacement;
    service.selectedProviderSocket = { socket: replacement, instanceId: service.instanceId };
    service.eventHandler();
    replacement.ev.emit('status-mute.update', { id: group, muted: true });
    socket.ev.emit('status-mute.update', { id: poster, muted: true });
    socket.ev.emit('connection.update', { connection: 'close' });
    assert.deepEqual(read(service), [{ id: group, muted: true }]);

    assert.throws(
      () => service.baileysGetObservedStatusMutes({ number: poster }),
      code(400, 'status_mute_observation_invalid_request'),
    );

    // Inject an owner change exactly across local snapshot projection. Even
    // this synchronous read must never return the just-observed older scope.
    const ledger = service.observedStatusMutes;
    const project = ledger.project.bind(ledger);
    ledger.project = (scope: unknown) => {
      const result = project(scope);
      replacement.user.id = nextOwner.replace('@', ':1@');
      service.instance.wuid = nextOwner;
      return result;
    };
    assert.throws(() => read(service), code(409, 'status_mute_observation_owner_changed'));
    ledger.project = project;
    replacement.user.id = owner.replace('@', ':1@');
    service.instance.wuid = owner;
    assert.deepEqual(read(service), []);

    service.selectedProviderSocket = undefined;
    assert.throws(() => read(service), code(400, 'status_mute_observation_unavailable'));
    await service.eventProcessingQueue;
    assert.deepEqual(calls, []);
    assert.deepEqual(warnings, []);

    // The existing generic ChatModification metadata is an open object.
    // These new 7.4 keys must not reach even the socket lookup, regardless
    // of false/mixed input. Older pin and generic response remain unchanged.
    let socketAccess = 0;
    Object.defineProperty(service, 'client', {
      configurable: true,
      get() {
        socketAccess++;
        return replacement;
      },
    });
    try {
      for (const mod of [{ statusMute: false }, { statusAudience: {} }, { pin: true, statusMute: false }]) {
        await assert.rejects(
          service.baileysInvoke('chatModify', [mod, poster]),
          (error: any) =>
            error?.status === 400 &&
            error?.message?.[0] === 'Status mute and audience changes require a dedicated checked operation',
        );
      }
      assert.equal(socketAccess, 0);
      assert.deepEqual(genericChatCalls, []);
    } finally {
      Object.defineProperty(service, 'client', { value: replacement, configurable: true, writable: true });
    }
    assert.deepEqual(await service.baileysInvoke('chatModify', [{ pin: true }, poster]), {
      method: 'chatModify',
      result: null,
    });
    assert.deepEqual(genericChatCalls, [{ mod: { pin: true }, jid: poster }]);
    assert.deepEqual(calls, []);
  } finally {
    releaseQueue();
    socket.ev.destroy();
    replacement.ev.destroy();
  }

  const legacy = fixture('7.3.1');
  try {
    legacy.socket.ev.emit('status-mute.update', { id: poster, muted: true });
    assert.throws(() => read(legacy.service), code(400, 'status_mute_observation_unavailable'));
    legacy.releaseQueue();
    await legacy.service.eventProcessingQueue;
    assert.deepEqual(legacy.calls, []);
    assert.deepEqual(legacy.warnings, []);
  } finally {
    legacy.releaseQueue();
    legacy.socket.ev.destroy();
  }
});

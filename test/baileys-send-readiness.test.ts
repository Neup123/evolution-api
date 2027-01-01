import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CampaignQueueWindowError } from '../src/campaigns/pre-transport-error';
import { NativeSendGate } from '../src/utils/native-send-gate';
import { projectLoginFailure, projectNativeSocketStatus, projectObservedMessageKey } from '../src/utils/native-message-evidence';
import { CurrentStoredReceiptEvidence, sameStoredReceiptScope } from '../src/api/services/stored-message-receipt.service';
import { fixtureClass } from './helpers/production-method-fixture';

const servicePath = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';

function fixture(version = '7.4.0') {
  const calls: string[] = [], warnings: string[] = [], hooks: {event:string,payload:any}[] = [];
  const timers = new Set<{ action: () => void; unref: () => void }>();
  let claimCount = 0, credsSaves = 0, updateCount = 0, failCreds = false, failProfile = false;
  const makeSocket = () => {
    let receiver: (events: any) => Promise<void>;
    const socket = {
      status: 'connecting',
      user: { id: '15550000001:1@s.whatsapp.net' },
      getStatus: () => socket.status,
      ev: { process: (fn: typeof receiver) => { receiver = fn; } },
      sendMessage: async () => { calls.push('send'); return { key: { id: 'synthetic-ack' } }; },
      relayMessage: async () => { calls.push('relay'); return 'synthetic-relay'; },
      emit: async (events: any) => receiver(events),
    };
    return socket;
  };
  const Fixture = fixtureClass(servicePath, 'BaileysStartupService', [
    'sendReadinessGeneration', 'pendingNotificationsSocket', 'observedPendingNotificationsSocket', 'failedCatchupGeneration', 'isSendReady',
    'invalidateSendReadiness', 'observeSendReadiness', 'assertSendReady',
    'connectionUpdate', 'eventHandler', 'selectedProviderSocket', 'providerLoginObservation', 'getProviderConnectionEvidence', 'observeProviderConnection',
    'storedReceiptEvidence','storedReceiptScope',
    'nativeSendGate', 'sendDeadlineMs', 'instanceMinimumGapMs', 'runNativeTransport',
    'sendBaileysMessageAfterCheck', 'relayBaileysMessageAfterCheck',
    'startOutboundQueueWorker', 'stopOutboundQueueWorker', 'scheduleNextOutboundQueueRun', 'processOutboundQueue',
  ], {
    BAILEYS_VERSION: version, NativeSendGate, CampaignQueueWindowError,
    projectLoginFailure,projectNativeSocketStatus,projectObservedMessageKey,CurrentStoredReceiptEvidence,sameStoredReceiptScope,
    process: { env: { EVOLUTION_INSTANCE_MINIMUM_INTERVAL_MS: '0', EVOLUTION_SEND_TIMEOUT_MS: '1000' } },
    DisconnectReason: { loggedOut: 401, forbidden: 403, connectionClosed: 428 },
    Events: { CONNECTION_UPDATE: 'connection', CREDS_UPDATE: 'creds', STATUS_INSTANCE: 'status' },
    setTimeout: (action: () => void) => {
      const timer = { action, unref() {} }; timers.add(timer); return timer;
    },
    clearTimeout: (timer: { action: () => void; unref: () => void }) => timers.delete(timer),
  });
  const first = makeSocket();
  const service = Object.assign(new Fixture(), {
    client: first, instance: { name: 'synthetic', qrcode: { count: 0 }, authState: {
      saveCreds: async () => { credsSaves++; if (failCreds) throw new Error('synthetic credentials failure'); },
    } }, instanceId: 'synthetic',
    stateConnection: { state: 'connecting' }, nativeStopping: false, endSession: false,
    nativeLifecycleEnabled: () => true,
    eventProcessingQueue: Promise.resolve(), findSettings: async () => ({}),
    configService: { get: () => ({ ENABLED: false, SAVE_DATA: {} }) },
    prismaRepository: { instance: { update: async () => {} } },
    sendDataWebhook: async (event:string,payload:any) => { hooks.push({event,payload}); },
    profilePicture: async () => ({ profilePictureUrl: null }),
    getProfileName: async () => { if (failProfile) throw new Error('synthetic profile failure'); return 'Synthetic'; },
    logger: { info() {}, warn: (msg: string) => warnings.push(msg), error: (error: unknown) => assert.fail(String(error)) },
    outboundMessageQueue: {
      claimNext: async () => { claimCount++; return null; },
      snapshot: async () => ({ nextSendAt: null }),
    },
    messageHandle: { 'messages.update': async () => { updateCount++; } },
  });
  service.eventHandler();
  const emit = async (socket: ReturnType<typeof makeSocket>, update: any) => {
    await socket.emit({ 'connection.update': update });
    await service.eventProcessingQueue;
  };
  return {
    service, first, makeSocket, emit, calls, timers, warnings, hooks,
    get claims() { return claimCount; }, get credsSaves() { return credsSaves; }, get updates() { return updateCount; },
    failProfile() { failProfile = true; }, failCreds() { failCreds = true; },
  };
}

const knownNotSent = (error: unknown) =>
  error instanceof CampaignQueueWindowError && error.decision.kind === 'hold';

test('7.4 open and actual catch-up both required; all event orders and old owner loss stay fenced', async () => {
  const f = fixture();
  f.first.status = 'open';
  await f.emit(f.first, { connection: 'open' });
  assert.equal(f.service.isSendReady(), false);
  assert.equal(f.timers.size, 0);
  f.service.startOutboundQueueWorker(); // queue admission cannot start the timer either
  await f.service.processOutboundQueue();
  assert.equal(f.claims, 0);
  await assert.rejects(f.service.sendBaileysMessageAfterCheck(undefined, 'fixture@s.whatsapp.net', {}), knownNotSent);
  assert.deepEqual(f.calls, []);

  const delayedInbound = async (update: any) => {
    let entered!: () => void, finish!: () => void;
    const processing = new Promise<void>(resolve => { entered = resolve; });
    const persisted = new Promise<void>(resolve => { finish = resolve; });
    f.service.messageHandle['messages.upsert'] = async () => { entered(); await persisted; };
    const batch = f.first.emit({ 'connection.update': update, 'messages.upsert': { messages: [], type: 'notify' } });
    await processing;
    // The same buffered batch may contain an inbound opt-out. Merely
    // receiving its catch-up/open signal cannot admit a message yet.
    assert.equal(f.service.isSendReady(), false);
    assert.equal(f.timers.size, 0);
    await f.service.processOutboundQueue();
    finish();
    await batch;
    await f.service.eventProcessingQueue;
  };
  await delayedInbound({ receivedPendingNotifications: true });
  assert.equal(f.service.isSendReady(), true);
  assert.equal(f.timers.size, 1);
  await f.service.processOutboundQueue();
  assert.equal(f.claims, 1);

  // The synchronous loss boundary must fence an old send even if the same
  // socket later becomes ready after the old asynchronous guard resumes.
  let entered!: () => void, release!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const hold = new Promise<void>(resolve => { release = resolve; });
  const oldSend = f.service.sendBaileysMessageAfterCheck(async () => { entered(); await hold; }, 'fixture@s.whatsapp.net', {});
  await waiting;
  f.first.status = 'closed';
  const closing = f.first.emit({ 'connection.update': { connection: 'close' } });
  assert.equal(f.service.isSendReady(), false);
  assert.equal(f.timers.size, 0);
  await closing;
  await f.service.eventProcessingQueue;
  f.first.status = 'connecting';
  await f.emit(f.first, { connection: 'connecting', receivedPendingNotifications: false });
  await f.emit(f.first, { receivedPendingNotifications: true }); // catch-up first
  assert.equal(f.service.isSendReady(), false);
  f.first.status = 'open';
  await delayedInbound({ connection: 'open' });
  assert.equal(f.service.isSendReady(), true);
  release();
  await assert.rejects(oldSend, knownNotSent);
  assert.deepEqual(f.calls, []);
  await f.service.sendBaileysMessageAfterCheck(undefined, 'fixture@s.whatsapp.net', {});
  assert.deepEqual(f.calls, ['send']);

  // A replacement owner cannot inherit the prior owner's catch-up.
  const second = f.makeSocket();
  f.service.invalidateSendReadiness();
  f.service.client = second;
  f.service.eventHandler();
  await f.emit(f.first, { receivedPendingNotifications: true });
  assert.equal(f.service.isSendReady(), false);
  second.status = 'open';
  await f.emit(second, { connection: 'open', receivedPendingNotifications: true });
  assert.equal(f.service.isSendReady(), true);
  await f.service.relayBaileysMessageAfterCheck(undefined, 'fixture@s.whatsapp.net', {});
  assert.deepEqual(f.calls, ['send', 'relay']);

  const failed = fixture();
  failed.first.status = 'open';
  failed.service.messageHandle['messages.upsert'] = async (_payload: any, _settings: any, onFailure: () => void) => {
    // Existing inbound handlers report an item failure and continue the
    // batch, rather than throw away independent subsequent observations.
    onFailure();
  };
  await failed.first.emit({
    'connection.update': { connection: 'open', receivedPendingNotifications: true },
    'messages.upsert': { messages: [], type: 'notify' },
  });
  await failed.service.eventProcessingQueue;
  assert.equal(failed.service.isSendReady(), false);
  await failed.emit(failed.first, { receivedPendingNotifications: true });
  assert.equal(failed.service.isSendReady(), false, 'a failed catch-up generation cannot be promoted by a late signal');
  assert.equal(failed.timers.size, 0);
});

test('7.4 lifecycle listener failure does not certify readiness or skip later independent events', async () => {
  const f = fixture();
  f.failProfile();
  f.failCreds();
  f.first.status = 'open';
  await f.first.emit({
    'connection.update': { connection: 'open', receivedPendingNotifications: true },
    'creds.update': {},
    'messages.update': [],
  });
  await f.service.eventProcessingQueue;
  assert.equal(f.service.isSendReady(), false);
  assert.equal(f.timers.size, 0);
  assert.equal(f.credsSaves, 1);
  assert.equal(f.updates, 1);
  assert.deepEqual(f.warnings, ['WhatsApp connection update handler failed', 'WhatsApp credentials update handler failed']);
  assert.deepEqual(f.calls, []);
});

test('7.3.1 legacy open admission remains unchanged', async () => {
  const f = fixture('7.3.1');
  f.first.status = 'open';
  await f.emit(f.first, { connection: 'open' });
  assert.equal(f.service.isSendReady(), true);
  assert.equal(f.timers.size, 1);
  await f.service.sendBaileysMessageAfterCheck(undefined, 'fixture@s.whatsapp.net', {});
  assert.deepEqual(f.calls, ['send']);
});


test('7.4 standalone login failure and passkey are sanitized on the exact current connection attempt', async () => {
  const f = fixture();
  const providerFailure = {
    kind: 'temporarily-banned', reason: 402, expiresAt: new Date('2027-01-02T00:00:00.000Z'),
    code: 'private code', message: 'private notice', url: 'https://private.invalid/', noticeText: 'private text',
  };
  await f.emit(f.first, { loginFailure: providerFailure });
  const expected = { kind: 'temporarily-banned', reason: 402, expiresAt: '2027-01-02T00:00:00.000Z' };
  const last = () => f.hooks.filter(hook => hook.event === 'connection').at(-1)?.payload;
  assert.deepEqual(last()?.loginFailure, expected);
  assert.doesNotMatch(JSON.stringify(last()), /private|noticeText/);
  assert.deepEqual(f.service.getProviderConnectionEvidence().loginFailure, expected);
  assert.equal(f.service.getProviderConnectionEvidence().passkeyRequired,null);
  await f.emit(f.first, { passkeyRequired:true });
  assert.equal(last()?.passkeyRequired,true);
  f.first.status='closed';
  await f.emit(f.first, { connection:'close',lastDisconnect:{error:{output:{statusCode:402}},initiatedBy:'server'} });
  assert.deepEqual(last()?.loginFailure,expected);
  assert.equal(last()?.passkeyRequired,true);
  assert.equal(f.service.getProviderConnectionEvidence().sendReady,false);
  assert.equal(f.timers.size,0);

  f.first.status='connecting';
  await f.emit(f.first,{connection:'connecting'});
  assert.equal(f.service.getProviderConnectionEvidence().loginFailure,null);
  assert.equal(f.service.getProviderConnectionEvidence().passkeyRequired,null);
  assert.equal(Object.hasOwn(last(),'loginFailure'),false);
  assert.equal(Object.hasOwn(last(),'passkeyRequired'),false);

  // A retired socket cannot publish another owner's old refusal.
  const next=f.makeSocket();
  f.service.client=next;
  f.service.eventHandler();
  const count=f.hooks.length;
  await f.emit(f.first, { loginFailure:providerFailure,passkeyRequired:true });
  assert.equal(f.hooks.length,count);
  assert.equal(f.service.getProviderConnectionEvidence().loginFailure,null);
  assert.equal(f.service.getProviderConnectionEvidence().passkeyRequired,null);
});

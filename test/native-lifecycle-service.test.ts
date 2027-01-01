import assert from 'node:assert/strict';
import { test } from 'node:test';

import { NativeConstructionGate, NativeStopGate, restartNativeSocket } from '../src/utils/native-socket-lifecycle.ts';
import { fixtureClass } from './helpers/production-method-fixture.ts';

const DisconnectReason = { connectionClosed: 428, loggedOut: 401 };
const Events = { LOGOUT_INSTANCE: 'logout', REMOVE_INSTANCE: 'remove' };
const servicePath = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';

function serviceFixture() {
  const actions: string[] = [];
  const failures = { remote: false, cleanup: false, database: false };
  let status = 'open';
  const Fixture = fixtureClass(servicePath, 'BaileysStartupService', [
    'logoutInstance', 'canRetryNativeLogoutCleanup', 'recordNativeClosed',
    'refuseNativePairing', 'expireNativePairing', 'retireNativeInstance', 'performLogoutInstance',
  ], {
    DisconnectReason, Events, BadRequestException: Error, InternalServerErrorException: Error,
    useMultiFileAuthStatePrisma: async () => ({
      removeCreds: async () => {
        actions.push('clear-auth');
        if (failures.cleanup) throw new Error('cleanup failed');
      },
    }),
    useMultiFileAuthStateRedisDb: async () => assert.fail('unexpected redis'),
  });
  const service = Object.assign(new Fixture(), {
    nativeLifecycleEnabled: () => true,
    nativeConstruction: new NativeConstructionGate(),
    nativeStop: new NativeStopGate(),
    nativeStopping: false, nativeLogoutCleanupPending: false, nativeRetired: false,
    endSession: false, eventProcessingQueue: Promise.resolve(),
    instance: { id: 'fixture', qrcode: { count: 5 } }, instanceId: 'fixture',
    instanceName: 'fixture', stateConnection: { state: 'open' },
    client: {
      authState: { creds: { registered: true } },
      getStatus: () => status,
      logout: async () => {
        actions.push('remote-logout');
        if (failures.remote) throw new Error('remote failed');
      },
      destroy: async () => { actions.push('destroy'); status = 'destroyed'; },
    },
    stopOutboundQueueWorker: () => actions.push('stop-worker'),
    messageProcessor: { onDestroy: () => actions.push('stop-processor') },
    configService: { get: (name: string) => name === 'DATABASE'
      ? { SAVE_DATA: { INSTANCE: true } }
      : name === 'CACHE' ? { REDIS: { ENABLED: false } } : { ENABLED: false } },
    prismaRepository: {
      instance: { update: async () => {
        actions.push('persist-close');
        if (failures.database) throw new Error('database failed');
      } },
      session: { findFirst: async () => null },
    },
    sendDataWebhook: async () => { actions.push('logout-webhook'); },
    logger: { warn: () => {} },
  });
  return { service, actions, failures };
}

test('QR expiry is local-only, leaves registered sessions untouched, and clears stale QR', async () => {
  const { service, actions } = serviceFixture();
  await service.expireNativePairing();
  assert.deepEqual(actions, []);
  service.client.authState.creds.registered = false;
  await service.expireNativePairing();
  assert.deepEqual(actions, ['stop-worker', 'destroy', 'stop-processor', 'persist-close']);
  assert.deepEqual(service.instance.qrcode, { count: 0 });
  assert.equal(service.stateConnection.state, 'close');
  assert.equal(service.nativeStopping, false);
  assert.equal(service.endSession, true);
});

test('native explicit logout cleans auth only after the remote operation and local disposal', async () => {
  const { service, actions } = serviceFixture();
  await service.logoutInstance();
  assert.deepEqual(actions, ['remote-logout', 'destroy', 'stop-worker', 'stop-processor',
    'clear-auth', 'persist-close', 'logout-webhook']);
  assert.equal(service.stateConnection.state, 'close');
  assert.equal(service.stateConnection.statusReason, DisconnectReason.loggedOut);
  assert.equal(service.nativeStopping, false);
  assert.equal(service.canRetryNativeLogoutCleanup(), false);
});

test('failed remote logout preserves auth and releases the operation fence', async () => {
  const { service, actions, failures } = serviceFixture();
  failures.remote = true;
  await assert.rejects(service.logoutInstance(), /credentials retained/);
  assert.deepEqual(actions, ['remote-logout']);
  assert.equal(service.nativeStopping, false);
  assert.equal(service.endSession, false);
  assert.equal(service.canRetryNativeLogoutCleanup(), false);
});

test('failed auth cleanup or close persistence stays fenced and retry never repeats remote logout', async () => {
  for (const failure of ['cleanup', 'database'] as const) {
    const { service, actions, failures } = serviceFixture();
    failures[failure] = true;
    await assert.rejects(service.logoutInstance(), /failed/);
    assert.equal(service.nativeStopping, true);
    assert.equal(service.canRetryNativeLogoutCleanup(), true);
    failures[failure] = false;
    await service.logoutInstance();
    assert.equal(actions.filter((action) => action === 'remote-logout').length, 1);
    assert.equal(service.nativeStopping, false);
    assert.equal(service.canRetryNativeLogoutCleanup(), false);
  }
});

test('terminal removal stops the socket and refuses later logout without touching credentials', async () => {
  const { service, actions } = serviceFixture();
  await service.retireNativeInstance();
  assert.equal(service.nativeStopping, true);
  assert.equal(service.nativeRetired, true);
  await assert.rejects(service.logoutInstance(), /being removed/);
  await service.expireNativePairing();
  assert.equal(service.stateConnection.state, 'close');
  assert.deepEqual(actions, ['stop-worker', 'destroy', 'stop-processor', 'persist-close']);
});

test('monitor waits for native retirement and both cleanup phases; failure retains instance for retry', async () => {
  const actions: string[] = [];
  let fail = true;
  const instance = {
    nativeLifecycleEnabled: () => true,
    retireNativeInstance: async () => { actions.push('retire'); },
    sendDataWebhook: async () => { actions.push('webhook'); },
  };
  const Fixture = fixtureClass('src/api/services/monitor.service.ts', 'WAMonitoringService', ['removeNativeInstance'], { Events });
  const monitor = Object.assign(new Fixture(), {
    nativeRemovals: new Map(), waInstances: { fixture: instance },
    clearDelInstanceTime: () => actions.push('clear-timer'),
    cleaningUp: async () => { actions.push('clean-auth'); },
    cleaningStoreData: async () => {
      actions.push('clean-data');
      if (fail) throw new Error('cleanup failed');
    },
    logger: { warn: () => {} },
  });
  const first = monitor.removeNativeInstance('fixture');
  assert.equal(first, monitor.removeNativeInstance('fixture'));
  await assert.rejects(first, /cleanup failed/);
  assert.equal(monitor.waInstances.fixture, instance);
  fail = false;
  await monitor.removeNativeInstance('fixture');
  assert.equal(monitor.waInstances.fixture, undefined);
  assert.deepEqual(actions, [
    'retire', 'clear-timer', 'webhook', 'clean-auth', 'clean-data',
    'retire', 'clear-timer', 'webhook', 'clean-auth', 'clean-data',
  ]);
});


test('native service connect and restart coalesce ownership without entering legacy reconnect', async () => {
  const calls: string[] = [];
  let socketStatus = 'closed';
  const socket = {
    getStatus: () => socketStatus,
    connect: async () => { calls.push('connect'); socketStatus = 'connecting'; },
    disconnect: async () => { calls.push('disconnect'); socketStatus = 'closed'; },
  };
  const Fixture = fixtureClass(servicePath, 'BaileysStartupService', [
    'startNativeConnection', 'connectToWhatsapp', 'restartNativeConnection',
  ], { BadRequestException: Error, restartNativeSocket });
  const service = Object.assign(new Fixture(), {
    nativeLifecycleEnabled: () => true, nativeStopping: false, endSession: false,
    nativeConstruction: new NativeConstructionGate(), client: socket,
    createLegacyConnection: async () => { assert.fail('must retain native owner'); },
    logger: { warn() {} },
  });
  const results = await Promise.all([service.connectToWhatsapp(), service.connectToWhatsapp()]);
  assert.deepEqual(results, [socket, socket]);
  assert.deepEqual(calls, ['connect']);
  socketStatus = 'open';
  await service.connectToWhatsapp();
  assert.deepEqual(calls, ['connect']);
  await Promise.all([service.restartNativeConnection(), service.restartNativeConnection()]);
  assert.deepEqual(calls, ['connect', 'disconnect', 'connect']);
  service.nativeStopping = true;
  await assert.rejects(service.connectToWhatsapp(), /stopping/);
});

test('native connection events persist connecting, open and sanitized closed state without legacy logout', async () => {
  let socketStatus = 'connecting';
  let staleDuringProfile = false;
  const writes: any[] = [], hooks: any[] = [], workers: string[] = [];
  const Fixture = fixtureClass(servicePath, 'BaileysStartupService', ['connectionUpdate'], {
    BAILEYS_VERSION:'7.3.1',
    DisconnectReason: { loggedOut: 401, forbidden: 403, connectionClosed: 428 },
    Events: { CONNECTION_UPDATE: 'connection', STATUS_INSTANCE: 'status' },
  });
  const service = Object.assign(new Fixture(), {
    nativeLifecycleEnabled: () => true, nativeStopping: false, endSession: false,
    client: { user: { id: '11111:1@s.whatsapp.net' }, getStatus: () => socketStatus },
    instance: { name: 'fixture', qrcode: { count: 2, code: 'synthetic' } }, instanceId: 'fixture',
    configService: { get: () => ({ ENABLED: false }) },
    prismaRepository: { instance: { update: async (value: any) => { writes.push(value.data); } } },
    sendDataWebhook: async (_event: string, value: any) => { hooks.push(value); },
    startOutboundQueueWorker: () => workers.push('start'), stopOutboundQueueWorker: () => workers.push('stop'),
    profilePicture: async () => ({ profilePictureUrl: null }),
    getProfileName: async () => { if (staleDuringProfile) socketStatus = 'closed'; return 'Fixture'; },
    connectToWhatsapp: async () => assert.fail('legacy reconnect'),
    eventEmitter: { emit: () => assert.fail('destructive logout event') },
    logger: { info() {} },
  });
  await service.connectionUpdate({ connection: 'connecting' });
  assert.equal(writes.at(-1).connectionStatus, 'connecting');
  socketStatus = 'open';
  await service.connectionUpdate({ connection: 'open' });
  assert.equal(writes.at(-1).connectionStatus, 'open');
  assert.deepEqual(service.instance.qrcode, { count: 0 });
  for (const code of [408, 401, 440, 515, 516]) {
    socketStatus = 'closed';
    await service.connectionUpdate({ connection: 'close', lastDisconnect: {
      error: { output: { statusCode: code }, message: 'never persist raw error' }, initiatedBy: 'server',
    } });
    assert.equal(writes.at(-1).connectionStatus, 'close');
    assert.deepEqual(JSON.parse(writes.at(-1).disconnectionObject), { statusCode: code, initiatedBy: 'server' });
  }
  assert.equal(workers.filter(x => x === 'start').length, 1);
  assert.equal(workers.filter(x => x === 'stop').length, 5);
  socketStatus = 'open';
  staleDuringProfile = true;
  const count = writes.length;
  await service.connectionUpdate({ connection: 'open' });
  assert.equal(writes.length, count);
  assert.equal(workers.filter(x => x === 'start').length, 1);
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

import { NativeConstructionGate, NativeStopGate } from '../src/utils/native-socket-lifecycle.ts';

// Execute the exact selected production method bodies, with synthetic dependencies.
// This avoids server.module side effects. It is not a full service import, database,
// real socket or connected WhatsApp test.
function fixtureClass(path: string, name: string, methods: string[], dependencies: Record<string, unknown>) {
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
  const original = source.statements.find(
    (node): node is ts.ClassDeclaration => ts.isClassDeclaration(node) && node.name?.text === name,
  );
  assert.ok(original, name);
  const selected = methods.map((method) => {
    const member = original.members.find(
      (node): node is ts.MethodDeclaration =>
        ts.isMethodDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === method,
    );
    assert.ok(member, method);
    return member.getText(source);
  });
  const result = ts.transpileModule('class Fixture {\n' + selected.join('\n') + '\n}', {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
    reportDiagnostics: true,
  });
  assert.equal(result.diagnostics?.filter((item) => item.category === ts.DiagnosticCategory.Error).length, 0);
  return new Function(...Object.keys(dependencies), result.outputText + '\nreturn Fixture;')(
    ...Object.values(dependencies),
  );
}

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

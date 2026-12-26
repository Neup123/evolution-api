import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNativeReconnectPolicy, nativeLifecycleConfig, restartNativeSocket } from '../src/utils/native-socket-lifecycle';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';

test('installed Baileys 7.3 is accepted by the opt-in lifecycle version gate', async () => {
  const { createRequire } = await import('node:module');
  const require = createRequire(process.cwd() + '/package.json');
  const version = require('baileys/package.json').version;
  assert.equal(version, '7.3.0');
  assert.deepEqual(nativeLifecycleConfig('true', version), { autoConnect: false, reconnect: false });
});

test('native close updates persist sanitized reason and do not schedule legacy reconnect or logout', async () => {
  const { DisconnectReason } = await import('baileys');
  const writes: any[] = [];
  const hooks: any[] = [];
  let stopped = 0;
  const Fixture = fixtureClass(path, 'BaileysStartupService', ['connectionUpdate'], {
    DisconnectReason, Events: { CONNECTION_UPDATE: 'connection' },
  });
  const socket = { getStatus: () => 'closed', authState: { creds: { registered: true } } };
  const service = Object.assign(new Fixture(), {
    client: socket, nativeLifecycleEnabled: () => true, nativeStopping: false, endSession: false,
    instance: { name: 'fixture', qrcode: { count: 0 } }, instanceId: 'fixture',
    stopOutboundQueueWorker: () => { stopped++; },
    prismaRepository: { instance: { update: async (value: any) => { writes.push(value.data); } } },
    sendDataWebhook: async (event: string, value: any) => { hooks.push({ event, value }); },
    connectToWhatsapp: async () => assert.fail('legacy reconnect'),
    eventEmitter: { emit: () => assert.fail('legacy logout') },
  });
  for (const statusCode of [DisconnectReason.connectionClosed, DisconnectReason.restartRequired, DisconnectReason.loggedOut]) {
    await service.connectionUpdate({ connection: 'close', lastDisconnect: {
      error: { output: { statusCode }, message: 'synthetic diagnostic' }, initiatedBy: 'server',
    } });
    assert.equal(writes.at(-1).connectionStatus, 'close');
    assert.deepEqual(JSON.parse(writes.at(-1).disconnectionObject), { statusCode, initiatedBy: 'server' });
    assert.equal(hooks.at(-1).value.statusReason, statusCode);
    assert.equal(socket.authState.creds.registered, true);
  }
  assert.equal(stopped, 3);
});

test('reconnect policy consumes installed disconnect reasons and bounds restart grace', async () => {
  const { DisconnectReason } = await import('baileys');
  let now = 100000;
  const policy = createNativeReconnectPolicy(() => now, () => 0);
  const context = { initiatedBy: 'server', attempt: 1, isLoggedIn: true };
  assert.equal(policy({ ...context, statusCode: DisconnectReason.loggedOut }), false);
  assert.equal(policy({ ...context, statusCode: DisconnectReason.connectionClosed }), 250);
  assert.equal(policy({ ...context, statusCode: DisconnectReason.restartRequired }), 250);
  assert.equal(policy({ ...context, statusCode: DisconnectReason.loggedOut }), 250);
  now += 31000;
  assert.equal(policy({ ...context, statusCode: DisconnectReason.loggedOut }), false);
  assert.equal(policy({ ...context, initiatedBy: 'local', statusCode: DisconnectReason.connectionClosed }), false);
  assert.equal(policy({ ...context, attempt: 9, statusCode: DisconnectReason.connectionClosed }), false);
});

test('explicit reconnect retains socket and auth object, never calls logout', async () => {
  const calls: string[] = [];
  const authState = { creds: { registered: true } };
  const socket = {
    authState, getStatus: () => 'closed',
    disconnect: async () => { calls.push('disconnect'); },
    connect: async () => { calls.push('connect'); },
    logout: async () => assert.fail('unexpected logout'),
  };
  let start: Promise<void> | undefined;
  const result = await restartNativeSocket(socket, () => true, (owner) => { start = owner.connect(); });
  await start;
  assert.equal(result, socket);
  assert.equal(result.authState, authState);
  assert.deepEqual(calls, ['disconnect', 'connect']);
});

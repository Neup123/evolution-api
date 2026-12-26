import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNativeReconnectPolicy } from '../src/utils/native-socket-lifecycle';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';

async function fixture(native = true) {
  const { DisconnectReason } = await import('baileys');
  const writes: any[] = [], hooks: any[] = [], actions: string[] = [];
  const stored: Record<string, unknown> = {};
  let receive: (events: any) => Promise<void>;
  const socket = {
    ev: { process: (handler: typeof receive) => { receive = handler; } },
    user: { id: '111:2@lid' }, getStatus: () => 'open',
    ws: { close: () => actions.push('socket-close') },
    end: () => actions.push('socket-end'),
  };
  const Service = fixtureClass(path, 'BaileysStartupService', ['eventHandler', 'connectionUpdate'], {
    DisconnectReason,
    Events: { CONNECTION_UPDATE: 'connection.update', STATUS_INSTANCE: 'status.instance',
      LABELS_ASSOCIATION: 'labels.association', LABELS_EDIT: 'labels.edit' },
  });
  const service = Object.assign(new Service(), {
    client: socket, instance: { name: 'fixture', authState: {}, qrcode: { count: 1 } }, instanceId: 'fixture',
    endSession: false, nativeStopping: false, eventProcessingQueue: Promise.resolve(),
    nativeLifecycleEnabled: () => native, findSettings: async () => ({}),
    configService: { get: () => ({ ENABLED: false }) },
    prismaRepository: { instance: { update: async ({ data }: any) => { writes.push(data); Object.assign(stored, data); } } },
    sendDataWebhook: (event: string, data: unknown) => { hooks.push({ event, data }); },
    profilePicture: async () => ({ profilePictureUrl: null }), getProfileName: async () => 'Fixture',
    startOutboundQueueWorker: () => actions.push('worker-start'),
    stopOutboundQueueWorker: () => actions.push('worker-stop'),
    connectToWhatsapp: async () => { actions.push('reconnect'); },
    eventEmitter: { emit: (name: string) => actions.push(name) },
    logger: { info: () => {}, error: (error: unknown) => { throw error; } },
  });
  service.eventHandler();
  async function emit(update: object) {
    await receive({ 'connection.update': update }); await service.eventProcessingQueue;
  }
  function close(statusCode: number) {
    return { connection: 'close', lastDisconnect: { error: { output: { statusCode }, message: 'synthetic diagnostic' }, initiatedBy: 'server' } };
  }
  return { service, socket, writes, hooks, actions, stored, emit, close, DisconnectReason };
}

test('native event pipeline persists connecting open and close transitions with sanitized reason', async () => {
  const f = await fixture();
  await f.emit({ connection: 'connecting' });
  await f.emit({ connection: 'open' });
  await f.emit(f.close(f.DisconnectReason.connectionClosed));
  assert.deepEqual(f.writes.map(w => w.connectionStatus), ['connecting', 'open', 'close']);
  assert.deepEqual(f.hooks.map(h => h.data.state), ['connecting', 'open', 'close']);
  assert.equal(f.writes[1].ownerJid, '111@lid');
  assert.deepEqual(f.service.instance.qrcode, { count: 0 });
  assert.deepEqual(f.actions, ['worker-start', 'worker-stop']);
  assert.deepEqual(JSON.parse(String(f.stored.disconnectionObject)), {
    statusCode: f.DisconnectReason.connectionClosed, initiatedBy: 'server',
  });
});

test('native loggedOut and restartRequired are distinct policy inputs without legacy teardown', async () => {
  const f = await fixture();
  const policy = createNativeReconnectPolicy(() => 100000, () => 0);
  const context = { initiatedBy: 'server', attempt: 1, isLoggedIn: true };
  assert.equal(policy({ ...context, statusCode: f.DisconnectReason.loggedOut }), false);
  assert.equal(typeof policy({ ...context, statusCode: f.DisconnectReason.restartRequired }), 'number');
  for (const reason of [f.DisconnectReason.loggedOut, f.DisconnectReason.restartRequired]) await f.emit(f.close(reason));
  assert.deepEqual(f.writes.map(w => w.disconnectionReasonCode), [f.DisconnectReason.loggedOut, f.DisconnectReason.restartRequired]);
  assert.deepEqual(f.actions, ['worker-stop', 'worker-stop']);
});

test('legacy restartRequired reconnects but loggedOut follows terminal logout path', async () => {
  // Legacy dispatch does not await connectionUpdate; call the exact method directly.
  const f = await fixture(false);
  await f.service.connectionUpdate(f.close(f.DisconnectReason.restartRequired));
  assert.deepEqual(f.actions, ['worker-stop', 'reconnect']);
  f.actions.length = 0;
  await f.service.connectionUpdate(f.close(f.DisconnectReason.loggedOut));
  assert.deepEqual(f.actions, ['worker-stop', 'logout.instance', 'socket-close', 'socket-end']);
  assert.equal(f.stored.connectionStatus, 'close');
});

test('queued stale close after socket replacement cannot stop current worker or persist close', async () => {
  const f = await fixture();
  await f.emit({ connection: 'open' });
  const replacement = { ...f.socket, user: { id: '222@lid' },
    end: () => assert.fail('replacement socket ended') };
  f.service.findSettings = async () => { f.service.client = replacement; return {}; };
  await f.emit(f.close(f.DisconnectReason.loggedOut));
  assert.equal(f.service.client, replacement);
  assert.equal(f.stored.connectionStatus, 'open');
  assert.equal(f.writes.length, 1);
  assert.equal(f.hooks.length, 1);
  assert.deepEqual(f.actions, ['worker-start']);
});

// Socket event generation and reconnect scheduling are upstream interfaces;
// this fixture injects connection updates and checks Evolution dispatch/policy.
// The stale-event check covers replacement before handler dispatch, not every
// possible replacement during an already-started persistence operation.

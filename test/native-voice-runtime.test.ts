import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { loadNativeVoiceOwner } from '../src/utils/optional-voip-runtime.ts';

test('installed native voice owner loads actual WASM engine and detaches without network', async () => {
  let hook: unknown;
  let network = 0;
  let errors = 0;
  const ev = new EventEmitter();
  const connectionEnd: (() => void)[] = [];
  const socketEnd: (() => Promise<void>)[] = [];
  const socket = {
    authState: { creds: {} }, signalRepository: { lidMapping: {} }, ws: { isOpen: false }, ev,
    getStatus: () => 'open',
    registerConnectionEndHandler: (handler: () => void) => connectionEnd.push(handler),
    registerSocketEndHandler: (handler: () => Promise<void>) => socketEnd.push(handler),
    setCallStanzaHandler: (value: unknown) => { hook = value; },
    sendNode: () => { network++; throw Error('Network forbidden'); },
    onUnexpectedError: () => { throw Error('Unexpected native error'); },
  };
  const owner = await loadNativeVoiceOwner(() => { errors++; });
  owner.attach(socket, { enabled: true, nativeLifecycle: true, legacyCallOwner: false, installedBaileysVersion: '7.2.1' });
  const adapter = owner.get(socket);
  try {
    // Test-only introspection of the pinned native package; no account or relay is used.
    await (adapter as any).manager.ready;
    assert.ok((adapter as any).manager.engine);
    assert.deepEqual(adapter.listOffers(), []);
    assert.equal(typeof hook, 'function');
    assert.equal(ev.listenerCount('call'), 1);
    assert.equal(ev.listenerCount('connection.update'), 1);
    connectionEnd.forEach((handler) => handler());
    ev.emit('connection.update', { connection: 'close' });
  } finally {
    await Promise.all(socketEnd.map((handler) => handler()));
  }
  assert.equal(hook, undefined);
  assert.equal(ev.listenerCount('call'), 0);
  assert.equal(ev.listenerCount('connection.update'), 0);
  assert.equal(network, 0);
  assert.equal(errors, 0);
});

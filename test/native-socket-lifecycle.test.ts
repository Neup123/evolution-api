import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canReuseNativeSocket, nativeLifecycleConfig } from '../src/utils/native-socket-lifecycle.ts';
test('disabled by default and RC14 cannot enable native lifecycle', () => {
  assert.equal(nativeLifecycleConfig(undefined, '7.0.0-rc14'), undefined);
  assert.throws(() => nativeLifecycleConfig('true', '7.0.0-rc14'), /requires/);
  assert.deepEqual(nativeLifecycleConfig('true', '7.2.0'), { autoConnect: false, reconnect: false });
});
test('reuse only registered closed native socket of the active generation', () => {
  let state = 'closed';
  const socket = { connect: async () => {}, destroy: async () => {}, getStatus: () => state };
  assert.equal(canReuseNativeSocket(socket, true, true, 1, 1), true);
  assert.equal(canReuseNativeSocket(socket, true, false, 1, 1), false);
  assert.equal(canReuseNativeSocket(socket, false, true, 1, 1), false);
  assert.equal(canReuseNativeSocket(socket, true, true, 1, 2), false);
  assert.equal(canReuseNativeSocket(socket, true, true, undefined, 1), false);
  state = 'destroyed';
  assert.equal(canReuseNativeSocket(socket, true, true, 1, 1), false);
});

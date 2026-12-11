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

import { createNativeReconnectPolicy, NativeConstructionGate } from '../src/utils/native-socket-lifecycle.ts';
test('single native reconnect policy handles transient, terminal and restart grace cases', () => {
  let now = 100000;
  const policy = createNativeReconnectPolicy(() => now, () => 0);
  const c = { initiatedBy: 'server', attempt: 1, isLoggedIn: true };
  for (const code of [408, 428, 515, 516]) assert.equal(typeof policy({...c,statusCode:code}), 'number');
  assert.equal(policy({...c,statusCode:408,isLoggedIn:false}),false);
  assert.equal(typeof policy({...c,statusCode:401}), 'number');
  now += 31000;
  for (const code of [401,402,403,406,411,440,500]) assert.equal(policy({...c,statusCode:code}),false);
  assert.equal(policy({...c,statusCode:408,initiatedBy:'local'}),false);
  assert.equal(policy({...c,statusCode:408,attempt:9}),false);
});
test('simultaneous initial construction shares one promise and failures release it', async () => {
  const gate = new NativeConstructionGate<number>();
  let count=0;
  const a=gate.run(async()=>{count++;throw Error('initial failure')});
  const b=gate.run(async()=>{count++;return 2});
  assert.equal(a,b);
  await assert.rejects(a,/initial failure/);
  assert.equal(count,1);
  assert.equal(await gate.run(async()=>{count++;return 3}),3);
  assert.equal(count,2);
});

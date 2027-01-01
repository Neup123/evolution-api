import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Readable } from 'node:stream';
import { test } from 'node:test';
import { OptionalVoiceSocketOwner, type VoiceSocket, type VoiceSocketPolicy } from '../src/utils/optional-voip-owner.ts';
import { MAX_VOICE_PLAYBACK_BYTES, OptionalVoiceCalls } from '../src/utils/optional-voip.ts';

function fixture(autoAttach = true) {
  let accepted = 0;
  let destroyed = 0;
  let hung = 0;
  let rejected = 0;
  let stopped = 0;
  let unsubscribed = 0;
  let errors = 0;
  const active = new Map();
  let input: Readable | undefined;
  const call = Object.assign(new EventEmitter(), {
    id: 'a',
    peer: '1@lid',
    status: 'active',
    receiver: { subscribe: () => new PassThrough() },
    subscribe: () => ({ unsubscribe: () => { unsubscribed++; } }),
    hangup: async () => { hung++; end(); },
  });
  const end = () => { call.status = 'ended'; active.delete('a'); call.emit('ended'); };
  const offer = {
    id: 'a', isGroup: false, isVideo: false,
    accept: async () => { accepted++; call.status = 'active'; active.set('a', call); return call; },
    reject: async () => { rejected++; },
  };
  const manager = Object.assign(new EventEmitter(), {
    ringing: new Map([['a', offer]]), active,
    destroy: async () => { destroyed++; end(); },
  });
  const plugin = {
    createCallManager: () => manager,
    entersState: async () => {},
    CallStatus: { Active: 'active', Ended: 'ended' },
    StreamType: { Raw: 'raw' },
    createAudioPlayer: () => Object.assign(new EventEmitter(), {
      play: (stream: Readable) => { input = stream; stream.resume(); },
      stop: () => { stopped++; },
    }),
    createAudioResource: (stream: Readable) => stream,
  };
  const adapter = new OptionalVoiceCalls(plugin as any, {}, true, () => { errors++; });
  if (autoAttach) adapter.attach();
  return { adapter, plugin, manager, call, offer, end, get input() { return input; },
    counts: () => ({ accepted, destroyed, hung, rejected, stopped, unsubscribed, errors }) };
}

test('disabled adapter cannot attach', () => {
  assert.throws(() => new OptionalVoiceCalls({} as any, {}, false, () => {}).attach());
});
test('explicit answer/reject, group and video refusal, one call, idempotent destroy', async () => {
  const f = fixture();
  assert.equal(f.counts().accepted, 0);
  await assert.rejects(f.adapter.answer('other'));
  f.offer.isGroup = true;
  await assert.rejects(f.adapter.answer('a'));
  f.offer.isGroup = false;
  f.offer.isVideo = true;
  await assert.rejects(f.adapter.answer('a'));
  f.offer.isVideo = false;
  await f.adapter.reject('a');
  assert.equal(f.counts().rejected, 1);
  assert.deepEqual(await f.adapter.answer('a'), { id: 'a', peer: '1@lid' });
  assert.throws(() => f.adapter.receivePcm('a', false));
  await assert.rejects(f.adapter.answer('a'));
  await f.adapter.hangup('a');
  assert.equal(f.counts().hung, 1);
  await Promise.all([f.adapter.destroy(), f.adapter.destroy()]);
  assert.equal(f.counts().destroyed, 1);
  assert.throws(() => f.adapter.attach());
});
test('remote hangup frees both media streams and permits the next call', async () => {
  const f = fixture();
  await f.adapter.answer('a');
  const outgoing = new PassThrough();
  f.adapter.playPcm('a', outgoing);
  const incoming = f.adapter.receivePcm('a', true);
  assert.throws(() => f.adapter.receivePcm('a', true), /already attached/);
  f.end();
  assert.equal(outgoing.destroyed, true);
  assert.equal(incoming.destroyed, true);
  assert.equal(f.counts().stopped, 1);
  assert.equal(f.counts().unsubscribed, 1);
  assert.deepEqual(await f.adapter.answer('a'), { id: 'a', peer: '1@lid' });
  await f.adapter.destroy();
});
test('destroy during answer prevents late call and cleans it up', async () => {
  const f = fixture();
  let release!: () => void;
  f.plugin.entersState = () => new Promise<void>((resolve) => { release = resolve; });
  const answer = f.adapter.answer('a');
  const rejected = assert.rejects(answer, /disposed/);
  await new Promise<void>((resolve) => setImmediate(resolve));
  await f.adapter.destroy();
  release();
  await rejected;
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(f.counts().hung, 1);
  assert.throws(() => f.adapter.receivePcm('a', true));
});
test('byte limit and source errors terminate media without releasing the call', async () => {
  const f = fixture();
  await f.adapter.answer('a');
  const source = new PassThrough();
  f.adapter.playPcm('a', source);
  source.write(Buffer.alloc(MAX_VOICE_PLAYBACK_BYTES + 1));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(source.destroyed, true);
  assert.equal(f.counts().errors, 1);
  const next = new PassThrough();
  f.adapter.playPcm('a', next);
  next.destroy(new Error('synthetic source failure'));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(f.counts().errors, 2);
  await f.adapter.hangup('a');
  assert.equal(f.counts().hung, 1);
  await f.adapter.destroy();
});

test('transport close aborts the upstream state wait and releases the pending answer', async () => {
  const f = fixture();
  f.plugin.entersState = ((_call: unknown, _status: unknown, signal: AbortSignal) =>
    new Promise<void>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    })) as typeof f.plugin.entersState;
  const answer = f.adapter.answer('a');
  const rejected = assert.rejects(answer, /connection closed/);
  await new Promise<void>((resolve) => setImmediate(resolve));
  f.adapter.connectionLost();
  await rejected;
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(f.counts().hung, 1);
  f.plugin.entersState = async () => {};
  assert.deepEqual(await f.adapter.answer('a'), { id: 'a', peer: '1@lid' });
  await f.adapter.destroy();
});

test('transport close releases both media streams before the engine emits ended', async () => {
  const f = fixture();
  await f.adapter.answer('a');
  const outgoing = new PassThrough();
  f.adapter.playPcm('a', outgoing);
  const incoming = f.adapter.receivePcm('a', true);
  f.adapter.connectionLost();
  assert.equal(outgoing.destroyed, true);
  assert.equal(incoming.destroyed, true);
  assert.throws(() => f.adapter.receivePcm('a', true));
  assert.equal(f.counts().unsubscribed, 1);
  f.end();
  await f.adapter.answer('a');
  await f.adapter.destroy();
});

test('upstream player can emit idle before error and the failure is still reported once', async () => {
  const f = fixture();
  await f.adapter.answer('a');
  const player = Object.assign(new EventEmitter(), {
    play: () => {},
    stop: () => {},
  });
  f.plugin.createAudioPlayer = (() => player) as typeof f.plugin.createAudioPlayer;
  const source = new PassThrough();
  f.adapter.playPcm('a', source);
  player.emit('idle');
  player.emit('error', new Error('synthetic player failure'));
  player.emit('error', new Error('duplicate error'));
  assert.equal(source.destroyed, true);
  assert.equal(f.counts().errors, 1);
  assert.equal(f.counts().unsubscribed, 1);
  assert.throws(() => f.adapter.playPcm('a', source), /no longer readable/);
  await f.adapter.destroy();
});

function socketFixture() {
  let status = 'open';
  const connections: (() => void)[] = [];
  const terminal: (() => Promise<void>)[] = [];
  const socket: VoiceSocket = {
    getStatus: () => status,
    registerConnectionEndHandler: (handler) => { connections.push(handler); },
    registerSocketEndHandler: (handler) => { terminal.push(handler); },
  };
  return {
    socket, connections, terminal,
    close: () => { status = 'closed'; connections.forEach((handler) => handler()); },
    open: () => { status = 'open'; },
    destroy: async () => {
      status = 'destroyed';
      await Promise.all(terminal.map((handler) => handler()));
    },
  };
}
const policy: VoiceSocketPolicy = {
  enabled: true, installedBaileysVersion: '7.4.0', nativeLifecycle: true, legacyCallOwner: false,
};

test('owner refuses disabled, incompatible and conflicting configurations before installing hooks', () => {
  const s = socketFixture();
  const owner = new OptionalVoiceSocketOwner(() => assert.fail('must not create adapter'));
  for (const override of [
    { enabled: false }, { nativeLifecycle: false }, { legacyCallOwner: true }, { installedBaileysVersion: '7.0.0-rc14' }, { installedBaileysVersion: '7.2.0' }, { installedBaileysVersion: '7.3.1' },
  ]) assert.throws(() => owner.attach(s.socket, { ...policy, ...override }), /exclusive/);
  assert.equal(s.connections.length, 0);
  assert.equal(s.terminal.length, 0);
});

test('owner attaches exactly once, fences closed transport and ignores old socket callbacks', async () => {
  const first = socketFixture();
  const second = socketFixture();
  const fixtures = new Map([[first.socket, fixture(false)], [second.socket, fixture(false)]]);
  const owner = new OptionalVoiceSocketOwner((socket) => fixtures.get(socket)!.adapter);
  owner.attach(first.socket, policy);
  owner.attach(first.socket, policy);
  assert.equal(first.connections.length, 1);
  assert.equal(first.terminal.length, 1);
  assert.throws(() => owner.attach(second.socket, policy), /disposal/);
  const old = owner.get(first.socket);
  await old.answer('a');
  const media = old.receivePcm('a', true);
  first.close();
  assert.equal(media.destroyed, true);
  assert.throws(() => owner.get(first.socket), /unavailable/);
  first.open();
  assert.equal(owner.get(first.socket), old);
  await first.destroy();
  assert.equal(fixtures.get(first.socket)!.counts().destroyed, 1);
  assert.throws(() => owner.attach(first.socket, policy), /retired/);
  owner.attach(second.socket, policy);
  first.connections[0]();
  await first.terminal[0]();
  assert.equal(owner.get(second.socket), fixtures.get(second.socket)!.adapter);
  await second.destroy();
});

test('owner waits for disposal and does not replace a failed native cleanup', async () => {
  const first = socketFixture();
  const second = socketFixture();
  const f = fixture(false);
  let reject!: (error: Error) => void;
  f.manager.destroy = () => new Promise<void>((_resolve, fail) => { reject = fail; });
  const owner = new OptionalVoiceSocketOwner(() => f.adapter);
  owner.attach(first.socket, policy);
  const disposal = owner.dispose(first.socket);
  const rejected = assert.rejects(disposal, /cleanup failed/);
  assert.equal(disposal, owner.dispose(first.socket));
  assert.throws(() => owner.get(first.socket), /unavailable/);
  assert.throws(() => owner.attach(second.socket, policy), /disposal/);
  await new Promise<void>((resolve) => setImmediate(resolve));
  reject(new Error('cleanup failed'));
  await rejected;
  assert.throws(() => owner.attach(second.socket, policy), /disposal/);
});

test('transport close rejects an unsettled native accept promptly and fences any late call', async () => {
  const f = fixture();
  const original = f.offer.accept;
  let release!: () => void;
  f.offer.accept = async () => {
    await new Promise<void>((resolve) => { release = resolve; });
    return original();
  };
  const answer = f.adapter.answer('a');
  const rejected = assert.rejects(answer, /connection closed/);
  await new Promise<void>((resolve) => setImmediate(resolve));
  f.adapter.connectionLost();
  await rejected;
  await assert.rejects(f.adapter.answer('a'), /busy/);
  assert.equal(f.counts().accepted, 0);
  release();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(f.counts().hung, 1);
  f.offer.accept = original;
  assert.deepEqual(await f.adapter.answer('a'), { id: 'a', peer: '1@lid' });
  await f.adapter.destroy();
});

test('offer list does not expose native objects and receive close destroys native source', async () => {
  const f = fixture();
  assert.deepEqual(f.adapter.listOffers(), [{ id: 'a', caller: undefined, isGroup: false, isVideo: false, supported: true }]);
  await f.adapter.answer('a');
  const native = new PassThrough();
  f.call.receiver.subscribe = () => native;
  const pcm = f.adapter.receivePcm('a', true);
  pcm.destroy();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(native.destroyed, true);
  await f.adapter.destroy();
});

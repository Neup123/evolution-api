import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { voiceCallId, voiceCommand } from '../src/utils/native-voice-command.ts';
import { assertNativeVoicePolicy } from '../src/utils/optional-voip-runtime.ts';
import { fixtureClass } from './helpers/production-method-fixture.ts';

function fixture() {
  const calls: string[] = [];
  const socket = {};
  let settings: any = {};
  let playback: Readable | undefined;
  let duringSettings: (() => void) | undefined;
  const adapter = {
    listOffers: () => [{ id: 'one', supported: true }],
    answer: async (id: string) => { calls.push('answer:' + id); return { id, peer: '1@lid' }; },
    reject: async (id: string) => { calls.push('reject:' + id); },
    hangup: async (id: string) => { calls.push('hangup:' + id); },
    playPcm: (id: string, source: Readable) => {
      calls.push('play:' + id);
      playback = source;
    },
    receivePcm: (id: string, consent: boolean) => {
      assert.equal(consent, true); calls.push('receive:' + id); return Readable.from([Buffer.alloc(2)]);
    },
  };
  const Fixture = fixtureClass('src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts', 'BaileysStartupService',
    ['requireNativeVoice', 'nativeVoiceControl', 'nativeVoiceReceive'], { voiceCallId, voiceCommand, assertNativeVoicePolicy, BadRequestException: Error, Readable });
  const service = Object.assign(new Fixture(), {
    client: socket, nativeVoiceRequested: () => true, nativeLifecycleEnabled: () => true,
    endSession: false, nativeStopping: false,
    nativeVoiceOwner: { get: (current: unknown) => { assert.equal(current, socket); return adapter; } },
    findSettings: async () => { duringSettings?.(); return settings; },
  });
  return { service, calls, get playback() { return playback; }, settings: (value: unknown) => { settings = value; }, duringSettings: (fn: () => void) => { duringSettings = fn; } };
}

test('selected current instance can list, answer, reject, hang up and receive consented audio', async () => {
  const f = fixture();
  assert.deepEqual(await f.service.nativeVoiceControl({ action: 'offers' }), { offers: [{ id: 'one', supported: true }] });
  assert.deepEqual(await f.service.nativeVoiceControl({ action: 'answer', id: 'one', confirm: true }), { id: 'one', peer: '1@lid', active: true });
  for (const action of ['reject', 'hangup'])
    assert.deepEqual(await f.service.nativeVoiceControl({ action, id: 'one', confirm: true }), { accepted: true, remoteStateVerified: false });
  assert.deepEqual(await f.service.nativeVoiceControl({ action: 'playPcm', id: 'one', confirm: true, consent: true, pcmBase64: 'AAE=' }), { accepted: true, playbackCompleted: false });
  const chunks: Buffer[] = [];
  for await (const chunk of f.playback!) chunks.push(chunk);
  assert.deepEqual(Buffer.concat(chunks), Buffer.from([0, 1]));
  const source = await f.service.nativeVoiceReceive({ id: 'one', consent: true });
  source.destroy();
  assert.deepEqual(f.calls, ['answer:one', 'reject:one', 'hangup:one', 'play:one', 'receive:one']);
});

test('invalid operations, disabled flags, settings conflicts and socket replacement cannot reach adapter', async () => {
  const f = fixture();
  await assert.rejects(f.service.nativeVoiceControl({ action: 'answer', id: 'one' }));
  await assert.rejects(f.service.nativeVoiceReceive({ id: 'one', consent: false }));
  f.service.nativeVoiceRequested = () => false;
  await assert.rejects(f.service.nativeVoiceControl({ action: 'offers' }));
  f.service.nativeVoiceRequested = () => true;
  f.settings({ rejectCall: true });
  await assert.rejects(f.service.nativeVoiceControl({ action: 'answer', id: 'one', confirm: true }));
  f.settings({});
  f.duringSettings(() => { f.service.client = {}; });
  await assert.rejects(f.service.nativeVoiceControl({ action: 'answer', id: 'one', confirm: true }));
  assert.deepEqual(f.calls, []);
});

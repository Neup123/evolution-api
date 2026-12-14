import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_VOICE_BASE64_LENGTH, voiceCallId, voiceCommand, voicePcm } from '../src/utils/native-voice-command.ts';
import { assertNativeVoicePolicy, nativeVoiceRequested } from '../src/utils/optional-voip-runtime.ts';

test('only exact explicitly selected instances can use native voice', () => {
  assert.equal(nativeVoiceRequested('a', {}), false);
  assert.equal(nativeVoiceRequested('a', { EVOLUTION_NATIVE_VOIP: 'true', EVOLUTION_NATIVE_VOIP_INSTANCES: '*' }), false);
  const env = { EVOLUTION_NATIVE_VOIP: 'true', EVOLUTION_NATIVE_VOIP_INSTANCES: ' ab, a, c ' };
  assert.equal(nativeVoiceRequested('a', env), true);
  assert.equal(nativeVoiceRequested('b', env), false);
  assert.equal(nativeVoiceRequested('', env), false);
  assert.doesNotThrow(() => assertNativeVoicePolicy({}));
  for (const settings of [{ rejectCall: true }, { msgCall: 'reply' }, { wavoipToken: 'fixture' }])
    assert.throws(() => assertNativeVoicePolicy(settings), /ownership/);
});

test('native call operations require explicit confirmation, valid id, and consent for playback', () => {
  assert.deepEqual(voiceCommand({ action: 'offers' }), { action: 'offers' });
  for (const action of ['answer', 'reject', 'hangup', 'playPcm'])
    assert.throws(() => voiceCommand({ action, id: 'a' }), /confirmation/);
  assert.deepEqual(voiceCommand({ action: 'answer', id: 'a-1', confirm: true }), { action: 'answer', id: 'a-1' });
  assert.throws(() => voiceCommand({ action: 'unknown', id: 'a', confirm: true }), /Unsupported/);
  for (const id of [undefined, 1, '', 'a/b', 'a b', 'a'.repeat(129)]) assert.throws(() => voiceCallId(id));
  const pcm = Buffer.from([0, 1, 2, 3]);
  assert.deepEqual(voiceCommand({ action: 'playPcm', id: 'a', confirm: true, consent: true, pcmBase64: pcm.toString('base64') }), { action: 'playPcm', id: 'a', pcm });
  assert.throws(() => voicePcm('AAE=', false), /consent/);
  for (const data of ['', '!', 'AB==', 'AA==', ' AA=', 'A'.repeat(MAX_VOICE_BASE64_LENGTH + 4)])
    assert.throws(() => voicePcm(data, true));
});

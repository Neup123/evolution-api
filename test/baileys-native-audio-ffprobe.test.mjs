import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
assert.equal(require('baileys/package.json').version, '7.2.2');
const root = dirname(require.resolve('baileys/package.json'));
const { getAudioDuration, getAudioWaveform } = await import(
  pathToFileURL(join(root, 'lib/Utils/messages-media.js')).href
);
const directory = await mkdtemp(join(tmpdir(), 'evo-audio-ffprobe-'));
after(() => rm(directory, { recursive: true, force: true }));

// FFmpeg is a fixture generator, not the implementation under test. FFprobe
// independently reports duration including codec padding/container semantics.
const formats = [
  ['pcm.wav', ['-c:a', 'pcm_s16le']],
  ['opus.ogg', ['-c:a', 'libopus']],
  ['vorbis.ogg', ['-c:a', 'libvorbis']],
  ['flac.flac', ['-c:a', 'flac']],
  ['cbr.mp3', ['-c:a', 'libmp3lame', '-b:a', '96k']],
  ['vbr.mp3', ['-c:a', 'libmp3lame', '-q:a', '4']],
  ['adts.aac', ['-c:a', 'aac', '-f', 'adts']],
  ['ordinary.m4a', ['-c:a', 'aac', '-movflags', '+faststart']],
  ['fragmented.mp4', ['-c:a', 'aac', '-movflags', '+frag_keyframe+empty_moov', '-frag_duration', '500000']],
];

for (const [name, options] of formats) {
  test('installed native duration matches FFprobe for ' + name, { timeout: 15000 }, async () => {
    const file = join(directory, name);
    execFileSync('ffmpeg', [
      '-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi',
      '-i', 'sine=frequency=440:sample_rate=48000:duration=2.3',
      '-ac', '1', ...options, file,
    ], { timeout: 10000 });
    const output = execFileSync('ffprobe', [
      '-v', 'error', '-show_entries', 'format=duration', '-of', 'json', file,
    ], { encoding: 'utf8', timeout: 5000 });
    const expected = Number(JSON.parse(output).format.duration);
    assert.ok(Number.isFinite(expected) && expected > 2 && expected < 3, output);
    const bytes = await readFile(file);
    const actual = await Promise.all([
      getAudioDuration(file),
      getAudioDuration(bytes),
      getAudioDuration(Readable.from([bytes.subarray(0, 100), bytes.subarray(100)])),
    ]);
    // 150 ms accommodates codec padding, container edit lists and ADTS
    // duration estimation; all three input forms must agree.
    for (const value of actual) {
      assert.equal(typeof value, 'number', name + ' duration missing');
      assert.ok(Math.abs(value - expected) <= 0.15, name + ': native=' + value + ' ffprobe=' + expected);
      assert.ok(Math.abs(value - actual[0]) < 1e-6, name + ' input forms disagree');
    }
    console.log('AUDIO_DURATION_COMPARISON ' + JSON.stringify({ name, expected, actual }));
    if (name === 'pcm.wav' || name === 'opus.ogg') {
      const waveform = await getAudioWaveform(bytes);
      assert.equal(waveform?.length, 64);
      assert.ok(waveform.some((n) => n > 0) && waveform.every((n) => n <= 100));
    }
  });
}

test('oversized nonseekable audio stops at the installed native stream budget', { timeout: 10000 }, async () => {
  const block = Buffer.alloc(1024 * 1024);
  let produced = 0;
  let closed = false;
  async function* source() {
    try {
      for (let i = 0; i < 128; i++) {
        produced++;
        yield block;
      }
    } finally { closed = true; }
  }
  assert.equal(await getAudioDuration(Readable.from(source())), undefined);
  assert.ok(produced >= 65 && produced < 128, 'stream consumed beyond expected budget: ' + produced);
  assert.equal(closed, true);
});

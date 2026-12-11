import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasGifOptions, normalizeVideoGifOptions } from '../src/utils/media-gif-options.ts';

test('omitted GIF flags preserve ordinary video and non-video sends', () => {
  assert.deepEqual(normalizeVideoGifOptions({ mediatype: 'video' }), { gifPlayback: false });
  for (const mediatype of ['image', 'audio', 'document', 'ptv']) {
    assert.equal(normalizeVideoGifOptions({ mediatype }), undefined);
    assert.equal(hasGifOptions({ mediatype }), false);
  }
});

test('JSON and multipart GIF values normalize without truthy string coercion', () => {
  for (const gifPlayback of [true, 'true', false, 'false']) {
    for (const gifAttribution of [0, 1, 2, '0', '1', '2']) {
      const input = { mediatype: 'video', gifPlayback, gifAttribution };
      assert.equal(hasGifOptions(input), true);
      assert.deepEqual(normalizeVideoGifOptions(input), { gifPlayback: gifPlayback === true || gifPlayback === 'true', gifAttribution: Number(gifAttribution) });
    }
  }
});

test('reject unsupported media and invalid values before preparing upload', () => {
  for (const mediatype of ['image', 'audio', 'document', 'ptv']) {
    assert.throws(() => normalizeVideoGifOptions({ mediatype, gifPlayback: false }), /video media/);
    assert.throws(() => normalizeVideoGifOptions({ mediatype, gifAttribution: 0 }), /video media/);
  }
  for (const gifPlayback of ['TRUE', '', 1, null]) {
    assert.throws(() => normalizeVideoGifOptions({ mediatype: 'video', gifPlayback } as any), /gifPlayback/);
  }
  for (const gifAttribution of ['', '01', ' 1', 3, -1, 0.1, null, false]) {
    assert.throws(() => normalizeVideoGifOptions({ mediatype: 'video', gifAttribution } as any), /gifAttribution/);
  }
});

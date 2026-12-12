import assert from 'node:assert/strict';
import { test } from 'node:test';

import { httpContentType } from '../src/utils/http-content-type.ts';

test('HTTP header normalization accepts one media type and removes parameters', () => {
  assert.equal(httpContentType(' IMAGE/JPEG ; charset=binary'), 'image/jpeg');
  assert.equal(httpContentType('application/vnd.example+json'), 'application/vnd.example+json');
  assert.equal(httpContentType('application/octet-stream'), 'application/octet-stream');
});

test('HTTP header normalization rejects non-string and ambiguous or injected media types', () => {
  for (const value of [null, undefined, false, 1, ['image/jpeg'], {}, '', 'image/*', 'image/jpeg, text/plain', 'image/jpeg\r\nX-Test: a', 'bad', 'image / jpeg']) {
    assert.equal(httpContentType(value), false);
  }
});

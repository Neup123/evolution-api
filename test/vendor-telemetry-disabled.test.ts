import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import axios from 'axios';

import { sendTelemetry } from '../src/utils/sendTelemetry';

test('legacy telemetry settings cannot cause an outbound request', async () => {
  const originalPost = axios.post;
  let calls = 0;
  process.env.TELEMETRY_ENABLED = 'true';
  process.env.TELEMETRY_URL = 'https://example.invalid/telemetry';
  axios.post = (async () => { calls++; throw new Error('unexpected network request'); }) as typeof axios.post;
  try {
    await sendTelemetry('/message/sendText');
    assert.equal(calls, 0);
  } finally {
    axios.post = originalPost;
    delete process.env.TELEMETRY_ENABLED;
    delete process.env.TELEMETRY_URL;
  }
});

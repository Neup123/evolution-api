import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildLinkedQueuePayload, LINKED_QUEUE_MAX_BYTES, linkedQueueId, readLinkedQueuePayload } from '../src/utils/linked-publication-queue';

const recipient = '111@lid';
const owner = '123@s.whatsapp.net';
const request = { messageId: 'stable-part', settingsTemplateId: 'template', delay: 500 };
const expected = { recipient, owner, settingsTemplateId: 'template' };
const serialize = (value: any): unknown => {
  if (value instanceof Uint8Array) return { $base64: Buffer.from(value).toString('base64') };
  if (Array.isArray(value)) return value.map(serialize);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, serialize(item)]));
  return value;
};

test('linked queue preserves immutable bytes, exact recipient, owner, message ID and template', () => {
  const image = Buffer.from('fixture');
  const content = { image, association: { type: 'MEDIA_ALBUM', parent: { id: 'parent', remoteJid: recipient, fromMe: true } } };
  const payload = buildLinkedQueuePayload(recipient, owner, request, content, serialize);
  image.fill(0);
  assert.deepEqual((payload.content as any).image, { $base64: Buffer.from('fixture').toString('base64') });
  assert.deepEqual(readLinkedQueuePayload(JSON.parse(JSON.stringify(payload)), expected), payload);
  assert.equal(payload.messageId, request.messageId);
  assert.equal(payload.delay, 500);
  assert.equal(linkedQueueId('instance', request.messageId), linkedQueueId('instance', request.messageId));
  assert.notEqual(linkedQueueId('instance', request.messageId), linkedQueueId('other', request.messageId));
  assert.notEqual(linkedQueueId('instance', request.messageId), linkedQueueId('instance', 'other'));
});

test('linked queue rejects mutable URLs, oversize serialized bytes and missing identity', () => {
  assert.throws(() => buildLinkedQueuePayload(recipient, owner, request, { image: { url: 'https://example.invalid/image' } }, serialize), /immutable binary/);
  assert.throws(() => buildLinkedQueuePayload(recipient, owner, request, { image: Buffer.alloc(LINKED_QUEUE_MAX_BYTES) }, serialize), /payload limit/);
  assert.throws(() => buildLinkedQueuePayload(recipient, owner, {}, { album: {} }, serialize), /stable messageId/);
  assert.throws(() => buildLinkedQueuePayload(recipient, '', request, { album: {} }, serialize), /connected account/);
});

test('linked queue cannot replay under a different owner, recipient or template', () => {
  const payload = buildLinkedQueuePayload(recipient, owner, request, { album: { expectedImageCount: 2 } }, serialize);
  for (const mismatch of [{ owner: '999@s.whatsapp.net' }, { recipient: '222@lid' }, { settingsTemplateId: null }]) {
    assert.throws(() => readLinkedQueuePayload(payload, { ...expected, ...mismatch }), /no longer valid/);
  }
  assert.throws(() => readLinkedQueuePayload({ ...payload, messageId: '' }, expected), /no longer valid/);
  assert.throws(() => readLinkedQueuePayload({ ...payload, delay: -1 }, expected), /no longer valid/);
});

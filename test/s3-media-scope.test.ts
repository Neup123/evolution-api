import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scopedMediaWhere } from '../src/api/integrations/storage/s3/services/media-scope.ts';

const tenant = 'authorized-instance';
const scope = { Instance: { is: { name: tenant } }, Message: { is: { Instance: { is: { name: tenant } } } } };

test('media scope is derived only from the authenticated path', () => {
  const unexpected = { id: 'media-a', type: 'image', instanceId: 'other-instance', OR: [{}], expiry: 60 };
  assert.deepEqual(scopedMediaWhere(tenant, unexpected), { ...scope, id: 'media-a', type: 'image' });
  assert.deepEqual(scopedMediaWhere(tenant), scope);
  assert.throws(() => scopedMediaWhere('', unexpected), /Authenticated instance/);
});

test('legacy numeric message ID is normalized for both provider schemas', () => {
  assert.deepEqual(scopedMediaWhere(tenant, { messageId: 123 }), { ...scope, messageId: '123' });
  assert.throws(() => scopedMediaWhere(tenant, { messageId: NaN }), /Invalid message id/);
  assert.throws(() => scopedMediaWhere(tenant, { id: '' }), /Invalid media id/);
  assert.throws(() => scopedMediaWhere(tenant, { type: '' }), /Invalid media type/);
});

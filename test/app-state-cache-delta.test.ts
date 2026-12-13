import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contactDelta, scopedGroupCacheKey } from '../src/utils/app-state-cache-delta.ts';
test('avatar change, explicit removal and unrelated contact updates differ', () => {
  const id = '123@lid';
  assert.deepEqual(contactDelta({ id, name: 'Example' }, 'A'), { data: { remoteJid: id, instanceId: 'A', pushName: 'Example' }, pictureChanged: false });
  assert.deepEqual(contactDelta({ id, imgUrl: 'changed' }, 'A'), { data: { remoteJid: id, instanceId: 'A' }, pictureChanged: true });
  assert.deepEqual(contactDelta({ id, imgUrl: null }, 'A'), { data: { remoteJid: id, instanceId: 'A', profilePicUrl: null }, pictureChanged: false });
  assert.deepEqual(contactDelta({ id, imgUrl: 'removed' }, 'A'), { data: { remoteJid: id, instanceId: 'A', profilePicUrl: null }, pictureChanged: false });
  assert.deepEqual(contactDelta({ id, imgUrl: 'https://example.invalid/avatar' }, 'B'), { data: { remoteJid: id, instanceId: 'B', profilePicUrl: 'https://example.invalid/avatar' }, pictureChanged: false });
  assert.equal(contactDelta({ name: 'missing ID' }, 'A'), undefined);
});
test('group cache cannot share across instances', () => {
  assert.notEqual(scopedGroupCacheKey('A', '123@g.us'), scopedGroupCacheKey('B', '123@g.us'));
  assert.throws(() => scopedGroupCacheKey('A', '123@lid'));
});

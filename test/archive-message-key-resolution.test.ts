import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hydrateArchivedMessageSecret, revokeArchiveLookup, selectArchivedMessage } from '../src/api/services/message-key.service.ts';

const pn = '15551234567@s.whatsapp.net';
const lid = '123456789@lid';
const group = '120363000000000000@g.us';
const base = { instanceId: 'instance-A', waMessageId: 'message-id', remoteJid: lid, remoteJidAlt: pn,
  key: { id: 'message-id', remoteJid: lid, remoteJidAlt: pn, fromMe: false } };

test('only stored PN/LID aliases can resolve an archived direct message', () => {
  assert.equal(selectArchivedMessage([base], 'instance-A', { id: 'message-id', remoteJid: pn, fromMe: false }, true), base);
  assert.equal(selectArchivedMessage([base], 'instance-A', { id: 'message-id', remoteJid: lid, fromMe: false }, true), base);
  assert.equal(selectArchivedMessage([base], 'instance-A', { id: 'message-id', remoteJid: 'other@lid', remoteJidAlt: lid, fromMe: false }, true), undefined);
  assert.equal(selectArchivedMessage([base], 'instance-B', base.key, true), undefined);
  assert.equal(selectArchivedMessage([base], 'instance-A', { ...base.key, fromMe: true }, true), undefined);
  assert.equal(selectArchivedMessage([base], 'instance-A', { id: 'message-id' }, true), undefined);
  assert.equal(selectArchivedMessage([base], 'instance-A', { id: 'message-id' }), base);
});

test('group participant identity and direction cannot be replaced by requester alternates', () => {
  const row = { ...base, remoteJid: group, remoteJidAlt: null, participant: lid,
    key: { id: 'message-id', remoteJid: group, participant: lid, participantAlt: pn, fromMe: false } };
  assert.equal(selectArchivedMessage([row], 'instance-A', { ...row.key, participant: pn }, true), row);
  assert.equal(selectArchivedMessage([row], 'instance-A', { ...row.key, participant: 'other@lid', participantAlt: lid }, true), undefined);
  assert.equal(selectArchivedMessage([row], 'instance-A', { ...row.key, fromMe: true }, true), undefined);
  assert.equal(selectArchivedMessage([row, { ...row }], 'instance-A', row.key, true), undefined);
  assert.equal(selectArchivedMessage([{ ...row, waMessageId: 'other' }], 'instance-A', row.key, true), undefined);
});

test('legacy base64 secret hydration is non-mutating and length-checked', () => {
  const value = Buffer.alloc(32, 7).toString('base64');
  const message = { messageContextInfo: { messageSecret: value, other: 'retained' }, conversation: 'fixture' };
  const result = hydrateArchivedMessageSecret(message);
  assert.deepEqual(result.messageContextInfo.messageSecret, Buffer.alloc(32, 7));
  assert.equal(result.messageContextInfo.other, 'retained');
  assert.equal(message.messageContextInfo.messageSecret, value);
  const malformed = { messageContextInfo: { messageSecret: 'bad' } };
  assert.equal(hydrateArchivedMessageSecret(malformed), malformed);
});

test('Prisma numeric byte objects and Buffer JSON recover the original secret without mutation', () => {
  const bytes = Buffer.alloc(32, 29);
  for (const value of [JSON.parse(JSON.stringify(new Uint8Array(bytes))), bytes.toJSON(), [...bytes]]) {
    const message = { messageContextInfo: { messageSecret: value } };
    const recovered = hydrateArchivedMessageSecret(message);
    assert.deepEqual(recovered.messageContextInfo.messageSecret, bytes);
    assert.equal(message.messageContextInfo.messageSecret, value);
  }
  const invalid = { messageContextInfo: { messageSecret: { 0: 29, 1: 300 } } };
  assert.equal(hydrateArchivedMessageSecret(invalid), invalid);
});

test('raw admin revoke resolves the target participant rather than the revoker', () => {
  const outer = { id: 'revoke', remoteJid: group, participant: '987@lid', fromMe: false };
  assert.deepEqual(revokeArchiveLookup(outer, { id: 'message-id', remoteJid: group, participant: pn }), { id: 'message-id', remoteJid: group, participant: pn });
  assert.equal(revokeArchiveLookup(outer, { id: 'message-id', remoteJid: '456@g.us', participant: pn }), undefined);
  assert.deepEqual(revokeArchiveLookup({ id: 'r', remoteJid: lid, fromMe: false }, { id: 'm', fromMe: true }), { id: 'm', remoteJid: lid, fromMe: false });
});

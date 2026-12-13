import assert from 'node:assert/strict';
import test from 'node:test';
import { directReceiptEvidence } from '../src/api/services/message-archive.service.ts';

const key = { remoteJid: '12345@s.whatsapp.net', fromMe: true };
const t = 1789542377;
const date = (seconds: number) => new Date(seconds * 1000);

test('delivery is not inferred from missing or malformed receipt times', () => {
  for (const receipt of [{}, { receiptTimestamp: 0 }, { receiptTimestamp: t - 1 }, { receiptTimestamp: '123' }, { receiptTimestamp: NaN }]) {
    assert.equal(directReceiptEvidence(key, receipt, { archiveState: 'SERVER_ACCEPTED' }, t), undefined);
  }
  const delivery = directReceiptEvidence(key, { receiptTimestamp: t + 5 }, { archiveState: 'SERVER_ACCEPTED' }, t);
  assert.equal(delivery?.archiveState, 'DELIVERED');
  assert.equal(delivery?.status, 'DELIVERY_ACK');
  assert.deepEqual(delivery?.deliveredAt, date(t + 5));
  assert.equal(delivery?.readAt, undefined);
});

test('out-of-order receipts preserve strongest state and earliest timestamps', () => {
  const played = directReceiptEvidence(key, { playedTimestamp: t + 30 }, { archiveState: 'SERVER_ACCEPTED' }, t)!;
  const read = directReceiptEvidence(key, { readTimestamp: t + 20 }, played, t)!;
  const delivered = directReceiptEvidence(key, { receiptTimestamp: t + 10 }, read, t)!;
  assert.equal(delivered.archiveState, 'PLAYED');
  assert.equal(delivered.status, 'PLAYED');
  assert.deepEqual(delivered.deliveredAt, date(t + 10));
  assert.deepEqual(delivered.readAt, date(t + 20));
  assert.deepEqual(delivered.playedAt, date(t + 30));
  assert.deepEqual(directReceiptEvidence(key, { receiptTimestamp: t + 10 }, delivered, t), delivered);
  assert.deepEqual(directReceiptEvidence(key, { receiptTimestamp: t + 15 }, delivered, t), delivered);
  assert.equal(Object.hasOwn(delivered, 'messageTimestamp'), false);
});

test('direct PN and LID receipts accept either direction; group receipts remain recipient-specific', () => {
  assert.equal(directReceiptEvidence({ remoteJid: '456@lid', fromMe: false }, { readTimestamp: t + 1 }, {}, t)?.archiveState, 'READ');
  for (const remoteJid of ['123@g.us', 'status@broadcast', '123@newsletter', undefined]) {
    assert.equal(directReceiptEvidence({ remoteJid, fromMe: true }, { readTimestamp: t + 1 }, {}, t), undefined);
  }
  assert.equal(directReceiptEvidence({ remoteJid: key.remoteJid }, { readTimestamp: t + 1 }, {}, t), undefined);
});

test('late direct receipts cannot revive deleted archive content', () => {
  assert.equal(directReceiptEvidence(key, { playedTimestamp: t + 5 }, { status: 'DELETED' }, t), undefined);
  assert.equal(directReceiptEvidence(key, { readTimestamp: t + 5 }, { key: { deleted: true } }, t), undefined);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  CurrentStoredReceiptEvidence,
  executeStoredMessageReceipt,
  StoredReceiptError,
  type StoredReceiptErrorCode,
  type StoredReceiptRow,
  type StoredReceiptScope,
  storedReceiptPublicError,
} from '../src/api/services/stored-message-receipt.service';

const scope: StoredReceiptScope = {
  socket: {},
  generation: 1,
  ownerJid: '111111@s.whatsapp.net',
  instanceId: 'fixture',
};
const makeRow = (id: string, remoteJid: string, keyFields: Record<string, unknown> = {}): StoredReceiptRow => ({
  id,
  instanceId: scope.instanceId,
  waMessageId: 'WA-' + id,
  archiveOrigin: 'WHATSAPP_EVENT',
  archiveState: 'AUTHORITATIVE',
  key: { id: 'WA-' + id, remoteJid, fromMe: false, ...keyFields },
});

const errorCode = (code: StoredReceiptErrorCode) => (error: unknown) =>
  error instanceof StoredReceiptError && error.code === code;

function fixture(rows: StoredReceiptRow[], ownerScope = scope, capacity?: number) {
  const calls: unknown[] = [];
  let loads = 0;
  let current = true;
  let readError: Error | undefined;
  let loseAfterInvoke = false;
  const evidence = new CurrentStoredReceiptEvidence(capacity);
  const deps = {
    scope: ownerScope,
    current: () => current,
    evidence,
    findRows: async (ids: string[]) => {
      loads++;
      return rows.filter((row) => ids.includes(row.id)).reverse();
    },
    read: async (keys: unknown[], options?: { perChat: boolean }) => {
      calls.push({ method: 'readMessages', keys, options });
      if (loseAfterInvoke) current = false;
      if (readError) throw readError;
    },
    played: async (key: unknown) => {
      calls.push({ method: 'markPlayed', key });
      if (loseAfterInvoke) current = false;
      if (readError) throw readError;
    },
  };
  return {
    deps,
    calls,
    evidence,
    loads: () => loads,
    observe: (row: StoredReceiptRow, key = row.key) => evidence.remember(ownerScope, row, key),
    setCurrent: (value: boolean) => (current = value),
    rejectAfterInvoke: (value: Error) => (readError = value),
    loseAfterInvoke: () => (loseAfterInvoke = true),
  };
}

test('stored 7.4 receipts resolve exact current observed incoming IDs and explicit perChat without local delivery claims', async () => {
  // Same digits in PN and LID are separate identities. Group authority is the
  // exact observed author. No caller JID, device routing or inferred alias.
  const pn = makeRow('pn', '123456@s.whatsapp.net');
  const lid = makeRow('lid', '123456@lid');
  const group = makeRow('group', '120363123456@g.us', { participant: '987654@lid', device: 4 });
  const status = makeRow('status', 'status@broadcast', {
    participant: '555555@lid',
    participantAlt: '444444@s.whatsapp.net',
  });
  const newsletter = makeRow('news', '120363987654@newsletter');
  const f = fixture([pn, lid, group, status, newsletter]);
  for (const row of [pn, lid, group, status, newsletter]) assert.equal(f.observe(row), true);
  assert.deepEqual(
    await executeStoredMessageReceipt('readMessages', { messageIds: ['pn', 'lid', 'group', 'status', 'news'] }, f.deps),
    { method: 'readMessages', result: null },
  );
  assert.deepEqual(f.calls[0], {
    method: 'readMessages',
    keys: [
      pn.key,
      lid.key,
      { id: 'WA-group', remoteJid: '120363123456@g.us', fromMe: false, participant: '987654@lid' },
      status.key,
      newsletter.key,
    ],
    options: undefined,
  });
  await executeStoredMessageReceipt('readMessages', { messageIds: ['group'], perChat: false }, f.deps);
  await executeStoredMessageReceipt('readMessages', { messageIds: ['group', 'news'], perChat: true }, f.deps);
  // An inherited property cannot silently opt a caller into shared reads.
  await executeStoredMessageReceipt(
    'readMessages',
    Object.assign(Object.create({ perChat: true }), { messageIds: ['pn'] }),
    f.deps,
  );
  assert.deepEqual(
    f.calls.slice(1, 4).map((call: any) => call.options),
    [{ perChat: false }, { perChat: true }, undefined],
  );
  assert.deepEqual(await executeStoredMessageReceipt('markPlayed', { messageId: 'group' }, f.deps), {
    method: 'markPlayed',
    result: null,
  });
  assert.deepEqual(f.calls.at(-1), {
    method: 'markPlayed',
    key: { id: 'WA-group', remoteJid: '120363123456@g.us', fromMe: false, participant: '987654@lid' },
  });
});

test('stored 7.4 receipt batches reject malformed, foreign, deleted, own and ambiguous identities before any native call', async () => {
  const valid = makeRow('ok', '123@lid');
  const outgoing = makeRow('own', '123@lid', { fromMe: true });
  const incompleteGroup = makeRow('group', '120363123@g.us');
  const deleted = { ...makeRow('deleted', '123@lid'), status: 'DELETED' };
  const hidden = { ...makeRow('foreign', '123@lid'), instanceId: 'other-instance' };
  const wrongWireId = { ...makeRow('wrong', '123@lid'), waMessageId: 'another-wire-id' };
  const malformed = makeRow('bad', '123@example.invalid');
  const duplicate = { ...valid, id: 'duplicate' };
  const f = fixture([valid, outgoing, incompleteGroup, deleted, hidden, wrongWireId, malformed, duplicate]);
  assert.equal(f.observe(valid), true);
  for (const row of [outgoing, incompleteGroup, deleted, hidden, wrongWireId, malformed])
    assert.equal(f.observe(row), false);
  assert.equal(f.observe(duplicate), true);
  for (const body of [
    {},
    { messageIds: [] },
    { messageIds: ['ok', 'ok'] },
    { messageIds: Array.from({ length: 101 }, (_, i) => 'm' + i) },
    { messageIds: ['ok'], perChat: 'true' },
    { messageIds: ['ok'], perChat: null },
    { messageIds: ['ok'], options: { perChat: true } },
    { messageIds: ['ok'], keys: [{ remoteJid: '123@lid' }] },
  ])
    await assert.rejects(
      executeStoredMessageReceipt('readMessages', body, f.deps),
      errorCode('baileys_receipt_invalid_request'),
    );
  assert.equal(f.loads(), 0);
  await assert.rejects(
    executeStoredMessageReceipt('markPlayed', { messageId: 'ok', key: valid.key }, f.deps),
    errorCode('baileys_receipt_invalid_request'),
  );
  for (const id of ['absent', 'own', 'group', 'deleted', 'foreign', 'wrong', 'bad', 'duplicate']) {
    await assert.rejects(
      executeStoredMessageReceipt('readMessages', { messageIds: ['ok', id], perChat: true }, f.deps),
      errorCode('baileys_receipt_target_unverified'),
    );
  }
  assert.equal(f.calls.length, 0);
});

test('stored 7.4 receipt owner proof never crosses account, reconnect, eviction, changed key or uncertain native result', async () => {
  const one = makeRow('one', '123@s.whatsapp.net');
  const two = makeRow('two', '123@lid');
  const f = fixture([one, two], scope, 1);
  // An archive identity may be exact without proving its receiving account.
  await assert.rejects(
    executeStoredMessageReceipt('markPlayed', { messageId: 'one' }, f.deps),
    errorCode('stored_owner_unproven'),
  );
  assert.equal(f.observe(one, two.key), false);
  assert.equal(f.observe(one), true);
  await assert.rejects(
    executeStoredMessageReceipt('readMessages', { messageIds: ['one', 'two'], perChat: true }, f.deps),
    errorCode('stored_owner_unproven'),
  );
  // Bounded proof means eviction cannot be mistaken for permission.
  assert.equal(f.observe(two), true);
  assert.equal(f.evidence.has(scope, one), false);
  assert.equal(f.evidence.has(scope, two), true);
  const otherOwner = { ...scope, ownerJid: '999999@s.whatsapp.net' };
  const nextGeneration = { ...scope, generation: scope.generation + 1 };
  const nextSocket = { ...scope, socket: {} };
  for (const changed of [otherOwner, nextGeneration, nextSocket]) {
    await assert.rejects(
      executeStoredMessageReceipt('markPlayed', { messageId: 'two' }, { ...f.deps, scope: changed }),
      errorCode('stored_owner_unproven'),
    );
  }
  // Archived content can be re-read, but a changed wire key invalidates proof.
  const changedTwo = { ...two, key: { ...(two.key as object), remoteJid: '123@s.whatsapp.net' } };
  await assert.rejects(
    executeStoredMessageReceipt('markPlayed', { messageId: 'two' }, { ...f.deps, findRows: async () => [changedTwo] }),
    errorCode('stored_owner_unproven'),
  );
  f.setCurrent(false);
  await assert.rejects(
    executeStoredMessageReceipt('markPlayed', { messageId: 'two' }, f.deps),
    errorCode('baileys_receipt_unavailable'),
  );
  f.setCurrent(true);
  await assert.rejects(
    executeStoredMessageReceipt(
      'markPlayed',
      { messageId: 'two' },
      {
        ...f.deps,
        findRows: async () => {
          f.setCurrent(false);
          return [two];
        },
      },
    ),
    errorCode('baileys_receipt_unavailable'),
  );
  assert.equal(f.calls.length, 0);
  f.setCurrent(true);
  f.rejectAfterInvoke(new Error('synthetic-secret-provider-error'));
  await assert.rejects(executeStoredMessageReceipt('markPlayed', { messageId: 'two' }, f.deps), (error) => {
    assert(errorCode('baileys_receipt_outcome_unknown')(error));
    const response = storedReceiptPublicError(error);
    assert.equal(response.message[0].retryable, false);
    assert(!JSON.stringify(response).includes('synthetic-secret-provider-error'));
    return true;
  });
  assert.equal(f.calls.length, 1); // never automatically re-enter native after error.
  const conflict = storedReceiptPublicError(new StoredReceiptError('stored_owner_unproven'));
  assert.equal(conflict.status, 409);
  assert.equal(conflict.message[0].code, 'stored_owner_unproven');
  f.evidence.clear();
  assert.equal(f.evidence.has(scope, two), false);

  const changed = fixture([two]);
  assert.equal(changed.observe(two), true);
  changed.loseAfterInvoke();
  await assert.rejects(
    executeStoredMessageReceipt('readMessages', { messageIds: ['two'] }, changed.deps),
    errorCode('baileys_receipt_outcome_unknown'),
  );
  assert.equal(changed.calls.length, 1);
});

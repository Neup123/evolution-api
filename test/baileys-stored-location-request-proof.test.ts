import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  CurrentStoredReceiptEvidence,
  captureStoredLocationInboundEvidence,
  type StoredLocationRequestScope,
  type StoredReceiptRow,
} from '../src/api/services/stored-message-receipt.service';
import {
  StoredLocationRequestProofError,
  prepareStoredLocationRequestProof,
  verifyStoredLocationRequestProof,
} from '../src/api/services/stored-location-request-proof.service';

const recipient = '12025550123@s.whatsapp.net';
const alternate = '123456789@lid';
const timestamp = 1767225600;
const scope: StoredLocationRequestScope = {
  socket: {},
  generation: 1,
  ownerJid: '12025550124@s.whatsapp.net',
  instanceId: 'synthetic-instance',
  selfLid: '987654321:2@lid',
};
const key = {
  id: 'SYNTHETIC_PARENT',
  remoteJid: recipient,
  fromMe: false,
  remoteJidAlt: alternate,
  addressingMode: 'pn',
  device: 0,
};
const row: StoredReceiptRow = {
  id: 'stored-parent',
  instanceId: scope.instanceId,
  key,
  waMessageId: key.id,
  remoteJid: recipient,
  remoteJidAlt: alternate,
  statusKind: null,
  archiveOrigin: 'WHATSAPP_EVENT',
  archiveState: 'DELIVERED',
  status: 'DELIVERY_ACK',
  messageTimestamp: timestamp,
};
const request = { messageId: row.id, confirmRequest: true };
const pollDigest = 'a'.repeat(64);

function rejected(code: StoredLocationRequestProofError['code']) {
  return (error: unknown) => error instanceof StoredLocationRequestProofError && error.code === code;
}

test('stored location request requires exact current incoming PN notify timestamp and owner proof', () => {
  const evidence = new CurrentStoredReceiptEvidence();
  assert.throws(
    () => prepareStoredLocationRequestProof(request, scope, row, evidence),
    rejected('stored_owner_unproven'),
  );
  // An ordinary receipt observation cannot implicitly authorize a location
  // request: the provider timestamp and exact primary/alternate metadata
  // must be captured at the physical notify event entry separately.
  assert(evidence.remember(scope, row, key, pollDigest));
  assert(evidence.has(scope, row));
  assert(evidence.hasPollContentDigest(scope, row, pollDigest));
  assert.throws(
    () => prepareStoredLocationRequestProof(request, scope, row, evidence),
    rejected('stored_owner_unproven'),
  );

  const observed = captureStoredLocationInboundEvidence(key, timestamp, scope.selfLid);
  assert.ok(observed);
  assert(!JSON.stringify(observed).includes(alternate));
  assert(evidence.remember(scope, row, key, pollDigest, observed));
  const proof = prepareStoredLocationRequestProof(request, scope, row, evidence);
  assert.equal(proof.recipient, recipient);
  assert.equal(proof.nativeParentId, key.id);
  assert.equal(proof.inboundTimestamp, timestamp);
  assert(Object.isFrozen(proof) && Object.isFrozen(proof.scope) && Object.isFrozen(proof.request));
  assert(!JSON.stringify(proof).includes(alternate));
  assert.deepEqual(
    verifyStoredLocationRequestProof(proof, scope, { ...row, archiveState: 'READ', status: 'READ' }, evidence),
    proof,
  );
  assert(evidence.hasPollContentDigest(scope, row, pollDigest));

  for (const body of [
    {},
    { ...request, confirmRequest: false },
    { ...request, confirmRequest: 1 },
    { ...request, confirmRequest: 'true' },
    { ...request, number: recipient },
    { ...request, requestLocation: false },
    { ...request, text: 'synthetic' },
    { ...request, messageId: row.id + '\n' },
    { ...request, messageId: 'a'.repeat(129) },
  ])
    assert.throws(
      () => prepareStoredLocationRequestProof(body, scope, row, evidence),
      rejected('stored_location_request_invalid_request'),
    );

  const which = [
    { ...key, fromMe: true },
    { ...key, fromMe: undefined },
    Object.assign(Object.create({ fromMe: false }), { id: key.id, remoteJid: recipient }),
    { ...key, remoteJid: alternate },
    { ...key, remoteJid: '123-234@g.us' },
    { ...key, remoteJid: '12025550123:2@s.whatsapp.net' },
    { ...key, remoteJid: 'status@broadcast' },
    { ...key, participant: recipient },
    { ...key, participantAlt: alternate },
    { ...key, addressingMode: 'lid' },
    { ...key, addressingMode: 'unknown' },
    { ...key, remoteJidAlt: '12025550125@s.whatsapp.net' },
    { ...key, remoteJidAlt: '123456789:2@lid' },
    { ...key, remoteJidAlt: '123456789@hosted.lid' },
    { ...key, remoteJidAlt: '123456789@lid\n' },
    { ...key, remoteJidAlt: {} },
    { ...key, id: 'SYNTHETIC_PARENT\uD800' },
    { ...key, id: 'SYNTHETIC_PARENT\n' },
    { ...key, device: -1 },
    { ...key, deleted: true },
  ];
  for (const invalidKey of which)
    assert.equal(captureStoredLocationInboundEvidence(invalidKey, timestamp, scope.selfLid), undefined);
  for (const invalidTime of [
    undefined,
    null,
    0,
    -1,
    timestamp + 0.1,
    String(timestamp),
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER,
  ])
    assert.equal(captureStoredLocationInboundEvidence(key, invalidTime, scope.selfLid), undefined);
  assert.equal(captureStoredLocationInboundEvidence(key, timestamp, '987654321:256@lid'), undefined);
  assert.equal(captureStoredLocationInboundEvidence(key, timestamp, undefined), undefined);
  let privateReads = 0;
  const getterKey = {
    ...key,
    get remoteJidAlt() {
      privateReads++;
      throw new Error('not actual data');
    },
  };
  assert.equal(captureStoredLocationInboundEvidence(getterKey, timestamp, scope.selfLid), undefined);
  assert.equal(privateReads, 0);

  const changedRows = [
    { ...row, messageTimestamp: timestamp + 1 },
    { ...row, key: { ...key, remoteJidAlt: '123456780@lid' }, remoteJidAlt: '123456780@lid' },
    { ...row, key: { ...key, device: 1 } },
    { ...row, key: { ...key, addressingMode: undefined } },
    { ...row, remoteJidAlt: null },
    { ...row, remoteJid: '12025550125@s.whatsapp.net' },
    { ...row, waMessageId: 'different' },
    { ...row, id: 'other-parent' },
    { ...row, statusKind: 'PERSONAL' },
    { ...row, archiveOrigin: 'HISTORY_SYNC' },
    { ...row, archiveOrigin: 'LEGACY' },
    { ...row, archiveOrigin: 'LOCAL_OUTBOUND' },
    { ...row, archiveState: 'PROVISIONAL' },
    { ...row, archiveState: 'FAILED' },
    { ...row, status: 'DELETED' },
  ];
  for (const changed of changedRows)
    assert.throws(
      () => verifyStoredLocationRequestProof(proof, scope, changed, evidence),
      rejected('stored_location_request_parent_changed'),
    );
  for (const changed of [
    { ...scope, socket: {} },
    { ...scope, generation: scope.generation + 1 },
    { ...scope, ownerJid: '12025550125@s.whatsapp.net' },
    { ...scope, selfLid: '987654321:3@lid' },
    { ...scope, instanceId: 'another-instance' },
  ])
    assert.throws(
      () => verifyStoredLocationRequestProof(proof, changed, row, evidence),
      rejected('stored_location_request_parent_changed'),
    );
  assert.throws(
    () => prepareStoredLocationRequestProof(request, { ...scope, selfLid: null }, row, evidence),
    rejected('stored_owner_unproven'),
  );

  // The key/time must match independently after actual persistence; previous
  // ordinary receipt behavior remains available on unproven location input.
  const unproven = new CurrentStoredReceiptEvidence();
  const changedTime = { ...row, messageTimestamp: timestamp + 1 };
  assert(unproven.remember(scope, changedTime, key, pollDigest, observed));
  assert(unproven.has(scope, changedTime));
  assert(unproven.hasPollContentDigest(scope, changedTime, pollDigest));
  assert.throws(
    () => prepareStoredLocationRequestProof(request, scope, changedTime, unproven),
    rejected('stored_owner_unproven'),
  );
  const changedAliasKey = { ...key, remoteJidAlt: '123456780@lid' };
  const changedAliasRow = { ...row, key: changedAliasKey, remoteJidAlt: changedAliasKey.remoteJidAlt };
  assert(unproven.remember(scope, changedAliasRow, changedAliasKey, pollDigest, observed));
  assert.throws(
    () => prepareStoredLocationRequestProof(request, scope, changedAliasRow, unproven),
    rejected('stored_owner_unproven'),
  );
  const history = { ...row, archiveOrigin: 'HISTORY_SYNC' };
  assert(unproven.remember(scope, history, key, pollDigest, observed));
  assert.throws(
    () => prepareStoredLocationRequestProof(request, scope, history, unproven),
    rejected('stored_location_request_target_unverified'),
  );

  // Once a valid observation conflicts under the same row, no later replay
  // in that owner generation refreshes location authority or clears uncertainty.
  const newer = captureStoredLocationInboundEvidence(key, timestamp + 1, scope.selfLid);
  assert.ok(newer);
  assert(evidence.remember(scope, changedTime, key, pollDigest, newer));
  assert(evidence.has(scope, changedTime));
  assert(evidence.hasPollContentDigest(scope, changedTime, pollDigest));
  assert.throws(
    () => prepareStoredLocationRequestProof(request, scope, changedTime, evidence),
    rejected('stored_owner_unproven'),
  );
  assert(evidence.remember(scope, row, key, pollDigest, observed));
  assert.throws(
    () => prepareStoredLocationRequestProof(request, scope, row, evidence),
    rejected('stored_owner_unproven'),
  );

  // A real direct primary PN does not require the incidental metadata; if a
  // LID alternate exists it is only compared, never used as a target.
  const basicKey = { id: key.id, remoteJid: recipient, fromMe: false };
  const basicRow = { ...row, key: basicKey, remoteJidAlt: null };
  const basicObservation = captureStoredLocationInboundEvidence(basicKey, timestamp, null);
  const basicScope = { ...scope, generation: 2, selfLid: null };
  assert.ok(basicObservation);
  assert(evidence.remember(basicScope, basicRow, basicKey, undefined, basicObservation));
  assert.equal(prepareStoredLocationRequestProof(request, basicScope, basicRow, evidence).recipient, recipient);
  assert.throws(
    () => prepareStoredLocationRequestProof(request, scope, row, evidence),
    rejected('stored_owner_unproven'),
  );

  const absentModeKey = { id: key.id, remoteJid: recipient, fromMe: false, remoteJidAlt: alternate };
  const absentModeRow = { ...row, key: absentModeKey };
  const nextScope = { ...scope, generation: 3 };
  const absentModeObservation = captureStoredLocationInboundEvidence(absentModeKey, timestamp, scope.selfLid);
  assert.ok(absentModeObservation);
  const bounded = new CurrentStoredReceiptEvidence(1);
  assert(bounded.remember(nextScope, absentModeRow, absentModeKey, undefined, absentModeObservation));
  assert.equal(prepareStoredLocationRequestProof(request, nextScope, absentModeRow, bounded).recipient, recipient);
  const anotherKey = { ...absentModeKey, id: 'synthetic-another' };
  const anotherRow = { ...absentModeRow, id: 'other-row', key: anotherKey, waMessageId: anotherKey.id };
  assert(
    bounded.remember(
      nextScope,
      anotherRow,
      anotherKey,
      undefined,
      captureStoredLocationInboundEvidence(anotherKey, timestamp, scope.selfLid),
    ),
  );
  assert.throws(
    () => prepareStoredLocationRequestProof(request, nextScope, absentModeRow, bounded),
    rejected('stored_owner_unproven'),
  );
  bounded.clear();
  assert.throws(
    () =>
      prepareStoredLocationRequestProof(
        { messageId: anotherRow.id, confirmRequest: true },
        nextScope,
        anotherRow,
        bounded,
      ),
    rejected('stored_owner_unproven'),
  );
});

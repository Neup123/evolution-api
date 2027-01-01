import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  CurrentStoredReceiptEvidence,
  type StoredReceiptScope,
} from '../src/api/services/stored-message-receipt.service';
import {
  observeStoredPollContentDigest,
  prepareStoredPollVoteProof,
  StoredPollVoteProofError,
  type StoredPollVoteProofErrorCode,
  type StoredPollVoteRow,
  validateStoredPollVoteRequest,
  verifiedStoredPollVoteSecret,
  verifyStoredPollVoteProof,
} from '../src/api/services/stored-poll-vote-proof.service';

const scope: StoredReceiptScope = {
  socket: {},
  generation: 1,
  ownerJid: '111111@s.whatsapp.net',
  instanceId: 'fixture',
};
const syntheticSecret = Buffer.alloc(32, 7).toString('base64');
const plainPoll = {
  name: 'Synthetic question?',
  options: [{ optionName: 'Alpha' }, { optionName: 'Beta' }, { optionName: 'Γάμμα' }],
  selectableOptionsCount: 2,
};

function row(
  id = 'pollRow',
  remoteJid = '123456@lid',
  variant = 'pollCreationMessage',
  poll: Record<string, unknown> = plainPoll,
  keyExtra: Record<string, unknown> = {},
): StoredPollVoteRow {
  return {
    id,
    instanceId: scope.instanceId,
    waMessageId: 'WA-' + id,
    key: { id: 'WA-' + id, remoteJid, fromMe: false, ...keyExtra },
    messageType: variant,
    messageTimestamp: 12345678,
    archiveOrigin: 'WHATSAPP_EVENT',
    archiveState: 'AUTHORITATIVE',
    message: { [variant]: poll, messageContextInfo: { messageSecret: syntheticSecret } },
  };
}

function fixture(message: StoredPollVoteRow) {
  const evidence = new CurrentStoredReceiptEvidence();
  const digest = observeStoredPollContentDigest(message.message, message.messageType);
  assert(digest);
  assert.equal(evidence.remember(scope, message, message.key, digest), true);
  return evidence;
}
const code = (expected: StoredPollVoteProofErrorCode) => (error: unknown) =>
  error instanceof StoredPollVoteProofError && error.code === expected;

test('stored poll vote proof binds current observed content, exact parent and selected names without retaining a secret or caller key', () => {
  const incoming = row('pollRow', '123456@lid', 'pollCreationMessage', plainPoll, {
    remoteJidAlt: '123456@s.whatsapp.net',
    device: 2,
  });
  const evidence = fixture(incoming);
  const selected = ['Γάμμα', 'Alpha'];
  const request = { messageId: incoming.id, selectedOptions: selected };
  const proof = prepareStoredPollVoteProof(request, scope, incoming, evidence);
  assert.equal(proof.recipient, '123456@lid');
  assert.deepEqual(proof.key, { id: 'WA-pollRow', remoteJid: '123456@lid', fromMe: false });
  assert.deepEqual(proof.request.selectedOptions, ['Γάμμα', 'Alpha']);
  assert(Object.isFrozen(proof) && Object.isFrozen(proof.key) && Object.isFrozen(proof.request.selectedOptions));
  assert(!JSON.stringify(proof).includes(syntheticSecret));
  assert(!JSON.stringify(proof.key).includes('123456@s.whatsapp.net'));
  assert.equal(Object.hasOwn(proof.key, 'device'), false);
  assert.equal(Object.hasOwn(proof, 'messageSecret'), false);
  // A separate native full-row lookup must resolve precisely the same row.
  assert.equal(
    verifyStoredPollVoteProof(proof, scope, incoming, { ...incoming }, evidence).fingerprint,
    proof.fingerprint,
  );
  // Actual native Uint8Array and serialized archive base64 describe the same
  // content observation. Only a digest is kept in the current evidence.
  const nativeMessage = {
    pollCreationMessage: plainPoll,
    messageContextInfo: { messageSecret: Uint8Array.from(Buffer.alloc(32, 7)) },
  };
  const observedDigest = observeStoredPollContentDigest(nativeMessage);
  assert(observedDigest && observedDigest.length === 64);
  assert.equal(observedDigest, observeStoredPollContentDigest(incoming.message, incoming.messageType));
  assert.equal(evidence.hasPollContentDigest(scope, incoming, observedDigest), true);
  assert(!JSON.stringify(evidence).includes(syntheticSecret));
  const privateFinalSecret = verifiedStoredPollVoteSecret(proof, incoming, evidence);
  assert.deepEqual(privateFinalSecret, Uint8Array.from(Buffer.alloc(32, 7)));
  privateFinalSecret[0] = 9;
  assert.deepEqual(verifiedStoredPollVoteSecret(proof, incoming, evidence), Uint8Array.from(Buffer.alloc(32, 7)));

  const exactPn = row('pnPoll', '12025550123@s.whatsapp.net');
  assert.equal(
    prepareStoredPollVoteProof({ messageId: exactPn.id, selectedOptions: ['Alpha'] }, scope, exactPn, fixture(exactPn))
      .recipient,
    '12025550123@s.whatsapp.net',
  );
  selected[0] = 'Beta';
  assert.deepEqual(proof.request.selectedOptions, ['Γάμμα', 'Alpha']);
  assert.deepEqual(
    prepareStoredPollVoteProof({ messageId: incoming.id, selectedOptions: [] }, scope, incoming, evidence).request
      .selectedOptions,
    [],
  );

  const singleGroup = row(
    'groupPoll',
    '120363123456@g.us',
    'pollCreationMessageV3',
    {
      ...plainPoll,
      selectableOptionsCount: 1,
      pollContentType: 1,
      pollType: 0,
    },
    { participant: '987654@s.whatsapp.net', participantAlt: '333333@lid', device: 2 },
  );
  const groupProof = prepareStoredPollVoteProof(
    { messageId: singleGroup.id, selectedOptions: ['Beta'] },
    scope,
    singleGroup,
    fixture(singleGroup),
  );
  assert.deepEqual(groupProof.key, {
    id: 'WA-groupPoll',
    remoteJid: '120363123456@g.us',
    fromMe: false,
    participant: '987654@s.whatsapp.net',
  });
  assert.throws(
    () =>
      prepareStoredPollVoteProof(
        { messageId: singleGroup.id, selectedOptions: ['Alpha', 'Beta'] },
        scope,
        singleGroup,
        fixture(singleGroup),
      ),
    code('stored_poll_vote_invalid_request'),
  );
});

test('stored poll vote proof rejects unsafe parent variants, ambiguous option selection, historical or caller-forged identities', () => {
  const incoming = row();
  const evidence = fixture(incoming);
  const request = { messageId: incoming.id, selectedOptions: ['Alpha'] };
  for (const invalid of [
    {},
    { messageId: incoming.id },
    { messageId: incoming.id, selectedOptions: [''] },
    { messageId: incoming.id, selectedOptions: ['Alpha', 'Alpha'] },
    { messageId: incoming.id + '\n', selectedOptions: ['Alpha'] },
    { messageId: incoming.id, selectedOptions: ['\ud800'] },
    { messageId: incoming.id, selectedOptions: new Array(1) },
    { messageId: incoming.id, selectedOptions: Object.assign(['Alpha'], { extra: 'unexpected' }) },
    { messageId: incoming.id, selectedOptions: Array.from({ length: 13 }, (_, i) => String(i)) },
    { messageId: incoming.id, selectedOptions: ['Alpha'], recipient: '123456@s.whatsapp.net' },
    { messageId: incoming.id, selectedOptions: ['Alpha'], key: incoming.key },
    { messageId: incoming.id, selectedOptions: ['Alpha'], messageSecret: syntheticSecret },
  ])
    assert.throws(() => validateStoredPollVoteRequest(invalid), code('stored_poll_vote_invalid_request'));
  assert.throws(
    () => prepareStoredPollVoteProof({ ...request, selectedOptions: ['alpha'] }, scope, incoming, evidence),
    code('stored_poll_vote_invalid_request'),
  );
  assert.throws(
    () =>
      prepareStoredPollVoteProof(
        { ...request, selectedOptions: ['Alpha', 'Beta', 'Γάμμα'] },
        scope,
        incoming,
        evidence,
      ),
    code('stored_poll_vote_invalid_request'),
  );

  const invalidParents: StoredPollVoteRow[] = [
    { ...incoming, instanceId: 'foreign' },
    { ...incoming, status: 'DELETED' },
    { ...incoming, statusKind: 'group' },
    { ...incoming, archiveOrigin: 'LOCAL_OUTBOUND' },
    { ...incoming, archiveState: 'FAILED' },
    { ...incoming, archiveState: undefined },
    { ...incoming, key: { ...(incoming.key as object), fromMe: true } },
    { ...incoming, key: { ...(incoming.key as object), participant: '987654@s.whatsapp.net' } },
    { ...incoming, waMessageId: 'another-wire-id' },
    row(incoming.id, '120363123@g.us'), // no exact group author
    row(incoming.id, '120363123@newsletter'),
    row(incoming.id, 'status@broadcast', 'pollCreationMessage', plainPoll, { participant: '123@s.whatsapp.net' }),
    row(incoming.id, '123456@lid', 'pollCreationMessageV6', { ...plainPoll, allowAddOption: true }),
    row(incoming.id, '123456@lid', 'pollCreationMessageV2'),
  ];
  for (const invalid of invalidParents)
    assert.throws(
      () => prepareStoredPollVoteProof(request, scope, invalid, evidence),
      (error) => code('stored_poll_vote_target_unverified')(error) || code('stored_owner_unproven')(error),
    );

  // Same exact key proved in current scope, but unsupported content must not
  // become a simple text poll by dropping its important distinctions.
  for (const poll of [
    { ...plainPoll, hideParticipantName: true },
    { ...plainPoll, allowAddOption: true },
    { ...plainPoll, shuffleOptions: true },
    { ...plainPoll, encKey: syntheticSecret },
    { ...plainPoll, pollType: 1 },
    { ...plainPoll, correctAnswer: { optionName: 'Alpha' } },
    { ...plainPoll, pollContentType: 2 },
    { ...plainPoll, pollContentType: 0 },
    { ...plainPoll, endTime: 123456789 },
    { ...plainPoll, contextInfo: { expiration: 86400 } },
    { ...plainPoll, selectableOptionsCount: undefined },
    { ...plainPoll, selectableOptionsCount: 4 },
    { ...plainPoll, options: [{ optionName: 'Alpha' }, { optionName: 'Alpha' }] },
    { ...plainPoll, options: [{ optionName: 'Alpha', optionHash: 'unverified-image-hash' }, { optionName: 'Beta' }] },
  ])
    assert.throws(
      () =>
        prepareStoredPollVoteProof(
          request,
          scope,
          row(incoming.id, '123456@lid', 'pollCreationMessage', poll),
          evidence,
        ),
      code('stored_poll_vote_target_unverified'),
    );
  assert.throws(
    () =>
      prepareStoredPollVoteProof(
        request,
        scope,
        { ...incoming, message: { pollCreationMessage: plainPoll } },
        evidence,
      ),
    code('stored_poll_vote_target_unverified'),
  );
  assert.throws(
    () =>
      prepareStoredPollVoteProof(
        request,
        scope,
        {
          ...incoming,
          message: { pollCreationMessage: plainPoll, messageContextInfo: { messageSecret: 'not-a-key' } },
        },
        evidence,
      ),
    code('stored_poll_vote_target_unverified'),
  );

  assert.throws(
    () => prepareStoredPollVoteProof(request, scope, incoming, new CurrentStoredReceiptEvidence()),
    code('stored_owner_unproven'),
  );
  // Current key-only markPlayed/read proof cannot authorize an encrypted vote.
  const keyOnly = new CurrentStoredReceiptEvidence();
  assert.equal(keyOnly.remember(scope, incoming, incoming.key), true);
  assert.equal(keyOnly.has(scope, incoming), true);
  assert.throws(() => prepareStoredPollVoteProof(request, scope, incoming, keyOnly), code('stored_owner_unproven'));

  // A wrapped or mixed body cannot acquire current ordinary poll authority.
  const mixed = { ...(incoming.message as object), ephemeralMessage: { message: incoming.message } };
  assert.equal(observeStoredPollContentDigest(mixed), undefined);
  assert.equal(observeStoredPollContentDigest({ ephemeralMessage: { message: incoming.message } }), undefined);
  assert.throws(
    () => prepareStoredPollVoteProof(request, scope, { ...incoming, message: mixed }, evidence),
    code('stored_poll_vote_target_unverified'),
  );
});

test('stored poll vote proof rejects changed native parent, secret/options, or account scope before future transport', () => {
  const incoming = row();
  const evidence = fixture(incoming);
  const request = { messageId: incoming.id, selectedOptions: ['Alpha'] };
  const original = prepareStoredPollVoteProof(request, scope, incoming, evidence);
  // A matching key alone cannot authorize a different persisted question or
  // encryption secret, even BEFORE a request was prepared.
  const changedAtRest = row(incoming.id, '123456@lid', 'pollCreationMessage', { ...plainPoll, name: 'Altered' });
  assert.throws(
    () => prepareStoredPollVoteProof(request, scope, changedAtRest, evidence),
    code('stored_owner_unproven'),
  );
  assert.throws(
    () => verifiedStoredPollVoteSecret(original, changedAtRest, evidence),
    code('stored_poll_vote_parent_changed'),
  );
  // An actual subsequent contradictory notify does not silently replace the
  // original same-generation content proof. Ordinary receipt key still works.
  const conflicted = fixture(incoming);
  const changedDigest = observeStoredPollContentDigest(changedAtRest.message, changedAtRest.messageType);
  assert(changedDigest);
  assert(conflicted.remember(scope, changedAtRest, changedAtRest.key, changedDigest));
  assert(conflicted.has(scope, changedAtRest));
  assert.throws(
    () => prepareStoredPollVoteProof(request, scope, changedAtRest, conflicted),
    code('stored_owner_unproven'),
  );
  const restoredDigest = observeStoredPollContentDigest(incoming.message, incoming.messageType);
  assert(restoredDigest);
  assert(conflicted.remember(scope, incoming, incoming.key, restoredDigest));
  assert.throws(() => prepareStoredPollVoteProof(request, scope, incoming, conflicted), code('stored_owner_unproven'));
  // Native archive lookup may be ambiguous/missing, even when primary ID read
  // succeeds. No fallback to caller identity or a different matching row.
  assert.throws(
    () => verifyStoredPollVoteProof(original, scope, incoming, undefined, evidence),
    code('stored_poll_vote_parent_changed'),
  );
  assert.throws(
    () => verifyStoredPollVoteProof(original, scope, incoming, { ...incoming, id: 'other-row' }, evidence),
    code('stored_poll_vote_parent_changed'),
  );
  for (const changed of [
    row(incoming.id, '123456@lid', 'pollCreationMessage', { ...plainPoll, name: 'Changed question' }),
    row(incoming.id, '123456@lid', 'pollCreationMessage', {
      ...plainPoll,
      options: [{ optionName: 'Alpha' }, { optionName: 'Changed option' }, { optionName: 'Γάμμα' }],
    }),
    row(incoming.id, '123456@lid', 'pollCreationMessage', { ...plainPoll, selectableOptionsCount: 1 }),
    row(incoming.id, '123456@s.whatsapp.net'),
    {
      ...incoming,
      message: {
        pollCreationMessage: plainPoll,
        messageContextInfo: { messageSecret: Buffer.alloc(32, 8).toString('base64') },
      },
    },
  ]) {
    assert.throws(
      () => verifyStoredPollVoteProof(original, scope, changed, changed, evidence),
      code('stored_poll_vote_parent_changed'),
    );
  }
  for (const changedScope of [
    { ...scope, generation: scope.generation + 1 },
    { ...scope, ownerJid: '999999@s.whatsapp.net' },
    { ...scope, socket: {} },
  ]) {
    // Even legitimate later observation by another generation/owner cannot
    // authorize an already prepared command from the original owner.
    const newEvidence = new CurrentStoredReceiptEvidence();
    assert.equal(newEvidence.remember(changedScope, incoming, incoming.key, restoredDigest), true);
    assert.throws(
      () => verifyStoredPollVoteProof(original, changedScope, incoming, incoming, newEvidence),
      code('stored_poll_vote_parent_changed'),
    );
  }
  assert.equal(
    verifyStoredPollVoteProof(original, scope, incoming, incoming, evidence).fingerprint,
    original.fingerprint,
  );
});

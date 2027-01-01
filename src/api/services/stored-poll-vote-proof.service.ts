import { createHash } from 'node:crypto';

import { hydrateMediaBytes } from '@utils/archive-media-recovery';
import type { WAMessageKey } from 'baileys';

import { isArchivedMessageDeleted } from './message-archive.service';
import {
  CurrentStoredReceiptEvidence,
  sameStoredReceiptScope,
  storedReceiptIdPattern,
  type StoredReceiptRow,
  type StoredReceiptScope,
} from './stored-message-receipt.service';

export const maxStoredPollVoteSelections = 12;
export const maxStoredPollVoteOptionLength = 100;
export const maxStoredPollQuestionLength = 255;

const storedId = new RegExp(storedReceiptIdPattern);
const directJid = /^\d{1,80}@(s\.whatsapp\.net|lid)$/;
const groupJid = /^\d{1,80}(?:-\d{1,12})?@g\.us$/;
const pollVariant = /^pollCreationMessage(?:V\d+)?$/;

export type StoredPollVoteRequest = {
  readonly messageId: string;
  readonly selectedOptions: readonly string[];
};

export type StoredPollVoteRow = StoredReceiptRow & {
  messageType?: string | null;
  message?: unknown;
  messageTimestamp?: number | null;
  statusKind?: string | null;
};

type ExactIncomingPollKey = WAMessageKey & {
  id: string;
  remoteJid: string;
  fromMe: false;
};

/** Internal proof only. Never return this object to the operator or persist it
 * as a request/receipt: the socket and exact parent key are implementation data. */
export type StoredPollVoteProof = {
  readonly scope: Readonly<StoredReceiptScope>;
  readonly request: StoredPollVoteRequest;
  readonly key: Readonly<ExactIncomingPollKey>;
  readonly recipient: string;
  readonly fingerprint: string;
};

const failures = {
  stored_poll_vote_invalid_request:
    'Select exact option names from the original stored poll. An empty array explicitly removes your vote.',
  stored_poll_vote_target_unverified:
    'The exact stored incoming standard text poll or its native parent lookup could not be verified.',
  stored_owner_unproven:
    'The original message was not verified from the current connected account and connection generation.',
  stored_poll_vote_parent_changed:
    'The verified poll or connected account changed before native submission. No vote was attempted.',
} as const;

export type StoredPollVoteProofErrorCode = keyof typeof failures;

export class StoredPollVoteProofError extends Error {
  constructor(readonly code: StoredPollVoteProofErrorCode) {
    super(failures[code]);
    this.name = 'StoredPollVoteProofError';
  }
}

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const validStoredId = (value: unknown): value is string =>
  typeof value === 'string' && !/\s/.test(value) && storedId.test(value);
const nonblankText = (value: unknown, maximum: number): value is string =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  value.length <= maximum &&
  // Native option hashes use UTF-8 bytes. Distinct malformed UTF-16
  // strings must never collapse to the same replacement-character hash.
  Buffer.from(value, 'utf8').toString('utf8') === value &&
  [...value].every((char) => {
    const code = char.charCodeAt(0);
    return code >= 32 && code !== 127;
  });
const nativeId = (value: unknown): value is string => nonblankText(value, 100) && !/\s/.test(value);
const validUserJid = (value: unknown): value is string =>
  typeof value === 'string' && !/\s/.test(value) && directJid.test(value);
const validGroupJid = (value: unknown): value is string =>
  typeof value === 'string' && !/\s/.test(value) && value.length <= 100 && groupJid.test(value);

/** Dedicated wire body. No protocol keys, alternate recipient, native
 * message ID, device, bytes, provider secret or free-form content. */
export function validateStoredPollVoteRequest(data: unknown): StoredPollVoteRequest {
  const invalid = () => new StoredPollVoteProofError('stored_poll_vote_invalid_request');
  if (!record(data) || Reflect.ownKeys(data).length !== 2) throw invalid();
  const ownData = (value: object, key: string): unknown => {
    const property = Object.getOwnPropertyDescriptor(value, key);
    return property && 'value' in property ? property.value : undefined;
  };
  const messageId = ownData(data, 'messageId');
  const selectedOptions = ownData(data, 'selectedOptions');
  if (
    !validStoredId(messageId) ||
    !Array.isArray(selectedOptions) ||
    selectedOptions.length > maxStoredPollVoteSelections ||
    Reflect.ownKeys(selectedOptions).length !== selectedOptions.length + 1
  )
    throw invalid();
  const choices: string[] = [];
  for (let index = 0; index < selectedOptions.length; index++) {
    const option = ownData(selectedOptions, String(index));
    if (!nonblankText(option, maxStoredPollVoteOptionLength)) throw invalid();
    choices.push(option);
  }
  if (new Set(choices).size !== choices.length) throw invalid();
  return Object.freeze({ messageId, selectedOptions: Object.freeze(choices) });
}

const absentOrFalse = (value: unknown) => value == null || value === false;
const absentOrZero = (value: unknown) => value == null || value === 0;
const standardPollType = (value: unknown) => value == null || value === 0 || value === 'POLL';
const standardTextContent = (value: unknown) => value == null || value === 1 || value === 'TEXT';

function exactIncomingKey(row: StoredPollVoteRow): ExactIncomingPollKey | undefined {
  if (!record(row.key)) return undefined;
  const { id, remoteJid, participant, fromMe } = row.key;
  if (
    fromMe !== false ||
    !nativeId(id) ||
    row.waMessageId !== id ||
    (!validUserJid(remoteJid) && !validGroupJid(remoteJid))
  )
    return undefined;
  // Group authors are required. The dedicated direct-chat parent has no
  // group/broadcast participant routing field.
  if (validGroupJid(remoteJid) ? !validUserJid(participant) : participant != null) return undefined;
  // Do not copy native alternate forms or device metadata from the archive;
  // the existing socket may resolve its own authoritative encryption mapping.
  return {
    id,
    remoteJid,
    fromMe: false,
    ...(typeof participant === 'string' ? { participant } : {}),
  };
}

function pollContent(message: unknown, messageType?: string | null) {
  const invalid = () => new StoredPollVoteProofError('stored_poll_vote_target_unverified');
  if (!record(message)) throw invalid();
  const variants = Object.keys(message).filter((key) => pollVariant.test(key) && message[key] != null);
  if (variants.length !== 1) throw invalid();
  const variant = variants[0];
  // Standard text V1/V3 only: announcement, hidden/dynamic, quiz, image,
  // edited, time-limited/disappearing or other variants need separate proof.
  if (
    (variant !== 'pollCreationMessage' && variant !== 'pollCreationMessageV3') ||
    (messageType !== undefined && messageType !== variant) ||
    Object.keys(message).some((key) => key !== variant && key !== 'messageContextInfo' && message[key] != null)
  )
    throw invalid();
  const poll = message[variant];
  if (
    !record(poll) ||
    !nonblankText(poll.name, maxStoredPollQuestionLength) ||
    !standardPollType(poll.pollType) ||
    !standardTextContent(poll.pollContentType) ||
    !absentOrFalse(poll.hideParticipantName) ||
    !absentOrFalse(poll.allowAddOption) ||
    !absentOrFalse(poll.shuffleOptions) ||
    !absentOrZero(poll.endTime) ||
    poll.correctAnswer != null ||
    poll.encKey != null ||
    (poll.contextInfo != null && (!record(poll.contextInfo) || !absentOrZero(poll.contextInfo.expiration))) ||
    !Array.isArray(poll.options) ||
    poll.options.length < 2 ||
    poll.options.length > maxStoredPollVoteSelections
  )
    throw invalid();
  const names: string[] = [];
  for (const option of poll.options) {
    if (
      !record(option) ||
      !nonblankText(option.optionName, maxStoredPollVoteOptionLength) ||
      (option.optionHash != null && option.optionHash !== '')
    )
      throw invalid();
    names.push(option.optionName);
  }
  if (new Set(names).size !== names.length) throw invalid();
  const count = poll.selectableOptionsCount;
  // Do not infer a choice limit from a missing/ambiguous archived field.
  if (
    typeof count !== 'number' ||
    !Number.isSafeInteger(count) ||
    count < 0 ||
    count > names.length ||
    (variant === 'pollCreationMessageV3' && count !== 1)
  )
    throw invalid();
  const context = message.messageContextInfo;
  if (!record(context)) throw invalid();
  let secret: Uint8Array;
  try {
    // Copy exact archive bytes; native proto and serialized archive forms
    // produce the same digest. Never retain this copy in current evidence.
    secret = Uint8Array.from(hydrateMediaBytes(context.messageSecret));
  } catch {
    throw invalid();
  }
  const secretDigest = createHash('sha256').update(secret).digest('hex');
  return { variant, question: poll.name, names, count, secretDigest, secret };
}

function pollContentDigest(content: ReturnType<typeof pollContent>): string {
  return createHash('sha256')
    .update(JSON.stringify([content.variant, content.question, content.names, content.count, content.secretDigest]))
    .digest('hex');
}

/** Capture only the normalized poll-content digest at physical incoming
 * notify entry, before an asynchronous integration/archive path can change
 * the message object. The persisted direct body must independently match.
 * Wrapped/malformed/unsupported bodies grant no content authority. */
export function observeStoredPollContentDigest(message: unknown, messageType?: string | null): string | undefined {
  try {
    return pollContentDigest(pollContent(message, messageType));
  } catch {
    return undefined;
  }
}

/** Current incoming key AND content observation are necessary. A historical
 * row alone does not establish its receiving account or actual poll content.
 * No native calls here. */
export function prepareStoredPollVoteProof(
  data: unknown,
  scope: StoredReceiptScope,
  row: StoredPollVoteRow | undefined,
  evidence: CurrentStoredReceiptEvidence,
): StoredPollVoteProof {
  return proveStoredPollVote(data, scope, row, evidence).proof;
}

function proveStoredPollVote(
  data: unknown,
  scope: StoredReceiptScope,
  row: StoredPollVoteRow | undefined,
  evidence: CurrentStoredReceiptEvidence,
): { proof: StoredPollVoteProof; secret: Uint8Array } {
  const request = validateStoredPollVoteRequest(data);
  if (
    !row ||
    row.id !== request.messageId ||
    row.instanceId !== scope.instanceId ||
    isArchivedMessageDeleted(row) ||
    row.archiveOrigin === 'LOCAL_OUTBOUND' ||
    !['AUTHORITATIVE', 'SERVER_ACCEPTED', 'DELIVERED', 'READ', 'PLAYED'].includes(row.archiveState ?? '') ||
    typeof row.messageType !== 'string' ||
    row.statusKind != null ||
    typeof row.messageTimestamp !== 'number' ||
    !Number.isSafeInteger(row.messageTimestamp) ||
    row.messageTimestamp <= 0
  )
    throw new StoredPollVoteProofError('stored_poll_vote_target_unverified');
  const key = exactIncomingKey(row);
  if (!key) throw new StoredPollVoteProofError('stored_poll_vote_target_unverified');
  if (!evidence.has(scope, row)) throw new StoredPollVoteProofError('stored_owner_unproven');
  const content = pollContent(row.message, row.messageType);
  const { variant, question, names, count, secretDigest, secret } = content;
  if (!evidence.hasPollContentDigest(scope, row, pollContentDigest(content)))
    throw new StoredPollVoteProofError('stored_owner_unproven');
  if (
    !request.selectedOptions.every((option) => names.includes(option)) ||
    (count !== 0 && request.selectedOptions.length > count)
  )
    throw new StoredPollVoteProofError('stored_poll_vote_invalid_request');
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify([
        row.instanceId,
        row.id,
        row.messageTimestamp,
        key.id,
        key.remoteJid,
        key.fromMe,
        key.participant ?? null,
        variant,
        question,
        names,
        count,
        secretDigest,
      ]),
    )
    .digest('hex');
  return {
    proof: Object.freeze({
      scope: Object.freeze({ ...scope }),
      request,
      key: Object.freeze(key),
      recipient: key.remoteJid,
      fingerprint,
    }),
    secret,
  };
}

/** Check the actual full-row return from the existing strict getMessage
 * lookup (not a caller/newly synthesized key). The service must call
 * this both before common safety admission and in its existing pretransport
 * callback after pacing. An ambiguous native lookup returns no row. */
export function verifyStoredPollVoteProof(
  original: StoredPollVoteProof,
  currentScope: StoredReceiptScope,
  primaryRow: StoredPollVoteRow | undefined,
  nativeLookupRow: StoredPollVoteRow | undefined,
  evidence: CurrentStoredReceiptEvidence,
): StoredPollVoteProof {
  if (!sameStoredReceiptScope(original.scope, currentScope))
    throw new StoredPollVoteProofError('stored_poll_vote_parent_changed');
  let primary: StoredPollVoteProof;
  let native: StoredPollVoteProof;
  try {
    primary = prepareStoredPollVoteProof(original.request, currentScope, primaryRow, evidence);
    native = prepareStoredPollVoteProof(original.request, currentScope, nativeLookupRow, evidence);
  } catch {
    throw new StoredPollVoteProofError('stored_poll_vote_parent_changed');
  }
  if (
    primary.fingerprint !== original.fingerprint ||
    native.fingerprint !== original.fingerprint ||
    primary.recipient !== original.recipient ||
    native.recipient !== original.recipient
  )
    throw new StoredPollVoteProofError('stored_poll_vote_parent_changed');
  return primary;
}

/** Only for the final trusted native invocation, after both primary and
 * strict native rows were reverified following pacing. The original proof
 * retains no secret; reprove the supplied row and return its exact copied
 * 32 bytes, so native cache/alternate lookup cannot substitute a key. Never
 * supply these bytes to the public DTO, safety admission, logs or receipts. */
export function verifiedStoredPollVoteSecret(
  original: StoredPollVoteProof,
  row: StoredPollVoteRow | undefined,
  evidence: CurrentStoredReceiptEvidence,
): Uint8Array {
  try {
    const { proof, secret } = proveStoredPollVote(original.request, original.scope, row, evidence);
    if (proof.fingerprint === original.fingerprint && proof.recipient === original.recipient) return secret;
  } catch {
    // Do not leak the row, its option content or encryption material.
  }
  throw new StoredPollVoteProofError('stored_poll_vote_parent_changed');
}

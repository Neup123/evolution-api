import { createHash } from 'node:crypto';

import type { WAMessageKey } from 'baileys';

import { isArchivedMessageDeleted } from './message-archive.service';

export type StoredReceiptMethod = 'markPlayed' | 'readMessages';

export const storedReceiptIdPattern = '^[A-Za-z0-9_-]{1,128}$';
export const maxStoredReceiptBatchSize = 100;
export const maxCurrentStoredReceiptEvidence = 1024;

const storedId = new RegExp(storedReceiptIdPattern);
const userJid = /^\d{1,80}@(s\.whatsapp\.net|lid)$/;
const chatJid = /^(?:\d{1,80}@(s\.whatsapp\.net|lid|newsletter)|\d{1,80}(?:-\d{1,12})?@g\.us|status@broadcast)$/;
const validMessageKeyId = (value: string) =>
  value.length > 0 &&
  value.length <= 100 &&
  !/\s/.test(value) &&
  [...value].every((char) => {
    const code = char.charCodeAt(0);
    return code > 31 && code !== 127;
  });

type StoredReceiptKey = WAMessageKey & {
  id: string;
  remoteJid: string;
  fromMe: false;
};

export type StoredReceiptRow = {
  id: string;
  instanceId: string;
  key: unknown;
  waMessageId?: string | null;
  status?: string | null;
  archiveOrigin?: string | null;
  archiveState?: string | null;
  messageTimestamp?: number | null;
  remoteJid?: string | null;
  remoteJidAlt?: string | null;
  statusKind?: string | null;
};

/** A private local observation, not an API input or persisted account claim. */
export type StoredReceiptScope = {
  socket: object;
  generation: number;
  ownerJid: string;
  instanceId: string;
};

const failures = {
  baileys_receipt_invalid_request: {
    status: 400,
    message: 'Invalid stored-message receipt request. Use only archived row IDs and the documented options.',
  },
  baileys_receipt_unavailable: {
    status: 400,
    message: 'The current WhatsApp connection or stored-message lookup is unavailable. No receipt was attempted.',
  },
  baileys_receipt_target_unverified: {
    status: 404,
    message: 'The selected stored incoming message or its exact receipt identity could not be verified.',
  },
  stored_owner_unproven: {
    status: 409,
    message:
      'The selected message was not verified from the current connected account and connection generation. No receipt was attempted.',
  },
  baileys_receipt_outcome_unknown: {
    status: 400,
    message: 'The native receipt request outcome is unknown. Do not retry automatically.',
  },
} as const;

export type StoredReceiptErrorCode = keyof typeof failures;

export class StoredReceiptError extends Error {
  readonly status: (typeof failures)[StoredReceiptErrorCode]['status'];

  constructor(readonly code: StoredReceiptErrorCode) {
    super(failures[code].message);
    this.name = 'StoredReceiptError';
    this.status = failures[code].status;
  }
}

/** Existing HTTP exception shape, including an explicit neutral conflict.
 * Never expose the provider's error body, recipient, message ID, or raw key. */
export function storedReceiptPublicError(error: unknown) {
  const safe =
    error instanceof StoredReceiptError && Object.prototype.hasOwnProperty.call(failures, error.code)
      ? failures[error.code]
      : failures.baileys_receipt_outcome_unknown;
  const code =
    error instanceof StoredReceiptError && Object.prototype.hasOwnProperty.call(failures, error.code)
      ? error.code
      : 'baileys_receipt_outcome_unknown';
  return {
    status: safe.status,
    error: safe.status === 404 ? 'Not Found' : safe.status === 409 ? 'Conflict' : 'Bad Request',
    message: [{ code, message: safe.message, retryable: false }],
  };
}

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const validStoredId = (value: unknown): value is string => typeof value === 'string' && storedId.test(value);

function receiptRequest(method: StoredReceiptMethod, data: unknown): { ids: string[]; perChat?: boolean } {
  if (!record(data)) throw new StoredReceiptError('baileys_receipt_invalid_request');
  if (method === 'markPlayed') {
    if (
      Object.keys(data).length !== 1 ||
      !Object.prototype.hasOwnProperty.call(data, 'messageId') ||
      !validStoredId(data.messageId)
    )
      throw new StoredReceiptError('baileys_receipt_invalid_request');
    return { ids: [data.messageId] };
  }
  if (
    method !== 'readMessages' ||
    Object.keys(data).some((key) => key !== 'messageIds' && key !== 'perChat') ||
    !Object.prototype.hasOwnProperty.call(data, 'messageIds') ||
    !Array.isArray(data.messageIds) ||
    !data.messageIds.length ||
    data.messageIds.length > maxStoredReceiptBatchSize ||
    !data.messageIds.every(validStoredId) ||
    new Set(data.messageIds).size !== data.messageIds.length ||
    (Object.prototype.hasOwnProperty.call(data, 'perChat') && typeof data.perChat !== 'boolean')
  )
    throw new StoredReceiptError('baileys_receipt_invalid_request');

  return {
    ids: [...data.messageIds],
    ...(Object.prototype.hasOwnProperty.call(data, 'perChat') ? { perChat: data.perChat as boolean } : {}),
  };
}

export function sameStoredReceiptScope(left?: StoredReceiptScope, right?: StoredReceiptScope): boolean {
  return (
    !!left &&
    !!right &&
    left.socket === right.socket &&
    left.generation === right.generation &&
    left.ownerJid === right.ownerJid &&
    left.instanceId === right.instanceId
  );
}

function validScope(scope?: StoredReceiptScope): scope is StoredReceiptScope {
  return (
    !!scope &&
    !!scope.socket &&
    Number.isSafeInteger(scope.generation) &&
    scope.generation >= 0 &&
    typeof scope.ownerJid === 'string' &&
    userJid.test(scope.ownerJid) &&
    typeof scope.instanceId === 'string' &&
    scope.instanceId.length > 0
  );
}

/** Only the exact native fields consumed by these receipt methods.
 * A key's device metadata is not a routing field. Never infer a PN from LID
 * digits, apply phone-number normalization, or copy a caller-provided alias. */
function nativeReceiptKey(value: unknown): StoredReceiptKey | undefined {
  if (
    !record(value) ||
    value.fromMe !== false ||
    typeof value.id !== 'string' ||
    !validMessageKeyId(value.id) ||
    typeof value.remoteJid !== 'string' ||
    !chatJid.test(value.remoteJid)
  )
    return undefined;
  const remoteJid = value.remoteJid;
  const participant = value.participant;
  if (participant != null && (typeof participant !== 'string' || !userJid.test(participant))) return undefined;
  if ((remoteJid.endsWith('@g.us') || remoteJid === 'status@broadcast') && !participant) return undefined;
  const alternate = value.participantAlt;
  // A read status may use the actual observed PN alternate for its LID
  // author. Both the archived key *and* current observation must agree.
  const participantAlt =
    remoteJid === 'status@broadcast' &&
    typeof participant === 'string' &&
    participant.endsWith('@lid') &&
    typeof alternate === 'string' &&
    alternate.endsWith('@s.whatsapp.net') &&
    userJid.test(alternate)
      ? alternate
      : undefined;
  return {
    id: value.id,
    remoteJid,
    fromMe: false,
    ...(typeof participant === 'string' ? { participant } : {}),
    ...(participantAlt ? { participantAlt } : {}),
  };
}

function archivedReceiptKey(row: StoredReceiptRow | undefined, instanceId: string): StoredReceiptKey | undefined {
  if (
    !row ||
    row.instanceId !== instanceId ||
    !validStoredId(row.id) ||
    row.archiveOrigin === 'LOCAL_OUTBOUND' ||
    row.archiveState === 'PROVISIONAL' ||
    row.archiveState === 'FAILED' ||
    isArchivedMessageDeleted(row)
  )
    return undefined;
  const key = nativeReceiptKey(row.key);
  if (!key || (row.waMessageId != null && row.waMessageId !== key.id)) return undefined;
  return key;
}

const keyDigest = (key: StoredReceiptKey) =>
  createHash('sha256')
    .update(JSON.stringify([key.remoteJid, key.id, key.fromMe, key.participant ?? null, key.participantAlt ?? null]))
    .digest('hex');

/** Private, current physical notify evidence for the checked location request.
 * No alternate identities or provider timestamps from caller input. */
export type StoredLocationRequestScope = StoredReceiptScope & { selfLid: string | null };
export type StoredLocationInboundObservation = Readonly<{
  keyDigest: string;
  timestamp: number;
  selfLid: string | null;
}>;

type StoredLocationInboundIdentity = {
  recipient: string;
  nativeParentId: string;
  inboundTimestamp: number;
  keyDigest: string;
};

const locationPn = /^[1-9][0-9]{1,14}@s\.whatsapp\.net$/;
const locationLid = /^[1-9][0-9]{0,79}@lid$/;
const privateLocationLid = /^[1-9][0-9]{0,79}(?::(0|[1-9][0-9]{0,2}))?@lid$/;
const invalidLocationKeyField = Symbol('Invalid location key field');

function locationOwnData(value: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor) return undefined;
  return descriptor.enumerable && 'value' in descriptor ? descriptor.value : invalidLocationKeyField;
}

function canonicalLocationJid(value: unknown, pattern: RegExp): value is string {
  return typeof value === 'string' && value.length <= 100 && !/\s/.test(value) && pattern.test(value);
}

function locationSelfLidValid(value: unknown): value is string | null {
  if (value === null) return true;
  if (!canonicalLocationJid(value, privateLocationLid)) return false;
  const device = privateLocationLid.exec(value)?.[1];
  return device === undefined || Number(device) <= 255;
}

function validLocationInboundTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && Number.isSafeInteger(value * 1000);
}

function exactLocationIncomingKey(value: unknown) {
  if (!record(value)) return undefined;
  const id = locationOwnData(value, 'id');
  const remoteJid = locationOwnData(value, 'remoteJid');
  const fromMe = locationOwnData(value, 'fromMe');
  const participant = locationOwnData(value, 'participant');
  const participantAlt = locationOwnData(value, 'participantAlt');
  const remoteJidAlt = locationOwnData(value, 'remoteJidAlt');
  const addressingMode = locationOwnData(value, 'addressingMode');
  const device = locationOwnData(value, 'device');
  const deleted = locationOwnData(value, 'deleted');
  if (
    typeof id !== 'string' ||
    !validMessageKeyId(id) ||
    /[\u007f-\u009f]/.test(id) ||
    Buffer.from(id, 'utf8').toString('utf8') !== id ||
    !canonicalLocationJid(remoteJid, locationPn) ||
    fromMe !== false ||
    participant != null ||
    participantAlt != null ||
    (remoteJidAlt != null && !canonicalLocationJid(remoteJidAlt, locationLid)) ||
    (addressingMode != null && addressingMode !== 'pn') ||
    (device != null && (typeof device !== 'number' || !Number.isSafeInteger(device) || device < 0)) ||
    (deleted != null && deleted !== false)
  )
    return undefined;
  return {
    id,
    remoteJid,
    remoteJidAlt: remoteJidAlt ?? null,
    keyDigest: createHash('sha256')
      // Incidental native alias/device evidence is compared exactly in
      // private. It is not a recipient candidate or returned to the caller.
      .update(JSON.stringify([id, remoteJid, false, remoteJidAlt ?? null, addressingMode ?? null, device ?? null]))
      .digest('hex'),
  };
}

/** Called only at the synchronous physical notify event-entry boundary, on
 * the actual raw key, actual provider timestamp converted without fallback,
 * and exact observed current owner LID (null only if absent). The observed
 * key digest must independently match the later persisted row. */
export function captureStoredLocationInboundEvidence(
  rawKey: unknown,
  providerTimestamp: unknown,
  selfLid: unknown,
): StoredLocationInboundObservation | undefined {
  try {
    const key = exactLocationIncomingKey(rawKey);
    if (!key || !validLocationInboundTimestamp(providerTimestamp) || !locationSelfLidValid(selfLid)) return undefined;
    return Object.freeze({ keyDigest: key.keyDigest, timestamp: providerTimestamp, selfLid });
  } catch {
    return undefined;
  }
}

/** Strict ordinary primary-PN archive identity. The persisted columns must
 * match the exact raw key, including any incidental alternate metadata we
 * never use as an address. Only current notify evidence in the ledger grants
 * authority: a suitable historical row alone is insufficient. */
export function storedLocationInboundIdentity(
  row: StoredReceiptRow | undefined,
): StoredLocationInboundIdentity | undefined {
  try {
    if (
      !row ||
      !validStoredId(row.id) ||
      !row.instanceId ||
      row.archiveOrigin !== 'WHATSAPP_EVENT' ||
      !['AUTHORITATIVE', 'SERVER_ACCEPTED', 'DELIVERED', 'READ', 'PLAYED'].includes(row.archiveState ?? '') ||
      row.status === 'ERROR' ||
      row.status === 'FAILED' ||
      isArchivedMessageDeleted(row) ||
      row.statusKind !== null ||
      !validLocationInboundTimestamp(row.messageTimestamp)
    )
      return undefined;
    const key = exactLocationIncomingKey(row.key);
    if (!key || row.waMessageId !== key.id || row.remoteJid !== key.remoteJid || row.remoteJidAlt !== key.remoteJidAlt)
      return undefined;
    return {
      recipient: key.remoteJid,
      nativeParentId: key.id,
      inboundTimestamp: row.messageTimestamp,
      keyDigest: key.keyDigest,
    };
  } catch {
    return undefined;
  }
}

function storedLocationObservationDigest(identity: StoredLocationInboundIdentity, selfLid: string | null): string {
  return createHash('sha256')
    .update(JSON.stringify([identity.keyDigest, identity.inboundTimestamp, selfLid]))
    .digest('hex');
}

function matchingLocationObservation(
  row: StoredReceiptRow,
  observation?: StoredLocationInboundObservation,
): string | undefined {
  if (!observation || !locationSelfLidValid(observation.selfLid)) return undefined;
  const identity = storedLocationInboundIdentity(row);
  return identity && observation.keyDigest === identity.keyDigest && observation.timestamp === identity.inboundTimestamp
    ? storedLocationObservationDigest(identity, observation.selfLid)
    : undefined;
}

/**
 * Proof that an exact persisted incoming row was observed in the currently
 * connected native owner/generation. The archive has no durable receiving
 * account column and survives re-pair. Do not retroactively grant old/history
 * rows from instance ID alone. This is intentionally bounded, memory-only and
 * cleared on ownership loss, so eviction/restart/reconnect is a safe conflict.
 */
export class CurrentStoredReceiptEvidence {
  private scope?: StoredReceiptScope;
  private readonly rows = new Map<
    string,
    {
      keyDigest: string;
      pollContentDigest?: string;
      pollContentConflict?: boolean;
      locationObservationDigest?: string;
      locationObservationConflict?: boolean;
    }
  >();

  constructor(private readonly capacity = maxCurrentStoredReceiptEvidence) {
    if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > maxCurrentStoredReceiptEvidence)
      throw new Error('Invalid stored receipt evidence capacity');
  }

  clear() {
    this.scope = undefined;
    this.rows.clear();
  }

  remember(
    scope: StoredReceiptScope,
    row: StoredReceiptRow,
    observedKey: unknown,
    pollContentDigest?: string,
    locationObservation?: StoredLocationInboundObservation,
  ): boolean {
    if (!validScope(scope)) return false;
    const archived = archivedReceiptKey(row, scope.instanceId);
    const observed = nativeReceiptKey(observedKey);
    if (!archived || !observed || keyDigest(archived) !== keyDigest(observed)) return false;

    // The calling event owner checks the captured current generation and
    // account before this point. A scope change can never transfer proof.
    if (!sameStoredReceiptScope(this.scope, scope)) {
      this.clear();
      this.scope = { ...scope };
    }
    const digest = keyDigest(archived);
    const previous = this.rows.get(row.id);
    // Receipt identity remains unchanged. A poll-parent grant is stricter:
    // only the content digest independently observed at physical notify
    // entry and matched to the actual persisted row may be supplied. Once
    // conflicting content is observed under the same row, do not reauthorize
    // a vote by replacing the earlier observation within this generation.
    const normalizedPollDigest =
      typeof pollContentDigest === 'string' &&
      pollContentDigest.length === 64 &&
      /^[a-f0-9]{64}$/.test(pollContentDigest)
        ? pollContentDigest
        : undefined;
    const pollContentConflict =
      previous?.pollContentConflict === true ||
      (previous !== undefined && previous.keyDigest !== digest) ||
      (previous?.pollContentDigest !== undefined && previous.pollContentDigest !== normalizedPollDigest);
    // Independent location-request observation, without changing ordinary
    // receipt/poll proof or retaining the raw alternate/account LID. A
    // conflicting later notify cannot silently refresh a parent's timestamp.
    const normalizedLocationDigest = matchingLocationObservation(row, locationObservation);
    const locationObservationConflict =
      previous?.locationObservationConflict === true ||
      (previous !== undefined && previous.keyDigest !== digest) ||
      (previous?.locationObservationDigest !== undefined &&
        previous.locationObservationDigest !== normalizedLocationDigest);
    this.rows.delete(row.id);
    this.rows.set(row.id, {
      keyDigest: digest,
      ...(normalizedPollDigest && !pollContentConflict ? { pollContentDigest: normalizedPollDigest } : {}),
      ...(pollContentConflict ? { pollContentConflict: true } : {}),
      ...(normalizedLocationDigest && !locationObservationConflict
        ? { locationObservationDigest: normalizedLocationDigest }
        : {}),
      ...(locationObservationConflict ? { locationObservationConflict: true } : {}),
    });
    if (this.rows.size > this.capacity) {
      const oldest = this.rows.keys().next().value;
      if (typeof oldest === 'string') this.rows.delete(oldest);
    }
    return true;
  }

  has(scope: StoredReceiptScope, row: StoredReceiptRow): boolean {
    if (!sameStoredReceiptScope(this.scope, scope)) return false;
    const archived = archivedReceiptKey(row, scope.instanceId);
    return !!archived && this.rows.get(row.id)?.keyDigest === keyDigest(archived);
  }

  hasStoredLocationInboundObservation(scope: StoredLocationRequestScope, row: StoredReceiptRow): boolean {
    const entry = this.rows.get(row.id);
    const identity = storedLocationInboundIdentity(row);
    return (
      locationSelfLidValid(scope.selfLid) &&
      (canonicalLocationJid(scope.ownerJid, locationPn) || canonicalLocationJid(scope.ownerJid, locationLid)) &&
      !!identity &&
      !entry?.locationObservationConflict &&
      entry?.locationObservationDigest === storedLocationObservationDigest(identity, scope.selfLid) &&
      this.has(scope, row)
    );
  }

  hasPollContentDigest(scope: StoredReceiptScope, row: StoredReceiptRow, digest: string): boolean {
    const entry = this.rows.get(row.id);
    return (
      typeof digest === 'string' &&
      digest.length === 64 &&
      !entry?.pollContentConflict &&
      entry?.pollContentDigest === digest &&
      this.has(scope, row)
    );
  }
}

type ReceiptDependencies = {
  scope?: StoredReceiptScope;
  current: () => boolean;
  evidence: CurrentStoredReceiptEvidence;
  findRows: (ids: string[]) => Promise<readonly StoredReceiptRow[]>;
  read: (keys: WAMessageKey[], options?: { perChat: boolean }) => Promise<void>;
  played: (key: WAMessageKey) => Promise<void>;
};

/**
 * Validate the entire explicit operation before a single native invocation.
 * A native grouped read may have emitted some receipts before rejection;
 * never replay it, enqueue it or claim local read/played delivery evidence.
 */
export async function executeStoredMessageReceipt(
  method: StoredReceiptMethod,
  data: unknown,
  deps: ReceiptDependencies,
): Promise<{ method: StoredReceiptMethod; result: null }> {
  const { ids, perChat } = receiptRequest(method, data);
  const scope = deps.scope;
  const isCurrent = () => {
    try {
      return deps.current();
    } catch {
      return false;
    }
  };
  if (!validScope(scope) || !isCurrent()) throw new StoredReceiptError('baileys_receipt_unavailable');

  let rows: readonly StoredReceiptRow[];
  try {
    rows = await deps.findRows(ids);
  } catch {
    throw new StoredReceiptError('baileys_receipt_unavailable');
  }
  if (!isCurrent()) throw new StoredReceiptError('baileys_receipt_unavailable');
  if (!Array.isArray(rows) || rows.length !== ids.length)
    throw new StoredReceiptError('baileys_receipt_target_unverified');

  const byId = new Map<string, StoredReceiptRow>();
  const requested = new Set(ids);
  for (const row of rows) {
    if (!row || !requested.has(row.id) || byId.has(row.id))
      throw new StoredReceiptError('baileys_receipt_target_unverified');
    byId.set(row.id, row);
  }

  const keys: StoredReceiptKey[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    const row = byId.get(id);
    const key = archivedReceiptKey(row, scope.instanceId);
    if (!row || !key) throw new StoredReceiptError('baileys_receipt_target_unverified');
    const wireIdentity = JSON.stringify([key.remoteJid, key.id, key.participant ?? null]);
    if (seen.has(wireIdentity)) throw new StoredReceiptError('baileys_receipt_target_unverified');
    seen.add(wireIdentity);
    keys.push(key);
  }
  // Missing receiving-owner proof is the same neutral conflict for the whole
  // operation. No partial read, silent skip, or receipt for any earlier row.
  if (
    !ids.every((id) => {
      const row = byId.get(id);
      return !!row && deps.evidence.has(scope, row);
    })
  )
    throw new StoredReceiptError('stored_owner_unproven');
  if (!isCurrent()) throw new StoredReceiptError('baileys_receipt_unavailable');

  try {
    if (method === 'markPlayed') await deps.played(keys[0]);
    else await deps.read(keys, perChat === undefined ? undefined : { perChat });
    if (!isCurrent()) throw new StoredReceiptError('baileys_receipt_outcome_unknown');
  } catch {
    // Includes group-wise partial native completion and connection replacement
    // after invocation. The original owner must reconcile; do not retry.
    throw new StoredReceiptError('baileys_receipt_outcome_unknown');
  }
  return { method, result: null };
}

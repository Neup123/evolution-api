import type { SendRequestLocationDto } from '@api/dto/sendMessage.dto';
import { parseBaileysStoredLocationRequest } from '@validate/baileys.schema';

import {
  CurrentStoredReceiptEvidence,
  sameStoredReceiptScope,
  storedLocationInboundIdentity,
  type StoredLocationRequestScope,
  type StoredReceiptRow,
} from './stored-message-receipt.service';

export type StoredLocationRequestProof = Readonly<{
  scope: Readonly<StoredLocationRequestScope>;
  request: Readonly<SendRequestLocationDto>;
  recipient: string;
  nativeParentId: string;
  inboundTimestamp: number;
  keyDigest: string;
}>;

const failures = {
  stored_location_request_invalid_request:
    'Select the original stored inbound message and explicitly confirm the location request.',
  stored_location_request_target_unverified: 'The exact stored incoming ordinary phone message could not be verified.',
  stored_owner_unproven:
    'The original message was not verified from the current connected account and connection generation.',
  stored_location_request_parent_changed:
    'The verified incoming message or connected account changed before native submission. No request was attempted.',
} as const;

export type StoredLocationRequestProofErrorCode = keyof typeof failures;

export class StoredLocationRequestProofError extends Error {
  constructor(readonly code: StoredLocationRequestProofErrorCode) {
    super(failures[code]);
    this.name = 'StoredLocationRequestProofError';
  }
}

/** Internal proof only. No caller JID, guessed alternate, archive content,
 * or generated/provider message ID is accepted as authority. An exact
 * archived row alone cannot establish receipt by the currently connected
 * account; the bounded physical notify observation must independently match.
 * The existing outbound safety owner must separately establish ENGAGED and
 * the actual observed timestamp inside its effective dormant window.
 */
export function prepareStoredLocationRequestProof(
  data: unknown,
  scope: StoredLocationRequestScope,
  row: StoredReceiptRow | undefined,
  evidence: CurrentStoredReceiptEvidence,
): StoredLocationRequestProof {
  let request: Readonly<SendRequestLocationDto>;
  try {
    request = parseBaileysStoredLocationRequest(data);
  } catch {
    throw new StoredLocationRequestProofError('stored_location_request_invalid_request');
  }
  if (!scope || !scope.socket || typeof scope.instanceId !== 'string' || !scope.instanceId)
    throw new StoredLocationRequestProofError('stored_owner_unproven');
  if (!row || row.id !== request.messageId || row.instanceId !== scope.instanceId)
    throw new StoredLocationRequestProofError('stored_location_request_target_unverified');
  const identity = storedLocationInboundIdentity(row);
  if (!identity) throw new StoredLocationRequestProofError('stored_location_request_target_unverified');
  if (!evidence.hasStoredLocationInboundObservation(scope, row))
    throw new StoredLocationRequestProofError('stored_owner_unproven');
  return Object.freeze({
    scope: Object.freeze({
      socket: scope.socket,
      generation: scope.generation,
      ownerJid: scope.ownerJid,
      instanceId: scope.instanceId,
      selfLid: scope.selfLid,
    }),
    request,
    recipient: identity.recipient,
    nativeParentId: identity.nativeParentId,
    inboundTimestamp: identity.inboundTimestamp,
    keyDigest: identity.keyDigest,
  });
}

/** Re-read the same selected primary row after paced waits, before the
 * actual native operation. Harmless progress in a valid archive receipt
 * state is allowed, but identity, timestamp, current owner or proof changes
 * are never silently re-bound to a different recipient.
 */
export function verifyStoredLocationRequestProof(
  original: StoredLocationRequestProof,
  currentScope: StoredLocationRequestScope,
  row: StoredReceiptRow | undefined,
  evidence: CurrentStoredReceiptEvidence,
): StoredLocationRequestProof {
  if (!sameStoredReceiptScope(original.scope, currentScope) || original.scope.selfLid !== currentScope.selfLid)
    throw new StoredLocationRequestProofError('stored_location_request_parent_changed');
  let current: StoredLocationRequestProof;
  try {
    current = prepareStoredLocationRequestProof(original.request, currentScope, row, evidence);
  } catch {
    throw new StoredLocationRequestProofError('stored_location_request_parent_changed');
  }
  if (
    current.keyDigest !== original.keyDigest ||
    current.recipient !== original.recipient ||
    current.nativeParentId !== original.nativeParentId ||
    current.inboundTimestamp !== original.inboundTimestamp
  )
    throw new StoredLocationRequestProofError('stored_location_request_parent_changed');
  return current;
}

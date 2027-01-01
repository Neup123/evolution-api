import { createHash } from 'node:crypto';

import type { BaileysSafeInteractiveResponse } from '@api/dto/baileys.dto';
import { isArchivedMessageDeleted } from '@api/services/message-archive.service';

import { observedEvidenceIdentifier, projectArchiveStatus } from './native-message-evidence';

export type StoredInteractiveParentRow = {
  id: string;
  instanceId: string;
  key: unknown;
  waMessageId?: string | null;
  remoteJid?: string | null;
  remoteJidAlt?: string | null;
  participant?: string | null;
  statusKind?: string | null;
  status?: string | null;
  archiveOrigin?: string | null;
  archiveState?: string | null;
  messageTimestamp?: number | null;
};

export type StoredInteractiveIncomingRow = StoredInteractiveParentRow & {
  message?: unknown;
  messageType?: string | null;
  contextInfo?: unknown;
};

/** Private local lookup only, never part of the HTTP projection. */
export type StoredInteractiveParentLookup = Readonly<{
  instanceId: string;
  incomingMessageId: string;
  quotedId: string;
  primaryJid: string;
  incomingTimestamp: number;
}>;

const archiveIdPattern = /^[A-Za-z0-9_-]{1,128}$/;
const pnPattern = /^[1-9][0-9]{1,14}@s\.whatsapp\.net$/;
const lidPattern = /^[1-9][0-9]{0,79}@lid$/;
const invalid = Symbol('Invalid interactive parent evidence field');
const knownArchiveStates = new Set(['AUTHORITATIVE', 'SERVER_ACCEPTED', 'DELIVERED', 'READ', 'PLAYED']);
const acceptedLocalArchiveStates = new Set(['SERVER_ACCEPTED', 'DELIVERED', 'READ', 'PLAYED']);

function plainRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null ? (value as Record<string, unknown>) : undefined;
}

function ownData(value: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor) return undefined;
  return descriptor.enumerable && 'value' in descriptor ? descriptor.value : invalid;
}

function archiveId(value: unknown): value is string {
  return typeof value === 'string' && !/\s/.test(value) && archiveIdPattern.test(value);
}

function controlFree(value: string): boolean {
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code < 32 || (code >= 127 && code <= 159)) return false;
  }
  return true;
}

function nativeMessageId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 100 &&
    !/\s/.test(value) &&
    controlFree(value) &&
    Buffer.from(value, 'utf8').toString('utf8') === value
  );
}

function primaryJid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 100 &&
    !/\s/.test(value) &&
    (pnPattern.test(value) || lidPattern.test(value))
  );
}

function optionalOppositeNamespace(value: unknown, primary: string): boolean {
  if (value == null) return true;
  return primaryJid(value) && (pnPattern.test(primary) ? lidPattern.test(value) : pnPattern.test(value));
}

function actualTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && Number.isSafeInteger(value * 1000);
}

function verifiedKeyIdentity(value: unknown, outgoing: boolean) {
  const row = plainRecord(value);
  if (!row) return undefined;
  const id = ownData(row, 'id');
  const instanceId = ownData(row, 'instanceId');
  const waMessageId = ownData(row, 'waMessageId');
  const status = ownData(row, 'status');
  const archiveState = ownData(row, 'archiveState');
  const key = plainRecord(ownData(row, 'key'));
  if (
    !archiveId(id) ||
    !archiveId(instanceId) ||
    !nativeMessageId(waMessageId) ||
    (status !== null && projectArchiveStatus(status) === null) ||
    status === 'ERROR' ||
    status === 'FAILED' ||
    (outgoing && status === 'PENDING') ||
    typeof archiveState !== 'string' ||
    !knownArchiveStates.has(archiveState) ||
    !key
  )
    return undefined;

  const keyId = ownData(key, 'id');
  const keyPrimary = ownData(key, 'remoteJid');
  const fromMe = ownData(key, 'fromMe');
  const keyAlt = ownData(key, 'remoteJidAlt');
  const mode = ownData(key, 'addressingMode');
  const keyParticipant = ownData(key, 'participant');
  const participantAlt = ownData(key, 'participantAlt');
  const device = ownData(key, 'device');
  const deleted = ownData(key, 'deleted');
  if (
    keyId !== waMessageId ||
    !primaryJid(keyPrimary) ||
    fromMe !== outgoing ||
    (mode != null && mode !== (pnPattern.test(keyPrimary) ? 'pn' : 'lid')) ||
    !optionalOppositeNamespace(keyAlt, keyPrimary) ||
    // Direct native/fork keys may redundantly carry the primary recipient
    // as participant. This is not a historical author proof. Never use it
    // to resolve or infer a quoted sender/alternate.
    (keyParticipant != null && keyParticipant !== keyPrimary) ||
    participantAlt != null ||
    (device != null && (typeof device !== 'number' || !Number.isSafeInteger(device) || device < 0)) ||
    (deleted != null && typeof deleted !== 'boolean') ||
    isArchivedMessageDeleted({ status: typeof status === 'string' ? status : null, key: { deleted } })
  )
    return undefined;
  return {
    id,
    instanceId,
    waMessageId,
    primaryJid: keyPrimary,
    keyAlt,
    archiveState,
    // Exact known metadata comparison only, not a normalized alias
    // mapping. No raw alternate/device field is retained in the lookup.
    keyDigest: createHash('sha256')
      .update(
        JSON.stringify([
          keyId,
          keyPrimary,
          fromMe,
          keyAlt ?? null,
          mode ?? null,
          keyParticipant ?? null,
          device ?? null,
          deleted ?? null,
        ]),
      )
      .digest('hex'),
  };
}

function verifiedArchiveIdentity(value: unknown, outgoing: boolean) {
  const row = plainRecord(value);
  const identity = verifiedKeyIdentity(value, outgoing);
  if (!row || !identity) return undefined;
  const columnPrimary = ownData(row, 'remoteJid');
  const columnAlt = ownData(row, 'remoteJidAlt');
  const columnParticipant = ownData(row, 'participant');
  const statusKind = ownData(row, 'statusKind');
  const archiveOrigin = ownData(row, 'archiveOrigin');
  const timestamp = ownData(row, 'messageTimestamp');
  if (
    columnPrimary !== identity.primaryJid ||
    !optionalOppositeNamespace(columnAlt, identity.primaryJid) ||
    (identity.keyAlt != null && columnAlt != null && identity.keyAlt !== columnAlt) ||
    (columnParticipant != null && columnParticipant !== identity.primaryJid) ||
    statusKind !== null ||
    (archiveOrigin !== 'WHATSAPP_EVENT' &&
      (!outgoing || archiveOrigin !== 'LOCAL_OUTBOUND' || !acceptedLocalArchiveStates.has(identity.archiveState))) ||
    !actualTimestamp(timestamp)
  )
    return undefined;
  return {
    id: identity.id,
    instanceId: identity.instanceId,
    waMessageId: identity.waMessageId,
    primaryJid: identity.primaryJid,
    timestamp,
  };
}

function selectedFlowVersion(
  native: Record<string, unknown>,
  projected: Record<string, unknown>,
): number | null | undefined {
  const nativeVersion = ownData(native, 'version');
  const projectedVersion = ownData(projected, 'version');
  if (nativeVersion == null && projectedVersion == null) return null;
  return typeof nativeVersion === 'number' &&
    Number.isSafeInteger(nativeVersion) &&
    nativeVersion >= 0 &&
    nativeVersion === projectedVersion
    ? nativeVersion
    : undefined;
}

function selectedBranch(native: Record<string, unknown>, projected: Record<string, unknown>) {
  const nativeType = ownData(native, 'type');
  const projectedType = ownData(projected, 'type');
  const id = ownData(native, 'id');
  if (
    nativeType !== projectedType ||
    id !== ownData(projected, 'id') ||
    typeof id !== 'string' ||
    !observedEvidenceIdentifier(id) ||
    !controlFree(id) ||
    Buffer.from(id, 'utf8').toString('utf8') !== id
  )
    return undefined;
  switch (nativeType) {
    case 'buttons':
      return { field: 'buttonsResponseMessage', id } as const;
    case 'template':
      return { field: 'templateButtonReplyMessage', id } as const;
    case 'list':
      return { field: 'listResponseMessage', id } as const;
    case 'native_flow': {
      const name = ownData(native, 'name');
      if (name === ownData(projected, 'name') && (name === 'quick_reply' || name === 'single_select'))
        return {
          field: 'interactiveResponseMessage',
          id,
          name,
          version: selectedFlowVersion(native, projected),
        } as const;
      return undefined;
    }
    default:
      return undefined;
  }
}

/** Verify which direct raw branch produced the actual native selected ID.
 * Do not interpret text, options, form/flow answers or quoted body content.
 * Wrapped/mixed branches keep their existing response projection, but do
 * not acquire a parent association through ambiguous raw context. */
function directSelectedContext(
  value: unknown,
  branch: NonNullable<ReturnType<typeof selectedBranch>>,
): Record<string, unknown> | undefined {
  const message = plainRecord(value);
  if (!message) return undefined;
  for (const key of Reflect.ownKeys(message)) {
    if (typeof key !== 'string') return undefined;
    const field = ownData(message, key);
    if (field === invalid) return undefined;
    if (field != null && key !== branch.field && key !== 'messageContextInfo') return undefined;
  }
  const body = plainRecord(ownData(message, branch.field));
  if (!body) return undefined;
  // Only compare the already-observed native selection. A native-flow
  // ID came from the existing native parser: never parse its private JSON.
  if (
    (branch.field === 'buttonsResponseMessage' && ownData(body, 'selectedButtonId') !== branch.id) ||
    (branch.field === 'templateButtonReplyMessage' && ownData(body, 'selectedId') !== branch.id)
  )
    return undefined;
  if (branch.field === 'listResponseMessage') {
    const selection = plainRecord(ownData(body, 'singleSelectReply'));
    if (!selection || ownData(selection, 'selectedRowId') !== branch.id) return undefined;
  }
  if (branch.field === 'interactiveResponseMessage') {
    const flow = plainRecord(ownData(body, 'nativeFlowResponseMessage'));
    if (!flow || ownData(flow, 'name') !== branch.name) return undefined;
  }
  return plainRecord(ownData(body, 'contextInfo'));
}

function consistentQuoteContext(
  context: Record<string, unknown>,
  quotedId: string,
  primary: string,
  requireStanza: boolean,
): boolean {
  const stanza = ownData(context, 'stanzaId');
  const remoteJid = ownData(context, 'remoteJid');
  const groupStatus = ownData(context, 'isGroupStatus');
  // The archive lacks an independently bound historical author identity.
  // Never infer that a direct quoted participant is the current account
  // or that it equals a direct key's redundant recipient metadata.
  return (
    (requireStanza ? stanza === quotedId : stanza == null || stanza === quotedId) &&
    (remoteJid == null || remoteJid === primary) &&
    ownData(context, 'participant') == null &&
    ownData(context, 'placeholderKey') == null &&
    ownData(context, 'parentGroupJid') == null &&
    ownData(context, 'posterStatusId') == null &&
    ownData(context, 'statusAudienceMetadata') == null &&
    ownData(context, 'questionReplyQuotedMessage') == null &&
    (groupStatus == null || groupStatus === false)
  );
}

/** First-read evidence is private and deliberately needs only the existing
 * authorized archived lookup fields. No extra metadata or body is read until
 * a coherent, direct selected response with an explicit quote is present.
 */
export type StoredInteractiveChoiceEvidence = Readonly<{
  instanceId: string;
  incomingMessageId: string;
  incomingProviderId: string;
  primaryJid: string;
  keyDigest: string;
  field: NonNullable<ReturnType<typeof selectedBranch>>['field'];
  selectedId: string;
  name: 'quick_reply' | 'single_select' | null;
  version: number | null;
  quotedId: string;
  quotedRemoteJid: string | null;
}>;

export function prepareStoredInteractiveChoiceEvidence(
  incoming: StoredInteractiveIncomingRow,
  nativeResponse: unknown,
  projectedResponse: BaileysSafeInteractiveResponse | null,
): StoredInteractiveChoiceEvidence | undefined {
  try {
    const identity = verifiedKeyIdentity(incoming, false);
    const row = plainRecord(incoming);
    const native = plainRecord(nativeResponse);
    const projected = plainRecord(projectedResponse);
    if (!identity || !row || !native || !projected) return undefined;
    const branch = selectedBranch(native, projected);
    const quotedId = ownData(native, 'quotedId');
    if (
      !branch ||
      (branch.field === 'interactiveResponseMessage' && branch.version === undefined) ||
      !nativeMessageId(quotedId) ||
      quotedId === identity.waMessageId ||
      ownData(native, 'quotedParticipant') != null
    )
      return undefined;
    const context = directSelectedContext(ownData(row, 'message'), branch);
    if (!context || !consistentQuoteContext(context, quotedId, identity.primaryJid, true)) return undefined;
    const quotedRemoteJid = ownData(context, 'remoteJid');
    return Object.freeze({
      instanceId: identity.instanceId,
      incomingMessageId: identity.id,
      incomingProviderId: identity.waMessageId,
      primaryJid: identity.primaryJid,
      keyDigest: identity.keyDigest,
      field: branch.field,
      selectedId: branch.id,
      name: branch.field === 'interactiveResponseMessage' ? branch.name : null,
      version: branch.field === 'interactiveResponseMessage' ? (branch.version ?? null) : null,
      quotedId,
      quotedRemoteJid: quotedRemoteJid === identity.primaryJid ? identity.primaryJid : null,
    });
  } catch {
    return undefined;
  }
}

export function isStoredInteractiveParentCandidate(
  incoming: StoredInteractiveIncomingRow,
  nativeResponse: unknown,
  projectedResponse: BaileysSafeInteractiveResponse | null,
): boolean {
  return !!prepareStoredInteractiveChoiceEvidence(incoming, nativeResponse, projectedResponse);
}

function sameChoice(left: StoredInteractiveChoiceEvidence, right: StoredInteractiveChoiceEvidence): boolean {
  return (
    !!left &&
    left.instanceId === right.instanceId &&
    left.incomingMessageId === right.incomingMessageId &&
    left.incomingProviderId === right.incomingProviderId &&
    left.primaryJid === right.primaryJid &&
    left.keyDigest === right.keyDigest &&
    left.field === right.field &&
    left.selectedId === right.selectedId &&
    left.name === right.name &&
    left.version === right.version &&
    left.quotedId === right.quotedId &&
    left.quotedRemoteJid === right.quotedRemoteJid
  );
}

/** Existing authorized archive read only. The caller must pass the actual
 * re-read scoped child row, its fresh native getInteractiveResponse result
 * and its existing closed projection, plus the first-read choice evidence.
 * The selected raw context, primary key and chosen native IDs must match
 * the first authorized read. No provider call or content-membership claim.
 */
export function prepareStoredInteractiveParent(
  incoming: StoredInteractiveIncomingRow,
  nativeResponse: unknown,
  projectedResponse: BaileysSafeInteractiveResponse | null,
  originalChoice: StoredInteractiveChoiceEvidence,
): StoredInteractiveParentLookup | undefined {
  try {
    const identity = verifiedArchiveIdentity(incoming, false);
    const row = plainRecord(incoming);
    const currentChoice = prepareStoredInteractiveChoiceEvidence(incoming, nativeResponse, projectedResponse);
    if (
      !identity ||
      !row ||
      !currentChoice ||
      !sameChoice(originalChoice, currentChoice) ||
      ownData(row, 'messageType') !== currentChoice.field
    )
      return undefined;
    const storedContextValue = ownData(row, 'contextInfo');
    if (storedContextValue != null) {
      const storedContext = plainRecord(storedContextValue);
      if (!storedContext || !consistentQuoteContext(storedContext, currentChoice.quotedId, identity.primaryJid, false))
        return undefined;
    }
    return Object.freeze({
      instanceId: identity.instanceId,
      incomingMessageId: identity.id,
      quotedId: currentChoice.quotedId,
      primaryJid: identity.primaryJid,
      incomingTimestamp: identity.timestamp,
    });
  } catch {
    return undefined;
  }
}

/** Exactly one local candidate is required, including any legacy/foreign-chat
 * row with the matching provider/key ID in this instance. Legacy null
 * columns count as ambiguity but can never prove a positive association.
 * A same-second explicit quote is permitted; it is not ordering, delivery,
 * an option-membership check, or a claim that the quoted content matches.
 * Never return the raw quote ID, key, content, status, timestamp or label.
 */
export function projectStoredInteractiveParent(
  lookup: StoredInteractiveParentLookup,
  rows: unknown,
): string | undefined {
  try {
    if (
      !archiveId(lookup.instanceId) ||
      !archiveId(lookup.incomingMessageId) ||
      !nativeMessageId(lookup.quotedId) ||
      !primaryJid(lookup.primaryJid) ||
      !actualTimestamp(lookup.incomingTimestamp) ||
      !Array.isArray(rows) ||
      Object.getPrototypeOf(rows) !== Array.prototype ||
      rows.length !== 1 ||
      Reflect.ownKeys(rows).length !== 2
    )
      return undefined;
    const parent = verifiedArchiveIdentity(ownData(rows, '0'), true);
    return parent &&
      parent.id !== lookup.incomingMessageId &&
      parent.instanceId === lookup.instanceId &&
      parent.waMessageId === lookup.quotedId &&
      parent.primaryJid === lookup.primaryJid &&
      parent.timestamp <= lookup.incomingTimestamp
      ? parent.id
      : undefined;
  } catch {
    return undefined;
  }
}

import type {
  BaileysConnectionEvidence,
  BaileysMessageEvidence,
  BaileysObservedMessageKey,
  BaileysStoredInteractiveResult,
} from '@api/dto/baileys.dto';
import type { InteractiveResponse } from 'baileys';

type SafeInteractive = NonNullable<BaileysStoredInteractiveResult['response']>;
type SafeLoginFailure = NonNullable<BaileysConnectionEvidence['loginFailure']>;

/** A selected protocol identifier, not arbitrary content or a guessed label. */
export function observedEvidenceIdentifier(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 256 || !value.trim()) return undefined;
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code < 32 || code === 127) return undefined;
  }
  return value;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function nonnegativeInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/** Do not reconstruct a PN/LID, direction or device from its digits or ID. */
export function projectObservedMessageKey(value: unknown): BaileysObservedMessageKey | undefined {
  const key = record(value);
  const id = observedEvidenceIdentifier(key?.id);
  const remoteJid = observedEvidenceIdentifier(key?.remoteJid);
  if (!id || !remoteJid || typeof key?.fromMe !== 'boolean') return undefined;
  const participant = observedEvidenceIdentifier(key.participant);
  const remoteJidAlt = observedEvidenceIdentifier(key.remoteJidAlt);
  const participantAlt = observedEvidenceIdentifier(key.participantAlt);
  const device = nonnegativeInteger(key.device);
  return {
    id,
    remoteJid,
    fromMe: key.fromMe,
    ...(participant ? { participant } : {}),
    ...(remoteJidAlt ? { remoteJidAlt } : {}),
    ...(participantAlt ? { participantAlt } : {}),
    ...(key.addressingMode === 'pn' || key.addressingMode === 'lid' ? { addressingMode: key.addressingMode } : {}),
    ...(device !== undefined ? { device } : {}),
  };
}

/** Keep only the exact 7.3.1 webhook field surface. 7.4 adds parsed
 * answers and flowResponse; those are not implicitly granted to webhook
 * consumers. Legacy params/message fields retain their existing contract.
 */
export function legacyInteractiveResponse(response: InteractiveResponse) {
  const quote = { quotedId: response.quotedId, quotedParticipant: response.quotedParticipant };
  switch (response.type) {
    case 'buttons':
      return { type: response.type, id: response.id, text: response.text, ...quote };
    case 'template':
      return {
        type: response.type,
        id: response.id,
        text: response.text,
        index: response.index,
        carouselCardIndex: response.carouselCardIndex,
        ...quote,
      };
    case 'list':
      return {
        type: response.type,
        id: response.id,
        title: response.title,
        description: response.description,
        ...quote,
      };
    case 'native_flow':
      return {
        type: response.type,
        name: response.name,
        version: response.version,
        paramsJson: response.paramsJson,
        params: response.params,
        id: response.id,
        text: response.text,
        ...quote,
      };
  }
}

/** Adopt the native normalizer's actual discriminants, never parse raw
 * protobuf/JSON from an API caller or return form answers/payment details.
 */
export function projectInteractiveResponse(response: InteractiveResponse | undefined): SafeInteractive | null {
  if (!response) return null;
  switch (response.type) {
    case 'buttons':
    case 'template':
    case 'list': {
      const id = observedEvidenceIdentifier(response.id);
      return id ? { type: response.type, id } : null;
    }
    case 'native_flow': {
      const version = nonnegativeInteger(response.version);
      const versionEvidence = version === undefined ? {} : { version };
      if (response.name === 'quick_reply' || response.name === 'single_select') {
        const id = observedEvidenceIdentifier(response.id);
        return id ? { type: response.type, name: response.name, id, ...versionEvidence } : null;
      }
      if (response.name === 'form_message' || response.name === 'galaxy_message') {
        // The native helper itself parsed these structures. No field name,
        // value, flow ID, text, payment or action inference crosses this boundary.
        const hasParsedResponse =
          response.name === 'form_message' ? Boolean(response.answers) : Boolean(response.flowResponse);
        return { type: response.type, name: response.name, hasParsedResponse, ...versionEvidence };
      }
      return null;
    }
    default:
      return null;
  }
}

export function evidenceIsoDate(value: unknown): string | null {
  return value instanceof Date && Number.isFinite(value.getTime()) ? value.toISOString() : null;
}

export function projectLoginFailure(value: unknown): SafeLoginFailure | null {
  const failure = record(value);
  const reason = nonnegativeInteger(failure?.reason);
  const kind = failure?.kind;
  if (
    reason === undefined ||
    (kind !== 'logged-out' &&
      kind !== 'temporarily-banned' &&
      kind !== 'locked' &&
      kind !== 'banned' &&
      kind !== 'client-outdated' &&
      kind !== 'bad-client' &&
      kind !== 'server-error' &&
      kind !== 'unknown')
  )
    return null;
  const expiresAt = evidenceIsoDate(failure?.expiresAt);
  return { kind, reason, ...(expiresAt ? { expiresAt } : {}) };
}

export function projectNativeSocketStatus(value: unknown): BaileysConnectionEvidence['nativeSocketStatus'] {
  return value === 'idle' ||
    value === 'connecting' ||
    value === 'open' ||
    value === 'closing' ||
    value === 'reconnecting' ||
    value === 'closed' ||
    value === 'destroyed'
    ? value
    : null;
}

export function projectArchiveStatus(value: unknown): BaileysMessageEvidence['status'] {
  return value === 'ERROR' ||
    value === 'PENDING' ||
    value === 'SERVER_ACK' ||
    value === 'DELIVERY_ACK' ||
    value === 'READ' ||
    value === 'PLAYED' ||
    value === 'EDITED' ||
    value === 'FAILED'
    ? value
    : null;
}

export function projectArchiveState(value: unknown): BaileysMessageEvidence['archiveState'] {
  return value === 'PROVISIONAL' ||
    value === 'SERVER_ACCEPTED' ||
    value === 'AUTHORITATIVE' ||
    value === 'DELIVERED' ||
    value === 'READ' ||
    value === 'PLAYED' ||
    value === 'FAILED'
    ? value
    : null;
}

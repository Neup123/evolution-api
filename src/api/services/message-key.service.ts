import { hydrateMediaBytes } from '@utils/archive-media-recovery';
import type { proto } from 'baileys';

export type MessageKeyLike = proto.IMessageKey & {
  remoteJidAlt?: string | null;
  participantAlt?: string | null;
  addressingMode?: string | null;
};

export type DeleteOwnershipSource =
  | 'ARCHIVED_MESSAGE_KEY'
  | 'REQUEST_OVERRIDE'
  | 'INFERRED_CONNECTED_ACCOUNT'
  | 'INFERRED_GROUP_PARTICIPANT';

export type ResolvedDeleteScope = 'EVERYONE' | 'ME';

export type DeleteScopeResolution = {
  scope: ResolvedDeleteScope;
  fallbackReason?:
    | 'INCOMING_DIRECT_MESSAGE'
    | 'GROUP_ADMIN_REQUIRED'
    | 'GROUP_PARTICIPANT_REQUIRED'
    | 'EVERYONE_NOT_CONFIRMED';
};

/**
 * Select the strongest delete scope that WhatsApp permits for the original
 * message. An unknown group-admin state intentionally keeps the revoke path:
 * the caller can try it and require a real server acknowledgement.
 */
export function resolveMaximumDeleteScope(
  fromMe: boolean,
  isGroup: boolean,
  connectedAccountIsGroupAdmin?: boolean,
): DeleteScopeResolution {
  if (fromMe) return { scope: 'EVERYONE' };
  if (!isGroup) return { scope: 'ME', fallbackReason: 'INCOMING_DIRECT_MESSAGE' };
  if (connectedAccountIsGroupAdmin === false) {
    return { scope: 'ME', fallbackReason: 'GROUP_ADMIN_REQUIRED' };
  }
  return { scope: 'EVERYONE' };
}

export function resolveDeleteMessageOwnership(
  requested: MessageKeyLike,
  stored?: MessageKeyLike | null,
  storedParticipant?: string | null,
): { fromMe: boolean; participant?: string; source: DeleteOwnershipSource } {
  const participant =
    stored?.participant ??
    storedParticipant ??
    requested.participant ??
    stored?.participantAlt ??
    requested.participantAlt ??
    undefined;
  const storedFromMe = typeof stored?.fromMe === 'boolean' ? stored.fromMe : undefined;
  const fromMe =
    storedFromMe ??
    (typeof requested.fromMe === 'boolean'
      ? requested.fromMe
      : !(requested.remoteJid?.endsWith('@g.us') && Boolean(participant)));
  const source: DeleteOwnershipSource =
    storedFromMe !== undefined
      ? 'ARCHIVED_MESSAGE_KEY'
      : typeof requested.fromMe === 'boolean'
        ? 'REQUEST_OVERRIDE'
        : fromMe
          ? 'INFERRED_CONNECTED_ACCOUNT'
          : 'INFERRED_GROUP_PARTICIPANT';

  return { fromMe, ...(participant ? { participant } : {}), source };
}

/**
 * Return a copy of a WhatsApp message key without normalising PN/LID addresses.
 *
 * Delete, reaction and quote operations refer to an existing message, so the
 * exact key received from WhatsApp must be preserved. Treating participant as
 * a new outbound recipient can silently turn an accepted protocol request into
 * a no-op, especially for groups and LID-addressed chats.
 */
export function preserveMessageKey<T extends MessageKeyLike>(key: T): T {
  if (!key || typeof key !== 'object') return key;

  return {
    ...key,
    ...(key.remoteJidAlt ? { remoteJidAlt: key.remoteJidAlt } : {}),
    ...(key.participantAlt ? { participantAlt: key.participantAlt } : {}),
    ...(key.addressingMode ? { addressingMode: key.addressingMode } : {}),
  };
}

/**
 * Rebuild a protocol key from the authoritative key stored with the original message.
 *
 * API clients often retain only id/fromMe/remoteJid/participant. Group deletes also
 * need the original participant alternate and addressing mode when WhatsApp used LID
 * addressing. The stored key wins for protocol fields; the requested id is retained
 * so a mismatched database record can never redirect the operation.
 */
export function hydrateMessageKey<T extends MessageKeyLike>(requested: T, stored?: MessageKeyLike | null): T {
  if (!stored || typeof stored !== 'object') return preserveMessageKey(requested);
  return preserveMessageKey({ ...requested, ...stored, id: requested.id } as T);
}

/**
 * Build the key that Baileys actually serializes inside a revoke protocol message.
 *
 * WhatsApp's protobuf MessageKey contains only remoteJid, fromMe, id and
 * participant. Fields such as participantAlt and addressingMode are useful for
 * identity resolution, but forwarding them does not put them on the wire.
 */
export function buildDeleteMessageKey(
  requested: MessageKeyLike,
  stored?: MessageKeyLike | null,
  storedParticipant?: string | null,
): proto.IMessageKey {
  const authoritative = stored && typeof stored === 'object' ? stored : requested;
  const remoteJid = authoritative.remoteJid ?? requested.remoteJid;
  const fromMe = typeof authoritative.fromMe === 'boolean' ? authoritative.fromMe : requested.fromMe;
  const participant =
    authoritative.participant ??
    storedParticipant ??
    requested.participant ??
    authoritative.participantAlt ??
    requested.participantAlt;

  return {
    remoteJid,
    fromMe,
    id: requested.id,
    ...(participant ? { participant } : {}),
  };
}

export type ArchivedKeyRow = {
  instanceId: string;
  waMessageId?: string | null;
  key: unknown;
  remoteJid?: string | null;
  remoteJidAlt?: string | null;
  participant?: string | null;
};

/**
 * Resolve an existing record, not a new outbound recipient. Only aliases
 * already present on the archived row/key are authoritative; caller-supplied
 * alternate JIDs cannot redirect a lookup. Missing or ambiguous matches fail
 * closed. Protocol retries require the complete chat and direction identity.
 */
export function selectArchivedMessage<T extends ArchivedKeyRow>(
  rows: readonly T[],
  instanceId: string,
  requested: MessageKeyLike,
  requireCompleteIdentity = false,
): T | undefined {
  if (!requested?.id || !instanceId) return undefined;
  if (requireCompleteIdentity && (!requested.remoteJid || typeof requested.fromMe !== 'boolean')) return undefined;
  const matches = rows.filter((row) => {
    if (row.instanceId !== instanceId || !row.key || typeof row.key !== 'object') return false;
    const stored = row.key as MessageKeyLike;
    if (stored.id !== requested.id || (row.waMessageId && row.waMessageId !== requested.id)) return false;
    if (typeof requested.fromMe === 'boolean' && stored.fromMe !== requested.fromMe) return false;
    const chats = [stored.remoteJid, stored.remoteJidAlt, row.remoteJid, row.remoteJidAlt].filter(Boolean);
    if (requested.remoteJid && !chats.includes(requested.remoteJid)) return false;
    const participants = [stored.participant, stored.participantAlt, row.participant].filter(Boolean);
    if (requested.participant && !participants.includes(requested.participant)) return false;
    return true;
  });
  return matches.length === 1 ? matches[0] : undefined;
}

/** Hydrate the exact 32-byte archive secret from supported JSON byte encodings. */
export function hydrateArchivedMessageSecret<T extends { messageContextInfo?: { messageSecret?: unknown } | null }>(
  message: T,
): T {
  const secret = message?.messageContextInfo?.messageSecret;
  if (secret === undefined || secret === null) return message;
  try {
    const bytes = Buffer.from(hydrateMediaBytes(secret));
    return { ...message, messageContextInfo: { ...message.messageContextInfo, messageSecret: bytes } };
  } catch {
    // Preserve malformed records for inspection, never fabricate a key.
    return message;
  }
}

/**
 * Merge a socket-observed identity into an already archived row without
 * redirecting the original message. A newly observed PN/LID alternate is
 * accepted only when the socket explicitly supplies the stored primary as its
 * alternate (or vice versa). Unrelated chat, sender and direction collisions
 * must fail before an upsert can replace the original row.
 */
export function reconcileArchivedKey(row: ArchivedKeyRow, observed: MessageKeyLike): MessageKeyLike | undefined {
  const stored = row.key as MessageKeyLike;
  if (!stored?.id || stored.id !== observed?.id || (row.waMessageId && row.waMessageId !== observed.id))
    return undefined;
  if (typeof observed.fromMe !== 'boolean' || (typeof stored.fromMe === 'boolean' && stored.fromMe !== observed.fromMe))
    return undefined;
  const isPair = (a: string, b: string) =>
    (a.endsWith('@lid') && b.endsWith('@s.whatsapp.net')) || (b.endsWith('@lid') && a.endsWith('@s.whatsapp.net'));
  const mergePair = (
    primary: string | null | undefined,
    alternate: string | null | undefined,
    incoming: string | null | undefined,
    incomingAlt: string | null | undefined,
  ): { primary?: string; alternate?: string } | undefined => {
    if (!primary) return { primary: incoming ?? undefined, alternate: incomingAlt ?? undefined };
    if (!incoming) return { primary, alternate: alternate ?? undefined };
    if (incoming === primary || incoming === alternate) {
      return {
        primary,
        alternate: alternate ?? (incomingAlt && isPair(primary, incomingAlt) ? incomingAlt : undefined),
      };
    }
    if (!alternate && incomingAlt === primary && isPair(primary, incoming)) return { primary, alternate: incoming };
    return undefined;
  };
  if (!observed.remoteJid) return undefined;
  const chat = mergePair(
    stored.remoteJid ?? row.remoteJid,
    stored.remoteJidAlt ?? row.remoteJidAlt,
    observed.remoteJid,
    observed.remoteJidAlt,
  );
  const sender = mergePair(
    stored.participant ?? row.participant,
    stored.participantAlt,
    observed.participant,
    observed.participantAlt,
  );
  if (!chat?.primary || !sender) return undefined;
  return {
    ...observed,
    ...stored,
    fromMe: typeof stored.fromMe === 'boolean' ? stored.fromMe : observed.fromMe,
    remoteJid: chat.primary,
    remoteJidAlt: chat.alternate,
    participant: sender.primary,
    participantAlt: sender.alternate,
  };
}

/** The native outer chat is authoritative. An admin revoke explicitly names
 * the target participant; the admin's own identity is not the target author. */
export function revokeArchiveLookup(outer: MessageKeyLike, target: MessageKeyLike): MessageKeyLike | undefined {
  if (!outer?.remoteJid || !target?.id || typeof outer.fromMe !== 'boolean') return undefined;
  if (!outer.remoteJid.endsWith('@g.us'))
    return { id: target.id, remoteJid: outer.remoteJid, fromMe: outer.fromMe };
  if (target.remoteJid && target.remoteJid !== outer.remoteJid) return undefined;
  const participant = target.participant || outer.participant;
  if (participant) return { id: target.id, remoteJid: outer.remoteJid, participant };
  if (outer.fromMe) return { id: target.id, remoteJid: outer.remoteJid, fromMe: true };
  return undefined;
}

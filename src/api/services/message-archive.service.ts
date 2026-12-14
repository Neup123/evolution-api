export type MessageArchiveOrigin = 'LOCAL_OUTBOUND' | 'WHATSAPP_EVENT' | 'HISTORY_SYNC' | 'LEGACY';

export type MessageArchiveState =
  | 'PROVISIONAL'
  | 'SERVER_ACCEPTED'
  | 'AUTHORITATIVE'
  | 'DELIVERED'
  | 'READ'
  | 'PLAYED'
  | 'FAILED';

const ARCHIVE_STATE_RANK: Record<MessageArchiveState, number> = {
  PROVISIONAL: 1,
  AUTHORITATIVE: 2,
  SERVER_ACCEPTED: 3,
  FAILED: 4,
  DELIVERED: 5,
  READ: 6,
  PLAYED: 7,
};

export function messageArchiveStateFromStatus(
  status: string | null | undefined,
  fromMe: boolean,
  origin: MessageArchiveOrigin,
): MessageArchiveState {
  switch (status) {
    case 'SERVER_ACK':
      return 'SERVER_ACCEPTED';
    case 'DELIVERY_ACK':
      return 'DELIVERED';
    case 'READ':
      return 'READ';
    case 'PLAYED':
      return 'PLAYED';
    case 'ERROR':
    case 'FAILED':
      return 'FAILED';
    default:
      return fromMe && origin === 'LOCAL_OUTBOUND' ? 'PROVISIONAL' : 'AUTHORITATIVE';
  }
}

export function mergeMessageArchiveState(
  current: string | null | undefined,
  incoming: MessageArchiveState,
): MessageArchiveState {
  const currentState = current as MessageArchiveState | undefined;
  if (!currentState || ARCHIVE_STATE_RANK[currentState] === undefined) return incoming;
  return ARCHIVE_STATE_RANK[incoming] >= ARCHIVE_STATE_RANK[currentState] ? incoming : currentState;
}

export function acknowledgementTimestamps(
  state: MessageArchiveState,
  now = new Date(),
): { serverAcceptedAt?: Date; deliveredAt?: Date; readAt?: Date } {
  return {
    ...(state === 'SERVER_ACCEPTED' || state === 'DELIVERED' || state === 'READ' || state === 'PLAYED'
      ? { serverAcceptedAt: now }
      : {}),
    ...(state === 'DELIVERED' || state === 'READ' || state === 'PLAYED' ? { deliveredAt: now } : {}),
    ...(state === 'READ' || state === 'PLAYED' ? { readAt: now } : {}),
  };
}

export function alternateJid(original: string | null | undefined, observed: string | null | undefined) {
  if (!original || !observed || original === observed) return null;
  return observed;
}

export function messageUpdateIdentity(keyId: string, status: string, remoteJid: string, participant?: string | null) {
  return [keyId, status, remoteJid, participant ?? ''].join(':');
}

/** A per-message direct-chat receipt. Group/status recipient receipts stay in the webhook. */
export function directReceiptEvidence(
  key: { remoteJid?: string | null; fromMe?: boolean | null },
  receipt: { receiptTimestamp?: unknown; readTimestamp?: unknown; playedTimestamp?: unknown },
  current: {
    archiveState?: string | null;
    status?: string | null;
    key?: unknown;
    deliveredAt?: Date | null;
    readAt?: Date | null;
    playedAt?: Date | null;
  },
  messageTimestamp: number,
) {
  if (isArchivedMessageDeleted(current)) return undefined;
  if (typeof key.fromMe !== 'boolean' || !/^[^@]+@(s\.whatsapp\.net|lid)$/.test(key.remoteJid ?? '')) return undefined;
  const parse = (value: unknown): Date | undefined => {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0 || value < messageTimestamp)
      return undefined;
    const date = new Date(value * 1000);
    return Number.isNaN(date.getTime()) ? undefined : date;
  };
  const delivered = parse(receipt.receiptTimestamp);
  const read = parse(receipt.readTimestamp);
  const played = parse(receipt.playedTimestamp);
  const incoming = played ? 'PLAYED' : read ? 'READ' : delivered ? 'DELIVERED' : undefined;
  if (!incoming) return undefined;
  const archiveState = mergeMessageArchiveState(current.archiveState, incoming);
  const first = (existing: Date | null | undefined, observed: Date | undefined) =>
    observed && (!existing || observed < existing) ? observed : (existing ?? undefined);
  return {
    archiveState,
    status: archiveState === incoming ? (incoming === 'DELIVERED' ? 'DELIVERY_ACK' : incoming) : current.status,
    deliveredAt: first(current.deliveredAt, delivered),
    readAt: first(current.readAt, read),
    playedAt: first(current.playedAt, played),
  };
}

/** DELETED is terminal for local content visibility, independent of receipt
 * evidence. Keep the archived row for reconciliation but never resend it. */
export function isArchivedMessageDeleted(row?: { status?: string | null; key?: unknown } | null): boolean {
  return row?.status === 'DELETED' || (row?.key as { deleted?: boolean } | undefined)?.deleted === true;
}

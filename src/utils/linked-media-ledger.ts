import { createHash } from 'node:crypto';

// Single writer: claim inserts CLAIMED, finish advances it once. Terminal
// DISPATCHED means the native call returned a message ID, not peer delivery.
// UNCERTAIN and orphan CLAIMED are never automatically reclaimed.
export const LINKED_MEDIA_STATES = ['CLAIMED', 'DISPATCHED', 'UNCERTAIN'] as const;
export type LinkedMediaState = (typeof LINKED_MEDIA_STATES)[number];
export type LinkedMediaPart = {
  instanceId: string;
  parentHash: string;
  requestKey: string;
  slots: string[];
};
export type LinkedMediaClaim = Omit<LinkedMediaPart, 'slots'> & { slot: string };
export type LinkedMediaRecord = { state: string; messageId: string | null };
export interface LinkedMediaLedger {
  insert(claim: LinkedMediaClaim): Promise<boolean>;
  read(part: Omit<LinkedMediaPart, 'slots'>): Promise<LinkedMediaRecord | null>;
  finish(claim: LinkedMediaClaim, state: Exclude<LinkedMediaState, 'CLAIMED'>, messageId: string | null): Promise<void>;
}
const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');

export function validMessageId(messageId: unknown): messageId is string {
  return typeof messageId === 'string' && messageId.length > 0 && messageId.length <= 100 && !/\s/.test(messageId);
}

/** Parent IDs are caller-owned stable request IDs, globally unique per instance.
 * The existing durable claim transition is reused; no second state machine.
 */
export function linkedMediaParentPart(instanceId: string, messageId: unknown): LinkedMediaPart {
  if (!validMessageId(messageId)) throw new Error('Album and image poll creation require an explicit stable messageId');
  return {
    instanceId,
    parentHash: digest(JSON.stringify(['parent-creation', messageId])),
    requestKey: digest('parent-creation'),
    slots: ['parent'],
  };
}

export function linkedMediaPart(
  instanceId: string,
  jid: string,
  message: any,
  parent: any,
  messageId?: unknown,
): LinkedMediaPart | undefined {
  const association = message.association;
  if (!association) return undefined;
  const parentId = association.parent?.id;
  if (typeof parentId !== 'string' || !parentId || parentId.length > 100)
    throw new Error('Invalid linked media parent identity');
  if (messageId !== undefined && !validMessageId(messageId)) throw new Error('Invalid linked media message ID');
  const mediaKind = message.image ? 'image' : 'video';
  const media = message[mediaKind];
  let mediaHash: string;
  if (media instanceof Uint8Array) mediaHash = digest(media);
  else if (typeof media === 'string') mediaHash = digest(media);
  else if (media && typeof media.url === 'string') mediaHash = digest(media.url);
  else throw new Error('Linked media requires binary data or an explicit media URL');

  let slots: string[];
  let requestKey: string;
  if (association.type === 'MEDIA_ALBUM') {
    const album = parent?.message?.albumMessage;
    const imageCount = album?.expectedImageCount ?? 0;
    const videoCount = album?.expectedVideoCount ?? 0;
    if (
      ![imageCount, videoCount].every((n) => Number.isSafeInteger(n) && n >= 0) ||
      imageCount + videoCount < 2 ||
      imageCount + videoCount > 10
    )
      throw new Error('Album parent has invalid expected media counts');
    const count = mediaKind === 'image' ? imageCount : videoCount;
    if (!count) throw new Error('Album parent has no slot for this media type');
    slots = Array.from({ length: count }, (_, i) => mediaKind + ':' + i);
    // An explicit native messageId lets callers intentionally attach identical
    // media twice. Without it, identical media + caption is a replay.
    requestKey = digest(JSON.stringify(['album', messageId ?? [mediaKind, mediaHash, message.caption ?? '']]));
  } else if (association.type === 'MEDIA_POLL') {
    slots = ['poll:' + digest(message.caption)];
    requestKey = digest(slots[0]);
  } else {
    slots = ['hd'];
    requestKey = digest(slots[0]);
  }
  return { instanceId, parentHash: digest(JSON.stringify([jid, parentId])), requestKey, slots };
}

function rejectExisting(row: LinkedMediaRecord): never {
  if (row.state === 'DISPATCHED' && row.messageId)
    throw new Error('Linked media part already dispatched; inspect message ' + row.messageId + ' instead of retrying');
  throw new Error('Linked media part previously claimed or outcome unknown; reconcile without automatic retry');
}

/** Independent unique indexes on request key and slot prevent duplicate sends
 * and enforce parent counts across concurrent processes and restarts. */
export async function claimLinkedMediaPart(
  ledger: LinkedMediaLedger,
  part: LinkedMediaPart,
): Promise<LinkedMediaClaim> {
  const { slots, ...key } = part;
  const existing = await ledger.read(key);
  if (existing) rejectExisting(existing);
  for (const slot of slots) {
    const claim = { ...key, slot };
    if (await ledger.insert(claim)) return claim;
    const repeated = await ledger.read(key);
    if (repeated) rejectExisting(repeated);
  }
  throw new Error('No unused linked media slot remains for this parent');
}

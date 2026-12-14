import { createHash } from 'node:crypto';

import { validMessageId } from './linked-media-ledger';

// Bound the JSON payload in the existing durable queue (including base64).
// Larger or mutable URL media remain eligible for immediate sends only.
export const LINKED_QUEUE_MAX_BYTES = 1024 * 1024;
export type QueuedLinkedPublication = {
  kind: 'linked-publication';
  recipient: string;
  owner: string;
  messageId: string;
  settingsTemplateId?: string;
  delay?: number;
  content: unknown;
};

export function linkedQueueId(instanceId: string, messageId: string) {
  return (
    'linked-' +
    createHash('sha256')
      .update(JSON.stringify([instanceId, messageId]))
      .digest('hex')
  );
}

export function buildLinkedQueuePayload(
  recipient: string,
  owner: string,
  request: { messageId?: string; settingsTemplateId?: string; delay?: number },
  content: any,
  serialize: (value: unknown) => unknown,
): QueuedLinkedPublication {
  if (!owner || !validMessageId(request.messageId))
    throw new Error('Queued linked media requires the connected account and an explicit stable messageId');
  for (const media of [content.image, content.video]) {
    if (media === undefined) continue;
    if (!(media instanceof Uint8Array))
      throw new Error('Queued linked media requires immutable binary content; URLs cannot be queued');
    if (media.byteLength > LINKED_QUEUE_MAX_BYTES)
      throw new Error('Linked media exceeds the durable queue payload limit');
  }
  const payload: QueuedLinkedPublication = {
    kind: 'linked-publication',
    recipient,
    owner,
    messageId: request.messageId,
    ...(request.settingsTemplateId !== undefined ? { settingsTemplateId: request.settingsTemplateId } : {}),
    ...(request.delay !== undefined ? { delay: request.delay } : {}),
    content: serialize(content),
  };
  if (Buffer.byteLength(JSON.stringify(payload)) > LINKED_QUEUE_MAX_BYTES)
    throw new Error('Linked media exceeds the durable queue payload limit');
  return payload;
}

export function readLinkedQueuePayload(
  value: unknown,
  expected: { recipient: string; owner: string; settingsTemplateId?: string | null },
): QueuedLinkedPublication {
  const payload = value as QueuedLinkedPublication | undefined;
  if (
    !payload ||
    payload.kind !== 'linked-publication' ||
    !expected.owner ||
    payload.owner !== expected.owner ||
    payload.recipient !== expected.recipient ||
    !validMessageId(payload.messageId) ||
    (payload.settingsTemplateId ?? null) !== (expected.settingsTemplateId ?? null) ||
    (payload.delay !== undefined && (!Number.isSafeInteger(payload.delay) || payload.delay < 0)) ||
    !payload.content ||
    typeof payload.content !== 'object' ||
    Buffer.byteLength(JSON.stringify(payload)) > LINKED_QUEUE_MAX_BYTES
  )
    throw new Error('Queued linked publication identity or payload no longer valid');
  return payload;
}

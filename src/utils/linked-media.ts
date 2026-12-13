import { createHash } from 'node:crypto';

export function isLinkedMedia(message: any) {
  return !!(
    message?.association ||
    message?.albumParentKey ||
    message?.album ||
    message?.poll?.contentType === 'IMAGE' ||
    message?.poll?.optionImageHashes
  );
}
/** Convert the deprecated native album key to the same guarded association path. */
export function normalizeLinkedMedia<T>(message: T): T {
  const raw = message as any;
  if (!raw?.albumParentKey) return message;
  if (raw.association) throw new Error('Use either association or albumParentKey, not both');
  const { albumParentKey, ...content } = raw;
  return { ...content, association: { type: 'MEDIA_ALBUM', parent: albumParentKey } } as T;
}

export function validateLinkedMedia(jid: string, message: any) {
  message = normalizeLinkedMedia(message);
  if (!isLinkedMedia(message)) return undefined;
  if (!/^\d+(?:-\d+)?@(g\.us|lid|s\.whatsapp\.net)$/.test(jid))
    throw new Error('Linked media requires an ordinary chat or group');
  if (message.album) {
    const { expectedImageCount: i = 0, expectedVideoCount: v = 0 } = message.album;
    if (
      !Number.isInteger(i) ||
      !Number.isInteger(v) ||
      i < 0 ||
      v < 0 ||
      i + v < 2 ||
      i + v > 10 ||
      message.association
    )
      throw new Error('Invalid album counts');
  }
  if (message.poll?.contentType === 'IMAGE' || message.poll?.optionImageHashes) {
    const p = message.poll;
    if (
      p.contentType !== 'IMAGE' ||
      !Array.isArray(p.values) ||
      p.values.length < 2 ||
      p.values.length > 12 ||
      p.values.some((name) => typeof name !== 'string' || !name.trim()) ||
      new Set(p.values).size !== p.values.length ||
      message.association ||
      !Array.isArray(p.optionImageHashes) ||
      p.optionImageHashes.length !== p.values.length ||
      p.optionImageHashes.some((h) => !(h instanceof Uint8Array) || h.byteLength !== 32)
    )
      throw new Error('Image poll requires one 32-byte SHA-256 hash per option');
  }
  if (message.association) {
    const a = message.association;
    if (!['MEDIA_ALBUM', 'MEDIA_POLL', 'HD_IMAGE_DUAL_UPLOAD', 'HD_VIDEO_DUAL_UPLOAD'].includes(a.type))
      throw new Error('Unsupported media association');
    const key = a.parent?.key ?? a.parent;
    if (!key || key.remoteJid !== jid || key.fromMe !== true || typeof key.id !== 'string' || !key.id)
      throw new Error('Parent must be own message in destination chat');
    const image = !!message.image;
    const video = !!message.video;
    if (image === video || (a.type === 'HD_VIDEO_DUAL_UPLOAD' ? !video : a.type !== 'MEDIA_ALBUM' && !image))
      throw new Error('Invalid associated media type');
    if (a.type.startsWith('HD_') && (message.edit || message.viewOnce || message.ptv || message.gifPlayback))
      throw new Error('HD association requires ordinary image or video content');
    return { type: a.type, id: key.id };
  }
}
export function canonicalMediaParent(
  row: any,
  instanceId: string,
  jid: string,
  association: { type: string; id: string },
  content?: any,
) {
  if (
    !row ||
    row.instanceId !== instanceId ||
    row.key?.id !== association.id ||
    row.key?.remoteJid !== jid ||
    row.key?.fromMe !== true ||
    !row.serverAcceptedAt ||
    row.key?.deleted === true ||
    row.status === 'DELETED'
  )
    throw new Error('Confirmed same-instance parent required; wait for server ACK');
  const expected =
    association.type === 'MEDIA_ALBUM'
      ? 'albumMessage'
      : association.type === 'MEDIA_POLL'
        ? 'pollCreationMessage'
        : association.type === 'HD_VIDEO_DUAL_UPLOAD'
          ? 'videoMessage'
          : 'imageMessage';
  if (
    !row.message?.[expected] &&
    !(association.type === 'MEDIA_POLL' && (row.message?.pollCreationMessageV3 || row.message?.pollCreationMessageV2))
  )
    throw new Error('Parent message type mismatch');
  if (association.type === 'MEDIA_POLL') {
    const poll =
      row.message.pollCreationMessageV3 ?? row.message.pollCreationMessageV2 ?? row.message.pollCreationMessage;
    if (!(content?.image instanceof Uint8Array) || typeof content.caption !== 'string')
      throw new Error('Image poll child requires binary image and exact option caption');
    const digest = createHash('sha256').update(content.image).digest('base64');
    const nameHash = createHash('sha256').update(content.caption).digest('hex');
    const optionHash = createHash('sha256')
      .update(nameHash + digest)
      .digest('hex');
    if (!poll.options?.some((option: any) => option.optionName === content.caption && option.optionHash === optionHash))
      throw new Error('Image poll child does not match an archived option hash');
  }
  return { type: association.type, parent: row.key };
}

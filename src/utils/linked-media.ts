export function isLinkedMedia(message: any) {
  return !!(
    message?.association ||
    message?.albumParentKey ||
    message?.album ||
    message?.poll?.contentType === 'IMAGE' ||
    message?.poll?.optionImageHashes
  );
}
export function validateLinkedMedia(jid: string, message: any) {
  if (!isLinkedMedia(message)) return undefined;
  if (!/^\d+(?:-\d+)?@(g\.us|lid|s\.whatsapp\.net)$/.test(jid))
    throw new Error('Linked media requires an ordinary chat or group');
  if (message.albumParentKey) throw new Error('Use association with MEDIA_ALBUM instead of albumParentKey');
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
      !Array.isArray(p.optionImageHashes) ||
      p.optionImageHashes.length !== p.values.length ||
      p.optionImageHashes.some((h) => !(h instanceof Uint8Array) || h.byteLength !== 32)
    )
      throw new Error('Image poll requires one 32-byte SHA-256 hash per option');
  }
  if (message.association) {
    const a = message.association;
    if (!['MEDIA_ALBUM', 'MEDIA_POLL', 'HD_IMAGE_DUAL_UPLOAD'].includes(a.type))
      throw new Error('Unsupported media association');
    const key = a.parent?.key ?? a.parent;
    if (!key || key.remoteJid !== jid || key.fromMe !== true || typeof key.id !== 'string' || !key.id)
      throw new Error('Parent must be own message in destination chat');
    if (a.type === 'MEDIA_ALBUM' ? !(message.image || message.video) : !message.image)
      throw new Error('Invalid associated media type');
    return { type: a.type, id: key.id };
  }
}
export function canonicalMediaParent(
  row: any,
  instanceId: string,
  jid: string,
  association: { type: string; id: string },
) {
  if (
    !row ||
    row.instanceId !== instanceId ||
    row.key?.id !== association.id ||
    row.key?.remoteJid !== jid ||
    row.key?.fromMe !== true ||
    !row.serverAcceptedAt
  )
    throw new Error('Confirmed same-instance parent required; wait for server ACK');
  const expected =
    association.type === 'MEDIA_ALBUM'
      ? 'albumMessage'
      : association.type === 'MEDIA_POLL'
        ? 'pollCreationMessage'
        : 'imageMessage';
  if (
    !row.message?.[expected] &&
    !(association.type === 'MEDIA_POLL' && (row.message?.pollCreationMessageV3 || row.message?.pollCreationMessageV2))
  )
    throw new Error('Parent message type mismatch');
  return { type: association.type, parent: row.key };
}

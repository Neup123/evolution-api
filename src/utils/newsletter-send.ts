export function newsletterMutationKey(jid: string, message: any) {
  const key = message?.edit ?? message?.delete;
  if (!key) return undefined;
  if (message.edit && message.delete) throw new Error('Choose edit or delete');
  if (key.remoteJid !== jid || key.fromMe !== true || typeof key.id !== 'string' || !key.id)
    throw new Error('Channel mutation requires own original key in this channel');
  return key;
}
export function canonicalNewsletterKey(row: any, instanceId: string, jid: string, id: string) {
  if (
    !row ||
    row.instanceId !== instanceId ||
    row.key?.id !== id ||
    row.key?.remoteJid !== jid ||
    row.key?.fromMe !== true ||
    !row.serverAcceptedAt ||
    typeof row.key.server_id !== 'string' ||
    !row.key.server_id
  )
    throw new Error('Wait for channel post ACK and original server_id');
  return row.key;
}
export function validateNewsletterPublication(message: any, options: any) {
  const supported = ['text', 'image', 'video', 'audio', 'document', 'sticker', 'poll', 'delete'];
  if (supported.filter((k) => message?.[k] !== undefined).length !== 1)
    throw new Error('Choose one supported channel publication type');
  if (options?.newsletterSubscriberOnly !== undefined && typeof options.newsletterSubscriberOnly !== 'boolean')
    throw new Error('newsletterSubscriberOnly must be boolean');
  if (message?.association || message?.album || options?.groupStatus || options?.statusMentions)
    throw new Error('Unsupported channel publication option');
}

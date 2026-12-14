import type { BaileysEventMap, BinaryNode, WASocket } from 'baileys';

export type RevokeAckOutcome = { kind: 'accepted'; status: number } | { kind: 'rejected' } | { kind: 'unknown' };

/** A single in-flight revoke observer. Accepted, rejected and unknown are terminal.
 * Raw message ACKs are necessary because Baileys 7.2.1 does not emit a successful
 * ordinary message server ACK as messages.update. Never resend from this observer. */
export function observeRevokeAck(
  socket: Pick<WASocket, 'ws' | 'ev'>,
  id: string,
  chatJids: readonly string[],
  edit: '7' | '8',
  codes: { serverAck: number; deliveryAck: number },
) {
  const chats = new Set(chatJids);
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let resolve!: (outcome: RevokeAckOutcome) => void;
  const result = new Promise<RevokeAckOutcome>((done) => {
    resolve = done;
  });
  const matches = (key: { id?: string | null; remoteJid?: string | null; fromMe?: boolean | null }) =>
    key.id === id && key.fromMe === true && !!key.remoteJid && chats.has(key.remoteJid);
  const finish = (outcome: RevokeAckOutcome) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    socket.ws.off('CB:ack,class:message', onAck);
    socket.ws.off('close', onClose);
    socket.ws.off('error', onClose);
    socket.ev.off('messages.update', onUpdate);
    socket.ev.off('messages.upsert', onUpsert);
    socket.ev.off('message-receipt.update', onReceipt);
    resolve(outcome);
  };
  const onAck = (node: BinaryNode) => {
    const attrs = node?.attrs;
    if (
      node?.tag !== 'ack' ||
      attrs?.class !== 'message' ||
      attrs.id !== id ||
      !chats.has(attrs.from) ||
      (attrs.edit && attrs.edit !== edit)
    )
      return;
    finish(attrs.error ? { kind: 'rejected' } : { kind: 'accepted', status: codes.serverAck });
  };
  const onClose = () => finish({ kind: 'unknown' });
  const acceptStatus = (value: number | null | undefined) => {
    if (typeof value === 'number' && value >= codes.serverAck) finish({ kind: 'accepted', status: value });
  };
  const onUpdate = (updates: BaileysEventMap['messages.update']) => {
    for (const { key, update } of updates) if (matches(key)) acceptStatus(update.status);
  };
  const onUpsert = ({ messages }: BaileysEventMap['messages.upsert']) => {
    for (const { key, status } of messages) if (matches(key)) acceptStatus(status);
  };
  const onReceipt = (receipts: BaileysEventMap['message-receipt.update']) => {
    if (receipts.some(({ key }) => matches(key))) finish({ kind: 'accepted', status: codes.deliveryAck });
  };
  socket.ws.on('CB:ack,class:message', onAck);
  socket.ws.on('close', onClose);
  socket.ws.on('error', onClose);
  socket.ev.on('messages.update', onUpdate);
  socket.ev.on('messages.upsert', onUpsert);
  socket.ev.on('message-receipt.update', onReceipt);
  return {
    // Start the bounded wait after sendMessage returns; ACKs during the send are retained.
    wait(timeoutMs: number) {
      if (!settled && !timer) timer = setTimeout(onClose, timeoutMs);
      return result;
    },
    cancel: onClose,
  };
}

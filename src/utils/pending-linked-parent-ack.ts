import type { WAMessage, WAMessageKey } from 'baileys';

type DeferredAck = { key: WAMessageKey; update: Partial<WAMessage> };
type PendingParent = { socket: object; jid: string; id: string; updates: DeferredAck[] };

/** The native ACK may precede the local outbound archive row. Retain only
 * explicit status evidence for the exact in-flight parent and socket.
 * This is not a retry queue: no message content is kept or resent. */
export class PendingLinkedParentAcks {
  private readonly pending = new Map<string, PendingParent>();

  begin(socket: object, jid: string, id: string): PendingParent {
    if (this.pending.size >= 16 || this.pending.has(id))
      throw new Error('Pending linked parent capacity or identity conflict');
    const entry = { socket, jid, id, updates: [] };
    this.pending.set(id, entry);
    return entry;
  }

  defer(socket: object, key: WAMessageKey, update: Partial<WAMessage>): boolean {
    const entry = key.id ? this.pending.get(key.id) : undefined;
    if (
      !entry ||
      entry.socket !== socket ||
      key.remoteJid !== entry.jid ||
      key.fromMe !== true ||
      ![0, 2].includes(update.status) ||
      update.message !== undefined ||
      update.pollUpdates ||
      update.eventResponses
    )
      return false;
    if (!entry.updates.some((item) => item.update.status === update.status)) {
      entry.updates.push({ key: { ...key }, update: { status: update.status } });
    }
    return true;
  }

  finish(entry: PendingParent): DeferredAck[] {
    if (this.pending.get(entry.id) !== entry) return [];
    this.pending.delete(entry.id);
    return entry.updates;
  }
}

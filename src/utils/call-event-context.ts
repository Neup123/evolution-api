type CallLike = {
  id: string;
  from: string;
  status: string;
  chatId?: string;
  callerPn?: string;
  groupJid?: string;
  isGroup?: boolean;
  isVideo?: boolean;
  date?: Date;
};

export function callReplyRecipient(call: CallLike): string | undefined {
  // A group call is not an invitation to send a message to the whole group.
  if (call.isGroup || call.groupJid || call.chatId?.endsWith('@g.us')) return undefined;
  if (/^\d+(?::\d+)?@s\.whatsapp\.net$/.test(call.callerPn ?? '')) return call.callerPn;
  if (/^\d+(?::\d+)?@(lid|s\.whatsapp\.net)$/.test(call.from)) return call.from;
  return undefined;
}

export class CallOfferDeduplicator {
  private readonly offers = new Map<string, number>();
  constructor(
    private readonly ttlMs = 30 * 60_000,
    private readonly limit = 2048,
  ) {}
  take(call: CallLike, now = Date.now()): boolean {
    if (call.status !== 'offer' || !call.id || !call.from) return false;
    for (const [key, expiresAt] of this.offers) if (expiresAt <= now) this.offers.delete(key);
    const key = JSON.stringify([call.chatId ?? call.from, call.id]);
    if (this.offers.has(key)) return false;
    this.offers.set(key, now + this.ttlMs);
    if (this.offers.size > this.limit) this.offers.delete(this.offers.keys().next().value!);
    return true;
  }
}

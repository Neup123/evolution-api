import { createHash } from 'node:crypto';

type ReplayMessage = {
  key?: { id?: string | null; remoteJid?: string | null; fromMe?: boolean | null; participant?: string | null };
  message?: unknown;
};
export function inboundReplayKey(message: ReplayMessage): string | undefined {
  const key = message.key;
  if (!key?.id || !key.remoteJid || typeof key.fromMe !== 'boolean' || !message.message) return undefined;
  // Include content so a recovered message is not suppressed by an earlier
  // placeholder/decryption failure or an actual content revision.
  return createHash('sha256')
    .update(JSON.stringify([key.remoteJid, key.id, key.fromMe, key.participant ?? '', message.message]))
    .digest('hex');
}
export class RecentInboundReplayGuard {
  private readonly processed = new Map<string, number>();
  constructor(
    private readonly max = 8192,
    private readonly ttlMs = 30 * 60_000,
  ) {}
  has(key: string, now = Date.now()): boolean {
    const expires = this.processed.get(key);
    if (expires === undefined) return false;
    if (expires <= now) {
      this.processed.delete(key);
      return false;
    }
    return true;
  }
  remember(key: string, now = Date.now()): void {
    this.processed.delete(key);
    this.processed.set(key, now + this.ttlMs);
    while (this.processed.size > this.max) this.processed.delete(this.processed.keys().next().value!);
  }
}

// Keep status changes, edits, votes, event replies, revokes and reactions
// distinct. The payload is hashed rather than stored or logged as cache data.
export function inboundEventReplayKey(
  key: ReplayMessage['key'],
  kind: string,
  payload: unknown,
): string | undefined {
  if (!key?.id || !key.remoteJid || typeof key.fromMe !== 'boolean') return undefined;
  return createHash('sha256')
    .update(JSON.stringify([kind, key.remoteJid, key.id, key.fromMe, key.participant ?? '', payload]))
    .digest('hex');
}

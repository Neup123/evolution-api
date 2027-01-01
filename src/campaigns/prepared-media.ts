import { validCampaignMediaReference } from './media';
import type { CampaignMediaReference } from './model';

/**
 * Private provider preparation reuse only; never a durable asset store or
 * recipient transport. A service instance owns this bounded cache; the
 * actual native socket and both account identity observations must still
 * match on every use. The cached provider media key is never persisted.
 *
 * The local reuse lease bounds our own use of one successful preparation.
 * It is NOT a WhatsApp/CDN expiry guarantee or a recipient retry policy.
 */
export interface CampaignMediaSocketScope {
  socket: object;
  instanceId: string;
  socketAccount: string;
  instanceAccount: string;
}

interface PreparedEntry {
  generation: object;
  expiresAt: number;
  state: 'pending' | 'ready' | 'failed';
  result: Promise<Uint8Array | undefined>;
}

interface SocketEntries {
  owner: string;
  entries: Map<string, PreparedEntry>;
}

interface PreparedLease {
  socket: object;
  owner: string;
  key: string;
  generation: object;
}

const defaultMaxEntries = 32;
const defaultMaxPreparedBytes = 1024 * 1024;
export const campaignPreparedMediaReuseLeaseMs = 10 * 60 * 1000;

const ownerKey = (scope: CampaignMediaSocketScope) =>
  JSON.stringify([scope.instanceId, scope.socketAccount, scope.instanceAccount]);
const referenceKey = (reference: CampaignMediaReference) =>
  JSON.stringify([
    reference.id,
    reference.type,
    reference.sha256,
    reference.mimeType,
    reference.fileName,
    reference.sizeBytes,
  ]);

function validScope(scope: CampaignMediaSocketScope): boolean {
  return (
    !!scope.socket &&
    typeof scope.socket === 'object' &&
    !!scope.instanceId &&
    !!scope.socketAccount &&
    !!scope.instanceAccount
  );
}

export class CampaignPreparedMediaCache {
  private readonly sockets = new WeakMap<object, SocketEntries>();
  private readonly retiredSockets = new WeakSet<object>();
  private readonly leases = new WeakMap<Uint8Array, PreparedLease>();
  private lastClock = -1;

  constructor(
    private readonly maxEntries = defaultMaxEntries,
    private readonly maxPreparedBytes = defaultMaxPreparedBytes,
    private readonly reuseLeaseMs = campaignPreparedMediaReuseLeaseMs,
    private readonly now: () => number = () => performance.now(),
  ) {
    if (
      !Number.isSafeInteger(maxEntries) ||
      maxEntries < 1 ||
      !Number.isSafeInteger(maxPreparedBytes) ||
      maxPreparedBytes < 1 ||
      !Number.isSafeInteger(reuseLeaseMs) ||
      reuseLeaseMs < 1 ||
      reuseLeaseMs > campaignPreparedMediaReuseLeaseMs
    )
      throw new Error('Invalid campaign media preparation cache bounds');
  }

  private readClock(): number {
    const now = this.now();
    // Never extend a lease using a backwards or invalid clock observation.
    if (!Number.isFinite(now) || now < 0 || now < this.lastClock)
      throw new Error('Campaign media preparation clock unavailable');
    this.lastClock = now;
    return now;
  }

  /**
   * Once an actual socket stops or its ownership changes it cannot acquire
   * another lease, even if a later observation returns to the previous owner.
   */
  retireSocket(socket: object): void {
    this.retiredSockets.add(socket);
    this.sockets.get(socket)?.entries.clear();
    this.sockets.delete(socket);
  }

  private currentSocket(socket: object, owner: string, create: boolean): SocketEntries | undefined {
    if (this.retiredSockets.has(socket)) return undefined;
    let entries = this.sockets.get(socket);
    if (entries && entries.owner !== owner) {
      this.retireSocket(socket);
      return undefined;
    }
    if (!entries && create) {
      entries = { owner, entries: new Map() };
      this.sockets.set(socket, entries);
    }
    return entries;
  }

  /**
   * This synchronous check must run again immediately before native recipient
   * transport, after the final awaited policy/eligibility/fence check. A stale
   * lease is a known-not-sent hold, not an instruction to re-upload or replay.
   */
  isCurrent(scope: CampaignMediaSocketScope, reference: CampaignMediaReference, prepared: Uint8Array): boolean {
    try {
      if (!validScope(scope) || !validCampaignMediaReference(reference)) return false;
      const owner = ownerKey(scope);
      const key = referenceKey(reference);
      const socket = this.currentSocket(scope.socket, owner, false);
      const entry = socket?.entries.get(key);
      const lease = this.leases.get(prepared);
      return (
        !!entry &&
        entry.state === 'ready' &&
        !!lease &&
        lease.socket === scope.socket &&
        lease.owner === owner &&
        lease.key === key &&
        lease.generation === entry.generation &&
        this.readClock() < entry.expiresAt
      );
    } catch {
      return false;
    }
  }

  async prepare(
    scope: CampaignMediaSocketScope,
    reference: CampaignMediaReference,
    upload: () => Promise<Uint8Array>,
  ): Promise<Uint8Array> {
    if (!validScope(scope) || !validCampaignMediaReference(reference))
      throw new Error('Campaign media preparation identity unavailable');
    const socketObject = scope.socket;
    const owner = ownerKey(scope);
    const socket = this.currentSocket(socketObject, owner, true);
    if (!socket) throw new Error('Campaign media preparation socket retired');
    const key = referenceKey(reference);
    const now = this.readClock();
    let entry = socket.entries.get(key);
    if (!entry || (entry.state === 'ready' && now >= entry.expiresAt)) {
      // Only a new invocation after a known successful lease expired may
      // start a fresh generation for that exact key. No timed refresh, no
      // eviction, no failed/ambiguous upload retry.
      if (!entry && socket.entries.size >= this.maxEntries)
        throw new Error('Campaign media preparation capacity reached');
      const expiresAt = now + this.reuseLeaseMs;
      if (!Number.isFinite(expiresAt) || expiresAt <= now)
        throw new Error('Campaign media preparation clock unavailable');
      const generation = {};
      const next: PreparedEntry = {
        generation,
        expiresAt,
        state: 'pending',
        result: Promise.resolve()
          .then(() => {
            if (
              this.currentSocket(socketObject, owner, false) !== socket ||
              socket.entries.get(key)?.generation !== generation ||
              this.readClock() >= expiresAt
            )
              return undefined;
            return upload();
          })
          .then((bytes) => {
            if (
              this.currentSocket(socketObject, owner, false) !== socket ||
              socket.entries.get(key)?.generation !== generation ||
              this.readClock() >= expiresAt ||
              !(bytes instanceof Uint8Array) ||
              bytes.byteLength === 0 ||
              bytes.byteLength > this.maxPreparedBytes
            ) {
              next.state = 'failed';
              return undefined;
            }
            const copy = Uint8Array.from(bytes);
            next.state = 'ready';
            return copy;
          })
          .catch(() => {
            next.state = 'failed';
            return undefined;
          }),
      };
      socket.entries.set(key, next);
      entry = next;
    }
    const prepared = await entry.result;
    if (
      !prepared ||
      this.currentSocket(socketObject, owner, false) !== socket ||
      socket.entries.get(key) !== entry ||
      entry.state !== 'ready' ||
      this.readClock() >= entry.expiresAt
    )
      throw new Error('Campaign media preparation unavailable');
    // Every recipient starts from private immutable captionless media bytes.
    // Copy before decode/mutation; no recipient data is cached. Weak physical
    // ownership prevents a copied or retired generation passing the final gate.
    const copy = Uint8Array.from(prepared);
    this.leases.set(copy, { socket: socketObject, owner, key, generation: entry.generation });
    return copy;
  }
}

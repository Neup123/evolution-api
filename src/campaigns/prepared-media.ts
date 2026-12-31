import { validCampaignMediaReference } from './media';
import type { CampaignMediaReference } from './model';

/**
 * Private provider preparation reuse only; never a durable asset store or
 * recipient transport. A service instance owns this bounded cache; the
 * actual native socket and both account identity observations must still
 * match on every use. The cached provider media key is never persisted.
 */
export interface CampaignMediaSocketScope {
  socket: object;
  instanceId: string;
  socketAccount: string;
  instanceAccount: string;
}

interface SocketEntries {
  owner: string;
  entries: Map<string, Promise<Uint8Array | undefined>>;
}

const defaultMaxEntries = 32;
const defaultMaxPreparedBytes = 1024 * 1024;

export class CampaignPreparedMediaCache {
  private readonly sockets = new WeakMap<object, SocketEntries>();

  constructor(
    private readonly maxEntries = defaultMaxEntries,
    private readonly maxPreparedBytes = defaultMaxPreparedBytes,
  ) {
    if (
      !Number.isSafeInteger(maxEntries) ||
      maxEntries < 1 ||
      !Number.isSafeInteger(maxPreparedBytes) ||
      maxPreparedBytes < 1
    )
      throw new Error('Invalid campaign media preparation cache bounds');
  }

  async prepare(
    scope: CampaignMediaSocketScope,
    reference: CampaignMediaReference,
    upload: () => Promise<Uint8Array>,
  ): Promise<Uint8Array> {
    if (
      !scope.socket ||
      !scope.instanceId ||
      !scope.socketAccount ||
      !scope.instanceAccount ||
      !validCampaignMediaReference(reference)
    )
      throw new Error('Campaign media preparation identity unavailable');
    const owner = JSON.stringify([scope.instanceId, scope.socketAccount, scope.instanceAccount]);
    let socket = this.sockets.get(scope.socket);
    if (!socket) {
      socket = { owner, entries: new Map() };
      this.sockets.set(scope.socket, socket);
    }
    // A changed identity on the same socket must not reuse or create a
    // different owner cache. A new exact socket can prepare once again.
    if (socket.owner !== owner) throw new Error('Campaign media preparation owner changed');
    const key = JSON.stringify([
      reference.id,
      reference.type,
      reference.sha256,
      reference.mimeType,
      reference.fileName,
      reference.sizeBytes,
    ]);
    let result = socket.entries.get(key);
    if (!result) {
      // No automatic eviction/re-upload loop. Exhausted capacity or failed
      // provider preparation holds until an actual new socket/reference or
      // approved future cache lifecycle. Never retry a recipient send.
      if (socket.entries.size >= this.maxEntries) throw new Error('Campaign media preparation capacity reached');
      result = Promise.resolve()
        .then(upload)
        .then((bytes) =>
          bytes instanceof Uint8Array && bytes.byteLength > 0 && bytes.byteLength <= this.maxPreparedBytes
            ? Uint8Array.from(bytes)
            : undefined,
        )
        .catch(() => undefined);
      socket.entries.set(key, result);
    }
    const prepared = await result;
    if (!prepared) throw new Error('Campaign media preparation unavailable');
    // Every recipient starts from private immutable captionless media bytes.
    // Copy before decode/mutation; no recipient data is cached.
    return Uint8Array.from(prepared);
  }
}

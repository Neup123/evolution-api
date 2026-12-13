/** Decode only explicit byte encodings found in the archive's JSON records. */
export function hydrateMediaBytes(value: unknown, length = 32): Uint8Array {
  let bytes: Uint8Array;
  if (value instanceof Uint8Array) bytes = value;
  else if (typeof value === 'string') {
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0) throw new Error('Invalid media key encoding');
    bytes = Buffer.from(value, 'base64');
    if (Buffer.from(bytes).toString('base64') !== value) throw new Error('Invalid media key encoding');
  } else {
    let candidate = value;
    if (value && typeof value === 'object' && (value as any).type === 'Buffer') candidate = (value as any).data;
    if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
      const entries = Object.entries(candidate);
      if (entries.length !== length || !entries.every(([key], i) => key === String(i)))
        throw new Error('Invalid media key encoding');
      candidate = entries.map(([, byte]) => byte);
    }
    if (
      !Array.isArray(candidate) ||
      candidate.length !== length ||
      !candidate.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)
    )
      throw new Error('Invalid media key encoding');
    bytes = Uint8Array.from(candidate);
  }
  if (bytes.length !== length) throw new Error('Invalid media key length');
  return bytes;
}

export async function boundedMediaRead<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs = 60_000,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const controller = new AbortController();
  try {
    return await Promise.race([
      Promise.resolve().then(() => operation(controller.signal)),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const error = new Error('Media download deadline exceeded');
          reject(error);
          controller.abort(error);
        }, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer!);
  }
}

// Only overlapping peer reupload requests share a result. The socket and owner
// are weakly held; completed or rejected operations are not cached. A stalled
// operation retains its lease until settlement, preventing retry storms.
const reuploads = new WeakMap<object, WeakMap<object, Map<string, Promise<unknown>>>>();
export function coalesceArchivedReupload<T>(
  owner: object,
  socket: object,
  key: { id?: string | null; remoteJid?: string | null; participant?: string | null; fromMe?: boolean | null },
  operation: () => Promise<T>,
): Promise<T> {
  const identity = JSON.stringify([key.remoteJid, key.id, key.participant ?? null, key.fromMe ?? null]);
  let sockets = reuploads.get(owner);
  if (!sockets) reuploads.set(owner, (sockets = new WeakMap()));
  let pending = sockets.get(socket);
  if (!pending) sockets.set(socket, (pending = new Map()));
  const existing = pending.get(identity);
  if (existing) return existing as Promise<T>;
  if (pending.size >= 64) return Promise.reject(new Error('Media reupload capacity reached'));
  const task = Promise.resolve().then(operation);
  pending.set(identity, task);
  const release = () => {
    if (pending.get(identity) === task) pending.delete(identity);
  };
  void task.then(release, release);
  return task;
}

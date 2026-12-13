// Experimental features require an explicitly reviewed, exact installed candidate.
export const TARGET_NATIVE_BAILEYS_VERSION = '7.2.1';

type NativeLifecycle = {
  connect(): Promise<void>;
  destroy(error?: Error): Promise<void>;
  getStatus(): string;
};

export function nativeLifecycleConfig(
  flag: string | undefined,
  installedVersion: string,
): { autoConnect: false; reconnect: false } | undefined {
  if (flag !== 'true') return undefined;
  if (installedVersion !== TARGET_NATIVE_BAILEYS_VERSION)
    throw new Error(`Native socket lifecycle requires the pinned Baileys ${TARGET_NATIVE_BAILEYS_VERSION} candidate`);
  return { autoConnect: false, reconnect: false };
}

export function asNativeLifecycle(socket: unknown): NativeLifecycle | undefined {
  const value = socket as Partial<NativeLifecycle> | undefined;
  return value &&
    typeof value.connect === 'function' &&
    typeof value.destroy === 'function' &&
    typeof value.getStatus === 'function'
    ? (value as NativeLifecycle)
    : undefined;
}

export function canReuseNativeSocket(
  socket: unknown,
  optedIn: boolean,
  registered: boolean,
  activeRevision: number | undefined,
  revision: number,
): boolean {
  return (
    optedIn &&
    registered &&
    activeRevision !== undefined &&
    activeRevision === revision &&
    asNativeLifecycle(socket)?.getStatus() === 'closed'
  );
}

export type NativeReconnectContext = { statusCode?: number; initiatedBy: string; attempt: number; isLoggedIn: boolean };

/** Upstream owns scheduling; Evolution supplies only a bounded policy. */
export function createNativeReconnectPolicy(now = Date.now, random = Math.random) {
  let restartGraceUntil = 0;
  return (ctx: NativeReconnectContext): number | false => {
    if (ctx.initiatedBy === 'local' || ctx.attempt < 1 || ctx.attempt > 8) return false;
    const code = ctx.statusCode;
    if ([402, 403, 406, 411, 440, 500].includes(code ?? 0)) return false;
    if (code === 515) restartGraceUntil = now() + 30_000;
    if (code === 401 && !(ctx.isLoggedIn && now() <= restartGraceUntil)) return false;
    if (code === 408 && !ctx.isLoggedIn) return false;
    const ceiling = Math.min(30_000, 500 * 2 ** (ctx.attempt - 1));
    return Math.max(100, Math.floor(ceiling * (0.5 + 0.5 * random())));
  };
}

/** Serializes construction, not the long-running native connect promise. */
export class NativeConstructionGate<T> {
  private pending?: Promise<T>;
  run(construct: () => Promise<T>): Promise<T> {
    if (this.pending) return this.pending;
    const pending = Promise.resolve().then(construct);
    this.pending = pending;
    const clear = () => {
      if (this.pending === pending) this.pending = undefined;
    };
    pending.then(clear, clear);
    return pending;
  }
  async settle() {
    if (this.pending) await this.pending.catch(() => undefined);
  }
}

/** An explicit restart keeps the socket owner and its persisted authentication. */
export async function restartNativeSocket<T extends { disconnect(): Promise<void>; getStatus(): string }>(
  socket: T,
  stillOwned: () => boolean,
  start: (socket: T) => void,
): Promise<T> {
  if (!stillOwned() || socket.getStatus() === 'destroyed') throw new Error('Socket owner changed before restart');
  await socket.disconnect();
  if (!stillOwned() || socket.getStatus() === 'destroyed') throw new Error('Socket owner changed during restart');
  start(socket);
  return socket;
}

type StopOperation = 'refuse' | 'logout' | 'remove';

/** A stop owns the socket until its persistence work completes. */
export class NativeStopGate {
  private pending?: { operation: StopOperation; promise: Promise<void> };

  run(operation: StopOperation, stop: () => Promise<void>): Promise<void> {
    if (this.pending) {
      if (this.pending.operation === operation) return this.pending.promise;
      return Promise.reject(new Error('Another native stop operation is in progress'));
    }
    const promise = Promise.resolve().then(stop);
    this.pending = { operation, promise };
    const clear = () => {
      if (this.pending?.promise === promise) this.pending = undefined;
    };
    promise.then(clear, clear);
    return promise;
  }
}

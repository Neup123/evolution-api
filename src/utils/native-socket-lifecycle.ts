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
  if (installedVersion !== '7.2.0')
    throw new Error('Native socket lifecycle requires the reviewed Baileys 7.2.0 candidate');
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

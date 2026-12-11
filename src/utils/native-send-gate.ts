export const DELIVERY_UNKNOWN = 'delivery_unknown';
export class DeliveryUnknownError extends Error {
  readonly code = DELIVERY_UNKNOWN;
  constructor() {
    super('WhatsApp send deadline expired; delivery is unknown. Do not retry automatically.');
  }
}
export class SendBusyError extends Error {
  readonly code = 'concurrency_limit';
  constructor() {
    super('An earlier WhatsApp send is still in flight');
  }
}

/** Idle -> in flight -> settled; timeout reports uncertainty but does not release the native operation. */
export class NativeSendGate {
  private active?: Promise<unknown>;
  async run<T>(operation: () => Promise<T>, timeoutMs: number): Promise<T> {
    if (this.active) throw new SendBusyError();
    const pending = Promise.resolve().then(operation);
    this.active = pending;
    const release = () => {
      if (this.active === pending) this.active = undefined;
    };
    pending.then(release, release);
    let timer: ReturnType<typeof setTimeout>;
    try {
      return await Promise.race([
        pending,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new DeliveryUnknownError()), timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer!);
    }
  }
}

export function nativeMediaIdleTimeout(sendTimeoutMs: number): number {
  // Leave room for another host before the overall caller deadline.
  return Math.max(1, Math.min(20_000, Math.floor(sendTimeoutMs / 3)));
}

export function queryFailureCode(error: unknown): string | undefined {
  const status = (error as { output?: { statusCode?: number } })?.output?.statusCode;
  return status === 408 ? 'baileys_query_timeout' : status === 409 ? 'baileys_query_conflict' : undefined;
}

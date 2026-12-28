export const DELIVERY_UNKNOWN = 'delivery_unknown';
export class DeliveryUnknownError extends Error {
  readonly code = DELIVERY_UNKNOWN;
  constructor() {
    super('WhatsApp send deadline expired; delivery is unknown. Do not retry automatically.');
  }
}
export class MediaPreparationTimeoutError extends Error {
  readonly code = 'media_preparation_timeout';
  constructor() {
    super('Media preparation deadline expired before message dispatch. No message was sent.');
  }
}
export class PreTransportTimeoutError extends Error {
  readonly code = 'pre_transport_timeout';
  constructor() {
    super('Campaign eligibility check timed out before transport. No message was sent.');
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
  private lastSettledAt = 0;
  async run<T>(
    operation: () => Promise<T>,
    timeoutMs: number,
    minimumGapMs = 0,
    deadlineError: () => Error = () => new DeliveryUnknownError(),
    beforeOperation?: (signal: AbortSignal) => Promise<void>,
  ): Promise<T> {
    if (this.active) throw new SendBusyError();
    const gap = Math.min(300_000, Math.max(0, Number.isFinite(minimumGapMs) ? minimumGapMs : 0));
    const remaining = this.lastSettledAt ? Math.max(0, gap - (performance.now() - this.lastSettledAt)) : 0;
    // The lease covers the cooldown as well as native work. Start the deadline
    // only when the operation begins, so a cooldown cannot trigger a late send.
    const cooldown = remaining > 0 ? new Promise<void>((resolve) => setTimeout(resolve, remaining)) : Promise.resolve();
    let timer: ReturnType<typeof setTimeout>;
    let rejectDeadline!: (error: Error) => void;
    const deadline = new Promise<never>((_, reject) => {
      rejectDeadline = reject;
    });
    const pending = cooldown.then(async () => {
      if (beforeOperation) {
        let guardTimer: ReturnType<typeof setTimeout>;
        const controller = new AbortController();
        try {
          await Promise.race([
            beforeOperation(controller.signal),
            new Promise<never>((_, reject) => {
              guardTimer = setTimeout(() => {
                controller.abort();
                reject(new PreTransportTimeoutError());
              }, timeoutMs);
            }),
          ]);
        } finally {
          clearTimeout(guardTimer!);
        }
      }
      timer = setTimeout(() => rejectDeadline(deadlineError()), timeoutMs);
      return operation();
    });
    this.active = pending;
    const release = () => {
      if (this.active === pending) {
        this.lastSettledAt = performance.now();
        this.active = undefined;
      }
    };
    pending.then(release, release);
    try {
      return await Promise.race([pending, deadline]);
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

/** Explicit API transports that may carry a user-visible send. Internal protocol ACKs
 * and receipts must not wait behind a send that depends on those acknowledgements. */
const GATED_API_TRANSPORTS = new Set([
  'relayMessage',
  'sendRawMessage',
  'sendNode',
  'query',
  'newsletterReactMessage',
  'sendPeerDataOperationMessage',
]);

export function isGatedApiTransport(method: string): boolean {
  return GATED_API_TRANSPORTS.has(method);
}

import { Readable, Transform } from 'node:stream';

type Call = {
  id: string;
  peer: string;
  status: string;
  hangup(): Promise<void>;
  receiver: { subscribe(jid?: string): Readable };
  subscribe(player: unknown): { unsubscribe(): void };
  once(event: string, listener: () => void): unknown;
  off(event: string, listener: () => void): unknown;
};
type Offer = {
  id: string;
  isGroup: boolean;
  isVideo: boolean;
  accept(options?: { video: boolean }): Promise<Call>;
  reject(): Promise<void>;
};
type Manager = {
  ringing: ReadonlyMap<string, Offer>;
  active: ReadonlyMap<string, Call>;
  destroy(): Promise<void>;
  on(event: string, listener: (error: unknown) => void): unknown;
};
type Player = {
  play(resource: unknown): void;
  stop(): void;
  on(event: string, listener: (error: unknown) => void): unknown;
};
type Plugin = {
  createCallManager(socket: unknown): Manager;
  entersState(call: Call, status: unknown, timeout: AbortSignal): Promise<unknown>;
  CallStatus: { Active: string; Ended: string };
  createAudioPlayer(): Player;
  createAudioResource(source: Readable, options: unknown): unknown;
  StreamType: { Raw: unknown };
};

// s16le mono at 16 kHz. A playback is bounded by bytes and wall time.
export const MAX_VOICE_PLAYBACK_MS = 10 * 60_000;
export const MAX_VOICE_PLAYBACK_BYTES = (MAX_VOICE_PLAYBACK_MS / 1000) * 32_000;

/** Internal adapter: do not expose until instance authorization and native runtime have been verified. */
export class OptionalVoiceCalls {
  private manager?: Manager;
  private active?: Call;
  private busy = false;
  private disposed = false;
  private connectionGeneration = 0;
  private answerAbort?: AbortController;
  private destruction?: Promise<void>;
  private endListener?: () => void;
  private audioCleanup?: () => void;
  private receiver?: Readable;
  constructor(
    private readonly plugin: Plugin,
    private readonly socket: unknown,
    private readonly enabled: boolean,
    private readonly reportError: () => void,
  ) {}
  attach() {
    if (!this.enabled || this.disposed) throw new Error('Voice integration disabled');
    if (!this.manager) {
      this.manager = this.plugin.createCallManager(this.socket);
      this.manager.on('error', () => this.reportError());
    }
  }
  private release(call: Call) {
    if (this.active !== call) return;
    if (this.endListener) call.off(this.plugin.CallStatus.Ended, this.endListener);
    this.endListener = undefined;
    this.active = undefined;
    this.audioCleanup?.();
    this.audioCleanup = undefined;
    this.receiver?.destroy();
    this.receiver = undefined;
  }
  /** Transport close invalidates only this connection, not the native socket owner. */
  connectionLost() {
    this.connectionGeneration++;
    this.answerAbort?.abort(new Error('Voice connection closed'));
    if (this.active) this.release(this.active);
  }
  async answer(id: string) {
    if (!this.manager || this.disposed || this.busy || this.active || this.manager.active.size)
      throw new Error('Voice integration unavailable or busy');
    const offer = this.manager.ringing.get(id);
    if (!offer || offer.isGroup || offer.isVideo)
      throw new Error('Only explicit incoming direct audio calls supported');
    this.busy = true;
    const generation = this.connectionGeneration;
    const controller = new AbortController();
    this.answerAbort = controller;
    const stillCurrent = () => !this.disposed && generation === this.connectionGeneration;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let call: Call | undefined;
    try {
      call = await offer.accept({ video: false });
      if (!stillCurrent()) throw new Error('Socket disposed or connection closed');
      timer = setTimeout(() => controller.abort(new Error('Voice answer timed out')), 30_000);
      await this.plugin.entersState(call, this.plugin.CallStatus.Active, controller.signal);
      if (!stillCurrent() || call.status !== this.plugin.CallStatus.Active || !this.manager.active.has(call.id))
        throw new Error('Socket disposed, connection closed or call ended');
      this.active = call;
      const current = call;
      this.endListener = () => this.release(current);
      call.once(this.plugin.CallStatus.Ended, this.endListener);
      return { id: call.id, peer: call.peer };
    } catch (error) {
      await call?.hangup().catch(() => this.reportError());
      throw error;
    } finally {
      clearTimeout(timer);
      if (this.answerAbort === controller) this.answerAbort = undefined;
      this.busy = false;
    }
  }
  async reject(id: string) {
    if (!this.manager || this.disposed || this.busy) throw new Error('Voice integration unavailable or busy');
    const offer = this.manager.ringing.get(id);
    if (!offer) throw new Error('Unknown offer');
    this.busy = true;
    try {
      await offer.reject();
    } finally {
      this.busy = false;
    }
  }
  /** Accept only an explicitly supplied raw PCM stream, never a path or remote URL. */
  playPcm(id: string, source: Readable) {
    const call = this.requireCall(id);
    if (source.destroyed || source.readableEnded) throw new Error('Audio source is no longer readable');
    this.audioCleanup?.();
    const player = this.plugin.createAudioPlayer();
    let bytes = 0;
    const bounded = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        bytes += chunk.length;
        if (bytes > MAX_VOICE_PLAYBACK_BYTES) callback(new Error('Voice playback exceeds byte limit'));
        else callback(null, chunk);
      },
    });
    let subscription: { unsubscribe(): void } | undefined;
    let cleaned = false;
    let reported = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clearTimeout(timer);
      if (this.audioCleanup === cleanup) this.audioCleanup = undefined;
      source.unpipe(bounded);
      source.destroy();
      bounded.destroy();
      try {
        player.stop();
      } finally {
        subscription?.unsubscribe();
      }
    };
    const failed = () => {
      if (reported) return;
      reported = true;
      cleanup();
      this.reportError();
    };
    source.on('error', failed);
    bounded.on('error', failed);
    player.on('error', failed);
    player.on('idle', cleanup);
    this.audioCleanup = cleanup;
    const timer = setTimeout(failed, MAX_VOICE_PLAYBACK_MS);
    timer.unref();
    try {
      subscription = call.subscribe(player);
      player.play(this.plugin.createAudioResource(bounded, { inputType: this.plugin.StreamType.Raw }));
      source.pipe(bounded);
    } catch (error) {
      cleanup();
      throw error;
    }
  }
  receivePcm(id: string, consent: boolean) {
    if (consent !== true) throw new Error('Explicit media consent required');
    const call = this.requireCall(id);
    if (this.receiver && !this.receiver.destroyed) throw new Error('An audio receiver is already attached');
    const stream = call.receiver.subscribe();
    this.receiver = stream;
    stream.once('close', () => {
      if (this.receiver === stream) this.receiver = undefined;
    });
    return stream;
  }
  private requireCall(id: string) {
    if (
      this.disposed ||
      this.busy ||
      this.active?.id !== id ||
      this.active.status !== this.plugin.CallStatus.Active ||
      !this.manager?.active.has(id)
    )
      throw new Error('Unknown or ended call');
    return this.active;
  }
  async hangup(id: string) {
    const call = this.requireCall(id);
    this.busy = true;
    try {
      this.audioCleanup?.();
      this.receiver?.destroy();
      await call.hangup();
      this.release(call);
    } finally {
      this.busy = false;
    }
  }
  destroy() {
    if (this.destruction) return this.destruction;
    this.disposed = true;
    this.connectionLost();
    const manager = this.manager;
    this.manager = undefined;
    this.destruction = Promise.resolve().then(async () => manager?.destroy());
    return this.destruction;
  }
}

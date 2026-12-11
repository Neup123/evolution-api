import type { Readable } from 'node:stream';

type Call = {
  id: string;
  peer: string;
  hangup(): Promise<void>;
  receiver: { subscribe(jid: string): Readable };
  subscribe(player: unknown): { unsubscribe(): void };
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
type Plugin = {
  createCallManager(socket: unknown): Manager;
  entersState(call: Call, status: unknown, timeout: number): Promise<unknown>;
  CallStatus: { Active: unknown };
  createAudioPlayer(): { play(resource: unknown): void; stop(): void };
  createAudioResource(source: Readable, options: unknown): unknown;
  StreamType: { Raw: unknown };
};

/** Internal adapter: do not expose until instance authorization and native runtime have been verified. */
export class OptionalVoiceCalls {
  private manager?: Manager;
  private active?: Call;
  private busy = false;
  private disposed = false;
  private audioCleanup?: () => void;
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
  async answer(id: string) {
    if (!this.manager || this.disposed || this.busy || this.active || this.manager.active.size)
      throw new Error('Voice integration unavailable or busy');
    const offer = this.manager.ringing.get(id);
    if (!offer || offer.isGroup || offer.isVideo)
      throw new Error('Only explicit incoming direct audio calls supported');
    this.busy = true;
    let call: Call | undefined;
    try {
      call = await offer.accept({ video: false });
      if (this.disposed) throw new Error('Socket disposed');
      await this.plugin.entersState(call, this.plugin.CallStatus.Active, 30000);
      if (this.disposed) throw new Error('Socket disposed');
      this.active = call;
      return { id: call.id, peer: call.peer };
    } catch (error) {
      await call?.hangup().catch(() => undefined);
      throw error;
    } finally {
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
  /** Caller must supply a bounded raw PCM stream, never a path or remote URL. */
  playPcm(id: string, source: Readable) {
    const call = this.requireCall(id);
    this.audioCleanup?.();
    const player = this.plugin.createAudioPlayer();
    const subscription = call.subscribe(player);
    this.audioCleanup = () => {
      player.stop();
      subscription.unsubscribe();
      source.destroy();
    };
    try {
      player.play(this.plugin.createAudioResource(source, { inputType: this.plugin.StreamType.Raw }));
    } catch (error) {
      this.audioCleanup();
      this.audioCleanup = undefined;
      throw error;
    }
  }
  receivePcm(id: string, consent: boolean) {
    if (consent !== true) throw new Error('Explicit media consent required');
    const call = this.requireCall(id);
    return call.receiver.subscribe(call.peer);
  }
  private requireCall(id: string) {
    if (this.disposed || this.active?.id !== id || !this.manager?.active.has(id))
      throw new Error('Unknown or ended call');
    return this.active;
  }
  async hangup(id: string) {
    const call = this.requireCall(id);
    this.audioCleanup?.();
    this.audioCleanup = undefined;
    try {
      await call.hangup();
    } finally {
      this.active = undefined;
    }
  }
  async destroy() {
    this.disposed = true;
    this.audioCleanup?.();
    this.audioCleanup = undefined;
    this.active = undefined;
    const manager = this.manager;
    this.manager = undefined;
    await manager?.destroy();
  }
}

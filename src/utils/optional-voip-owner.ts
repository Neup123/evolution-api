import { TARGET_NATIVE_BAILEYS_VERSION } from './native-socket-lifecycle';
import type { OptionalVoiceCalls } from './optional-voip';

export type VoiceSocket = {
  getStatus(): string;
  registerConnectionEndHandler(handler: () => void): void;
  registerSocketEndHandler(handler: () => Promise<void>): void;
};

export type VoiceSocketPolicy = {
  enabled: boolean;
  installedBaileysVersion: string;
  nativeLifecycle: boolean;
  legacyCallOwner: boolean;
};

type Entry = {
  socket: VoiceSocket;
  adapter: OptionalVoiceCalls;
  phase: 'attached' | 'disposing';
  disposal?: Promise<void>;
};

/** One internal manager per instance, on the same socket as messaging. */
export class OptionalVoiceSocketOwner {
  private entry?: Entry;
  private readonly retired = new WeakSet<VoiceSocket>();

  constructor(private readonly makeAdapter: (socket: VoiceSocket) => OptionalVoiceCalls) {}

  attach(socket: VoiceSocket, policy: VoiceSocketPolicy): void {
    if (
      !policy.enabled ||
      !policy.nativeLifecycle ||
      policy.legacyCallOwner ||
      policy.installedBaileysVersion !== TARGET_NATIVE_BAILEYS_VERSION
    )
      throw new Error(
        `Native voice requires explicit opt-in and exclusive Baileys ${TARGET_NATIVE_BAILEYS_VERSION} socket ownership`,
      );
    if (this.retired.has(socket) || socket.getStatus() === 'destroyed') throw new Error('Voice socket already retired');
    if (this.entry) {
      if (this.entry.socket === socket && this.entry.phase === 'attached') return;
      throw new Error('Existing voice socket must finish disposal before replacement');
    }
    const adapter = this.makeAdapter(socket);
    const entry: Entry = { socket, adapter, phase: 'attached' };
    this.entry = entry;
    try {
      socket.registerConnectionEndHandler(() => {
        if (this.entry === entry && entry.phase === 'attached') adapter.connectionLost();
      });
      socket.registerSocketEndHandler(() => this.dispose(socket));
      adapter.attach();
    } catch (error) {
      // A partially installed hook must not allow a second stanza owner.
      void this.dispose(socket).catch(() => undefined);
      throw error;
    }
  }

  get(socket: VoiceSocket): OptionalVoiceCalls {
    const entry = this.entry;
    if (!entry || entry.socket !== socket || entry.phase !== 'attached' || socket.getStatus() !== 'open')
      throw new Error('Voice socket unavailable');
    return entry.adapter;
  }

  dispose(socket: VoiceSocket): Promise<void> {
    const entry = this.entry;
    if (!entry || entry.socket !== socket) return Promise.resolve();
    if (entry.disposal) return entry.disposal;
    entry.phase = 'disposing';
    this.retired.add(socket);
    entry.disposal = Promise.resolve()
      .then(() => entry.adapter.destroy())
      .then(() => {
        if (this.entry === entry) this.entry = undefined;
      });
    // Retain a rejected disposal and block replacement when cleanup is unproven.
    return entry.disposal;
  }
}

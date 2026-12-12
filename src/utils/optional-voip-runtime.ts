import { OptionalVoiceCalls } from './optional-voip';
import { OptionalVoiceSocketOwner } from './optional-voip-owner';

type Plugin = ConstructorParameters<typeof OptionalVoiceCalls>[0];

export function nativeVoiceRequested(
  instanceName: string,
  env: Pick<NodeJS.ProcessEnv, string> = process.env,
): boolean {
  return (
    env.EVOLUTION_NATIVE_VOIP === 'true' &&
    !!instanceName &&
    env.EVOLUTION_NATIVE_VOIP_INSTANCES?.split(',').some((name) => name.trim() === instanceName) === true
  );
}

export function assertNativeVoicePolicy(settings: { rejectCall?: boolean; msgCall?: string; wavoipToken?: string }) {
  if (settings.rejectCall || settings.msgCall?.trim() || settings.wavoipToken?.trim())
    throw new Error('Native voice cannot share call ownership with legacy rejection, auto-reply or WA VoIP');
}

/** Optional packages are loaded only for explicitly selected instances. Never silently downgrade. */
export async function loadNativeVoiceOwner(reportError: () => void): Promise<OptionalVoiceSocketOwner> {
  const voicePackage = 'baileys-voip';
  const relayPackage = 'node-datachannel';
  const [voice, relay] = await Promise.all([import(voicePackage), import(relayPackage)]);
  if (
    typeof voice.createCallManager !== 'function' ||
    typeof voice.entersState !== 'function' ||
    typeof voice.createAudioPlayer !== 'function' ||
    typeof voice.createAudioResource !== 'function' ||
    typeof relay.PeerConnection !== 'function'
  )
    throw new Error('Native voice runtime unavailable');
  return new OptionalVoiceSocketOwner((socket) => new OptionalVoiceCalls(voice as Plugin, socket, true, reportError));
}

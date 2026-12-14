import { MAX_VOICE_PLAYBACK_BYTES } from './optional-voip';

export const MAX_VOICE_BASE64_LENGTH = Math.ceil(MAX_VOICE_PLAYBACK_BYTES / 3) * 4;
export const NATIVE_VOICE_ACTIONS = ['offers', 'answer', 'reject', 'hangup', 'playPcm'] as const;
export type NativeVoiceAction = (typeof NATIVE_VOICE_ACTIONS)[number];

export function voiceCallId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9._:-]{1,128}$/.test(value)) throw new Error('Valid call id required');
  return value;
}

export function voicePcm(value: unknown, consent: unknown): Buffer {
  if (consent !== true) throw new Error('Explicit media consent required');
  if (typeof value !== 'string' || !value.length || value.length > MAX_VOICE_BASE64_LENGTH || value.length % 4)
    throw new Error('Bounded canonical PCM base64 required');
  const bytes = Buffer.from(value, 'base64');
  if (
    !bytes.length ||
    bytes.length > MAX_VOICE_PLAYBACK_BYTES ||
    bytes.length % 2 ||
    bytes.toString('base64') !== value
  )
    throw new Error('Bounded canonical s16le PCM base64 required');
  return bytes;
}

export function voiceCommand(data: {
  action?: unknown;
  id?: unknown;
  confirm?: unknown;
  consent?: unknown;
  pcmBase64?: unknown;
}) {
  if (data.action === 'offers') return { action: 'offers' as const };
  if (data.confirm !== true) throw new Error('Explicit call operation confirmation required');
  const id = voiceCallId(data.id);
  switch (data.action) {
    case 'answer':
    case 'reject':
    case 'hangup':
      return { action: data.action, id } as const;
    case 'playPcm':
      return { action: 'playPcm' as const, id, pcm: voicePcm(data.pcmBase64, data.consent) };
    default:
      throw new Error('Unsupported native voice operation');
  }
}

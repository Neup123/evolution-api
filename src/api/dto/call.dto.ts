import type { NativeVoiceAction } from '@utils/native-voice-command';

export class Metadata {
  number: string;
}

export class OfferCallDto extends Metadata {
  isVideo?: boolean;
  callDuration?: number;
}

export class NativeVoiceCommandDto {
  declare action: NativeVoiceAction;
  declare id?: string;
  declare confirm?: boolean;
  declare consent?: boolean;
  declare pcmBase64?: string;
}

export class NativeVoiceReceiveDto {
  declare id: string;
  declare consent: boolean;
}

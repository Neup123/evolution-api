import { MAX_VOICE_BASE64_LENGTH, NATIVE_VOICE_ACTIONS } from '@utils/native-voice-command';
import { JSONSchema7 } from 'json-schema';

const callId: JSONSchema7 = { type: 'string', pattern: '^[a-zA-Z0-9._:-]{1,128}$' };
export const nativeVoiceCommandSchema: JSONSchema7 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    action: { type: 'string', enum: [...NATIVE_VOICE_ACTIONS] },
    id: callId,
    confirm: { type: 'boolean' },
    consent: { type: 'boolean' },
    pcmBase64: { type: 'string', maxLength: MAX_VOICE_BASE64_LENGTH },
  },
  required: ['action'],
};

export const nativeVoiceReceiveSchema: JSONSchema7 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: callId,
    consent: { type: 'boolean', enum: [true] },
  },
  required: ['id', 'consent'],
};

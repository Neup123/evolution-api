import { GIF_ATTRIBUTIONS } from '@utils/media-gif-options';
import { JSONSchema7, JSONSchema7Definition } from 'json-schema';
import { v4 } from 'uuid';

import { TYPED_EVENT_DATE_PATTERN, TYPED_ORDINARY_RECIPIENT_PATTERN } from '../utils/typed-poll-event';
import { MAX_TYPING_DURATION_MS } from '../utils/typing-duration';
import evidenceSchemas from './baileys-evidence.schema.json';

const isNotEmpty = (...propertyNames: string[]): JSONSchema7 => {
  const properties = {};
  propertyNames.forEach(
    (property) =>
      (properties[property] = {
        minLength: 1,
        description: `The "${property}" cannot be empty`,
      }),
  );
  return {
    if: {
      propertyNames: {
        enum: [...propertyNames],
      },
    },
    then: { properties },
  };
};

const numberDefinition: JSONSchema7Definition = {
  type: 'string',
  pattern: '^(?!@[^@\\s]+$).+',
  description:
    'Use a phone number or full WhatsApp JID. A raw @username must first be resolved to an authoritative @lid JID.',
};

export const templateMessageSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    number: { ...numberDefinition },
    settingsTemplateId: { type: 'string', minLength: 1 },
    name: { type: 'string' },
    language: { type: 'string' },
    components: { type: 'array' },
    webhookUrl: { type: 'string' },
  },
  required: ['name', 'language'],
};

const quotedOptionsSchema: JSONSchema7 = {
  properties: {
    key: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        remoteJid: { type: 'string' },
        remoteJidAlt: { type: 'string' },
        participant: { type: 'string' },
        participantAlt: { type: 'string' },
        addressingMode: { type: 'string', enum: ['lid', 'pn'] },
        fromMe: { type: 'boolean', enum: [true, false] },
      },
      required: ['id'],
      ...isNotEmpty('id'),
    },
    message: { type: 'object' },
  },
};

export const offerCallSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    number: { ...numberDefinition },
    settingsTemplateId: { type: 'string', minLength: 1 },
    isVideo: { type: 'boolean', enum: [true, false] },
    callDuration: { type: 'integer', minimum: 1, maximum: 15 },
  },
  required: ['number', 'callDuration'],
};

export const textMessageSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    number: { ...numberDefinition },
    settingsTemplateId: { type: 'string', minLength: 1 },
    text: { type: 'string' },
    linkPreview: { type: 'boolean' },
    delay: {
      type: 'integer',
      minimum: 0,
      maximum: MAX_TYPING_DURATION_MS,
      description: 'Enter a value in milliseconds',
    },
    quoted: { ...quotedOptionsSchema },
    everyOne: { type: 'boolean', enum: [true, false] },
    mentioned: {
      type: 'array',
      minItems: 1,
      uniqueItems: true,
      items: {
        type: 'string',
        pattern: '^\\d+',
        description: '"mentioned" must be an array of numeric strings',
      },
    },
  },
  required: ['number', 'text'],
};

const linkedMessageIdSchema: JSONSchema7 = { type: 'string', minLength: 1, maxLength: 100, pattern: '^\\S+$' };
const linkedParentKeySchema: JSONSchema7 = {
  type: 'object',
  properties: {
    id: { type: 'string', minLength: 1, maxLength: 100 },
    remoteJid: { type: 'string', minLength: 1 },
    fromMe: { type: 'boolean', enum: [true] },
    participant: { type: 'string' },
  },
  required: ['id', 'remoteJid', 'fromMe'],
};

export const mediaMessageSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    number: { ...numberDefinition },
    settingsTemplateId: { type: 'string', minLength: 1 },
    messageId: linkedMessageIdSchema,
    association: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['MEDIA_ALBUM', 'MEDIA_POLL', 'HD_IMAGE_DUAL_UPLOAD', 'HD_VIDEO_DUAL_UPLOAD'] },
        parent: linkedParentKeySchema,
      },
      required: ['type', 'parent'],
    },
    albumParentKey: linkedParentKeySchema,
    album: {
      type: 'object',
      properties: {
        expectedImageCount: { type: 'integer', minimum: 0, maximum: 10 },
        expectedVideoCount: { type: 'integer', minimum: 0, maximum: 10 },
      },
    },
    mediatype: { type: 'string', enum: ['image', 'document', 'video', 'audio'] },
    mimetype: { type: 'string' },
    media: { type: 'string' },
    fileName: { type: 'string' },
    caption: { type: 'string' },
    gifPlayback: {
      description: 'Video only. Set true for looping GIF playback of a compatible video.',
      oneOf: [{ type: 'boolean' }, { type: 'string', enum: ['true', 'false'] }],
    },
    gifAttribution: {
      description: 'Video only. WhatsApp GIF attribution: 0 (none), 1 (GIPHY), 2 (TENOR).',
      oneOf: [
        { type: 'integer', enum: [...GIF_ATTRIBUTIONS] },
        { type: 'string', enum: GIF_ATTRIBUTIONS.map(String) },
      ],
    },
    delay: {
      type: 'integer',
      minimum: 0,
      maximum: MAX_TYPING_DURATION_MS,
      description: 'Enter a value in milliseconds',
    },
    quoted: { ...quotedOptionsSchema },
    everyOne: { type: 'boolean', enum: [true, false] },
    mentioned: {
      type: 'array',
      minItems: 1,
      uniqueItems: true,
      items: {
        type: 'string',
        pattern: '^\\d+',
        description: '"mentioned" must be an array of numeric strings',
      },
    },
  },
  required: ['number'],
  anyOf: [{ required: ['mediatype'] }, { required: ['album', 'messageId'] }],
};

export const ptvMessageSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    number: { ...numberDefinition },
    settingsTemplateId: { type: 'string', minLength: 1 },
    video: { type: 'string' },
    delay: {
      type: 'integer',
      minimum: 0,
      maximum: MAX_TYPING_DURATION_MS,
      description: 'Enter a value in milliseconds',
    },
    quoted: { ...quotedOptionsSchema },
    everyOne: { type: 'boolean', enum: [true, false] },
    mentioned: {
      type: 'array',
      minItems: 1,
      uniqueItems: true,
      items: {
        type: 'string',
        pattern: '^\\d+',
        description: '"mentioned" must be an array of numeric strings',
      },
    },
  },
  required: ['number'],
};

export const audioMessageSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    number: { ...numberDefinition },
    settingsTemplateId: { type: 'string', minLength: 1 },
    audio: { type: 'string' },
    delay: {
      type: 'integer',
      minimum: 0,
      maximum: MAX_TYPING_DURATION_MS,
      description: 'Enter a value in milliseconds',
    },
    quoted: { ...quotedOptionsSchema },
    everyOne: { type: 'boolean', enum: [true, false] },
    mentioned: {
      type: 'array',
      minItems: 1,
      uniqueItems: true,
      items: {
        type: 'string',
        pattern: '^\\d+',
        description: '"mentioned" must be an array of numeric strings',
      },
    },
  },
  required: ['number'],
};

export const statusMessageSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    type: { type: 'string', enum: ['text', 'image', 'audio', 'video'] },
    content: { type: 'string' },
    caption: { type: 'string' },
    backgroundColor: { type: 'string' },
    font: { type: 'integer', minimum: 0, maximum: 5 },
    statusJidList: {
      type: 'array',
      minItems: 1,
      uniqueItems: true,
      items: {
        type: 'string',
        pattern: '^\\d+',
        description: '"statusJidList" must be an array of numeric strings',
      },
    },
    allContacts: { type: 'boolean', enum: [true, false] },
  },
  required: ['type'],
};

export const stickerMessageSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    number: { ...numberDefinition },
    settingsTemplateId: { type: 'string', minLength: 1 },
    sticker: { type: 'string' },
    delay: {
      type: 'integer',
      minimum: 0,
      maximum: MAX_TYPING_DURATION_MS,
      description: 'Enter a value in milliseconds',
    },
    quoted: { ...quotedOptionsSchema },
    everyOne: { type: 'boolean', enum: [true, false] },
    mentioned: {
      type: 'array',
      minItems: 1,
      uniqueItems: true,
      items: {
        type: 'string',
        pattern: '^\\d+',
        description: '"mentioned" must be an array of numeric strings',
      },
    },
  },
  required: ['number'],
};

/** Stored incoming message target; distinct from sending a geographic pin. */
export const requestLocationMessageSchema = evidenceSchemas.storedLocationRequest as JSONSchema7;

export const locationMessageSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    number: { ...numberDefinition },
    settingsTemplateId: { type: 'string', minLength: 1 },
    latitude: { type: 'number' },
    longitude: { type: 'number' },
    name: { type: 'string' },
    address: { type: 'string' },
    delay: {
      type: 'integer',
      minimum: 0,
      maximum: MAX_TYPING_DURATION_MS,
      description: 'Enter a value in milliseconds',
    },
    quoted: { ...quotedOptionsSchema },
    everyOne: { type: 'boolean', enum: [true, false] },
    mentioned: {
      type: 'array',
      minItems: 1,
      uniqueItems: true,
      items: {
        type: 'string',
        pattern: '^\\d+',
        description: '"mentioned" must be an array of numeric strings',
      },
    },
  },
  required: ['number', 'latitude', 'longitude', 'name', 'address'],
};

export const contactMessageSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    number: { ...numberDefinition },
    settingsTemplateId: { type: 'string', minLength: 1 },
    contact: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          fullName: { type: 'string' },
          wuid: {
            type: 'string',
            minLength: 10,
            pattern: '\\d+',
            description: '"wuid" must be a numeric string',
          },
          phoneNumber: { type: 'string', minLength: 10 },
          organization: { type: 'string' },
          email: { type: 'string' },
          url: { type: 'string' },
        },
        required: ['fullName', 'phoneNumber'],
        ...isNotEmpty('fullName'),
      },
      minItems: 1,
      uniqueItems: true,
    },
  },
  required: ['number', 'contact'],
};

export const reactionMessageSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    key: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        remoteJid: { type: 'string' },
        remoteJidAlt: { type: 'string' },
        participant: { type: 'string' },
        participantAlt: { type: 'string' },
        addressingMode: { type: 'string', enum: ['lid', 'pn'] },
        fromMe: { type: 'boolean', enum: [true, false] },
      },
      required: ['id', 'remoteJid', 'fromMe'],
      ...isNotEmpty('id', 'remoteJid'),
    },
    reaction: { type: 'string' },
  },
  required: ['key', 'reaction'],
};

export const pollMessageSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    number: { ...numberDefinition },
    settingsTemplateId: { type: 'string', minLength: 1 },
    name: {
      type: 'string',
      minLength: 1,
      maxLength: 255,
      description: 'Nonblank poll question, at most 255 characters',
    },
    messageId: linkedMessageIdSchema,
    contentType: { type: 'string', enum: ['TEXT', 'IMAGE'] },
    optionImageHashes: {
      type: 'array',
      minItems: 2,
      maxItems: 10,
      items: { type: 'string', pattern: '^[A-Za-z0-9+/]{43}=$' },
    },
    selectableCount: {
      type: 'integer',
      minimum: 0,
      maximum: 10,
      description: '0 (any number) through the exact option count; a quiz requires 1',
    },
    allowAddOption: {
      type: 'boolean',
      description:
        'Explicit true enables a text-only poll in an exact ordinary PN/group JID. Omitted or false preserves legacy behavior; incompatible with quiz or image poll.',
    },
    correctAnswer: {
      type: 'string',
      minLength: 1,
      maxLength: 100,
      description:
        'Exact option for a text-only channel quiz (full @newsletter JID, selectableCount 1, no add-option). Existing default-off channel permission and safety checks apply.',
    },
    values: {
      type: 'array',
      minItems: 2,
      maxItems: 10,
      uniqueItems: true,
      items: {
        type: 'string',
        minLength: 1,
        maxLength: 100,
      },
    },
    delay: {
      type: 'integer',
      minimum: 0,
      maximum: MAX_TYPING_DURATION_MS,
      description: 'Enter a value in milliseconds',
    },
    quoted: { ...quotedOptionsSchema },
    everyOne: { type: 'boolean', enum: [true, false] },
    mentioned: {
      type: 'array',
      minItems: 1,
      uniqueItems: true,
      items: {
        type: 'string',
        pattern: '^\\d+',
        description: '"mentioned" must be an array of numeric strings',
      },
    },
  },
  required: ['number', 'name', 'selectableCount', 'values'],
};

export const typedPollMessageSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  additionalProperties: false,
  properties: {
    number: {
      type: 'string',
      maxLength: 100,
      pattern: TYPED_ORDINARY_RECIPIENT_PATTERN,
      not: { pattern: '\\s' },
      description: 'Exact ordinary PN/group JID; no unresolved number, LID, newsletter or status target',
    },
    name: {
      type: 'string',
      minLength: 1,
      maxLength: 255,
      description: 'Nonblank poll question, at most 255 characters',
    },
    selectableCount: {
      type: 'integer',
      minimum: 0,
      maximum: 10,
      description: '0 (any number) through the exact option count',
    },
    values: {
      type: 'array',
      minItems: 2,
      maxItems: 10,
      uniqueItems: true,
      items: {
        type: 'string',
        minLength: 1,
        maxLength: 100,
      },
      description: '2 to 10 distinct nonblank exact option labels',
    },
    allowAddOption: {
      type: 'boolean',
      default: false,
      description:
        'Explicit true enables native add-option on a checked text poll; omitted or false creates a standard checked poll.',
    },
    delay: {
      type: 'integer',
      minimum: 0,
      maximum: MAX_TYPING_DURATION_MS,
      description: 'Enter a value in milliseconds',
    },
    settingsTemplateId: { type: 'string', minLength: 1, maxLength: 128 },
  },
  required: ['number', 'name', 'selectableCount', 'values'],
};

export const eventMessageSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  additionalProperties: false,
  properties: {
    number: {
      type: 'string',
      maxLength: 100,
      pattern: TYPED_ORDINARY_RECIPIENT_PATTERN,
      description: 'Exact ordinary PN/group JID; no LID, unresolved number, newsletter or status target',
    },
    name: { type: 'string', minLength: 1, maxLength: 100, description: 'Nonblank event name, at most 100 characters' },
    startDate: {
      type: 'string',
      format: 'date-time',
      pattern: TYPED_EVENT_DATE_PATTERN,
      description: 'Real RFC3339 date with explicit Z or numeric offset, whole-second instant; no unknown offset',
    },
    endDate: {
      type: 'string',
      format: 'date-time',
      pattern: TYPED_EVENT_DATE_PATTERN,
      description: 'Real RFC3339 whole-second instant at or after startDate',
    },
    description: { type: 'string', maxLength: 2048 },
    extraGuestsAllowed: { type: 'boolean' },
    reminderOffsetSec: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    delay: {
      type: 'integer',
      minimum: 0,
      maximum: MAX_TYPING_DURATION_MS,
      description: 'Enter a value in milliseconds',
    },
    settingsTemplateId: { type: 'string', minLength: 1, maxLength: 128 },
  },
  required: ['number', 'name', 'startDate'],
};

export const listMessageSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    number: { ...numberDefinition },
    settingsTemplateId: { type: 'string', minLength: 1 },
    title: { type: 'string' },
    description: { type: 'string' },
    footerText: { type: 'string' },
    buttonText: { type: 'string' },
    sections: {
      type: 'array',
      minItems: 1,
      uniqueItems: true,
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          rows: {
            type: 'array',
            minItems: 1,
            uniqueItems: true,
            items: {
              type: 'object',
              properties: {
                title: { type: 'string' },
                description: { type: 'string' },
                rowId: { type: 'string' },
              },
              required: ['title', 'rowId'],
              ...isNotEmpty('title', 'description', 'rowId'),
            },
          },
        },
        required: ['title', 'rows'],
        ...isNotEmpty('title'),
      },
    },
    delay: {
      type: 'integer',
      minimum: 0,
      maximum: MAX_TYPING_DURATION_MS,
      description: 'Enter a value in milliseconds',
    },
    quoted: { ...quotedOptionsSchema },
    everyOne: { type: 'boolean', enum: [true, false] },
    mentioned: {
      type: 'array',
      minItems: 1,
      uniqueItems: true,
      items: {
        type: 'string',
        pattern: '^\\d+',
        description: '"mentioned" must be an array of numeric strings',
      },
    },
  },
  required: ['number', 'title', 'footerText', 'buttonText', 'sections'],
};

export const buttonsMessageSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    number: { ...numberDefinition },
    settingsTemplateId: { type: 'string', minLength: 1 },
    thumbnailUrl: { type: 'string' },
    title: { type: 'string' },
    description: { type: 'string' },
    footer: { type: 'string' },
    buttons: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          type: {
            type: 'string',
            enum: ['reply', 'copy', 'url', 'call', 'pix'],
          },
          displayText: { type: 'string' },
          id: { type: 'string' },
          url: { type: 'string' },
          phoneNumber: { type: 'string' },
          currency: { type: 'string' },
          name: { type: 'string' },
          keyType: { type: 'string', enum: ['phone', 'email', 'cpf', 'cnpj', 'random'] },
          key: { type: 'string' },
        },
        required: ['type'],
        ...isNotEmpty('id', 'url', 'phoneNumber'),
      },
    },
    delay: {
      type: 'integer',
      minimum: 0,
      maximum: MAX_TYPING_DURATION_MS,
      description: 'Enter a value in milliseconds',
    },
    quoted: { ...quotedOptionsSchema },
    everyOne: { type: 'boolean', enum: [true, false] },
    mentioned: {
      type: 'array',
      minItems: 1,
      uniqueItems: true,
      items: {
        type: 'string',
        pattern: '^\\d+',
        description: '"mentioned" must be an array of numeric strings',
      },
    },
  },
  required: ['number'],
};

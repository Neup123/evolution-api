import { JSONSchema7 } from 'json-schema';
import { v4 } from 'uuid';

import { WARMUP_START_PATTERN } from '../utils/outreach-warmup';
import { settingsSchema } from './settings.schema';

const templateSettings: JSONSchema7 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    campaigns: {
      type: 'object',
      additionalProperties: false,
      properties: {
        allowed: { type: 'boolean' },
        region: { type: 'string' },
        languages: { type: 'array', items: { type: 'string' } },
        dailyCap: { type: 'integer', minimum: 0 },
        optOutPausePercent: { type: 'number', exclusiveMinimum: 0, maximum: 100 },
        warmup: {
          type: 'object',
          additionalProperties: false,
          required: ['startedAt', 'dailyCaps'],
          properties: {
            startedAt: { type: 'string', pattern: WARMUP_START_PATTERN.source },
            dailyCaps: {
              type: 'array',
              minItems: 1,
              maxItems: 366,
              items: { type: 'integer', minimum: 0, maximum: 100000 },
            },
          },
        },
      },
      required: ['allowed', 'region', 'languages'],
    },
    localReadTtlSeconds: settingsSchema.properties.localReadTtlSeconds,
    localReadTtlOverrides: settingsSchema.properties.localReadTtlOverrides,
    automationSafety: settingsSchema.properties.automationSafety,
    mistakesGenerator: settingsSchema.properties.mistakesGenerator,
  },
};
export const settingsTemplateCreateSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  additionalProperties: false,
  properties: { name: { type: 'string', minLength: 1, maxLength: 255 }, settings: templateSettings },
  required: ['name', 'settings'],
};
export const settingsTemplateEditSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  additionalProperties: false,
  properties: {
    templateId: { type: 'string', minLength: 1 },
    name: { type: 'string', minLength: 1, maxLength: 255 },
    settings: templateSettings,
  },
  required: ['templateId'],
};
export const settingsTemplateDuplicateSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  additionalProperties: false,
  properties: { templateId: { type: 'string', minLength: 1 }, name: { type: 'string', minLength: 1, maxLength: 255 } },
  required: ['templateId', 'name'],
};
export const settingsTemplateDeleteSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  additionalProperties: false,
  properties: { templateId: { type: 'string', minLength: 1 } },
  required: ['templateId'],
};
export const settingsTemplateAssignSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  additionalProperties: false,
  properties: {
    templateId: { type: 'string', minLength: 1 },
    scope: { type: 'string', enum: ['instance', 'group', 'contact'] },
    target: { type: 'string', minLength: 3, maxLength: 255 },
  },
  required: ['templateId', 'scope'],
};
export const settingsTemplateUnassignSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  additionalProperties: false,
  properties: {
    scope: { type: 'string', enum: ['instance', 'group', 'contact'] },
    target: { type: 'string', minLength: 3, maxLength: 255 },
  },
  required: ['scope'],
};

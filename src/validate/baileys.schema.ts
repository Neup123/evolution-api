import {
  BaileysConnectionEvidence,
  BaileysGroupMetadataBatchDto,
  BaileysGroupMetadataBatchResponse,
  BaileysMarkPlayedDto,
  BaileysMessageEvidence,
  BaileysReadStoredMessagesDto,
  BaileysStoredInteractiveResult,
  BaileysStoredMessageReadDto,
} from '@api/dto/baileys.dto';
import { BadRequestException, InternalServerErrorException } from '@exceptions';
import { JSONSchema7 } from 'json-schema';
import { validate } from 'jsonschema';
import { v4 } from 'uuid';

import evidenceSchemas from './baileys-evidence.schema.json';

export const baileysInvokeSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    args: {
      type: 'array',
      description: 'Ordered arguments passed to the Baileys socket method',
      items: {},
    },
  },
  additionalProperties: false,
};

export const baileysStoredMessageReadSchema = evidenceSchemas.storedMessageRead as JSONSchema7;
export const baileysReadStoredMessagesSchema = evidenceSchemas.readStoredMessages as JSONSchema7;
export const baileysStoredInteractiveResultSchema = evidenceSchemas.interactiveResult as JSONSchema7;
export const baileysMessageEvidenceSchema = evidenceSchemas.messageEvidence as JSONSchema7;
export const baileysConnectionEvidenceSchema = evidenceSchemas.connectionEvidence as JSONSchema7;
export const baileysGroupMetadataBatchRequestSchema = evidenceSchemas.groupMetadataBatchRequest as JSONSchema7;
export const baileysGroupMetadataBatchResponseSchema = evidenceSchemas.groupMetadataBatchResponse as JSONSchema7;

// Snapshot only ordinary JSON data. Do not let an accessor, inherited property,
// toJSON hook, unexpected raw payload or oversized nested structure reach the response.
function copyBoundedJson(value: unknown, depth = 0): unknown {
  if (depth > 8) throw new Error('Invalid bounded JSON');
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (!value || typeof value !== 'object') throw new Error('Invalid bounded JSON');

  if (Array.isArray(value)) {
    if (
      Object.getPrototypeOf(value) !== Array.prototype ||
      value.length > 100 ||
      Reflect.ownKeys(value).length !== value.length + 1
    )
      throw new Error('Invalid bounded array');
    return Array.from({ length: value.length }, (_, index) => {
      const field = Object.getOwnPropertyDescriptor(value, String(index));
      if (!field?.enumerable || !('value' in field)) throw new Error('Invalid bounded array');
      return copyBoundedJson(field.value, depth + 1);
    });
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) throw new Error('Invalid bounded object');
  const keys = Reflect.ownKeys(value);
  if (keys.length > 16) throw new Error('Invalid bounded object');
  return Object.fromEntries(
    keys.map((key) => {
      if (typeof key !== 'string' || Object.prototype.hasOwnProperty.call(Object.prototype, key))
        throw new Error('Invalid bounded object');
      const field = Object.getOwnPropertyDescriptor(value, key);
      if (!field?.enumerable || !('value' in field)) throw new Error('Invalid bounded object');
      return [key, copyBoundedJson(field.value, depth + 1)];
    }),
  );
}

function checkedJson(value: unknown, schema: JSONSchema7): unknown {
  try {
    const snapshot = copyBoundedJson(value);
    return validate(snapshot, schema).valid ? snapshot : undefined;
  } catch {
    return undefined;
  }
}

export function parseBaileysStoredMessageRead(value: unknown): BaileysStoredMessageReadDto {
  const result = checkedJson(value, baileysStoredMessageReadSchema) as BaileysStoredMessageReadDto | undefined;
  if (!result) throw new BadRequestException('Supply only a valid archived messageId.');
  return result;
}

export function parseBaileysMarkPlayed(value: unknown): BaileysMarkPlayedDto {
  const result = checkedJson(value, baileysStoredMessageReadSchema) as BaileysMarkPlayedDto | undefined;
  if (!result) throw new BadRequestException({ code: 'baileys_receipt_invalid_request', retryable: false });
  return result;
}

export function parseBaileysReadStoredMessages(value: unknown): BaileysReadStoredMessagesDto {
  const result = checkedJson(value, baileysReadStoredMessagesSchema) as BaileysReadStoredMessagesDto | undefined;
  if (!result) throw new BadRequestException({ code: 'baileys_receipt_invalid_request', retryable: false });
  return result;
}

export function checkedBaileysStoredInteractiveResult(
  value: unknown,
  messageId: string,
): BaileysStoredInteractiveResult {
  const result = checkedJson(value, baileysStoredInteractiveResultSchema) as BaileysStoredInteractiveResult | undefined;
  if (!result || result.messageId !== messageId)
    throw new InternalServerErrorException('Stored message evidence unavailable.');
  return result;
}

export function checkedBaileysMessageEvidence(value: unknown, messageId: string): BaileysMessageEvidence {
  const result = checkedJson(value, baileysMessageEvidenceSchema) as BaileysMessageEvidence | undefined;
  if (!result || result.messageId !== messageId)
    throw new InternalServerErrorException('Stored message evidence unavailable.');
  return result;
}

export function checkedBaileysConnectionEvidence(value: unknown): BaileysConnectionEvidence | undefined {
  const result = checkedJson(value, baileysConnectionEvidenceSchema) as BaileysConnectionEvidence | undefined;
  if (
    !result ||
    (result.sendReady &&
      (result.nativeSocketStatus !== 'open' || result.loginFailure !== null || result.passkeyRequired === true))
  )
    return undefined;
  return result;
}

const GROUP_BATCH_ERROR_MESSAGES = {
  group_batch_invalid_request: 'Supply 1 to 20 distinct full group JIDs.',
  group_batch_unavailable: 'Group metadata batch unavailable.',
  group_batch_unverified: 'Group metadata result could not be verified.',
  group_membership_unproven: 'Current group membership could not be verified.',
} as const;

export function baileysGroupBatchErrorDetail(code: keyof typeof GROUP_BATCH_ERROR_MESSAGES) {
  return { code, retryable: false, message: GROUP_BATCH_ERROR_MESSAGES[code] };
}

export function parseBaileysGroupMetadataBatch(value: unknown): BaileysGroupMetadataBatchDto {
  const result = checkedJson(value, baileysGroupMetadataBatchRequestSchema) as BaileysGroupMetadataBatchDto | undefined;
  if (!result) throw new BadRequestException(baileysGroupBatchErrorDetail('group_batch_invalid_request'));
  return result;
}

export function checkedBaileysGroupMetadataBatchResponse(
  value: unknown,
  requestedJids: readonly string[],
): BaileysGroupMetadataBatchResponse {
  const response = checkedJson(value, baileysGroupMetadataBatchResponseSchema) as
    | BaileysGroupMetadataBatchResponse
    | undefined;
  if (!response) throw new BadRequestException(baileysGroupBatchErrorDetail('group_batch_unverified'));

  const { groups, errors, truncated, missing } = response.result;
  const categories = [
    groups.map((group) => group.id),
    errors.map((error) => error.jid),
    truncated.map((group) => group.jid),
    missing,
  ];
  const positions = new Map(requestedJids.map((jid, index) => [jid, index]));
  const seen = new Set<string>();
  for (const category of categories) {
    let previous = -1;
    for (const jid of category) {
      const index = positions.get(jid);
      if (index === undefined || index <= previous || seen.has(jid))
        throw new BadRequestException(baileysGroupBatchErrorDetail('group_batch_unverified'));
      seen.add(jid);
      previous = index;
    }
  }
  if (seen.size !== requestedJids.length || positions.size !== requestedJids.length)
    throw new BadRequestException(baileysGroupBatchErrorDetail('group_batch_unverified'));
  return response;
}

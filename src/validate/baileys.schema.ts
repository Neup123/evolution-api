import {
  BaileysAccountSelfDiagnosticDto,
  BaileysCommunitySubgroupCountsDto,
  BaileysCommunitySubgroupCountsResponse,
  BaileysConnectionEvidence,
  BaileysDefaultDisappearingModeResponse,
  BaileysGroupMetadataBatchDto,
  BaileysGroupMetadataBatchResponse,
  BaileysMarkPlayedDto,
  BaileysMessageEvidence,
  BaileysNewChatThreadCapResponse,
  BaileysObservedStatusMutesDto,
  BaileysObservedStatusMutesResponse,
  BaileysPollVoteStoredDto,
  BaileysPollVoteStoredResponse,
  BaileysPrivacyExceptionCategory,
  BaileysPrivacyExceptionsDto,
  BaileysPrivacyExceptionsResponse,
  BaileysPublicationCapabilities,
  BaileysReadStoredMessagesDto,
  BaileysStoredInteractiveResult,
  BaileysStoredMessageReadDto,
} from '@api/dto/baileys.dto';
import type { SendRequestLocationDto, StoredLocationRequestAcceptance } from '@api/dto/sendMessage.dto';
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
export const baileysPublicationCapabilitiesSchema = evidenceSchemas.publicationCapabilities as JSONSchema7;
export const baileysGroupMetadataBatchRequestSchema = evidenceSchemas.groupMetadataBatchRequest as JSONSchema7;
export const baileysGroupMetadataBatchResponseSchema = evidenceSchemas.groupMetadataBatchResponse as JSONSchema7;
export const baileysPollVoteStoredRequestSchema = evidenceSchemas.pollVoteStoredRequest as JSONSchema7;
export const baileysPollVoteStoredResponseSchema = evidenceSchemas.pollVoteStoredResponse as JSONSchema7;
export const baileysAccountSelfDiagnosticRequestSchema = evidenceSchemas.accountSelfDiagnosticRequest as JSONSchema7;
export const baileysDefaultDisappearingModeResponseSchema =
  evidenceSchemas.defaultDisappearingModeResponse as JSONSchema7;
export const baileysNewChatThreadCapResponseSchema = evidenceSchemas.newChatThreadCapResponse as JSONSchema7;
export const baileysCommunitySubgroupCountsRequestSchema =
  evidenceSchemas.communitySubgroupCountsRequest as JSONSchema7;
export const baileysCommunitySubgroupCountsResponseSchema =
  evidenceSchemas.communitySubgroupCountsResponse as JSONSchema7;
export const baileysPrivacyExceptionsRequestSchema = evidenceSchemas.privacyExceptionsRequest as JSONSchema7;
export const baileysPrivacyExceptionsResponseSchema = evidenceSchemas.privacyExceptionsResponse as JSONSchema7;
export const baileysObservedStatusMutesRequestSchema = evidenceSchemas.observedStatusMutesRequest as JSONSchema7;
export const baileysObservedStatusMutesResponseSchema = evidenceSchemas.observedStatusMutesResponse as JSONSchema7;
export const baileysStoredLocationRequestSchema = evidenceSchemas.storedLocationRequest as JSONSchema7;
export const baileysStoredLocationRequestAcceptanceSchema =
  evidenceSchemas.storedLocationRequestAcceptance as JSONSchema7;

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
  if (
    !result ||
    result.messageId !== messageId ||
    (result.parentMessageId !== undefined &&
      (result.parentMessageId === messageId || !result.response || !('id' in result.response)))
  )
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

/** Unknown/unsupported publication support is absent, not a guessed signal
 * from the provider version or connectionState. The controller also verifies
 * the actual selected Baileys integration and advertised method availability. */
export function checkedBaileysPublicationCapabilities(value: unknown): BaileysPublicationCapabilities | undefined {
  const result = checkedJson(value, baileysPublicationCapabilitiesSchema) as BaileysPublicationCapabilities | undefined;
  if (!result || (!result.checkedTextPoll && !result.checkedEvent) || (result.pollAddOption && !result.checkedTextPoll))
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

const STORED_POLL_VOTE_ERROR_MESSAGES = {
  stored_poll_vote_invalid_request: 'Supply only a valid archived messageId and 0 to 12 distinct exact option labels.',
  stored_poll_vote_unavailable: 'Stored poll voting is unavailable before submission.',
  stored_poll_vote_outcome_unknown: 'The vote submission outcome is unknown. Reconcile before any retry.',
  stored_poll_vote_target_unverified: 'Stored poll unavailable.',
  stored_owner_unproven: 'Current account ownership of the stored poll is unproven.',
  stored_poll_vote_parent_changed: 'The stored poll changed before submission. Review current state.',
  stored_poll_vote_safety_blocked: 'Existing outbound safety policy blocked this vote before submission.',
} as const;

export type BaileysStoredPollVoteErrorCode = keyof typeof STORED_POLL_VOTE_ERROR_MESSAGES;

export function baileysStoredPollVoteErrorDetail(code: BaileysStoredPollVoteErrorCode) {
  return { code, retryable: false, message: STORED_POLL_VOTE_ERROR_MESSAGES[code] };
}

/** A dense, plain, exact request snapshot. The stored parent and current account
 * are independently verified by the service; a valid shape is not permission
 * or proof that these selected labels exist on an eligible poll.
 */
export function parseBaileysPollVoteStored(value: unknown): BaileysPollVoteStoredDto {
  const result = checkedJson(value, baileysPollVoteStoredRequestSchema) as BaileysPollVoteStoredDto | undefined;
  if (
    !result ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(result.messageId) ||
    /\s/.test(result.messageId) ||
    result.selectedOptions.some((label) => label.length > 100 || !label.trim()) ||
    new Set(result.selectedOptions).size !== result.selectedOptions.length
  )
    throw new BadRequestException(baileysStoredPollVoteErrorDetail('stored_poll_vote_invalid_request'));
  Object.freeze(result.selectedOptions);
  return Object.freeze(result);
}

/** Closed accepted-submission proof only. Do not repair a partial or unexpected
 * native result, attach the original key/secret, or infer delivery from it.
 */
export function checkedBaileysPollVoteStoredResponse(value: unknown): BaileysPollVoteStoredResponse {
  const result = checkedJson(value, baileysPollVoteStoredResponseSchema) as BaileysPollVoteStoredResponse | undefined;
  if (!result || result.result.nativeMessageId.length > 100)
    throw new BadRequestException(baileysStoredPollVoteErrorDetail('stored_poll_vote_outcome_unknown'));
  return result;
}

const ACCOUNT_SELF_DIAGNOSTIC_ERROR_MESSAGES = {
  account_self_diagnostic_invalid_request: 'Supply only an empty JSON object for this account self diagnostic.',
  account_self_diagnostic_unavailable: 'Current account diagnostic unavailable.',
  account_self_diagnostic_unverified: 'Current account diagnostic could not be verified.',
  account_self_diagnostic_owner_changed: 'The current account owner changed during the diagnostic.',
} as const;

export type BaileysAccountSelfDiagnosticErrorCode = keyof typeof ACCOUNT_SELF_DIAGNOSTIC_ERROR_MESSAGES;

export function baileysAccountSelfDiagnosticErrorDetail(code: BaileysAccountSelfDiagnosticErrorCode) {
  return { code, retryable: false, message: ACCOUNT_SELF_DIAGNOSTIC_ERROR_MESSAGES[code] };
}

export function parseBaileysAccountSelfDiagnostic(value: unknown): BaileysAccountSelfDiagnosticDto {
  const result = checkedJson(value, baileysAccountSelfDiagnosticRequestSchema) as
    | BaileysAccountSelfDiagnosticDto
    | undefined;
  if (!result || Object.keys(result).length !== 0)
    throw new BadRequestException(baileysAccountSelfDiagnosticErrorDetail('account_self_diagnostic_invalid_request'));
  return Object.freeze(result);
}

export function checkedBaileysDefaultDisappearingModeResponse(value: unknown): BaileysDefaultDisappearingModeResponse {
  const response = checkedJson(value, baileysDefaultDisappearingModeResponseSchema) as
    | BaileysDefaultDisappearingModeResponse
    | undefined;
  if (!response)
    throw new BadRequestException(baileysAccountSelfDiagnosticErrorDetail('account_self_diagnostic_unverified'));
  return response;
}

export function checkedBaileysNewChatThreadCapResponse(value: unknown): BaileysNewChatThreadCapResponse {
  const response = checkedJson(value, baileysNewChatThreadCapResponseSchema) as
    | BaileysNewChatThreadCapResponse
    | undefined;
  if (!response || Object.keys(response.result).length === 0)
    throw new BadRequestException(baileysAccountSelfDiagnosticErrorDetail('account_self_diagnostic_unverified'));
  return response;
}

const COMMUNITY_ADMIN_READ_ERROR_MESSAGES = {
  community_admin_read_invalid_request: 'Supply only one valid full community parentJid.',
  community_admin_read_unavailable: 'Current community subgroup counts unavailable.',
  community_admin_read_unverified: 'Current community subgroup counts could not be verified.',
  community_admin_authority_unproven: 'Current community admin authority could not be verified.',
} as const;

export type BaileysCommunityAdminReadErrorCode = keyof typeof COMMUNITY_ADMIN_READ_ERROR_MESSAGES;

export function baileysCommunityAdminReadErrorDetail(code: BaileysCommunityAdminReadErrorCode) {
  return { code, retryable: false, message: COMMUNITY_ADMIN_READ_ERROR_MESSAGES[code] };
}

export function parseBaileysCommunitySubgroupCounts(value: unknown): BaileysCommunitySubgroupCountsDto {
  const result = checkedJson(value, baileysCommunitySubgroupCountsRequestSchema) as
    | BaileysCommunitySubgroupCountsDto
    | undefined;
  if (!result)
    throw new BadRequestException(baileysCommunityAdminReadErrorDetail('community_admin_read_invalid_request'));
  return Object.freeze(result);
}

/** This response is tied to the exact authorized physical query for the
 * selected parent. Never aggregate, infer membership or fill missing rows.
 */
export function checkedBaileysCommunitySubgroupCountsResponse(
  value: unknown,
  parentJid: string,
): BaileysCommunitySubgroupCountsResponse {
  const response = checkedJson(value, baileysCommunitySubgroupCountsResponseSchema) as
    | BaileysCommunitySubgroupCountsResponse
    | undefined;
  if (!response || response.result.parentJid !== parentJid)
    throw new BadRequestException(baileysCommunityAdminReadErrorDetail('community_admin_read_unverified'));

  const seen = new Set<string>();
  for (const { id } of response.result.counts) {
    if (id === parentJid || seen.has(id))
      throw new BadRequestException(baileysCommunityAdminReadErrorDetail('community_admin_read_unverified'));
    seen.add(id);
  }
  return response;
}

const PRIVACY_EXCEPTION_READ_ERROR_MESSAGES = {
  privacy_exception_read_invalid_request: 'Supply only one valid privacy exception category.',
  privacy_exception_read_unavailable: 'Current account privacy exception read unavailable.',
  privacy_exception_read_unverified: 'Current account privacy exception evidence could not be verified.',
  privacy_exception_read_owner_changed: 'The current account owner changed during the privacy exception read.',
} as const;

export type BaileysPrivacyExceptionReadErrorCode = keyof typeof PRIVACY_EXCEPTION_READ_ERROR_MESSAGES;

export function baileysPrivacyExceptionReadErrorDetail(code: BaileysPrivacyExceptionReadErrorCode) {
  return { code, retryable: false, message: PRIVACY_EXCEPTION_READ_ERROR_MESSAGES[code] };
}

export function parseBaileysPrivacyExceptions(value: unknown): BaileysPrivacyExceptionsDto {
  const result = checkedJson(value, baileysPrivacyExceptionsRequestSchema) as BaileysPrivacyExceptionsDto | undefined;
  if (!result)
    throw new BadRequestException(baileysPrivacyExceptionReadErrorDetail('privacy_exception_read_invalid_request'));
  return Object.freeze(result);
}

/** The producer verifies an actual native private version marker before
 * exposing rows. This outer boundary checks only the closed projected result
 * and exact requested category; it never receives or reconstructs that marker,
 * identity aliases, an active setting or a complete-contact-list assertion.
 */
export function checkedBaileysPrivacyExceptionsResponse(
  value: unknown,
  category: BaileysPrivacyExceptionCategory,
): BaileysPrivacyExceptionsResponse {
  const response = checkedJson(value, baileysPrivacyExceptionsResponseSchema) as
    | BaileysPrivacyExceptionsResponse
    | undefined;
  if (
    !response ||
    response.result.category !== category ||
    new Set(response.result.observedExceptionIds).size !== response.result.observedExceptionIds.length
  )
    throw new BadRequestException(baileysPrivacyExceptionReadErrorDetail('privacy_exception_read_unverified'));
  return response;
}

const STATUS_MUTE_OBSERVATION_ERROR_MESSAGES = {
  status_mute_observation_invalid_request: 'Supply only an empty JSON object for status-mute observations.',
  status_mute_observation_unavailable: 'Current status-mute observations unavailable.',
  status_mute_observation_owner_changed: 'The current account owner changed during the status-mute observation read.',
} as const;

export type BaileysStatusMuteObservationErrorCode = keyof typeof STATUS_MUTE_OBSERVATION_ERROR_MESSAGES;

export function baileysStatusMuteObservationErrorDetail(code: BaileysStatusMuteObservationErrorCode) {
  return { code, retryable: false, message: STATUS_MUTE_OBSERVATION_ERROR_MESSAGES[code] };
}

export function parseBaileysObservedStatusMutes(value: unknown): BaileysObservedStatusMutesDto {
  const result = checkedJson(value, baileysObservedStatusMutesRequestSchema) as
    | BaileysObservedStatusMutesDto
    | undefined;
  if (!result || Object.keys(result).length !== 0)
    throw new BadRequestException(baileysStatusMuteObservationErrorDetail('status_mute_observation_invalid_request'));
  return Object.freeze(result);
}

/** Closed retained actual event observations, not a provider settings snapshot.
 * Duplicate/conflicting exact posters cannot be represented as a new guess.
 */
export function checkedBaileysObservedStatusMutesResponse(value: unknown): BaileysObservedStatusMutesResponse {
  const response = checkedJson(value, baileysObservedStatusMutesResponseSchema) as
    | BaileysObservedStatusMutesResponse
    | undefined;
  if (!response)
    throw new BadRequestException(baileysStatusMuteObservationErrorDetail('status_mute_observation_unavailable'));
  const seen = new Set<string>();
  for (const { id } of response.result.observations) {
    if (seen.has(id))
      throw new BadRequestException(baileysStatusMuteObservationErrorDetail('status_mute_observation_unavailable'));
    seen.add(id);
  }
  return response;
}

const STORED_LOCATION_REQUEST_ERROR_MESSAGES = {
  stored_location_request_invalid_request: 'Supply only one archived messageId and confirmRequest: true.',
  stored_location_request_unavailable: 'Current location request unavailable. No request was sent.',
  stored_location_request_outcome_unknown: 'The location request outcome is unknown. Reconcile before any retry.',
  stored_location_request_target_unverified:
    'The selected incoming message or its exact recipient could not be verified.',
  stored_owner_unproven:
    'The selected incoming message was not verified from the current connected account and connection generation. No request was sent.',
  stored_location_request_parent_changed:
    'The selected incoming message or its current owner proof changed. No request was sent.',
  stored_location_request_engagement_unproven:
    'Current eligible inbound engagement could not be verified. No request was sent.',
  stored_location_request_reconciliation_required:
    'An earlier location request has an unresolved outcome. Reconcile it before another request.',
} as const;

export type BaileysStoredLocationRequestErrorCode = keyof typeof STORED_LOCATION_REQUEST_ERROR_MESSAGES;

export function baileysStoredLocationRequestErrorDetail(code: BaileysStoredLocationRequestErrorCode) {
  return { code, retryable: false, message: STORED_LOCATION_REQUEST_ERROR_MESSAGES[code] };
}

export function parseBaileysStoredLocationRequest(value: unknown): Readonly<SendRequestLocationDto> {
  const result = checkedJson(value, baileysStoredLocationRequestSchema) as SendRequestLocationDto | undefined;
  if (!result)
    throw new BadRequestException(baileysStoredLocationRequestErrorDetail('stored_location_request_invalid_request'));
  return Object.freeze(result);
}

/** Native owner/recipient/parent/type checks happen before the service
 * accounts for acceptance. This outer boundary only admits the closed
 * minimized actual submission ID; no delivery or location data. */
export function checkedBaileysStoredLocationRequestResponse(value: unknown): StoredLocationRequestAcceptance {
  const result = checkedJson(value, baileysStoredLocationRequestAcceptanceSchema) as
    | StoredLocationRequestAcceptance
    | undefined;
  if (
    !result ||
    result.nativeMessageId.length > 100 ||
    Buffer.from(result.nativeMessageId, 'utf8').toString('utf8') !== result.nativeMessageId
  )
    throw new BadRequestException(baileysStoredLocationRequestErrorDetail('stored_location_request_outcome_unknown'));
  return result;
}

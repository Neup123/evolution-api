import { loadBaileysEvidenceSchemas } from './baileys-evidence-docs.mjs';

const string = { type: 'string' };
const integer = { type: 'integer' };
const boolean = { type: 'boolean' };
const params = (properties, required = []) =>
  Object.entries(properties).map(([name, schema]) => ({
    name,
    in: 'query',
    required: required.includes(name),
    schema,
  }));
const bodySchema = (properties, required = []) => ({
  type: 'object',
  additionalProperties: false,
  properties,
  required,
});
const body = (properties, required = []) => ({
  required: true,
  description: 'Use the guided form fields, or select application/json for the raw JSON editor.',
  content: {
    'application/x-www-form-urlencoded': { schema: bodySchema(properties, required) },
    'application/json': { schema: bodySchema(properties, required) },
  },
});
const jsonResponse = (description, schema, example) => ({
  description,
  content: { 'application/json': { schema, ...(example ? { example } : {}) } },
});
const typedIndividualReceipt = () => {
  const key = structuredClone(loadBaileysEvidenceSchemas().messageEvidence.properties.key);
  key.properties.fromMe = { type: 'boolean', const: true };
  key.properties.remoteJid.description = 'Exact requested recipient as observed in the returned native outgoing key; not echoed or reconstructed.';
  return {
    type: 'object', additionalProperties: false, required: ['key', 'accepted', 'deliveryVerified'],
    properties: {
      key,
      accepted: { type: 'boolean', const: true, description: 'The guarded native operation completed with a verified outgoing key.' },
      deliveryVerified: { type: 'boolean', const: false, description: 'No independent recipient delivery, display, reminder, or attendance verification.' },
    },
  };
};
const checkedTextPollReceipt = () => {
  const receipt = typedIndividualReceipt();
  // The new checked native lane verifies a bounded ID before its SENT audit.
  // Keep the existing event and legacy poll OpenAPI shapes unchanged.
  receipt.properties.key.properties.id = {
    ...receipt.properties.key.properties.id,
    maxLength: 100,
    not: { pattern: '[\\s\\u0000-\\u001f\\u007f]' },
    description: 'Actual native outgoing message ID without whitespace or control characters. Runtime also enforces at most 100 UTF-16 code units (stricter than JSON Schema code-point length).',
  };
  return receipt;
};
// Actual global exception middleware wraps the existing message detail. These
// descriptions retain its string forms and the structured nonretryable codes.
const typedIndividualError = (description) => jsonResponse(description, {
  type: 'object', required: ['status', 'error', 'response'],
  properties: {
    status: integer, error: string,
    response: { type: 'object', required: ['message'], properties: {
      message: { oneOf: [
        string, { type: 'array', items: { oneOf: [string, { type: 'object', additionalProperties: true }] } },
        { type: 'object', additionalProperties: true },
      ] },
    } },
  },
});
// Closed details from the dedicated stored-location controller. Ordinary
// existing guard/validator string errors remain compatible on 400/404.
const storedLocationError = (status, errorName, entries, description, allowGuardString = false, retryDelay = false) => {
  const details = Object.entries(entries).map(([code, message]) => ({
    type: 'object', additionalProperties: false, required: ['code', 'message', 'retryable'],
    properties: {
      code: { const: code }, message: { const: message }, retryable: { const: false },
      ...(retryDelay ? { retryAfterSeconds: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER } } : {}),
    },
  }));
  const coded = { type: 'array', minItems: 1, maxItems: 1, items: details.length === 1 ? details[0] : { oneOf: details } };
  return jsonResponse(description, {
    type: 'object', additionalProperties: false, required: ['status', 'error', 'response'],
    properties: {
      status: { const: status }, error: { const: errorName },
      response: { type: 'object', additionalProperties: false, required: ['message'],
        properties: { message: allowGuardString ? { oneOf: [coded, { type: 'array', items: { type: 'string' } }] } : coded } },
    },
  });
};
const storedLocationSafetyMessages = Object.fromEntries([
  'recipient_suppressed', 'recipient_not_allowed', 'quiet_hours', 'sender_protection_hold',
  'concurrency_limit', 'failure_circuit_open', 'instance_rate_limit', 'instance_hourly_limit',
  'instance_daily_limit', 'recipient_rate_limit', 'recipient_daily_limit', 'minimum_interval',
  'duplicate_message', 'outreach_recipient_limit',
].map(code => [code, 'Outbound message blocked by the instance automation safety policy.']));
const limit = { ...integer, minimum: 1, maximum: 1000 };
const eventsQuery = {
  limit,
  entityJid: string,
  groupJid: string,
  entityType: string,
  eventType: string,
  from: { ...string, format: 'date-time' },
  before: { ...string, format: 'date-time' },
};
const archiveHeader = {
  name: 'x-archive-key',
  in: 'header',
  required: true,
  schema: string,
  description: 'Archive authorization key with the scope required by this operation.',
};
const withArchiveHeader = (operation) => ({
  ...operation,
  parameters: [archiveHeader, ...(operation.parameters ?? [])],
});
export const overrides = {
  'get /archive/status': { parameters: params({ instanceName: string }) },
  'get /archive/events/{instanceName}': { parameters: params({ ...eventsQuery, includePayload: boolean }) },
  ...Object.fromEntries(
    ['messages', 'contacts', 'chats', 'groups'].map((x) => [
      `get /archive/${x}/{instanceName}`,
      { parameters: params(eventsQuery) },
    ]),
  ),
  'get /archive/media/{instanceName}': {
    parameters: params({ limit, entityJid: string, groupJid: string, mediaType: string, state: string }),
  },
  'get /archive/messages/{instanceName}/{messageId}/revisions': {
    parameters: params({ chatJid: string }, ['chatJid']),
  },
  'get /archive/receipts/{instanceName}': { parameters: params({ limit, messageId: string, entityJid: string }) },
  'get /archive/reactions/{instanceName}': { parameters: params({ limit, messageId: string, entityJid: string }) },
  'get /archive/memberships/{instanceName}': {
    parameters: params({ limit, groupJid: string, participantJid: string }),
  },
  'get /archive/calls/{instanceName}': { parameters: params({ limit, peerJid: string, groupJid: string }) },
  'get /archive/sync-gaps/{instanceName}': { parameters: params({ limit, status: string, entityJid: string }) },
  'put /archive/policies': {
    requestBody: body(
      {
        id: string,
        scope: { type: 'string', enum: ['general', 'entity', 'account', 'jid'] },
        selector: { type: 'object', additionalProperties: true },
        policy: { type: 'object', additionalProperties: true },
        effectiveAt: { ...string, format: 'date-time' },
      },
      ['scope', 'policy'],
    ),
  },
  'post /archive/verify/{instanceName}': { requestBody: body({}) },
  'post /archive/backfill/{instanceName}': {
    requestBody: body({ limit: { ...integer, minimum: 1, maximum: 100000 } }),
  },
  'post /archive/purges/preview/{instanceName}': {
    requestBody: body({
      before: { ...string, format: 'date-time' },
      entityJid: string,
      groupJid: string,
      eventTypes: { type: 'array', items: string },
      mediaOnly: boolean,
    }),
  },
  'post /archive/purges/confirm': {
    requestBody: body({ previewId: string, confirmationToken: string }, ['previewId', 'confirmationToken']),
  },
  'get /settings/outbound-audit/{instanceName}': {
    parameters: params({ limit: { ...integer, minimum: 1 }, recipient: string, status: string }),
  },
  'get /message/outboundQueue/{instanceName}': {
    summary: 'Inspect the outbound text-message queue',
    description:
      'Returns complete queue counts, the next estimated send time, the estimated empty time, and scheduled entries. Every message is checked against the current safety policy again before delivery.',
    parameters: params({ limit: { ...integer, minimum: 1, maximum: 500 } }),
    responses: {
      200: jsonResponse(
        'Current outbound text-message queue state.',
        bodySchema(
          {
            pendingCount: integer,
            processingCount: integer,
            failedCount: integer,
            nextSendAt: { ...string, format: 'date-time', nullable: true },
            estimatedEmptyAt: { ...string, format: 'date-time', nullable: true },
            items: {
              type: 'array',
              items: bodySchema({
                id: string,
                recipient: string,
                status: { type: 'string', enum: ['PENDING', 'PROCESSING', 'FAILED'] },
                reason: { ...string, nullable: true },
                attempts: integer,
                requestedAt: { ...string, format: 'date-time' },
                scheduledAt: { ...string, format: 'date-time' },
                lastError: { ...string, nullable: true },
              }),
            },
          },
          ['pendingCount', 'processingCount', 'failedCount', 'items'],
        ),
      ),
    },
  },
  'post /message/sendText/{instanceName}': {
    summary: 'Send or queue a text message',
    description:
      'Sends immediately when Automation Safety permits it. A transient cooldown returns a queued result instead of HTTP 429; permanent policy decisions still fail.',
    responses: {
      201: jsonResponse('Message sent or accepted into the durable outbound queue.', {
        oneOf: [
          { type: 'object', additionalProperties: true, description: 'WhatsApp message result after immediate send.' },
          bodySchema(
            {
              accepted: { type: 'boolean', enum: [true] },
              queued: { type: 'boolean', enum: [true] },
              messageWasSent: { type: 'boolean', enum: [false] },
              deliveryStatus: { type: 'string', enum: ['PENDING'] },
              final: { type: 'boolean', enum: [false] },
              queueId: string,
              status: { type: 'string', enum: ['PENDING'] },
              reason: string,
              position: integer,
              scheduledAt: { ...string, format: 'date-time' },
              retryAfterSeconds: integer,
            },
            [
              'accepted',
              'queued',
              'messageWasSent',
              'deliveryStatus',
              'final',
              'queueId',
              'status',
              'reason',
              'position',
              'scheduledAt',
              'retryAfterSeconds',
            ],
          ),
        ],
      }),
    },
  },
  'post /message/sendPoll/{instanceName}': {
    summary: 'Send an individual poll or explicitly guarded channel quiz',
    description: 'Valid legacy ordinary/image poll paths and responses remain; malformed question/choice/count data is rejected before transport. The new JSON-only advanced options are explicit: allowAddOption:true for a text poll to a full canonical PN JID or ordinary group JID (no new LID target), or correctAnswer for a canonical channel quiz (exact option text, selectableCount 1, no option addition). New advanced options cannot be combined with linked/image, quotes, arbitrary message IDs, raw content or other metadata. Channel quiz publication uses the existing off-by-default native channel feature gate, verified owner/admin and hard outbound safety. New ordinary group publication requires fresh exact self-membership in an explicitly ordinary (not community/announcement) group. Existing legacy LID polls are unaffected. A native accepted message key is not a recipient delivery or display claim. Do not retry unknown outcomes automatically.',

    responses: {
      201: jsonResponse('Legacy poll result (including existing admitted linked-image queue acceptance), or exact safe native receipt for an explicitly advanced text/quiz poll. Neither certifies recipient delivery.', {
        anyOf: [typedIndividualReceipt(), { type: 'object', additionalProperties: true, description: 'Existing legacy poll response shape; unchanged for ordinary/image polls without advanced options.' }, { type: 'array', items: { type: 'object', additionalProperties: true } }, string],
      }),
      400: typedIndividualError('Invalid typed poll request; unsupported instance/feature; baileys_connection_unavailable, typed_recipient_unverified or typed_group_unverified (known pre-transport refusals); baileys_operation_failed or nonretryable delivery_unknown/post_acceptance_failed. Never automatically retry a possibly accepted operation.'),
      429: typedIndividualError('Existing per-instance Automation Safety or send-concurrency decision; no hard limit may be overridden by these fields.'),
    },
  },
  'post /message/sendTypedPoll/{instanceName}': {
    summary: 'Send one checked individual text poll',
    description: 'JSON-only closed typed request with no query parameters for one full canonical PN JID or exact ordinary group JID (no new LID, newsletter or unresolved number). Supply the exact question, distinct option labels and explicit selectableCount; omitted or false allowAddOption is the standard text poll, and only explicit true enables native option addition. No quiz, linked/image poll, quoted/caller message key, message secret, arbitrary metadata or campaign queue. Fresh exact target, current sending account/socket and group self-membership where applicable, existing hard outbound safety, pacing and synchronous native-owner fence are required. The safe receipt is native acceptance with a matching key, not provider or recipient delivery. Existing legacy sendPoll is unchanged.',
    responses: {
      201: jsonResponse('Exact safe native receipt of one checked text poll. No independent recipient delivery, display, vote or aggregate verification.', checkedTextPollReceipt()),
      400: typedIndividualError('Invalid typed text poll request; unsupported instance/feature; baileys_connection_unavailable, typed_recipient_unverified or typed_group_unverified (known pre-transport refusals); baileys_operation_failed or nonretryable delivery_unknown/post_acceptance_failed. Never automatically retry a possibly accepted operation.'),
      401: typedIndividualError('Missing or invalid existing instance API authorization.'),
      404: typedIndividualError('Existing instance or target resource not found.'),
      422: typedIndividualError('Request validation failed.'),
      429: typedIndividualError('Existing per-instance Automation Safety or send-concurrency decision; no hard limit may be overridden by these fields.'),
      500: typedIndividualError('Unexpected server failure; inspect prior outcome before retrying.'),
    },
  },
  'post /message/requestLocation/{instanceName}': {
    summary: 'Request voluntary location sharing in one verified current direct conversation',
    description: 'JSON-only closed explicit individual request with no query parameters. Supply the exact Evolution archived incoming Message.id primary key and confirmRequest:true (operator intent, not recipient consent). Only verified actual current native incoming PN evidence, same current physical account/socket/generation/instance, exact retained parent and current eligible engaged recipient are admitted. No caller JID, number, aliases, group/LID, history or old owner, text, coordinates, tracking, quotes, raw fields, settings override, cold or campaign queue. The native content is the exact supported location request, not a location pin or location read. The new lane uses existing hard outbound safety, current parent/recipient recheck and exact synchronous native-owner fence, with dedicated non-text semantic duplicate protection and no automatic retry of uncertain submission. A matching native message ID is submission proof only, not a provider ACK, recipient display, location sharing or independent delivery. Existing sendLocation pin and legacy generic requestLocation behavior are unchanged.',
    responses: {
      201: jsonResponse('Exact matching native location request submission ID only. No provider/recipient delivery, location or consent evidence.', loadBaileysEvidenceSchemas().storedLocationRequestAcceptance),
      400: storedLocationError(400, 'Bad Request', {
        stored_location_request_invalid_request: 'Supply only one archived messageId and confirmRequest: true.',
        stored_location_request_unavailable: 'Current location request unavailable. No request was sent.',
        stored_location_request_outcome_unknown: 'The location request outcome is unknown. Reconcile before any retry.',
      }, 'Invalid/unavailable before invocation, or unknown outcome after possible native invocation. Do not retry unknown outcomes automatically.', true),
      401: typedIndividualError('Missing or invalid existing instance API authorization.'),
      404: storedLocationError(404, 'Not Found', {
        stored_location_request_target_unverified: 'The selected incoming message or its exact recipient could not be verified.',
      }, 'Neutral missing, deleted, other-instance, wrong-direction, or unverifiable target. Existing instance guard also applies.', true),
      409: storedLocationError(409, 'Conflict', {
        stored_owner_unproven: 'The selected incoming message was not verified from the current connected account and connection generation. No request was sent.',
        stored_location_request_parent_changed: 'The selected incoming message or its current owner proof changed. No request was sent.',
        stored_location_request_engagement_unproven: 'Current eligible inbound engagement could not be verified. No request was sent.',
        stored_location_request_reconciliation_required: 'An earlier location request has an unresolved outcome. Reconcile it before another request.',
      }, 'Current incoming owner, parent or eligible warm engagement could not be established, or an earlier request remains unresolved. No alternate recipient or automatic retry.'),
      422: typedIndividualError('Request validation failed.'),
      429: storedLocationError(429, 'Too Many Requests', storedLocationSafetyMessages,
        'Existing approved hard outbound or semantic duplicate gate refused the request before submission. No setting or hard limit bypass.', false, true),
      500: typedIndividualError('Unexpected server failure; reconcile prior outcome before retrying.'),
    },
  },
  'post /message/sendEvent/{instanceName}': {
    summary: 'Create one individual native event message',
    description: 'JSON-only closed typed request for one full canonical PN JID or ordinary group JID, not a LID or unresolved number. Supply explicit offset-aware RFC3339 start and optional end date (whole seconds, valid calendar, known offset up to 14 hours; unknown -00:00 and implicit timezone are rejected). End must not precede start. New group publication requires fresh exact current self-membership in an explicitly ordinary group, never community/announcement or unknown group type. Optional reminder duration is seconds before the event; no location, call link, cancel/edit, caller message key/secret or campaign queue. Existing hard outbound safety applies. Native acceptance does not prove recipient delivery, reminder delivery or attendance.',

    responses: {
      201: jsonResponse('Exact safe native receipt of one event creation. No independent recipient delivery, reminder delivery or attendance verification.', typedIndividualReceipt()),
      400: typedIndividualError('Invalid typed event request; unsupported instance/feature; baileys_connection_unavailable, typed_recipient_unverified or typed_group_unverified (known pre-transport refusals); baileys_operation_failed or nonretryable delivery_unknown/post_acceptance_failed. Never automatically retry a possibly accepted operation.'),
      401: typedIndividualError('Missing or invalid existing instance API authorization.'),
      404: typedIndividualError('Existing instance or target resource not found.'),
      422: typedIndividualError('Request validation failed.'),
      429: typedIndividualError('Existing per-instance Automation Safety or send-concurrency decision; no hard limit may be overridden by these fields.'),
      500: typedIndividualError('Unexpected server failure; inspect prior outcome before retrying.'),
    },
  },
  'delete /message/outboundQueue/{instanceName}': {
    summary: 'Clear the outbound text-message queue',
    description:
      'Deletes queued messages that have not been delivered. A message already handed to WhatsApp cannot be recalled.',
    responses: {
      200: jsonResponse(
        'Queue clear result.',
        bodySchema(
          {
            cleared: boolean,
            deletedCount: integer,
            processingAtClearTime: integer,
            note: string,
          },
          ['cleared', 'deletedCount', 'processingAtClearTime', 'note'],
        ),
      ),
    },
  },
  'post /chat/getBase64FromMediaMessage/{instanceName}': {
    requestBody: body(
      {
        message: { type: 'object', additionalProperties: true, description: 'Baileys WebMessageInfo object.' },
        convertToMp4: boolean,
      },
      ['message'],
    ),
  },
  'delete /chat/deleteMessageForEveryone/{instanceName}': {
    summary: 'Delete message with maximum permitted scope',
    description:
      'Automatically deletes for everyone when WhatsApp permits it and otherwise deletes for the connected account. The response identifies the applied EVERYONE or ME scope.',
  },
  'get /chat/findChatByRemoteJid/{instanceName}': { parameters: params({ remoteJid: string }, ['remoteJid']) },
  'post /call/native/{instanceName}': {
    summary: 'Control one explicitly enabled native incoming audio call',
    description: 'Disabled unless native socket lifecycle and per-instance native VoIP are enabled. List offers, answer, reject, hang up, or play bounded raw s16le mono 16 kHz PCM. Mutations require confirm=true; playback requires consent=true. No auto-answer, recording, remote media URLs, outbound, group or video calls.',
    responses: {
      200: jsonResponse('Offers, active call, or accepted operation. Accepted playback is not completed playback.', { type: 'object', additionalProperties: true }),
    },
  },
  'post /call/nativeReceive/{instanceName}': {
    summary: 'Stream live consented native call audio',
    description: 'Returns bounded raw s16le mono 16 kHz PCM from one active incoming direct audio call. Requires explicit consent; closes on call end, client disconnect or media limit. No server recording or caching.',
    responses: {
      200: {
        description: 'Live raw PCM, not a recorded file.',
        content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } },
      },
    },
  },
  'get /instance/connectionState/{instanceName}': {
    summary: 'Get instance connection state and observed Baileys readiness',
    description: 'Existing instance-authorized connection state. Optional baileys reports the current observed socket/attempt. Open is not equivalent to send-ready; unknown native store/capability/failure values stay null. Optional sibling baileysPublications is the exact current implemented Baileys service support for checkedTextPoll, checkedEvent and pollAddOption. The support marker is independent of sendReady and is omitted if unproved; true is not current authorization, recipient eligibility, hard safety clearance or delivery. pollAddOption is creation support only and requires checkedTextPoll. No credentials or raw provider notices.',
    responses: {
      200: jsonResponse('Instance connection state with optional bounded Baileys evidence and separate implementation support.', {
        type: 'object', required: ['instance'], additionalProperties: true,
        properties: {
          instance: {
            type: 'object', required: ['instanceName'], additionalProperties: true,
            properties: { instanceName: string, state: string, baileys: loadBaileysEvidenceSchemas().connectionEvidence, baileysPublications: loadBaileysEvidenceSchemas().publicationCapabilities },
          },
        },
      }),
    },
  },
  'post /instance/restart/{instanceName}': { requestBody: body({}) },
  'get /instance/connect/{instanceName}': { parameters: params({ number: string }) },
};
export const applyOverride = (route, operation) => {
  let x = overrides[`${route.method} ${route.path}`];
  if (route.path.startsWith('/archive/')) x = withArchiveHeader(x ?? {});
  if (route.method === 'post' && route.path === '/message/requestLocation/{instanceName}') {
    x = { ...x, requestBody: { required: true, description: 'Closed JSON-only stored incoming message and explicit operator confirmation.',
      content: { 'application/json': { schema: operation.requestBody.content['application/json'].schema } } } };
  }
  if (route.method === 'post' && route.path === '/message/sendEvent/{instanceName}') {
    // The actual new individual event route accepts JSON only. Do not expose a
    // guided form that the runtime explicitly rejects or invent a second DTO.
    x = { ...x, requestBody: { required: true, description: 'Closed JSON-only typed event request.',
      content: { 'application/json': { schema: operation.requestBody.content['application/json'].schema } } } };
  }
  if (route.method === 'post' && route.path === '/message/sendTypedPoll/{instanceName}') {
    // Checked standard or add-option text poll has no legacy form path.
    x = { ...x, requestBody: { required: true, description: 'Closed JSON-only checked text poll request.',
      content: { 'application/json': { schema: operation.requestBody.content['application/json'].schema } } } };
  }
  if (route.method === 'post' && route.path === '/message/sendPoll/{instanceName}') {
    const json = operation.requestBody.content['application/json'].schema;
    const form = structuredClone(json);
    delete form.properties.allowAddOption;
    delete form.properties.correctAnswer;
    // The legacy form is still open to its historical fields, but any explicit
    // new-field presence (even allowAddOption:false) must use JSON.
    form.allOf = [...(form.allOf ?? []), { not: { anyOf: [{ required: ['allowAddOption'] }, { required: ['correctAnswer'] }] } }];
    x = { ...x, requestBody: { required: true,
      description: 'Use JSON for any allowAddOption or correctAnswer field, even an explicit false. Existing legacy form fields remain supported; advanced cross-field/recipient checks are enforced at runtime.',
      content: { 'application/json': { schema: json }, 'application/x-www-form-urlencoded': { schema: form } } } };
  }
  return Object.keys(x ?? {}).length
    ? {
        ...operation,
        ...x,
        parameters: [...(operation.parameters ?? []), ...(x.parameters ?? [])],
        responses: { ...(operation.responses ?? {}), ...(x.responses ?? {}) },
      }
    : operation;
};

import fs from 'node:fs';
import path from 'node:path';

// One checked-in canonical runtime contract for the dedicated evidence routes,
// runtime OpenAPI projection and additive webhook evidence fields. Never import
// the native provider or a controller/server module from a docs generator.
export function loadBaileysEvidenceSchemas(root = process.cwd()) {
  const schemas = JSON.parse(fs.readFileSync(path.join(root, 'src/validate/baileys-evidence.schema.json'), 'utf8'));
  for (const name of ['storedMessageRead', 'readStoredMessages', 'interactiveResult', 'messageEvidence', 'connectionEvidence']) {
    if (schemas[name]?.type !== 'object' || schemas[name]?.additionalProperties !== false)
      throw new Error('Missing closed Baileys evidence contract: ' + name);
  }
  return schemas;
}

const withoutNull = (schema) => {
  if (Array.isArray(schema.oneOf)) return { ...schema, oneOf: schema.oneOf.filter((member) => member.type !== 'null') };
  if (Array.isArray(schema.enum)) return { ...schema, enum: schema.enum.filter((member) => member !== null) };
  throw new Error('Expected explicit nullable evidence schema');
};

// The webhook fields are optional observed evidence, whereas the dedicated
// archive-read result can explicitly return null. Do not copy raw metadata,
// infer group playback, or project a caller-supplied key as observed evidence.
export function baileysWebhookEvidenceFields(schemas) {
  const key = schemas.messageEvidence.properties.key;
  const response = withoutNull(schemas.interactiveResult.properties.response);
  const login = withoutNull(schemas.connectionEvidence.properties.loginFailure);
  const passkey = withoutNull(schemas.connectionEvidence.properties.passkeyRequired);
  return {
    Message: {
      messageKeyEvidence: { ...structuredClone(key), description: 'Optional observed native message key before the legacy LID/PN display projection. Never infer PN from LID.' },
      interactiveResponseEvidence: { ...structuredClone(response), description: 'Optional bounded typed interactive response; no text, form answers, flow IDs, raw parameter JSON or quoted content.' },
    },
    MessageUpdate: {
      messageKeyEvidence: { ...structuredClone(key), description: 'Optional canonical/archive identity evidence associated with this update.' },
      editTimestampMs: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: 'Actual observed native edit timestamp in Unix milliseconds when present; not inferred from message seconds, arrival time or a historical status.' },
    },
    Connection: {
      loginFailure: { ...structuredClone(login), description: 'Optional bounded observed login failure for the current attempt; no raw provider notices or credentials.' },
      passkeyRequired: { ...structuredClone(passkey), description: 'Present and true only when the current native connection attempt reports a required passkey; no challenge payload.' },
    },
  };
}

const success = (summary, method, result) => ({
  description: summary,
  content: {
    'application/json': {
      schema: {
        type: 'object', additionalProperties: false, required: ['method', 'result'],
        properties: { method: { const: method }, result: structuredClone(result) },
      },
    },
  },
});
const localSuccess = (summary, method, result) => ({
  ...success(summary, method, result),
  headers: {
    'X-Evolution-Data-Source': { description: 'Exact local archive lookup; never a live provider read.', schema: { type: 'string', const: 'local' } },
  },
});
const error = (description) => ({
  description,
  content: {
    'application/json': {
      schema: {
        type: 'object', required: ['status', 'error', 'response'],
        properties: {
          status: { type: 'integer' }, error: { type: 'string' },
          response: {
            type: 'object', required: ['message'], properties: {
              message: { oneOf: [{ type: 'string' }, { type: 'array', items: { oneOf: [{ type: 'string' }, { type: 'object', additionalProperties: true }] } }, { type: 'object', additionalProperties: true }] },
            },
          },
        },
      },
    },
  },
});
const commonErrors = () => ({
  400: error('Invalid request or unsupported instance operation.'),
  401: error('Existing instance/API key authorization failed.'),
  404: error('Instance-scoped archived message unavailable; missing, removed or other-instance records are not distinguished.'),
  500: error('Unexpected server failure.'),
});
// The existing global exception middleware wraps message arrays. The dedicated
// receipt controller sanitizes known service errors to code/retryable:false;
// only its 409 includes the fixed safe message. Pre-controller guard/validation
// failures can use the existing string-array shape on 400/404.
const receiptError = (status, errorName, codes, description, conflictMessage) => {
  const detail = {
    type: 'object', additionalProperties: false,
    required: ['code', 'retryable', ...(conflictMessage ? ['message'] : [])],
    properties: {
      code: { enum: codes }, retryable: { const: false },
      ...(conflictMessage ? { message: { const: conflictMessage } } : {}),
    },
  };
  const coded = { type: 'array', minItems: 1, maxItems: 1, items: detail };
  const body = {
    type: 'object', required: ['status', 'error', 'response'], additionalProperties: false,
    properties: {
      status: { const: status }, error: { const: errorName },
      response: { type: 'object', required: ['message'], additionalProperties: false,
        properties: { message: conflictMessage ? coded : { oneOf: [coded, { type: 'array', items: { type: 'string' } }] } } },
    },
  };
  return { description, content: { 'application/json': { schema: body } } };
};
const receiptErrors = () => ({
  ...commonErrors(),
  400: receiptError(400, 'Bad Request', ['baileys_receipt_invalid_request', 'baileys_receipt_unavailable', 'baileys_receipt_outcome_unknown'],
    'Invalid request or unavailable before invocation; outcome_unknown after invocation is nonretryable. Never automatically retry an unknown receipt.'),
  404: receiptError(404, 'Not Found', ['baileys_receipt_target_unverified'],
    'Missing, other-instance, deleted, outbound or malformed target; neutral and nonretryable.'),
  409: receiptError(409, 'Conflict', ['stored_owner_unproven'],
    'No exact persisted live-notify ownership proof in the current socket/account/readiness generation; nonretryable.',
    'Current account ownership of the stored message is unproven.'),
});

export function baileysEvidenceOperations(schemas, instanceParameter) {
  const post = (name, summary, description, body, responses) => ({ post: {
    tags: ['Calls & messages'], summary, description, operationId: name, parameters: [instanceParameter],
    requestBody: { required: true, content: { 'application/json': { schema: structuredClone(body) } } },
    responses,
  } });
  return {
    '/baileys/messages/getInteractiveResponse/{instanceName}': post(
      'getInteractiveResponse', 'Read bounded interactive response evidence',
      'Read-only existing instance-authorized local archive lookup by exact Evolution Message.id, not WhatsApp key.id. No query/live switch, socket, raw message input, provider call, form answers, payment inference or outgoing action. Noninteractive or unsupported response is null.',
      schemas.storedMessageRead,
      { 200: localSuccess('Bounded typed archived response, or null when unrecognized.', 'getInteractiveResponse', schemas.interactiveResult), ...commonErrors() },
    ),
    '/baileys/messages/getMessageEvidence/{instanceName}': post(
      'getMessageEvidence', 'Read archived message identity and playback evidence',
      'Read-only existing instance-authorized local archive lookup by exact Evolution Message.id. No query/live switch. Returns a bounded key with observed PN/LID/device fields and persisted playedAt when present; null is unknown. Does not infer native playedTimestamp or historical edit time, expose message bodies, or require a connected provider.',
      schemas.storedMessageRead,
      { 200: localSuccess('Stored bounded message evidence.', 'getMessageEvidence', schemas.messageEvidence), ...commonErrors() },
    ),
    '/baileys/messages/markPlayed/{instanceName}': post(
      'markPlayed', 'Mark one exact stored incoming message played',
      'Explicit existing instance-authorized receipt operation, no query parameters. Supply an exact archived incoming Message.id, with a matching persisted live notify proof from the current socket/account/readiness generation. History-only, imported, old-owner, restarted/reconnected or evicted-proof records are not eligible. No raw message key, inferred identity, or provider fallback. Group playback can be visible to others. Native completion with the same owner does not prove delivery, local status persistence or recipient playback. Do not retry an uncertain invocation automatically.',
      schemas.storedMessageRead,
      { 200: success('Native receipt operation completed; delivery and local status are not independently confirmed.', 'markPlayed', { type: 'null' }), ...receiptErrors() },
    ),
    '/baileys/messages/readStoredMessages/{instanceName}': post(
      'readStoredMessages', 'Mark exact stored incoming messages read',
      'Explicit existing instance-authorized receipt operation, no query parameters. All 1–100 unique archived incoming Message.id values must be valid in this instance and have matching persisted live notify proof from the current socket/account/readiness generation before one native invocation; no raw keys, and no partial target selection. Native provider execution is not an atomic delivery guarantee. History-only, imported, old-owner, restarted/reconnected or evicted-proof records are not eligible. Omit perChat (or false) to keep native privacy behavior. Explicit true requests chat-specific receipts, which may be group-visible even when global read receipts are off. Existing generic readMessages remains unchanged. Native completion does not certify external delivery or local status. No automatic retry of unknown outcomes.',
      schemas.readStoredMessages,
      { 200: success('Native read operation completed; delivery and local status are not independently confirmed.', 'readMessages', { type: 'null' }), ...receiptErrors() },
    ),
  };
}

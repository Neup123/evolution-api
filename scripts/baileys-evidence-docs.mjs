import fs from 'node:fs';
import path from 'node:path';

// One checked-in canonical runtime contract for the dedicated evidence routes,
// runtime OpenAPI projection and additive webhook evidence fields. Never import
// the native provider or a controller/server module from a docs generator.
export function loadBaileysEvidenceSchemas(root = process.cwd()) {
  const schemas = JSON.parse(fs.readFileSync(path.join(root, 'src/validate/baileys-evidence.schema.json'), 'utf8'));
  for (const name of ['storedMessageRead', 'readStoredMessages', 'interactiveResult', 'messageEvidence', 'connectionEvidence', 'groupMetadataBatchRequest', 'groupMetadataBatchResponse', 'pollVoteStoredRequest', 'pollVoteStoredResponse', 'publicationCapabilities', 'accountSelfDiagnosticRequest', 'defaultDisappearingModeResponse', 'newChatThreadCapResponse', 'communitySubgroupCountsRequest', 'communitySubgroupCountsResponse', 'privacyExceptionsRequest', 'privacyExceptionsResponse', 'observedStatusMutesRequest', 'observedStatusMutesResponse', 'storedLocationRequest', 'storedLocationRequestAcceptance']) {
    if (schemas[name]?.type !== 'object' || schemas[name]?.additionalProperties !== false)
      throw new Error('Missing closed Baileys evidence contract: ' + name);
  }
  return schemas;
}

// The native USyncQueryResultList index signature hides the selected protocol's
// exact fields from the declaration walker. For the pinned 7.4.0 provider this
// existing route selects only StatusData (WAUSync/Protocols/USyncStatusProtocol)
// and may return undefined, which Evolution's existing serializer maps to null.
// This is a response correction only: keep the frozen generic request unchanged.
export function baileys74AboutStatusResponse(nativeSchema) {
  const item = nativeSchema?.items;
  if (nativeSchema?.type !== 'array' || item?.type !== 'object' ||
      item.properties?.id?.type !== 'string' || item.properties?.pn?.type !== 'string' ||
      !item.required?.includes('id') || Object.keys(item.properties).sort().join(',') !== 'id,pn')
    throw new Error('Review the exact native fetchStatus response declaration before projecting StatusData');
  return {
    ...structuredClone(nativeSchema),
    type: ['array', 'null'],
    description: 'Provider About-text results (not status posts or audience). Null means the provider returned no result. Existing local snapshots may omit newer optional fields.',
    items: {
      ...structuredClone(item),
      properties: {
        ...structuredClone(item.properties),
        status: {
          type: ['object', 'null'], additionalProperties: false,
          description: 'Optional observed About record. Missing or null does not establish a visible status, audience, online state or expiry.',
          properties: {
            status: { type: ['string', 'null'], description: 'About text; empty string or null when absent or hidden.' },
            setAt: { type: 'string', format: 'date-time', description: 'Native Date serialized to ISO. Unix epoch sentinel is not proof of an observed About update time.' },
            emoji: { type: 'string', description: 'Optional emoji actually returned by the provider.' },
            duration: { type: 'number', exclusiveMinimum: 0, description: 'Reported duration in seconds after setAt; not seconds remaining or proof of expiry. Omitted if unknown or nonexpiring.' },
          },
        },
      },
    },
  };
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

const groupBatchError = (status, errorName, entries, description, allowGuardString = false) => {
  const details = Object.entries(entries).map(([code, message]) => ({
    type: 'object', additionalProperties: false, required: ['code', 'message', 'retryable'],
    properties: { code: { const: code }, message: { const: message }, retryable: { const: false } },
  }));
  const messages = { type: 'array', minItems: 1, maxItems: 1, items: details.length === 1 ? details[0] : { oneOf: details } };
  return {
    description,
    content: { 'application/json': { schema: {
      type: 'object', additionalProperties: false, required: ['status', 'error', 'response'],
      properties: {
        status: { const: status }, error: { const: errorName },
        response: { type: 'object', additionalProperties: false, required: ['message'], properties: {
          message: allowGuardString ? { oneOf: [messages, { type: 'array', items: { type: 'string' } }] } : messages,
        } },
      },
    } } },
  };
};

// A narrow manual provider-read contract; the native group batch type also
// carries raw membership and internal details which are deliberately not exposed.
export function baileysGroupBatchOperations(schemas, instanceParameter) {
  return {
    '/baileys/groups/groupMetadataBatch/{instanceName}': { post: {
      tags: ['Groups'], operationId: 'groupMetadataBatch', summary: 'Read verified metadata for selected groups',
      description: 'Explicit instance-authorized live provider read for 1–20 distinct exact full group JIDs. No query options, live/cache switch, global group listing, raw payload or participant output. Every requested group must have recent (at most one hour) verified membership evidence for this exact current connected owner before the batch is requested; only complete returned metadata with fresh self-membership proof may enter the minimized groups array. Missing, provider-error and truncated results remain separate, without guessed counts or partial membership claims. A positive size is included only from complete verified evidence, and unknown or native-default PN addressing mode is omitted. Each requested JID appears exactly once across groups, errors, truncated and missing, in request order within its category. Never infer ownership from matching digits in PN and LID. No local response or broader fallback; a successful request may naturally update the native provider cache/identity mappings. No sending, joining, membership change or delivery claim.',
      parameters: [instanceParameter], requestBody: { required: true, content: { 'application/json': { schema: structuredClone(schemas.groupMetadataBatchRequest) } } },
      responses: {
        ...commonErrors(),
        200: {
          description: 'Minimized fresh group summaries and explicit result gaps. A summary proves the connected account membership for this returned group; it is not a full membership roster.',
          headers: { 'X-Evolution-Data-Source': { description: 'Actual successful native provider batch read, never a local snapshot.', schema: { type: 'string', const: 'live' } } },
          content: { 'application/json': { schema: structuredClone(schemas.groupMetadataBatchResponse) } },
        },
        400: groupBatchError(400, 'Bad Request', {
          group_batch_invalid_request: 'Supply 1 to 20 distinct full group JIDs.',
          group_batch_unavailable: 'Group metadata batch unavailable.',
          group_batch_unverified: 'Group metadata result could not be verified.',
        }, 'Invalid body/query, unavailable operation or unverifiable provider result. No automatic retry or alternative provider operation.', true),
        404: error('Existing instance guard could not identify an authorized instance.'),
        409: groupBatchError(409, 'Conflict', { group_membership_unproven: 'Current group membership could not be verified.' },
          'Current instance/owner membership proof missing before native invocation; no query or group details returned.'),
      },
    } },
  };
}

// A single reviewed stored-parent operation, not a generic native argument
// adapter. Request/receipt schemas come from the same closed runtime JSON.
export function baileysStoredPollVoteOperations(schemas, instanceParameter) {
  return {
    '/baileys/messages/pollVoteStored/{instanceName}': { post: {
      tags: ['Calls & messages'], operationId: 'pollVoteStored', summary: 'Submit a vote on one verified current stored incoming poll',
      description: 'Explicit existing instance-authorized JSON-only mutation; no query options or raw native arguments. Use the exact Evolution archived Message.id primary row (not WhatsApp key.id) and 0–12 distinct exact option names. Empty selectedOptions explicitly requests removing the account’s previous vote. Only a verified standard incoming text V1/V3 poll with matching current live-notify observation and persisted original content is eligible. Direct LID, historical/import/old-owner or ambiguous parents, hidden/dynamic/quiz/image/disappearing polls are not admitted. Exact option list and original selectable count still apply. The selected PN/group and original author key come from the current verified parent; no caller recipient, key, alias, secret or option hash. Current account/socket/readiness scope, exact original parent and current group self/author membership must remain verified before common safety admission and final native submission. Native encryption uses only the internally verified archive secret, never caller input or a stale alternate-parent cache. Existing hard outbound safety, pacing and native gate remain in force. No queue, automatic retry, plaintext fallback or inferred local tally. A matched outgoing native submission ID is not a server ACK, delivery, confirmed vote/clear or recipient-app visibility claim.',
      parameters: [instanceParameter], requestBody: { required: true, content: { 'application/json': { schema: structuredClone(schemas.pollVoteStoredRequest) } } },
      responses: {
        ...commonErrors(),
        200: {
          description: 'The exact guarded native vote submission returned a matching outgoing key. Not a server ACK, recipient delivery, confirmed vote state or tally.',
          content: { 'application/json': { schema: structuredClone(schemas.pollVoteStoredResponse) } },
        },
        400: groupBatchError(400, 'Bad Request', {
          stored_poll_vote_invalid_request: 'Supply only a valid archived messageId and 0 to 12 distinct exact option labels.',
          stored_poll_vote_unavailable: 'Stored poll voting is unavailable before submission.',
          stored_poll_vote_outcome_unknown: 'The vote submission outcome is unknown. Reconcile before any retry.',
        }, 'Invalid request or unavailable before native submission; an unknown outcome after possible invocation is nonretryable and must be reconciled.', true),
        404: groupBatchError(404, 'Not Found', {
          stored_poll_vote_target_unverified: 'Stored poll unavailable.',
        }, 'Neutral unavailable or ineligible stored target; missing, other-instance, deleted or unsupported parents not distinguished.', true),
        409: groupBatchError(409, 'Conflict', {
          stored_owner_unproven: 'Current account ownership of the stored poll is unproven.',
          stored_poll_vote_parent_changed: 'The stored poll changed before submission. Review current state.',
        }, 'Current incoming owner proof unavailable or verified original changed before submission; no vote attempted, review current state.'),
        429: groupBatchError(429, 'Too Many Requests', {
          stored_poll_vote_safety_blocked: 'Existing outbound safety policy blocked this vote before submission.',
        }, 'Existing hard outbound safety blocked the vote before native submission; no automatic retry or override.'),
      },
    } },
  };
}

// Two closed current-account observations, not generic native invocation or
// a new permission, account-setting, quota or subscription operation.
export function baileysAccountSelfDiagnosticOperations(schemas, instanceParameter) {
  const errors = () => ({
    ...commonErrors(),
    400: groupBatchError(400, 'Bad Request', {
      account_self_diagnostic_invalid_request: 'Supply only an empty JSON object for this account self diagnostic.',
      account_self_diagnostic_unavailable: 'Current account diagnostic unavailable.',
      account_self_diagnostic_unverified: 'Current account diagnostic could not be verified.',
    }, 'Invalid closed body/query, unsupported or unavailable native operation (including same-owner disconnect, generation/socket replacement or deadline), or an unverifiable observed result. No fallback or automatic retry.', true),
    404: error('Existing instance guard could not identify an authorized instance.'),
    409: groupBatchError(409, 'Conflict', {
      account_self_diagnostic_owner_changed: 'The current account owner changed during the diagnostic.',
    }, 'A positively observed current account/instance identity change, or replacement of the authenticated service owner. No stale or other-owner result is returned; a same-owner reconnect or unproved current scope is unavailable (400), not an asserted different owner.'),
  });
  const post = (name, summary, description, response, successDescription) => ({ post: {
    tags: ['Account & privacy'], operationId: name, summary, description,
    parameters: [instanceParameter],
    requestBody: { required: true, content: { 'application/json': { schema: structuredClone(schemas.accountSelfDiagnosticRequest) } } },
    responses: {
      ...errors(),
      200: {
        description: successDescription,
        headers: { 'X-Evolution-Data-Source': { description: 'Actual verified current native provider read; no local/cache result or age inference.', schema: { type: 'string', const: 'live' } } },
        content: { 'application/json': { schema: structuredClone(response) } },
      },
    },
  } });
  return {
    '/baileys/account/fetchDefaultDisappearingMode/{instanceName}': post(
      'fetchDefaultDisappearingMode', 'Read current account default disappearing timer',
      'Explicit existing instance-authorized one fresh current Baileys provider read, JSON body exactly {}, no query, JID, other owner, cache selector or raw arguments. Reports the actual parsed native default timer duration in seconds (observed zero is off) and actual provider setting timestamp in Unix seconds, both nonnegative safe integers; missing or invalid observations are not zero. No per-chat expiry, timer setter, remote privacy change or sender permission. Native read may update local account-settings credentials via its existing creds.update synchronization, even when a late result cannot be returned; no new credential disclosure or proof of its persistence. Exact current service/socket/account owner/generation/instance remain verified before and after the provider read. One bounded 60-second API wait is not proof the native query or existing local sync was canceled. Outbound sendReady is independent; no cache/fallback or automatic retry.',
      schemas.defaultDisappearingModeResponse,
      'Observed default new-chat timer and provider setting timestamp, not per-chat expiry or a setting mutation.',
    ),
    '/baileys/account/fetchNewChatThreadCap/{instanceName}': post(
      'fetchNewChatThreadCap', 'Read current account new-chat thread cap observations',
      'Explicit existing instance-authorized one fresh current Baileys INDIVIDUAL_NEW_CHAT_THREAD provider read, JSON body exactly {}, no query, JID, other owner, cache selector or raw arguments. Only actual optional signed safe integer total/used quota values, exact bounded decimal Unix-second timestamp strings and known provider status labels. At least one observed known fact is required; absent/null is unknown, malformed recognized evidence is unverified. Negative numbers and timestamp strings with leading zeroes are preserved, not reinterpreted. No private subscription/free-text fields, derived remaining/unlimited/eligibility/reset time, message-cap fallback, upgrade or quota mutation, recipient admission or override of independent hard safety. Exact current service/socket/account owner/generation/instance remain verified before and after the provider read. One bounded 60-second API wait is not proof a late native query was canceled. Outbound sendReady is independent; no cache/fallback or automatic retry.',
      schemas.newChatThreadCapResponse,
      'Minimized observed thread-cap facts, not permission to send, inferred quota capacity or a subscription change.',
    ),
  };
}

// One reviewed current-community administrator counts read. The separate
// directory method reconstructs parent/flags and is not exposed here.
export function baileysCommunitySubgroupCountsOperations(schemas, instanceParameter) {
  return {
    '/baileys/communities/communitySubgroupCounts/{instanceName}': { post: {
      tags: ['Communities'], operationId: 'communitySubgroupCounts', summary: 'Read verified current community subgroup count observations',
      description: 'Explicit existing instance-authorized JSON-only read for one already known exact canonical parentJid. No query options, caller hint, arbitrary child, invite link, cache selector, global directory or raw arguments. Prior actual parent/community and admitted current self administrator evidence (exact owner-scoped cache, at most one hour old) is a prerequisite, never a result or fallback. Fresh exact communityMetadata must prove that same parent and current nonpending admin/superadmin before and after the one native parent-scoped communitySubgroupCounts call, with same current socket/account/readiness generation/instance and observed owner identity; three native GETs share one bounded 60-second API wait, not proof late provider query cancellation. Outbound sendReady is independent. No broader lookup or membership inference if proof is absent. Only actual returned count rows (at most 100 unique canonical subgroup JIDs distinct from the parent, nonnegative safe integer counts including observed zero). The parentJid is exact current request context, not independent child membership/relationship proof; empty native count rows are not an exhaustive directory, overall zero or community total. No member/owner identities, names, flags, invite metadata, derived sums, hidden counts or partial fallback. No joining, role mutation, directory admission, send permission or automatic retry.',
      parameters: [instanceParameter],
      requestBody: { required: true, content: { 'application/json': { schema: structuredClone(schemas.communitySubgroupCountsRequest) } } },
      responses: {
        ...commonErrors(),
        200: {
          description: 'Bounded actual current community subgroup count observations under verified administrator authority, not a complete directory, total, roster or membership grant.',
          headers: { 'X-Evolution-Data-Source': { description: 'Actual verified current native subgroup-counts read, never a local/cache result.', schema: { type: 'string', const: 'live' } } },
          content: { 'application/json': { schema: structuredClone(schemas.communitySubgroupCountsResponse) } },
        },
        400: groupBatchError(400, 'Bad Request', {
          community_admin_read_invalid_request: 'Supply only one valid full community parentJid.',
          community_admin_read_unavailable: 'Current community subgroup counts unavailable.',
          community_admin_read_unverified: 'Current community subgroup counts could not be verified.',
        }, 'Invalid closed body/query, unavailable operation or unverifiable native count observation. No raw data, partial result or fallback.', true),
        404: error('Existing instance guard could not identify an authorized instance.'),
        409: groupBatchError(409, 'Conflict', {
          community_admin_authority_unproven: 'Current community admin authority could not be verified.',
        }, 'Prior or fresh exact current community administrator/owner authority is unproven, changed or no longer current. No count result is returned.'),
      },
    } },
  };
}

// One reviewed self-account privacy exception observation, not an active
// privacy list, status-post audience or generic native method.
export function baileysPrivacyExceptionOperations(schemas, instanceParameter) {
  return {
    '/baileys/account/fetchPrivacyExceptions/{instanceName}': { post: {
      tags: ['Account & privacy'], operationId: 'fetchPrivacyExceptions', summary: 'Read bounded observed own privacy exception identifiers',
      description: 'Explicit existing instance-authorized JSON-only current self-account read for category last, profile, status (About privacy, not status-post audience), or groupadd. No query options, other-account identity, contact probe, alias, raw native args or cache selector. Exact reviewed private patched native callable and actual selected same native logger at fatal or silent level are required; default error-level logger is deliberately unavailable, with no configuration change implicit in this draft. One bounded current-owner native method invocation; its existing LID-first/explicit-refusal PN fallback is guarded before each actual GET and after the reply. No automatic application retry or broad provider fallback. The guarded branch validates the actual privacy/list container and rejects explicit list name mismatch; category is still exact request context, not proof the setting is active. Only version-backed actual parsed primary IDs, max 100 unique canonical bare PN/LID IDs, no alias/username/mode, native revision value, counts, completeness or inferred active audience. Native parser can omit unrecognized raw rows; an allowed empty array is only no observed returned rows, never proof nobody is excluded. The guarded branch skips native identity learning (unlike ordinary native method), not a new webhook or provider-setting mutation. Exact current service/socket/account owner/generation/instance and actual logger/function remain verified; outbound sendReady independent. No privacy exception mutation, status-audience replacement, recipient resolution or send permission.',
      parameters: [instanceParameter],
      requestBody: { required: true, content: { 'application/json': { schema: structuredClone(schemas.privacyExceptionsRequest) } } },
      responses: {
        ...commonErrors(),
        200: {
          description: 'Bounded actual parsed current own privacy-exception primary IDs for this category, not proof of an exhaustive or active list, status audience, contact association or permission to send.',
          headers: { 'X-Evolution-Data-Source': { description: 'Actual verified current native privacy exception observation, never a local/cache result.', schema: { type: 'string', const: 'live' } } },
          content: { 'application/json': { schema: structuredClone(schemas.privacyExceptionsResponse) } },
        },
        400: groupBatchError(400, 'Bad Request', {
          privacy_exception_read_invalid_request: 'Supply only one valid privacy exception category.',
          privacy_exception_read_unavailable: 'Current account privacy exception read unavailable.',
          privacy_exception_read_unverified: 'Current account privacy exception evidence could not be verified.',
        }, 'Invalid closed body/query, unavailable reviewed artifact or actual logger/current scope, deadline or unverifiable version-backed parsed result. No raw detail, alternative read or retry.', true),
        404: error('Existing instance guard could not identify an authorized instance.'),
        409: groupBatchError(409, 'Conflict', {
          privacy_exception_read_owner_changed: 'The current account owner changed during the privacy exception read.',
        }, 'A positively observed current account/instance identity change, or replacement of the authenticated service owner. No stale or other-owner result is returned.'),
      },
    } },
  };
}

// Local bounded native status-mute arrivals, not an account setting getter,
// provider query, generic native method, or externally subscribable event.
export function baileysObservedStatusMutesOperations(schemas, instanceParameter) {
  return {
    '/baileys/account/getObservedStatusMutes/{instanceName}': { post: {
      tags: ['Account & privacy'], operationId: 'getObservedStatusMutes', summary: 'Read bounded current local status-mute observations',
      description: 'Explicit existing instance-authorized JSON-only local observation read, required empty object, no query, target JID, other account or raw arguments. Returns at most 100 latest distinct exact primary canonical bare PN/LID/group IDs with the literal muted boolean actually observed at the physical current native status-mute.update event entry. No provider getter/query, setter, identity lookup, alias reconstruction, timestamp, cache fallback or persistence. The native event can reflect initial app-state synchronization and ignores REMOVE mutations; the result is latest recorded local arrival per retained ID, not server chronology, authoritative current remote setting or a complete mute list. An empty array means no retained observations in this verified current scope only, never no muted statuses or inferred false. Eviction or scope reset leaves prior observations unknown. Requires exact current selected Baileys instance/socket/account owner/generation and observed self identity; missing scope is unavailable. Outbound sendReady independent. No new webhook event, subscription, privacy audience resolution, send permission or delivery claim.',
      parameters: [instanceParameter],
      requestBody: { required: true, content: { 'application/json': { schema: structuredClone(schemas.observedStatusMutesRequest) } } },
      responses: {
        ...commonErrors(),
        200: {
          description: 'Bounded current local recorded status-mute arrivals; no authoritative remote, complete or active list, absence or default unmuted claim.',
          headers: { 'X-Evolution-Data-Source': { description: 'Current verified local in-memory event observations, never a provider read or freshness guarantee.', schema: { type: 'string', const: 'local' } } },
          content: { 'application/json': { schema: structuredClone(schemas.observedStatusMutesResponse) } },
        },
        400: groupBatchError(400, 'Bad Request', {
          status_mute_observation_invalid_request: 'Supply only an empty JSON object for status-mute observations.',
          status_mute_observation_unavailable: 'Current status-mute observations unavailable.',
        }, 'Invalid closed body/query or unavailable verified current scope. No inferred empty observation or alternative provider operation.', true),
        404: error('Existing instance guard could not identify an authorized instance.'),
        409: groupBatchError(409, 'Conflict', {
          status_mute_observation_owner_changed: 'The current account owner changed during the status-mute observation read.',
        }, 'A positively observed current account/instance identity change, or replacement of the authenticated service owner. No stale or other-owner result is returned.'),
      },
    } },
  };
}

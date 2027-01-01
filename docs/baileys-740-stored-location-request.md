# #198 eleventh checked stored location request (draft)

Base: API #212 `3d634b616e5e94c609b9a59a345e56b133c2f5b2`, exact reviewed Baileys 7.4.0. This adds one dedicated, explicit, individual request asking the recipient to **voluntarily share their location** in an already verified current incoming direct conversation. It is not a location getter, real-time tracking feature, device-permission bypass, automatic consent, location pin, recipient search, broadcast, group request, cold campaign, queued send or general raw native API. No real account, recipient, location disclosure, provider acceptance or deployment is claimed by this draft.

## Exact request and submission contract

`POST /message/requestLocation/{instanceName}` uses the existing per-instance and API key authorization guards. JSON only, body required and closed, with no query parameters. Supply exactly `messageId` (the Evolution archived primary row ID, ASCII `[A-Za-z0-9_-]{1,128}`, not a WhatsApp key, caller phone/JID or conversation alias) and literal `confirmRequest:true` (the operator's affirmative intent to send this request). Omitted, false or string confirmation is invalid. No raw fields, text, coordinates, provider recipient, arbitrary key, alias, quote, timing, template, campaign, group, LID or settings override.

```json
{
  "messageId": "synthetic-archive-id",
  "confirmRequest": true
}
```

This confirmation is not the recipient's consent to disclose a location. The native content is exactly the supported private `{requestLocation:true}` supplied internally; Baileys 7.4.0 `lib/Utils/messages.js:1253–1254` builds `requestLocationMessage:{ }` from non-nullish property presence. The same native operation already exists in 7.3.1, and its presence semantics mean even a native boolean false can produce an actual request. The dedicated API does not expose that native selector. It supplies no invented message text, location coordinates, permission request token, user interface or tracking state. The old generic documented description-only RequestLocation branch remains separate and unchanged. Existing `/message/sendLocation` sends a caller-supplied location pin (latitude, longitude, name and address), not this request; it remains unchanged.

Verified native submission returns HTTP 201 only with the minimized actual new native message ID:

```json
{
  "nativeMessageId": "synthetic-native-id",
  "submitted": true,
  "deliveryVerified": false
}
```

The ID must be the actual matching new native outgoing ID, distinct from the original message key, at most 100 UTF-16 code units, well-formed and without whitespace or C0/C1/DEL control characters. JSON Schema's length bound may count Unicode code points; the runtime additionally enforces the UTF-16 bound. No recipient address, original/provider key, archived location, coordinates, map link, raw native metadata, server ACK, delivery/read status, recipient display or proof of a later location share is returned. A successful request does not read or determine the recipient's current or future location; the recipient may voluntarily choose whether to respond.

## Current incoming evidence, warm scope and safety

Only the exact persisted selected incoming direct primary PN message from an actual current live native notify observation is eligible. The selected current reviewed 7.4.0 Baileys owner must itself have an exact canonical primary PN, with a different nonself recipient PN. The owner/account, physical socket, application/native send readiness, readiness generation, instance, current self identity and exact incoming archive key must match the independently observed physical event and persisted row. Its actual provider timestamp must be positive safe-integer Unix seconds, converted without a local time fallback, and must match the persisted timestamp exactly. Historical/imported/appended rows, a prior paired account, restart/reconnect/evicted or absent evidence, outgoing/deleted/ambiguous rows, direct LID targets and groups are not admitted. Incidental observed alternate LID/device and exact private current self-LID metadata may be present; they are privately compared as identity evidence, never normalized into an alternate recipient, exposed or used as a routing address. The destination is derived only from the exact verified canonical primary PN, not caller input, cached contact guesses, matching PN/LID digits or a provider alternate. The existing checked native lookup must freshly return exactly that one selected PN as present; no broad recipient lookup, alternate address, group or LID fallback is allowed. The current record and scope are checked again after pacing; a stale selection or changed parent/owner cannot silently redirect the request.

The new lane is strictly warm/ENGAGED under the existing effective outbound safety relationship classification, with actual current inbound evidence and no reliance on a durable historical engagement claim alone. The tracked same-instance, exact-PN last inbound time must be nonfuture and at least the exact observed parent time, and both must satisfy the effective dormant window. NEW/DORMANT, invalid or unproved inbound time, future/ineligible provider timestamp or changed scope fails closed even when ordinary outreach is disabled. A later policy/engagement check cannot extend the original parent-based admission deadline: use the earlier of the original and the newly verified deadline. Neither this feature nor operator confirmation overrides the existing suppression, sender protection, recipient pacing, rate, concurrency, failure circuit, quiet windows, hard number or effective scoped policy. No cold outreach claim, campaign-wide request, queued delivery, alternate sender or automatic retry.

The checked location request uses a dedicated non-text audit type (`request_location`) and domain-separated semantic hash invariant across selected incoming parent IDs for the same exact instance/recipient (not a fabricated text body or typing similarity). Existing hard duplicate policy is preserved: this sensitive lane blocks a matching accepted request for the larger of the reviewed default 30 seconds and valid effective duplicate window (1–86,400 seconds), even when ordinary text duplicate filtering is disabled. An invalid configured window is unavailable, not silently overridden. Earlier unresolved pending, delivery-unknown or other ambiguous checked audit state (including an apparent SENT with no actual sentAt) requires reconciliation, not another native invocation or automatic replay. Cleanup retains unresolved proof and keeps matching confirmed SENT audit evidence for the configured retention and at least 24 hours from actual sentAt; the ordinary legacy audit cleanup behavior is unchanged. No new reconciliation override or local reset is provided by this route. Retention of unresolved proof is durable and fail closed; this draft does not claim that an archived legacy generic textless request is retrospectively identified or that a receipt proves delivery, and no operator reconciliation result is invented. The checked lane requires the actual PostgreSQL transactional admission gate (other providers or unavailable transaction support are not admitted); there is no nontransactional fallback. Existing pacing and native send readiness remain, but the checked content skips both ordinary text mutation and the cumulative mistake stream; there is no invented visible or audit typing text. After pacing, re-read the current effective engagement policy and exact selected parent, then synchronously assert current owner/parent and the nonexpired deadline immediately before the actual native send. Only this invocation marker establishes that native submission could have happened. The returned native content must be the actual location-request variant, with a matching direct outgoing PN key, distinct new bounded native ID and known non-error status; no other message variant, group participant or mismatched address qualifies. A returned native key is not itself a delivery receipt.

The initial common safety audit remains PENDING during native and local archive/integration processing. The dedicated finalizer uses the same PostgreSQL per-instance advisory transaction lock, checks the exact instance/recipient, semantic type/hash and still-PENDING reservation, and records SENT with actual accepted native ID and sentAt only after the actual native receipt and current local completion proof. Synchronous owner/parent checks before and after the update fence the transaction; failure before commit rolls back to the unresolved durable reservation. The in-flight release is performed once; no second finalization, forced failure write or replay follows an ambiguous finalization. If scope becomes stale after a successful commit, the known native submission audit remains intact but the stale HTTP success is suppressed. An ambiguous native result or owner change after invocation stays unknown to the caller, never a known-unsent retry hint.

## Expected safe failures

Known failures preserve the existing global exception envelope (`response.message` detail with `retryable:false`) and fixed safe codes; no raw provider errors, private target IDs or location details.

| HTTP | Fixed safe code | Meaning |
| --- | --- | --- |
| 400 | `stored_location_request_invalid_request` | Supply only one archived messageId and confirmRequest: true. |
| 400 | `stored_location_request_unavailable` | Current location request unavailable. No request was sent. |
| 400 | `stored_location_request_outcome_unknown` | The location request outcome is unknown. Reconcile before any retry. |
| 404 | `stored_location_request_target_unverified` | The selected incoming message or its exact recipient could not be verified. |
| 409 | `stored_owner_unproven` | The selected incoming message was not verified from the current connected account and connection generation. No request was sent. |
| 409 | `stored_location_request_parent_changed` | The selected incoming message or its current owner proof changed. No request was sent. |
| 409 | `stored_location_request_engagement_unproven` | Current eligible inbound engagement could not be verified. No request was sent. |
| 409 | `stored_location_request_reconciliation_required` | An earlier location request has an unresolved outcome. Reconcile it before another request. |
| 429 | Existing approved hard-safety code (including duplicate_message) | Outbound message blocked by the instance automation safety policy. |

Existing authentication/instance guard failures remain. Approved 429 detail may include the actual safe nonnegative integer retry delay; that is not permission to automatically replay a consent request. Missing/mismatched acceptance, post-invocation owner replacement or unknown outcome cannot be represented as a successful response or definite non-delivery. Do not retry an unresolved/unknown submission automatically.

## Deliberate compatibility and verification boundary

The existing generic 135 methods and request fingerprint, legacy generic native message behavior and location-pin route remain unchanged. No new webhook event name or AsyncAPI event contract is introduced; existing ordinary native message archive/audit/event pipelines retain their own behavior and authorization. The generated runtime OpenAPI overlay adds only the checked individual route with a closed JSON-only body, and authoritative native OpenAPI/AsyncAPI and generic request metadata remain unchanged. The separate standalone HTML viewer and downstream UI/n8n integration require their own review. Focused synthetic contract, route, current-owner/native and safety tests are intended to verify the specific local boundaries; no actual location tracking, sharing, real WhatsApp request, connected provider/recipient delivery or production release is claimed.

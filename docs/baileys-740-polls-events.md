# #198 bounded individual poll/event creation (draft)

Base: API #204 `e5a7102aedb057839335376ba3af26b1c064db5d`; exact native Baileys 7.4.0. This slice extends the existing typed individual poll send, and adds a bounded individual event creation operation. It does not expose a new generic socket/protobuf method, payment, form, location/call-link, campaign cold-send, history-sync or stored-parent edit/vote. The reviewed 135 generic Baileys methods and public request fingerprint remain unchanged. No Evolution upstream merge, license registration or heartbeat, production dispatch/settings change, provider test send, or delivery claim.

## Existing poll route, two explicit optional capabilities

`POST /message/sendPoll/{instanceName}` retains the existing instance guards, request fields, valid ordinary poll path and separately feature-gated linked-image-poll path. Previously malformed question/choice/count data is now explicitly rejected before transport rather than left to native warnings. `allowAddOption` and `correctAnswer` are typed optional fields, not arbitrary native message JSON. The existing required `number`, `name`, `selectableCount`, `values` are not silently replaced or defaulted. The count is an integer from zero through the actual number of unique options; the existing 2–10 choice range remains. The typed nonblank question and option limits follow the native maximum of 255 and 100 characters respectively. The question may contain newline/tab; option labels may not contain control characters and duplicate visible labels after trimming are rejected without rewriting the chosen text. Keep existing poll/image options distinct.

New field presence (even `allowAddOption:false`) requires JSON, never a guided-form submission. Omitted options or explicit JSON false alone use the existing legacy response/path. An advanced request is closed: a full canonical PN JID or ordinary group JID with `allowAddOption:true` (no new LID target) or a canonical numeric `@newsletter` JID with `correctAnswer`, exact question/options/count, optional text content type, existing bounded delay and settings-template selection. No image hashes, linked message ID, quote, mention expansion, raw metadata or caller secret. Example synthetic ordinary request:

```json
{
  "number": "120363000000000001@g.us",
  "name": "Which time works?",
  "selectableCount": 1,
  "values": ["Morning", "Evening"],
  "allowAddOption": true
}
```

A quiz instead uses the actual channel JID and the exact option string in `correctAnswer`; its selectable count is 1 and it cannot add options. No inferred answer or automatic truncation/normalization.

Native 7.4's `PollMessageOptions` and message generator validate quiz `correctAnswer` against the exact `values` string, require single selection, and prohibit adding options to a quiz. `allowAddOption` uses native V6 when applicable; the channel quiz uses native single-select V3. The native `validatePoll` function warns for some content problems rather than refusing all of them, so the individual typed producer validates the admitted input before invoking the existing safety/transport path. A native creation shape is not proof that the provider or recipient app supports every feature.

A channel quiz is a distinct explicit publication to a canonical channel JID and remains behind the existing **off-by-default** `EVOLUTION_NATIVE_NEWSLETTER` feature gate, verified current channel owner/admin and hard outbound safety. The route does not turn on the flag, infer ownership or recipient, silently downgrade a quiz, or invite automatic replay of native unknown outcomes. New text-poll options do not activate campaign or image-poll behavior. A PN input is the full JID with 2–15 digits and a nonzero first digit; unresolved numbers, usernames and new LID-addressed advanced/event targets are refused until exact current-owner proof is supported. Legacy LID polls remain on their existing path. New ordinary-group publication requires fresh exact current self-membership and an explicitly known noncommunity/nonannouncement group; no inference from equal PN/LID digits, stale membership or unknown group type. A selected PN must be returned as the exact single existing PN by the current native socket read (no legacy contact cache or alternate identity). The stored current account/socket/generation and observed own LID stay fenced through preflight, presence/pacing and final native invocation. Ordinary-group membership is freshly checked before admission and again before transport; a pending join, owner change, mismatched group or unverified group type refuses the operation.

## Individual event creation

`POST /message/sendEvent/{instanceName}` uses a closed typed request and the existing per-instance and outbound safety path. An actual offset-aware `startDate` (explicit `Z` or numeric offset) converts to a native `Date`; there is no server-local timezone inference or guessed IANA timezone. An optional `endDate` must not precede the start. Gregorian calendar/clock values are checked before transport; whole seconds only (one to three fractional zeros permitted), local Gregorian year 1970 or later and nonnegative UTC epoch, no unknown `-00:00` or offset greater than ±14 hours. `number` is a full canonical PN JID or ordinary group JID of at most 100 characters (no new LID target), `name` a nonblank string up to 100, optional `description` up to 2048 characters (newline/tab allowed). Optional `extraGuestsAllowed` is a boolean, `reminderOffsetSec` a nonnegative safe integer in seconds before the event, and existing optional `delay` (0–40000 ms) and `settingsTemplateId` remain subordinate to hard outbound safety. Omitted fields are not invented. Example synthetic JSON request:

```json
{
  "number": "120363000000000001@g.us",
  "name": "Synthetic meeting",
  "startDate": "2027-01-02T10:00:00+02:00",
  "endDate": "2027-01-02T11:00:00+02:00",
  "extraGuestsAllowed": false,
  "reminderOffsetSec": 900
}
```

Neither event creation nor a returned native message indicates reminders were sent, accepted by the recipient, or attendance recorded.

The event is only the new message content; no edit, cancel, attendee notification, location, call link, schedule-call flag, raw key, message secret, arbitrary protobuf, or campaign queue is admitted by this typed operation. Unknown send outcome must be reconciled, not automatically retried.

## Response and error boundary

New advanced text/quiz polls and typed events return HTTP 201 only with the exact bounded native observed outgoing key (required actual `id`, `remoteJid`, `fromMe:true`, optional observed key evidence) and literals `accepted:true, deliveryVerified:false`. The returned remote JID must match the requested recipient; the key is not a request echo or a guessed provider message ID. No raw message content, secret, encoded answer or arbitrary provider result in the new receipt. Ordinary/image polls without advanced options retain their existing legacy response, including existing admitted linked-image queue behavior. A 201 for a new advanced/event operation does not guarantee recipient delivery/display.

Malformed typed input is refused with `400 Invalid typed poll request` or `400 Invalid typed event request`; unsupported integration/feature, authorization and current sender policy remain enforced. Existing safety and concurrency limits cannot be weakened by request flags. `baileys_connection_unavailable`, `typed_recipient_unverified` and `typed_group_unverified` are known pre-transport refusals; `baileys_operation_failed` is a safe fixed refusal/unavailable error and not a retry instruction. A mismatched or unavailable accepted-message key is a post-acceptance uncertainty (`post_acceptance_failed`), not permission to resend. Native `delivery_unknown` is nonretryable. Inspect the original outcome before any manual decision; no automatic replay or queue fallback for the new advanced/event operations. New typed publication logging uses fixed diagnostics rather than the full native message/key material or arbitrary provider error. Existing raw-compatible archive/webhook behavior is not replaced by a new raw HTTP result.

## Generated contract and existing event evidence

The existing runtime OpenAPI generator supplies the typed `/message/...` route schemas in `docs/runtime-routes.json`, merged into the served API contract. `docs/openapi.yaml` retains the separate generated Baileys method registry and manual paths, so the 135 reviewed generic request metadata and earlier #198 dedicated route contracts remain unchanged. The generated individual route schemas reflect actual runtime validation; the existing poll legacy guided-form schema excludes the two new fields (including explicit false), and the new event route is JSON-only. Cross-field recipient/owner/transport conditions that require current state remain documented and enforced by the service, not an assertion that JSON schema alone can authorize sending.

The authoritative AsyncAPI YAML describes the optional existing raw-compatible native `pollCreationMessageV3`, `pollCreationMessageV6` and `eventMessage` variants inside `MessageContent`. This clarifies shapes actually carried in the existing message events; it creates no new event producer, raw admission, credentials/secret field, authoritative recipient vote, attendance, reminder or delivery signal. Native event times are observed Unix seconds, not the HTTP input date string. Existing raw compatibility is retained. The vendored standalone HTML viewer has not been refreshed; use authoritative YAML for these additions and all previous #198 evidence fields until the exact renderer refresh is completed.

## Explicit remainder

The 7.3.1 reviewed generic API already had certain poll/add-option/vote and event-response/creation forms. This slice does not widen that compatibility surface or convert it into a newly certified stored-parent API. The existing generic `sendMessage`/`relayMessage` ingress now explicitly refuses high-level new poll-field presence (`allowAddOption`, `correctAnswer`, `hideParticipantName`), new `eventEdit`, `editCaption` and `comment`, and identifiable raw quiz/advanced-poll or encrypted/plaintext event-edit replacement equivalents, before socket or outbound safety access. The earlier raw list/buttons and raw send restrictions remain, and ordinary legacy poll/event content and historical quote metadata are not scanned as new actions. Use the reviewed individual poll route for its two admitted options; hide-participant polls and parent edits remain unadmitted in this slice. This is a narrow guarded-ingress restriction, not a claim that every separately existing low-level protocol route has been certified. The generic request metadata remains byte unchanged.

Stored-parent vote/add-option/event edits and cancellation are deferred. They require a separate exact current-owner archived parent proof, verified option identity/state and secret availability; caller-provided WhatsApp key, raw aliases, guessed parent choice or a historical row alone are not authorization. Do not invent a local API based on native capability names. The remaining typed group/community/business/contacts/privacy/media/status/forms/payment features and optional VoIP group voice are separate #198 reviews. No campaign type enablement or live WhatsApp acceptance is part of this slice. No build or test pass is claimed by this document; focused authored fixtures and eventual human/provider acceptance remain separate.

Downstream n8n remains a separate draft after the approved API contract. Its verified 4.4.6 executor `nodes/EvolutionApi/execute/messages/sendPoll.ts` already calls the typed poll path with JSON but hardcodes selectableCount 1 and has no advanced fields. Preserve valid saved workflows, align the 2–10 option checks and make new flags explicitly opt-in; add the event creation operation separately from webhook event configuration. Do not silently add quotes or unsafe recipient fallbacks to advanced calls, infer delivery from the minimized receipt, or publish a package in this slice.

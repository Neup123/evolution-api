# #198 fifth bounded checked text poll and publication support (draft)

Base: API #206 `494691145fec841bf692be0a38b4951ffdea3d66`, exact Baileys 7.4.0. This adds a dedicated checked ordinary text-poll route and an authenticated, bounded implementation-support indication for the new individual publication controls. Existing legacy `/message/sendPoll/{instanceName}` request, form, ordinary/advanced/quiz/image behavior and result contracts are not replaced. The reviewed 135 generic Baileys methods and their request fingerprint remain unchanged. No campaign cold-send, dispatch, upstream merge, license/heartbeat, provider test or production action.

## Checked individual text poll

`POST /message/sendTypedPoll/{instanceName}` admits only the closed JSON request for an already resolved full canonical PN JID (`[1-9][0-9]{1,14}@s.whatsapp.net`) or exact ordinary group JID (digits with optional `-digits`, ending `@g.us`). No query parameters or form payloads are accepted. It is not a provider method selector or a form extension. New direct LID, newsletter, broadcast, unresolved display number, raw recipient or alias substitution are not admitted. It does not accept `contentType`, a quiz answer/`correctAnswer`, linked/image option, quote/parent, caller-supplied message ID, message secret, mentions, arbitrary protobuf or campaign queue. Existing valid legacy poll paths including their historically supported recipients are unaffected.

Example synthetic request:

```json
{
  "number": "120363000000000001@g.us",
  "name": "Which time works?",
  "selectableCount": 1,
  "values": ["Morning", "Evening"],
  "allowAddOption": false
}
```

The required nonblank question (at most 255 UTF-16 code units), 2–10 nonblank distinct option labels (at most 100 UTF-16 code units each) and required integer selectable count (0 through actual option count) are checked using the current typed validators; well-formed Unicode is required (no lone UTF-16 surrogate that could collapse distinct labels to the same encoded hash); label text is preserved rather than rewritten and ambiguous visible duplicate labels after trimming are rejected. This extra checked-only Unicode boundary does not change legacy poll behavior. A valid standard text poll uses a native standard variant with omitted/false `allowAddOption`; explicit true requests the native add-option variant. Do not silently force true merely to route through the checked path. Optional existing `delay` (integer 0–40000 ms) and nonblank `settingsTemplateId` (up to 128 characters) never relax hard number limits. No defaults invent quiz answers, image content, or a recipient.

The actual checked handler uses the existing native poll validation and safe outbound path, not the legacy fallback path. The current exact recipient/current account owner/socket/readiness generation must remain verified; a group requires fresh exact self-membership in an explicitly ordinary group, not an unknown community/announcement group. The route uses the existing hard Automation Safety, per-instance pacing, number limits, native final recipient/owner proof and synchronous guard immediately before actual native invocation. No queue, silent alternate destination, fallback to image/quiz/raw/plain text, resend or automatic retry when acceptance is uncertain. This is native Baileys individual publication behavior, not campaign dispatch.

HTTP 201 returns only the same safe checked individual receipt shape used by the typed event path:

```json
{
  "key": {
    "id": "synthetic-native-poll-id",
    "remoteJid": "120363000000000001@g.us",
    "fromMe": true
  },
  "accepted": true,
  "deliveryVerified": false
}
```

The key is the actual outgoing native key for the same selected recipient, with only admitted observed optional key metadata. Before the common safety audit may mark the checked direct publication as `SENT`, the native result must match the same current socket/account/readiness generation and recipient, be outgoing, contain an actual message ID of at most 100 UTF-16 code units without whitespace or control characters (runtime is stricter than JSON Schema code-point length), and have a known non-error native status (including `PENDING`). The key is copied before mutable archive/integration processing; the same new check also applies to the already checked direct event and add-option paths, without changing valid legacy or channel quiz behavior. A malformed/mismatched or uncertain native result is not classified as known-unsent or falsely counted as sent. It is not echoed caller data or provider/recipient delivery/read/display, proof of option-add behavior on every recipient device, votes, or aggregate state. The existing guarded native error responses remain non-bypassable; malformed input is a fixed `Invalid typed poll request` 400, an unsupported instance is a fixed `Checked text polls require a WhatsApp Baileys instance` 400, and known pre-invocation refusal is distinct from possible acceptance. The checked text-poll controller independently verifies the same authenticated monitor service and repeats the bounded ID/no-whitespace check after the operation; replacement, missing or mismatched native result is `post_acceptance_failed` with `retryable:false`. No automatic replay. Reconcile any `delivery_unknown` or `post_acceptance_failed` instead of retrying automatically. Existing unauthorized/instance and rate-limit failures are retained.

## Existing connection state: implementation support, not send authorization

The existing authenticated `GET /instance/connectionState/{instanceName}` is reused rather than adding a broad generic native method or public unguarded health endpoint. Its existing `instance.baileys` current observed connection evidence and `sendReady` remain independent. Publication support is a separate optional sibling `instance.baileysPublications` from the exact selected implemented Baileys service. The closed shape is:

```json
{
  "checkedTextPoll": true,
  "checkedEvent": true,
  "pollAddOption": true
}
```

All three boolean fields are required inside that optional object. `checkedTextPoll` and `checkedEvent` indicate actual reviewed implementation support for the named individual routes; `pollAddOption` indicates support for explicit add-option at checked text-poll creation, requires `checkedTextPoll`, and does not authorize an archived poll mutation. Missing, malformed, contradictory or all-false support is omitted; there is no version-string-only inference, guessed capability from a generic method registry or default-true compatibility fallback. The existing MessageRouter and InstanceRouter are mounted with the same instance authorization guard set; the controller also requires the actual Baileys implementation's explicit checked support signal and corresponding callable typed methods. Missing or malformed support data must not be interpreted as capability, just as a reported true bit must not establish current sender authorization, selected recipient eligibility, hard rate/quiet-window allowance, feature approval, or a delivered message. A disconnected supported implementation may truthfully advertise implemented controls while still not being send-ready. The browser/operator must verify the live exact current instance and use only explicit operator gestures; the real mutation repeats all current server-side checks. No generic role/capability inference or auto-execute is granted by this read.

## Contract and remaining evidence

The canonical runtime request schema and closed shared capability schema drive the generated runtime OpenAPI overlay. There is one new route and the existing connection-state response adds only the optional bounded sibling. No changed generic request/allowlist or existing webhook event/fields: the prior native V3/V6/standard poll and event content evidence remains descriptive, not a delivery or recipient behavior guarantee. The standalone HTML viewer is a prior render; its standalone refresh is separate. Downstream n8n still requires a separate reviewed typed route selector and preservation of existing workflows; no package publication now. Manager may consume the explicit support indication and exact readiness separately for a later safe composer flow; no deployment or live test is authorized here.

Synthetic source fixtures check the closed schema, safe route dispatch and actual native content/fences with fake dependencies. They are not actual recipient/provider acceptance, full connected policy/rate/visibility, full build/test, or release approval.

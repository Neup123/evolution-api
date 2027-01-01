# #198 fourth bounded stored poll vote operation (draft)

Base: API #205 `e770d067cbd619801b40f164b665b17413711293`, exact Baileys 7.4.0. The stored vote is one new dedicated individual action and is not a new generic socket/protobuf method. The existing 135-method registry and reviewed request fingerprint remain unchanged. No campaign cold-send, sender-window or dispatch change, no license, heartbeat or upstream merge, no live provider/recipient test.

## Explicit vote on an eligible stored incoming poll

`POST /baileys/messages/pollVoteStored/{instanceName}` uses the existing per-instance instance and API key authorization guards. It is an explicit JSON-only mutation, not a local read or an arbitrary native method invocation. No query parameters, live/cache switch, raw payload, method selector, caller-selected destination, WhatsApp key, alternate JID/device, option hash or message secret. The closed request is `{messageId, selectedOptions}`:

```json
{
  "messageId": "synthetic-stored-poll_1",
  "selectedOptions": ["Morning"]
}
```

`messageId` is the exact Evolution archived `Message.id` primary row identifier, not the WhatsApp message `key.id` or outbound vote ID. `selectedOptions` is always present, 0–12 distinct nonblank exact option labels of at most 100 UTF-16 code units, without control characters or malformed UTF-16. Labels must match the verified original poll exactly; the actual original selection count (0 means unrestricted) still limits the choice. No invented answer or trimming/remapping a selection. An explicit empty array requests removing the connected account's previous vote; omission is invalid. The new operation does not certify the resulting server-side vote state, even for an empty selection.

Only an eligible current live-notify incoming standard text poll is admitted: actual original direct V1/V3 poll creation with a nonblank question and 2–12 distinct exact option names and known selectable count, the content/key digest observed on the current live incoming notification before asynchronous receipt processing and matched to the exact persisted original, and exact receiving account/instance/socket/readiness generation evidence. No old-owner/restarted/reconnected/history/import-only or evicted current proof. The bounded current evidence (at most 1024 rows) holds only normalized digests, not the secret. A contradictory observed poll digest invalidates the retained vote proof without granting a new vote by replacing the earlier observation; ordinary stored read/play receipt key behavior remains separate. Missing, deleted, other-instance, outbound, unsupported, ambiguous/wrapped/mixed-body, quiz, image, dynamic/hidden-participant, shuffled, legacy encrypted-key or disappearing/time-limited poll records do not become authorized native parents. Direct LID chat targets are not newly admitted; only supported exact full PN/group recipients under the existing hard safety policy. A group poll must carry its exact observed incoming author identity, never an externally chosen participant or inferred same-digits PN/LID alias. Current exact self and original other-author membership must both be verified before safety admission and at the final native boundary using fresh native metadata of the exact ordinary group. Community, community-announcement, pending-join and unproved group types are not admitted. Direct votes use the verified current incoming canonical PN parent and cannot target the connected account itself; they are not a fresh arbitrary-number lookup.

## Current parent and transport scope

The server derives the destination and native incoming parent key from the verified stored original. The proof binds exact observed parent identity, poll variant/question/options/count, original stored content and its validated message-secret fingerprint. It is evaluated with the current exact local archive row and the native parent lookup; recheck the same parent and account before safety admission and immediately before native submission after existing pacing. A changed parent or current connection is not authority to substitute another poll, recipient or account. The internal 32-byte archive secret is server-derived only from the same final verified parent for native encryption, never caller input, public result or diagnostic output. Common outbound safety sees the secret-free vote request. The final asynchronous parent proof leaves only a private verified 32-byte copy; a synchronous guard immediately inside the actual native invocation checks the same socket, account/readiness generation and observed owner identity again, and only then attaches that copy. Thus neither an intervening same-socket owner change nor a stale native message-secret cache/alternate lookup can silently choose another parent or account. Native may perform its own existing protocol encryption/address resolution; the application does not guess alternate recipient identity or bypass original parent proof.

The vote uses the existing guarded outbound safety, pacing and native send boundary; no queue, auto-retry, fallback to plaintext, alternate provider/action, or exemption from hard number limits. The same optional synchronous native-owner fence also closes the awaited-to-actual invocation gap in the new typed event/add-option poll/channel quiz paths from #205; unchanged legacy paths retain their existing contract. The new targeted fixture checks same-socket owner loss between the final asynchronous guard and actual invocation, not a repeat of the prior creation suite. Existing privacy/provider behavior still applies to an actual vote. A group or chat recipient may see a vote under native WhatsApp behavior; API success is not a vote tally or recipient visibility guarantee.

## Minimized result and failures

On HTTP 200 the exact closed response is:

```json
{
  "method": "pollVoteStored",
  "result": {
    "nativeMessageId": "synthetic-submitted-vote-id",
    "submitted": true,
    "deliveryVerified": false
  }
}
```

The native message ID is the actual returned matching outgoing vote ID, not the original archived poll ID, and is bounded to 1–100 UTF-16 code units without whitespace/control characters. Before the common safety audit may mark the submission as sent, the actual native result must still belong to the same current owner, have a new outgoing `fromMe` key for the exact target, a known non-error native status (including `PENDING`), and a returned poll-update parent matching the exact original ID, destination, direction and author. A missing, malformed, mismatched or unverified result after invocation is marked uncertain by the existing audit path, not known-unsent. HTTP success means the guarded native submission returned that bounded matching evidence; not a provider server ACK, recipient receipt, confirmed new aggregate, local vote-state persistence, proof of removal, or verified recipient-app rendering. No original/returned raw message, option labels, author/recipient key, secret, encoded/encrypted content, or arbitrary native result is exposed. There is no automatic replay of a possibly accepted mutation.

| HTTP | Fixed safe code | Meaning |
| --- | --- | --- |
| 400 | `stored_poll_vote_invalid_request` | Invalid closed input or nonmatching option/count; supply exact archived ID and allowed option labels. |
| 400 | `stored_poll_vote_unavailable` | Known unavailable before submission. |
| 400 | `stored_poll_vote_outcome_unknown` | Native submission or its matching receipt could not be established; reconcile before any retry. |
| 404 | `stored_poll_vote_target_unverified` | Neutral stored poll unavailable; no existence/other-instance/type details. |
| 409 | `stored_owner_unproven` | Current physical receiving account/generation evidence unavailable. |
| 409 | `stored_poll_vote_parent_changed` | Verified parent/current state changed before submission; review current state, no vote attempted. |
| 429 | `stored_poll_vote_safety_blocked` | Existing hard outbound safety policy blocked this vote before submission. |

Known route failures use the existing global exception envelope `response.message` with the fixed safe code/message and `retryable:false`; no raw provider errors, internal secret or retry-delay field. Existing authorization/instance guards and unexpected failures keep their established errors. An unknown or malformed response or replaced service instance cannot be reclassified as definitely not submitted.

## Contracts, Manager and remainder

The shared canonical runtime JSON defines `pollVoteStoredRequest` and `pollVoteStoredResponse`. Generated OpenAPI adds exactly one dedicated path, outside the generic methods manifest. Existing generic routes and prior dedicated route contracts remain unchanged; the reviewed 135 generic request hash is `da6aac5990fc2e21c3578653484e426e9023f1b6ca85eef7e075e041f99d4594`. Existing `pollUpdateMessage` raw-compatible event data remains in the authoritative AsyncAPI; no new webhook event, tally, raw secret, vote receipt or evidence-field guarantee is invented. The standalone HTML viewer remains a prior render; full renderer refresh is still separate.

Manager #18 `dbdb42d357b39ac57d81a3e06571343a6d2856e1` is a separate read-only archived evidence/card enhancement (the API stack will pin it in a separate gitlink-only step); the vote route does not add a vote button, local permission assertion, new Manager send capability or deployment. The existing legacy generic native poll-vote/add-option/event-response forms do not acquire a newly certified stored-parent proof from this slice. Dedicated add-option, own event edit/cancel, attendance/notification actions, image/quiz/hidden/dynamic votes, direct LID votes without current authoritative mapping, and other #198 capabilities remain separate. No human/live provider acceptance or full build/test pass is claimed by this document. The single static contract fixture checks generated shape and exclusion of raw fields; actual proof and guarded submission have separate synthetic source fixtures.

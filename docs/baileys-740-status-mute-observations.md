# #198 ninth bounded current local status-mute observations (draft)

Base: API #210 `ee8c3cbe5bed584248247bfbf6c286ca9abfc1c4`, exact Baileys 7.4.0. This adds one dedicated read-only snapshot of retained local native status-mute event observations for the verified current account owner. It does not expose a provider getter (none exists in this native version), admit the native setter, change privacy or status visibility, infer a recipient audience or effective mute list, expose a new webhook subscription, or widen the generic native registry.

## Exact scoped request

`POST /baileys/account/getObservedStatusMutes/{instanceName}` uses the existing per-instance and API key authorization guards. Required JSON body is exactly `{}`. No query, form, target JID, other account, contact search, alias/mapping request, raw native arguments, provider/cache selector or implicit mutation. The selected current native Baileys service and its physically current open socket, account owner, instance, generation and observed self identity are required; missing or changed scope cannot return stale observations. Outbound sendReady is independent.

A verified HTTP 200 has `X-Evolution-Data-Source: local`, never `live` or a claim that the observations represent current remote state. Synthetic example:

```json
{
  "method": "getObservedStatusMutes",
  "result": {
    "observations": [
      { "id": "12025550123@s.whatsapp.net", "muted": true },
      { "id": "900001@lid", "muted": false }
    ]
  }
}
```

At most 100 distinct exact primary canonical bare identifiers are retained, ordered by the ledger's local arrivals, with the most recent admitted arrival for each ID. IDs are bounded canonical PN (2–15 E.164 digits, first digit nonzero, plus `@s.whatsapp.net`), LID (1–80 digits, first digit nonzero, plus `@lid`), or full group JID (digits with optional hyphen followed by digits plus `@g.us`), at most 100 characters; no whitespace, device suffix, hosted address, broadcast, username, contact display name or inferred alias. Matching PN/LID digits do not establish identity. The literal boolean `muted` is the actual admitted event value, including explicitly observed false, never a default. No timestamps, version, raw app-state mutation, count, completeness, remote/current flag, read age or inferred recipient/audience is returned.

## What was observed, and what was not

Exact native 7.4.0 `lib/Types/Events.d.ts` defines `status-mute.update`. The existing `lib/Utils/chat-utils.js` emits this event with primary `id`, optional `idAlt` and literal boolean `muted` when processing an admitted `userStatusMute` app-state action. The native producer normalizes certain person IDs before event emission and can attach an optional local alias. The application preserves only the exact **emitted primary ID** that passes the closed canonical bound and the literal boolean; it does not retain `idAlt`, normalize the emitted value again or reconstruct another address. The native sync action path ignores REMOVE mutations for this setting; an initial app-state synchronization can also report prior preferences. The fork's existing `emitOwnEvents:false` configuration is not changed. The read is therefore an observation of local native event arrivals, not provider/server time, chronological mutation history, evidence every preference change was observed, or proof of the current remote setting.

The new bounded private in-memory ledger captures valid values synchronously at the physical event entry under the exact current owner/socket/generation/instance scope, before asynchronous application work can repurpose or reorder old callbacks. It admits no observation from a stale or unverified scope, preserves no durable history, and resets on loss/change of the owning scope. Repeated exact IDs retain the latest admitted local event value. Bounded eviction, a reconnect/restart or missed/unsupported events leave omitted IDs unknown. A verified current scope can return an explicit empty array; this means **no retained observations in this scope**, not nobody is muted, all IDs are unmuted, the list was exhausted, or the provider returned no configured values. Unavailable scope is not converted into an empty success. There is no provider getter/query, setter, cache fallback, database migration, persistence, new alias learning, or identity lookup initiated by this read. Existing native app-state synchronization behavior remains in place.

## Expected safe failures

Known failures preserve the existing global exception envelope (`response.message` detail with `retryable:false`) and fixed safe codes; no raw provider data, private IDs on failure, or retry delay.

| HTTP | Fixed safe code | Meaning |
| --- | --- | --- |
| 400 | `status_mute_observation_invalid_request` | Supply only an empty JSON object for status-mute observations. |
| 400 | `status_mute_observation_unavailable` | Current status-mute observations unavailable. |
| 409 | `status_mute_observation_owner_changed` | The current account owner changed during the status-mute observation read. |

Existing authentication and instance guard failures remain. A positively verified owner/instance identity change or replacement of the authenticated service is the conflict (409); missing/currently unavailable scope is unavailable (400), not assertion of a different owner. No alternative account or provider call, automatic setter or retry is implied.

## Deliberately separate capabilities

Native `updateStatusMute(jid,muted)` performs an app-state modification, not a read. It is not admitted by this route. The reviewed native 7.4.0 generic `chatModify` implementation also adds `statusMute` and `statusAudience` branches that were absent in 7.3.1. The existing generic route now rejects those two previously unadmitted top-level fields, including inherited properties, before native invocation; it does not widen the generic request metadata or change the established other chat-modification branches. Neither setting mutation is a side effect of this diagnostic. No new application webhook event or event enum is added: existing wildcard subscription configurations must not begin receiving sensitive preference observations as an unintended side effect. Existing 49 event contracts and all 135 generic methods/request fingerprints remain unchanged. The separate About/privacy settings, status audience/recipient resolution, publishing and existing chat mute APIs keep their own semantics and authorization. This read does not grant group or contact membership, sender permission or a provider delivery claim.

Only the authoritative generated native OpenAPI and account route guide add this exact contract. Existing runtime routes, AsyncAPI event envelope/IDs and generic method metadata are unchanged; standalone HTML viewer and downstream UI/n8n integration require separate review. Synthetic focused tests verify the contract and source/owner observation boundaries only; no live provider, real account, production deployment, webhook delivery, full native/HTTP acceptance or release is claimed by this draft.

# #198 sixth bounded account self diagnostics (draft)

Base: API #207 `680ea5728aa9fb18cbf3e44968d351603134cb35`, exact Baileys 7.4.0. Two explicit current-account diagnostics use the existing authenticated per-instance Baileys route guards and the locked native read implementations. No new generic method selectors, other-account lookup, privacy/notice acceptance, timer setter, quota upgrade, subscription action, recipient sending permission, campaign/dispatch/number-policy change, provider test, upstream merge, license/heartbeat, or deployment. The existing 135-method registry, old generic request fingerprints, legacy account routes, runtime overlay and AsyncAPI remain unchanged.

## Current account default disappearing timer

`POST /baileys/account/fetchDefaultDisappearingMode/{instanceName}` accepts exactly the closed JSON body `{}`. No query options, form data, JID, owner, cache/live selector or native argument. This is a read of the connected account's provider-reported default for new chats, not of an arbitrary person's or existing chat's message expiry.

Successful HTTP 200 has `X-Evolution-Data-Source: live` and the closed result:

```json
{
  "method": "fetchDefaultDisappearingMode",
  "result": { "duration": 604800, "timestamp": 1798884000 }
}
```

Both values are actual parsed native provider observations, nonnegative safe integers: `duration` seconds (0 is an observed disabled default), and `timestamp` provider Unix seconds when set, not request time, client timezone or inferred expiry. Zero is valid only when explicitly returned; omission, missing/invalid input or unproved read must not become zero/off. Do not infer the applied timer of an existing chat, individual message expiry, or guaranteed recipient behavior from the default.

Baileys 7.4.0 `lib/Socket/chats.js` implements the one native IQ **get** for `disappearing_mode`. Its exact native parser requires actual duration and timestamp; missing result throws. The API verifies parsed native numeric observations and does not claim to validate the inaccessible lexical form of the underlying provider attributes. The existing `withDisappearingMode` path may update the application's local credential account-settings cache and emit its established `creds.update` event when the observation is new/changed. This is a genuine existing local synchronization side effect of the provider read, not a remote timer setter, new mutation route or guarantee that a given credential-store write has completed. A late native result could synchronize local credentials even if the bounded API diagnostic no longer returns that result. No newly exposed credentials, raw notices, raw provider data or account-setting write.

## Current account new-chat thread cap

`POST /baileys/account/fetchNewChatThreadCap/{instanceName}` accepts exactly `{}` under the same guards. Successful HTTP 200 has `X-Evolution-Data-Source: live` and a closed result containing only supported provider-observed fields. Example synthetic response (all fields shown solely to explain the contract, not production values):

```json
{
  "method": "fetchNewChatThreadCap",
  "result": {
    "total_quota": 42,
    "used_quota": 13,
    "cycle_start_timestamp": "1798761600",
    "cycle_end_timestamp": "1798848000",
    "server_sent_timestamp": "1798790400",
    "capping_status": "NONE",
    "ote_status": "NOT_ELIGIBLE",
    "mv_status": "NOT_ACTIVE"
  }
}
```

All result fields are optional observed evidence, but an empty/unproved result is not a successful indication of unlimited capacity. `total_quota` and `used_quota` are signed safe integer provider values, including negative values; never clamp, derive missing counts or treat a sentinel as send approval. `cycle_start_timestamp`, `cycle_end_timestamp`, and `server_sent_timestamp` are bounded exact decimal strings of provider Unix seconds (1–20 digits), not client dates, calculated cycle boundaries, inferred recency, or reset schedules. Null/absent known values are omitted and unknown, not zero. Any present recognized but malformed field or unrecognized enum makes the observation unverifiable; unknown field names, including subscription metadata, are ignored without being read or returned. No calculation of remaining quota, eligibility, unlimited state, expiry or hard safety capacity is returned. The exact known raw provider status enums only are:

- `capping_status`: `NONE`, `FIRST_WARNING`, `SECOND_WARNING`, `CAPPED`.
- `ote_status`: `NOT_ELIGIBLE`, `ELIGIBLE`, `ACTIVE_IN_CURRENT_CYCLE`, `EXHAUSTED`.
- `mv_status`: `NOT_ELIGIBLE`, `NOT_ACTIVE`, `ACTIVE`, `ACTIVE_UPGRADE_AVAILABLE`.

These provider enum labels are observations only, not a permission to request more quota, qualify for an upgrade, open a chat or exceed existing independent Evolution safeguards. The native package declares a private `subscription_status` structure with arbitrary name/state strings; the dedicated response deliberately omits it, along with arbitrary provider fields, policies, raw notices and free text. The existing generic `fetchNewChatMessageCap` is not replaced; message counts and thread counts are separate native queries and must not be conflated.

Baileys 7.4.0 `lib/Socket/socket.js` performs the exact `INDIVIDUAL_NEW_CHAT_THREAD` WMex query and throws when there is no provider response; native null fields are omitted. No provider quota mutation, subscription action, fallback to its message-cap query, merging with a local cache or additional query to infer capacity.

## Proof and safe outcomes

Both diagnostics bind one bounded current native read (60-second API wait) to the exact selected authenticated Baileys service, socket/owner/generation/instance and observed owner identity. The implementation must revalidate that same scope before invocation and after the provider result; an owner change cannot expose stale or other-account data. The provider method must actually exist on the reviewed installed Baileys version. A fresh diagnostic does not depend on completed outbound send-readiness and never establishes it. No use of arbitrary request fields or cached/default responses if the native connection or observed result is unavailable. The live header is added only after the actual matching successful result is validated; no stale-age inference or source claim on failure.

Known failures use fixed safe codes through the existing exception envelope (`response.message` detail with `retryable:false`), with no provider error/body/credentials or raw quota data:

| HTTP | Fixed safe code | Meaning |
| --- | --- | --- |
| 400 | `account_self_diagnostic_invalid_request` | Supply only an empty JSON object for this account self diagnostic. |
| 400 | `account_self_diagnostic_unavailable` | Current account diagnostic unavailable. |
| 400 | `account_self_diagnostic_unverified` | Current account diagnostic could not be verified. |
| 409 | `account_self_diagnostic_owner_changed` | The current account owner changed during the diagnostic. |

Existing authentication/instance guard failures remain. Only a positively verified different account/instance identity or replacement of the authenticated monitor service is the conflict (409); a same-owner disconnect/reconnection, generation or socket replacement, deadline, or unproved current scope is unavailable (400), not evidence of a different owner. The 60-second API wait does not certify the underlying native query was canceled; a late completion is not returned or retried. Even if a provider read completed before the scope changed, no result is returned to the wrong current account; any native local credential sync is independent of the public result. No automatic alternative read, retry loop or mutation.

## Contracts and remaining evidence

The shared canonical runtime JSON defines the exact empty request and the two closed result envelopes. Generated OpenAPI and account guide add only the two dedicated paths outside the 135 reviewed generic methods. Existing `fetchNewChatMessageCap` and `fetchDisappearingDuration` generic requests/routes are unchanged; no new webhook event or public capability is inferred. The standalone HTML viewer remains a prior render, with refresh separate. The Manager and downstream n8n may later consume the exact bounded read contracts after separate review; no UI registration, live call or package publication here. Synthetic source fixtures verify closed input, current owner and exact minimized read output against inert dependencies, not actual WhatsApp/provider acceptance, full connected credential-store persistence, hard-policy availability, full CI/build, or landing approval.

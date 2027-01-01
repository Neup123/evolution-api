# #198 eighth bounded own privacy-exception observations (draft)

Base: API #209 `6d59d79953446aad1b56ecee4206091e9f14ae0c`, exact Baileys 7.4.0. This adds one dedicated self-account read of observed parsed privacy-exception identifiers, not a status-post audience resolver, complete active blacklist, privacy-setting mutation, other-account lookup, contact probe, message send, campaign/dispatch change or generic native-method expansion. No live provider/recipient test, upstream merge, license/heartbeat, deployment, or new generic allowlist.

## Exact scoped request

`POST /baileys/account/fetchPrivacyExceptions/{instanceName}` uses the existing per-instance and API key authorization guards. The required JSON body is closed: exactly one `category` in `last`, `profile`, `status`, or `groupadd`. No query parameters, form data, recipient or group JID, other owner, contact search, alias/mapping input, raw arguments or live/cache selector.

```json
{
  "category": "status"
}
```

The native categories designate last-seen privacy (`last`), profile-picture privacy (`profile`), About-text privacy (`status`), or who can add the connected account to groups (`groupadd`). The `status` category here **is About privacy, not the audience for posted WhatsApp Status/Stories**. The exception list may exist even while its associated privacy mode is inactive or set to something other than “My contacts except…”. This operation does not determine the current setting mode/effective audience or resolve recipients of status posts.

## Bounded actual parsed observation

Successful HTTP 200 has `X-Evolution-Data-Source: live` only after a verified current owner-bound native result. Synthetic example:

```json
{
  "method": "fetchPrivacyExceptions",
  "result": {
    "category": "status",
    "observedExceptionIds": ["12025550123@s.whatsapp.net", "900001@lid"]
  }
}
```

`category` is the exact current requested/validated category associated with the selected native read; the native parser itself constructs this field from the request and does not provide an independent server category assertion. The `observedExceptionIds` array has at most 100 unique exact canonical primary person identifiers actually returned by the native parsed user rows: bare canonical PN (2–15 E.164 digits, first digit nonzero, followed by `@s.whatsapp.net`) or bare LID (1–80 digits, first digit nonzero, followed by `@lid`), at most 100 characters, no whitespace, device suffix, hosted address, group, broadcast, username, phone alias or derived identity. PN and LID remain distinct; do not merge on matching digits. No returned native addressing mode, secondary PN/LID aliases, usernames, version/dhash material or raw data. An internal actual own nonblank, control-free, non-sentinel native list revision marker (`dhash`, at most 512 UTF-16 code units, not the native literal `none` meaning no existing list version) must be present for an admissible observation, even if the parsed rows are empty; its value is not returned or logged and is not proof of completeness or active mode.

The exact Baileys 7.4.0 parser may omit unusable provider user rows and treats a missing list as empty while defaulting certain native fields. This dedicated output therefore describes the bounded actual **parsed returned rows only**. Even an allowed empty `observedExceptionIds` is not proof nobody was ever excluded, the list is exhaustive, the mode is inactive, the effective audience is empty, or there is no other identity. Missing/invalid revision evidence or malformed/unverified parsed rows is not converted into an empty success. No hidden count, aggregate or inferred recipient/audience is returned. The native parser prefers a LID when available; the route returns that exact observed primary ID rather than reconstructing, linking or guessing another address.

## Native read, scope and privacy

The exact pinned `lib/Socket/chats.js` `fetchPrivacyExceptions` method is narrowly patched with a private checked callback; the service verifies the actual callable implementation's exact reviewed SHA-256 before using it (original official emitted `chats.js`: `476230fd5b0b192ca108b0f1e925d5a5b257cfa58ae8b3d36b41df1119fbc117`; patched emitted file: `f4951bad4c82559d2f941d00938847c4cdee0fd8c43db4c5d6fc3ba3eb3847a0`; reviewed callable: `fdb402411952f135d5c7a8171d56c091e2d2b2ffc52113876946990db723d9d1`). Missing or unreviewed patch evidence fails unavailable rather than calling an unguarded original that would ignore the private callback. The callback is not an HTTP argument. The guarded branch requires one actual provider privacy container and one list, rejects an explicitly conflicting list name or missing/duplicate container/list; absent list name is still only the selected query context. No claim that every raw user row is preserved by the upstream parser.

One application-level owner-bound native method invocation may itself issue the existing LID-first privacy GET and one PN-form fallback on an explicit provider refusal other than rate limiting (not on a timeout or unknown transport failure). The private synchronous scope guard runs before each actual native GET including fallback, after the reply and before release. This is not caller-directed fallback, an app retry loop or another-account query. The ordinary one-argument native method may learn local usernames/LID mappings and emit their existing native contact/mapping events; the **new private guarded branch skips those learning calls** so it does not intentionally cause that alias/username publication side effect. Existing legacy behavior remains otherwise unchanged; the reviewed native fallback/mapping-warning log text no longer carries raw provider errors or identities. Native transport still uses its existing session; do not infer that every possible transport/session side effect is absent. No new webhook event, provider privacy mutation, newly exposed aliases, native revision marker, user/username metadata, raw provider error or contact directory is returned.

This draft is deliberately unavailable unless the actual current selected native Pino logger is the same verified object and at `fatal` or `silent` level. The ordinary default `error` level is **not admitted** for this read because generic native query error/XML diagnostics may carry private data. No logger/configuration adjustment, logging-level workaround or normal production usability assertion is part of this draft.

Bind the selected authenticated Baileys service and actual current physical socket, owner/account, connection generation, instance and observed self identity during a single bounded 60-second API wait, together with the verified native implementation and actual logger. The abort signal prevents a later fallback or result release after the deadline; the bounded API wait is not proof an already invoked underlying native GET was canceled. No reliance on outbound sendReady or implied send permission. Missing or changed current owner scope rejects any returned data; no local/cache result, broader other-account lookup, caller-controlled identity, automatic repeat, privacy exceptions update, status audience update, or delivery claim. A same-account diagnostic does not establish operator authority to send or a current usable effective audience.

## Expected safe failures

Known failures use the existing global exception envelope (`response.message` detail with `retryable:false`) and fixed safe codes, with no raw provider results, IDs on failure, credentials or retry-delay field:

| HTTP | Fixed safe code | Meaning |
| --- | --- | --- |
| 400 | `privacy_exception_read_invalid_request` | Supply only one valid privacy exception category. |
| 400 | `privacy_exception_read_unavailable` | Current account privacy exception read unavailable. |
| 400 | `privacy_exception_read_unverified` | Current account privacy exception evidence could not be verified. |
| 409 | `privacy_exception_read_owner_changed` | The current account owner changed during the privacy exception read. |

Existing authentication/instance guard failures remain. Only positively verified current account/instance identity change or replacement of the authenticated service is the conflict (409); a same-owner disconnect/generation loss, unverified native artifact, unsupported/changed actual logger or deadline is unavailable (400), not assertion of a different owner. No automatic retry, alternate account, provider mutation or new local privacy-state write is authorized by a diagnostic.

## Deliberately separate capabilities

The existing generic 135 methods and their request fingerprint keep `fetchPrivacySettings`, About `fetchStatus`, `updateProfileStatus`, `updateStatusPrivacy` and the established self setting mutations. Do not duplicate those routes or reinterpret About privacy as status-post audience. Native `updatePrivacyExceptions` mutates a revisioned list and switches mode; it is not admitted by this read. Native `updateStatusAudience` requires the entire authoritative current setting including custom lists (omission deletes lists), and the native resolver requires current complete recipient/mapping context. Neither is admitted here, no auto-derived `statusJidList` or status sending. Expanded checked own About emoji/duration mutation is another separate decision. Existing runtime/AsyncAPI and webhook event names remain unchanged; authoritative generated OpenAPI and account guide add only the exact read. Standalone HTML viewer refresh and downstream Manager/n8n integration remain separate review; no UI registration, package release, real provider or connected acceptance is claimed here.

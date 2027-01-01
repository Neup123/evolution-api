# Baileys 7.4 security-core draft: typed contract compatibility

This is the provider security-core slice, based on `bd5204e75af93fdf7176f3e0b42297f4f9f9e25e` (previous deployed Evolution 5.6.10 / Baileys 7.3.1). Evolution's package version remains 5.6.10 within this draft. This document does not approve any release, migration, production reconnect, license activation, or live provider action.

## Exact declaration input

- Exact official `baileys@7.4.0` npm archive, registry SRI `sha512-uMGGU6ongyCeVHTOy6qL+al0F8gvNU5ZpuKrjjbX6rAWegyJBn7a1Y8RsIPy4r9QPRc5+BMXVik4/ruULGCQtw==`. The root `lib/index.d.ts` has explicit `WASocket` interfaces from `lib/Types/WASocket`, rather than the previous inferred socket export.
- Static generation used the exact reviewed manifest and lock, including the 7.4 version pin, with lifecycle scripts disabled. The installed declaration files and manifest were checked against the exact verified tar archive (220 files). TypeScript 5.9.3 reads declarations, not the native provider runtime.
- Generated metadata and all existing OpenAPI routes/guides derive from the existing explicit registry. No native method was promoted into the public allowlist: **135 existing methods, 30 unsupported methods**. The pre-existing dedicated history routes remain separate and default-off.

## Public requests unchanged

`baileys-740-review.json` pins the exact production-generated contract source blob `e09131c48fad4baf688f2bb44627813f98b1fcab` and its canonical SHA-256 over all 135 parameter arrays (method, parameter order, names, requiredness, types, descriptions/constraints):

`da6aac5990fc2e21c3578653484e426e9023f1b6ca85eef7e075e041f99d4594`

The 7.4 native declaration changes produced 19 changed public parameter descriptions/schemas in the unreviewed output. The version-specific review freezes only those exact prior parameter lists, checks native positional compatibility, rejects required or reordered additions, and checks the resulting digest across the complete registry. A future different target version has no implied approval to reuse the review. The final request digest is identical to 7.3.1. In particular, the security-core draft does **not** expose the new `sendMessage.raw` generic option, `getOrderDetails.sellerJid`, `readMessages.options.perChat`, `updateMemberLabel.options.showAdminBadge`, newsletter `before`/optional `since`/`after`, or `updateProfileStatus` emoji/duration options. New interactive/location/event/contact/catalog message types remain separately reviewed work (#193/#194), not part of this security-core contract.

## Typed responses and docs

The generated response shapes are updated from actual 7.4 declarations for 29 existing methods. The 7.4-only response walker retains the native participant-update intersection (`status`, `jid`, `content`, `addOutcome`, `requestError`, and other declared properties) and typed binary-node content alternatives (string, serialized bytes, nested nodes). The existing wrappers/serializer are unchanged by this generator slice; it does not authorize or synthesize new operations. Existing generic native declarations remain honest, and an exact per-method reviewed generic-response budget prevents an accidental degradation to untyped `any`/`unknown`. The final comparison has 17 → 9 such markers, not an expansion of general-purpose request input.

The same static generator refreshes the generated TypeScript metadata, OpenAPI and seven group guides. The webhook AsyncAPI version and the embedded viewer's exact schema `info.version` are updated to 7.4.0; all other webhook schema values and 49 documented events remain unchanged. The viewer is not executed. There are no new route registrations or request schemas in this generator slice. Other runtime documentation remains subject to the existing code-quality generation checks.

## Issue #196 acceptance ledger (draft)

Read-only production baseline, observed 2027-01-01 02:42 UTC before this draft: API main `bd5204e75af93fdf7176f3e0b42297f4f9f9e25e`; Manager main `4ab4442409cdb81317636929eb41d1a19c34b83a`, packaged Manager pin `8d71f35f9ee157f728d20b0e054287171a616c24`. Evolution 5.6.10 and revision `bd5204e` healthy on `sha256:71ef3b5325f130e339943c04fdd7af4417f165b7d54a12fa08af31b57746159c`; Manager HTTP 200. Two open instances; one running campaign, 315 recipients, 222 attempts (202 sent, 20 uncertain), four opt-outs. Queue counts were not verified in this check. No operation sent or retried a message.

| #196 requirement | Evidence / boundary |
| --- | --- |
| Exact dependency closure and packaging | Reviewed manifest/lock pin Baileys 7.4.0, optional `baileys-voip` 0.1.4, `baileys-core` 0.6.2, `libsignal` 7.1.0, `protococktail` 3.1060740457.2, and all runtime `ws` at 8.23.4. Existing Docker/publish workflow version checks now verify the exact installed dependency graph; no image built/published. |
| Baseline and comparison | Above read-only live snapshot. One paired **official unpatched** 7.3.1/7.4.0 benchmark under a sealed network namespace completed: crypto medians +1.8–7.9%, synthetic socket query median −67.8%, query/s +172.8%, socket peak RSS −16.7%. See [method and results](baileys-benchmark.md) and [sanitized raw receipt](../test/evidence/baileys-7.4.0-dependency-only-paired-benchmark.json). These are one synthetic comparison, not live performance or integrated-fork/provider acceptance. |
| Edits, receipts and identity | Fork edit handling uses `messages.update` with exact edit identity/precision and does not rely on a redelivered `messages.upsert`. Native 7.4 retains receipt `playedTimestamp` and LID group `fromMe` semantics. Preserve strict group `getMessage` participant binding after restart and distinguish PN from LID even with equal digits. Focused source fixtures document these invariants; connected recipient behavior remains **NOT_RUN**. |
| Resumable history, credentials and close | Native 7.4 resumes partial history, fails pending requests on connection close, waits on contact-token persistence in its native path, and isolates listener failures; retain unknown credential fields instead of narrowing to a fixed reconstructed schema. Fork pending-history patch redacts raw error objects while retaining event/receipt/credential flow. **Full-close ordering for legacy destructive logout/remove callers is not certified**; do not treat an unawaited call as a verified shutdown. |
| Logs, retry cap and message naming | Existing fork protections retained; reviewed libsignal ESM/CJS lifecycle logging and 7.4 pending-history log redaction preserve diagnostic events without raw error/session/history-key payloads. The final stable patch additionally replaces three listener-error log sites with fixed diagnostics (including `flush-events.js`); this later delta is statically reviewed, not part of the one-shot preflight receipt below. Retain `maxMsgRetryCount: 4` (no increase). Retain existing `payment_info` path; no new public message/option. Native wallpaper-image capability is not exposed here; separate #198 review. |
| Early connection open vs send readiness | Source `src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts` (final candidate `eabd7ec8`): only pinned 7.4 requires the current owned socket generation with both actual `receivedPendingNotifications: true` and app/native open before outbound admission. Promotion occurs only after the same buffered inbound/history/receipt batch is successfully handled/persisted; a failed pre-readiness generation stays held until genuine owner reset. Carry original generation through all publication branches, reset on loss/replacement, block queue start/claim and recheck immediately before invocation. A present bound sender known unready before invocation is a known-not-sent hold (`c3a5eb04`); absent sender or actual unknown outcome remains conservative. Legacy 7.3.1 unchanged. Catch-up is not guaranteed full initial history or provider delivery readiness. First focused group in `test/baileys-send-readiness.test.ts` is selected; two additional groups are authored, not run in this slice. No dispatch toggle, hold override or automatic send retry. |
| Harmless malformed codec regression | New focused installed security-core fixture covers exact runtime lock/closure, benign malformed base64/thumbnail/JSON and safe valid byte round trip. No exploit execution or external provider. |
| Existing business/native guard behavior | Reviewed provider artifact patch uses the official 7.4 catalog owner/public GraphQL contract and preserves strict optional price/currency/images/hidden fields, native pairing and pre-key ownership/deadline, original revoke target, newsletter publication ACK and proxy/transport guards. No catalog mutation or connected acceptance. |
| Operational separation | Campaigns remain separate, with hard per-number limits, warm-up, opt-out, recipient windows, Shabbat, suppression and idempotent no-resend protections untouched by the upgrade. Fork remains disconnected from Evolution upstream: no registration, license activation, heartbeat, upstream merge, or runtime configuration changes. |

### Exact local patch preflight

The owner-side builder completed one networkless patch application on an isolated copy of the exact 7.4.0 and libsignal 7.1.0 installed packages; 442/77 official archive files matched byte-for-byte before patching, and the complete 553-file target+nested dependency SHA-256 manifest was pristine. With an environment cleared and only loopback in a new network namespace, apply these three repository-owned scripts in the existing postinstall-relative order (an isolated copy, **not** a production install):

```sh
node scripts/patch-libsignal-logging.mjs
node scripts/patch-baileys-stable-pairing.mjs
node scripts/patch-baileys-business-catalog.mjs
```

Exact script blobs for this measured preflight: `6be038c4b857accfad2679f430a9f7c15acf8913`, prior stable `755174e939559e8af8fe24bf1a4029b2bfa31ca8`, `92af5afcc40eec9b20bdb362049039787aec82a6`. **PASS once: 11 expected artifact paths changed; 542 others unchanged.** Five business/libsignal artifacts matched reviewed exact after SHA-256s; six stable guard artifacts matched reviewed anchors, including pending-history log exclusions. This was patch application only, without importing provider JS, a connection, test suite, or new npm lifecycle. The final stable patch `be89125294f02911dbc3429da1fc63c7e4034f4e` supersedes the earlier stable blob with three reviewed raw listener-log guard replacements (one additional artifact `baileys/lib/Utils/flush-events.js`, plus already patched receive/socket files). That final delta is **STATIC REVIEW ONLY**; the preflight was intentionally not repeated. The table is the actual earlier measured receipt, not a byte-identical result for the final stable patch. Do not retry a partially modified preflight or perform it without network isolation.

| Changed package-relative artifact | After SHA-256 |
| --- | --- |
| `baileys/lib/Socket/business-graphql.js` | `5438c768b1b366b0e463841ce381f276882b3fcdb3b6084f5a08e34e0e9ed946` |
| `baileys/lib/Socket/business.js` | `ff24ff7444a94bf2d9ace27a8d3c0818ebed8679b6d6c90c306d5dda70c30b6e` |
| `baileys/lib/Socket/messages-recv.js` | `47c8ae7fb4f6a97f9b98457bd73d7f9fbe46fbf517ce19cded46dbd198663aca` |
| `baileys/lib/Socket/messages-send.js` | `fad496e4d229e87b588fddaa9a1c7b56b43dd11794f448b4e612ea675095e5bf` |
| `baileys/lib/Socket/socket.js` | `9c3c63c0b840462ee14b1da35b9a885e89e45b6f02c8b1983b4e66be3402a9a7` |
| `baileys/lib/Utils/business.js` | `d40cbf19597a603b01a7ea585a5ed88fa2162da73ac1eaceae0d8143fe2ae2c6` |
| `baileys/lib/Utils/messages-media.js` | `a25dc6d23016d22708d54c23efdbb064ab54b55e7bcfe17d2b7e451e0e26c2ca` |
| `baileys/lib/Utils/pending-history.js` | `5d83276f849ec2bc909000c7a1fee48e617b9364bdc40a8e2219f7e344d88b72` |
| `baileys/lib/Utils/process-message.js` | `b0ee11eadc99243c750b50edc6a5f2a7c146c334c23f1d3e9e9022f86146ccd2` |
| `libsignal/dist/cjs/session.js` | `2ac51740cbb123b09c89b51b79bc286b20750e293d565fb14384fc074cbec754` |
| `libsignal/dist/esm/session.js` | `11a02d08f3c583a6164e5d9cc22a8324eca0a6fffa9899122b63ce1db77b1f12` |

## Verification boundary

The static generators completed against the verified lock/declarations and the full-registry before/after request digest matched. This is a declaration/contract generation receipt, **not** a passing runtime test or a provider-parity result. An additional small static guard is written at `test/baileys-740-contract.test.mjs`: it checks the exact installed version, existing public/unsupported registry, immutable reviewed request digest, accurate typed response schema, and negative native-signature/untyped-schema cases. Existing exact-head lint/build/security and generated-document audits remain required; the newly authored focused groups have not been claimed as passed by this document. The actual provider/recipient/catalog security acceptance (including group participant restart, PN/LID identity, listener isolation and connected early-open behavior), complete legacy destructive shutdown ordering, and one broader landing-size gate remain **NOT_RUN** or not certified. Evidence/proof cleanup remains #197; new public surfaces remain #198 (campaign message types #193/#194 separate). Do not interpret this draft as authorization for a native login, recipient send, session migration, catalog mutation, deployment or provider replay. A connected provider/recipient verification and any release cutover are separate owner decisions; this slice starts neither.

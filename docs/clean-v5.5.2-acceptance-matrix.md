# Stable Baileys 7.2.0 clean rollback candidate: acceptance ledger

**Do not release or merge.** PR #117 is stacked on recovery PR #116, restoring the exact v5.5.2 tree (ddc6e9c65d429bf53adffff6866916cabc06925d). The archived v5.5.7-based PR #115 is reference only. The production container remains unchanged. No production auth, DB, WhatsApp account, pairing, message, call or release operation was used.

## Reproducible evidence

- [Pinned stable install and provenance](../test/evidence/clean-v5.5.2-stable-probe.json)
- [Authentication, native fixture and Redis gates](../test/evidence/clean-v5.5.2-auth-native-gates.json)
- [Local archive, local read, redaction and contract tests](../test/evidence/clean-v5.5.2-targeted-archive-contract.json)
- [Feature fixtures](../test/evidence/clean-v5.5.2-feature-fixtures.json)
- [Critical dependency remediation and reproducible contracts](../test/evidence/clean-v5.5.2-candidate-preparation.json)
- [35/35 integrated gates at 97f2f898](../test/evidence/clean-v5.5.2-full-integration.json) (PostgreSQL, Redis, build, lint, migration, backup/restore, archive/outbound/Manager and five API audits; separate MySQL typecheck failed)
- [Paired benchmark](../test/evidence/clean-v5.5.2-benchmark.json) (5 samples of 1,000 crypto iterations; 812 synthetic file keys; not live throughput).
- n8n: Neup123/n8n-nodes-evolution-api#25; exact method metadata matched the stable candidate. Prior synthetic n8n runtime results are not a live-server verification.

## Issue-by-issue status

All entries remain open pending their acceptance criteria. Passing a unit fixture is not proof of complete socket/application behavior. Runtime additions are separately gated where documented; new experimental outbound features and native lifecycle are disabled by default.

| Issue | Candidate work/evidence | Still required before closure |
|---|---|---|
| #61 | One in-process native send lease, instance-wide cooldown, safety concurrency pinned to one, timeout uncertainty retained | Audit every send path, Manager setting removal, concurrent service/process and restart coverage |
| #62 | Stable native ACK/offline source guard and installed native fixtures instead of porting obsolete rc14 patch | Live/ignored/pre-pair status ACK and failure parity through connected service |
| #63 | Exact stable dependency lock, clean npm ci, PostgreSQL build/lint, 35-step suite, old patches not wholesale imported | MySQL compile and runtime parity, production-equivalent image build/digest, release security gate |
| #64 | Auth persistence and durability fixtures, real Redis 812 keys, isolated PostgreSQL migrations | Full old serialized-session compatibility and rollback, failure injection, actual reconnect/encrypt/decrypt |
| #65 | Stable native QR/pairing patch guard and refusal handling, native fixtures | Successful disposable QR and code pairing and registered-session preservation |
| #66 | Local monotonic version resolver with opt-in flag and fixture coverage | Confirm live compatibility with protocol revision, production cache migration and real network timeout |
| #67 | Redaction tests; scoped critical fixes; 0 critical, 59 high and 26 moderate reported | Advisory-specific TLS/malformed input/thumbnail/retry tests, disposition of remaining risks and clean production image |
| #68 | Independent opt-in native lifecycle with bounded upstream-owned reconnect policy, construction gate, terminal close/explicit logout paths | Full service/DB state and cleanup/race tests; live reconnect/QR, legacy fallback; no old reconnect commits imported |
| #69 | Native offline pagination fixture plus inbound replay guard and archive tests | Mixed backlog end-to-end canonical IDs, interrupt/resume, live-after-backlog and webhook count |
| #70 | App-state cache delta and local-read fixtures, instance scope | Mixed malformed/valid native sync and prompt ACK at service level |
| #71 | Native send gate, bounded deadlines, unknown-delivery failure handling, queue suite | Multi-host media/proxy/cancellation and durable restart/unknown-outcome scenario |
| #72 | Canonical archive key, media recovery/hydration fixtures | Actual expired media and refused reupload through service; end-to-end scope and checksum |
| #73 | Message identity/replay and delete/archive fixtures | Full recovered edit/reaction/revoke and actual deletion confirmation |
| #74 | Scoped message-secret storage adapters and retention tests | Full poll/event/reaction, expiry/revoke/rollback across stores and live compatibility |
| #75 | Receipt-time separation and playedAt schema migrations, direct receipt evidence tests | Full PN/LID/group/missing/out-of-order and n8n delivery verification |
| #76 | Bounded retry cache, 812 real Redis synthetic keys | Full concurrent prekey refill/restart and representative DB performance |
| #77 | Native status classification, mentions validation, read separation, opt-in adapter | Group status mutation/reply and all native delivery scenarios on disposable client |
| #78 | Opt-in interactive mapping and response normalization, validated buttons/list | Supported type rendering, full inbound duplicate/capability integration; unsupported variants remain excluded |
| #79 | Default-off explicit same-group text history sharing, current-admin/member checks, no auto import | Controlled imports/toggles remain unimplemented; actual recipient rendering and partial failure handling |
| #80 | Optional VoIP adapter design/fixture; no real calls or recordings | Native plugin/native dependencies build, authorized routes and consenting-device tests |
| #81 | Opt-in linked media parent association validation | Full HD/album/image-poll parent ACK and partial failure scenarios |
| #82 | Opt-in channel send/mutation validation and role checks | Full channel media/poll/subscriber/server ACK semantics and owned-channel tests |
| #83 | Call context and replay/order helpers | Full interleaved event persistence/reconnect/webhook integration |
| #84 | Optional GIF mapping, upstream comparison and focused fixtures | Actual video rendering/attribution, existing sticker semantics through connected service |
| #85 | Generated 135 allowlisted methods, 204 runtime routes, 49 webhook events; repeatability/audits and n8n comparison | Final generated contract review, live-read checks and authorization/consumer end-to-end |
| #86 | Deduplicated upstream watch, fixture/dry-run evidence | Actual workflow dispatch evidence after authorized workflow activation |
| #87 | Measured paired crypto/file benchmark; sign/verify median 39975.32 → 202.40 ms per 1,000 iterations | Reconnect churn, listeners/socket resources, DB timing and actual throughput/image size |
| #88 | Isolated integration and backup/restore rehearsal, rollback runbook | Image digest, full acceptance matrix gates, disposable account and live readiness; release blocked |

## MySQL blocker

MySQL Prisma generation succeeded but TypeScript failed on the existing provider parity gap: archive models missing, Label composite unique absent, PostgreSQL-style JSON filters used by MySQL-generated types. The code also contains PostgreSQL-specific SQL for archive serialization, labels, unread counts and Chatwoot integration. Do not mask errors with casts or claim MySQL runtime support from schema generation. A safe provider port requires schema/migration and isolated MySQL runtime verification. See the saved diagnostics in the 35-step integration evidence.

## Security and rollback

Do not deploy until security and provider requirements are resolved. No unapproved upstream merge or re-adoption of the old reconnect implementation. Do not close issues merely because code is in the draft. Actual WhatsApp verification is postponed until offline blockers are resolved, with an explicit disposable account and no concurrent use of production credentials.

# Stable Baileys 7.2.0 clean rollback candidate: acceptance ledger

**Do not release or merge.** PR #117 is stacked on recovery PR #116, restoring the exact v5.5.2 tree (ddc6e9c65d429bf53adffff6866916cabc06925d). The archived v5.5.7-based PR #115 is reference only. The production container remains unchanged. No production auth, DB, WhatsApp account, pairing, message, call or release operation was used.

## Reproducible evidence

- [Pinned stable install and provenance](../test/evidence/clean-v5.5.2-stable-probe.json)
- [Authentication, native fixture and Redis gates](../test/evidence/clean-v5.5.2-auth-native-gates.json)
- [Local archive, local read, redaction and contract tests](../test/evidence/clean-v5.5.2-targeted-archive-contract.json)
- [Feature fixtures](../test/evidence/clean-v5.5.2-feature-fixtures.json)
- [Critical dependency remediation and reproducible contracts](../test/evidence/clean-v5.5.2-candidate-preparation.json)
- [35/35 integrated gates at 97f2f898](../test/evidence/clean-v5.5.2-full-integration.json) (PostgreSQL, Redis, build, lint, migration, backup/restore, archive/outbound/Manager and five API audits; separate MySQL typecheck failed)
- [Provider parity run 1](../test/evidence/clean-v5.5.2-provider-parity-first.json): isolated MySQL 8.4 / PostgreSQL 17; baseline failures recorded.
- [Provider parity run 2](../test/evidence/clean-v5.5.2-provider-parity-second.json): 28/29 gates passed at c3245521; both provider TypeScript checks, all PostgreSQL fixtures/build/lint and Redis passed; only MySQL historical migration failed.
- [Provider parity run 3](../test/evidence/clean-v5.5.2-provider-parity-third.json): MySQL generation/typecheck passed at 2eecadfa; strict-mode recipient aggregation migration passed, next historical migration exposed incompatible ADD COLUMN IF NOT EXISTS; three installed-native security tests passed.
- [Provider parity run 4](../test/evidence/clean-v5.5.2-provider-parity-fourth.json): 31/33; discovered historical Label index and formatting errors.
- [Provider parity run 5](../test/evidence/clean-v5.5.2-provider-parity-fifth.json): 35/37 at aac19b6; MySQL migrations/identity/archive/queue passed, safety timestamp rounding and lint failed. Actual Alpine VoIP native import and upstream watch dry-run passed; generator syntax failure and dependency audit retained.
- [Provider parity run 6](../test/evidence/clean-v5.5.2-provider-parity-sixth.json): **37/37 at 24498ff**, including both provider migrations and all database fixtures, PostgreSQL build, lint, Redis, native and pure feature tests. All three generators ran twice, fingerprint stable, working tree unchanged, five audits passed. Live-read gate not run (no account variables).
- [Provider parity run 7](../test/evidence/clean-v5.5.2-provider-parity-seventh.json): 36/37 at 32060f3; both providers, build, 63 pure features (including restart ownership/race) and native gates passed. Only lint failed (two whitespace findings, subsequently corrected). Offline contract repeatability passed, unchanged working tree; live reads intentionally excluded.
- [Native stop, transport and Manager targeted evidence](../test/evidence/clean-v5.5.2-native-stop-transport-manager.json): 19/19 selected tests at ee86161; exact helper/test blobs and verified selected method excerpts. Manager source and embedded asset static verified; no full build, browser or connected account.
- [Group history control unit evidence](../test/evidence/clean-v5.5.2-group-history-control.json): local exact-blob tests and standalone strict TypeScript; full provider/service/contract gate pending.
- [VoIP owner and transport lifetime](../test/evidence/clean-v5.5.2-voip-owner.json): 11/11 local synthetic tests and standalone strict TypeScript; no native service wiring or live calls.
- [Group history retention and service authorization](../test/evidence/clean-v5.5.2-history-retention-service.json): 10 helper and 5 selected production-method tests passed; actual DB/HTTP/WhatsApp integration not verified.
- [Historical security inventory](../test/evidence/clean-v5.5.2-security-inventory.json): 59 high-severity package records, exact historical lock versions and 129 distinct advisory URLs across severities. No fresh scan or accepted exceptions.
- [Paired benchmark](../test/evidence/clean-v5.5.2-benchmark.json) (5 samples of 1,000 crypto iterations; 812 synthetic file keys; not live throughput).
- n8n: Neup123/n8n-nodes-evolution-api#25; exact method metadata matched the stable candidate. Prior synthetic n8n runtime results are not a live-server verification.

## Issue-by-issue status

All entries remain open pending their acceptance criteria. Passing a unit fixture is not proof of complete socket/application behavior. Runtime additions are separately gated where documented; new experimental outbound features and native lifecycle are disabled by default.

| Issue | Candidate work/evidence | Still required before closure |
|---|---|---|
| #61 | One in-process native send lease; raw API transport paths gated; instance-wide cooldown; Manager source and embedded selector removed; targeted helpers passed | Full service/contract and browser verification, normal Manager source build, cross-process/restart coverage; opaque raw transports do not prove content-policy enforcement |
| #62 | Stable native ACK/offline source guard and installed native fixtures instead of porting obsolete rc14 patch | Live/ignored/pre-pair status ACK and failure parity through connected service |
| #63 | Exact stable dependency lock, clean npm ci, PostgreSQL build/lint, 35-step suite, both provider typechecks at c3245521, 17 archive models and scoped MySQL query paths | Final HEAD retest, historical migration checksum review for existing DBs, production-equivalent image build/digest, release security gate |
| #64 | Auth persistence and durability fixtures, real Redis 812 keys, isolated PostgreSQL migrations | Full old serialized-session compatibility and rollback, failure injection, actual reconnect/encrypt/decrypt |
| #65 | Stable native QR/pairing patch guard and refusal handling, native fixtures | Successful disposable QR and code pairing and registered-session preservation |
| #66 | Local monotonic version resolver with opt-in flag and fixture coverage | Confirm live compatibility with protocol revision, production cache migration and real network timeout |
| #67 | Redaction tests; scoped critical fixes; 0 critical, 59 high and 26 moderate reported; installed-native Noise root/issuer/signature, malformed certificate, TLS rejection/trust and FFmpeg argv tests passed at 2eecadfa; removed raw on-demand history log | Final redaction/full gate, remaining advisory and retry risk disposition, clean production image |
| #68 | Opt-in stop ownership, logout cleanup retry, local unregistered pairing expiry, terminal removal fence, persisted close, stale QR fencing; 14 selected lifecycle tests passed | Full service import/build, real provider/auth persistence, event dispatch, process-restart behavior and disposable connected-account tests |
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
| #79 | Default-off explicit same-group text sharing; double-gated stored-bundle import/admin policy; durable unique claims; recheck archive rows and socket membership before dispatch; reject known disappearing/failed messages; 15 local tests including 5 selected production-method fixtures | Full service/DB/HTTP integration, actual history persistence and disposable client rendering; rechecks are not atomic with remote dispatch |
| #80 | Optional VoIP adapter and exclusive per-socket owner helper, connection-close cleanup and terminal disposal; 11 local tests passed | Root lock/production image integration, service wiring, authorized routes and consenting-device tests; exact published module imports passed in disposable Alpine |
| #81 | Opt-in linked media parent association validation | Full HD/album/image-poll parent ACK and partial failure scenarios |
| #82 | Opt-in channel send/mutation validation and role checks | Full channel media/poll/subscriber/server ACK semantics and owned-channel tests |
| #83 | Call context and replay/order helpers | Full interleaved event persistence/reconnect/webhook integration |
| #84 | Optional GIF mapping, upstream comparison and focused fixtures | Actual video rendering/attribution, existing sticker semantics through connected service |
| #85 | Generated 135 allowlisted methods, 204 runtime routes, 49 webhook events; repeatability/audits and n8n comparison | Final generated contract review, live-read checks and authorization/consumer end-to-end |
| #86 | Deduplicated upstream watch, fixture/dry-run evidence | Actual workflow dispatch evidence after authorized workflow activation; Coolify public dry-run passed and identified newer stable versions without adopting them |
| #87 | Measured paired crypto/file benchmark; sign/verify median 39975.32 → 202.40 ms per 1,000 iterations | Reconnect churn, listeners/socket resources, DB timing and actual throughput/image size |
| #88 | Isolated integration and backup/restore rehearsal, rollback runbook | Image digest, full acceptance matrix gates, disposable account and live readiness; release blocked |

## MySQL blocker

The initial compile gap was corrected: 17 archive models and migration, per-instance label/chat uniqueness, provider-specific parameterized JSON key/page queries, read/unread and Chatwoot/Meta paths, row locking for archive chain, and provider integration fixtures. Both provider generation and TypeScript checks passed on c3245521. PostgreSQL runtime and Redis passed on that commit. MySQL 8.4 still exposed two pre-existing historical migration incompatibilities. The strict-mode recipient aggregation fix was proven by progression past that migration in run 3; incompatible `ADD COLUMN IF NOT EXISTS` in fuzzy duplicate similarity was corrected in d5a839b. That correction and all later changes require a fresh migration and full runtime test. Historical migration checksum differences must be reviewed on already-migrated databases; no production migration, schema change or reset was attempted.

The isolated Coolify service `evolution-baileys-provider-parity` was stopped and observed exited. A subsequent service update to rerun the corrected migration was blocked by the tool safety check. No attempt was made to bypass it. A later disposable Coolify stack restored testing without modifying the blocked resource. Run 6 then passed every MySQL gate after historical-index and timestamp-precision corrections. See the run-specific evidence; this is a fresh database rehearsal, not proof of an existing production DB migration.

## Group history control

The new local helper suite passed 5/5 on Node 22.16.0 and strict standalone TypeScript with exact GitHub blob hashes. The draft integration commit 901c1ad adds the guarded native routes, provider ledger and migration fixtures, and OpenAPI changes. Both providers, full TypeScript/build/lint and generated contract reproducibility subsequently passed at 24498ff; service-level history persistence and authorization remain unverified. Both experimental feature flags remain disabled by default; no connected WhatsApp account was used.

## Security and rollback

Do not deploy until security and provider requirements are resolved. No unapproved upstream merge or re-adoption of the old reconnect implementation. Do not close issues merely because code is in the draft. Actual WhatsApp verification is postponed until offline blockers are resolved, with an explicit disposable account and no concurrent use of production credentials.

## Current gate limitation

The 19/19 targeted results do not replace full checkout compilation, lint, provider parity or deployment verification. Manager embedded asset is an interim deterministic transform, not a fresh source build. The native stop and send lease are process-local. No production rollout or real account was attempted.

## Subsequent targeted verification

26 local tests passed across the VoIP and group history suites. The exact blobs and selected method excerpt are recorded in evidence. The revised shared fixture harness is not a full service import, and the original lifecycle suite must be rerun after harness extraction. A minimal isolated Coolify Node echo/sleep probe remained exited even without a repository clone or dependencies; logs unavailable (`not_running`). It was removed, with no production changes. Full checkout/build/provider/lint and native dependency retest remain blocked. Security inventory records the historical audit only; prioritize HTTP/SSRF/credential handling, multipart parser and media decoder exposure, then transitive/build risks; no blind major dependency upgrade or exception approval. Release gate requires a fresh audit against final lock/image and documented disposition of every residual high/critical finding.

## Coolify application recovery

The Dockerfile Application deployment path recovered and a disposable Node 24.24.0 runner returned `ISOLATED_APP_OK`. The Compose Service path still remained exited. The exact candidate 20773e7d installed successfully in a disposable application; 3 installed-native security/thumbnail cases passed, all offline contract generators and 5 audits passed twice-generation repeatability, and tracked tree drift was zero. PostgreSQL fixture hostname readiness failed, so that run does not certify full build or provider parity. See [runtime evidence](../test/evidence/clean-v5.5.2-coolify-application-recovery.json). Manager source PR #7 separately passed `npm ci` and `npm run build` at 67dedd3 on Node 24.24.0; browser checks and replacing the interim embedded bundle are not certified. No production modification.

Loopback retry: Redis returned PONG, PostgreSQL TCP still refused the connection, but Prisma generation and the complete source build (`tsc --noEmit && tsup`) passed at 20773e7d. All 37 targeted fixtures, including selected service methods and the extracted lifecycle fixture, passed. Lint identified exactly two Prettier findings in `group-history-selection.ts`; whitespace corrected at 9a60807, retest pending. [Build and test evidence](../test/evidence/clean-v5.5.2-coolify-loopback-build.json). No full provider parity or production image verification on this revision.

## Official PostgreSQL runner and scoped security update

The disposable Dockerfile Application based on the official PostgreSQL 17 Bookworm image restored real database testing without using production. Run at 80fc9e9 passed 29/30 gates; the sole failure was the Redis fixture's intentional refusal of a non-test port. The runner now uses 56379 for loopback Redis and keeps existing Compose defaults unchanged. A fresh audit of the previous lock reproduced 59 high, 26 moderate, 0 critical. Scoped npm updates of axios, compression, express, form-data, multer and undici changed 26 lock entries and reduced the counts to 52 high, 24 moderate, 0 critical. Axios's new header types exposed three compile errors; shared content-type normalization and regression fixtures corrected those. An initial lock transfer through Coolify logs contained redacted public Express cookie dependency metadata; restored original then repaired from the official Express v4.22.3 manifest. The final lock SHA-256 exactly matches the npm-generated hash `52cb25d250f91d430b8339b71f1a8c87d9acabc3457d5238faef64be02539092`.

At **7e0813c5**, PostgreSQL 17.12/Redis/Node 24.24.0 returned **30/30 passing gates**, including complete fresh PostgreSQL migrations, TypeScript, build, ESLint, targeted service fixtures and Redis restart/isolation (812 synthetic prekeys). All offline generators/audits passed, no tracked drift. Fresh audit of the installed exact lock reproduced 52 high, 24 moderate, 0 critical. No residual security exceptions accepted. [Verified gate evidence](../test/evidence/clean-v5.5.2-pg17-verified-security-lock.json), [audit probe](../test/evidence/clean-v5.5.2-scoped-security-lock-probe.json), [29/30 preceding gate](../test/evidence/clean-v5.5.2-pg17-application-gate.json). MySQL 8.4 on the updated lock, production-equivalent final image and live WhatsApp are not certified by this PostgreSQL run.

MySQL 8.4.13 official Oracle Linux image subsequently passed **9/9** gates on the identical `7e0813c5` source and verified lock hash, including full fresh migrations, generation/typecheck, scoped identity/archive/outbound queue/safety and native security/thumbnail fixtures. The PostgreSQL and MySQL runs together pass **37/37 unique gates** (39 executions, two native security/thumbnail gates repeated). [MySQL evidence](../test/evidence/clean-v5.5.2-mysql84-verified-security-lock.json). Existing-production migration compatibility, final production image, residual security disposition and live-account acceptance remain open.

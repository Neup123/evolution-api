# Baileys 7.2.1 candidate acceptance

Target: exact Baileys 7.2.1 in draft PR #117. The tested 7.2.0 head `b42e0653f9317d9f5a96e271da8f8b307742b6b9` is retained as a historical comparator and rollback checkpoint only. There is no separate 7.2.0 release prerequisite. Earlier acceptance ledger and evidence retain their original source, lock and versions.

## Dependency and compatibility baseline

- npm-generated exact lock: Baileys 7.2.1, protococktail 3.1058448691.0, libsignal 7.0.1, baileys-core 0.6.1. The published Baileys 7.2.1 manifest requires protococktail ^3.1058448691.0; older protocol lock cannot satisfy that requirement. Do not mix independently upgraded packages.
- npm removes music-metadata and three exclusively removed transitive entries. Keep the existing audio-decode 2.2.3 peer until a separately justified compatibility change.
- The lock and manifest Git blobs match the isolated npm-generated artifacts byte for byte. First probe clean install and all version-guarded patch steps succeeded; four existing test files failed, with old explicit version assertions identified. See [first probe evidence](../test/evidence/baileys-7.2.1-lock-native-first.json). The exact version guards were retested successfully; see targeted verification below.
- Native lifecycle, voice, status, interactive, linked-media, newsletter and group-history feature opt-ins remain off by default. No state transition, API allowlist or permission expansion is introduced by this pin.
- [Official release notes](https://github.com/WhiskeySockets/Baileys/blob/v7.2.1/docs/release-notes/v7-2-1.mdx), #63, #118, #119, #120–#125. Historical review/registry probe is not a full provenance or security certification.

## Ordered acceptance

1. Re-run installed native pairing/status/ACK/prekey/revoke/transport/security/voice and selected service regressions. Review actual 7.2.1 API/schema and protocol changes.
2. #120 retry and LID, #121 media, #122 catalog, #123 groups/communities, #124 poll/presence, #125 newsletter. Fix actual fork gaps; reuse upstream implementation. Product writes still time out upstream and must not be presented as repaired.
3. Regenerate versioned contracts deterministically and align n8n consumers; retain existing allowlisted methods and backward-compatible request shapes unless a reviewed migration is needed.
4. Final combined provider parity, both existing-store migrations, exact lock audit, production-equivalent Alpine build and staging/rollback. Re-run shared disposable-account acceptance only with explicit approval at the end. No production rollout or merge approved.

Historical results: [7.2.0 ledger](clean-v5.5.2-acceptance-matrix.md). New version results must identify exact source and lock.

## Business catalog compatibility (#122)

The existing POST /business/getCatalog/{instanceName} accepts optional number, positive integer limit (default 10 per page), and optional opaque cursor. Omit number to use the connected account's native LID. The adapter returns at most five pages per request, preserving catalog, catalogLength, wuid, numberExists and isBusiness; catalogComplete indicates completion and nextPageCursor (when present) resumes an incomplete result. A repeated cursor, invalid owner or native query error fails explicitly rather than returning an empty/non-business success. POST /business/getCollections/{instanceName} accepts optional number and limit (default and cap 20). Empty successful arrays are distinct from errors. The generic /baileys/business methods remain available. Upstream productCreate, productUpdate and productDelete still time out in 7.2.1; do not retry an uncertain product mutation blindly. No real catalog or product mutation has been performed by the isolated fixtures.

## Targeted verification (2026-12-13)

- Tested source `c12326abf3236f5fe928babbcc18bc81a3e501f6`, lock SHA-256 `dce05e2ca5f634d9b55d5840d8bdb8f0164d433c1dfc37393f5bc0abc080b308`. Node 24 Bookworm isolated test container, no real WhatsApp account. 50 native and 49 selected service tests passed, zero failures or skips. PostgreSQL Prisma client generation, TypeScript, lint and offline contract generation/audits passed. See [third-run evidence](../test/evidence/baileys-7.2.1-targeted-third.json).
- Six generated contract blobs committed exactly in `e61dfa6`. Changes include optional group participant phoneNumber, video seconds type description, catalog cursor and positive integer limits. 206 runtime operations, 124 exact validator operations and 23 chat operations audited. #85 reopened for 7.2.1 consumer compatibility; earlier 7.2.0 n8n results are historical.
- Same lock's earlier npm audit --omit=dev: 10 moderate, 0 low/high/critical. Advisory-by-advisory assessment and production image gate still required (#67).
- #122 native MEX tests and service fixture pass. HTTP and downstream consumer tests remain; live catalog read deferred to shared final gate. Product writes not fixed by upstream.
- Added native community/participant, newsletter creation and poll V6 fixture files at `5d426c5`; these were outside the 99-test run and subsequently passed their separate eight-case gate. For #124, legacy raw poll-update projection covers only pollCreationMessage and V3. V6 hidden-participant behavior needs separate review at projection/webhook boundary before expanding derived voter lists. Native fixture is capability-only.
- Remaining acceptance: #120 retry/session deltas, #121 media deltas, #123–125 full fork paths, #85 n8n offline compatibility, provider parity and migrations, production-equivalent Alpine artifact, final real-account gate #88. No issue is accepted solely on a successful install or a historic version's evidence.

### Additional exact-version gates

- Source `e61dfa6`, same lock: full application build passed using PostgreSQL Prisma client; MySQL Prisma generation and TypeScript check passed. All generated files reproduced without tracked drift; 135 allowlisted methods, 206 runtime operations. Audit reproduced 10 moderate findings, no high/critical; root advisories and proposed (not applied) remediation recorded in [fourth-run evidence](../test/evidence/baileys-7.2.1-delta-fourth.json).
- The first additional group fixture run failed before assertions because the synthetic EventEmitter lacked createBufferedFunction. Corrected only the harness, not production behavior. Source `a71c0756d5cd4aef034474f16f9600d7a34f4f7d` then passed all eight new native cases (3 group/community, 3 newsletter creation, 2 V6 poll) with no failures or skips. See [delta retest](../test/evidence/baileys-7.2.1-delta-fifth.json). Total across the non-overlapping targeted test batches: 107 passing cases. This is not a single combined provider-parity run.
- Remaining: real database integration/migration and Alpine/staging build, n8n compatibility, #120/#121 upstream-specific regressions, #122 HTTP tests, #123/#124/#125 complete Evolution projection/authorization paths and final disposable-account verification. No issue closure or release inferred from native fixtures alone.

### Retry, media, poll and consumer follow-up

- Source `07ef94dfe40011221b3aca2af5d63f6c15a80765`: installed lifecycle 34/34, poll projection 7/7, PG Prisma generation, TypeScript and lint passed. Includes partial prekey refusal, retry budget, encryption target, presence, wrapper integrity; hidden/ambiguous poll parents do not generate derived voter identities. Raw archived protocol remains unchanged and is not an anonymity guarantee. [Evidence](../test/evidence/baileys-7.2.1-retry-poll-second.json).
- Source `95fe88af75249c82d6bb2d8233b39fe5fb9d60e2`: all seven installed media metadata tests passed after changing fixture helpers to explicit ESM extensions; PG Prisma generation, TypeScript and lint passed. The archive subcommand used a nonexistent filename and did not execute; correct archive service suite is included in provider parity. [Evidence](../test/evidence/baileys-7.2.1-media-metadata.json).
- n8n 2.10.4: exact 7.2.1 generated contract synchronized in draft Neup123/n8n-nodes-evolution-api#25. Build, lint, both audits, 15 actual isolated CLI workflows against loopback synthetic HTTP passed at `92fadf19839cabad5ac7e04dea6a49c7611d48e9`. Includes own catalog, opaque cursor, collections and participant update, credential and force-live shape. [Consumer evidence](https://github.com/Neup123/n8n-nodes-evolution-api/blob/c9a933eca51eb0c1eac0fd72dc034980a7ac4a17/test/evidence/baileys-7.2.1-n8n-runtime.json). No real server/account interaction.

### Provider and staging evidence

- Exact source `4148ba666919097222074ded6b825f1ef4405ca2`: [MySQL 8.4.13 provider gate](../test/evidence/baileys-7.2.1-mysql-gate.json) passed all 11 steps. PostgreSQL 17.12/Redis [gate](../test/evidence/baileys-7.2.1-pg-gate.json) passed 33 of 34; only build exited 137 during concurrent image builds (actual cause unverified), although preceding same application source and later Alpine build succeeded. First runs at 95fe88af failed provider event fixtures after poll method extraction; fixture now includes the real methods. Both actual DB integrations verified visible/hidden V6 projection, original archive keys, replay and tenant isolation.
- [Alpine staging HTTP](../test/evidence/baileys-7.2.1-staging-gate.json): 10 checks passed on 4148ba66, including actual Manager assets, production entrypoint/migrations, HTTP auth, runtime contract, restart persistence, scoped media routes and metrics peer validation. Test-only overlay; no registry digest or connected account or browser-to-API UI flow.
- [MySQL upgrade](../test/evidence/baileys-7.2.1-mysql-baseline-upgrade.json) passed both canonical and simulated historical checksum variants, 29 baseline migrations plus four pending; repeated deployment unchanged, sentinel and original checksum rows preserved. Historical checksum simulation does not reproduce an unmodified old SQL installation on strict MySQL 8.4.
- [PostgreSQL upgrade and restore](../test/evidence/baileys-7.2.1-postgresql-baseline-upgrade.json) passed on `113ce9df414e89ca96fbea2f1d6b9f0cf3d38bfe`: 69 existing migrations, 71 after upgrade, original checksums/sentinel retained, provider fixture passed, repeat deploy unchanged. Pre-upgrade pg_dump restored into independent fresh DB with original migration history and sentinel. No production state copied.

### Final sequential PostgreSQL re-run

Exact source `696fb0e86a52262138a16d15de48aad22917cb8a`, same 7.2.1 lock, Node 24.24.0, PostgreSQL 17.12 with disposable Redis: **34/34 steps passed**. The previously interrupted build completed, including 155 pure-feature, 62 native and 13 media compatibility cases with zero failures/skips. The newly added USync identity-refresh and animated WebP coverage ran within these gates. Existing-store and MySQL/Alpine evidence above was on the same application code; later changes comprise fixtures, scripts and documentation. [Final gate evidence](../test/evidence/baileys-7.2.1-pg-final-gate.json). Exact npm audit still exits 1: 10 moderate package records; zero high or critical. See [security gate](baileys-security-gate.md). No security exception, real-account acceptance, registry digest or production release approved.

### Paired synthetic benchmark

7.2.0 vs 7.2.1 on the same runner passed all 250 socket cycles per version and identical crypto workloads. Socket construction/query/close medians improved in this run; both versions end with zero active transports, identical residual listener counts. Crypto process peak RSS increased 5.7%. Full samples and limits: [benchmark notes](baileys-benchmark.md) / [raw evidence](../test/evidence/baileys-7.2.1-paired-benchmark.json).

## Remaining promotion blockers

The isolated candidate passed both provider gates, baseline migration/restore rehearsal, Alpine HTTP and n8n CLI fixture gates. Historical "remaining" bullets above describe earlier checkpoints. No connected WhatsApp account was used, no live-read audit, real account auth rollback, live product read/creation/community behavior, full browser-to-API UI or registry digest verification. Upstream product writes remain unsupported/time out. The production-only audit remains nonzero, and eight advisory IDs across three root dependencies require compatible remediation or explicit documented acceptance. Optional audio-decode 3/4 alternate-artifact validation and several detailed live/feature-level checks remain open; current 2.2.3 pin passed. No merge or production rollout authorized. Do not close acceptance tickets solely because the broad isolated gates passed.

## Operator acceptance checklist (not executed)

Before live acceptance, obtain explicit permission for a named disposable WhatsApp account, designated test peers/groups/channel, isolated database and storage, and the exact candidate image digest. Never reuse live production auth or connect the same account to two sockets concurrently. Keep feature opt-ins off except the single feature under test. Record expected vs observed results with synthetic identifiers and redact tokens and message content.

| Gate | Pass criterion | Related issues |
| --- | --- | --- |
| Pairing and restart | First pairing only on disposable account; persisted auth survives restart without another QR; no concurrent socket or repeated reconnect storm. | #63, #88 |
| Private and group message identity | Inbound/outbound, original PN/LID/participant/fromMe, retry/recovered edits/reactions, receipt states, delete accepted vs confirmed on peer; unknown result not blindly retried. | #22, #73, #120 |
| Offline delivery | Queue controlled offline traffic, then reconnect; verify one archive event per original key, bounded retries and status ACK without stalled backlog; no assumed delivery from preview count. | #62, #77, #124 |
| Media and polls | Upload/recover synthetic media, linked HD/album/image poll, sound sticker and thumbnails; confirm client rendering and parent identity, hidden voter projections and archive retention policy. | #81, #121, #124 |
| Business and group metadata | Own/authorized peer catalog, pagination/collections and error response, original participant identity and community approval; do not retry unsupported product mutations. | #122, #123 |
| Newsletter | Dedicated test channel; create without picture, observe accepted result, media thumbnail and webhook, no duplicate creation on unknown result. | #125 |
| Consumers and UI | Run actual live-read audit and selected n8n workflows against isolated instance; validate browser-to-API UI behavior and human identity display with controlled fixtures. | #39, #85, #88 |
| Rollback | Stop candidate, restore pre-upgrade disposable DB and auth snapshot to matching old image, verify reconnect and archive; record digest and rollback reconciliation. | #63, #88 |
| Security and release | Resolve or explicitly accept each residual advisory, confirm provenance and digest, verify test account isolation, and document operator approval before any merge or production rollout. | #67, #118, #119 |

Stop immediately for an unexpected recipient, cross-instance data, duplicate send, unplanned QR/reconnect, auth corruption, leaked secret, or ambiguous state-changing operation. Record failure; do not rerun mutations blindly. Broad isolated test success is not a substitute for this checklist. #86 still requires an authorized recurring/manual workflow dispatch; prior dry-run and connector-created review issues are not evidence of live writer permissions.

## Scoped MinIO parser remediation

The fully gated predecessor lock `dce05e2ca5f634d9b55d5840d8bdb8f0164d433c1dfc37393f5bc0abc080b308` is retained as historical evidence. Current candidate source `8d288b16d2d522f0020a8a8642b69308eb1f6a45` pins MinIO's scoped fast-xml-parser to 5.12.1, already resolved at the root and within MinIO 8.0.7's declared ^5.3.4 range. Exact npm-generated lock SHA-256 `afeee58aec8e0c6196b6641a1e3cc1235269e1fa9defd0d632c9960fc6ff6030`. Only the stale nested parser 4.5.7 and nested strnum 1.1.2 entries were removed, plus one override changed; Baileys 7.2.1 and protocol pins unchanged. First probe left the old lock unchanged, so did not count. Second probe verified actual installed MinIO resolution, clean npm ci, six XML/media/MinIO compatibility cases, PostgreSQL Prisma generate/typecheck, and 9 moderate package records (zero high/critical). GHSA-474x-hrwr-fgx4 and GHSA-7cfw-w2rf-f3jc no longer appear. See [exact probe evidence](../test/evidence/baileys-7.2.1-minio-xml-parser-probe.json). Remaining six advisory IDs are rooted at css-what and stream-json. This is not a clean audit or accepted exception. Full post-lock-change provider and Alpine gates are distinct from the earlier successful predecessor-lock gates.

### Post-remediation revalidation checkpoint

For lock `afeee58aec8e0c6196b6641a1e3cc1235269e1fa9defd0d632c9960fc6ff6030`: the targeted six compatibility cases and typecheck passed as recorded above. The full PG revalidation attempts `dcyoydcp4luxgfudcfxazfjz` and `vflyyoryz5ju2nk078unvwkm` stopped before running the provider gate (missing PostgreSQL sample configuration in copied image, then initdb not on PATH). Third deployment `d40zzkecbrykydfnl8dqfeyh` uses the full PostgreSQL image and explicit binaries; last observed status in progress, no terminal gate result. MySQL and Alpine full revalidation on this new lock not yet verified. The older lock's successful 34/34 PG, 11/11 MySQL, migrations/restore, and 10/10 Alpine results are retained, not relabeled as new-lock passes. No live or production activity.

### Completed post-parser-change PostgreSQL gate

Deployment `d40zzkecbrykydfnl8dqfeyh`, exact source `8d288b16d2d522f0020a8a8642b69308eb1f6a45`, lock SHA-256 `afeee58aec8e0c6196b6641a1e3cc1235269e1fa9defd0d632c9960fc6ff6030`: all 34 provider steps passed, including build, native and pure feature tests, Redis auth, contracts, media, security and lint. PostgreSQL baseline migration 69 to 71, repeated deployment, preserved checksum history and sentinel, and independent backup restore all passed. Audit remains 9 moderate package records, zero high or critical; no exception approved. [Exact terminal evidence](../test/evidence/baileys-7.2.1-patched-lock-pg.json). This supersedes the pending PG checkpoint, not the remaining MySQL/Alpine or live gates.

### Completed post-parser-change MySQL gate

Deployment `gb11hvjdkzvqgittg5aovcmk`, exact source `8d288b16d2d522f0020a8a8642b69308eb1f6a45`, lock SHA-256 `afeee58aec8e0c6196b6641a1e3cc1235269e1fa9defd0d632c9960fc6ff6030`: all 11 provider steps passed. Both canonical and simulated historical-checksum baseline upgrade scenarios passed, with 29 existing migrations, four pending applied, unchanged prior checksums and sentinel, provider fixtures and repeat deployment unchanged. [Exact terminal evidence](../test/evidence/baileys-7.2.1-patched-lock-mysql.json). The simulated legacy case is not a reconstruction of unmodified historical SQL on strict MySQL 8.4. No production data or live account.

### Completed post-parser-change Alpine and browser gate

Deployment `np5fp3rxadgnuviu15gfceh0`, source `8d288b16d2d522f0020a8a8642b69308eb1f6a45`, exact lock `afeee58aec8e0c6196b6641a1e3cc1235269e1fa9defd0d632c9960fc6ff6030` and Manager source `c28b43a86952f417765fce9e24db9c4a54e54109`. Production-equivalent Alpine image built, 11 HTTP gate checks and five actual browser CRUD steps passed (Chromium 158.0.8127.107, Playwright 1.57.0): login, create/persist single-send policy, edit after reload, duplicate and delete. External requests blocked by the browser fixture; no real connected account, external S3 or registry digest. [Exact terminal evidence](../test/evidence/baileys-7.2.1-patched-lock-alpine-browser.json). Together with patched-lock PG/MySQL gates and baseline upgrades, this completes the isolated integration and Manager settings-template CRUD checks for this lock, not the broader #39 identity-display UI issue or live/release acceptance.

## Final parser-remediated lock: PostgreSQL and audit

The current lock SHA-256 `3e6cf6fd2817206970799c87074e031a33ac7f5a4d2aa0922273100192c218fe` at `0fd719a52e38193e8d411bbee6182887888584e7` adds patched css-what 8.1.0 and MinIO-scoped stream-json 3.9.0 with a version- and source-guarded JSONL compatibility bridge; see [security gate](baileys-security-gate.md). The full PostgreSQL/Redis 34-step provider gate, baseline upgrade and backup restore all passed on deployment `cuwqesxxjxft2rlq7plyo35t`. Production-only npm audit **exited 0** (0 total records); no exception or suppressed finding. [Final-lock PG evidence](../test/evidence/baileys-7.2.1-final-lock-pg.json). The other lock hashes and audit counts above are historical. The new lock changes no generated API contract; server metadata, manifest and groups docs have identical Git blobs to n8n PR #25, which passed 15 isolated workflows. Real account, registry digest and release approvals remain separate.

### Final zero-audit lock Alpine and actual browser

Deployment `38klqdael7ty9vhjuqkqhqgm`, exact source `0fd719a52e38193e8d411bbee6182887888584e7`, final lock `3e6cf6fd2817206970799c87074e031a33ac7f5a4d2aa0922273100192c218fe`: production-equivalent Alpine build succeeded including the guarded postinstall. All four parser-compatibility tests passed on the actual musl image, all 11 HTTP gate checks and five Manager browser CRUD steps passed. [Final-lock Alpine evidence](../test/evidence/baileys-7.2.1-final-lock-alpine.json). Test-only DB/Redis/browser overlay; no registry digest or connected account.

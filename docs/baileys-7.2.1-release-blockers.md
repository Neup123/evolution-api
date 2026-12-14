# Baileys 7.2.1 remaining acceptance

This is the integration and remaining-acceptance ledger for Evolution 5.6.0 with Baileys 7.2.1, merged in #144 at `3c1a9e5128b61fc08ea7125c455fb258f4bda3cb`. The engineering scope of 13 issues has been closed with evidence; #22 and #88 remain open. The integrated code is not a certified connected-account release. No production auth may be copied, and production promotion remains separate.

## Verified baseline for this ledger

- PostgreSQL exact `d61563611e1e7c24dedb8134abd410be1faeab93`: [34/34 stages, 208 feature and 71 native cases](../test/evidence/baileys-7.2.1-standalone-webhook-postgres.json), including generated Baileys contract and standalone AsyncAPI version/schema checks.
- Same application behavior MySQL exact `3ea62f0e412109c3532f1042ef179c378ebab6e8`: [11/11 stages](../test/evidence/baileys-7.2.1-combined-generated-contract-mysql.json). Later changes include additional native test, HTML documentation, audit/test code and evidence; no database/runtime implementation delta.
- [Actual Alpine staging, named lookups and assignments](../test/evidence/baileys-7.2.1-combined-template-assignment-staging.json): exact `c1ea4c44dc668fb2cf3298932dd46248a854b145`, 15 HTTP and 14 browser checks (five CRUD + nine lookup/assignment). Real local PostgreSQL/Redis, real compiled Manager, served HTML, group contract, cross-instance contact and method isolation, recipient/cache-rule persistence, instance/group/contact assignment, friendly labels after reload, and target-specific unassignment. No connected WhatsApp. [Independent rerun with the improved disposable lifecycle](../test/evidence/baileys-7.2.1-combined-template-assignment-rerun.json) at exact `2aad8d9820d55276d75a3b45906b78456e98e891` again passed all 29 checks, STAGING_EXIT=0.
- [n8n consumer evidence](https://github.com/Neup123/n8n-nodes-evolution-api/blob/feat/24-stable-baileys-contract-candidate/test/evidence/baileys-7.2.1-group-contract-runtime.json): exact `958b261108225a7e63670fea228d4aa12eee1c99`, 20 actual CLI workflows, synthetic HTTP loopback. Server metadata and node metadata blob `f8842e9a83138ab8ded30ea4f6521b63ecfe85a2` identical.
- All 18 ordered integration PR edges from #116 through #144 have their direct bases as ancestors (`behind=0`, `ahead>0`): [lower stack](../test/evidence/baileys-7.2.1-pr-stack-ancestry-base.json), [upper stack](../test/evidence/baileys-7.2.1-pr-stack-ancestry-tip.json). Commit ancestry is not required CI. The complete ordered stack has since been integrated through #144; no production rollout.
- [Strict generator parity](../test/evidence/baileys-7.2.1-strict-contract-drift.json): exact `47c3c8d97d8d6a35c47d7c47defaab21f3ce480a`, 135 typed methods and 49 webhook events. Three intentionally changed generated artifacts were rejected; clean files were restored and compared. Standalone HTML version/join-request schema checks do not claim full semantic equality of every embedded schema.

## Current existing-database upgrade gate — PASS

Both providers passed on exact source `524a6b95c94488b99a926abbc634e9fb2bc9d71a`. The unique disposable fixture runner now verifies exact source and its local database directory, emits terminal evidence on failure or success, and cleans up its own database before the bounded log inspection window. Historical fixed-directory restart loops have been eliminated in the observed successful runs; no recovery of their earlier terminal output is claimed.

- [PostgreSQL upgrade and restore](../test/evidence/baileys-7.2.1-combined-postgresql-baseline-upgrade.json): 69→73 migrations, all previous checksums retained, five legacy message rows correctly classified, provider fixture and repeat deployment passed, independent pre-upgrade backup restore preserved all five rows and original schema. Deployment `3vdyqgcyeo79pgtjfjiphrlr`, `BASELINE_UPGRADE_EXIT=0`.
- [MySQL 8.4.13 upgrade](../test/evidence/baileys-7.2.1-combined-mysql-baseline-upgrade.json): both 29→35 migration scenarios passed, canonical and simulated historical checksums, five legacy message rows classified per scenario, provider fixture and repeat deployment passed; historical checksums preserved. Deployment `udvr5htq0e05730w8hejdimw`, `BASELINE_UPGRADE_EXIT=0`. The two known historic SQL variants were executed in corrected form and checksums simulated, not replayed unmodified.

The existing provider Actions workflow now includes the combined PR #144 branch and isolated jobs for both existing-database upgrades and paired local Docker image sizing. Workflow execution has not yet been observed via the connector. No registry publication, live database or WhatsApp login was performed.

## Integrated issue map and remaining acceptance

| Issue (implementation status) | Implemented/isolated evidence | Remaining acceptance |
| --- | --- | --- |
| #22 (open) delete message | #130; original message identity, authorization, pending/confirmed distinction, native admin revoke; archive and delete suites | Actual delete on consenting private and group peers, correct original message and receipt; do not infer deletion from HTTP 200 |
| #39 (closed) usability | Manager #7/#8/#9, API #142, built source pin, real browser CRUD, named lookup and all three assignment scopes on closed synthetic fixtures | Broader connected-account data and review of remaining field surfaces |
| #62 (closed) status ACK | #117 stable native receive, ignored/malformed status, ACK failure continuation, backlog and native status decrypt fixtures | Disposable inbound traffic and ACK/recovery |
| #63 (closed) pinned stable | #117 plus stack #126–#144; exact 7.2.1 lock, builds, provider/security/native and documented contracts | Shared account/auth/restore and approved release promotion |
| #73 (closed) message identity | #129/#130/#132; archived author, PN/LID retry, canonical key and deletion regression | Connected retry/recovered edit, revoke, reaction, receipt and replay |
| #77 (closed) status | #117/#132; installed status receive/scoped decrypt, archive classification and bounded mention fixtures | Real personal/group/channel status delivery and client rendering, experimental opt-in only |
| #81 (closed) linked media | #128/#131/#133/#134/#138; canonical parent ACK/queue, binary envelope bounds, restart, duplicate and uncertainty fences; n8n request fixtures | Actual album/HD/image-poll rendering, parent acceptance and partial failures on consenting peers |
| #86 (closed) release watch | #135 reconciled into #144; eight fixture tests and actual public read-only dry-run | Real GitHub Actions dispatch of reviewed workflow, verify scheduled writer permission without creating unintended review issues. No dispatch action exposed by current connector |
| #87 (closed) benchmarks | #139 reconciled into #144; paired socket/crypto, Redis auth, actual final-stage application payload (see benchmark ledger) | Exact full Docker image size via disposable Docker host; registry digest only on approved publication; connected resource/throughput measurements |
| #88 (open) staging/rollback | #142/#144; both providers, isolated migration/backup restore, legacy auth round-trip, actual HTTP/browser staging | Approved disposable account and peers, live read/reconnect/restore, exact image provenance and release review |
| #120 (closed) retries | #137; installed per-ID retry budget 1/4, partial companion failure, own PN/LID device, one ciphertext per target, repeated sessions and new/changed LID refresh | Real recipient delivery and reconnect/partial fan-out in shared matrix, compare live behavior |
| #123 (closed) groups | #127/#136/#141/#143/#144; native PN/LID, community group-node parsing, empty/error, account cache fence, join-request display name and LID moderation tests | Connected community/approval UX and data mapping. Bot public-profile not in current direct allowlist; no permission expansion |
| #124 (closed) poll/presence/offline | #137; native V6, hidden-voter projection, presence and offline preview/count tests, media and n8n regressions | Real mobile notifications and poll rendering with opted-in fixture |
| #125 (closed) channels | #136; installed no-picture creation, thumbnail and accepted/unknown outcome protection | Actual owned disposable channel creation and thumbnail/client result |
| #140 (closed) PN/LID resolution | #141/#143/#144; account-owned metadata, local-first mapping, unresolved refusal, native modify and LID-only moderation; docs/consumer parity | Real PN/LID-addressed groups and approval operations, no production group use |

The detailed [disposable-account runbook](baileys-disposable-account-acceptance.md) defines phases, stop conditions, and evidence boundaries. [Benchmark ledger](baileys-benchmark.md) records both improvements and regressions. [Staging and rollback](baileys-staging-rollback.md) distinguishes synthetic restore from live rollback. The fixture credentials are disposable and must never be reused. The remaining connected-client, workflow-dispatch and exact image acceptance items from closed implementation issues are consolidated under #88. The original deletion report #22 remains open until an actual authorized peer deletion is observed.

## Required external inputs

A designated disposable WhatsApp account, a consenting peer/device and disposable group/channel ownership are required to run the connected matrix. Neither production credentials nor account activation are inferred from access to the repository or Coolify. A Docker host with a supported local image-inspection command is required for exact local OCI image sizing. Current connector has no Actions dispatch operation; the old default-branch watcher is not a substitute for the reviewed dry-run workflow. A release approval is separate from tests.

## Integrated release version and publication boundary

The integrated candidate identifies as Evolution **5.6.0**, Baileys 7.2.1. Commit `c491f5dc6448c9ced9a9882f81cad22216c3b707` changes only package and root-lock version metadata, generated OpenAPI info.version and contract-version.json. All dependency entries are unchanged. Historical test logs retain their actual source revision and lock hash. The n8n contract manifest is synchronized separately (Neup123/n8n-nodes-evolution-api#27). The final combined PR is the single large integration point; avoid repeating already verified unchanged application tests on intermediate stacked PRs.

Main pushes may publish a SHA-addressed candidate image, but do not move `latest` or any version tag. A version-tag push or an explicit main-branch publish dispatch is a separate release action; the production service remains pinned to `v5.5.2` at the observed checkpoint. No connected-account acceptance, production upgrade, new tagged release or final image digest is claimed.

## Final combined CI entry point

The existing read-only provider parity workflow also supports an explicit manual dispatch on `main` after #144 was merged. The dispatch uses the actual selected commit for checkout, logs and artifacts; the same full jobs cover provider parity, two existing-store upgrade cases and local Docker image sizing. This avoids reopening the historical PRs or running the entire gate after each minor edit. No actual dispatch or new terminal evidence is asserted. See [staging and rollback](baileys-staging-rollback.md#final-combined-ci-from-main).

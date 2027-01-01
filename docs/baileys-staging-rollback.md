# Stable staging and rollback (#88)

> **Version-specific historical evidence; rollback invariants retained.** The 7.2.1 pins, prior source revisions, Manager revision, workflow branches and recorded gates below describe earlier rehearsals. Do not apply old pins or commands as a current #196 gate. Keep the immutable-image, tested-backup/restore, exclusive-socket and no-unreviewed-migration safeguards; any later approved staging or rollback must identify the exact target revision and compatible state. See the [Baileys 7.4 security-core draft](baileys-740-security-core.md).

Release is blocked until every required gate is verified; this branch is a test harness, not a deployment. Integrate reviewed draft branches into an isolated checkout, resolve exact 7.2.1 lock, regenerate and commit API docs first. Use Node 24 and a disposable Docker host/checkout with no .env or mounted production data. Run the isolated provider gates in `scripts/test-provider-parity.mjs --disposable-compose`, the MySQL upgrade gate in `scripts/test-mysql-baseline-upgrade.mjs --disposable-compose` (dedicated fixture socket), the PostgreSQL upgrade/restore gate in `scripts/test-postgresql-baseline-upgrade.mjs` (dedicated disposable PostgreSQL server only), and the final-image smoke gate in `scripts/test-staging-http.mjs --disposable` against a newly migrated local database. Use the reviewed Dockerfile with the exact source revision; do not use a production database or publish the fixture image. Evidence must distinguish local image ID from registry digest and record exact revisions, lock hashes, and command exits. Remove temporary resources after collecting evidence. Do not copy production credentials. Review logs before sharing.

## Promotion matrix (see current acceptance ledger)
- exact dependency integrity and upstream security advisory fixtures; native ACK, QR refusal, pairing lifecycle, reconnect storm and shutdown;
- synthetic credentials round-trip across both versions, Redis/Prisma, failure rollback; PostgreSQL and MySQL migrations/restore;
- disposable account, one connected client at a time: inbound/outbound text, old/new group metadata/settings, receipt state, archive, media reupload, offline replay, safety/queue, calls only when approved;
- enabled experimental feature only after explicit client compatibility and privacy/authorization checks; default disabled;
- generated OpenAPI/AsyncAPI and n8n workflow consumer fixtures; inspect webhook dedup and old routes;
- clean staged image, monitor memory/listeners, auth error rates, reconnect, queue unknown outcomes, readiness and actual image registry digest.

## Rollback rehearsal
Capture exact prior image digest, schema and isolated synthetic auth snapshot before staging upgrade. Stop candidate before restoring old image; never run two sockets for same identity. Restore disposable DB and auth snapshot, not an unreviewed down migration; verify old image can reconnect and read archive. For a future approved production change, record actual running version, review migration compatibility, take verified backups and a rollback window; stop candidate on unexpected auth errors, disconnect loops, lost receipts, data corruption or duplicate sends. Do not restore production data automatically or discard messages written after backup: require explicit operator approval and reconciliation plan. No production deployment is authorized by this draft.


## Existing MySQL migration history

`npm run db:deploy` (also used by Docker startup) and `npm run db:deploy:win` use the same provider dispatcher. For MySQL, the target database must already exist, even for a new empty installation. The command generates the MySQL client, reads only schema object names and Prisma migration name/checksum/finish/rollback metadata, then prepares an ephemeral migration tree. The two original v5.5.2 SQL files are retained in `prisma/mysql-history-v5.5.2/` and selected only when a successfully applied history row exactly matches their pinned SHA-256. Fresh databases receive the corrected canonical migrations instead. Source files and `_prisma_migrations` checksums are not rewritten; Prisma alone applies pending migrations. Unknown checksums, unfinished or duplicate applied rows, historical gaps and nonempty databases without migration history fail closed. Temporary files are removed after success or failure.

Run with the existing database configuration and one migration operator at a time, after taking a tested backup. This is not a schema-drift check or a rollback guarantee. A disposable existing-MySQL baseline-to-candidate rehearsal must verify original checksums, sentinel data, new migrations, provider fixtures and idempotent repeat before release. Do not use `migrate resolve`, edit `_prisma_migrations`, or reset a production database to bypass a failed preflight. The standalone `check-mysql-migration-history.mjs` is a canonical-only diagnostic; the deploy dispatcher additionally recognizes the two explicitly archived legacy variants.

## Manager source assets

The candidate Dockerfile builds the public Manager fork at exact revision `c91d8ace5e471590dafdf4b60c420f9b91ef2a96` with its committed lockfile, validates the shared settings mapping and uses the Vite output. The historical checked-in `manager/dist` remains a local checkout fallback; it is not copied into the candidate production image. `manager/dist/source-revision.txt` identifies the source used by the image. No GitHub token is required for the public Manager checkout. To reproduce locally, clone the Manager fork, check out that exact commit, run `npm ci`, `node --test scripts/test-mistakes-settings.mjs scripts/test-template-targets.mjs`, and `npm run build`, then replace the local API checkout's `manager/dist` with the resulting `dist` directory and run `npm run test:review-surfaces` before using it. The single build pin is `manager/source-revision.pin`, copied separately into the image and compared to the generated asset revision by the staging gate. Update the pin only after reviewing and testing the Manager revision. A source build and static surface check do not prove browser behavior or connected-device compatibility.

## Metrics access

`METRICS_ALLOWED_IPS`, when configured, matches only the actual socket peer IP. IPv4-mapped IPv6 is normalized; CIDR ranges are not supported. Forwarded headers cannot grant access. A deployment behind a reverse proxy must protect the metrics route at that proxy and retain Basic Auth; do not broadly allow a proxy that exposes metrics to arbitrary callers.

## Authentication downgrade boundary (#64)

The paired isolated Redis and PostgreSQL Prisma/file-backed fixtures verify the same ten legacy key categories and credentials across RC14 -> 7.2.0 -> RC14 and, on the final zero-audit lock, RC14 -> 7.2.1 -> RC14. The later adapter changes only affect explicit credential removal (strict serialized Redis deletion and hybrid Prisma+Redis cleanup); their failure and retry semantics were independently tested. Do not treat this as compatibility of every newly generated stable Signal record: native message-secret keys and any new-only key formats are not certified readable by RC14. A downgrade must restore the verified pre-upgrade auth snapshot with the matching database and old image, after stopping the candidate. Do not point RC14 at a post-upgrade auth store and assume it is reversible. Reconcile messages written since the snapshot. Real private/group encryption and reconnect without QR remain the final disposable-account test in #88.

## 7.2.1 rehearsal status

See [current acceptance ledger](baileys-7.2.1-acceptance.md) for exact evidence. MySQL 8.4 canonical and simulated historical-checksum upgrades, PostgreSQL 69-to-71 migration upgrade and independent pre-upgrade backup restore, and Alpine HTTP staging passed in disposable fixtures. The 7.2.0 checkpoint remains historical, not a rollout prerequisite. The final lock additionally passed 11 Alpine HTTP steps and five actual browser CRUD steps; these do not demonstrate live account pairing/reconnect, restoration of real authentication state, published-image provenance, or broader identity-display UX. Explicit approval and a designated disposable account are required for live acceptance; production remains untouched.
 
The [final-lock paired auth evidence](../test/evidence/baileys-7.2.1-final-lock-paired-auth.json) records all nine successful phases including 812 Redis prekeys and ten legacy categories in both backends. Live rollback remains unverified.


## Repeatable disposable Alpine overlay

From a clean checkout with no production .env or mounted data, combine the application Dockerfile and the additive staging overlay:
```sh
cat Dockerfile scripts/staging-alpine-overlay.Dockerfile | docker build -f - --build-arg SOURCE_REVISION="$(git rev-parse HEAD)" -t evolution-staging-local .
docker run --rm evolution-staging-local
```
The overlay installs local PostgreSQL, Redis and Chromium and runs the existing production entrypoint and browser/HTTP smoke tests against generated fixture credentials on loopback. It is not a distributable image. The test scripts assert the exact Manager revision and refuse a deployment .env. Record the terminal STAGING_EXIT and source revision; do not infer a registry digest or real WhatsApp acceptance from this test.

## Current open-issue acceptance ledger

See [the integrated issue map and remaining acceptance blockers](baileys-7.2.1-release-blockers.md). The ledger is the current readiness index, not a release approval. Official standalone HTML regenerated at blob `c119d643d33bef854d020f30b736f61d09226665`; [strict provider evidence](../test/evidence/baileys-7.2.1-standalone-webhook-postgres.json) and [actual HTTP/browser evidence](../test/evidence/baileys-7.2.1-combined-webhook-manager-staging.json) preserve exact revisions. Paired final application payload measurement is in [the benchmark ledger](baileys-benchmark.md).


## Existing-database upgrade gate (both providers)

From the combined candidate checkout, use an isolated Docker host. The upgrade images clone exactly the source revision passed at build time (including baseline Git history), and create their own temporary databases. Do not mount any host data or pass deployment connection settings.

```sh
revision="$(git rev-parse HEAD)"
docker build --build-arg TEST_SOURCE_REVISION="$revision" -f Dockerfile.test-postgres-upgrade -t evolution-pg-upgrade-fixture .
docker run --rm -e EVOLUTION_FIXTURE_EVIDENCE_HOLD=0 evolution-pg-upgrade-fixture
docker build --build-arg TEST_SOURCE_REVISION="$revision" -f Dockerfile.test-mysql-upgrade -t evolution-mysql-upgrade-fixture .
docker run --rm -e EVOLUTION_FIXTURE_EVIDENCE_HOLD=0 evolution-mysql-upgrade-fixture
```

The shared fixture runner creates and removes a unique local database root; the scripts independently verify the data directory before running migrations. The exit marker `BASELINE_UPGRADE_EXIT=0` is required along with the provider-specific structured result. The default 900-second post-test evidence window is useful for Coolify log retrieval; CI sets it to zero and captures terminal evidence. The test only measures synthetic stores and does not authorize live migration.

Exact source `524a6b95c94488b99a926abbc634e9fb2bc9d71a` passed [PostgreSQL 69→73 migrations and independent baseline restore](../test/evidence/baileys-7.2.1-combined-postgresql-baseline-upgrade.json) and [both MySQL 29→35 migration scenarios](../test/evidence/baileys-7.2.1-combined-mysql-baseline-upgrade.json), including historical checksums, five legacy message rows and idempotent repeat. The two historic MySQL migration variants were represented by corrected SQL and simulated old checksums. No real account or database was copied.

The existing provider-parity Actions workflow now covers the combined branch, the two migration fixtures and the local final-image sizing script. No registry publishing step is present. Workflow configuration is committed; observed Actions execution remains a separate verification requirement.

## Final combined CI from main

After the integrated stack has landed, use **Actions → Clean Baileys provider parity → Run workflow → main**. This one deliberate full gate runs the existing provider parity, both existing-store upgrade/restore fixtures, and paired local Docker image sizing, without publishing or connecting WhatsApp. A manual run selects the exact dispatched main SHA, verifies checkout identity, and retains per-job artifacts. Historical candidate PR triggers are unchanged. Non-main manual runs skip these jobs. Ordinary documentation or small fixes do not schedule a new full gate. The workflow does not claim connected-device acceptance or a registry digest; those remain in #88 and #22. Do not retry failed steps blindly. Read the actual job conclusions and artifacts.

## Publish an immutable staging candidate without promoting latest

Use **Actions → Publish fork image to GHCR → Run workflow → main**, leaving `promote_latest` unchecked. This builds and publishes the selected source as its existing short SHA tag and a full SHA tag. It does not update `latest` or create a release/version tag. The workflow verifies that the full SHA tag resolves to the digest returned by Buildx and records the immutable `ghcr.io/neup123/evolution-api@sha256:…` reference and exact source in the run summary. Use that reference for a future approved disposable staging deployment. The same candidate tags are published on ordinary main pushes. A version-tag push or explicitly checked `promote_latest` input on main is a separate release action; neither is needed for evidence. A successful publish does not establish connected-account or rollback acceptance.

# Stable staging and rollback (#88)

Release is blocked until every required gate is verified; this branch is a test harness, not a deployment. Integrate reviewed draft branches into an isolated checkout, resolve exact 7.2.0 lock, regenerate and commit API docs first. Use Node 24 and a disposable Docker host/checkout with no .env or mounted production data. Run the isolated provider gates in `scripts/test-provider-parity.mjs --disposable-compose`, the MySQL upgrade gate in `scripts/test-mysql-baseline-upgrade.mjs --disposable-compose` (dedicated fixture socket), and the final-image smoke gate in `scripts/test-staging-http.mjs --disposable` against a newly migrated local database. Use the reviewed Dockerfile with the exact source revision; do not use a production database or publish the fixture image. Evidence must distinguish local image ID from registry digest and record exact revisions, lock hashes, and command exits. Remove temporary resources after collecting evidence. Do not copy production credentials. Review logs before sharing.

## Promotion matrix (not yet run)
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

The candidate Dockerfile builds the public Manager fork at exact revision `cade71c4ec2f3ebdc08a894af029c76f2dba157e` with its committed lockfile, validates the shared settings mapping and uses the Vite output. The historical checked-in `manager/dist` remains a local checkout fallback; it is not copied into the candidate production image. `manager/dist/source-revision.txt` identifies the source used by the image. No GitHub token is required for the public Manager checkout. To reproduce locally, clone the Manager fork, check out that exact commit, run `npm ci`, `node --test scripts/test-mistakes-settings.mjs`, and `npm run build`, then replace the local API checkout's `manager/dist` with the resulting `dist` directory and run `npm run test:review-surfaces` before using it. Update the pin only after reviewing and testing the Manager revision. A source build and static surface check do not prove browser behavior or connected-device compatibility.

## Metrics access

`METRICS_ALLOWED_IPS`, when configured, matches only the actual socket peer IP. IPv4-mapped IPv6 is normalized; CIDR ranges are not supported. Forwarded headers cannot grant access. A deployment behind a reverse proxy must protect the metrics route at that proxy and retain Basic Auth; do not broadly allow a proxy that exposes metrics to arbitrary callers.

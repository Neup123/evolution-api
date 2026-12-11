# Stable staging and rollback (#88)

Release is blocked until every required gate is verified; this branch is a test harness, not a deployment. Integrate reviewed draft branches into an isolated checkout, resolve exact 7.2.0 lock, regenerate and commit API docs first. Use Node 24 and a disposable Docker host/checkout with no .env or mounted production data. Run `node scripts/verify-baileys-staging.mjs --disposable`. It provisions only a randomly named disposable PostgreSQL container on a loopback ephemeral port, runs install/audit/migrations/tests/contracts, generates both Prisma clients, builds a version-labeled local image (not pushed), rehearses restore to a fresh DB and removes the test DB. Evidence includes local image ID, lock hash, commit and command exit codes; a local image ID is not a registry digest. Remove the test image manually after review. Do not copy production credentials. Review logs before sharing.

## Promotion matrix (not yet run)
- exact dependency integrity and upstream security advisory fixtures; native ACK, QR refusal, pairing lifecycle, reconnect storm and shutdown;
- synthetic credentials round-trip across both versions, Redis/Prisma, failure rollback; PostgreSQL and MySQL migrations/restore;
- disposable account, one connected client at a time: inbound/outbound text, old/new group metadata/settings, receipt state, archive, media reupload, offline replay, safety/queue, calls only when approved;
- enabled experimental feature only after explicit client compatibility and privacy/authorization checks; default disabled;
- generated OpenAPI/AsyncAPI and n8n workflow consumer fixtures; inspect webhook dedup and old routes;
- clean staged image, monitor memory/listeners, auth error rates, reconnect, queue unknown outcomes, readiness and actual image registry digest.

## Rollback rehearsal
Capture exact prior image digest, schema and isolated synthetic auth snapshot before staging upgrade. Stop candidate before restoring old image; never run two sockets for same identity. Restore disposable DB and auth snapshot, not an unreviewed down migration; verify old image can reconnect and read archive. For a future approved production change, record actual running version, review migration compatibility, take verified backups and a rollback window; stop candidate on unexpected auth errors, disconnect loops, lost receipts, data corruption or duplicate sends. Do not restore production data automatically or discard messages written after backup: require explicit operator approval and reconciliation plan. No production deployment is authorized by this draft.

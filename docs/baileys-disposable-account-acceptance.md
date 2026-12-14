# Disposable-account acceptance and evidence runbook

This is a release-blocking verification plan, not authorization to connect an account, send a message, publish an image, or deploy production. The offline fixtures use synthetic data only. Keep the candidate opt-ins disabled except for the specific isolated scenario under test.

## Setup and stop conditions

- Record API source revision, exact lock SHA-256, Manager revision, image digest (registry digest only after approved publication), database provider/version, and fixture configuration. Confirm the staging resource is isolated; do not mount or copy production credentials or data.
- Use only an explicitly approved disposable WhatsApp account, a second consenting test participant/device where the scenario requires one, and disposable group/channel ownership. Never use a production number, customer group, mailing list or community. Keep one socket owner per account. Do not send to non-fixture recipients.
- Use synthetic content with unique run identifiers. Record event names, timestamps, canonical message identifiers and pass/fail, not QR/pairing codes, tokens, auth keys, phone numbers, encrypted payloads or personal message bodies. Redact logs and artifacts.
- Abort if the account gets a challenge or restriction, a duplicate send occurs, tenant scope is violated, the old socket still owns the connection, migration/backup integrity fails, or a required guard fails. Do not retry unknown send outcomes blindly. Do not fall back to production credentials.

## Ordered scenarios

| Phase | Issue coverage | Required observed result |
|---|---|---|
| 1. Baseline capture and auth | #63 #64 #65 #66 #68 #88 | Isolated backup and verified restore; pair by QR and separately by pairing code as supported, persist session, restart once, reconnect with stable identity, compare selected WA Web version; do not run baseline and candidate sockets concurrently. |
| 2. Inbound and reconnect | #62 #69 #70 #73 #120 #123 #140 | Controlled mixed direct/group/status/receipt traffic and offline batches >100; interrupt catchup then resume; verify ACK outcome, canonical archive identity, edit/reaction/revoke and recovered messages, no lost or duplicate logical effects; live-after-backlog and contact/group metadata converge. On disposable groups test PN/LID aliases in add/remove/promote/demote, native modify where supported, and approve/reject using the original LID-only request. Verify the account-scoped cached mapping is not reused after a different disposable account is paired. |
| 3. Outbound safety and media | #61 #71 #72 #75 #76 #87 | Queue overlapping synthetic sends with explicit consent; verify configured cooldown, no duplicate send after ambiguous failure, server-accepted result distinct from delivery/read/play; use actual allowed proxy if applicable; deliberately expire a test media URL, validate reupload or record inability; observe prekey/reconnect and resource bounds without forcing a re-pair storm. |
| 4. Message secrets | #74 | Send/receive synthetic poll, event response and encrypted reaction; verify decryption after restart, legacy archive fallback where supported, direction/tenant scope and deletion/expiry behavior. Never log the secret itself. |
| 5. Experimental feature matrix | #77 #78 #79 #81 #82 #84 #124 #125 | Enable one feature at a time: status/mentions, interactive buttons/list, guarded group history sharing, linked media/album/image-poll parents, owned newsletter media/poll/mutation/roles, GIF and existing sticker semantics. Verify actual supported client rendering, permission denial, parent ACK and partial failure. For queued linked media, force a pre-send policy refusal, confirm PENDING without delivery, restore the policy, verify one dispatch and no automatic replay on unknown outcome. Check V6 poll visibility, presence preference and no-picture owned-channel creation separately. Mark unsupported or unavailable modes explicitly, not passed. |
| 6. Calls | #80 #83 | Only between consenting disposable devices; verify incoming audio, call metadata and missed-call/webhook events through reconnect, exclusive owner and teardown; no outbound/group/video claim unless implemented and separately accepted. |
| 7. Consumer and operational checks | #67 #85 #86 #88 | Compare live-read authorization and connected n8n request/event schema against the generated contract; observe actual release-watch workflow dispatch separately using authorized tooling; review residual security findings and exact registry digest before release approval. |

## Evidence record for each scenario

Record `runId`, exact revision/lock/provider, issue, scenario, prerequisites, timestamps, expected result, observed redacted result, verification method, and verdict (PASS/FAIL/BLOCKED/NOT APPLICABLE). A missing feature or disconnected account is not a pass. For outbound outcomes differentiate accepted, delivered, read, played, failed and unknown; compare canonical IDs and event counts. For expiry use disposable data only. For timing and performance note host/runtime, workload, samples, peak memory measurement method and limitations.

After the run, disconnect the disposable account, revoke test-only sessions if approved, preserve only sanitized evidence, and remove disposable staging resources. Record failures against the issue acceptance matrix. No automatic release, merge, or production rollback.

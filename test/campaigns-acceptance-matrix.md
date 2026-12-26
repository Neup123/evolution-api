# Campaign acceptance matrix — issue #168

Stack: PR #173 targets campaigns-168 (PR #170). This matrix records evidence at acceptance head ce37dc20786a45bd1fae0d79e0ce2424699b7738, not a claim that subsequent revisions pass.

## Evidence

- Push acceptance workflow: [51496930605](https://github.com/Neup123/evolution-api/actions/runs/51496930605), job 159145964449, success.
- Pull-request acceptance workflow: [51496936379](https://github.com/Neup123/evolution-api/actions/runs/51496936379), job 159145983752, success.
- Both report 17 tests: 11 passed, 0 failed, 6 TODO, 0 skipped.
- Separate backend workflow [51496936366](https://github.com/Neup123/evolution-api/actions/runs/51496936366), job 159145983704: failure, 25 passed and 1 failed. This is not an acceptance-suite failure.

Run: `npm ci` followed by `npx tsx --test test/campaigns-acceptance*.test.ts`. Dedicated workflow: `.github/workflows/campaigns-acceptance.yml`.

## Criteria

Pass means the named executable synthetic test passed at the recorded revision, not that live WhatsApp or complete HTTP integration was verified. Partial means an executable test passed but a separate integration TODO remains. Pending means no executable acceptance assertion exists yet. Endpoint paths labelled proposed are not confirmed API contracts.

| # | Requirement | Test file (under test/) | Status at recorded revision | Pending endpoint / integration |
|---|---|---|---|---|
| 1 | Dedupe across sources; exactly one send | campaigns-acceptance.test.ts | Partial: normalized identical phone rows and dispatch reservation | Proposed POST /campaigns/:id/recipients/import; normalization at HTTP import boundary; start-to-dispatch worker wiring |
| 2 | AND/OR audience sets | campaigns-acceptance.test.ts | Pass: exact intersection and union; campaign isolation | None marked TODO; real contact discovery not exercised |
| 3 | Stickiness beats region preference | campaigns-acceptance.test.ts | Pass: original sender and unavailable sender | None marked TODO; previous conversation supplied as context |
| 4 | Mandatory and preferred +1 routing | campaigns-acceptance.test.ts | Pass: eligible match, disconnect, veto and cap fallback behavior | None marked TODO |
| 5 | Private cap wins both directions | campaigns-acceptance-settings.test.ts | Pass: lower, higher, exact boundary and zero | None marked TODO; sender usage supplied as snapshot |
| 6 | Forbidden numbers excluded | campaigns-acceptance-settings.test.ts | Pass: all/explicit participation and alternative sender | None marked TODO; private settings supplied as snapshot |
| 7 | Variable defaults and language fallback | campaigns-acceptance-settings.test.ts | Pass: explicit, previous, country, fallback; empty and whitespace values | None marked TODO; language hints supplied as context |
| 8 | Preview not locking later additions | campaigns-acceptance-settings.test.ts | Partial: local HTTP preview, storage additions and synthetic dispatch | Proposed POST /campaigns/:id/recipients/import; POST /campaigns/:id/start to worker wiring |
| 9 | Reply from original sending number | campaigns-acceptance-delivery.test.ts | Pending: TODO only | Proposed GET /campaigns/:id/replies and POST /campaigns/:id/replies; verify outbound transport instance equals persisted original sender |
| 10 | Opt-out and cross-campaign cooldown | campaigns-acceptance-delivery.test.ts | Partial: persisted suppression and supplied cooldown context | Inbound reply/event handler (no endpoint path specified); automatic STOP suppression and history-to-dispatch integration |
| 11 | Disconnect redistribution without resending | campaigns-acceptance-delivery.test.ts | Partial: refreshed snapshot and sent/uncertain reservations | Worker disconnect-event integration (no endpoint path specified); automatic redistribution |
| 12 | Import/start idempotency | campaigns-acceptance-delivery.test.ts | Partial: storage receipts, conflict and dispatch dedupe | Proposed POST /campaigns/:id/recipients/import and POST /campaigns/:id/start to worker integration; repeated HTTP Idempotency-Key requests |

## Coverage boundaries

All transports are synthetic; HTTP tests bind only to a local loopback server. No production WhatsApp instance, real credentials or real recipient data is required. Memory storage is used; this matrix does not certify PostgreSQL, actual contact discovery, live private settings, background-worker scheduling, or inbound/outbound WhatsApp integration. The independent backend workflow owns its own coverage.

The six TODOs are outstanding acceptance obligations, not successful tests. When interfaces land, replace each TODO with assertions against the actual documented API/event contract and record fresh exact-head push and PR evidence. Do not mark the entire issue accepted solely because the isolated suite is green.

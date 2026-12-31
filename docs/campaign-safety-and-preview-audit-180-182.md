# Draft acceptance checklist — #180 / #182

Scope: post-landing draft evidence, based on API `2085b2c2c0989ee10fe7f115644489f3133a48a0` and manager `887b56878d6482f7d5f667df2eff1f6ab8a000c5`. Both were open drafts. This checklist identifies actual production code and synthetic checks; it does not authorize a release.

## #180 — remove the wait-ignoring master switch

| Requirement | Implementation / evidence |
| --- | --- |
| New number/template settings no longer expose a master switch; migrated legacy false keeps explicit settings | `src/validate/settings.schema.ts` rejects a new top-level `automationSafety.enabled`; template schema reuses it. DTO no longer exposes the retired field. `migrateLegacyAutomationSafety` derives compatibility typing state from bounds and strips the master from normalized reads and writes. `test/outbound-safety.test.ts` asserts schema rejection, legacy false with positive waits, empty waits, safety defaults and legacy values. |
| Normal number, scoped and campaign waits retain the number floor | `OutboundSafetyService.begin` resolves the instance template and calls `applyNumberOutreachLimit`; the latter combines typing bounds and recipient minimum interval using maxima, rate and outreach caps via strict minima, protects duplicate/failure rules and enables independent admission checks. `calculateTypingDelay` applies derived state and bounded text length; Baileys chooses the larger message delay. Tests assert legacy scoped nonzero/zero waits and inherited positive wait plus interval even with switch false. No number cap is changed. |
| Readiness and stored settings | `campaignNumberReady` and `core-planning-source.ts` use explicit campaign permission, active outreach and valid warm-up, not a master flag. Channel settings migrate on load/set/find; `SettingsTemplateService` migrates create/edit/duplicate/list/get/bind/resolve. Rename-only now normalizes the response without rewriting settings that might be edited concurrently. `test/settings-template-hierarchy.test.ts` exercises both read and write/rename/duplicate paths and verifies preserved waits and hourly limit. |
| Actual operator-visible wait, no hidden switch | Manager settings form exposes live numeric template bounds and minimum interval, with the note that number/server/message constraints can be stricter. Manager PR #11 adds browser proof for legacy false + positive values, omitted master, empty bounds = zero and independent protections retained. Active disposable helper fixtures no longer expect a master. |
| Operational documentation | Settings and native-safety documentation reflect current behavior; `scripts/test-staging-http.mjs` now posts a valid master-free request and compares the complete normalized default+explicit policy throughout create/list/restart/edit/duplicate. The skipped disposable packaged-startup gate is not claimed as executed. |

## #182 — normal message types and explicit link previews

| Requirement | Implementation / evidence |
| --- | --- |
| Campaigns use existing normal message service | `CampaignDispatcher` -> `createCoreCampaignTransport` -> `BaileysStartupService.sendCampaignMessage` delegates to existing text and button APIs. No additional transport or master switch. |
| Plain authored URLs preserve explicit preview preference | Per-language template `linkPreview` is validated/persisted by the existing campaign router. `resolveCampaignLinkPreview` chooses explicit metadata or false, and does not use Baileys' undefined auto-preview sentinel. The existing distributor preserves the link and protected suffix. |
| Durable per-language readback and queue delivery | `test/campaigns-link-preview.postgres.test.ts`: named journey **saved per-language preview policies survive campaign admission, PostgreSQL queue and actual Baileys content generation** verifies POST/PATCH/GET persisted values and rejects invalid inputs; uses real dispatcher, admission, PostgreSQL queue, and Baileys content generator with synthetic socket and URL metadata, checks only enabled mode looks up metadata, exact URL/opt-out suffix, no interactive conversion, and both actual queue finalizations. |
| Manager create/edit readback | Manager draft #11 extends the existing creation and draft-management browser tests to verify both true and false move through saved/reloaded per-language controls and remain independent. |

Run these checks through the existing exact-head quality, campaign unit/PostgreSQL and manager browser jobs. The workflow adds one grouped PostgreSQL journey, not a separate provider/live test. Prior head CI passed; final exact-head run results are recorded by GitHub Actions for the commit containing this file.

Remaining: Motke must inspect and approve the manager UX and real recipient/provider behavior before merge/deployment. The API's packaged manager bundle remains pinned to the previously reviewed historical revision; do not rebuild or publish it without the human gate. No production dispatch, live WhatsApp, upstream merge, GHCR publish, license or heartbeat.

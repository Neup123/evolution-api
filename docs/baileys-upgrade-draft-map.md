# Baileys 7.2 upgrade draft map

All 27 issues #62–#88 have a saved implementation or executable verification harness in draft PRs. This is a coverage index, not an acceptance claim. Do not merge blindly; most branches touch the same socket service. All entries remain unapproved until integrated and tested.

| Issue | Draft PR | Scope |
|---|---|---|
| [#62](https://github.com/Neup123/evolution-api/issues/62) | [#89](https://github.com/Neup123/evolution-api/pull/89) | rc14 status ACK |
| [#63](https://github.com/Neup123/evolution-api/issues/63) | [#96](https://github.com/Neup123/evolution-api/pull/96) | exact stable candidate |
| [#64](https://github.com/Neup123/evolution-api/issues/64) | [#103](https://github.com/Neup123/evolution-api/pull/103) | auth durability (stacked on #94) |
| [#65](https://github.com/Neup123/evolution-api/issues/65) | [#96](https://github.com/Neup123/evolution-api/pull/96) | pairing guard |
| [#66](https://github.com/Neup123/evolution-api/issues/66) | [#90](https://github.com/Neup123/evolution-api/pull/90) | local WA version resolver |
| [#67](https://github.com/Neup123/evolution-api/issues/67) | [#104](https://github.com/Neup123/evolution-api/pull/104) | security hardening |
| [#68](https://github.com/Neup123/evolution-api/issues/68) | [#100](https://github.com/Neup123/evolution-api/pull/100) | native lifecycle |
| [#69](https://github.com/Neup123/evolution-api/issues/69) | [#102](https://github.com/Neup123/evolution-api/pull/102) | offline replay |
| [#70](https://github.com/Neup123/evolution-api/issues/70) | [#101](https://github.com/Neup123/evolution-api/pull/101) | app-state cache |
| [#71](https://github.com/Neup123/evolution-api/issues/71) | [#99](https://github.com/Neup123/evolution-api/pull/99) | send deadline and unknown delivery |
| [#72](https://github.com/Neup123/evolution-api/issues/72) | [#98](https://github.com/Neup123/evolution-api/pull/98) | media recovery (stacked on #93) |
| [#73](https://github.com/Neup123/evolution-api/issues/73) | [#93](https://github.com/Neup123/evolution-api/pull/93) | canonical identity |
| [#74](https://github.com/Neup123/evolution-api/issues/74) | [#94](https://github.com/Neup123/evolution-api/pull/94) | secret storage |
| [#75](https://github.com/Neup123/evolution-api/issues/75) | [#95](https://github.com/Neup123/evolution-api/pull/95) | receipt timestamps (stacked on #93) |
| [#76](https://github.com/Neup123/evolution-api/issues/76) | [#105](https://github.com/Neup123/evolution-api/pull/105) | retry cache and #103 pre-key pressure |
| [#77](https://github.com/Neup123/evolution-api/issues/77) | [#106](https://github.com/Neup123/evolution-api/pull/106) | native status |
| [#78](https://github.com/Neup123/evolution-api/issues/78) | [#107](https://github.com/Neup123/evolution-api/pull/107) | interactive |
| [#79](https://github.com/Neup123/evolution-api/issues/79) | [#108](https://github.com/Neup123/evolution-api/pull/108) | selected history |
| [#80](https://github.com/Neup123/evolution-api/issues/80) | [#109](https://github.com/Neup123/evolution-api/pull/109) | optional VoIP adapter |
| [#81](https://github.com/Neup123/evolution-api/issues/81) | [#110](https://github.com/Neup123/evolution-api/pull/110) | linked media |
| [#82](https://github.com/Neup123/evolution-api/issues/82) | [#111](https://github.com/Neup123/evolution-api/pull/111) | newsletter |
| [#83](https://github.com/Neup123/evolution-api/issues/83) | [#97](https://github.com/Neup123/evolution-api/pull/97) | call context |
| [#84](https://github.com/Neup123/evolution-api/issues/84) | [#92](https://github.com/Neup123/evolution-api/pull/92) | GIF |
| [#85](https://github.com/Neup123/evolution-api/issues/85) | [#112](https://github.com/Neup123/evolution-api/pull/112) | contract generation |
| [#86](https://github.com/Neup123/evolution-api/issues/86) | [#91](https://github.com/Neup123/evolution-api/pull/91) | upstream review |
| [#87](https://github.com/Neup123/evolution-api/issues/87) | [#113](https://github.com/Neup123/evolution-api/pull/113) | benchmark |
| [#88](https://github.com/Neup123/evolution-api/issues/88) | [#114](https://github.com/Neup123/evolution-api/pull/114) | isolated staging |

## Integration sequence

1. Review independent rc14 fixes #89, #90, #91, #92 and security #104. #96 already contains #90 as its parent; do not cherry-pick the parent twice. The rc14 status patch must be retired on the stable branch only after native parity and exact patch applicability are verified.
2. Reconcile auth #94 then #103, canonical message identity #93 then #95 and #98, app-state #101, offline #102, send gate #99, call #97, retry cache #105 and lifecycle #100. Check overlap in socket config, inbound handler, send wrapper and archive; preserve every relevant test. Keep new lifecycle disabled by default.
3. Resolve exact stable dependency and transitive lock using #96. Verify npm ci and the real native dependency/patch layout. Do not use the release tag as proof of npm artifact or security acceptance.
4. Review experimental features #106–#111 individually: default disabled, feature-specific scope and authorization gaps are explicit in each draft. In particular #109 is an internal adapter, not an activated call feature. Do not activate without live disposable verification and all remaining privacy and duplicate-delivery guards.
5. Reconcile native fields/routes and event schemas in #112. Generate actual versioned contracts; verify n8n consumers against them. Do not publish fabricated generated files.
6. Run #113 baseline/candidate measurements and #114 staging gate. Use test-only credentials and stores. Read acceptance criteria of all issues, record failures and unrun checks, and leave every incomplete issue open. No merge to main, release, or production deployment without approval.

## Verification record

Drafts #89–#96 had 29 focused checks reported passing in the previous session; these are not integrated acceptance. Drafts #97–#114 include source or harness code and documented limitations; their new tests have not been executed in this session. No Coolify deployment, stable install or full build performed. The draft branches are saved independently, not reconciled into one buildable candidate yet.

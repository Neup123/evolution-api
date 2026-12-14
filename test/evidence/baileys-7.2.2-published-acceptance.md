# Baileys 7.2.2 / Evolution 5.6.1 upgrade

Upstream: [Baileys v7.2.2](https://github.com/WhiskeySockets/Baileys/releases/tag/v7.2.2) (security release, 2026-12-14).
The exact npm package is pinned in the lockfile. Upstream reports backward-compatible auth state; connected acceptance remains a separate requirement. The upstream tag comparison from v7.2.1 to v7.2.2 has 97 commits and no groups.ts delta. Group participant removal still uses the existing Evolution adapter for PN/LID addressing-mode resolution.

## Install / acceptance

- Build from the exact committed revision using npm ci; the fail-closed postinstall guards check the package version and source anchors. The upstream primary-hello stage check is retained, and Evolution still validates all three buffers before key exchange. The other existing guards remain in place.
- Run the Clean Baileys provider parity workflow, including the native synthetic IQ removal regression, both database providers and existing-database upgrade/rollback fixture. Review exact run logs and source SHA. No schema migration was introduced by this dependency bump.
- Review the existing 135-method typed API allowlist and 49-event webhook contract. New chat-agent methods/events are not automatically exposed; the generated sendMessage description now includes sticker sound. Upstream catalog mutations changed transport; retain existing Evolution validation and distinguish synthetic from connected evidence.
- Initial candidate preparation run [49319220899](https://github.com/Neup123/evolution-api/actions/runs/49319220899) passed build, lint, 135 Baileys operations, 206 runtime operations and 49 webhook contracts. The eight generated blobs were reproduced from artifact 16768893028. This run preceded the final native version-gate and regression changes and is not final provider acceptance.

## Operator guide

Use the existing API and n8n request formats; for group removal, supply the full PN or authoritative LID in participants. Evolution resolves the group addressing mode, deduplicates aliases and preserves per-participant provider statuses. Never retry an ambiguous mutation blindly. Unresolved or conflicting mappings must stop before mutation. The new native IQ fixture uses synthetic participants and mocked transport; it cannot establish server-side acceptance or actual device state.

Before a connected rollout, use a separately designated disposable group and consenting peer, back up database and auth state, and record exact image digest and account isolation. Do not use the same credentials concurrently or run destructive tests on production groups. Rollback uses the previous immutable image and the documented state compatibility/restore procedure. Do not move latest or deploy production automatically. See [#88](https://github.com/Neup123/evolution-api/issues/88) and [#151](https://github.com/Neup123/evolution-api/issues/151) for remaining connected acceptance.

## Published artifact and final isolated acceptance

- Release: [Evolution 5.6.1](https://github.com/Neup123/evolution-api/releases/tag/v5.6.1), source `7d2b9cd5d1b9e08aec1c1208e78e7e23cb91e374`, immutable image `ghcr.io/neup123/evolution-api@sha256:50470714cc7cd41958b9127a54f51a9943d6df5b8c7b3397be491c346bf1b4a1`.
- The version tag and full SHA tag resolve to the same manifest; [publication run 49324574066](https://github.com/Neup123/evolution-api/actions/runs/49324574066) passed. This is artifact publication, not approval of production promotion.
- [Final combined gate 49323109843](https://github.com/Neup123/evolution-api/actions/runs/49323109843): 41/41 provider stages, 72/72 native tests, both historical-database upgrade/restore fixtures, paired image builds.
- [Published-image staging 49331806741](https://github.com/Neup123/evolution-api/actions/runs/49331806741): 15/15 HTTP checks and 14/14 Chromium checks, production entrypoint, fresh local PostgreSQL/Redis, tenant isolation and persisted restart; terminal STAGING_EXIT=0. The outer workflow verifies the registry digest before constructing the test-only overlay; the inner fixture does not inspect the registry.
- [RabbitMQ 49331092075](https://github.com/Neup123/evolution-api/actions/runs/49331092075): 6/6 tests, including actual isolated RabbitMQ 3.13.7 forced connection close and recovery. No outage replay or duplicate delivery in this fixture. Actual production broker health and original disconnect cause remain unverified.
- [n8n 4.4.2](https://github.com/Neup123/n8n-nodes-evolution-api/releases/tag/v4.4.2): [22 isolated n8n 2.10.4 workflows](https://github.com/Neup123/n8n-nodes-evolution-api/actions/runs/49321925816), including both removal routes. A read-only live workflow definition inventory found 40 Evolution node declarations in 17 of 42 workflows, of which 23 declarations in nine active workflows; all observed resource/operation identifiers exist in 4.4.2. This does not certify live package installation, arbitrary Code/HTTP nodes, or connected delivery.

## Remaining connected acceptance (#151, #88)

Status: **BLOCKED on designation of disposable fixtures**. No real account, consenting participant or test group has been designated for this release. Do not select any production account/group as a substitute. The minimal removal acceptance extends the [disposable-account runbook](../../docs/baileys-disposable-account-acceptance.md), rather than duplicating its full matrix.

| Step | Required evidence |
| --- | --- |
| Isolate and identify | Record the published image digest, disposable account ownership, group addressing mode and authoritative PN/LID mapping. Confirm consent, group admin rights, no production auth/data, and exclusive socket owner. |
| PN case | Use one designated disposable group membership and submit one typed `groupParticipantsUpdate` removal with the full PN. Capture the per-participant result, then verify authoritative group membership independently. |
| LID case | Use a separate designated disposable membership (or an explicitly restored fixture membership), submit one removal with the authoritative full LID and verify the corresponding membership change independently. Do not infer success from the HTTP status alone. |
| Stop conditions | Abort on account restriction, ambiguous mapping, unknown send/mutation outcome, missing consent, or mismatched membership. No blind retries; preserve only redacted result and event count. Conflict and stale-account rejection are already covered in offline fixtures; do not deliberately induce those conditions on a production account. |
| Connected recovery/rollback | Follow the existing runbook for isolated backup, restore, one socket owner, reconnect, and remaining feature/consumer checks. Record real authentication compatibility separately from the already-passed synthetic database restore fixtures. |

The existing typed API route accepts `jid`, `participants` (array of full PN/LID JIDs), and `action: remove`; the legacy route and n8n node contract are unchanged. Keep exact account/group/peer identifiers in the authorized operator environment, not this public repository. Do not move `latest` or change the running production service as part of this acceptance record.

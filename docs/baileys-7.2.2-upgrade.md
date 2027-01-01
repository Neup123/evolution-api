# Baileys 7.2.2 / Evolution 5.6.1 upgrade

> **Historical upgrade record (7.2.2 / Evolution 5.6.1).** The package pin, generated-method counts, run IDs and acceptance procedure below describe that earlier candidate, not the present lock. See the [Baileys 7.4 security-core draft](baileys-740-security-core.md) and its [exact dependency closure](baileys/7.4.0-security-dependency-closure.md). Retain the original evidence; do not infer new release or connected acceptance.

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

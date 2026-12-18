# Baileys 7.2.4 / Evolution 5.6.2 upgrade

Upstream: [7.2.3](https://github.com/WhiskeySockets/Baileys/releases/tag/v7.2.3), [7.2.4](https://github.com/WhiskeySockets/Baileys/releases/tag/v7.2.4), [comparison](https://github.com/WhiskeySockets/Baileys/compare/v7.2.2...v7.2.4). Both are stable. The package remains MIT, and npm publishes integrity and provenance metadata (presence is not cryptographic attestation verification). npm lock resolution changes only the Baileys package itself. All previously reviewed postinstall guards still apply and must remain idempotent.

## Compatibility and scope

- 7.2.3 upstream fixes for newsletter/status reactions, receipts and offline processing, keepalive, retries, media proxying, group number changes and pinned chats are inherited. Existing Evolution socket/account fences and native guards remain in force.
- 7.2.4 uses WhatsApp Web native-flow wire metadata. Existing sendButtons/sendList requests keep their HTTP shape; ordinary buttons and lists now use the native encoder by default. Raw legacy `buttonsMessage` sends/relays are rejected before transport with migration guidance. Historical inbound button replies are retained. The existing thumbnail/PIX legacy adapter, when enabled via the previous default mode, uses the native `mixed` biz node and message version; client rendering is not guaranteed. The old native-interactive flag still rejects unsupported special variants rather than silently falling back.
- Contact updates now preserve observed usernames separately from canonical PN/LID identity, including explicit removal. This is additive in PostgreSQL and MySQL and does not request new information from WhatsApp. Apply the migration before starting. Never use a username alone as authorization or a canonical JID.
- New sticker pack content is available through the existing guarded typed sendMessage transport; no new legacy route is needed. The 60-sticker limit belongs to the native encoder.
- Native pending scheduled-message reception is inherited, but persistence across process restarts is not established by this upgrade. Outbound native scheduledTimestamp is rejected rather than giving a misleading immediate-send audit or bypassing the existing queue and quiet-hour rules. Cancellation and account username/key lookup/mutation are deliberately not exposed through the generic allowlist: they need dedicated lifecycle and sensitive-key contracts. Keep the existing Prisma/Redis/file auth state, rather than automatically migrating to SQLite. The newly supported built-in SQLite driver is tested independently with synthetic credentials.
- The existing blocklist event adapter and label routes are retained. No permissions, account keys or new server lookups are required for the upgrade.

## Gates

Run npm ci, typecheck, lint, contract generation/audits, native synthetic tests, provider parity, and both existing-database upgrade/rollback fixtures. Verify the immutable GHCR digest, OCI revision and the installed versions in the pulled image without network access. Preserve the prior immutable image for rollback; the nullable username column is additive and can remain when rolling back. Follow the [staging and rollback runbook](baileys-staging-rollback.md).

Offline and synthetic transport checks do not prove actual WhatsApp delivery, client rendering, remote group mutations, connected auth recovery, or device-specific behavior. #88 and #151 retain the connected acceptance gate; do not test production accounts or clone live credentials.

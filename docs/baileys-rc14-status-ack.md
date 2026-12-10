# Baileys rc14 status ACK backport

Evolution 2.3.8's upstream [status ACK patch](https://github.com/evolution-foundation/evolution-api/blob/2.3.8/patches/baileys%2B7.0.0-rc.9.patch) prevents top-level status stanzas from blocking message delivery. The fork uses rc14, whose offline processing architecture differs from rc.9. This backport acknowledges status stanzas without decrypting, archiving or emitting them as new messages. Both live and offline statuses, including ignored senders, use the same handler. An ACK failure is reported and does not stop the offline queue.

## Install and verification

Run `npm ci` (the existing libsignal logging and patch-package steps run before the version-checked status patcher), then `npm run test:baileys-status-ack`. Docker's builder copies the patcher before installing dependencies. The patcher checks the package version, exact source anchors and pre-pair ACK guard; unexpected or partially patched source fails installation. It is idempotent for its own complete changes. Unlike a fixed-offset patch-package hunk, it avoids guessing emitted JS line numbers when the npm artifact is unavailable; it is deliberately isolated from the existing QR and version patches.

For an isolated offline fixture check only, run `node --test --test-name-pattern=fixture test/baileys-status-ack.test.mjs`. This does not verify npm artifact compatibility, full socket processing, real WhatsApp traffic, or Docker. The unfiltered test exercises the actual installed library's handler/dispatch slice and offline-node processor with mocked network operations. Before promoting, perform a real disposable-account incoming-message and reconnect test; never re-pair the production account for verification.

## Upgrade and rollback

Refs #62, #63, #65, #77. When adopting stable Baileys, verify the published package's native status handling and offline-queue behavior, then remove the rc14 patcher, postinstall invocation, Docker COPY and replace the focused test with a native regression test. Do not downgrade or skip an incompatible version check. Roll back to the preceding image and preserve session volumes; no database schema or credential migration is introduced here.

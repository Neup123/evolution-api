# WhatsApp Web revision resolver

The Evolution process owns monotonic revision selection rather than depending on a custom Baileys export. Its single resolver delegates the network request to the pinned Baileys `fetchLatestWaWebVersion({ signal })` API. It preserves the previous cache format `{ version, fetchedAt }` and `EVOLUTION_WA_VERSION_CACHE_PATH` (default `instances/wa-web-version.json`).

A valid revision is a positive safe integer in the current 2.3000 protocol family. The resolver never downgrades within a process, persists the newest observed revision by atomic rename, shares fresh results across sockets for six hours and bounds each network attempt. It treats unsupported or older upstream results and fetch failures separately. A failed disk write is logged without preventing startup. The existing volume must remain mounted. This is a per-process guarantee, not a distributed lock for multiple writers sharing a file; each deployment must use a separate writable cache. Successful revision discovery does not establish protocol or WhatsApp login acceptance: review the pinned protococktail compatibility at #63 and verify on a disposable account.

## Acceptance

`node --experimental-strip-types --test test/wa-web-version.test.ts` (Node 22 or later). This exercises the actual local resolver against temporary cache files and injected fetchers. For integration acceptance run clean npm ci, build, and the connection recovery suite in the next upgrade batch. Verify the Docker volume survives restart. Roll back to the previous image; the original patch reads the same cache format. No credential migration is introduced.

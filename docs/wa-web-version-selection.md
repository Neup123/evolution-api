# WhatsApp Web version selection (#66)

The default remains the rollback baseline fetch path until the stable candidate passes connected pairing and recovery. No configuration is automatically enabled during upgrade.

When `EVOLUTION_WA_VERSION_MONOTONIC=true`, both the HTTP root version report and socket construction share a process-wide resolver using the pinned Baileys native version fetch. It serializes concurrent callers, keeps a six-hour fresh cache, rejects older or malformed revisions (including values outside the uint32 wire type), and falls back without destroying authentication. The existing `instances/wa-web-version.json` JSON format is retained; the shipped Compose mount is `evolution_instances:/evolution/instances`. `EVOLUTION_WA_VERSION_CACHE_PATH` overrides the path. Set `EVOLUTION_WA_VERSION_OFFLINE=true` only with monotonic mode to use the persisted revision or fallback without a network fetch.

The socket log reports the selected revision and, in monotonic mode, its source (fetch/cache/fallback); it does not include credentials. A cache write failure is observable in the resolver result but does not prevent construction. Atomic replacement and single-flight are process-local, not a distributed cache lock. Do not mount the same writable cache in competing replicas.

Acceptance: run `tsx --test test/wa-web-version.test.ts`, the provider/native lifecycle gates, and the isolated Alpine HTTP staging test with the default cache path and restart. The staged root response must match the persisted revision in explicit offline mode. A process restart in a fixture is not proof of actual volume remount or connected protocol acceptance. Leave production flag unchanged until separately approved.

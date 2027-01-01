# Benchmark (#87)
Run in separate isolated checkouts of rc14 and the pinned candidate on identical Node/Docker/machine, no live auth. Copy this benchmark script to both if necessary. After npm ci, run `node --expose-gc scripts/benchmark-baileys.mjs baseline > /tmp/baileys-baseline.json` and candidate equivalent. Compare with `node scripts/compare-baileys-benchmarks.mjs /tmp/baileys-baseline.json /tmp/baileys-candidate.json`. Five samples, warmup, exact lock hash and commit, crypto agreement/sign/verify/AES and 812 synthetic file key operations; report RSS and heap samples, not peak allocator memory. Benchmark script has no network and never creates a socket. Reconnect churn/listeners, live socket teardown, actual database timings, message throughput, thumbnail compatibility and Docker size require separate isolated integration measurement. No results claimed until executed; upstream vendor numbers are not fork measurements.

## Paired installed-socket results

See [recorded evidence](../test/evidence/clean-v5.5.2-paired-socket-benchmark.json). On the same Node 24.24.0 / i5-13500 host, ten warmup and fifty measured synthetic socket lifecycles per version, with ten query responses each, yielded median construction 5.112 → 0.533 ms, queries 0.438 → 0.326 ms and close 0.129 → 0.084 ms (rc14 → 7.2.0). Sampled final RSS was 122,777,600 → 112,689,152 bytes. Retired-socket listeners stayed constant within each version; 11 vs 12 residual listeners are not proof of collection. Reproduce with `node --expose-gc --experimental-test-module-mocks scripts/benchmark-baileys-socket.mjs --synthetic-transport` in both isolated checkouts. Real network, handshake, message throughput and peak memory are excluded.

The paired Redis fixture `test/auth-state-redis-paired.integration.test.ts` separately exercises the old and new auth adapters against the same disposable Redis hash, with an old-version read after candidate writes. It measures five rounds of 812 prekeys and validates restart and wire-format compatibility; it cannot establish compatibility of live sessions or new 7.2.0-only key categories on rc14.

## Tenth-lock expanded paired benchmark

[Recorded full sample evidence](../test/evidence/clean-v5.5.2-tenth-lock-paired-resources.json), Node 24.24.0 on the same i5-13500 host: baseline `ddc6e9c` and candidate `cb32984e`. Ten warmups, 250 measured socket lifecycles, ten synthetic query responses per lifecycle. Median construction 10.288 -> 0.268 ms, query batch 0.293 -> 0.215 ms, close 0.095 -> 0.040 ms. Synthetic query responses/second 28,393 -> 42,028. Process peak RSS 142,622,720 -> 116,211,712 bytes; both peak active transport counts one and final active count zero. Retired objects retain 11 vs 12 listeners; stable counts are not proof of collection. Sampled heap rose by ~0.3 MB in both versions.

Five samples of 1,000 crypto iterations: keypair/agreement median 123.65 -> 106.89 ms; sign/verify 29,344.16 -> 176.81 ms; AES roundtrip 11.94 -> 12.50 ms (4.7% slower); 812 synthetic file key operations 114.25 -> 123.14 ms (7.8% slower). These regressions are recorded, not silently tuned. File workload is not DB latency; see the prior paired Redis fixture. Process peak RSS for crypto 166,633,472 -> 141,508,608 bytes. All runner exits zero. These timings are one paired run with repeated workload samples, not independent controlled host-load replicates or real message throughput. Image layer size and connected throughput remain unmeasured. No release approval.

## Prekey deadline and retry-cache (#76)

The pinned stable upload guard retains the physical upload owner after the caller deadline until native storage/query work settles. An expired operation cannot dispatch another query or retry; an already sent IQ cannot be cancelled by this guard, and a confirmed late ACK may commit the upload watermark. A permanently stalled operation remains fenced until socket/process recovery; do not blindly start another socket over the same store. Native replacement with retained credentials and key storage reuses the unacknowledged range. A missing last uploaded key triggers a fresh 812-key refill even when the server count is high. Seven installed native/patch cases passed at `f6d95a47`; see [evidence](../test/evidence/clean-v5.5.2-prekey-deadline-restart.json). Paired real Redis batch/restart measurements are recorded above. Live connected resource usage remains final #88.

## Paired 7.2.0 vs 7.2.1 (2026-12-13)

Same isolated runner, Node v24.24.0, 13th Gen Intel(R) Core(TM) i5-13500, sequential execution, exact source and locks recorded. 10 warmup / 250 socket cycles with 10 synthetic IQ responses each; crypto workloads 200 warmup, 5 samples x 1000 iterations, synthetic local file prekeys 812 each. Median socket construction 0.323 -> 0.257 ms (-20.6%), query 0.252 -> 0.202 ms (-20.0%), close 0.051 -> 0.038 ms (-25.9%). Both end with zero active transports and identical listener counts (12 residual socket listeners, not zero). Socket process peak RSS 111.1 -> 111.7 MiB. Key agreement median -10.9%, sign/verify -7.5%, AES roundtrip -8.7%, file prekeys -0.5%; crypto process peak RSS 127.1 -> 134.4 MiB (+5.7%). These are single-run synthetic observations, not live message throughput or guarantees of CPU improvement. Real database auth latency and registry image size remain unmeasured; historical rc14 vs 7.2.0 is not a new rc14 vs 7.2.1 paired run. [Raw paired results](../test/evidence/baileys-7.2.1-paired-benchmark.json).

## Direct RC14 versus 7.2.1 crypto gate (2026-12-14)

Coolify deployment fih5n8vd7somn6jj5gkxsd0d, harness e8c9ee63324d6310acfa8966ea5d2290e8e09479, terminal PAIRED_CRYPTO_GATE_EXIT=0. Full raw samples: [paired evidence](../test/evidence/baileys-7.2.1-rc14-crypto-paired.json). Node v24.24.0, Linux x64, Intel i5-13500, sequential runs, 200 warmup iterations and five samples of 1000 iterations. Baseline ddc6e9c65d429bf53adffff6866916cabc06925d (7.0.0-rc14), candidate d2c2a0f171e0003ee367bb7cd819db71e3d8369e (7.2.1); lock hashes recorded in evidence.

| Synthetic workload | RC14 median ms | 7.2.1 median ms | Change |
| --- | ---: | ---: | ---: |
| Keypair agreement | 226.45 | 134.55 | -40.58% |
| Sign/verify | 37962.85 | 251.05 | -99.34% |
| AES roundtrip | 33.90 | 21.26 | -37.28% |
| Synthetic file prekeys | 432.80 | 393.59 | -9.06% |

Process RSS high-water mark: 172032000 to 114012160 bytes (-33.73%). Keypair sampled RSS increased from 107773952 to 114012160 bytes; do not claim every resource metric improved. Sign/verify is an isolated synthetic operation, not a 151x increase in WhatsApp throughput. Runs were sequential on shared infrastructure, not an isolated CPU benchmark. No live WhatsApp, network throughput, DB writes or production image sizing measured by this run. Earlier socket and auth-store tests retain their separately recorded revisions.

## Paired Redis auth latency — measured regression as well as improvement

Existing final-lock [raw evidence](https://github.com/Neup123/evolution-api/blob/0cc6ae9575b934ecb602a193609659277bf0c613/test/evidence/baileys-7.2.1-final-lock-paired-auth.json) is a separate disposable Redis run (deployment v0wofmyfigjevdxkmhqriiuv; baseline `ddc6e9c65d429bf53adffff6866916cabc06925d`, candidate `0fd719a52e38193e8d411bbee6182887888584e7`, Node v24.24.0). Five rounds of 812 synthetic prekeys per version, same isolated Redis hash, medians calculated from the recorded raw samples:

| Workload | RC14 median ms | 7.2.1 median ms | Change |
| --- | ---: | ---: | ---: |
| 812-key batch write | 51.266 | 9.539 | -81.39% |
| 812-key batch read | 5.379 | 10.949 | 103.55% |

The read path is slower in this measured run. This is a material trade-off, not a universal performance improvement. No causal inference or live session throughput claim: paired sequential synthetic samples, not independent controlled host-load replicates. Rollback read and all ten legacy auth categories passed on the disposable Redis/Prisma-backed fixture. Actual production image sizing and connected messaging remain unmeasured.

## Paired final application payload (2026-12-14)

Both exact production Dockerfile `final` stages were built on the same disposable Coolify host (Node v24.24.0, linux/x64), baseline `ddc6e9c65d429bf53adffff6866916cabc06925d`, candidate `f393a99705c65f3d49fdd95cb8dc32bca961063c`. The isolated measurement stage runs `scripts/measure-final-image-payload.sh` before adding database/browser test packages. [Raw measurement](../test/evidence/baileys-7.2.1-paired-final-payload.json), deployment `vc9yr4euf1vllyhvfpzpqqd0`, `PAIRED_FINAL_PAYLOAD_EXIT=0`.

| Metric | RC14 | 7.2.1 | Change |
| --- | ---: | ---: | ---: |
| Application tree allocated (KiB) | 1403328 | 1383612 | -1.40% |
| node_modules allocated (KiB) | 785268 | 938720 | 19.54% |
| Baileys package allocated (KiB) | 9644 | 3120 | -67.65% |
| Application tar stream (bytes) | 1325287424 | 1278674432 | -3.52% |
| Application tar + gzip stream (bytes) | 336834824 | 328666867 | -2.42% |

The Baileys package shrank, but total installed dependency allocation increased. The overall application tree is slightly smaller. This measures the final stage's `/evolution` filesystem and archive streams, not total Docker layer sizes, image transfer size, registry digest, or live performance. A reproducible exact local-image-size comparison is available via `bash scripts/run-paired-final-image-sizes.sh <baseline-full-sha> <candidate-full-sha>` on a disposable Docker host with Git, Node and both commits. It builds only the existing final stages, records local image ID/Size/layer count and removes its unique temporary tags. That Docker-host command has not been executed: the connected Coolify API does not expose host image inspection and the local execution environment has neither Docker nor a Docker socket. No host socket is mounted and no image is published.

## Baileys 7.3.1 → 7.4.0 security candidate (#196)

Read-only baseline observed 2027-01-01 02:42 UTC:

- Evolution production v5.6.10, source `bd5204e75af93fdf7176f3e0b42297f4f9f9e25e`, healthy, Baileys 7.3.1 as pinned by that source.
- Immutable image digest `sha256:71ef3b5325f130e339943c04fdd7af4417f165b7d54a12fa08af31b57746159c`; Manager HTTP 200, Manager main `4ab4442409cdb81317636929eb41d1a19c34b83a`, packaged source pin `8d71f35f9ee157f728d20b0e054287171a616c24`.
- Two open instances; one running campaign with 315 recipients, 222 attempts (202 sent, 20 uncertain) and four opt-outs. Queue counts were not verified in this observation. No sends or configuration changes were performed for this baseline.

The existing socket harness now explicitly accepts pinned 7.3.1 and 7.4.0, using the same synthetic transport, query and close assertions; the crypto harness already requires the exact installed manifest pin. **MEASURED 2027-01-01 02:50 UTC:** one sequential paired comparison of the official, unpatched npm dependency closures, on the same Node v24.24.0 / Linux x64 / AMD EPYC runner. Both exact locks were installed with lifecycle scripts disabled; the two official Baileys archive SHA-512 values matched their locks and all 268 / 442 respective archive files matched the installed bytes. The paired execution cleared the environment and used an isolated network namespace with only loopback and no external routes. The existing workload and sample counts were unchanged; only the provenance metadata was adapted to record exact manifest/lock blobs and the common source base, without inventing an integrated candidate commit. The earlier RC14 / 7.2.x evidence above is separate. [Sanitized measured evidence, exact provenance and sample data](../test/evidence/baileys-7.4.0-dependency-only-paired-benchmark.json).

Crypto: 200 warmup iterations and five samples of 1,000 operations (or 812 synthetic local file prekeys per sample).

| Synthetic workload | 7.3.1 median ms | 7.4.0 median ms | Change |
| --- | ---: | ---: | ---: |
| Keypair agreement | 70.702 | 73.321 | +3.7% |
| Sign/verify | 127.614 | 129.873 | +1.8% |
| AES roundtrip | 11.244 | 11.667 | +3.8% |
| Synthetic file prekeys | 77.582 | 83.725 | +7.9% |

Crypto process peak RSS fell from 126,976,000 to 115,593,216 bytes. All four median workload times increased in this measured pair.

Socket: ten warmups, 250 measured synthetic socket lifecycles, ten mocked query responses per lifecycle.

| Synthetic metric | 7.3.1 | 7.4.0 | Change |
| --- | ---: | ---: | ---: |
| Median construction (ms) | 0.192439 | 0.204356 | +6.2% |
| Median query batch (ms) | 0.163406 | 0.052608 | -67.8% |
| Median close (ms) | 0.029755 | 0.036916 | +24.1% |
| Synthetic query responses/second | 56,749 | 154,829 | +172.8% |
| Process peak RSS (bytes) | 95,858,688 | 79,896,576 | -16.65% |

Both versions had one peak active transport and zero final active transports. Retired-socket listeners were stable within each run (12 on 7.3.1, 13 on 7.4.0); neither stability nor an additional listener proves collection or a leak. Lower measured memory and faster synthetic query handling do not establish greater WhatsApp message throughput, and median construction, close and crypto times were slower in this pair. This is one sequential synthetic comparison with repeated samples, not independent controlled host-load replicates or a performance guarantee. No real network, authentication, provider transmission, application database, Docker-size or integrated fork/native-patch certification follows.

The dependency-only pair has been completed once; do not rerun it as a draft-loop gate. If a separate integrated-fork comparison is later approved, use two fresh isolated Git checkouts on the same Node version, architecture and host, baseline at the exact source above and candidate at the reviewed full #196 commit SHA. Verify both detached HEADs and lock hashes, install each exact reviewed lock with its reviewed patches in its own checkout, with no production environment or credentials. Copy the candidate's two benchmark scripts to the baseline checkout so both use identical harness bytes; record the harness SHA-256 alongside each commit and lock hash. Then run each harness once per checkout, sequentially (with network access disabled during measurement):

```bash
node --expose-gc scripts/benchmark-baileys.mjs baseline > /tmp/baileys-731-crypto.json
node --expose-gc --experimental-test-module-mocks scripts/benchmark-baileys-socket.mjs --synthetic-transport > /tmp/baileys-731-socket.json
# In the candidate checkout:
node --expose-gc scripts/benchmark-baileys.mjs candidate > /tmp/baileys-740-crypto.json
node --expose-gc --experimental-test-module-mocks scripts/benchmark-baileys-socket.mjs --synthetic-transport > /tmp/baileys-740-socket.json
node scripts/compare-baileys-benchmarks.mjs /tmp/baileys-731-crypto.json /tmp/baileys-740-crypto.json
```

Compare the two `SOCKET_BENCHMARK` records only for identical Node/host metadata and identical warmup, cycle and query counts; retain median construction/query/close times, throughput of synthetic query responses, process RSS/heap samples, active transports and listener counts. The crypto comparison rejects unlike workload/host metadata. These workloads use generated keys, local files and a mocked loopback transport only; no real WhatsApp auth, provider transmission, application database, Docker-size or live performance result follows. Separate integrated-fork benchmark execution remains **NOT_RUN**. The existing final-image-size harness can be used separately on an approved disposable Docker host with the two exact SHAs; it was not run and must not publish images. No scheduled Coolify benchmark/container was started.

The candidate also adds a metadata-only verification of the reviewed installed dependency graph to the existing Docker builder after `npm ci` and the existing GHCR post-pull verification in its network-disabled container. This checks exact dependency pins, matching lock/install metadata, all installed WebSocket copies, and the optional VoIP version when installed; it does not import provider code or claim runtime acceptance. See [the security dependency closure](baileys/7.4.0-security-dependency-closure.md). Candidate image build, GHCR publication and connected provider acceptance remain **NOT_RUN**; this draft keeps Evolution's release version unchanged and does not change publication triggers.

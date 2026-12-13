# Baileys security promotion gate (#67)

Do not promote rc14 as a security-fixed build. Upstream v7.0.2 published six Baileys advisories (GHSA-xq6x-f65q-gm4j, GHSA-mchp-4q3r-rw7m, GHSA-mpch-h3qj-2v56, GHSA-j837-5w38-8ccf, GHSA-cwvh-p3gm-x27q, GHSA-6v5f-rv4q-qmqr) and libsignal GHSA-26m9-5cgg-jg63. Source: https://github.com/WhiskeySockets/Baileys/releases/tag/v7.0.2 .

This change removes remotely triggered debug history/resend operations and raw inbound logs and extends Evolution redaction. It does NOT backport the seven dependency fixes or prove the stable package is secure. Resolve and review the exact lockfile on #96; verify registry integrity, npm audit, upstream release ancestry, malformed frame/media fixtures, no inbound-message retry disclosure, TLS/Noise identity, link-preview private-address rejection, auth-file path containment and log output. Test with disposable accounts only. No release without passing evidence and explicit approval.

## Current pinned candidate security evidence

Seventh lock removes the high-severity MinIO URI decoder chain with a pinned `decode-uri-component@0.5.1` and an idempotent, version-checked CommonJS bridge in the install path. The exact seventh lock passed 12 targeted tests, including actual S3 signing/listing, decoder behavior and upstream-watch reporting. Eighth lock overrides `@prisma/config` dependencies to `deepmerge-ts@8.0.0` and `effect@3.22.1` (GHSA-ggr8-5vv4-36mx and GHSA-7589-6fvf-x4pw); Prisma itself remains 6.19.3. The disposable probe passed both schema validations/generation, TypeScript and real MySQL baseline-upgrade scenarios. Its `npm audit --omit=dev` reported **0 critical, 0 high, 27 moderate**. The moderate records are not automatically waived; collect exact advisory inventory on the tracked final lock and review applicability. No production deployment or real account was used. Reassess overrides when upstream Prisma upgrades its own dependency ranges.

Evidence: [seventh lock](../test/evidence/clean-v5.5.2-seventh-lock-targeted.json), [eighth lock probe](../test/evidence/clean-v5.5.2-eighth-lock-prisma-probe.json).

# Baileys security promotion gate (#67)

Do not promote rc14 as a security-fixed build. Upstream v7.0.2 published six Baileys advisories (GHSA-xq6x-f65q-gm4j, GHSA-mchp-4q3r-rw7m, GHSA-mpch-h3qj-2v56, GHSA-j837-5w38-8ccf, GHSA-cwvh-p3gm-x27q, GHSA-6v5f-rv4q-qmqr) and libsignal GHSA-26m9-5cgg-jg63. Source: https://github.com/WhiskeySockets/Baileys/releases/tag/v7.0.2 .

This change removes remotely triggered debug history/resend operations and raw inbound logs and extends Evolution redaction. It does NOT backport the seven dependency fixes or prove the stable package is secure. Resolve and review the exact lockfile on #96; verify registry integrity, npm audit, upstream release ancestry, malformed frame/media fixtures, no inbound-message retry disclosure, TLS/Noise identity, link-preview private-address rejection, auth-file path containment and log output. Test with disposable accounts only. No release without passing evidence and explicit approval.

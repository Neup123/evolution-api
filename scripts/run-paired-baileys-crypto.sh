#!/bin/bash
set -euo pipefail
cd /paired
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
for label in baseline candidate; do
  (cd "$label" && node --expose-gc scripts/benchmark-baileys.mjs "$label") > "$out/$label.json"
  # One line per sample set, to keep terminal evidence intact in container logs.
  node -e 'const r=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")); console.log("CRYPTO_BENCHMARK_RESULT "+JSON.stringify(r))' "$out/$label.json"
done
node candidate/scripts/compare-baileys-benchmarks.mjs "$out/baseline.json" "$out/candidate.json"
echo PAIRED_CRYPTO_GATE_EXIT=0
# Keep the disposable terminal evidence available for inspection.
sleep 600

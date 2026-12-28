#!/usr/bin/env bash
# Exact Docker image sizes on a disposable Docker host. Never pushes, deploys or mounts host data.
set -euo pipefail
baseline="${1:?pass a 40-character baseline revision}"
candidate="${2:?pass a 40-character candidate revision}"
[[ "$baseline" =~ ^[0-9a-f]{40}$ && "$candidate" =~ ^[0-9a-f]{40}$ ]]
command -v docker >/dev/null
command -v git >/dev/null
command -v node >/dev/null
source_repo="$(git rev-parse --show-toplevel)"
tmp="$(mktemp -d)"
tags=()
cleanup() {
  for tag in "${tags[@]}"; do docker image rm "$tag" >/dev/null 2>&1 || true; done
  rm -rf "$tmp"
}
trap cleanup EXIT
for version in baseline candidate; do
  revision="${!version}"
  checkout="$tmp/$version"
  git clone --quiet --no-checkout "$source_repo" "$checkout"
  git -C "$checkout" checkout --quiet --detach "$revision"
  test "$(git -C "$checkout" rev-parse HEAD)" = "$revision"
  test ! -e "$checkout/.env"
  tag="evolution-size-fixture-$(basename "$tmp" | tr '[:upper:]' '[:lower:]'):$version"
  tags+=("$tag")
  docker build --target final --build-arg SOURCE_REVISION="$revision" --tag "$tag" "$checkout" >&2
  image="$(docker image inspect --format '{{json .}}' "$tag")"
  printf '%s\n' "$image" | node -e '
    let s="";process.stdin.on("data",c=>s+=c);process.stdin.on("end",()=>{
      const i=JSON.parse(s), revision=process.argv[1], role=process.argv[2];
      if(i.Config.Labels["org.opencontainers.image.revision"]!==revision)throw Error("image revision mismatch");
      if(!Number.isSafeInteger(i.Size)||i.Size<=0)throw Error("missing image size");
      console.log("PAIRED_IMAGE "+JSON.stringify({role,revision,imageId:i.Id,bytes:i.Size,os:i.Os,arch:i.Architecture,layers:i.RootFS.Layers.length,repoDigests:i.RepoDigests||[]}));
    });
  ' "$revision" "$version" | tee "$tmp/$version.size.log"
done
node - "$tmp/baseline.size.log" "$tmp/candidate.size.log" <<'NODE'
const fs = require('node:fs');
const read = file => {
  const line = fs.readFileSync(file, 'utf8').trim();
  if (!line.startsWith('PAIRED_IMAGE ')) throw Error('missing image measurement');
  return JSON.parse(line.slice('PAIRED_IMAGE '.length));
};
const baseline = read(process.argv[2]);
const candidate = read(process.argv[3]);
if (baseline.role !== 'baseline' || candidate.role !== 'candidate') throw Error('invalid image roles');
console.log('PAIRED_IMAGE_DELTA ' + JSON.stringify({
  baselineBytes: baseline.bytes, candidateBytes: candidate.bytes,
  deltaBytes: candidate.bytes - baseline.bytes,
  deltaPercent: (candidate.bytes - baseline.bytes) * 100 / baseline.bytes,
}));
NODE
echo PAIRED_IMAGE_SIZE_EXIT=0

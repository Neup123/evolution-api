#!/bin/bash
# Run only in an isolated final application image, not a deployed service.
set -euo pipefail
test "${SOURCE_REVISION:-}" != unknown
[[ "${SOURCE_REVISION:-}" =~ ^[0-9a-f]{40}$ ]]
cd /evolution
export APP_ALLOCATED_KIB="$(du -sk . | awk '{print $1}')"
export NODE_MODULES_ALLOCATED_KIB="$(du -sk node_modules | awk '{print $1}')"
export BAILEYS_ALLOCATED_KIB="$(du -sk node_modules/baileys | awk '{print $1}')"
export APP_TAR_BYTES="$(tar -cf - . | wc -c | tr -d '[:space:]')"
export APP_TAR_GZIP_BYTES="$(tar -czf - . | wc -c | tr -d '[:space:]')"
node --input-type=module -e '
import fs from "node:fs";
import {createHash} from "node:crypto";
const e=process.env;
const fields=Object.fromEntries(["APP_ALLOCATED_KIB","NODE_MODULES_ALLOCATED_KIB","BAILEYS_ALLOCATED_KIB","APP_TAR_BYTES","APP_TAR_GZIP_BYTES"].map(k=>[k,Number(e[k])]));
if(Object.values(fields).some(v=>!Number.isSafeInteger(v)||v<=0))throw Error("Invalid footprint");
console.log(JSON.stringify({revision:e.SOURCE_REVISION,node:process.version,platform:process.platform,arch:process.arch,baileys:JSON.parse(fs.readFileSync("node_modules/baileys/package.json","utf8")).version,lockSha256:createHash("sha256").update(fs.readFileSync("package-lock.json")).digest("hex"),...fields,limitation:"Final stage /evolution tree only; not complete OCI image layers or registry size"}));
'

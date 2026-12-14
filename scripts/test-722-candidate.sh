#!/bin/bash
set -euo pipefail
test ! -e .env
grep -RIn --include='*.ts' --include='*.mjs' '7\.2\.1' src test scripts | grep -v 'test/evidence/' | head -100 || true
# Keep the already published standalone bundle when the event contract is unchanged.
cp docs/asyncapi.yaml /tmp/old-asyncapi.yaml
mkdir -p /tmp/old-contract
cp -a docs /tmp/old-contract/
mkdir -p /tmp/old-contract/src/api/integrations/channel/whatsapp
cp src/api/integrations/channel/whatsapp/baileys.generated.ts /tmp/old-contract/src/api/integrations/channel/whatsapp/
npm run generate:baileys-api
npm run generate:runtime-openapi
npm run generate:webhook-docs
node --input-type=module -e 'import fs from "node:fs";const old=fs.readFileSync("/tmp/old-asyncapi.yaml","utf8");const next=fs.readFileSync("docs/asyncapi.yaml","utf8");if(old.replace("3.0.0-baileys-7.2.1","3.0.0-baileys-7.2.2")!==next)throw Error("Webhook schema changed beyond version; regenerate renderer");const p="docs/webhooks/index.html";const html=fs.readFileSync(p,"utf8");if(!html.includes("3.0.0-baileys-7.2.1"))throw Error("Standalone version missing");fs.writeFileSync(p,html.replaceAll("3.0.0-baileys-7.2.1","3.0.0-baileys-7.2.2"));'
# Emit precise generated-file differences, not the large unchanged documents.

node --input-type=module <<'JS'
import fs from 'node:fs'; import {spawnSync} from 'node:child_process';
const files=['src/api/integrations/channel/whatsapp/baileys.generated.ts','docs/openapi.yaml','docs/runtime-routes.json','docs/asyncapi.yaml','docs/webhooks.md',...fs.readdirSync('docs/baileys').filter(x=>x.endsWith('.md')||x.endsWith('.json')).map(x=>'docs/baileys/'+x)];
for(const file of files){const old='/tmp/old-contract/'+file; if(!fs.existsSync(old))throw Error('new path '+file);const d=spawnSync('diff',['-U0',old,file],{encoding:'utf8',maxBuffer:10*1024*1024});if(d.status===0)continue;if(d.status!==1)throw Error(d.stderr); const lines=d.stdout.split('\n').slice(2);let h=[];for(const line of lines){if(line.startsWith('@@')){const m=line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);h.push({start:Number(m[1]),count:Number(m[2]??1),old:[],new:[]});}else if(line.startsWith('-'))h.at(-1).old.push(line.slice(1));else if(line.startsWith('+'))h.at(-1).new.push(line.slice(1));}for(const [i,x] of h.entries())console.log('CONTRACT_HUNK '+JSON.stringify({file,i,...x}));}
console.log('CONTRACT_HUNKS_END');
JS
echo CONTRACT_GENERATION_DONE
./node_modules/.bin/tsx --test test/group-participant-addressing.test.ts test/baileys-controller-mutation.test.ts
node --experimental-test-module-mocks --test test/baileys-native-group-community.test.mjs
echo PARTICIPANT_FIXTURE_EXIT=0
bash scripts/run-disposable-postgres-gate.sh

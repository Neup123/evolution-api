import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
const run=(script)=>execFileSync('npm',['run',script],{stdio:'inherit'});
const generate=()=>{run('generate:baileys-api');run('generate:runtime-openapi');run('generate:webhook-docs');};
const fingerprint=()=>{const files=execFileSync('git',['ls-files','-co','--exclude-standard','docs','src/api/integrations/channel/whatsapp/baileys.generated.ts'],{encoding:'utf8'}).trim().split('\n').filter(Boolean).sort();return createHash('sha256').update(files.map(f=>f+':'+createHash('sha256').update(fs.readFileSync(f)).digest('hex')).join('\n')).digest('hex');};
generate();const first=fingerprint();generate();const second=fingerprint();if(first!==second)throw new Error('Contract generation is not deterministic');
for(const script of ['audit:baileys-docs','audit:webhook-docs','audit:archive-docs','audit:runtime-openapi','audit:chat-docs','audit:live-reads'])run(script);
console.log('Contract fingerprint:',second);

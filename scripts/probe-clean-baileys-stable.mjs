import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

// This resolves against the rollback branch's actual package manifest and lock.
// No files from the archived v5.5.7 branch, credentials or runtime configuration.
assert(process.argv.includes('--disposable-container'), 'Run only in disposable checkout');
assert(!existsSync('.env'), 'Refusing checkout containing .env');
const sha = execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
const original = JSON.parse(readFileSync('package.json','utf8'));
assert.equal(original.version,'5.5.2');
assert.equal(original.dependencies.baileys,'7.0.0-rc14');
assert.equal(original.scripts.postinstall,'node scripts/patch-libsignal-logging.mjs');
const dir = mkdtempSync(join(tmpdir(),'evo-clean-lock-'));
function run(label,cmd,args,cwd=process.cwd(),env=process.env) {
 const result=spawnSync(cmd,args,{cwd,env,encoding:'utf8',maxBuffer:32*1024*1024,timeout:300000});
 console.log('STEP '+JSON.stringify({label,exit:result.status,signal:result.signal,output:(result.stdout??'').slice(-12000)+(result.stderr??'').slice(-12000)}));
 return result.status===0;
}
async function main(){
try{
 for(const file of ['package.json','package-lock.json'])writeFileSync(join(dir,file),readFileSync(file));
 if(!run('lock','npm',['install','--package-lock-only','--ignore-scripts','--save-exact','--no-audit','--no-fund','--registry=https://registry.npmjs.org/','baileys@7.2.0'],dir))throw Error('Lock resolution failed');
 const manifest=JSON.parse(readFileSync(join(dir,'package.json'),'utf8'));
 const lock=JSON.parse(readFileSync(join(dir,'package-lock.json'),'utf8'));
 assert.equal(manifest.dependencies.baileys,'7.2.0');
 const installed=lock.packages['node_modules/baileys'];
 assert.equal(installed.version,'7.2.0');
 const versions={};
 for(const name of ['baileys','libsignal','baileys-core','protococktail']){
  const p=lock.packages['node_modules/baileys/node_modules/'+name]??lock.packages['node_modules/'+name];
  assert(p?.integrity?.startsWith('sha512-') && new URL(p.resolved).origin==='https://registry.npmjs.org');
  versions[name]=p.version;
 }
 assert.match(versions.libsignal,/^7\./);
 console.log('LOCK_VERSIONS '+JSON.stringify(versions));
 // Export exact npm-produced files as patch plus Git blob hashes.
 for(const file of ['package.json','package-lock.json'])writeFileSync(file,readFileSync(join(dir,file)));
 console.log('PATCH_BASE '+sha);
 const patch=execFileSync('git',['diff','--','package.json','package-lock.json'],{encoding:'utf8',maxBuffer:32*1024*1024});
 const encoded=Buffer.from(patch).toString('base64');
 for(let i=0;i<encoded.length;i+=3000)console.log('PATCH_CHUNK '+i/3000+' '+encoded.slice(i,i+3000));
 console.log('PATCH_END '+Math.ceil(encoded.length/3000));
 console.log('ARTIFACT_BLOBS '+JSON.stringify(Object.fromEntries(['package.json','package-lock.json'].map(f=>[f,execFileSync('git',['hash-object',f],{encoding:'utf8'}).trim()]))));
 if(!run('npm-ci','npm',['ci','--no-audit','--no-fund'])){process.exitCode=1;return;}
 const env={...process.env,DATABASE_PROVIDER:'postgresql'};
 if(!run('prisma-generate','npm',['run','db:generate'],process.cwd(),env)){process.exitCode=1;return;}
 if(!run('typecheck','./node_modules/.bin/tsc',['--noEmit'],process.cwd(),env))process.exitCode=1;
}finally{rmSync(dir,{recursive:true,force:true});}
}
await main();

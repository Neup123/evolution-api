import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
const repo='https://github.com/Neup123/evolution-api.git';
const base='75ab4f3487d2339dbd3d22ead92a1c87ca083d81';
const candidate='73487818cd096c0bae6c29ee4581b56cd1be70e4';
const results=[];
function run(label,cmd,args,cwd='/test',timeout=300000){
 const r=spawnSync(cmd,args,{cwd,encoding:'utf8',timeout,maxBuffer:32*1024*1024,env:{...process.env,GIT_TERMINAL_PROMPT:'0'}});
 console.log('=== '+label+' exit='+r.status+' ===');
 let detail=(r.stdout??'')+(r.stderr??'');
 if(label.includes('audit'))try{const a=JSON.parse(r.stdout);detail=JSON.stringify({metadata:a.metadata,vulnerabilities:Object.fromEntries(Object.entries(a.vulnerabilities??{}).map(([k,v])=>[k,{severity:v.severity,isDirect:v.isDirect,fixAvailable:v.fixAvailable}]))});}catch{}
 console.log(detail.slice(-14000));
 results.push({label,exit:r.status,signal:r.signal,error:r.error?.code});
 return r;
}
function checkout(sha,dir){
 fs.mkdirSync(dir);
 if(run(dir+'-init','git',['init'],dir).status!==0)return false;
 if(run(dir+'-fetch','git',['fetch','--depth=1',repo,sha],dir).status!==0)return false;
 return run(dir+'-checkout','git',['checkout','--detach','FETCH_HEAD'],dir).status===0;
}
const old='/tmp/baseline',next='/tmp/candidate';
if(checkout(base,old)&&checkout(candidate,next)){
 const oldOK=run('rc14-npm-ci','npm',['ci','--no-audit','--no-fund'],old).status===0;
 const newOK=run('stable-npm-ci','npm',['ci','--no-audit','--no-fund'],next).status===0;
 if(oldOK){
  run('rc14-installed-status-ack',process.execPath,['--test','test/baileys-status-ack.test.mjs'],old);
  run('rc14-audit','npm',['audit','--omit=dev','--audit-level=high','--json'],old,120000);
 }
 if(newOK)run('stable-audit','npm',['audit','--omit=dev','--audit-level=high','--json'],next,120000);
 if(oldOK&&newOK){
  fs.copyFileSync(next+'/scripts/benchmark-baileys.mjs',old+'/scripts/benchmark-baileys.mjs');
  const a=run('baseline-benchmark',process.execPath,['--expose-gc','scripts/benchmark-baileys.mjs','baseline'],old,180000);
  const b=run('candidate-benchmark',process.execPath,['--expose-gc','scripts/benchmark-baileys.mjs','candidate'],next,180000);
  if(a.status===0&&b.status===0){fs.writeFileSync('/tmp/baseline.json',a.stdout);fs.writeFileSync('/tmp/candidate.json',b.stdout);run('benchmark-comparison',process.execPath,['scripts/compare-baileys-benchmarks.mjs','/tmp/baseline.json','/tmp/candidate.json'],next);}
 }
}
console.log('=== BENCHMARK RESULT JSON ===');console.log(JSON.stringify({base,candidate,results,node:process.version}));console.log('=== END BENCHMARK RESULT ===');

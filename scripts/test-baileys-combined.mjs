import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
const root=process.cwd();
const plan=JSON.parse(fs.readFileSync('test/combined-baileys-heads.json','utf8'));
const results=[];
function run(label,cmd,args,cwd=root,timeout=240000){
 const r=spawnSync(cmd,args,{cwd,encoding:'utf8',timeout,maxBuffer:16*1024*1024,env:{...process.env,GIT_TERMINAL_PROMPT:'0',GIT_AUTHOR_NAME:'Synthetic test',GIT_AUTHOR_EMAIL:'synthetic@example.invalid',GIT_COMMITTER_NAME:'Synthetic test',GIT_COMMITTER_EMAIL:'synthetic@example.invalid'}});
 const output=(r.stdout??'')+(r.stderr??'');
 console.log('=== '+label+' exit='+r.status+' ===');
 console.log(output.slice(-16000));
 results.push({label,exit:r.status,signal:r.signal,error:r.error?.code});
 return r;
}
const git=(label,args,cwd=root)=>run(label,'git',args,cwd);
const node=(label,args,cwd=root)=>run(label,process.execPath,args,cwd);
const work='/tmp/evo-combined';
if(git('clone',['clone','--no-checkout','https://github.com/Neup123/evolution-api.git',work]).status!==0)throw Error('Clone failed');
git('fetch-draft-heads',['fetch','origin','+refs/pull/*/head:refs/remotes/origin/pr/*'],work);
git('baseline',['checkout','--detach',plan.baseline],work);
for(const {pr,sha} of plan.heads){
 const merged=git('merge-pr-'+pr,['merge','--no-edit','--no-ff',sha],work);
 if(merged.status!==0){
  git('conflicts-pr-'+pr,['diff','--name-only','--diff-filter=U'],work);
  git('abort-pr-'+pr,['merge','--abort'],work);
 }
}
git('combined-head',['log','-1','--format=%H'],work);
const pure=['call-event-context','archive-media-recovery','native-send-gate','native-socket-lifecycle','app-state-cache-delta','inbound-replay-guard','auth-state-durability','baileys-retry-cache','baileys-status','native-interactive','group-history-selection','optional-voip','linked-media','newsletter-send'];
const candidate='/tmp/evo-stable';
const stable=plan.heads.find(x=>x.pr===96);
let installed=false, lockDelta;
if(git('stable-worktree',['worktree','add','--detach',candidate,stable.sha],work).status===0){
 run('stable-registry-version','npm',['view','baileys@7.2.0','version','--registry=https://registry.npmjs.org/','--fetch-retries=0','--fetch-timeout=20000'],candidate,45000);
 const before=JSON.parse(fs.readFileSync(path.join(candidate,'package-lock.json'),'utf8'));
 const prep=node('stable-lock-resolution',['scripts/prepare-baileys-stable.mjs','--prepare-candidate'],candidate,240000);
 if(prep.status===0){
  const after=JSON.parse(fs.readFileSync(path.join(candidate,'package-lock.json'),'utf8'));
  lockDelta={manifest:JSON.parse(fs.readFileSync(path.join(candidate,'package.json'),'utf8')),changed:Object.fromEntries(Object.entries(after.packages).filter(([k,v])=>JSON.stringify(before.packages[k])!==JSON.stringify(v))),removed:Object.keys(before.packages).filter(k=>!(k in after.packages)),packageOrder:Object.keys(after.packages),topLevel:Object.fromEntries(Object.entries(after).filter(([k])=>k!=='packages'))};
  installed=run('stable-npm-ci','npm',['ci','--no-audit','--no-fund'],candidate,360000).status===0;
 }
}
for(const {pr,sha} of plan.heads){
 const dir='/tmp/evo-pr-'+pr;
 if(git('worktree-pr-'+pr,['worktree','add','--detach',dir,sha],work).status!==0)continue;
 const changed=git('test-files-pr-'+pr,['diff','--name-only',plan.baseline,sha,'--','test/'],dir).stdout?.trim().split('\n')??[];
 const names=fs.readdirSync(path.join(dir,'test')).filter(n=>pure.includes(n.replace('.test.ts',''))||n==='baileys-stable-preparation.test.mjs'||(n.endsWith('.test.mjs')&&changed.includes('test/'+n)));
 if(installed)fs.symlinkSync(path.join(candidate,'node_modules'),path.join(dir,'node_modules'),'dir');
 for(const name of names) {
  if(name.endsWith('.mjs'))node('fixture-pr-'+pr+'-'+name,['--test','test/'+name],dir,60000);
  else if(installed)node('fixture-pr-'+pr+'-'+name,['--import','tsx','--test','test/'+name],dir,60000);
 }
 if(installed)fs.unlinkSync(path.join(dir,'node_modules'));
 git('remove-worktree-pr-'+pr,['worktree','remove','--force',dir],work);
}
if(installed){
 process.env.DATABASE_PROVIDER='postgresql';process.env.DATABASE_CONNECTION_URI='postgresql://fixture:fixture@127.0.0.1:1/evolution_test';
 run('stable-prisma-generate','npm',['run','db:generate'],candidate,120000);
 run('stable-typecheck','npm',['exec','--','tsc','--noEmit'],candidate,180000);
 run('stable-audit','npm',['audit','--omit=dev','--audit-level=high','--json'],candidate,120000);
}
if(lockDelta){console.log('=== LOCK DELTA ===');console.log(JSON.stringify(lockDelta));console.log('=== END LOCK DELTA ===');}
console.log('=== COMBINED RESULT JSON ===');
console.log(JSON.stringify({plan,results}));
console.log('=== END COMBINED RESULT ===');

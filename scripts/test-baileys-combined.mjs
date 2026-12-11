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
// Independently check all pure fixtures on their original exact PR snapshots, including conflicted branches.
for(const {pr,sha} of plan.heads){
 const dir='/tmp/evo-pr-'+pr;
 if(git('worktree-pr-'+pr,['worktree','add','--detach',dir,sha],work).status!==0)continue;
 const names=fs.readdirSync(path.join(dir,'test')).filter(n=>pure.includes(n.replace('.test.ts',''))||n==='baileys-stable-preparation.test.mjs');
 for(const name of names)node('fixture-pr-'+pr+'-'+name,['--experimental-strip-types','--test','test/'+name],dir,60000);
 git('remove-worktree-pr-'+pr,['worktree','remove','--force',dir],work);
}
const candidate='/tmp/evo-stable';
const stable=plan.heads.find(x=>x.pr===96);
if(git('stable-worktree',['worktree','add','--detach',candidate,stable.sha],work).status===0){
 run('stable-registry-version','npm',['view','baileys@7.2.0','version','--registry=https://registry.npmjs.org/','--fetch-retries=0','--fetch-timeout=20000'],candidate,45000);
 const prep=node('stable-lock-resolution',['scripts/prepare-baileys-stable.mjs','--prepare-candidate'],candidate,240000);
 if(prep.status===0)run('stable-npm-ci','npm',['ci','--no-audit','--no-fund'],candidate,360000);
}
console.log('=== COMBINED RESULT JSON ===');
console.log(JSON.stringify({plan,results}));
console.log('=== END COMBINED RESULT ===');

import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import path from 'node:path';

if(process.argv[2]!=='--synthetic')throw Error('Use only on an isolated throwaway container');
if(fs.existsSync('.env'))throw Error('Refusing to run with an existing .env');
const env={...process.env};
for(const key of Object.keys(env))if(/^(DATABASE_|ARCHIVE_|CACHE_|REDIS_|AUTHENTICATION_|EVOLUTION_|WEBHOOK_|PROVIDER_|S3_|OPENAI_|CHATWOOT_)/.test(key))delete env[key];
Object.assign(env,{DATABASE_PROVIDER:'postgresql',DATABASE_CONNECTION_URI:'postgresql://postgres@127.0.0.1:5432/evolution_test?schema=public',ARCHIVE_ENABLED:'true',ARCHIVE_MASTER_KEY:Buffer.alloc(32,3).toString('base64'),ARCHIVE_API_KEY:'archive-test-key',CACHE_REDIS_ENABLED:'false',CACHE_LOCAL_ENABLED:'true',LOG_LEVEL:'ERROR,WARN'});
const results=[];
function run(label,cmd,args,opts={}){
 const start=Date.now();
 const r=spawnSync(cmd,args,{encoding:'utf8',env:{...env,...opts.env},timeout:opts.timeout??120000,maxBuffer:32*1024*1024,cwd:opts.cwd??process.cwd()});
 const output=(r.stdout??'')+(r.stderr??'');
 let detail=output;
 if(label==='audit')try{const audit=JSON.parse(r.stdout);detail=JSON.stringify({metadata:audit.metadata,vulnerabilities:Object.fromEntries(Object.entries(audit.vulnerabilities??{}).map(([k,v])=>[k,{severity:v.severity,isDirect:v.isDirect,via:v.via.map(x=>typeof x==='string'?x:{title:x.title,url:x.url,range:x.range}),fixAvailable:v.fixAvailable}]))},null,2);}catch{}
 console.log('=== '+label+' exit='+r.status+' ===');
 console.log(detail.slice(-14000));
 results.push({label,exit:r.status,signal:r.signal,error:r.error?.code,ms:Date.now()-start});
 return r;
}
const npm=(label,script,opts)=>run(label,'npm',['run',script],opts);
const node=(label,args,opts)=>run(label,process.execPath,args,opts);
const sha=run('commit','git',['rev-parse','HEAD']).stdout.trim();
const lockHash=createHash('sha256').update(fs.readFileSync('package-lock.json')).digest('hex');
const installed=run('npm-ci','npm',['ci','--no-fund','--no-audit'],{timeout:360000}).status===0;
let pgStarted=false;
try{
 if(installed){
  run('audit','npm',['audit','--omit=dev','--audit-level=high','--json'],{timeout:120000});
  npm('prisma-generate','db:generate');
  run('postgres-init','su',['postgres','-c','initdb -D /tmp/evolution-pg -A trust']);
  pgStarted=run('postgres-start','su',['postgres','-c','pg_ctl -D /tmp/evolution-pg -l /tmp/evolution-pg/server.log -o "-h 127.0.0.1 -p 5432 -k /tmp/evolution-pg" -w start']).status===0;
  if(!pgStarted)run('postgres-start-log','cat',['/tmp/evolution-pg/server.log']);
  if(pgStarted){
   run('postgres-create','createdb',['-h','127.0.0.1','-U','postgres','evolution_test']);
   npm('postgres-migrate','db:deploy');
  }
  const tests=fs.readdirSync('test').filter(n=>n.endsWith('.test.ts')||n.endsWith('.test.mjs')).sort();
  for(const name of tests){
   if(name==='baileys-status-ack.test.mjs'){
    node('fixture-'+name,['--test','--test-name-pattern=fixture','test/'+name]);continue;
   }
   if(!pgStarted&&(name.includes('.postgres.')||name==='archive.test.ts')){results.push({label:'fixture-'+name,exit:null,reason:'disposable PostgreSQL failed'});continue;}
   const flags=name.endsWith('.ts')?['--require','./test/support/whatsapp-rust-bridge-test-preload.cjs','--import','tsx']:[];
   node('fixture-'+name,[...flags,'--test','test/'+name],{timeout:90000});
  }
  npm('typecheck-and-build','build',{timeout:240000});
  npm('lint','lint:check',{timeout:180000});
  node('generate-contracts',['scripts/check-baileys-contract-repeatable.mjs','--offline'],{timeout:180000});
  if(pgStarted){
   run('postgres-backup','pg_dump',['-h','127.0.0.1','-U','postgres','-Fc','-f','/tmp/evo-test.dump','evolution_test']);
   run('postgres-create-restore','createdb',['-h','127.0.0.1','-U','postgres','evolution_restore']);
   run('postgres-restore','pg_restore',['-h','127.0.0.1','-U','postgres','-d','evolution_restore','/tmp/evo-test.dump']);
   run('postgres-restore-check','psql',['-h','127.0.0.1','-U','postgres','-d','evolution_restore','-c','SELECT count(*) FROM "_prisma_migrations";']);
  }
  const mysql={env:{DATABASE_PROVIDER:'mysql',DATABASE_CONNECTION_URI:'mysql://fixture:fixture@127.0.0.1:1/evolution_test'}};
  npm('mysql-generate','db:generate',mysql);
  run('mysql-typecheck','npm',['exec','--','tsc','--noEmit'],{...mysql,timeout:180000});
 }
}finally{
 if(pgStarted)run('postgres-stop','su',['postgres','-c','pg_ctl -D /tmp/evolution-pg -m fast -w stop']);
 console.log('=== INTEGRATED RESULT JSON ===');
 console.log(JSON.stringify({sha,lockHash,node:process.version,results,unverified:['actual WhatsApp pairing and delivery','phone rendering','real account reconnect','native VoIP hardware and media','MySQL actual migration','n8n end-to-end','RC14 installed ACK artifact test']}));
 console.log('=== END INTEGRATED RESULT ===');
}

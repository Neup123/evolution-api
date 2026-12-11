import {spawnSync,execFileSync} from 'node:child_process';
import fs from 'node:fs';
import {randomBytes,createHash} from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';

if(process.argv[2]!=='--disposable-container')throw new Error('Disposable test container only');
assert.equal(process.version.split('.')[0],'v24');
if(fs.existsSync('.env'))throw new Error('Refusing checkout containing .env');
const sha=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
const lock=JSON.parse(fs.readFileSync('package-lock.json','utf8'));
assert.equal(lock.packages['node_modules/baileys'].version,'7.2.0');
const env={...process.env};
for(const key of Object.keys(env))if(/^(DATABASE_|ARCHIVE_|CACHE_|REDIS_|AUTHENTICATION_|EVOLUTION_|WEBHOOK_|PROVIDER_|S3_|OPENAI_|CHATWOOT_)/.test(key))delete env[key];
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'evo-synthetic-'));
const pg=path.join(tmp,'pgdata');
const socket=path.join(tmp,'pgsocket');
fs.mkdirSync(socket);
const key=randomBytes(32).toString('base64');
// Archive fixture explicitly verifies this known, synthetic-only key.
const apiKey='archive-test-key';
Object.assign(env,{DATABASE_PROVIDER:'postgresql',DATABASE_CONNECTION_URI:'postgresql://postgres@127.0.0.1:55432/evolution_test?schema=public',ARCHIVE_ENABLED:'true',ARCHIVE_MASTER_KEY:key,ARCHIVE_API_KEY:apiKey});
const redact=s=>String(s??'').replaceAll(key,'[REDACTED]').replaceAll(apiKey,'[REDACTED]').replace(/(?:postgresql|mysql):\/\/[^\s]+/g,'[FIXTURE_DB_URI]');
const results=[];
const onlyArchive=process.argv.includes('--only=archive');
function step(label,cmd,args,opts={}){
  const before=Date.now();
  const result=spawnSync(cmd,args,{encoding:'utf8',env:{...env,...opts.env},maxBuffer:32*1024*1024,timeout:opts.timeout??300000});
  const exit=result.status;
  const output=redact(result.stdout)+redact(result.stderr);
  const item={label,exit,signal:result.signal,ms:Date.now()-before};
  results.push(item);
  console.log('STEP '+JSON.stringify(item));
  if(exit!==0)console.log('FAIL '+JSON.stringify({label,output:output.slice(-22000),error:result.error?.message}));
  else if(opts.show)console.log('OUTPUT '+JSON.stringify({label,output:output.slice(-6000)}));
  return exit===0;
}
const npm=(label,script,opts)=>step(label,'npm',['run',script],opts);
const pgBin=fs.readdirSync('/usr/lib/postgresql').sort().at(-1);
const pgTool=(name)=>'/usr/lib/postgresql/'+pgBin+'/bin/'+name;
let started=false;
try{
  console.log('TEST_SOURCE '+JSON.stringify({sha,node:process.version,lockSha256:createHash('sha256').update(fs.readFileSync('package-lock.json')).digest('hex')}));
  if(!step('postgres-init',pgTool('initdb'),['-D',pg,'--auth=trust','--username=postgres','--no-locale']))throw Error('init failed');
  if(!step('postgres-start',pgTool('pg_ctl'),['-D',pg,'-l',path.join(tmp,'postgres.log'),'-o','-h 127.0.0.1 -p 55432 -k '+socket,'-w','start']))throw Error('start failed');
  started=true;
  if(!step('postgres-create',pgTool('createdb'),['-h','127.0.0.1','-p','55432','-U','postgres','evolution_test']))throw Error('create failed');
  if(!npm('prisma-generate','db:generate')||!npm('postgres-migrate','db:deploy'))throw Error('database gate failed');
  if(onlyArchive){
    npm('fixture-archive','test:archive',{show:true});
  } else {
  const standard=['local-read','log-redaction','archive','message-archive','outbound-safety','outbound-queue','outbound-queue:postgres','outbound-safety:postgres','delete-message','settings-templates','review-surfaces','mistakes-generator','connection-recovery','socket-watchdog','disconnection-fields'];
  for(const name of standard)npm('fixture-'+name,'test:'+name);
  const pure=['app-state-cache-delta','archive-media-recovery','archive-message-key-resolution','auth-message-secret-store','auth-state-durability','baileys-retry-cache','baileys-status','call-event-context','direct-receipt-evidence','group-history-selection','inbound-replay-guard','linked-media','media-gif-options','native-interactive','native-send-gate','native-socket-lifecycle','newsletter-send','optional-voip','wa-web-version'];
  for(const name of pure)step('fixture-'+name,'./node_modules/.bin/tsx',['test/'+name+'.test.ts']);
  step('fixture-rc14-ack-source-only',process.execPath,['--test','--test-name-pattern=fixture:','test/baileys-status-ack.test.mjs']);
  step('fixture-stable-preparation',process.execPath,['--test','test/baileys-stable-preparation.test.mjs']);
  step('fixture-upstream-release-watch',process.execPath,['--test','test/upstream-release-watch.test.mjs']);
  npm('lint-check','lint:check');
  npm('postgres-typecheck-and-build','build');
  step('contracts-repeatability',process.execPath,['scripts/check-baileys-contract-repeatable.mjs','--offline'],{show:true});
  step('contracts-clean-diff','git',['diff','--exit-code','--','docs','src/api/integrations/channel/whatsapp/baileys.generated.ts']);
  if(step('postgres-backup',pgTool('pg_dump'),['-h','127.0.0.1','-p','55432','-U','postgres','-Fc','-f',path.join(tmp,'backup.dump'),'evolution_test'])&&
     step('postgres-create-restore',pgTool('createdb'),['-h','127.0.0.1','-p','55432','-U','postgres','evolution_restore'])&&
     step('postgres-restore',pgTool('pg_restore'),['-h','127.0.0.1','-p','55432','-U','postgres','-d','evolution_restore',path.join(tmp,'backup.dump')]))
    step('postgres-restore-check',pgTool('psql'),['-h','127.0.0.1','-p','55432','-U','postgres','-d','evolution_restore','-Atc','SELECT count(*) FROM "_prisma_migrations";'],{show:true});
  const mysql={DATABASE_PROVIDER:'mysql',DATABASE_CONNECTION_URI:'mysql://fixture:fixture@127.0.0.1:1/evolution_test',ARCHIVE_ENABLED:'false'};
  if(npm('mysql-generate','db:generate',{env:mysql}))step('mysql-typecheck','./node_modules/.bin/tsc',['--noEmit'],{env:mysql});
  }
} finally {
  if(started)step('postgres-stop',pgTool('pg_ctl'),['-D',pg,'-m','fast','-w','stop']);
  fs.rmSync(tmp,{recursive:true,force:true});
  if(results.some(result=>result.exit!==0))process.exitCode=1;
  console.log('SYNTHETIC_RESULT '+JSON.stringify({sha,results,mode:onlyArchive?'archive-only':'integrated',releaseApproved:false,unverified:['actual WhatsApp pairing, delivery, reconnect and device rendering','hardware VoIP','MySQL actual migration','dependency security advisory fixtures and audit exceptions','live-read audit requiring connected instance']}));
}

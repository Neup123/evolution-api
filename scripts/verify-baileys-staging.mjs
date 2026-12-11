import {execFileSync,spawnSync} from 'node:child_process';
import fs from 'node:fs';
import {createHash,randomBytes} from 'node:crypto';
import path from 'node:path';
import os from 'node:os';

if(process.argv[2]!=='--disposable')throw new Error('Use --disposable only in a clean throwaway checkout and on an isolated Docker host');
if(process.version.split('.')[0]!=='v24')throw new Error('Use Node 24, matching production Dockerfile');
const manifest=JSON.parse(fs.readFileSync('package.json','utf8'));
const lock=JSON.parse(fs.readFileSync('package-lock.json','utf8'));
if(manifest.dependencies.baileys!=='7.2.0'||lock.packages?.['node_modules/baileys']?.version!=='7.2.0')throw new Error('Exact reviewed stable lockfile required');
if(fs.existsSync('.env'))throw new Error('Refusing checkout containing .env; use a clean staging clone');
const commit=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
const name='evo-staging-'+randomBytes(6).toString('hex');
const evidence=fs.mkdtempSync(path.join(os.tmpdir(),name+'-'));
const password=randomBytes(24).toString('hex');
const env={...process.env};
// Clear inherited application credentials and service configuration; construct test-only env below.
for(const key of Object.keys(env))if(/^(DATABASE_|ARCHIVE_|CACHE_|REDIS_|AUTHENTICATION_|EVOLUTION_|WEBHOOK_|PROVIDER_|S3_|OPENAI_|CHATWOOT_)/.test(key))delete env[key];
Object.assign(env,{DATABASE_PROVIDER:'postgresql',ARCHIVE_ENABLED:'true',ARCHIVE_MASTER_KEY:randomBytes(32).toString('base64'),ARCHIVE_API_KEY:randomBytes(24).toString('hex')});
const results=[];
function step(label,cmd,args,options={}){
  const start=Date.now();
  const result=spawnSync(cmd,args,{encoding:'utf8',env:{...env,...options.env},maxBuffer:32*1024*1024,timeout:options.timeout??600000});
  const redact=value=>String(value??'').replaceAll(password,'[REDACTED]').replaceAll(env.ARCHIVE_MASTER_KEY,'[REDACTED]').replaceAll(env.ARCHIVE_API_KEY,'[REDACTED]').replace(/postgresql:\/\/[^\s]+/g,'[REDACTED_DATABASE_URI]');
  fs.writeFileSync(path.join(evidence,label+'.log'),redact(result.stdout)+redact(result.stderr),{mode:0o600});
  results.push({label,status:result.status,elapsedMs:Date.now()-start});
  if(result.status!==0)throw new Error(label+' failed; see evidence directory');
  return result.stdout.trim();
}
const docker=(label,args,options)=>step(label,'docker',args,options);
const npm=(script)=>step(script.replaceAll(':','-'),'npm',['run',script]);
let imageId,dbStarted=false;
try{
  step('install','npm',['ci']);
  step('dependency-audit','npm',['audit','--omit=dev','--audit-level=high','--json']);
  docker('start-db',['run','-d','--name',name,'-e','POSTGRES_PASSWORD='+password,'-e','POSTGRES_DB=evolution_test','-p','127.0.0.1::5432','postgres:16-alpine']);dbStarted=true;
  const port=docker('db-port',['port',name,'5432/tcp']).split(':').pop();
  if(!/^\d+$/.test(port))throw new Error('Unexpected isolated DB port');
  env.DATABASE_CONNECTION_URI='postgresql://postgres:'+password+'@127.0.0.1:'+port+'/evolution_test?schema=public';
  let ready=false;
  for(let i=0;i<60;i++){
    const check=spawnSync('docker',['exec',name,'pg_isready','-U','postgres','-d','evolution_test']);
    if(check.status===0){ready=true;break;}
    await new Promise(resolve=>setTimeout(resolve,1000));
  }
  if(!ready)throw new Error('Disposable database not ready');
  npm('db:generate');npm('db:deploy');
  for(const script of ['test:log-redaction','test:delete-message','test:settings-templates','test:review-surfaces','test:local-read','test:message-archive','test:outbound-safety','test:outbound-queue','test:outbound-queue:postgres','test:outbound-safety:postgres','test:archive','test:connection-recovery','test:socket-watchdog','test:disconnection-fields'])npm(script);
  // New pure tests are explicitly listed to avoid watch mode or live network suites.
  const tests=['auth-state-durability','baileys-retry-cache','baileys-status','native-interactive','group-history-selection','optional-voip','linked-media','newsletter-send'];
  for(const test of tests){
    const file='test/'+test+'.test.ts';
    if(!fs.existsSync(file))throw new Error('Missing integrated fixture: '+file);
    step('fixture-'+test,process.execPath,['--experimental-strip-types','--test',file]);
  }
  step('contracts',process.execPath,['scripts/check-baileys-contract-repeatable.mjs']);
  step('contract-clean-diff','git',['diff','--exit-code','--','docs','src/api/integrations/channel/whatsapp/baileys.generated.ts']);
  npm('lint:check');npm('build');
  // Validate second schema generation/build, no external MySQL connection.
  env.DATABASE_PROVIDER='mysql';
  env.DATABASE_CONNECTION_URI='mysql://fixture:fixture@127.0.0.1:1/evolution_test';
  step('mysql-generate','npm',['run','db:generate']);
  step('mysql-build','npm',['run','build']);
  env.DATABASE_PROVIDER='postgresql';
  docker('image-build',['build','--build-arg','APP_VERSION='+manifest.version,'--build-arg','SOURCE_REVISION='+commit,'-t',name+':candidate','.'],{timeout:1200000});
  imageId=docker('image-id',['image','inspect','--format','{{.Id}}',name+':candidate']);
  // Exercise database backup/restore only in the disposable container.
  docker('db-backup',['exec',name,'pg_dump','-U','postgres','-Fc','-f','/tmp/staging.dump','evolution_test']);
  docker('db-create-restore',['exec',name,'createdb','-U','postgres','evolution_restore']);
  docker('db-restore',['exec',name,'pg_restore','-U','postgres','-d','evolution_restore','/tmp/staging.dump']);
  docker('db-restore-schema',['exec',name,'psql','-U','postgres','-d','evolution_restore','-c','SELECT count(*) FROM "_prisma_migrations";']);
}finally{
  if(dbStarted)spawnSync('docker',['rm','-f',name],{stdio:'ignore'});
  fs.writeFileSync(path.join(evidence,'summary.json'),JSON.stringify({commit,baileys:manifest.dependencies.baileys,node:process.version,lockSha256:createHash('sha256').update(fs.readFileSync('package-lock.json')).digest('hex'),imageId,results,releaseApproved:false,unverified:['live disposable WhatsApp account','real receipts/media/group changes','MySQL migration and restore','native VoIP build','production deployment and rollback','n8n consumer end-to-end']},null,2),{mode:0o600});
  console.log('Staging evidence:',evidence);
}

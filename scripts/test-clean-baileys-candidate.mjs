import {spawnSync,execFileSync} from 'node:child_process';
import fs from 'node:fs';
import {randomBytes} from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
assert(process.argv.includes('--disposable-container'),'Disposable container only');
assert(!fs.existsSync('.env'),'Refusing checkout containing .env');
const sha=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
const root=fs.mkdtempSync(path.join(os.tmpdir(),'evo-clean-'));
const pg=path.join(root,'pgdata'),socket=path.join(root,'pgsocket');
fs.mkdirSync(socket);
const key=randomBytes(32).toString('base64');
const env={...process.env};
for(const name of Object.keys(env))if(/^(DATABASE_|ARCHIVE_|CACHE_|REDIS_|AUTHENTICATION_|EVOLUTION_|WEBHOOK_|PROVIDER_|S3_|OPENAI_|CHATWOOT_)/.test(name))delete env[name];
Object.assign(env,{DATABASE_PROVIDER:'postgresql',DATABASE_CONNECTION_URI:'postgresql://postgres@127.0.0.1:55432/evolution_test?schema=public',ARCHIVE_ENABLED:'true',ARCHIVE_MASTER_KEY:key,ARCHIVE_API_KEY:'archive-test-key'});
const results=[];
function step(label,cmd,args,extra={}){
 const start=Date.now();
 const r=spawnSync(cmd,args,{encoding:'utf8',env:{...env,...extra},maxBuffer:32*1024*1024,timeout:300000});
 const item={label,exit:r.status,signal:r.signal,ms:Date.now()-start};
 results.push(item);console.log('STEP '+JSON.stringify(item));
 const output=((r.stdout??'')+(r.stderr??'')).replaceAll(key,'[REDACTED]').replace(/(?:postgresql|mysql):\/\/[^\s]+/g,'[FIXTURE_DB_URI]');
 if(r.status!==0)console.log('FAIL '+JSON.stringify({label,output:output.slice(-12000),error:r.error?.message}));
 else if(label.startsWith('fixture-')||label==='redis-auth')console.log('PASS '+JSON.stringify({label,output:output.slice(-1500)}));
 return r.status===0;
}
const npm=(label,name,extra)=>step(label,'npm',['run',name],extra);
const bin='/usr/lib/postgresql/'+fs.readdirSync('/usr/lib/postgresql').sort().at(-1)+'/bin/';
let started=false,redis=false;
try{
 console.log('TEST_SOURCE '+JSON.stringify({sha,node:process.version,baileys:JSON.parse(fs.readFileSync('node_modules/baileys/package.json')).version}));
 if(!step('postgres-init',bin+'initdb',['-D',pg,'--auth=trust','--username=postgres','--no-locale']))throw Error('init failed');
 if(!step('postgres-start',bin+'pg_ctl',['-D',pg,'-l',path.join(root,'pg.log'),'-o','-h 127.0.0.1 -p 55432 -k '+socket,'-w','start']))throw Error('start failed');
 started=true;
 if(!step('postgres-create',bin+'createdb',['-h','127.0.0.1','-p','55432','-U','postgres','evolution_test']))throw Error('create failed');
 if(!npm('prisma-generate','db:generate')||!npm('postgres-migrate','db:deploy'))throw Error('database gate failed');
 for(const name of ['auth-state-durability','auth-message-secret-store','media-gif-options'])step('fixture-'+name,'./node_modules/.bin/tsx',['--test','test/'+name+'.test.ts']);
 step('fixture-native-socket',process.execPath,['--experimental-test-module-mocks','--test','test/baileys-native-offline-query-lifecycle.test.mjs']);
 if(step('redis-start','redis-server',['--bind','127.0.0.1','--port','56379','--dir',root,'--save','','--appendonly','no','--daemonize','yes','--pidfile',path.join(root,'redis.pid')])){
 redis=true;
 step('redis-auth','./node_modules/.bin/tsx',['test/auth-state-redis.integration.test.ts'],{CACHE_REDIS_ENABLED:'true',CACHE_REDIS_PREFIX_KEY:'synthetic-baileys-auth',CACHE_REDIS_URI:'redis://127.0.0.1:56379'});
 }
 for(const name of ['local-read','log-redaction','archive','message-archive','outbound-safety','outbound-queue','outbound-queue:postgres','outbound-safety:postgres','delete-message','settings-templates','review-surfaces','mistakes-generator'])npm('fixture-'+name,'test:'+name);
 npm('lint','lint:check');npm('build','build');
 for(const name of ['audit:archive-docs','audit:runtime-openapi','audit:chat-docs','audit:baileys-docs','audit:webhook-docs'])npm(name,name);
 if(step('postgres-backup',bin+'pg_dump',['-h','127.0.0.1','-p','55432','-U','postgres','-Fc','-f',path.join(root,'backup.dump'),'evolution_test'])&&step('restore-db',bin+'createdb',['-h','127.0.0.1','-p','55432','-U','postgres','evolution_restore']))step('postgres-restore',bin+'pg_restore',['-h','127.0.0.1','-p','55432','-U','postgres','-d','evolution_restore',path.join(root,'backup.dump')]);
}finally{
 if(redis)step('redis-stop','redis-cli',['-p','56379','shutdown','nosave']);
 if(started)step('postgres-stop',bin+'pg_ctl',['-D',pg,'-m','fast','-w','stop']);
 fs.rmSync(root,{recursive:true,force:true});
 console.log('CLEAN_GATE_RESULT '+JSON.stringify({sha,results,releaseApproved:false}));
 if(results.some(x=>x.exit!==0))process.exitCode=1;
}

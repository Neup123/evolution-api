import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

assert(process.argv.includes('--disposable-compose'), 'Disposable test server only');
assert(!existsSync('.env'), 'Refusing checkout containing .env');
const fixtureRoot = process.env.EVOLUTION_DISPOSABLE_PG_ROOT;
assert(/^\/tmp\/evolution-pg-upgrade\.[A-Za-z0-9]{6}$/.test(fixtureRoot ?? ''), 'Dedicated fixture directory required');
const socket = join(fixtureRoot, 'socket');
const fixtureData = join(fixtureRoot, 'data');
assert(existsSync(join(fixtureData, 'PG_VERSION')), 'Dedicated fixture cluster required');
const baseline = 'ddc6e9c65d429bf53adffff6866916cabc06925d';
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  ['PATH','HOME','USER','LANG','LC_ALL','TZ','TMPDIR','CI','HUSKY'].includes(key)));
function run(bin, args, extra = {}) {
  const result = spawnSync(bin,args,{env:{...env,...extra},encoding:'utf8',timeout:300000,maxBuffer:16*1024*1024});
  assert.equal(result.status,0,bin+' failed: '+(result.stderr||'').replace(/postgresql:\/\/[^\s]+/g,'[FIXTURE_URI]').slice(-2500));
  return result.stdout.trim();
}
const git = (...args) => run('git',args);
const psql = (db, sql) => run('psql',['-h',socket,'-U','postgres','-d',db,'-v','ON_ERROR_STOP=1','-At','-F','\t','-c',sql]);
assert.equal(psql('postgres','SHOW data_directory'),fixtureData,'Not the dedicated fixture cluster');
const suffix = randomBytes(8).toString('hex');
const db = 'evolution_upgrade_'+suffix;
const restored = 'evolution_restore_'+suffix;
const staged = mkdtempSync(join(tmpdir(),'evo-pg-baseline-'));
const created = [];
const history = name => psql(name,'SELECT migration_name, checksum FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name').split('\n').filter(Boolean).map(line=>line.split('\t'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
try {
  const prefix='prisma/postgresql-migrations/';
  const files=git('ls-tree','-r','--name-only',baseline,'--',prefix).split('\n').filter(Boolean);
  assert.equal(files.filter(f=>f.endsWith('/migration.sql')).length,69);
  for(const file of files){
    const target=join(staged,'migrations',file.slice(prefix.length));
    const blob=spawnSync('git',['show',baseline+':'+file],{env,maxBuffer:16*1024*1024});
    assert.equal(blob.status,0,'Baseline migration blob missing');
    assert.equal(hash(blob.stdout),hash(readFileSync(file)),'Existing PostgreSQL migration changed: '+file);
    mkdirSync(dirname(target),{recursive:true});writeFileSync(target,blob.stdout);
  }
  const schema=join(staged,'schema.prisma');
  const baselineSchema=spawnSync('git',['show',baseline+':prisma/postgresql-schema.prisma'],{env});
  assert.equal(baselineSchema.status,0);writeFileSync(schema,baselineSchema.stdout);
  for(const name of [db,restored]){
    psql('postgres','CREATE DATABASE "'+name+'"');created.push(name);
  }
  const e={DATABASE_PROVIDER:'postgresql',DATABASE_CONNECTION_URI:'postgresql://postgres@127.0.0.1:5432/'+db+'?schema=public'};
  run(process.execPath,[resolve('node_modules/prisma/build/index.js'),'migrate','deploy','--schema',schema],e);
  const before=history(db);assert.equal(before.length,69);
  psql(db,"INSERT INTO \"Instance\" (id,name) VALUES ('upgrade-sentinel','synthetic-upgrade-sentinel')");
  psql(db,"INSERT INTO \"Contact\" (id,\"remoteJid\",\"pushName\",\"instanceId\") VALUES ('contact-fixture','15550000001@s.whatsapp.net','Old contact','upgrade-sentinel')");
  psql(db,"INSERT INTO \"Message\" (\"id\",\"key\",\"messageType\",\"message\",\"source\",\"messageTimestamp\",\"instanceId\",\"remoteJid\",\"waMessageId\") VALUES ('group-v1','{\"id\":\"group-v1\",\"remoteJid\":\"group@g.us\",\"fromMe\":false}','groupStatusMessage','{\"groupStatusMessage\":{}}','web',1,'upgrade-sentinel','group@g.us','group-v1'),('group-v2','{\"id\":\"group-v2\",\"remoteJid\":\"group@g.us\",\"fromMe\":false}','groupStatusMessageV2','{\"groupStatusMessageV2\":{}}','web',1,'upgrade-sentinel','group@g.us','group-v2'),('personal-remote','{\"id\":\"personal-remote\",\"remoteJid\":\"status@broadcast\",\"fromMe\":false}','conversation','{\"conversation\":\"fixture\"}','web',1,'upgrade-sentinel','status@broadcast','personal-remote'),('personal-key','{\"id\":\"personal-key\",\"remoteJid\":\"status@broadcast\",\"fromMe\":false}','conversation','{\"conversation\":\"fixture\"}','web',1,'upgrade-sentinel',NULL,'personal-key'),('ordinary','{\"id\":\"ordinary\",\"remoteJid\":\"group@g.us\",\"fromMe\":false}','conversation','{\"conversation\":\"fixture\"}','web',1,'upgrade-sentinel','group@g.us','ordinary')");
  const backup=join(staged,'baseline.dump');
  run('pg_dump',['-h',socket,'-U','postgres','-d',db,'-Fc','-f',backup]);
  run('npm',['run','db:deploy'],e);
  const after=history(db);
  assert.deepEqual(after.filter(([name])=>before.some(([old])=>old===name)),before);
  assert.deepEqual(after.filter(([name])=>!before.some(([old])=>old===name)).map(([name])=>name),['20261211010000_direct_receipt_played_at','20261211030000_group_history_import_ledger','20261214010000_linked_media_dispatch','20261214020000_message_status_kind','20261218010000_contact_username','20261224020000_campaigns_storage','20261224030000_campaign_opt_out_settings','20261224040000_campaign_webhook_events','20261224050000_campaign_webhook_attempts','20261224060000_campaign_webhook_claims','20261225210000_outbound_outreach_claims','20261226050000_campaign_start_priority','20261226150000_campaign_receipt_correlation','20261226230000_campaign_inbound_triggers','20261227000000_campaign_mistake_streams','20261227010000_campaign_webhook_retry','20261229120000_campaign_opt_out_evidence','20261229130000_outbound_audit_provider_message','20261229140000_sender_receipt_correlation','20261229160000_campaign_sender_pauses','20261229170000_unattributed_optout_hold','20261229180000_campaign_operator_recovery','20261229190000_campaign_optout_observations','20261229200000_campaign_false_positive_resolution','20261231062000_campaign_reply_lookup']);
  assert.equal(psql(db,"SELECT name FROM \"Instance\" WHERE id='upgrade-sentinel'"),'synthetic-upgrade-sentinel');
  assert.equal(psql(db,"SELECT \"id\", COALESCE(\"statusKind\",'<null>') FROM \"Message\" WHERE \"instanceId\"='upgrade-sentinel' ORDER BY \"id\""),"group-v1\tgroup\ngroup-v2\tgroup\nordinary\t<null>\npersonal-key\tpersonal\npersonal-remote\tpersonal",'Status migration must classify only unambiguous historical rows');
  assert.equal(psql(db,"SELECT \"remoteJid\",\"pushName\",COALESCE(username,'<null>') FROM \"Contact\" WHERE id='contact-fixture'"),"15550000001@s.whatsapp.net\tOld contact\t<null>");
  psql(db,"UPDATE \"Contact\" SET username='fixture_username' WHERE id='contact-fixture'");
  // Campaign data is created only after the baseline database has been upgraded.
  psql(db,`INSERT INTO campaigns.definitions(id,payload) VALUES ('upgrade-campaign','{"name":"synthetic"}'::jsonb)`);
  psql(db,`INSERT INTO campaigns.recipients(campaign_id,phone,payload) VALUES ('upgrade-campaign','+12025550123','{"sources":["imported"]}'::jsonb)`);

  run('npm',['run','db:generate'],e);
  const fixture=run('./node_modules/.bin/tsx',['test/provider-parity.integration.test.ts'],e);
  assert.match(fixture,/durable history claim passed/);
  assert.match(fixture,/POLL_V6_PROVIDER_OK/);
  run('npm',['run','db:deploy'],e);assert.deepEqual(history(db),after);
  assert.equal(psql(db,"SELECT payload->>'name' FROM campaigns.definitions WHERE id='upgrade-campaign'"),'synthetic');
  assert.equal(psql(db,"SELECT phone FROM campaigns.recipients WHERE campaign_id='upgrade-campaign'"),'+12025550123');
  assert.equal(psql(db,"SELECT count(*) FROM pg_indexes WHERE schemaname='campaigns' AND ((tablename='sends' AND indexname='campaigns_reply_sender_lookup') OR (tablename='replies' AND indexname='campaigns_reply_provider_lookup'))"),'2','Campaign reply lookup indexes must exist after upgrade and repeat deploy');
  assert.equal(psql(db,"SELECT username FROM \"Contact\" WHERE id='contact-fixture'"),'fixture_username');
  // Restore the pre-upgrade backup into a NEW database, not in place.
  run('pg_restore',['-h',socket,'-U','postgres','-d',restored,'--exit-on-error',backup]);
  assert.deepEqual(history(restored),before);
  assert.equal(psql(restored,"SELECT count(*) FROM information_schema.schemata WHERE schema_name='campaigns'"),'0');
  assert.equal(psql(restored,"SELECT name FROM \"Instance\" WHERE id='upgrade-sentinel'"),'synthetic-upgrade-sentinel');
  assert.equal(psql(restored,"SELECT count(*) FROM \"Message\" WHERE \"instanceId\"='upgrade-sentinel'"),'5');
  assert.equal(psql(restored,"SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='Message' AND column_name='statusKind'"),'0');
  assert.equal(psql(restored,"SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='Contact' AND column_name='username'"),'0');
  assert.equal(psql(restored,"SELECT \"remoteJid\",\"pushName\" FROM \"Contact\" WHERE id='contact-fixture'"),"15550000001@s.whatsapp.net\tOld contact");
  console.log('POSTGRESQL_BASELINE_UPGRADE_OK '+JSON.stringify({baseline,candidate:git('rev-parse','HEAD'),baselineMigrations:before.length,candidateMigrations:after.length,historyPreserved:true,sentinelPreserved:true,providerFixturePassed:true,repeatDeployUnchanged:true,baselineBackupRestoreVerified:true,statusBackfillRows:5,baselineMessagesRestored:true,contactUsernameNullable:true,contactUsernamePersisted:true,baselineContactRestored:true,campaignReplyIndexesVerified:true,scope:'Synthetic fixture cluster only; no live auth or production data'}));
} finally {
  for(const name of created)psql('postgres','DROP DATABASE IF EXISTS "'+name+'"');
  rmSync(staged,{recursive:true,force:true});
}

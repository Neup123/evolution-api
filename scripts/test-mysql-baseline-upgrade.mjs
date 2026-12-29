import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

// Only for the isolated MySQL container with an empty fixture server.
// No external URI, project env, existing database, or production metadata is accepted.
assert(process.argv.includes('--disposable-compose'), 'Disposable test server only');
assert(!existsSync('.env'), 'Refusing checkout containing .env');
const fixtureRoot = process.env.EVOLUTION_DISPOSABLE_MYSQL_ROOT;
assert(/^\/tmp\/evolution-mysql-upgrade\.[A-Za-z0-9]{6}$/.test(fixtureRoot ?? ''), 'Dedicated fixture directory required');
const socket = join(fixtureRoot, 'mysql.sock');
assert(existsSync(socket), 'Dedicated fixture socket required');
const root = process.cwd();
const baseline = 'ddc6e9c65d429bf53adffff6866916cabc06925d';
const legacy = new Set(['20260914020000_recipient_engagement', '20260916020000_fuzzy_duplicate_similarity']);
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  ['PATH', 'HOME', 'USER', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR', 'CI', 'HUSKY'].includes(key)));
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
function run(bin, args, extra = {}, expected = 0) {
  const result = spawnSync(bin, args, { cwd: root, env: { ...env, ...extra }, encoding: 'utf8', timeout: 300000, maxBuffer: 8 * 1024 * 1024 });
  assert.equal(result.status, expected, `${bin} failed (exit ${result.status}): ${(result.stderr || '').replace(/mysql:\/\/[^\s]+/g, '[FIXTURE_URI]').slice(-2500)}`);
  return result.stdout.trim();
}
const git = (...args) => run('git', args);
const mysql = (sql, db) => run('mysql', ['--protocol=socket', '--socket=' + socket, '--user=root', '--batch', '--skip-column-names', ...(db ? [db] : []), '--execute', sql]);
assert.equal(mysql('SELECT @@datadir').replace(/\/$/, ''), join(fixtureRoot, 'data'), 'Not the dedicated fixture server');
const history = (db) => mysql('SELECT migration_name, checksum FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name', db).split('\n').filter(Boolean).map(line => line.split('\t'));
const staged = mkdtempSync(join(tmpdir(), 'evolution-baseline-upgrade-'));
const dbs = [];
const users = [];
try {
  const files = git('ls-tree', '-r', '--name-only', baseline, '--', 'prisma/mysql-migrations').split('\n').filter(Boolean);
  assert(files.length > 10, 'Baseline migration tree unavailable');
  const originals = new Map();
  for (const file of files) {
    const suffix = file.slice('prisma/mysql-migrations/'.length);
    const target = join(staged, 'migrations', suffix);
    const bytes = spawnSync('git', ['show', baseline + ':' + file], { cwd: root, env, maxBuffer: 8 * 1024 * 1024 });
    assert.equal(bytes.status, 0, 'Unable to read baseline migration');
    const name = suffix.split('/')[0];
    const replace = legacy.has(name) && suffix.endsWith('/migration.sql');
    if (replace) {
      originals.set(name, hash(bytes.stdout));
      assert.equal(hash(readFileSync(join(root, 'prisma/mysql-history-v5.5.2', name, 'migration.sql'))), hash(bytes.stdout));
    }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, replace ? readFileSync(join(root, file)) : bytes.stdout);
  }
  assert.equal(originals.size, legacy.size);
  const schema = join(staged, 'schema.prisma');
  const schemaResult = spawnSync('git', ['show', baseline + ':prisma/mysql-schema.prisma'], { cwd: root, env });
  assert.equal(schemaResult.status, 0);
  writeFileSync(schema, schemaResult.stdout);
  const expectedPending = ['20261211010000_direct_receipt_played_at', '20261211020000_archive_provider_parity', '20261211030000_group_history_import_ledger', '20261212010000_outbound_audit_millisecond_precision','20261214010000_linked_media_dispatch','20261214020000_message_status_kind','20261218010000_contact_username','20261225210000_outbound_outreach_claims','20261229130000_outbound_audit_provider_message'];
  for (const mode of ['canonical', 'simulated-legacy-checksums']) {
    const db = 'evolution_upgrade_' + randomBytes(8).toString('hex');
    assert(/^evolution_upgrade_[a-f0-9]{16}$/.test(db));
    mysql('CREATE DATABASE `' + db + '` CHARACTER SET utf8mb4');
    dbs.push(db);
    const user = 'fixture_' + randomBytes(8).toString('hex');
    const password = randomBytes(24).toString('hex');
    mysql("CREATE USER '" + user + "'@'127.0.0.1' IDENTIFIED BY '" + password + "'");
    users.push(user);
    mysql("GRANT ALL PRIVILEGES ON `" + db + "`.* TO '" + user + "'@'127.0.0.1'");
    const e = { DATABASE_PROVIDER: 'mysql', DATABASE_CONNECTION_URI: 'mysql://' + user + ':' + password + '@127.0.0.1:3306/' + db };
    run(process.execPath, [resolve('node_modules/prisma/build/index.js'), 'migrate', 'deploy', '--schema', schema], e);
    assert.equal(history(db).length, files.filter(f => f.endsWith('/migration.sql')).length);
    mysql("INSERT INTO Instance (id,name) VALUES ('upgrade-sentinel','synthetic-upgrade-sentinel')", db);
    mysql("INSERT INTO Contact (id,remoteJid,pushName,instanceId) VALUES ('contact-fixture','15550000001@s.whatsapp.net','Old contact','upgrade-sentinel')", db);
    mysql("INSERT INTO `Message` (`id`,`key`,`messageType`,`message`,`source`,`messageTimestamp`,`instanceId`,`remoteJid`,`waMessageId`) VALUES ('group-v1','{\"id\":\"group-v1\",\"remoteJid\":\"group@g.us\",\"fromMe\":false}','groupStatusMessage','{\"groupStatusMessage\":{}}','web',1,'upgrade-sentinel','group@g.us','group-v1'),('group-v2','{\"id\":\"group-v2\",\"remoteJid\":\"group@g.us\",\"fromMe\":false}','groupStatusMessageV2','{\"groupStatusMessageV2\":{}}','web',1,'upgrade-sentinel','group@g.us','group-v2'),('personal-remote','{\"id\":\"personal-remote\",\"remoteJid\":\"status@broadcast\",\"fromMe\":false}','conversation','{\"conversation\":\"fixture\"}','web',1,'upgrade-sentinel','status@broadcast','personal-remote'),('personal-key','{\"id\":\"personal-key\",\"remoteJid\":\"status@broadcast\",\"fromMe\":false}','conversation','{\"conversation\":\"fixture\"}','web',1,'upgrade-sentinel',NULL,'personal-key'),('ordinary','{\"id\":\"ordinary\",\"remoteJid\":\"group@g.us\",\"fromMe\":false}','conversation','{\"conversation\":\"fixture\"}','web',1,'upgrade-sentinel','group@g.us','ordinary')",db);
    if (mode === 'simulated-legacy-checksums') {
      // Only in this newly created synthetic fixture. Original v5.5.2 SQL cannot
      // run unmodified on strict MySQL 8.4. This tests the real deploy path
      // against the same schema with recorded historical checksum alternatives.
      for (const [name, checksum] of originals) {
        mysql("UPDATE _prisma_migrations SET checksum = '" + checksum + "' WHERE migration_name = '" + name + "'", db);
      }
    }
    const before = history(db);
    const backup = run('mysqldump', ['--protocol=socket','--socket='+socket,'--user=root','--single-transaction','--no-tablespaces','--set-gtid-purged=OFF',db]);
    run('npm', ['run', 'db:deploy'], e);
    const after = history(db);
    assert.deepEqual(after.filter(([name]) => before.some(([old]) => old === name)), before, 'Existing migration history changed');
    assert.deepEqual(after.filter(([name]) => !before.some(([old]) => old === name)).map(([name]) => name), expectedPending);
    assert.equal(mysql("SELECT name FROM Instance WHERE id='upgrade-sentinel'", db), 'synthetic-upgrade-sentinel');
    assert.equal(mysql("SELECT `id`, COALESCE(`statusKind`,'<null>') FROM `Message` WHERE `instanceId`='upgrade-sentinel' ORDER BY `id`",db),"group-v1\tgroup\ngroup-v2\tgroup\nordinary\t<null>\npersonal-key\tpersonal\npersonal-remote\tpersonal",'Status migration must classify only unambiguous historical rows');
    assert.equal(mysql("SELECT remoteJid,pushName,COALESCE(username,'<null>') FROM Contact WHERE id='contact-fixture'",db),"15550000001@s.whatsapp.net\tOld contact\t<null>");
    mysql("UPDATE Contact SET username='fixture_username' WHERE id='contact-fixture'",db);
    assert.equal(mysql("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='OutboundOutreachClaim'",db),'1');
    const fixture = run('./node_modules/.bin/tsx', ['test/provider-parity.integration.test.ts'], e);
    assert.match(fixture, /durable history claim passed/);
    run('npm', ['run', 'db:deploy'], e);
    assert.deepEqual(history(db), after, 'Repeat deployment is not idempotent');
    assert.equal(mysql("SELECT username FROM Contact WHERE id='contact-fixture'",db),'fixture_username');
    // Restore the pre-upgrade dump into another synthetic database.
    const restored = 'evolution_restore_' + randomBytes(8).toString('hex');
    mysql('CREATE DATABASE `' + restored + '` CHARACTER SET utf8mb4');
    dbs.push(restored);
    const restore = spawnSync('mysql',['--protocol=socket','--socket='+socket,'--user=root',restored],{cwd:root,env,input:backup,encoding:'utf8',timeout:300000,maxBuffer:8*1024*1024});
    assert.equal(restore.status,0,'Baseline restore failed');
    assert.deepEqual(history(restored),before);
    assert.equal(mysql("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='OutboundOutreachClaim'",restored),'0');
    assert.equal(mysql("SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='Contact' AND column_name='username'",restored),'0');
    assert.equal(mysql("SELECT remoteJid,pushName FROM Contact WHERE id='contact-fixture'",restored),"15550000001@s.whatsapp.net\tOld contact");
    assert.equal(mysql("SELECT COUNT(*) FROM Message WHERE instanceId='upgrade-sentinel'",restored),'5');
    console.log('UPGRADE_SCENARIO_OK ' + JSON.stringify({ mode, baselineMigrations: before.length, pendingApplied: expectedPending, historyPreserved: true, sentinelPreserved: true, statusBackfillRows: 5, providerFixturePassed: true, repeatDeployUnchanged: true, contactUsernameNullable: true, contactUsernamePersisted: true, baselineBackupRestoreVerified: true }));
  }
  console.log('MYSQL_BASELINE_UPGRADE_OK ' + JSON.stringify({ baseline, candidate: git('rev-parse', 'HEAD'), limitations: ['synthetic database only', 'two known legacy SQL files executed in corrected form, historical checksums simulated in second scenario', 'no production data or live account'] }));
} finally {
  for (const user of users) mysql("DROP USER IF EXISTS '" + user + "'@'127.0.0.1'");
  for (const db of dbs) mysql('DROP DATABASE `' + db + '`');
  rmSync(staged, { recursive: true, force: true });
}

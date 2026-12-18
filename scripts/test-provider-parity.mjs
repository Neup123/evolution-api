import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

assert(process.argv.includes('--disposable-compose'), 'Disposable compose environment only');
assert(!fs.existsSync('.env'), 'Refusing checkout containing .env');
// The normal checkout proves its revision from Git. An isolated image built
// from a Git-based Coolify application has no .git directory; its selected
// revision is supplied by Coolify at runtime and must be cross-checked against
// the deployment record before treating the result as source evidence.
const imageSource = process.argv.includes('--container-source');
const sha = imageSource
  ? process.env.SOURCE_COMMIT
  : execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
assert(typeof sha === 'string' && /^[a-f0-9]{40}$/.test(sha), 'Exact source revision required');
const archiveKey = randomBytes(32).toString('base64');
// Do not inherit application/project/team secrets into fixture subprocesses.
const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) =>
    ['PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR', 'TERM', 'CI', 'HUSKY'].includes(name),
  ),
);
Object.assign(env, { ARCHIVE_ENABLED: 'true', ARCHIVE_MASTER_KEY: archiveKey, ARCHIVE_API_KEY: 'archive-test-key' });
const loopback = process.argv.includes('--loopback');
const mysqlOnly = process.argv.includes('--mysql-only');
const postgresOnly = process.argv.includes('--postgresql-only');
assert(!(mysqlOnly && postgresOnly), 'Select at most one provider');
const mysqlHost = loopback ? '127.0.0.1' : 'mysql-test';
const postgresHost = loopback ? '127.0.0.1' : 'postgres-test';
const redisHost = loopback ? '127.0.0.1' : 'redis-test';
const redisPort = loopback ? 56379 : 6379;
const providers = {
  mysql: `mysql://root@${mysqlHost}:3306/evolution_test`,
  postgresql: `postgresql://postgres@${postgresHost}:5432/evolution_test?schema=public`,
};
const results = [];
function step(label, command, args, extra = {}) {
  const started = Date.now();
  const r = spawnSync(command, args, { encoding: 'utf8', env: { ...env, ...extra }, timeout: 600000, maxBuffer: 32 * 1024 * 1024 });
  const result = { label, exit: r.status, signal: r.signal, ms: Date.now() - started };
  results.push(result);
  console.log('STEP ' + JSON.stringify(result));
  const output = ((r.stdout || '') + (r.stderr || '')).replaceAll(archiveKey, '[REDACTED]').replace(/(?:postgresql|mysql):\/\/[^\s]+/g, '[FIXTURE_DB_URI]');
  if (r.status !== 0) console.log('FAIL ' + JSON.stringify({ label, output: output.slice(-18000), error: r.error?.message }));
  else if (/fixture|provider|build|migration/.test(label)) console.log('PASS ' + JSON.stringify({ label, output: output.slice(-1200) }));
  return r.status === 0;
}
const tsx = './node_modules/.bin/tsx';
const tsc = './node_modules/.bin/tsc';
const installed = JSON.parse(fs.readFileSync('node_modules/baileys/package.json', 'utf8'));
console.log('TEST_SOURCE ' + JSON.stringify({ sha, source: imageSource ? 'deployment-runtime' : 'git', node: process.version, baileys: installed.version }));
for (const [provider, uri] of Object.entries(providers)) {
  if (mysqlOnly && provider !== 'mysql') continue;
  if (postgresOnly && provider !== 'postgresql') continue;
  const e = { DATABASE_PROVIDER: provider, DATABASE_CONNECTION_URI: uri };
  const host = provider === 'mysql' ? mysqlHost : postgresHost;
  const port = provider === 'mysql' ? 3306 : 5432;
  const net = await import('node:net');
  let reachable = false;
  for (let i = 0; i < 90 && !reachable; i++) {
    reachable = await new Promise((resolve) => {
      const socket = net.createConnection({ host, port });
      const done = (ok) => { socket.destroy(); resolve(ok); };
      socket.setTimeout(1000);
      socket.once('connect', () => done(true));
      socket.once('timeout', () => done(false));
      socket.once('error', () => done(false));
    });
    if (!reachable) await sleep(1000);
  }
  if (!reachable) {
    results.push({ label: provider + '-ready', exit: 1 });
    console.log('FAIL ' + JSON.stringify({ label: provider + '-ready', output: 'Fixture database port unreachable' }));
    continue;
  }
  if (!step(provider + '-generate', 'npm', ['run', 'db:generate'], e)) continue;
  step(provider + '-typecheck', tsc, ['--noEmit'], e);
  if (!step(provider + '-migration', 'npm', ['run', 'db:deploy'], e)) continue;
  step(provider + '-fixture-original-key', tsx, ['test/provider-parity.integration.test.ts'], e);
  step(provider + '-fixture-archive', 'npm', ['run', 'test:archive'], e);
  step(provider + '-fixture-queue', 'npm', ['run', 'test:outbound-queue:postgres'], e);
  step(provider + '-fixture-safety', 'npm', ['run', 'test:outbound-safety:postgres'], e);
  if (provider === 'postgresql') {
    step(provider + '-build', 'npm', ['run', 'build'], e);
    for (const name of ['local-read','log-redaction','message-archive','outbound-safety','outbound-queue','delete-message','settings-templates','review-surfaces','mistakes-generator']) {
      step('fixture-' + name, 'npm', ['run', 'test:' + name], e);
    }
    const tests = ['auth-state-durability','auth-message-secret-store','auth-state-provider-http','archive-message-key-resolution','revoke-ack','rabbitmq-recovery','direct-receipt-evidence','archive-media-recovery','archive-media-service','app-state-cache-delta','app-state-service','group-participant-event','group-participant-addressing','baileys-controller-mutation','inbound-replay-guard','call-event-context','call-event-service','wa-web-version','baileys-retry-cache','native-send-gate','native-send-service','business-catalog-service','business-catalog-http','poll-projection-service','baileys-status','native-interactive','linked-media','linked-media-ledger','linked-publication-queue','newsletter-send','native-publication-service','group-history-selection','group-history-control','group-history-service','http-content-type','instance-route-context','s3-media-scope','native-voice-command','native-voice-service','optional-voip','native-socket-lifecycle','native-lifecycle-service','media-gif-options','channel-settings-persistence','metrics-peer-allowed'];
    step('fixture-pure-features', tsx, ['--test', ...tests.map((name) => 'test/' + name + '.test.ts')], e);
    step('fixture-native', process.execPath, ['--experimental-test-module-mocks','--test','test/baileys-native-offline-query-lifecycle.test.mjs','test/baileys-stable-pairing.test.mjs','test/baileys-native-publication-wire.test.mjs','test/baileys-native-catalog.test.mjs','test/baileys-native-group-community.test.mjs','test/baileys-native-newsletter-create.test.mjs','test/baileys-native-poll-v6.test.mjs','test/baileys-724-features.test.mjs'], e);
    step('fixture-critical-dependencies', process.execPath, ['--test','test/critical-dependency-regression.test.mjs'], e);
    step('fixture-security-dependency-compatibility', process.execPath, ['--test','--test-timeout=20000','test/security-dependency-compatibility.test.mjs'], e);
    step('fixture-media-dependency-compatibility', process.execPath, ['--test','--test-timeout=20000','test/media-dependency-compatibility.test.mjs','test/patched-parser-compatibility.test.mjs','test/baileys-media-upload-transport.test.mjs','test/baileys-native-media-metadata.test.mjs','test/baileys-native-audio-ffprobe.test.mjs'], e);
    step('fixture-watch', process.execPath, ['--test','test/upstream-release-watch.test.mjs'], e);
    step('fixture-redis-auth', tsx, ['test/auth-state-redis.integration.test.ts','--disposable-compose'], { ...e, CACHE_REDIS_ENABLED: 'true', CACHE_REDIS_PREFIX_KEY: 'synthetic-baileys-auth', CACHE_REDIS_URI: `redis://${redisHost}:${redisPort}` });
    for (const name of ['audit:archive-docs','audit:runtime-openapi','audit:chat-docs','audit:baileys-docs','audit:webhook-docs' ]) step(name, 'npm', ['run',name], e);
    step('lint', 'npm', ['run','lint:check'], e);
  }
}
step('fixture-mysql-migration-history', process.execPath, ['--test','test/check-mysql-migration-history.test.mjs','test/prepare-mysql-migration-tree.test.mjs','test/deploy-database.test.mjs']);
step('fixture-native-security', process.execPath, ['--test','test/baileys-security-native.test.mjs']);
step('fixture-link-preview-security', process.execPath, ['--test','test/baileys-link-preview-security.test.mjs']);
step('fixture-thumbnail-argv', process.execPath, ['--experimental-test-module-mocks','--test','test/baileys-thumbnail-argv.test.mjs']);
console.log('PROVIDER_GATE_RESULT ' + JSON.stringify({ sha, results, mysqlOnly, postgresOnly, loopback, excluded: ['live WhatsApp account','live-read API audit','production image'], releaseApproved: false }));
if (results.some((r) => r.exit !== 0)) process.exitCode = 1;

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { checkBaileysRuntimeVersions } from '../scripts/check-baileys-runtime-versions.mjs';

test('Baileys 7.4 Docker runtime metadata rejects vulnerable nested ws and missing or changed closure', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'evo-baileys-versions-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (path, value) => {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify(value));
  };
  const manifest = {
    dependencies: { baileys: '7.4.0' },
    optionalDependencies: { 'baileys-voip': '0.1.4' },
    overrides: { 'engine.io-client': { ws: '8.23.4' }, 'socket.io-adapter': { ws: '8.23.4' } },
  };
  const versions = {
    baileys: '7.4.0',
    'baileys-core': '0.6.2',
    libsignal: '7.1.0',
    protococktail: '3.1060740457.2',
    ws: '8.23.4',
    'baileys-voip': '0.1.4',
  };
  const lock = {
    lockfileVersion: 3,
    packages: {
      '': { dependencies: manifest.dependencies, optionalDependencies: manifest.optionalDependencies },
      ...Object.fromEntries(Object.entries(versions).map(([name, version]) => [`node_modules/${name}`, { version }])),
    },
  };
  const writeLock = () => write('package-lock.json', lock);
  const pkg = (path, name, version) => write(`${path}/package.json`, { name, version });
  write('package.json', manifest);
  for (const [name, version] of Object.entries(versions)) pkg(`node_modules/${name}`, name, version);
  writeLock();
  assert.deepEqual(checkBaileysRuntimeVersions(root), {
    baileys: '7.4.0',
    baileysCore: '0.6.2',
    libsignal: '7.1.0',
    protococktail: '3.1060740457.2',
    ws: ['8.23.4'],
    baileysVoip: '0.1.4',
  });

  // VoIP is optional by design; the lock still must pin the reviewed version.
  rmSync(join(root, 'node_modules/baileys-voip'), { recursive: true });
  assert.equal(checkBaileysRuntimeVersions(root).baileysVoip, null);

  const nested = 'node_modules/engine.io-client/node_modules/ws';
  pkg('node_modules/engine.io-client', 'engine.io-client', '6.6.3');
  lock.packages['node_modules/engine.io-client'] = { version: '6.6.3' };
  lock.packages[nested] = { version: '8.23.3' };
  pkg(nested, 'ws', '8.23.3');
  writeLock();
  assert.throws(() => checkBaileysRuntimeVersions(root), /Unpatched or unreviewed ws/);
  lock.packages[nested] = { version: '8.23.4' };
  writeLock();
  assert.throws(() => checkBaileysRuntimeVersions(root), /ws runtime version differs from lock/);
  pkg(nested, 'ws', '8.23.4');
  assert.deepEqual(checkBaileysRuntimeVersions(root).ws, ['8.23.4', '8.23.4']);
  delete lock.packages[nested];
  writeLock();
  assert.throws(() => checkBaileysRuntimeVersions(root), /Installed ws is absent from the lock/);
  rmSync(join(root, 'node_modules/engine.io-client/node_modules'), { recursive: true });

  pkg('node_modules/libsignal', 'libsignal', '7.0.1');
  assert.throws(() => checkBaileysRuntimeVersions(root), /libsignal runtime version differs from lock/);
  pkg('node_modules/libsignal', 'libsignal', '7.1.0');
  rmSync(join(root, 'node_modules/protococktail'), { recursive: true });
  assert.throws(() => checkBaileysRuntimeVersions(root), /Reviewed installed protococktail missing/);
});

import assert from 'node:assert/strict';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Reviewed #196 dependency closure. Read package metadata only; never import a provider or load native code.
const required = Object.freeze({
  baileys: '7.4.0',
  'baileys-core': '0.6.2',
  libsignal: '7.1.0',
  protococktail: '3.1060740457.2',
  ws: '8.23.4',
});
const reviewed = Object.freeze({ ...required, 'baileys-voip': '0.1.4' });
const isReviewed = (name) => Object.hasOwn(reviewed, name);
const moduleName = (path) => path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);

function checkReviewedVersion(name, version) {
  if (name === 'ws') {
    // All copies must be on the fixed compatible 8.x line, not merely the root package.
    const match = typeof version === 'string' && /^8\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(version);
    const minor = match ? Number(match[1]) : NaN;
    const patch = match ? Number(match[2]) : NaN;
    assert(
      Number.isSafeInteger(minor) && Number.isSafeInteger(patch) && (minor > 23 || (minor === 23 && patch >= 4)),
      'Unpatched or unreviewed ws runtime version',
    );
  } else {
    assert.equal(version, reviewed[name], `Unreviewed ${name} version`);
  }
}

export function checkBaileysRuntimeVersions(root = process.cwd()) {
  const readJson = (relativePath) => JSON.parse(readFileSync(resolve(root, relativePath), 'utf8'));
  const app = readJson('package.json');
  const lock = readJson('package-lock.json');
  assert.equal(app.dependencies?.baileys, required.baileys, 'Baileys manifest pin mismatch');
  assert.equal(app.optionalDependencies?.['baileys-voip'], reviewed['baileys-voip'], 'VoIP manifest pin mismatch');
  for (const consumer of ['engine.io-client', 'socket.io-adapter']) {
    assert.equal(app.overrides?.[consumer]?.ws, required.ws, `Missing fixed ws override for ${consumer}`);
  }
  assert.equal(lock.lockfileVersion, 3, 'Unreviewed lockfile format');
  assert.equal(lock.packages?.['']?.dependencies?.baileys, required.baileys, 'Baileys lock pin mismatch');
  assert.equal(
    lock.packages?.['']?.optionalDependencies?.['baileys-voip'],
    reviewed['baileys-voip'],
    'VoIP lock pin mismatch',
  );
  for (const [name, version] of Object.entries(reviewed)) {
    assert.equal(lock.packages?.[`node_modules/${name}`]?.version, version, `Reviewed ${name} lock missing`);
  }
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!path.startsWith('node_modules/')) continue;
    const pathName = moduleName(path);
    const name = entry.name ?? pathName;
    if (isReviewed(pathName)) assert.equal(name, pathName, 'Unexpected reviewed package identity in lock');
    if (isReviewed(name)) checkReviewedVersion(name, entry.version);
  }

  const installed = new Map();
  function inspectPackage(relativePath, entry) {
    // The pinned npm ci lock has no linked packages. Do not follow a link to unverified external dependencies.
    assert(!entry.isSymbolicLink(), 'Unexpected linked package in installed dependency graph');
    if (!entry.isDirectory()) return;
    const metadata = readJson(`${relativePath}/package.json`);
    const pathName = moduleName(relativePath);
    if (isReviewed(pathName)) assert.equal(metadata.name, pathName, 'Unexpected reviewed package identity');
    if (isReviewed(metadata.name)) {
      const locked = lock.packages[relativePath];
      assert(locked, `Installed ${metadata.name} is absent from the lock`);
      assert.equal(locked.name ?? pathName, metadata.name, 'Installed package identity differs from lock');
      assert.equal(metadata.version, locked.version, `${metadata.name} runtime version differs from lock`);
      checkReviewedVersion(metadata.name, metadata.version);
      installed.set(relativePath, metadata.version);
    }
    visitModules(`${relativePath}/node_modules`);
  }
  function visitModules(relativePath) {
    let entries;
    try {
      const directory = resolve(root, relativePath);
      assert(lstatSync(directory).isDirectory(), 'Unexpected linked or invalid node_modules directory');
      entries = readdirSync(directory, { withFileTypes: true });
    } catch (error) {
      if (relativePath !== 'node_modules' && error.code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const path = `${relativePath}/${entry.name}`;
      assert(!entry.isSymbolicLink(), 'Unexpected linked package in installed dependency graph');
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('@')) {
        for (const child of readdirSync(resolve(root, path), { withFileTypes: true })) {
          inspectPackage(`${path}/${child.name}`, child);
        }
      } else {
        inspectPackage(path, entry);
      }
    }
  }
  visitModules('node_modules');
  for (const [name, version] of Object.entries(required)) {
    assert.equal(installed.get(`node_modules/${name}`), version, `Reviewed installed ${name} missing`);
  }
  return {
    baileys: installed.get('node_modules/baileys'),
    baileysCore: installed.get('node_modules/baileys-core'),
    libsignal: installed.get('node_modules/libsignal'),
    protococktail: installed.get('node_modules/protococktail'),
    ws: [...installed]
      .filter(([path]) => (lock.packages[path].name ?? moduleName(path)) === 'ws')
      .map(([, version]) => version)
      .sort(),
    baileysVoip: installed.get('node_modules/baileys-voip') ?? null,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(checkBaileysRuntimeVersions()));
}

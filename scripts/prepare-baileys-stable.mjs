import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { STABLE } from './patch-baileys-versioned.mjs';

export function verifyStableLock(manifest, lock) {
  if (manifest.dependencies?.baileys !== STABLE || lock.packages?.['']?.dependencies?.baileys !== STABLE) {
    throw new Error('Candidate manifest and lock must pin the exact stable version');
  }
  const packages = lock.packages;
  const resolved = packages['node_modules/baileys'];
  if (resolved?.version !== STABLE) throw new Error('Candidate lock resolves a different Baileys version');
  const result = {};
  const validateRegistryEntry = (entry, name) => {
    if (!entry || !/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(entry.integrity ?? '') ||
      typeof entry.resolved !== 'string' || new URL(entry.resolved).origin !== 'https://registry.npmjs.org') {
      throw new Error('Missing npm registry integrity for ' + name);
    }
    return entry.version;
  };
  result.baileys = validateRegistryEntry(resolved, 'baileys');
  for (const name of ['libsignal', 'baileys-core', 'protococktail']) {
    const dependency = packages['node_modules/baileys/node_modules/' + name] ?? packages['node_modules/' + name];
    if (!resolved.dependencies?.[name]) throw new Error('Published Baileys does not declare expected dependency: ' + name);
    result[name] = validateRegistryEntry(dependency, name);
  }
  if (!/^7\./.test(result.libsignal)) throw new Error('Stable Baileys must resolve libsignal 7.x');
  for (const [path, entry] of Object.entries(packages)) {
    if (/(^|\/)node_modules\/libsignal$/.test(path) && !/^7\./.test(entry.version ?? '')) {
      throw new Error('Unexpected legacy libsignal remains in candidate lock: ' + path);
    }
  }
  return result;
}

export async function prepareStableLock(root = process.cwd()) {
  const files = ['package.json', 'package-lock.json'];
  const original = await Promise.all(files.map(file => readFile(join(root, file), 'utf8')));
  const current = JSON.parse(original[0]);
  if (current.dependencies?.baileys !== '7.0.0-rc14') throw new Error('Expected unmodified RC14 dependency pin');
  if (current.scripts?.postinstall !== 'node scripts/patch-baileys-versioned.mjs') {
    throw new Error('Versioned install guard must be configured first');
  }
  const temp = await mkdtemp(join(tmpdir(), 'evolution-baileys-lock-'));
  try {
    await Promise.all(files.map((file, i) => writeFile(join(temp, file), original[i])));
    const install = spawnSync('npm', ['install', '--package-lock-only', '--ignore-scripts', '--save-exact', '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org/', 'baileys@' + STABLE], { cwd: temp, stdio: 'inherit' });
    if (install.error) throw install.error;
    if (install.status !== 0) throw new Error('Registry resolution failed; original repository files untouched');
    const next = await Promise.all(files.map(file => readFile(join(temp, file), 'utf8')));
    const versions = verifyStableLock(JSON.parse(next[0]), JSON.parse(next[1]));
    for (let i = 0; i < files.length; i++) {
      if (await readFile(join(root, files[i]), 'utf8') !== original[i]) throw new Error('Repository files changed during candidate preparation');
    }
    try {
      for (let i = 0; i < files.length; i++) await writeFile(join(root, files[i]), next[i]);
    } catch (error) {
      for (let i = 0; i < files.length; i++) await writeFile(join(root, files[i]), original[i]);
      throw error;
    }
    console.log('Candidate dependency versions:', versions);
    console.log('Inspect and commit both generated files together, then npm ci in the isolated candidate environment.');
    return versions;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.argv.includes('--prepare-candidate')) throw new Error('Use --prepare-candidate only on the dedicated candidate branch');
  await prepareStableLock();
}

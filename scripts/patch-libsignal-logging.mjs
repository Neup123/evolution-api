import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Exact official npm libsignal 7.0.1 and 7.1.0 emitted files. Both versions use
// dual ESM/CJS dist (neither has src/session_record.js). Keep the fixed lifecycle
// diagnostics but do not pass addresses, error objects, or session material.
const reviewed = {
  "7.0.1": {
    "esm": {
      "before": "1aaeb2cec6c213de60ba84cced90991f7df9b1c89a0f5bacbec4596719fa3205",
      "after": "8fea5d83374f67676625024c3b0a94027047aac2451b232f3eae7394f8508620"
    },
    "cjs": {
      "before": "b3f48596c08780adf7ed8849b4518da9ad4065eac8cf4f044073e07ce96e3a48",
      "after": "826439888a90452b967b4e72b3256616ec913de14dc2b427e9167e58ad77a629"
    },
    "stems": [
      "address",
      "bytes",
      "crypto",
      "curve",
      "errors",
      "group",
      "index",
      "keys",
      "legacy-session",
      "legacy-session-codec",
      "lock",
      "prekey-header",
      "session",
      "session-format",
      "store"
    ]
  },
  "7.1.0": {
    "esm": {
      "before": "02938066197e82493363d6aa2e6e0cce16b0c91df494e88d960349eea33d1c82",
      "after": "11a02d08f3c583a6164e5d9cc22a8324eca0a6fffa9899122b63ce1db77b1f12"
    },
    "cjs": {
      "before": "55b34e68e481ce78fe1680565b4830c4436907dd7de5b6dbf08963e12ee6f36c",
      "after": "2ac51740cbb123b09c89b51b79bc286b20750e293d565fb14384fc074cbec754"
    },
    "stems": [
      "address",
      "bytes",
      "crypto",
      "curve",
      "errors",
      "group",
      "index",
      "keys",
      "legacy-session",
      "legacy-session-codec",
      "lock",
      "prekey-header",
      "session",
      "session-bundle",
      "session-format",
      "session-ratchet",
      "session-step",
      "store"
    ]
  }
};

const sha256 = (source) => createHash('sha256').update(source).digest('hex');

export function patchLibsignalSession(source, version, format) {
  const expected = reviewed[version]?.[format];
  if (!expected || !['esm', 'cjs'].includes(format)) throw new Error('Review libsignal logging patch for ' + version);
  const digest = sha256(source);
  if (digest === expected.after) return source;
  if (digest !== expected.before) throw new Error('Unexpected libsignal ' + version + ' ' + format + ' session artifact');
  const address = format === 'esm' ? 'addressToString(address)' : '(0, address_js_1.addressToString)(address)';
  const last = version === '7.0.1'
    ? 'stored session is unreadable, rebuilding from the prekey message'
    : 'stored session is unreadable, building a new one in its place';
  const replacements = [
    ["options.logger?.warn({ address: id, err: error }, 'stored session is unreadable, treating it as absent');",
      "options.logger?.warn({}, 'stored session is unreadable, treating it as absent');"],
    ["options.logger?.warn({ address: id, err: failure }, 'stored session is unreadable, treating it as absent');",
      "options.logger?.warn({}, 'stored session is unreadable, treating it as absent');"],
    ["options.logger?.info?.({ address: id }, 'identity key changed, session will be re-established');",
      "options.logger?.info?.({}, 'identity key changed, session will be re-established');"],
    [`options.logger?.warn({ address: ${address} }, '${last}');`,
      `options.logger?.warn({}, '${last}');`],
  ];
  let next = source;
  for (const [before, after] of replacements) {
    if (next.split(before).length !== 2) throw new Error('Unexpected libsignal lifecycle log anchor');
    next = next.replace(before, after);
  }
  if (sha256(next) !== expected.after) throw new Error('Unexpected libsignal patched artifact');
  return next;
}

export async function installLibsignalLoggingPatch(root = process.cwd()) {
  root = resolve(root);
  const baileysRequire = createRequire(join(root, 'node_modules/baileys/package.json'));
  // Patch the actual dependency resolution of Baileys, including a nested
  // installation. Missing or unsupported runtime files must fail installation.
  const packages = new Set([baileysRequire.resolve('libsignal/package.json')]);
  try {
    packages.add(createRequire(join(root, 'package.json')).resolve('libsignal/package.json'));
  } catch (error) {
    if (error?.code !== 'MODULE_NOT_FOUND') throw error;
  }
  const changes = [];
  for (const packagePath of packages) {
    const pkg = JSON.parse(await readFile(packagePath, 'utf8'));
    const expected = reviewed[pkg.version];
    if (!expected) throw new Error('Review libsignal logging patch for ' + pkg.version);
    if (pkg.main !== './dist/cjs/index.js' ||
      pkg.exports?.['.']?.import?.default !== './dist/esm/index.js' ||
      pkg.exports?.['.']?.require?.default !== './dist/cjs/index.js')
      throw new Error('Unexpected libsignal runtime entry points');
    for (const format of ['esm', 'cjs']) {
      const dir = join(dirname(packagePath), 'dist', format);
      const stems = (await readdir(dir)).filter(name => name.endsWith('.js')).map(name => name.slice(0, -3)).sort();
      if (JSON.stringify(stems) !== JSON.stringify(expected.stems))
        throw new Error('Unexpected libsignal emitted ' + format + ' runtime layout');
      for (const stem of stems) {
        const path = join(dir, stem + '.js');
        const old = await readFile(path, 'utf8');
        if (stem === 'session') {
          const next = patchLibsignalSession(old, pkg.version, format);
          if (next !== old) changes.push({ path, next });
        } else if (/\b(?:console\s*[.\[]|logger\s*(?:\?\.|\.)|process\.(?:stdout|stderr)|debuglog\s*\()/.test(old)) {
          throw new Error('Unexpected libsignal runtime logging site: ' + format + '/' + stem);
        }
      }
    }
  }
  // Validate both emitted formats and any actual nested installation before
  // touching either file. Never silently skip an unknown dependency layout.
  for (const { path, next } of changes) await writeFile(path, next);
  if (changes.length) console.log('Patched reviewed libsignal lifecycle diagnostics without sensitive data');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await installLibsignalLoggingPatch();

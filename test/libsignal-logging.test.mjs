import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { installLibsignalLoggingPatch, patchLibsignalSession } from '../scripts/patch-libsignal-logging.mjs';

test('reviewed libsignal ESM and CJS lifecycle logs never contain session or raw error data', async () => {
  await installLibsignalLoggingPatch();
  await installLibsignalLoggingPatch();
  const actual = createRequire(resolve('node_modules/baileys/package.json')).resolve('libsignal/package.json');
  const pkg = JSON.parse(await readFile(actual, 'utf8'));
  assert.ok(['7.0.1', '7.1.0'].includes(pkg.version));
  for (const format of ['esm', 'cjs']) {
    const source = await readFile(join(dirname(actual), 'dist', format, 'session.js'), 'utf8');
    assert.equal(patchLibsignalSession(source, pkg.version, format), source);
    assert.doesNotMatch(source, /logger\?\.(?:warn|info\?\.)\s*\(\{\s*(?:address|err|session)/);
    assert.equal(source.split("options.logger?.warn({}, 'stored session is unreadable, treating it as absent');").length, 3);
    const address = format === 'esm' ? 'addressToString(address)' : '(0, address_js_1.addressToString)(address)';
    const last = pkg.version === '7.0.1'
      ? 'stored session is unreadable, rebuilding from the prekey message'
      : 'stored session is unreadable, building a new one in its place';
    const original = source
      .replace("options.logger?.warn({}, 'stored session is unreadable, treating it as absent');",
        "options.logger?.warn({ address: id, err: error }, 'stored session is unreadable, treating it as absent');")
      .replace("options.logger?.warn({}, 'stored session is unreadable, treating it as absent');",
        "options.logger?.warn({ address: id, err: failure }, 'stored session is unreadable, treating it as absent');")
      .replace("options.logger?.info?.({}, 'identity key changed, session will be re-established');",
        "options.logger?.info?.({ address: id }, 'identity key changed, session will be re-established');")
      .replace(`options.logger?.warn({}, '${last}');`, `options.logger?.warn({ address: ${address} }, '${last}');`);
    assert.equal(patchLibsignalSession(original, pkg.version, format), source);
    assert.throws(() => patchLibsignalSession(source + '\n// unexpected drift', pkg.version, format), /artifact/);
    assert.throws(() => patchLibsignalSession(source, 'unreviewed', format), /Review libsignal/);
  }
});

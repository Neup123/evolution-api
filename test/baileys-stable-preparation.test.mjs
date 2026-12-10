import assert from 'node:assert/strict';
import test from 'node:test';
import { patchStablePairing, STABLE } from '../scripts/patch-baileys-versioned.mjs';
import { verifyStableLock } from '../scripts/prepare-baileys-stable.mjs';

const nativeReceive = [
  "buildAckStanza(node, errorCode, authState.creds.me?.id);",
  "['status', handleStatus]",
  "ws.on('CB:status', handler);",
  "const linkCodeCompanionReg = getBinaryNodeChild(node, 'link_code_companion_reg');",
  "const ref = toRequiredBuffer(getBinaryNodeChildBuffer(linkCodeCompanionReg, 'link_code_pairing_ref'));",
].join('\n');
const nativeSocket = "ws.on('CB:notification,type:companion_reg_refresh', node => getBinaryNodeChild(node, 'pair-device-rotate-qr'));";

test('stable patch only adds the missing guard and is idempotent', () => {
  const patched = patchStablePairing(nativeReceive, nativeSocket);
  assert.match(patched, /if \(!linkCodeCompanionReg \|\| !getBinaryNodeChildBuffer\(linkCodeCompanionReg, 'primary_identity_pub'\)/);
  assert.match(patched, /'link_code_pairing_wrapped_primary_ephemeral_pub'\)\) \{ break; \}/);
  assert.equal(patchStablePairing(patched, nativeSocket), patched);
});

test('missing native fixes or unexpected artifact fail closed', () => {
  assert.throws(() => patchStablePairing(nativeReceive.replace("['status', handleStatus]", ''), nativeSocket), /native receive guard/);
  assert.throws(() => patchStablePairing(nativeReceive, ''), /native pairing guard/);
  assert.throws(() => patchStablePairing(nativeReceive.replace('const ref =', 'const different ='), nativeSocket), /Unexpected stable pairing branch/);
});

function lockFixture() {
  const entry = version => ({ version, integrity: 'sha512-AAAA', resolved: 'https://registry.npmjs.org/example/-/example.tgz' });
  return {
    manifest: { dependencies: { baileys: STABLE } },
    lock: { packages: {
      '': { dependencies: { baileys: STABLE } },
      'node_modules/baileys': { ...entry(STABLE), dependencies: { libsignal: '^7.0.1', 'baileys-core': '^0.6.1', protococktail: '^2.0.0' } },
      'node_modules/libsignal': entry('7.0.1'),
      'node_modules/baileys-core': entry('0.6.1'),
      'node_modules/protococktail': entry('2.1029496320.0'),
    } },
  };
}

test('lock verification requires exact stable pin and actual registry entries', () => {
  const { manifest, lock } = lockFixture();
  assert.deepEqual(verifyStableLock(manifest, lock), { baileys: STABLE, libsignal: '7.0.1', 'baileys-core': '0.6.1', protococktail: '2.1029496320.0' });
  assert.throws(() => verifyStableLock({ dependencies: { baileys: '^7.2.0' } }, lock), /exact stable version/);
  delete lock.packages['node_modules/protococktail'].integrity;
  assert.throws(() => verifyStableLock(manifest, lock), /registry integrity/);
});

test('unexpected source or legacy libsignal blocks candidate', () => {
  const { manifest, lock } = lockFixture();
  lock.packages['node_modules/baileys'].resolved = 'https://example.invalid/baileys.tgz';
  assert.throws(() => verifyStableLock(manifest, lock), /registry integrity/);
  const legacy = lockFixture();
  legacy.lock.packages['node_modules/old/node_modules/libsignal'] = { version: '6.0.0' };
  assert.throws(() => verifyStableLock(legacy.manifest, legacy.lock), /legacy libsignal/);
});

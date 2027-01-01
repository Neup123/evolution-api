// #196: a small local compatibility smoke on the exact reviewed security lock.
// It never connects a socket/provider and never encodes malformed bytes.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const exact = {
  baileys: ['7.4.0', 'sha512-uMGGU6ongyCeVHTOy6qL+al0F8gvNU5ZpuKrjjbX6rAWegyJBn7a1Y8RsIPy4r9QPRc5+BMXVik4/ruULGCQtw=='],
  protococktail: ['3.1060740457.2', 'sha512-29RnBM8zuoAca5MkdvM/66EinDiCko0/ltMZr/C4Uh3dCoN5rJxPkLqKLa+7BwCIAgF5bQPsRydWR+1QBMfmEA=='],
  ws: ['8.23.4', 'sha512-fCvBW950sCPQdxt9hnxMvBNfEuoVX+yoX47AfFV1lrNkH2UVa51ek9M44MbNYqJ8yL6akB3JNdzSYGjeDv3DMw=='],
};

function checkPackage(path, name) {
  const pkg = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(pkg.name, name);
  assert.equal(pkg.version, exact[name][0]);
}

test('7.4 security core locks and harmless JSON decoding', async () => {
  const lock = JSON.parse(readFileSync(resolve(root, 'package-lock.json'), 'utf8'));
  const seen = new Set();
  for (const [path, entry] of Object.entries(lock.packages)) {
    const name = path.split('/node_modules/').at(-1).replace(/^node_modules\//, '');
    if (!Object.hasOwn(exact, name)) continue;
    assert.equal(entry.version, exact[name][0], 'unexpected locked security dependency: ' + path);
    assert.equal(entry.integrity, exact[name][1], 'unexpected locked integrity: ' + path);
    seen.add(name);
    // Optional packages may be omitted by npm. Anything actually installed
    // must nevertheless resolve to the reviewed lock version.
    const pkg = resolve(root, path, 'package.json');
    if (existsSync(pkg)) checkPackage(pkg, name);
  }
  assert.deepEqual([...seen].sort(), Object.keys(exact).sort());

  const baileys = require.resolve('baileys/package.json');
  checkPackage(baileys, 'baileys');
  const nativeRequire = createRequire(baileys);
  checkPackage(nativeRequire.resolve('ws/package.json'), 'ws');
  const protoPath = nativeRequire.resolve('protococktail/package.json');
  checkPackage(protoPath, 'protococktail');
  checkPackage(require.resolve('protococktail/package.json'), 'protococktail');
  checkPackage(require.resolve('ws/package.json'), 'ws');
  for (const path of Object.keys(lock.packages).filter(p => /(?:^|\/)node_modules\/baileys-voip$/.test(p))) {
    const pkg = resolve(root, path, 'package.json');
    if (existsSync(pkg)) checkPackage(createRequire(pkg).resolve('ws/package.json'), 'ws');
  }

  // Verify the ordinary native JSON conversion boundary only after the fixed
  // lock and resolutions have been checked. All data below is tiny synthetic
  // text or deliberately invalid, non-base64 punctuation. No memory probes,
  // malformed encodes, real media, credentials, or external requests.
  const { proto } = await import('protococktail');
  assert.throws(() => proto.Message.ImageMessage.fromObject({ fileSha256: '!!!!' }), /invalid encoding/i);
  assert.throws(() => proto.Message.fromObject({ imageMessage: { jpegThumbnail: '!!!!' } }), /invalid encoding/i);
  assert.throws(() => proto.WebMessageInfo.fromObject({ message: 'not a message object' }), /object expected/i);
  const bytes = Buffer.from('hi');
  const clean = proto.Message.fromObject({ imageMessage: { jpegThumbnail: bytes.toString('base64') } });
  assert.deepEqual(Buffer.from(clean.imageMessage.jpegThumbnail), bytes);
  const roundTrip = proto.Message.decode(proto.Message.encode(clean).finish());
  assert.deepEqual(Buffer.from(roundTrip.imageMessage.jpegThumbnail), bytes);
});

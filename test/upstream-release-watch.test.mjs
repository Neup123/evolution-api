import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareVersions, inspectRegistry, marker, reviewed, reviewBody, selectReleases, stableVersion } from '../scripts/upstream-release-watch.mjs';

const release = (tag_name, fields = {}) => ({ tag_name, draft: false, prerelease: false, ...fields });

test('stable selection excludes RCs even when GitHub marks them stable, old releases and drafts', () => {
  const versions = [release('v7.3.1'), release('v7.3.0'), release('v7.3.2-rc1'), release('7.4.0', { draft: true }), release('7.5.0', { prerelease: true }), release('v7.2.0'), release('v7.0.0-rc14')];
  assert.deepEqual(selectReleases(versions, 'baileys', '7.2.0', []).map(r => r.tag_name), ['v7.3.0', 'v7.3.1']);
  assert.equal(stableVersion('7.0.0-rc14'), null);
  assert.equal(stableVersion('7.3.0;rm'), null);
  assert.equal(compareVersions('2.1057788672.0', '2.1029496320.0'), 1);
  assert.equal(compareVersions('3.1.0', '2.1057788672.0'), 1);
});

test('deduplication is exact, upstream-specific, and includes closed reviews', () => {
  const issues = [
    { state: 'closed', body: marker('baileys', 'v7.3.0') },
    { state: 'closed', title: 'Upstream stable release 2.3.80 — review for adoption' },
    { title: 'Upstream stable release 2.3.9 — review for adoption', body: '' },
    { body: marker('baileys', 'v7.4.0'), pull_request: {} },
  ];
  assert.equal(reviewed(issues, 'baileys', '7.3.0'), true);
  assert.equal(reviewed(issues, 'evolution', '7.3.0'), false);
  assert.equal(reviewed(issues, 'evolution', '2.3.8'), false);
  assert.equal(reviewed(issues, 'evolution', 'v2.3.9'), true);
  assert.equal(reviewed(issues, 'baileys', '7.4.0'), false);
  assert.deepEqual(selectReleases([release('7.3.0'), release('7.3.1')], 'baileys', '7.2.0', issues).map(r => r.tag_name), ['7.3.1']);
});

test('registry metadata must match exact version, integrity and upstream repository', () => {
  const meta = { name: 'baileys', version: '7.3.0', repository: { url: 'git+https://github.com/WhiskeySockets/Baileys.git' }, dist: { integrity: 'sha512-fixture', tarball: 'https://registry.npmjs.org/baileys/-/baileys-7.3.0.tgz', attestations: { url: 'fixture' } }, license: 'MIT' };
  const expected = inspectRegistry(meta, 'baileys', 'v7.3.0', 'WhiskeySockets/Baileys');
  assert.equal(expected.attestations, true);
  assert.equal(expected.version, '7.3.0');
  assert.throws(() => inspectRegistry({ ...meta, version: '7.2.0' }, 'baileys', '7.3.0', 'WhiskeySockets/Baileys'), /publication/);
  assert.throws(() => inspectRegistry({ ...meta, repository: { url: 'https://github.com/other/baileys' } }, 'baileys', '7.3.0', 'WhiskeySockets/Baileys'), /repository/);
  assert.throws(() => inspectRegistry({ ...meta, dist: {} }, 'baileys', '7.3.0', 'WhiskeySockets/Baileys'), /publication/);
});

test('review reports license and activation signals and never asserts a clean scan from absent evidence', () => {
  const body = reviewBody({ key: 'evolution', tag: '2.4.0', release: { body: 'New license activation flow' }, pinned: '5.5.7', changedFiles: ['LICENSE', 'src/auth/activation.service.ts', 'src/ordinary.ts'] });
  assert.match(body, /upstream-review:evolution:2.4.0/);
  assert.match(body, /LICENSE, src\/auth\/activation.service.ts/);
  assert.match(body, /keyword signal: present/);
  assert.match(body, /no automatic adoption/);
  const unavailable = reviewBody({ key: 'baileys', tag: '7.3.0', compareError: 'GitHub compare failed' });
  assert.match(unavailable, /Source diff: unavailable/);
  assert.match(unavailable, /not a guarantee/);
});

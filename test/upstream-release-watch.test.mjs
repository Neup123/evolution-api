import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareVersions, inspectRegistry, marker, reviewed, reviewBody, selectReleases, stableVersion, main, publicGitHubRead } from '../scripts/upstream-release-watch.mjs';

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

test('public dry-run API paginates without auth and fails closed on upstream errors', async () => {
  const pages = [];
  const values = await publicGitHubRead('repos/example/repo/issues?per_page=100', {
    paginate: true,
    fetchImpl: async (url, opts) => {
      assert.equal(url.origin, 'https://api.github.com');
      assert.equal(opts.headers.Authorization, undefined);
      assert.equal(opts.redirect, 'error');
      const page = Number(url.searchParams.get('page'));
      pages.push(page);
      return new Response(JSON.stringify([{ id: page }]), { headers: page === 1 ? { link: '<https://api.github.com/example>; rel="next"' } : {} });
    },
  });
  assert.deepEqual(pages, [1, 2]);
  assert.deepEqual(values, [{ id: 1 }, { id: 2 }]);
  await assert.rejects(publicGitHubRead('repos/example/repo/issues', { fetchImpl: async () => new Response('', { status: 403 }) }), /HTTP 403/);
  await assert.rejects(publicGitHubRead('https://example.invalid/repos/a/b'), /Invalid public GitHub endpoint/);
});

function registryFixture(name, version, repo = 'WhiskeySockets/Baileys') {
  return { name, version, repository: { url: 'https://github.com/' + repo }, dist: { integrity: 'sha512-fixture', tarball: 'https://registry.npmjs.org/fixture.tgz' } };
}
test('dry-run handles simultaneous release candidates, no change, and closed duplicate', async () => {
  const lines = [];
  const issues = [{ state: 'closed', body: marker('baileys', '7.3.0') }];
  const read = async endpoint => {
    if (endpoint.includes('/issues?')) return issues.slice();
    if (endpoint.includes('/compare/')) return { files: [{ filename: 'LICENSE' }] };
    if (endpoint.includes('evolution-api/releases')) return [release('2.3.8'), release('2.4.0')];
    if (endpoint.includes('Baileys/releases')) return [release('7.2.0'), release('7.3.0'), release('7.4.0'), release('8.0.0-rc.1')];
    throw new Error('Unexpected request');
  };
  await main({ dryRun: true, repo: 'example/repo', readGitHub: read, readRegistry: async (name, version) => registryFixture(name, name === 'protococktail' ? '3.0.0' : version), report: x => lines.push(x) });
  assert.deepEqual(lines, [
    'DRY RUN: Upstream stable evolution 2.4.0 - review for adoption',
    'DRY RUN: Upstream stable baileys 7.4.0 - review for adoption',
    'DRY RUN: Upstream stable protococktail 3.0.0 - review for adoption',
    'Upstream release review complete',
  ]);
  const unchanged = [];
  await main({ dryRun: true, repo: 'example/repo', readGitHub: async endpoint => endpoint.includes('/issues?') ? [] : endpoint.includes('evolution-api') ? [release('2.3.8')] : [release('7.2.0')], readRegistry: async () => registryFixture('protococktail', '2.1029496320.0'), report: x => unchanged.push(x) });
  assert.deepEqual(unchanged, ['Upstream release review complete']);
});

test('dry-run rejects registry failure and incomplete issue or release scans', async () => {
  await assert.rejects(main({ dryRun: true, repo: 'example/repo', readGitHub: async () => { throw new Error('GitHub unavailable'); }, report: () => {} }), /GitHub unavailable/);
  await assert.rejects(main({ dryRun: true, repo: 'example/repo', readGitHub: async endpoint => endpoint.includes('/issues?') ? [] : (() => { throw new Error('releases unavailable'); })(), readRegistry: async () => { throw new Error('registry unavailable'); }, report: () => {} }), /registry unavailable/);
});

test('reporting mode writes only new reviews, retries safely, and ignores injected upstream markers', async () => {
  const issues = [{ state: 'closed', body: marker('baileys', '7.3.0') }];
  const emitted = [];
  let labelChecks = 0;
  let rejectProtocol = true;
  const readGitHub = async endpoint => {
    if (endpoint.includes('/issues?')) return issues.slice();
    if (endpoint.includes('/compare/')) return { files: [{ filename: 'LICENSE' }] };
    if (endpoint.includes('evolution-api/releases')) return [release('2.3.8'), release('2.4.0', { body: marker('baileys', '7.4.0') })];
    if (endpoint.includes('Baileys/releases')) return [release('7.2.0'), release('7.3.0'), release('7.4.0')];
    throw new Error('Unexpected request');
  };
  const options = {
    repo: 'example/repo', readGitHub,
    readRegistry: async (name, version) => registryFixture(name, name === 'protococktail' ? '3.0.0' : version),
    ensureLabel: async target => { assert.equal(target, 'example/repo'); labelChecks++; },
    writeIssue: async ({ target, title, body }) => {
      assert.equal(target, 'example/repo');
      if (rejectProtocol && title.includes('protococktail')) throw new Error('simulated issue write failure');
      issues.push({ title, body, state: 'open' });
      emitted.push(title);
      return 'https://example.invalid/review';
    }, report: () => {},
  };
  await assert.rejects(main(options), /simulated issue write failure/);
  assert.deepEqual(emitted, [
    'Upstream stable evolution 2.4.0 - review for adoption',
    'Upstream stable baileys 7.4.0 - review for adoption',
  ]);
  rejectProtocol = false;
  await main(options);
  await main(options);
  assert.deepEqual(emitted, [
    'Upstream stable evolution 2.4.0 - review for adoption',
    'Upstream stable baileys 7.4.0 - review for adoption',
    'Upstream stable protococktail 3.0.0 - review for adoption',
  ]);
  assert.equal(labelChecks, 3);
  assert.equal(issues.length, 4);
  await main({ ...options, dryRun: true, ensureLabel: () => assert.fail('dry-run must not modify label'), writeIssue: () => assert.fail('dry-run must not create issue') });
});

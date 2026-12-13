import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Releases covered by the December 2026 upgrade review (#62-#88).
export const REVIEW_FLOORS = {
  evolution: '2.3.8',
  baileys: '7.2.0',
  protococktail: '2.1029496320.0',
};
const UPSTREAMS = [
  { key: 'evolution', repo: 'evolution-foundation/evolution-api' },
  { key: 'baileys', repo: 'WhiskeySockets/Baileys', npm: 'baileys' },
];

export function stableVersion(tag) {
  const match = /^(?:v)?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(tag ?? '');
  if (!match) return null;
  const nums = match.slice(1).map(Number);
  return nums.every(Number.isSafeInteger) ? nums : null;
}

export function compareVersions(a, b) {
  const left = stableVersion(a);
  const right = stableVersion(b);
  if (!left || !right) throw new Error('Expected stable numeric versions');
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
  return 0;
}

export function marker(key, tag) {
  return `<!-- upstream-review:${key}:${stableVersion(tag)?.join('.')} -->`;
}

export function reviewed(issues, key, tag) {
  const version = stableVersion(tag)?.join('.');
  return issues.some(issue => {
    if (issue.pull_request) return false;
    return (issue.body ?? '').trimStart().split(/\r?\n/, 1)[0].trim() === marker(key, tag) ||
      (key === 'evolution' && [version, `v${version}`].some(v => issue.title === `Upstream stable release ${v} — review for adoption`));
  });
}

export function selectReleases(releases, key, floor, issues) {
  return releases.filter(r => !r.draft && !r.prerelease && stableVersion(r.tag_name) &&
    compareVersions(r.tag_name, floor) > 0 && !reviewed(issues, key, r.tag_name))
    .sort((a, b) => compareVersions(a.tag_name, b.tag_name));
}

export function inspectRegistry(metadata, name, tag, repository) {
  const version = stableVersion(tag)?.join('.');
  if (metadata.name !== name || metadata.version !== version || !metadata.dist?.integrity || !metadata.dist?.tarball) {
    throw new Error(`Registry publication not verified for ${name}@${version}`);
  }
  const repo = typeof metadata.repository === 'string' ? metadata.repository : metadata.repository?.url ?? '';
  const expected = repository.toLowerCase();
  const actual = repo.replace(/^git\+/, '').replace(/\.git$/, '').replace(/\/$/, '').toLowerCase();
  if (![ `https://github.com/${expected}`, `git://github.com/${expected}`, `git@github.com:${expected}`, `ssh://git@github.com/${expected}` ].includes(actual)) {
    throw new Error(`Unexpected npm repository for ${name}@${version}`);
  }
  return { version, integrity: metadata.dist.integrity, attestations: Boolean(metadata.dist.attestations?.url), license: metadata.license ?? 'not declared' };
}

export function reviewBody({ key, tag, release, npm, pinned, changedFiles = [], compareError }) {
  const relevant = changedFiles.filter(path => /(^|\/)(licen[cs]e|copying|notice|trademarks?|.*activat.*|.*licen[cs].*|.*telemetr.*)(\.|\/|$)/i.test(path));
  const notes = (release?.body ?? '').slice(0, 12000);
  const signal = /licen[cs]e|activat|phone.home|telemetry/i.test(notes);
  return [
    marker(key, tag),
    `Stable upstream release ${key} ${tag}. Report only; no automatic adoption.`,
    `- Published: ${release?.published_at ?? 'npm registry metadata (date not supplied)'}`,
    `- Source: ${release?.html_url ?? 'https://www.npmjs.com/package/protococktail'}`,
    `- Current fork pin: ${pinned ?? 'not installed; compare with upgrade review #63'}`,
    npm ? `- npm publication: ${npm.version}; integrity metadata present; license: ${npm.license}; attestation metadata: ${npm.attestations ? 'present (not cryptographically verified)' : 'not found'}` : '- npm publication: not applicable (Evolution service release)',
    compareError ? `- Source diff: unavailable (${compareError}); review manually before adoption.` : `- License/activation/telemetry path signals: ${relevant.length ? relevant.join(', ') : 'no matched paths in returned diff (not a guarantee)'}`,
    `- Release-note license/activation/telemetry keyword signal: ${signal ? 'present' : 'not found (not a guarantee)'}`,
    '',
    '## Review checklist',
    '- [ ] Verify published release/source, license changes, activation and phone-home behavior. No adoption on unreviewed changes.',
    '- [ ] Compare against the current fork, including patches/, auth storage, reconnect, outbound safety, generated contracts and open issues. Identify already-present fixes.',
    '- [ ] Record new features, bug fixes, breaking changes, security impact and migration/rollback requirements.',
    '- [ ] For npm dependencies verify provenance/signatures and exact lockfile resolution in a separate isolated upgrade branch.',
    '- [ ] Decide adopt, defer or skip; file focused issues, cherry-pick only reviewed changes, never merge wholesale.',
    '',
    '## Upstream release notes (untrusted upstream text)',
    notes || 'See the linked upstream release and package changelog.',
  ].join('\n');
}

function gh(args, input) {
  return execFileSync('gh', args, { encoding: 'utf8', input, maxBuffer: 32 * 1024 * 1024, timeout: 60000 }).trim();
}
function pages(endpoint) {
  return JSON.parse(gh(['api', '--paginate', '--slurp', endpoint])).flat();
}
// Read-only public API fallback for local dry runs without a GitHub token.
export async function publicGitHubRead(endpoint, { paginate = false, fetchImpl = fetch } = {}) {
  const url = new URL(endpoint, 'https://api.github.com/');
  if (url.origin !== 'https://api.github.com' || !url.pathname.startsWith('/repos/')) throw new Error('Invalid public GitHub endpoint');
  const items = [];
  let page = 1;
  for (;;) {
    if (paginate) url.searchParams.set('page', String(page));
    const response = await fetchImpl(url, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'evolution-upstream-review-dry-run' },
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(`GitHub HTTP ${response.status} for ${url.pathname}`);
    const value = await response.json();
    if (!paginate) return value;
    if (!Array.isArray(value)) throw new Error('Expected GitHub page array');
    items.push(...value);
    if (!/;\s*rel="next"/.test(response.headers.get('link') ?? '')) return items;
    if (++page > 100) throw new Error('Public GitHub pagination limit reached');
  }
}
async function registry(name, version) {
  const response = await fetch(`https://registry.npmjs.org/${encodeURIComponent(name)}/${encodeURIComponent(version)}`, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`npm registry HTTP ${response.status} for ${name}@${version}`);
  return response.json();
}

export async function main({
  dryRun = false, repo = process.env.GITHUB_REPOSITORY, readGitHub, readRegistry = registry, report = console.log,
  ensureLabel = (target) => gh(['label', 'create', 'upstream-release', '--repo', target, '--color', '0E8A16', '--description', 'Tracking issue for an upstream stable release', '--force']),
  writeIssue = ({ target, title, body }) => gh(['issue', 'create', '--repo', target, '--title', title, '--body-file', '-', '--label', 'upstream-release'], body),
} = {}) {
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('GITHUB_REPOSITORY is required');
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
  // All states, all pages, including legacy unlabeled issues. Closed reviews
  // count as reviewed. A concurrency group prevents simultaneous creation.
  const read = readGitHub ?? (dryRun && !process.env.GH_TOKEN && !process.env.GITHUB_TOKEN
    ? publicGitHubRead
    : async (endpoint, { paginate = false } = {}) => paginate ? pages(endpoint) : JSON.parse(gh(['api', endpoint])));
  const issues = await read(`repos/${repo}/issues?state=all&per_page=100`, { paginate: true });
  if (!dryRun) await ensureLabel(repo);
  const errors = [];
  const create = async (key, tag, body) => {
    const title = `Upstream stable ${key} ${stableVersion(tag).join('.')} - review for adoption`;
    if (dryRun) report(`DRY RUN: ${title}`);
    else report(await writeIssue({ target: repo, title, body }));
    issues.push({ title, body });
  };
  for (const upstream of UPSTREAMS) {
    try {
      const releases = await read(`repos/${upstream.repo}/releases?per_page=100`, { paginate: true });
      const pinned = upstream.key === 'evolution' ? `fork ${manifest.version}; reviewed base ${REVIEW_FLOORS.evolution}` : lock.packages?.['node_modules/baileys']?.version;
      const candidates = selectReleases(releases, upstream.key, REVIEW_FLOORS[upstream.key], issues);
      for (const release of candidates) {
        try {
          const tag = release.tag_name;
          if (reviewed(issues, upstream.key, tag)) continue;
          const npm = upstream.npm ? inspectRegistry(await readRegistry(upstream.npm, stableVersion(tag).join('.')), upstream.npm, tag, upstream.repo) : undefined;
          const predecessor = releases.filter(r => !r.draft && !r.prerelease && stableVersion(r.tag_name) && compareVersions(r.tag_name, tag) < 0)
            .sort((a,b) => compareVersions(b.tag_name,a.tag_name))[0];
          let changedFiles = [];
          let compareError;
          if (predecessor) {
            try {
              const compare = await read(`repos/${upstream.repo}/compare/${encodeURIComponent(predecessor.tag_name)}...${encodeURIComponent(tag)}`);
              changedFiles = (compare.files ?? []).map(f => f.filename);
              if (!compare.files || compare.files.length >= 300) compareError = 'diff absent or potentially truncated';
            } catch { compareError = 'GitHub compare failed'; }
          } else compareError = 'no preceding stable tag';
          await create(upstream.key, tag, reviewBody({ key: upstream.key, tag, release, npm, pinned, changedFiles, compareError }));
        } catch (error) { errors.push(`${upstream.key}/${release.tag_name}: ${error.message}`); }
      }
    } catch (error) { errors.push(`${upstream.key}: ${error.message}`); }
  }
  // Protocol revisions publish independently of Baileys release tags. Watch
  // only the registry's latest stable revision, not every historical revision.
  try {
    const meta = await readRegistry('protococktail', 'latest');
    const tag = meta.version;
    if (stableVersion(tag) && compareVersions(tag, REVIEW_FLOORS.protococktail) > 0 && !reviewed(issues, 'protococktail', tag)) {
      const npm = inspectRegistry(meta, 'protococktail', tag, 'WhiskeySockets/Baileys');
      await create('protococktail', tag, reviewBody({ key: 'protococktail', tag, npm, pinned: lock.packages?.['node_modules/protococktail']?.version, compareError: 'npm protocol revision; inspect source and Baileys compatible major' }));
    }
  } catch (error) { errors.push(`protococktail: ${error.message}`); }
  if (errors.length) throw new Error(errors.join('\n'));
  report('Upstream release review complete');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main({ dryRun: process.argv.includes('--dry-run') });
}

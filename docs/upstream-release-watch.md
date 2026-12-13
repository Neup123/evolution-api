# Upstream release review watch

The existing Evolution-only GitHub workflow now checks Evolution API and Baileys stable GitHub releases daily and the latest stable protococktail npm revision. It never installs a release, changes a dependency, merges a branch or deploys anything. The December 2026 review is the initial floor (Evolution 2.3.8, Baileys 7.2.0, protococktail 2.1029496320.0); historical reviews are not re-opened. The protocol registry version may differ from the tagged monorepo's source version: compare actual published dependencies before adopting.

A candidate must be a non-draft, non-prerelease numeric version (even if GitHub incorrectly labels an RC as stable). Exact package metadata, integrity, repository and available attestation metadata are checked for npm packages; this is not cryptographic provenance verification. The issue includes release notes, pinned versions, source diff/license signals where available and a manual adoption checklist. All open and closed issues are searched via paginated API with an exact upstream/version marker; legacy Evolution titles also deduplicate. A workflow concurrency group serializes runs.

## Operation

Actions → Upstream release watch → Run workflow with dry_run enabled to report candidates without writing. Disable dry_run only to allow creation of review issues. Scheduled runs create review issues by default. A failure is visible as a failed workflow; no dependency or production state is modified. Disable the workflow to pause monitoring. Each protocol check covers only the latest registry version, not every intermediate protocol revision.

## Acceptance

`node --test test/upstream-release-watch.test.mjs` verifies version filtering, deduplication including closed issues, npm metadata and review body semantics. It does not exercise GitHub/npm network calls or live Actions permissions. Before treating this watch as operational, run the workflow manually in dry-run and reporting modes, inspect the issue and repeat to verify no duplicates. The source-diff keyword scan is advisory; it is not a licensing or activation security audit.

The reporting-mode unit fixture uses an injected writer to test failed-write retry, duplicate suppression and no automatic adoption. Only the leading exact marker can deduplicate an issue; marker-like strings in upstream notes cannot suppress another release. Eight watch tests passed on the seventh lock. A public dry-run was also exercised in an isolated container; an actual GitHub Actions workflow dispatch with repository write permissions remains a separate acceptance gate.


## Coolify execution (alternative to Actions)

Use a dedicated non-production checkout/container pinned to an exact reviewed
revision, with Node 24, Git and gh installed. No application server, production
database or WhatsApp credentials are needed. Do not mount production volumes or
expose a public domain. The following commands are the same entry points used by
the workflow:

```sh
node --test test/upstream-release-watch.test.mjs
GITHUB_REPOSITORY=Neup123/evolution-api node scripts/upstream-release-watch.mjs --dry-run
```

A Coolify manual scheduled-task execution can replace the workflow dispatch
for dry-run evidence. For an ongoing reporting task, use the same command
without `--dry-run` only after a repository-scoped GitHub credential with
contents read and issues write is securely configured as `GH_TOKEN` in the
dedicated container. For a private repository the read-only dry-run also
requires authorized access. Never copy a token into a Dockerfile, command,
repository, or log. Run a single daily task (`17 6 * * *` UTC, timeout 600s);
disable the Actions schedule if this task is enabled, so the two runners
cannot create duplicate reviews. Inspect Coolify scheduled-task execution
status and redacted logs after manual execution; disable the task to pause.
A synthetic reporting test does not prove live write permission. Do not create
a fake upstream issue simply to exercise permissions.

### Coolify manual verification

At `d7142bc2`, two manual scheduled-task executions succeeded (8/8 tests each). First run reported Baileys 7.2.1 and protococktail 3.1058448691.0; actual review issues #118/#119 were created through the authorized GitHub connector, with the same leading deduplication marker. The second manual run found no remaining candidates. No token was copied to the test container. The scheduled task was disabled and temporary resources are not an ongoing reporting service. The actual issue writer credential for a persistent Coolify task remains an operator prerequisite.

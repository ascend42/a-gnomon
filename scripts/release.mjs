#!/usr/bin/env node
/**
 * @symbol #release-publish
 *
 * `npm run release` (CI: .github/workflows/release.yml, changesets/action `publish:`). Runs `changeset publish`, but
 * only after a preflight proves that changesets will never try to publish a MANUAL-ONLY package.
 *
 * Why: `changeset publish` publishes every non-private workspace package whose local version is not on npm.
 * @a-company/gnomon is public (paradigm depends on it, exact version) but can only be published from the founder's Mac
 * through `npm run publish:gnomon` (scripts/publish-gnomon.mjs: signed, notarized zips and a release-built dist, gated
 * by scripts/gate-gnomon-publish.mjs). Its platform packages are not workspaces, so changesets never sees them.
 * So the preflight requires every manual-only package, at the version this checkout carries, to ALREADY be on npm:
 *   - then changesets skips gnomon ("already published"), and never runs its prepublishOnly gate on a CI dev dist;
 *   - and paradigm, whose exact dependency on @a-company/gnomon would otherwise not resolve for users, can never be
 *     published before gnomon and its platform packages are (the release ORDER).
 * Anything missing, or a registry answer other than found / 404, fails the release before anything is published.
 * Then (8.2.5) package-lock.json must name each published platform package at its package.json version, never as a
 * versionless placeholder (platformLockProblems; `node scripts/refresh-platform-lock.mjs --check --if-published` runs
 * the same check in CI), so paradigm is never published over a lock that crashes npm ci.
 *
 *   node scripts/release.mjs              preflight, then changeset publish (exit code is changesets')
 *   node scripts/release.mjs --check      preflight only
 *
 * Node >= 24 (release.yml runs Node 24 on ubuntu); node: built-ins only.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { shippedProblems } from './audit-shipped.mjs';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Apple silicon only in 8.0 (TD-2026-10-22-310); x64 is not published.
export const ARCHES = Object.freeze(['arm64']);

const readPkg = (root, dir) => JSON.parse(readFileSync(path.join(root, 'packages', dir, 'package.json'), 'utf8'));

/**
 * The packages only the founder publishes, in publish ORDER (platform packages first: gnomon's optionalDependencies
 * name them; then gnomon: paradigm's dependency names it). [{ name, version, dir }]
 */
export function manualOnlyPackages(root = REPO) {
  const dirs = [...ARCHES.map((a) => `gnomon-darwin-${a}`), 'gnomon'];
  return dirs.map((dir) => {
    const pj = readPkg(root, dir);
    return { name: pj.name, version: pj.version, dir: path.join('packages', dir) };
  });
}

const npmBin = () => (process.platform === 'win32' ? 'npm.cmd' : 'npm');

/**
 * Is `name@version` on the registry? true / false; throws on any answer that is neither (network, auth, registry
 * error), so callers fail closed.
 */
export function npmHasVersion(name, version) {
  const r = spawnSync(npmBin(), ['view', `${name}@${version}`, 'version', '--json'], {
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  const out = String(r.stdout ?? '').trim();
  if (r.status === 0) {
    if (out === '') return false;
    const v = JSON.parse(out);
    return Array.isArray(v) ? v.includes(version) : v === version;
  }
  const text = `${out}\n${String(r.stderr ?? '')}`;
  if (/\bE404\b/.test(text)) return false;
  throw new Error(`npm view ${name}@${version} failed (exit ${r.status ?? r.signal}): ${text.trim().split('\n').slice(-3).join(' | ')}`);
}

/** A platform package's lock key at any depth; group 2 is the package name. */
export const PLATFORM_LOCK_KEY = /(^|\/)node_modules\/(@a-company\/gnomon-darwin-[^/]+)$/;

/** The checkout's package-lock.json, parsed. */
export const readLock = (root = REPO) => JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8'));

/**
 * Every way the lock's platform-package entries are wrong for this checkout (empty = fine). A matching lock key is
 * wrong when it is a versionless placeholder (`{ "optional": true }`, which crashes every npm ci once that version is
 * on npm) or its version is not the platform package.json's; a published platform package with no lock entry is
 * wrong too. `platforms` is [{ name, version }] (default: the manual-only platform packages under `root`).
 * With `ifPublished`, a platform package whose version is NOT on npm yet is skipped (between the version bump and the
 * founder's publish the placeholder is legitimate); a registry error is a problem (fail closed). Pure given
 * `hasVersion`; `hasVersion` is asked once per platform package, and never without `ifPublished`.
 */
export function platformLockProblems({ lock, platforms, root = REPO, hasVersion = npmHasVersion, ifPublished = true } = {}) {
  const expected = platforms ?? manualOnlyPackages(root).filter((p) => p.name.startsWith('@a-company/gnomon-darwin-'));
  const byName = new Map();
  for (const [key, entry] of Object.entries(lock?.packages ?? {})) {
    const m = PLATFORM_LOCK_KEY.exec(key);
    if (!m) continue;
    if (!byName.has(m[2])) byName.set(m[2], []);
    byName.get(m[2]).push([key, entry]);
  }
  const problems = [];
  for (const name of byName.keys()) {
    if (!expected.some((p) => p.name === name)) problems.push(`package-lock.json names ${name}, which has no platform package.json in this checkout`);
  }
  for (const p of expected) {
    if (ifPublished) {
      let published;
      try {
        published = hasVersion(p.name, p.version);
      } catch (e) {
        problems.push(`${p.name}@${p.version}: cannot confirm whether it is on npm (${e instanceof Error ? e.message : String(e)})`);
        continue;
      }
      if (!published) continue;
    }
    const entries = byName.get(p.name) ?? [];
    if (entries.length === 0) problems.push(`package-lock.json has no entry for ${p.name} (${p.version} is on npm)`);
    for (const [key, entry] of entries) {
      const v = entry && typeof entry === 'object' ? entry.version : undefined;
      if (!v) problems.push(`package-lock.json ${key} is a versionless placeholder; ${p.name}@${p.version} is on npm, so npm ci crashes ("Invalid Version:")`);
      else if (v !== p.version) problems.push(`package-lock.json ${key} is ${v}, not ${p.version} (the platform package.json)`);
    }
  }
  if (problems.length) problems.push('repair: node scripts/refresh-platform-lock.mjs, then commit package-lock.json to main');
  return problems;
}

/**
 * Every reason the CI release must not run (empty = changesets will skip all manual-only packages, and the lock's
 * platform entries match the published platform packages). `lock` defaults to `root`'s package-lock.json.
 */
export function releasePreflightProblems({ root = REPO, hasVersion = npmHasVersion, lock } = {}) {
  const problems = [];
  for (const p of manualOnlyPackages(root)) {
    let found;
    try {
      found = hasVersion(p.name, p.version);
    } catch (e) {
      problems.push(`${p.name}@${p.version}: cannot confirm it is on npm (${e instanceof Error ? e.message : String(e)})`);
      continue;
    }
    if (!found) problems.push(`${p.name}@${p.version} is not on npm`);
  }
  // Only once the packages are on npm: a missing package is the problem to fix first, and the lock check would just
  // repeat the registry question for it.
  if (problems.length === 0) {
    let parsed = lock;
    try {
      parsed ??= readLock(root);
    } catch (e) {
      problems.push(`cannot read package-lock.json (${e instanceof Error ? e.message : String(e)})`);
    }
    if (parsed) problems.push(...platformLockProblems({ lock: parsed, root, hasVersion }));
  }
  return problems;
}

/**
 * The release: preflight, then `changeset publish`. `run(cmd, args)` returns an exit code (injected in tests).
 * Returns the process exit code.
 */
export function runRelease({ root = REPO, hasVersion = npmHasVersion, lock, run, checkOnly = false, write = (s) => process.stderr.write(s), auditShipped = () => shippedProblems({ root, modes: ['root', 'dist', 'installed'] }) } = {}) {
  const problems = releasePreflightProblems({ root, hasVersion, lock });
  if (problems.length) {
    const lockOnly = problems.every((p) => /package-lock\.json|^repair:/.test(p));
    write(
      'release: refused, nothing published.\n' +
        problems.map((p) => `  - ${p}\n`).join('') +
        (lockOnly
          ? 'The lock must name the published platform package before paradigm ships (every npm ci reads it).\n'
          : 'Gnomon and its platform packages are published only from the founder\'s Mac, BEFORE paradigm (paradigm depends on\n' +
            'the exact @a-company/gnomon version). Run `npm run publish:gnomon` there (it gates, then publishes the platform\n' +
            'packages, then gnomon), then re-run this release.\n'),
    );
    return 1;
  }
  write('release: preflight ok (gnomon and its platform packages are on npm, the lock names them; changesets will skip them)\n');
  if (checkOnly) return 0;
  // #audit-shipped (after the build, so dist is what ships): the root lock audits 0, dist inlines no third-party package
  // that should be external, and a fresh install of the packed tarballs audits 0 with clean installed dists. The GUI
  // bundle check (--gui) runs in gate-gnomon-publish.mjs: gnomon, which carries it, is published there, first.
  const shipped = auditShipped();
  if (shipped.length) {
    write(`release: refused, nothing published: what paradigm ships is not clean (scripts/audit-shipped.mjs).\n${shipped.map((p) => `  - ${p}\n`).join('')}`);
    return 1;
  }
  write('release: audit-shipped ok (0 vulnerabilities in the lock and a fresh install; nothing third-party inlined)\n');
  return run(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['changeset', 'publish']);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const run = (cmd, args) => {
    const r = spawnSync(cmd, args, { cwd: REPO, stdio: 'inherit', shell: process.platform === 'win32' });
    return r.status ?? 1;
  };
  process.exitCode = runRelease({ run, checkOnly: process.argv.includes('--check') });
}

/**
 * @symbol #release-publish
 *
 * The release helpers Gnomon's own scripts share (a library: nothing runs when this file is executed). In a-paradigm
 * this file was `npm run release` (the changesets preflight and publish for paradigm); in a-gnomon only the parts the
 * Gnomon scripts use are left:
 *   - manualOnlyPackages: the packages only the founder publishes, in publish order (scripts/publish-gnomon.mjs);
 *   - npmHasVersion: is name@version on the registry, failing closed on a registry error;
 *   - npmIntegrity: name@version's dist.integrity on the registry (throws on a registry error);
 *   - readLock, PLATFORM_LOCK_KEY, platformLockProblems: the platform-package lock check
 *     (scripts/refresh-platform-lock.mjs --check --if-published, scripts/publish-gnomon.mjs's lock step).
 *
 * Node >= 24; node: built-ins only.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Apple silicon only in 8.0 (TD-2026-10-22-310); x64 is not published.
export const ARCHES = Object.freeze(['arm64']);

const readPkg = (root, dir) => JSON.parse(readFileSync(path.join(root, 'packages', dir, 'package.json'), 'utf8'));

/**
 * The packages only the founder publishes, in publish ORDER (platform packages first: gnomon's optionalDependencies
 * name them; then gnomon). [{ name, version, dir }]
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
 * error), so callers fail closed. `--prefer-online`: npm caches packuments for minutes, and a version published (or
 * approved) a moment ago must not read as missing because of a cached answer from before.
 */
export function npmHasVersion(name, version) {
  const r = spawnSync(npmBin(), ['view', `${name}@${version}`, 'version', '--json', '--prefer-online'], {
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

/**
 * name@version's `dist.integrity` on the registry (an SRI string). Throws on a registry error or an answer that is not
 * a sha512 SRI string, so callers fail closed. `--prefer-online` for the same reason as npmHasVersion.
 */
export function npmIntegrity(name, version) {
  const r = spawnSync(npmBin(), ['view', `${name}@${version}`, 'dist.integrity', '--json', '--prefer-online'], {
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  const out = String(r.stdout ?? '').trim();
  if (r.status !== 0) throw new Error(`npm view ${name}@${version} dist.integrity failed (exit ${r.status ?? r.signal}): ${`${out}\n${String(r.stderr ?? '')}`.trim().split('\n').slice(-3).join(' | ')}`);
  const v = out === '' ? '' : JSON.parse(out);
  const integrity = Array.isArray(v) ? v[v.length - 1] : v;
  if (typeof integrity !== 'string' || !/^sha512-/.test(integrity)) throw new Error(`npm view ${name}@${version} dist.integrity answered ${JSON.stringify(v)}, not a sha512 SRI string`);
  return integrity;
}

/** A platform package's lock key at any depth; group 2 is the package name. */
export const PLATFORM_LOCK_KEY = /(^|\/)node_modules\/(@a-company\/gnomon-darwin-[^/]+)$/;

/** The registry tarball of a scoped package at `version`: ${registry}@a-company/gnomon-darwin-arm64/-/gnomon-darwin-arm64-<version>.tgz. */
const platformTarballUrl = (name, version) => `https://registry.npmjs.org/${name}/-/${name.split('/').pop()}-${version}.tgz`;

/** The checkout's package-lock.json, parsed. */
export const readLock = (root = REPO) => JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8'));

/**
 * Every way the lock's platform-package entries are wrong for this checkout (empty = fine). A matching lock key is
 * wrong when it is a versionless placeholder (`{ "optional": true }`, which crashes every npm ci once that version is
 * on npm), its version is not the platform package.json's, its `integrity` is not a sha512 SRI string, or its
 * `resolved` is not exactly https://registry.npmjs.org/<name>/-/<basename>-<version>.tgz (Aegis F2.3: a version alone
 * would pass an entry resolved elsewhere; the re-review: a prefix would pass another tarball of the package); a published platform package with no lock entry is wrong too. `integrityOf(name,
 * version)` (optional; npmIntegrity in publish-gnomon's lock-check and the CLI check) is the registry's dist.integrity:
 * an entry whose integrity differs is wrong, and an error asking is a problem (fail closed). `platforms` is [{ name, version }] (default: the manual-only platform packages under `root`).
 * With `ifPublished`, a platform package whose version is NOT on npm yet is skipped (between the version bump and the
 * founder's publish the placeholder is legitimate); a registry error is a problem (fail closed). Pure given
 * `hasVersion`; `hasVersion` is asked once per platform package, and never without `ifPublished`.
 */
export function platformLockProblems({ lock, platforms, root = REPO, hasVersion = npmHasVersion, ifPublished = true, integrityOf } = {}) {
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
      if (!v) {
        problems.push(`package-lock.json ${key} is a versionless placeholder; ${p.name}@${p.version} is on npm, so npm ci crashes ("Invalid Version:")`);
        continue;
      }
      if (v !== p.version) {
        problems.push(`package-lock.json ${key} is ${v}, not ${p.version} (the platform package.json)`);
        continue;
      }
      // pinned exactly (Aegis re-review): a prefix would pass another tarball under the package's folder
      const want = platformTarballUrl(p.name, p.version);
      if (entry.resolved !== want) problems.push(`package-lock.json ${key} resolved is ${entry.resolved ?? '(missing)'}, not ${want}`);
      if (typeof entry.integrity !== 'string' || !/^sha512-/.test(entry.integrity)) {
        problems.push(`package-lock.json ${key} integrity is ${entry.integrity ?? '(missing)'}, not a sha512 SRI string`);
        continue;
      }
      if (integrityOf) {
        let published;
        try {
          published = integrityOf(p.name, p.version);
        } catch (e) {
          problems.push(`${p.name}@${p.version}: cannot read its dist.integrity on npm (${e instanceof Error ? e.message : String(e)})`);
          continue;
        }
        if (published !== entry.integrity) problems.push(`package-lock.json ${key} integrity ${entry.integrity} is not the registry's dist.integrity ${published}`);
      }
    }
  }
  if (problems.length) problems.push('repair: node scripts/refresh-platform-lock.mjs, then commit package-lock.json to main');
  return problems;
}

#!/usr/bin/env node
/**
 * @symbol #publish-gnomon
 *
 * `npm run publish:gnomon`: the founder's release flow, on their Mac, in the one order that installs for users.
 *   1. gate      scripts/gate-gnomon-publish.mjs (lockstep, signed + notarized + stapled zips, release-built dist
 *                pinning them). Refused = nothing published.
 *   2. platform  @a-company/gnomon-darwin-arm64 (gnomon's optionalDependencies name it; Apple silicon only in
 *                8.0, TD-2026-10-22-310: x64 is not published).
 *   3. gnomon    @a-company/gnomon (paradigm's exact dependency names it; its prepublishOnly re-runs the gate).
 *   4. verify    each of the two is visible on npm at this version.
 *   4b. lock     scripts/refresh-platform-lock.mjs: re-resolve the platform package's versionless lock placeholder now it
 *                is on npm (it breaks every npm ci otherwise).
 *   4c. lock-committed  (8.2.5) the repaired lock must already be on main: if package-lock.json differs from HEAD
 *                (`git diff --quiet HEAD -- package-lock.json`), or from origin/main after `git fetch origin main`, stop
 *                with exit 2 and the commit instruction; step 5 does not run. Commit it to main and re-run (idempotent:
 *                everything already on npm is skipped and the lock step is a no-op).
 *   5. paradigm  only with --release: `npm run release` (scripts/release.mjs: its preflight re-checks step 4, then
 *                changeset publish). Without it, CI's release job publishes paradigm once the release PR merges, and
 *                refuses until steps 2-3 are on npm.
 * A package already on npm at this version is skipped, so a run interrupted after step 2 can simply be re-run.
 *
 *   node scripts/publish-gnomon.mjs [--release] [--dry-run]
 *   node scripts/publish-gnomon.mjs --help | -h    print this and exit 0 (nothing runs)
 * Any other argument is refused with exit 2 and this usage before the gate runs, so a typo cannot publish.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { manualOnlyPackages, npmHasVersion, REPO } from './release.mjs';

/**
 * The ordered steps: [{ kind: 'gate' | 'publish' | 'skip' | 'verify' | 'lock' | 'lock-committed' | 'release', name?,
 * version?, cmd?, args? }].
 * Pure given `hasVersion`.
 */
export function publishPlan({ root = REPO, hasVersion = npmHasVersion, release = false } = {}) {
  const steps = [{ kind: 'gate', cmd: process.execPath, args: ['scripts/gate-gnomon-publish.mjs'] }];
  const pkgs = manualOnlyPackages(root);
  for (const p of pkgs) {
    if (hasVersion(p.name, p.version)) {
      steps.push({ kind: 'skip', name: p.name, version: p.version });
      continue;
    }
    const args = p.name === '@a-company/gnomon' ? ['publish', '--workspace=@a-company/gnomon'] : ['publish', `./${p.dir}`, '--access', 'public'];
    steps.push({ kind: 'publish', name: p.name, version: p.version, cmd: 'npm', args });
  }
  for (const p of pkgs) steps.push({ kind: 'verify', name: p.name, version: p.version });
  // Now the platform package is on npm, the lock's versionless placeholder for it would break every npm ci.
  steps.push({ kind: 'lock', cmd: process.execPath, args: ['scripts/refresh-platform-lock.mjs'] });
  // ...and that repair has to reach main, or main keeps the placeholder (8.2.4) and CI's lock check goes red.
  steps.push({ kind: 'lock-committed' });
  if (release) steps.push({ kind: 'release', cmd: 'npm', args: ['run', 'release'] });
  return steps;
}

const say = (s) => process.stdout.write(`publish:gnomon: ${s}\n`);

function runStep(cmd, args) {
  const bin = cmd === 'npm' && process.platform === 'win32' ? 'npm.cmd' : cmd;
  return spawnSync(bin, args, { cwd: REPO, stdio: 'inherit', shell: process.platform === 'win32' }).status ?? 1;
}

/** Registry reads can lag a publish by a few seconds. */
function visibleOnNpm(name, version) {
  for (let i = 0; i < 10; i++) {
    if (npmHasVersion(name, version)) return true;
    spawnSync('sleep', ['3']);
  }
  return false;
}

/**
 * Why package-lock.json is not on main yet, or null when it is. `git(args)` returns { status, stderr } (injected in
 * tests). Uncommitted (staged or not) is checked first; then `git fetch origin main` and a diff against origin/main.
 * A git failure is a reason too: the release never runs on an unknown lock.
 */
export function lockNotOnMain(git) {
  const commit = 'commit package-lock.json to main (git add package-lock.json && git commit, then push / merge it), then re-run';
  const dirty = git(['diff', '--quiet', 'HEAD', '--', 'package-lock.json']);
  if (dirty.status === 1) return `package-lock.json has uncommitted changes (refresh-platform-lock repaired it): ${commit}`;
  if (dirty.status !== 0) return `cannot read package-lock.json's git state (git diff exit ${dirty.status}): ${String(dirty.stderr ?? '').trim()}`;
  const fetched = git(['fetch', '--quiet', 'origin', 'main']);
  if (fetched.status !== 0) return `cannot fetch origin main to compare package-lock.json (git fetch exit ${fetched.status}): ${String(fetched.stderr ?? '').trim()}`;
  const ahead = git(['diff', '--quiet', 'origin/main', '--', 'package-lock.json']);
  if (ahead.status === 1) return `package-lock.json differs from origin/main: ${commit} (or pull main if main is ahead)`;
  if (ahead.status !== 0) return `cannot compare package-lock.json with origin/main (git diff exit ${ahead.status}): ${String(ahead.stderr ?? '').trim()}`;
  return null;
}

const gitAtRepo = (args) => {
  const r = spawnSync('git', args, { cwd: REPO, encoding: 'utf8' });
  return { status: r.status ?? 1, stderr: r.stderr };
};

/**
 * Runs the plan. Returns the exit code: 0 done, a failing step's code, 1 not visible on npm, 2 the lock is not on main
 * (nothing after it ran). Everything effectful is injected: `run(cmd, args)` → exit code, `visible(name, version)`,
 * `lockOnMain()` → null or the reason (default lockNotOnMain against this checkout).
 */
export function runPublish({
  steps,
  dry = false,
  run = runStep,
  visible = visibleOnNpm,
  lockOnMain = () => lockNotOnMain(gitAtRepo),
  out = say,
  err = (s) => process.stderr.write(`publish:gnomon: ${s}\n`),
}) {
  for (const s of steps) {
    if (s.kind === 'skip') {
      out(`${s.name}@${s.version} is already on npm, skipping`);
      continue;
    }
    if (s.kind === 'verify') {
      if (dry) continue;
      if (!visible(s.name, s.version)) {
        err(`${s.name}@${s.version} is not visible on npm; do not release paradigm yet`);
        return 1;
      }
      out(`${s.name}@${s.version} is on npm`);
      continue;
    }
    if (s.kind === 'lock-committed') {
      if (dry) {
        out('[dry-run] lock-committed: package-lock.json must match HEAD and origin/main');
        continue;
      }
      const why = lockOnMain();
      if (why) {
        err(`stopped before ${steps.some((x) => x.kind === 'release') ? 'releasing paradigm' : 'finishing'}: ${why}`);
        return 2;
      }
      out('package-lock.json is committed and matches origin/main');
      continue;
    }
    out(`${dry ? '[dry-run] ' : ''}${s.kind}: ${s.cmd === process.execPath ? 'node' : s.cmd} ${s.args.join(' ')}`);
    if (dry && s.kind !== 'gate') continue;
    const code = run(s.cmd, s.args);
    if (code !== 0) {
      err(`${s.kind}${s.name ? ` ${s.name}` : ''} failed (exit ${code}); stopped, nothing after it ran`);
      return code;
    }
  }
  if (!steps.some((s) => s.kind === 'release')) {
    out('done. Paradigm is next: merge the release PR (CI runs `npm run release`), or re-run with --release here.');
  }
  return 0;
}

/**
 * The command line, read before anything runs. Pure. Returns { help: true } for --help / -h, { error } for any argument
 * that is not --release / --dry-run (a typo like --dryrun must never fall through to a real publish), else
 * { release, dry }.
 */
export function parseArgs(argv) {
  const known = new Set(['--release', '--dry-run']);
  if (argv.some((a) => a === '--help' || a === '-h')) return { help: true };
  const unknown = argv.filter((a) => !known.has(a));
  if (unknown.length) return { error: `unknown argument${unknown.length > 1 ? 's' : ''}: ${unknown.join(' ')}` };
  return { release: argv.includes('--release'), dry: argv.includes('--dry-run') };
}

/** The usage: this file's header comment, without the comment markers and the @symbol line. Pure. */
export function usageFrom(source) {
  const m = /\/\*\*([\s\S]*?)\*\//.exec(source);
  if (!m) return 'usage: node scripts/publish-gnomon.mjs [--release] [--dry-run]\n';
  const lines = m[1].split(/\r?\n/).map((l) => l.replace(/^\s*\* ?/, ''));
  return `${lines.filter((l) => !l.startsWith('@symbol')).join('\n').trim()}\n`;
}

function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const usage = () => usageFrom(readFileSync(fileURLToPath(import.meta.url), 'utf8'));
  if (args.help) {
    process.stdout.write(usage());
    return 0;
  }
  if (args.error) {
    process.stderr.write(`publish:gnomon: ${args.error}; nothing ran\n\n${usage()}`);
    return 2;
  }
  return runPublish({ steps: publishPlan({ release: args.release }), dry: args.dry });
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    process.exitCode = main();
  } catch (e) {
    process.stderr.write(`publish:gnomon: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 1;
  }
}

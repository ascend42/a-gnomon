#!/usr/bin/env node
/**
 * @symbol #publish-gnomon
 *
 * `npm run publish:gnomon`: the founder's release flow, on their Mac, in the one order that installs for users.
 *   1. gate      scripts/gate-gnomon-publish.mjs (lockstep, signed + notarized + stapled zips, release-built dist
 *                pinning them, launcher/ in the tarball, audit-shipped). Refused = nothing published.
 *   2. platform  @a-company/gnomon-darwin-arm64 (gnomon's optionalDependencies name it; Apple silicon only in 8.0,
 *                TD-2026-10-22-310: x64 is not published).
 *   3. gnomon    @a-company/gnomon (its prepublishOnly re-runs the gate).
 *   4. verify    each of the two is visible on npm at this version. The a-company packages publish STAGED: a staged
 *                version stays invisible until it is approved on npmjs.com. So after a publish this run waits for the
 *                approval (up to APPROVAL_WAIT_MS, saying so once); if it does not come, the run stops with exit 3
 *                and the one command that finishes the release: `npm run publish:gnomon -- --finish`.
 *   5. lock      scripts/refresh-platform-lock.mjs: re-resolve the platform package's versionless lock placeholder now
 *                it is on npm (it breaks every npm ci otherwise); then platformLockProblems must find nothing (version,
 *                a registry `resolved`, and an `integrity` equal to `npm view <pkg>@<v> dist.integrity`).
 *   6. lock-committed  the repaired lock must already be on main: if package-lock.json differs from HEAD
 *                (`git diff --quiet HEAD -- package-lock.json`), or from origin/main after `git fetch origin main`, stop
 *                with exit 2 and the commit instruction. Commit it to main and re-run with --finish.
 * A package already on npm at this version is skipped, so a run interrupted after step 2 can simply be re-run.
 *
 *   node scripts/publish-gnomon.mjs [--dry-run]     the whole release (steps 1-6)
 *   node scripts/publish-gnomon.mjs --finish        steps 4-6 only, after approving a staged publish on npmjs.com
 *                                                   (no gate, nothing published; idempotent)
 *   node scripts/publish-gnomon.mjs --help | -h     print this and exit 0 (nothing runs)
 * Exit: 0 done; 1 or a failing step's code; 2 the lock is not on main; 3 a package is not visible on npm yet (staged,
 * waiting for approval). Any other argument is refused with exit 2 and this usage before the gate runs, so a typo
 * cannot publish.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { manualOnlyPackages, npmHasVersion, npmIntegrity, platformLockProblems, readLock, REPO } from './release.mjs';

/** How long a run that just published waits for the founder to approve the staged versions on npmjs.com. */
export const APPROVAL_WAIT_MS = 15 * 60_000;
/** How long a package already on npm (skipped, or --finish) may take to read as visible (registry lag). */
export const VISIBLE_WAIT_MS = 30_000;
export const EXIT_LOCK_NOT_ON_MAIN = 2;
export const EXIT_AWAITING_APPROVAL = 3;
export const FINISH = 'npm run publish:gnomon -- --finish';

/**
 * The ordered steps: [{ kind: 'gate' | 'publish' | 'skip' | 'verify' | 'lock' | 'lock-check' | 'lock-committed', name?,
 * version?, cmd?, args?, waitMs? }]. `finish`: only verify, lock, lock-check and lock-committed (after a staged
 * approval). A verify waits APPROVAL_WAIT_MS for a package this run publishes, VISIBLE_WAIT_MS otherwise.
 * Pure given `hasVersion` (never asked with `finish`).
 */
export function publishPlan({ root = REPO, hasVersion = npmHasVersion, finish = false } = {}) {
  const pkgs = manualOnlyPackages(root);
  const steps = [];
  const published = new Set();
  if (!finish) {
    steps.push({ kind: 'gate', cmd: process.execPath, args: ['scripts/gate-gnomon-publish.mjs'] });
    for (const p of pkgs) {
      if (hasVersion(p.name, p.version)) {
        steps.push({ kind: 'skip', name: p.name, version: p.version });
        continue;
      }
      published.add(p.name);
      const args = p.name === '@a-company/gnomon' ? ['publish', '--workspace=@a-company/gnomon'] : ['publish', `./${p.dir}`, '--access', 'public'];
      steps.push({ kind: 'publish', name: p.name, version: p.version, cmd: 'npm', args });
    }
  }
  for (const p of pkgs) steps.push({ kind: 'verify', name: p.name, version: p.version, waitMs: published.has(p.name) ? APPROVAL_WAIT_MS : VISIBLE_WAIT_MS });
  // Now the platform package is on npm, the lock's versionless placeholder for it would break every npm ci.
  steps.push({ kind: 'lock', cmd: process.execPath, args: ['scripts/refresh-platform-lock.mjs'] });
  // ...and the repair must have worked (the same check CI runs: refresh-platform-lock.mjs --check --if-published)...
  steps.push({ kind: 'lock-check' });
  // ...and reached main, or main keeps the placeholder (8.2.4, 8.2.5) and CI's lock check goes red.
  steps.push({ kind: 'lock-committed' });
  return steps;
}

const say = (s) => process.stdout.write(`publish:gnomon: ${s}\n`);

function runStep(cmd, args) {
  const bin = cmd === 'npm' && process.platform === 'win32' ? 'npm.cmd' : cmd;
  return spawnSync(bin, args, { cwd: REPO, stdio: 'inherit', shell: process.platform === 'win32' }).status ?? 1;
}

/**
 * Polls the registry until name@version is visible or `waitMs` has passed; `onWait()` is called once, at the first miss
 * (so the founder sees why the run is waiting). A registry error counts as not visible yet.
 */
export function visibleOnNpm(name, version, { waitMs = VISIBLE_WAIT_MS, onWait = () => undefined, hasVersion = npmHasVersion, sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms), now = Date.now, pollMs = 5_000 } = {}) {
  const end = now() + waitMs;
  let told = false;
  for (;;) {
    try {
      if (hasVersion(name, version)) return true;
    } catch {
      // a registry hiccup: keep polling until the deadline
    }
    if (now() >= end) return false;
    if (!told) {
      onWait();
      told = true;
    }
    sleep(Math.min(pollMs, Math.max(0, end - now())));
  }
}

/** The npmjs.com page where a staged version is approved. */
export const npmPage = (name) => `https://www.npmjs.com/package/${name}`;

/**
 * Why package-lock.json is not on main yet, or null when it is. `git(args)` returns { status, stderr } (injected in
 * tests). Uncommitted (staged or not) is checked first; then `git fetch origin main` and a diff against origin/main.
 * A git failure is a reason too: the release never finishes on an unknown lock.
 */
export function lockNotOnMain(git) {
  const commit = `commit package-lock.json to main (git add package-lock.json && git commit, then push / merge it), then run ${FINISH}`;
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
 * Runs the plan. Returns the exit code: 0 done, a failing step's code, 1 the repaired lock is still wrong, 2 the lock
 * is not on main, 3 a package is not visible on npm (a staged publish awaiting approval; nothing after it ran).
 * Everything effectful is injected: `run(cmd, args)` → exit code, `visible(name, version, { waitMs, onWait })` → bool,
 * `lockProblems()` → [] or problems (default platformLockProblems on this checkout's lock), `lockOnMain()` → null or
 * the reason (default lockNotOnMain against this checkout).
 */
export function runPublish({
  steps,
  dry = false,
  run = runStep,
  visible = visibleOnNpm,
  lockProblems = () => platformLockProblems({ lock: readLock(REPO), root: REPO, integrityOf: npmIntegrity }),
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
      if (dry) {
        out(`[dry-run] verify: ${s.name}@${s.version} is visible on npm (waits up to ${Math.round(s.waitMs / 1000)} s)`);
        continue;
      }
      const onWait = () => out(`waiting up to ${Math.round(s.waitMs / 60_000) || 1} min for ${s.name}@${s.version} to be visible on npm. A staged publish stays invisible until it is approved: approve it at ${npmPage(s.name)}`);
      if (!visible(s.name, s.version, { waitMs: s.waitMs, onWait })) {
        err(
          `${s.name}@${s.version} is not visible on npm. If it was published staged, approve it at ${npmPage(s.name)}, then run ${FINISH} ` +
            '(it repairs package-lock.json and checks it is on main; nothing is published again). Until then main\'s lock still holds the platform placeholder.',
        );
        return EXIT_AWAITING_APPROVAL;
      }
      out(`${s.name}@${s.version} is on npm`);
      continue;
    }
    if (s.kind === 'lock-check') {
      if (dry) {
        out('[dry-run] lock-check: package-lock.json names each published platform package at its version');
        continue;
      }
      const problems = lockProblems();
      if (problems.length) {
        err(`the platform lock is still wrong after refresh-platform-lock:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
        return 1;
      }
      out('package-lock.json names each published platform package at its version');
      continue;
    }
    if (s.kind === 'lock-committed') {
      if (dry) {
        out('[dry-run] lock-committed: package-lock.json must match HEAD and origin/main');
        continue;
      }
      const why = lockOnMain();
      if (why) {
        err(`stopped before finishing: ${why}`);
        return EXIT_LOCK_NOT_ON_MAIN;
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
  out(dry ? 'dry run done; nothing was published.' : 'done: gnomon and its platform package are on npm, and the lock on main names them.');
  return 0;
}

/**
 * The command line, read before anything runs. Pure. Returns { help: true } for --help / -h, { error } for any argument
 * that is not --dry-run / --finish (a typo like --dryrun must never fall through to a real publish), else
 * { dry, finish }.
 */
export function parseArgs(argv) {
  const known = new Set(['--dry-run', '--finish']);
  if (argv.some((a) => a === '--help' || a === '-h')) return { help: true };
  const unknown = argv.filter((a) => !known.has(a));
  if (unknown.length) return { error: `unknown argument${unknown.length > 1 ? 's' : ''}: ${unknown.join(' ')}` };
  return { dry: argv.includes('--dry-run'), finish: argv.includes('--finish') };
}

/** The usage: this file's header comment, without the comment markers and the @symbol line. Pure. */
export function usageFrom(source) {
  const m = /\/\*\*([\s\S]*?)\*\//.exec(source);
  if (!m) return 'usage: node scripts/publish-gnomon.mjs [--dry-run] [--finish]\n';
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
  return runPublish({ steps: publishPlan({ finish: args.finish }), dry: args.dry });
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    process.exitCode = main();
  } catch (e) {
    process.stderr.write(`publish:gnomon: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 1;
  }
}

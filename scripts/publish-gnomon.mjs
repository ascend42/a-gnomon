#!/usr/bin/env node
/**
 * @symbol #publish-gnomon
 *
 * `npm run publish:gnomon`: the founder's release flow, on their Mac, in the one order that installs for users.
 *   1. gate      scripts/gate-gnomon-publish.mjs gateRelease, IN THIS PROCESS, packing into
 *                .cache/gnomon-release/<version> (lockstep, signed + notarized + stapled zips, release-built dist pinning
 *                them, launcher/, seam.json and the first-party gnomon-mods in the tarball, a package already on npm at
 *                this version agreeing with this run, audit-shipped). Aegis F2.2: the gate packs each package ONCE,
 *                with its scripts (prepack runs even under an `ignore-scripts=true` npm config), gates THAT tarball and
 *                records it (sri512). Aegis re-review N1: the gate reads each .tgz once and hands back the record AND
 *                those bytes; this run keeps both in memory and never re-reads the in-repo staging folder (gated.json
 *                is still written there, for --finish only). Refused = nothing published.
 *   2. platform  @a-company/gnomon-darwin-arm64 (gnomon's optionalDependencies name it; Apple silicon only in 8.0,
 *                TD-2026-10-22-310: x64 is not published).
 *   3. gnomon    @a-company/gnomon. Steps 2 and 3 write the gated bytes (held in memory since the gate, their sri512
 *                re-checked) to a fresh private folder (fs.mkdtemp under os.tmpdir(), mode 0700; the file 0400) and run
 *                `npm publish <that .tgz> --access public --json`: npm runs no lifecycle script for a tarball and never
 *                packs again. The integrity npm's JSON reports for what it published must equal the gated sri512, or
 *                the run stops loudly (do not approve that staged version). Residual: in --json mode npm buffers a
 *                web-login URL into its final JSON, so log in (npm login) before the run; an OTP prompt still shows.
 *   4. verify    each of the two is visible on npm at this version. The a-company packages publish STAGED: a staged
 *                version stays invisible until it is approved on npmjs.com. So after a publish this run waits for the
 *                approval (up to APPROVAL_WAIT_MS, saying so once and naming every package this run published: each
 *                needs its own approval, the platform package first); if it does not come, the run stops with exit 3
 *                and the one command that finishes the release: `npm run publish:gnomon -- --finish`. For a package
 *                this run (or the run --finish completes) published, npm's dist.integrity must then equal the gated
 *                tarball's sri512 (Aegis F2.1).
 *   5. lock      scripts/refresh-platform-lock.mjs: re-resolve the platform package's versionless lock placeholder now
 *                it is on npm (it breaks every npm ci otherwise); then platformLockProblems must find nothing (version,
 *                a registry `resolved`, and an `integrity` equal to `npm view <pkg>@<v> dist.integrity`).
 *   6. lock-committed  the repaired lock must already be on main: if package-lock.json differs from HEAD
 *                (`git diff --quiet HEAD -- package-lock.json`), or from origin/main after `git fetch origin main`, stop
 *                with exit 2 and the commit instruction. Commit it to main and re-run with --finish.
 * A package already on npm at this version is skipped, so a run interrupted after step 2 can simply be re-run; the
 * gate first proves the published one agrees with what this run publishes (the zip and its pin, Aegis F2.1).
 *
 * Publish ONLY through this script (Aegis F2.7). A direct `npm publish` (in packages/gnomon, or with
 * --workspace=@a-company/gnomon) bypasses this flow: it packs a second, ungated tarball, and with ignore-scripts set
 * npm skips both gnomon's prepack (no gnomon-mods, or a stale copy) and its prepublishOnly gate.
 *
 *   node scripts/publish-gnomon.mjs [--dry-run]     the whole release (steps 1-6)
 *   node scripts/publish-gnomon.mjs --finish        steps 4-6 only, after approving a staged publish on npmjs.com
 *                                                   (no gate, nothing published; idempotent; compares npm's
 *                                                   dist.integrity with the on-disk gated.json)
 *   node scripts/publish-gnomon.mjs --help | -h     print this and exit 0 (nothing runs)
 * Exit: 0 done; 1 or a failing step's code; 2 the lock is not on main; 3 a package is not visible on npm yet (staged,
 * waiting for approval). Any other argument is refused with exit 2 and this usage before the gate runs, so a typo
 * cannot publish.
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sri512 } from './fetch-paradigm.mjs';
import { GATED_RECORD, gateRelease } from './gate-gnomon-publish.mjs';
import { manualOnlyPackages, npmHasVersion, npmIntegrity, platformLockProblems, readLock, REPO } from './release.mjs';

/** How long a run that just published waits for the founder to approve the staged versions on npmjs.com. */
export const APPROVAL_WAIT_MS = 15 * 60_000;
/** How long a package already on npm (skipped, or --finish) may take to read as visible (registry lag). */
export const VISIBLE_WAIT_MS = 30_000;
export const EXIT_LOCK_NOT_ON_MAIN = 2;
export const EXIT_AWAITING_APPROVAL = 3;
export const FINISH = 'npm run publish:gnomon -- --finish';
/** Names of the packages a run published, kept beside gated.json so --finish can compare their dist.integrity. */
export const PUBLISHED_RECORD = 'published.json';

/** Where the gate keeps the tarballs it gated for `version` (ignored by git: `.cache/`). */
export const stagingDir = (root, version) => path.join(root, '.cache', 'gnomon-release', version);
/** The file `npm pack` writes for name@version (`@a-company/gnomon` 8.2.5 -> a-company-gnomon-8.2.5.tgz). */
export const tarballName = (name, version) => `${name.replace(/^@/, '').replace('/', '-')}-${version}.tgz`;
/** The gated tarball of one package, relative to the staging folder (gate-gnomon-publish.mjs packs it there). */
export const gatedFile = (dir, name, version) => `tarballs/${path.basename(dir)}/${tarballName(name, version)}`;

/**
 * The ordered steps: [{ kind: 'gate' | 'publish' | 'skip' | 'verify' | 'lock' | 'lock-check' | 'lock-committed', name?,
 * version?, cmd?, args?, waitMs?, file?, staging? }]. `finish`: only verify, lock, lock-check and lock-committed
 * (after a staged approval). A verify waits APPROVAL_WAIT_MS for a package this run publishes, VISIBLE_WAIT_MS
 * otherwise. The gate step runs gateRelease in-process into `staging`; a publish step publishes the gated bytes of
 * `file` (relative to `staging`, as the gate recorded it) from a private copy. Pure given `hasVersion` (never asked
 * with `finish`).
 */
export function publishPlan({ root = REPO, hasVersion = npmHasVersion, finish = false, staging } = {}) {
  const pkgs = manualOnlyPackages(root);
  const stage = staging ?? stagingDir(root, pkgs[pkgs.length - 1].version);
  const steps = [];
  const published = new Set();
  if (!finish) {
    steps.push({ kind: 'gate', staging: stage });
    for (const p of pkgs) {
      if (hasVersion(p.name, p.version)) {
        steps.push({ kind: 'skip', name: p.name, version: p.version });
        continue;
      }
      published.add(p.name);
      const file = gatedFile(p.dir, p.name, p.version);
      steps.push({ kind: 'publish', name: p.name, version: p.version, staging: stage, file });
    }
  }
  for (const p of pkgs) steps.push({ kind: 'verify', name: p.name, version: p.version, staging: stage, waitMs: published.has(p.name) ? APPROVAL_WAIT_MS : VISIBLE_WAIT_MS });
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

/** The flags of every publish: `npm publish <private .tgz> ...PUBLISH_FLAGS`. */
export const PUBLISH_FLAGS = Object.freeze(['--access', 'public', '--json']);

/**
 * Aegis re-review N1: writes `bytes` (the gated tarball, held in memory) to a FRESH private folder (fs.mkdtemp under
 * os.tmpdir(), mode 0700) as `filename`, mode 0400 (created exclusively). Returns { dir, file, cleanup() }.
 */
export function stagePublishCopy(bytes, filename, tmp = os.tmpdir()) {
  if (path.basename(filename) !== filename) throw new Error(`not a bare file name: ${filename}`);
  const dir = realpathSync(mkdtempSync(path.join(tmp, 'gnomon-publish-')));
  chmodSync(dir, 0o700);
  const file = path.join(dir, filename);
  writeFileSync(file, bytes, { mode: 0o400, flag: 'wx' });
  chmodSync(file, 0o400);
  return { dir, file, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/**
 * What `npm publish <tgz> --json` (npm 12: lib/commands/publish.js logTar, `{ "<name>": { id, name, version, integrity,
 * filename, ... } }`, printed pretty when the publish completes) says it published for name@version: { integrity } or
 * { why }. The JSON is the last top-level object on stdout (an OTP prompt may precede it). Pure.
 */
export function npmPublishedIntegrity(stdout, name, version) {
  const text = String(stdout ?? '');
  const starts = [...text.matchAll(/(^|\n)\{/g)].map((m) => m.index + m[1].length);
  let doc;
  for (const at of starts.reverse()) {
    try {
      doc = JSON.parse(text.slice(at));
      break;
    } catch {
      /* not the final document; try an earlier brace */
    }
  }
  if (!doc || typeof doc !== 'object') return { why: 'npm printed no JSON result' };
  const r = doc[name];
  if (!r || typeof r !== 'object') return { why: `npm's JSON has no result for ${name}` };
  if (r.name !== name || r.version !== version) return { why: `npm's JSON reports ${r.name}@${r.version}, not ${name}@${version}` };
  if (typeof r.integrity !== 'string' || !/^sha512-/.test(r.integrity)) return { why: `npm's JSON reports no sha512 integrity (${String(r.integrity)})` };
  return { integrity: r.integrity };
}

/** `npm <args>` in the repo: stdin and stderr inherited, stdout piped AND echoed live (a prompt still shows). */
export function npmCollect(args) {
  return new Promise((resolve) => {
    const bin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const c = spawn(bin, args, { cwd: REPO, stdio: ['inherit', 'pipe', 'inherit'], shell: process.platform === 'win32' });
    const chunks = [];
    c.stdout.on('data', (d) => {
      chunks.push(d);
      process.stdout.write(d);
    });
    c.on('error', (e) => resolve({ status: 1, stdout: '', error: e.message }));
    c.on('close', (code, signal) => resolve({ status: code ?? (signal ? 1 : 0), stdout: Buffer.concat(chunks).toString('utf8') }));
  });
}

const gitAtRepo = (args) => {
  const r = spawnSync('git', args, { cwd: REPO, encoding: 'utf8' });
  return { status: r.status ?? 1, stderr: r.stderr };
};

/**
 * Runs the plan (async). Resolves the exit code: 0 done, a failing step's code, 1 a refused gate, a gated tarball or a
 * published integrity that does not match, or a repaired lock that is still wrong, 2 the lock is not on main, 3 a
 * package is not visible on npm (a staged publish awaiting approval; nothing after it ran).
 * Everything effectful is injected: `gate(staging)` → { problems, gated, bytes } (default gateRelease in this process,
 * packing into `staging`), `npm(args)` → { status, stdout } (default npmCollect), `run(cmd, args)` → exit code (the
 * lock step), `visible(name, version, { waitMs, onWait })` → bool, `lockProblems()` → [] or problems (default
 * platformLockProblems on this checkout's lock, with the registry's dist.integrity), `lockOnMain()` → null or the
 * reason (default lockNotOnMain against this checkout), `gated(staging)` → the on-disk gated.json (read by --finish
 * only: a run that gated uses the record it holds), `registryIntegrity(name, version)` → npm's dist.integrity,
 * `publishedLog` → { add(staging, name), has(staging, name) } (default published.json beside gated.json), `tmp` the
 * folder the private publish copies are made under (default os.tmpdir()).
 */
export async function runPublish({
  steps,
  dry = false,
  gate = (staging) => gateRelease(REPO, { out: staging }),
  npm = npmCollect,
  run = runStep,
  visible = visibleOnNpm,
  lockProblems = () => platformLockProblems({ lock: readLock(REPO), root: REPO, integrityOf: npmIntegrity }),
  lockOnMain = () => lockNotOnMain(gitAtRepo),
  gated = readGated,
  registryIntegrity = npmIntegrity,
  publishedLog = filePublishedLog,
  tmp = os.tmpdir(),
  out = say,
  err = (s) => process.stderr.write(`publish:gnomon: ${s}\n`),
}) {
  /** What this run's gate returned ({ gated, bytes }), held in memory; null until (unless) the gate step runs. */
  let held = null;
  /** The names this run published (in memory; published.json is for --finish). */
  const publishedNow = new Set();
  /** The gated entry for a step's package (this run's record, else the on-disk gated.json), or a reason there is none. */
  const entryFor = (s) => {
    let record = held?.gated;
    const where = held ? "this run's gate" : `${GATED_RECORD} in ${s.staging}`;
    if (!record) {
      try {
        record = gated(s.staging);
      } catch (e) {
        return { why: `no ${GATED_RECORD} from the gate in ${s.staging} (${e instanceof Error ? e.message : String(e)})` };
      }
    }
    const entry = record?.packages?.find((p) => p.name === s.name && p.version === s.version);
    return entry ? { entry } : { why: `${where} has no gated tarball for ${s.name}@${s.version}` };
  };
  for (const s of steps) {
    if (s.kind === 'gate') {
      out(`${dry ? '[dry-run] ' : ''}gate: gate-gnomon-publish.mjs gateRelease in this process, packing into ${s.staging}`);
      let result;
      try {
        result = await gate(s.staging);
      } catch (e) {
        err(`gate failed (${e instanceof Error ? e.message : String(e)}); stopped, nothing published`);
        return 1;
      }
      if (result.problems.length) {
        err(`gate refused, nothing published\n${result.problems.map((p) => `  - ${p}`).join('\n')}`);
        return 1;
      }
      held = { gated: result.gated, bytes: result.bytes ?? {} };
      out(`gate: ok; the gated record and tarball bytes are held in memory (${GATED_RECORD} in ${s.staging} is for --finish)`);
      continue;
    }
    if (s.kind === 'publish') {
      out(`${dry ? '[dry-run] ' : ''}publish: npm publish <a private 0400 copy of the gated ${s.file}> ${PUBLISH_FLAGS.join(' ')}`);
      if (dry) continue;
      const refuse = (why) => (err(`publish ${s.name} refused, nothing after it ran: ${why}`), 1);
      // Aegis F2.2 / re-review N1: publish only the bytes the gate checked, held in memory since
      const { entry, why } = entryFor(s);
      if (!entry || entry.file !== s.file) return refuse(why ?? `the gate recorded ${entry.file}, not ${s.file}`);
      const bytes = held?.bytes?.[s.name];
      if (!Buffer.isBuffer(bytes)) return refuse(`no gated bytes for ${s.name} in memory (the gate did not run in this process)`);
      const have = sri512(bytes);
      if (have !== entry.integrity) return refuse(`the bytes held are ${have}, but the gate checked ${entry.integrity}`);
      let copy;
      try {
        copy = stagePublishCopy(bytes, tarballName(s.name, s.version), tmp);
      } catch (e) {
        return refuse(`cannot write the private copy (${e instanceof Error ? e.message : String(e)})`);
      }
      let res;
      try {
        res = await npm(['publish', copy.file, ...PUBLISH_FLAGS]);
      } finally {
        copy.cleanup();
      }
      if (res.status !== 0) {
        err(`publish ${s.name} failed (exit ${res.status}); stopped, nothing after it ran`);
        return res.status || 1;
      }
      publishedNow.add(s.name);
      publishedLog.add(s.staging, s.name);
      const said = npmPublishedIntegrity(res.stdout, s.name, s.version);
      if (said.integrity !== entry.integrity) {
        err(
          `REFUSED: npm published ${s.name}@${s.version} but reports ${said.integrity ? `integrity ${said.integrity}` : `no usable integrity (${said.why})`}, ` +
            `and the gate checked ${entry.integrity}. Do NOT approve this staged version on ${npmPage(s.name)}; stopped, nothing after it ran.`,
        );
        return 1;
      }
      out(`${s.name}@${s.version}: npm published the gated bytes (${entry.integrity.slice(0, 20)}...)`);
      continue;
    }
    if (s.kind === 'skip') {
      out(`${s.name}@${s.version} is already on npm, skipping (the gate compared it with this run's tarballs)`);
      continue;
    }
    if (s.kind === 'verify') {
      if (dry) {
        out(`[dry-run] verify: ${s.name}@${s.version} is visible on npm (waits up to ${Math.round(s.waitMs / 1000)} s)`);
        continue;
      }
      // 8.2.6: the founder approved @a-company/gnomon alone, so `latest` named a version whose pinned platform package
      // was still invisible (an install in that window gets no Gnomon.app). Name EVERY package this run published.
      // (under --finish publishedNow is empty: the names come from published.json; Aegis T-2026-12-08-004 finding 4)
      const staged = steps.filter((x) => x.kind === 'verify' && (publishedNow.has(x.name) || publishedLog.has(x.staging, x.name))).map((x) => x.name);
      const others = staged.filter((n) => n !== s.name);
      const all = others.length ? ` This release published ${staged.length} packages and each needs its own approval, this one first: also approve ${others.map(npmPage).join(' and ')}` : '';
      const onWait = () => out(`waiting up to ${Math.round(s.waitMs / 60_000) || 1} min for ${s.name}@${s.version} to be visible on npm. A staged publish stays invisible until it is approved: approve it at ${npmPage(s.name)}.${all}`);
      if (!visible(s.name, s.version, { waitMs: s.waitMs, onWait })) {
        err(
          `${s.name}@${s.version} is not visible on npm. If it was published staged, approve it at ${npmPage(s.name)}${others.length ? ` (and ${others.map(npmPage).join(' and ')}: each package needs its own approval)` : ''}, then run ${FINISH} ` +
            '(it repairs package-lock.json and checks it is on main; nothing is published again). Until then main\'s lock still holds the platform placeholder.',
        );
        return EXIT_AWAITING_APPROVAL;
      }
      out(`${s.name}@${s.version} is on npm`);
      // Aegis F2.1: what npm serves for a package this release published must be the tarball the gate checked
      if (publishedNow.has(s.name) || publishedLog.has(s.staging, s.name)) {
        const { entry, why } = entryFor(s);
        if (!entry) {
          err(`cannot compare ${s.name}@${s.version} on npm with the gated tarball: ${why}`);
          return 1;
        }
        let served;
        try {
          served = registryIntegrity(s.name, s.version);
        } catch (e) {
          err(`cannot read ${s.name}@${s.version}'s dist.integrity on npm: ${e instanceof Error ? e.message : String(e)}`);
          return 1;
        }
        if (served !== entry.integrity) {
          err(`${s.name}@${s.version} on npm has dist.integrity ${served}, but the gated tarball is ${entry.integrity}: npm does not serve what the gate checked`);
          return 1;
        }
        out(`${s.name}@${s.version} on npm is the gated tarball (${entry.integrity.slice(0, 20)}...)`);
      }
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
    if (dry) continue;
    const code = run(s.cmd, s.args);
    if (code !== 0) {
      err(`${s.kind}${s.name ? ` ${s.name}` : ''} failed (exit ${code}); stopped, nothing after it ran`);
      return code;
    }
  }
  out(dry ? 'dry run done; nothing was published.' : 'done: gnomon and its platform package are on npm, and the lock on main names them.');
  return 0;
}

/** The gate's gated.json in `staging` (throws when there is none); read by --finish only. */
export const readGated = (staging) => JSON.parse(readFileSync(path.join(staging, GATED_RECORD), 'utf8'));

/** The names this release published, in `staging`/published.json (the gate empties the folder on its next run). */
export const filePublishedLog = {
  read(staging) {
    const f = path.join(staging, PUBLISHED_RECORD);
    return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : [];
  },
  has(staging, name) {
    return this.read(staging).includes(name);
  },
  add(staging, name) {
    const names = this.read(staging);
    if (!names.includes(name)) writeFileSync(path.join(staging, PUBLISHED_RECORD), `${JSON.stringify([...names, name], null, 2)}\n`);
  },
};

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

async function main(argv = process.argv.slice(2)) {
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
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (e) => {
      process.stderr.write(`publish:gnomon: ${e instanceof Error ? e.message : String(e)}\n`);
      process.exitCode = 1;
    },
  );
}

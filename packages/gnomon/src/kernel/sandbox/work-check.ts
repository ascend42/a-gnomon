/**
 * @symbol #work-check
 *
 * The `work-check` sandbox profile's platform registry and runner (8.2.4 auto-work Tier A, TD-2026-11-30-560; spec
 * §15.5 the work-check row, §3.4.1 G-AWK-01..05, §A.2 residual; G-WIN-05: no platform branch in kernel code). darwin
 * = `sandbox-exec -p <generated default-deny SBPL> <argv…>` (platform/darwin/work-check-sbpl.ts) under the SAME floor
 * as sessions and loop checks (macOS 15+ AND System Integrity Protection, darwinFloor). linux and win32 are ABSENT:
 * `workCheckAvailable` is false there and `status.autoWork.available` follows it, so the mode is not offered. A check
 * never runs unsandboxed and never silently degraded.
 *
 * The kernel runs the check itself (no shell; the argv, env and cwd come from the #auto-work classifier, B3). Per run:
 *   - a private 0700 dir `<home>/sessions/<x>-wc<n>` (made fresh by the kernel, never a link) holds the run's HOME and
 *     TMPDIR; it is removed after the run;
 *   - Aegis H1: the session's contained checks get their OWN tool cache `<home>/sessions/<x>-wccache` (0700, made and
 *     checked by the kernel before every run, never in the session profile; SESSION_CACHE_ENV points the run at it).
 *     The session's cache is not in the profile at all, so a run cannot poison what a later human-approved Bash
 *     command (with network) executes from it;
 *   - every input is realpath'd ONCE into the plan, and re-checked just before the spawn (a root, the cwd, argv0 or the
 *     private dir that now resolves elsewhere refuses: fail closed);
 *   - grants are checked like the other profiles' (assertNoProtectedGrant, Aegis C2): no root, toolchain dir or cache
 *     may equal or contain $HOME, the Gnomon home or a credential store, nor lie inside the keys dir, the Gnomon home or
 *     a credential store; a root at or above $HOME is refused outright;
 *   - output is capped (EXEC_OUTPUT_CAP) and redacted (redactOutput) before it reaches the agent; it is never logged;
 *   - Aegis M1: the run leads its own process group (spawned detached); it resolves on the leader's `exit` plus a short
 *     grace (WORK_CHECK_EXIT_GRACE_MS), never waiting on a grandchild that holds the pipes, and the whole group is
 *     SIGKILLed at exit and at the timeout, so nothing the check started outlives it (execContained). A process that
 *     calls setsid leaves the group: it stays inside the profile but can outlive the run (spec §A.2 vii).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { AutoWorkOffReason } from '@a-company/gnomon-contracts';
import { LifecycleRefusal } from '../lifecycle/refusal.js';
import { childNodePath } from '../lifecycle/sea.js';
import { PERSISTENCE_PATHS, SESSION_CACHE_ENV, type PolicyPath } from '../manifest/policy.js';
import { EXEC_OUTPUT_CAP, redactOutput, type Exec, type ExecResult } from '../git/verb-exec.js';
import { WORK_CHECK_EXEC_DENY, WORK_CHECK_FIXED_METADATA, WORK_CHECK_FIXED_READ_LITERALS, WORK_CHECK_FIXED_READ_SUBPATHS, WORK_CHECK_FIXED_WRITE_LITERALS, WORK_CHECK_PROFILE_VERSION, WORK_CHECK_SYSTEM_EXEC, workCheckProfileSbpl, workCheckProgramDirs, WorkCheckSbplError } from '../../platform/darwin/work-check-sbpl.js';
import type { MacosProbe, SipProbe } from '../../platform/darwin/macos.js';
import { selectWorkCheckDeveloperDir, WORK_CHECK_XCODE_SELECT_LINK, type DeveloperDirSeams } from '../../platform/darwin/work-check-linker.js';
import { clearViteTemp } from '../../platform/darwin/work-check-vite-temp.js';
import { darwinFloor } from './session.js';
import { LOOP_CHECK_CREDENTIAL_STORES } from './loop-check.js';
import { assertNoProtectedGrant, nodeRuntimeDirs, type ChildLaunchPlan } from './transport.js';

/** Private run dirs live in `<home>/sessions/` as `<x>-wc<n>` (kernel-owned, 0700, removed after the run). */
export const WORK_CHECK_DIR_RE = /^[A-Za-z0-9_-]{1,64}-wc[0-9]{1,9}$/;
/** Aegis H1: the contained checks' own tool cache lives in `<home>/sessions/` as `<x>-wccache` (kernel-owned, 0700). */
export const WORK_CHECK_CACHE_RE = /^[A-Za-z0-9_-]{1,64}-wccache$/;
/** Aegis 8.2.4 L3: the Homebrew prefix dirs a run may read and exec (bin links, libs, kegs, opt links, share). */
export const WORK_CHECK_BREW_DIRS: readonly string[] = Object.freeze(['bin', 'lib', 'Cellar', 'opt', 'share']);
/**
 * 8.2.5 (Aegis 825 §2): the cargo family's shadow CARGO_HOME `<x>-wccache/cargo` and target dir `<x>-wccache/cargo-target`
 * (the classifier's AUTO_WORK_CARGO_SHADOW / AUTO_WORK_CARGO_TARGET name the same). The shadow's `registry` and `git`
 * are kernel-made symlinks to the real dirs' realpaths, re-made and re-checked before every run; cargo's lock files and
 * its `.global-cache` land in the private cache, never in the real CARGO_HOME.
 */
export const WORK_CHECK_CARGO_SHADOW = 'cargo';
export const WORK_CHECK_CARGO_TARGET = 'cargo-target';
export const WORK_CHECK_CARGO_LINKS: readonly string[] = Object.freeze(['registry', 'git']);
/** Aegis 825 §2: last-denied (path AND realpath, as subpaths) under the real and the shadow CARGO_HOME: registry tokens and config (rustc-wrapper). */
export const WORK_CHECK_CARGO_SECRETS: readonly string[] = Object.freeze(['credentials', 'credentials.toml', 'config', 'config.toml']);
/** How far the kernel looks for a Cargo.toml in a root (the target deny); past either bound it denies anyway (fail closed). */
export const WORK_CHECK_CARGO_SCAN_DIRS = 4000;
export const WORK_CHECK_CARGO_SCAN_DEPTH = 6;
/** B2 measured: the system LibreSSL config cargo's and rustup's libcurl read at startup (a literal read, cargo only). */
export const WORK_CHECK_OPENSSL_CNF = '/private/etc/ssl/openssl.cnf';
/** The env names only the cargo family's plan sets (dropped from every other family's env: fail closed). */
export const WORK_CHECK_CARGO_ENV: readonly string[] = Object.freeze(['CARGO_HOME', 'CARGO_TARGET_DIR', 'RUSTUP_HOME', 'RUSTUP_AUTO_INSTALL', 'CARGO_NET_OFFLINE', 'DEVELOPER_DIR']);
/** Plan §B Limits: 15 minutes. */
export const WORK_CHECK_TIMEOUT_MS = 15 * 60_000;
/** Aegis M1: after the leader exits, how long the pipes may still drain before the run resolves anyway. */
export const WORK_CHECK_EXIT_GRACE_MS = 500;
/** What reaches the agent of a run's stdout and stderr, each (the tail, redacted). */
export const WORK_CHECK_OUTPUT_MAX = 16_000;

/**
 * The `work-check` profile as data (versioned; its canonical hash is the `profileHash` of rows written before a plan
 * exists). Aegis 825 low: it matches the rendered profile exactly. `fixed` names the paths every profile carries whatever
 * the inputs (the renderer uses the same constants; test/work-check-sbpl.test.ts checks the render against it); the
 * prose names the input-derived grants.
 */
export const WORK_CHECK_PROFILE = Object.freeze({
  name: 'work-check' as const,
  version: WORK_CHECK_PROFILE_VERSION,
  fixed: Object.freeze({
    readLiteral: WORK_CHECK_FIXED_READ_LITERALS,
    readSubpath: WORK_CHECK_FIXED_READ_SUBPATHS,
    metadataLiteral: WORK_CHECK_FIXED_METADATA,
    writeLiteral: WORK_CHECK_FIXED_WRITE_LITERALS,
    ioctlLiteral: WORK_CHECK_FIXED_WRITE_LITERALS,
    execSubpath: WORK_CHECK_SYSTEM_EXEC,
    cargoReadLiteral: Object.freeze([WORK_CHECK_XCODE_SELECT_LINK, WORK_CHECK_OPENSSL_CNF]),
  }),
  allow: Object.freeze({
    process: 'process-fork; signal and process-info* within the same sandbox; sysctl-read',
    read: Object.freeze(['literals: /, /dev/null, /dev/urandom, /dev/random', 'subpaths: /usr/lib, /System/Library, /bin, /usr/bin', 'the Node runtime and toolchain dirs (a Homebrew node: the prefix\'s bin, lib, Cellar, opt, share)', 'the roots', "the contained checks' own cache", "the run's private HOME and TMPDIR", 'v2: /private/etc/hosts (literal; localhost resolves, no mach-lookup)', 'v3 cargo: <CARGO_HOME>/registry and git (by realpath, read only), <RUSTUP_HOME>/settings.toml (literal, path and realpath), /private/var/db/xcode_select_link (literal, with a pinned developer dir), /private/etc/ssl/openssl.cnf (literal; libcurl\'s LibreSSL init, measured)']),
    readMetadata: Object.freeze(['v2: the /etc link (literal) and the hosts file\'s ancestors /private/etc, /private and / (literals)', 'every ancestor of each read grant above (literals)', "the ancestors of the run's private dir (literals, re-allowed after the Gnomon home deny)"]),
    write: Object.freeze(['the roots, minus the session denyWrite, gate-class names, node_modules and (v3, a root holding Cargo.toml) every target dir', "v4: the run's NEAREST node_modules (pinned by the kernel; none: nothing) /.vite-temp and its direct children (file-write* only: no symlink, no hard link; .vite-temp/node_modules and gate-class names inside stay denied); the kernel removes that .vite-temp, no link followed, before the spawn and at run end", "the contained checks' own cache (v3 cargo: the shadow CARGO_HOME and the target dir live there)", "the run's private HOME and TMPDIR", '/dev/null (literal; also file-ioctl)']),
    link: 'file-link only where writes are (the roots, the private dir, the checks\' cache), re-denied with every write deny',
    network: 'none, loopback included (F4)',
    exec: 'the system dirs (/bin, /usr/bin, /usr/sbin, /usr/libexec), the toolchain dirs and the roots; v3 cargo: <CARGO_HOME>/bin, <RUSTUP_HOME>/toolchains, the pinned developer dir (the Command Line Tools or /Applications/<x>.app/Contents/Developer, root-owned) and the checks\' cargo target dir (test binaries, build scripts)',
  }),
  deny: Object.freeze(['every other file', "the session's tool cache", 'network (loopback included)', 'mach-lookup', 'AppleEvents', 'the launchers, the helper, git-credential-osxkeychain and security', 'the Gnomon home', 'credential stores', 'persistence paths', 'v3 cargo, last: credentials, credentials.toml, config and config.toml of the real and the shadow CARGO_HOME (path and realpath)', 'v3, every family: writes to <root>/…/target/… for a root holding Cargo.toml', 'v4: writes to a node_modules/.vite-temp other than the nearest one, and to <nearest>/.vite-temp/node_modules']),
});

export interface WorkCheckLaunchInput {
  /** the Gnomon home (denied as a whole; the private dir inside it re-allowed) */
  home: string;
  /** the user's OS home (default os.homedir()) */
  userHome?: string;
  /** the private run dir `<home>/sessions/<x>-wc<n>`, made by makeWorkCheckDir */
  privateDir: string;
  /** the session roots (cwd + worktree) */
  roots: readonly string[];
  /** a root or a directory inside one */
  cwd: string;
  /** argv to exec directly (argv[0] absolute, outside every root; no shell) */
  argv: readonly string[];
  /** the kernel-built env; HOME and TMPDIR are replaced by the private ones, NODE_OPTIONS is dropped */
  env: Record<string, string>;
  /** Aegis H1: the contained checks' own cache `<home>/sessions/<x>-wccache`, made by makeWorkCheckCache (never the session's cache) */
  checkCache?: string;
  /** the session policy's denyWrite (re-denied inside the roots) */
  denyWrite?: readonly PolicyPath[];
  /** further toolchain prefixes (read + exec): the global npm prefix, cargo, GOROOT */
  toolchain?: readonly string[];
  /** the kernel's child node (default childNodePath()) */
  nodePath?: string;
  /**
   * 8.2.5 (Aegis 825 §2), the cargo family only: the real CARGO_HOME and RUSTUP_HOME (realpath'd once by the caller,
   * cargoHomesOf). Refused when either lies inside a root or equals or contains $HOME; needs `checkCache` (the shadow
   * CARGO_HOME lives there).
   */
  cargo?: WorkCheckCargoInput;
  /**
   * The rustup proxy case: the PATH entry (`…/cargo`, a link) the kernel execs so rustup runs as cargo. Its realpath
   * must be argv[0], it must be a symlink named cargo outside every root; pinned and re-checked before the spawn.
   */
  execVia?: string;
}

/** The PATH of a run none of whose PATH folders could be kept: never an empty PATH, which can mean the cwd (the repo). */
export const WORK_CHECK_PATH_FALLBACK: readonly string[] = Object.freeze(['/usr/bin', '/bin']);

export interface WorkCheckPath {
  /** the kept folders by realpath, in PATH order, once each (the fallback when none was kept) */
  dirs: string[];
  /** the entries left out, as they were written, once each */
  leftOut: string[];
  /** nothing was kept: `dirs` is WORK_CHECK_PATH_FALLBACK */
  fallback: boolean;
}

/**
 * T-2026-12-09-001: the run's PATH holds only folders the profile lets it run system and toolchain programs from
 * (`programDirs`: workCheckProgramDirs, the profile's own list). In any other folder the sandbox can answer EPERM where
 * a program search expects ENOENT (the folder is reached through a link the profile cannot read, or it holds the
 * program), and Node's own search stops there: npm then exits 255 with no script run. An entry is judged and passed by
 * its realpath; one that is relative, does not resolve, holds `:`, or lies in a `never` dir (the roots, the Gnomon home,
 * the private dir, the checks' cache, the last-denied paths) is left out.
 */
export function workCheckPath(pathValue: string | undefined, programDirs: readonly string[], never: readonly string[]): WorkCheckPath {
  const dirs = new Set<string>();
  const leftOut = new Set<string>();
  for (const d of (pathValue ?? '').split(path.delimiter)) {
    if (!d) continue;
    let r: string | null = null;
    try {
      r = path.isAbsolute(d) ? realpathSync.native(d) : null;
    } catch {
      r = null;
    }
    if (r !== null && !r.includes(path.delimiter) && programDirs.some((p) => within(r, p)) && !never.some((n) => within(r, n))) dirs.add(r);
    else leftOut.add(d);
  }
  return { dirs: dirs.size ? [...dirs] : [...WORK_CHECK_PATH_FALLBACK], leftOut: [...leftOut], fallback: dirs.size === 0 };
}

export interface WorkCheckCargoInput {
  cargoHome: string;
  rustupHome: string;
  /** TEST SEAM: the developer dir lookup (default xcode-select -p, root ownership by lstat) */
  linker?: DeveloperDirSeams;
}

export interface WorkCheckLaunchPlan extends ChildLaunchPlan {
  profile: string;
  profileHash: string;
  cwd: string;
  /**
   * what the plan realpath'd, re-checked before the spawn. Aegis 825 §5: every grant too — `node` (the child node's
   * realpath), `toolchainIn` (each caller toolchain entry → its realpath) and `grants` (every read+exec dir the profile
   * names, each must still realpath to itself). `path`: the run's PATH folders, checked the same way.
   */
  pinned: Readonly<{ roots: readonly string[]; cwd: string; argv0: string; privateDir: string; node: string; toolchainIn: readonly (readonly [string, string])[]; grants: readonly string[]; path: readonly string[]; cargo?: Readonly<WorkCheckCargoPins>; execVia?: string; viteTempParent?: string }>;
  /** T-2026-12-09-001: the PATH entries the run does not get, and whether its PATH is the fallback (workCheckPath) */
  pathLeftOut: readonly string[];
  pathFallback: boolean;
  /**
   * v4 (Aegis 825 must-fix A): removes the pinned `<nearest node_modules>/.vite-temp` without following a link (true
   * when it is gone). runWorkCheck calls it before the spawn (refusing when it fails) and when the run ends (a failure
   * there is reported through WorkCheckRunOptions.onViteTempLeft, never swallowed). Async (Aegis 825 final pass):
   * the clear never holds the kernel's event loop. Absent when the plan has no carve-out.
   */
  clearViteTemp?: () => Promise<boolean>;
}

/**
 * v4 (Aegis 825 must-fix A): the run's NEAREST node_modules, the one vite writes its `.vite-temp` under: from the cwd up,
 * while inside a root, the first `node_modules` that stats as a directory (vite's own walk). It must be a real dir (not
 * a link) that realpaths to itself; a link there (vite would use it) or anything else answers null: no carve-out.
 */
export function workCheckNearestNodeModules(cwdReal: string, rootsReal: readonly string[]): string | null {
  for (let d = cwdReal; rootsReal.some((r) => within(d, r)); d = path.dirname(d)) {
    const nm = path.join(d, 'node_modules');
    let st;
    try {
      st = lstatSync(nm);
    } catch {
      if (d === path.dirname(d)) break;
      continue;
    }
    if (st.isSymbolicLink()) {
      let target;
      try {
        target = statSync(nm);
      } catch {
        target = null;
      }
      if (target?.isDirectory()) return null;
    } else if (st.isDirectory()) {
      try {
        return realpathSync.native(nm) === nm ? nm : null;
      } catch {
        return null;
      }
    }
    if (d === path.dirname(d)) break;
  }
  return null;
}

/** 8.2.5 (Aegis 825 §2): what a cargo plan pinned (re-checked before the spawn). */
export interface WorkCheckCargoPins {
  cargoHome: string;
  rustupHome: string;
  /** `<cache>/cargo` */
  shadow: string;
  /** Aegis 825 §3: the developer dir granted read+exec and named by DEVELOPER_DIR (absent: no linker grant) */
  developerDir?: string;
}

/**
 * Aegis 825 §2 (every family): whether a root holds a Cargo.toml, so its target dirs are write-denied. The root, then a
 * breadth-first look (no links followed; node_modules and .git skipped) bounded by WORK_CHECK_CARGO_SCAN_DIRS and
 * WORK_CHECK_CARGO_SCAN_DEPTH; past a bound, or on a read error, it answers true (fail closed: the deny costs a js
 * repo nothing but a dir named target).
 */
export function workCheckRootHoldsCargo(rootReal: string, maxDirs = WORK_CHECK_CARGO_SCAN_DIRS, maxDepth = WORK_CHECK_CARGO_SCAN_DEPTH): boolean {
  let level = [rootReal];
  let seen = 0;
  for (let depth = 0; level.length; depth++) {
    const next: string[] = [];
    for (const d of level) {
      if (++seen > maxDirs) return true;
      let ents;
      try {
        ents = readdirSync(d, { withFileTypes: true });
      } catch {
        return true;
      }
      for (const e of ents) {
        if (e.name.toLowerCase() === 'cargo.toml') return true;
        if (e.isDirectory() && !['node_modules', '.git'].includes(e.name.toLowerCase())) next.push(path.join(d, e.name));
      }
    }
    if (next.length && depth + 1 > maxDepth) return true;
    level = next;
  }
  return false;
}

const SANDBOX_EXEC = '/usr/bin/sandbox-exec';
const real = (d: string): string => (existsSync(d) ? realpathSync.native(d) : d);
const within = (p: string, dir: string): boolean => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);
const refuse = (why: string, detail: Record<string, unknown> = {}): never => {
  throw new LifecycleRefusal('sandbox-unavailable', why, { profile: 'work-check', ...detail });
};

/** The read+write denies rendered last: the Gnomon keys dir, the credential stores and the persistence paths. */
export function workCheckLastDenyPaths(userHomeReal: string, homeReal: string, realFn: (p: string) => string = (p) => p): string[] {
  const under = (rel: string): string => realFn(path.posix.join(userHomeReal, rel));
  return [...new Set([path.posix.join(homeReal, 'keys'), ...LOOP_CHECK_CREDENTIAL_STORES.map(under), ...PERSISTENCE_PATHS.map((x) => under(x.rel))])];
}

/**
 * Aegis 825 §4, the argv0 rule (also the node prefix): the read+exec grant for a program at `exeReal` (a realpath). Its
 * install prefix (two dirs up) when the program lies outside the user's home; under the home ONLY its own dir (a prefix
 * like ~/.cargo or ~/.local holds credentials and data), refused when that dir is the home itself. The result still goes
 * through assertNoProtectedGrant.
 */
export function workCheckExecGrant(exeReal: string, userHomeReal: string): string {
  if (!within(exeReal, userHomeReal)) return path.dirname(path.dirname(exeReal));
  const dir = path.dirname(exeReal);
  if (dir === userHomeReal || within(userHomeReal, dir)) refuse(`the program ${exeReal} lies directly in your home folder: a work check never grants it`, { exec: exeReal });
  return dir;
}

/**
 * 8.2.5 (Aegis 825 §2): make (or repair) the shadow CARGO_HOME `<cacheReal>/cargo` before EVERY run: a private real
 * dir of this uid whose `registry` and `git` are kernel-made symlinks to the realpaths of `<cargoReal>/registry` and
 * `<cargoReal>/git` (absent when the real one is absent). Anything else at those names (a run may write the cache) is
 * removed and re-made. Returns the shadow's path.
 */
export function makeCargoShadow(cacheReal: string, cargoReal: string): string {
  const dir = path.join(cacheReal, WORK_CHECK_CARGO_SHADOW);
  if (!privateDirOk(dir)) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { mode: 0o700 });
    if (!privateDirOk(dir)) refuse(`${dir} is not a private directory of this user`);
  }
  for (const n of WORK_CHECK_CARGO_LINKS) {
    const want = cargoLinkTarget(cargoReal, n);
    const at = path.join(dir, n);
    if (cargoLinkOk(at, want)) continue;
    rmSync(at, { recursive: true, force: true });
    if (want) symlinkSync(want, at);
  }
  if (!cargoShadowIntact(dir, cargoReal)) refuse(`the cargo shadow ${dir} could not be made`);
  return dir;
}

/** The re-check (plan and spawn): the shadow is a private real dir and each link names its real dir's realpath. */
export function cargoShadowIntact(dir: string, cargoReal: string): boolean {
  return privateDirOk(dir) && WORK_CHECK_CARGO_LINKS.every((n) => cargoLinkOk(path.join(dir, n), cargoLinkTarget(cargoReal, n)));
}

function cargoLinkTarget(cargoReal: string, n: string): string | null {
  try {
    return realpathSync.native(path.join(cargoReal, n));
  } catch {
    return null;
  }
}

function cargoLinkOk(at: string, want: string | null): boolean {
  try {
    const st = lstatSync(at);
    return want !== null && st.isSymbolicLink() && readlinkSync(at) === want;
  } catch {
    return want === null;
  }
}

function privateDirOk(dir: string): boolean {
  try {
    const st = lstatSync(dir);
    return !st.isSymbolicLink() && st.isDirectory() && (st.mode & 0o077) === 0 && (typeof process.getuid !== 'function' || st.uid === process.getuid());
  } catch {
    return false;
  }
}

/** Aegis 825 §2: why a cargo home (a realpath) cannot be granted: inside a root, or equal to or containing $HOME. */
export function workCheckCargoHomeRefusal(homeReal: string, rootsReal: readonly string[], userHomeReal: string): string | null {
  if (rootsReal.some((r) => within(homeReal, r))) return `${homeReal} lies inside a root`;
  if (within(userHomeReal, homeReal)) return `${homeReal} is your home folder or contains it`;
  return null;
}

/** A root at or above the user's home is never a work-check root (plan §B Grant checks). */
export function rootAboveHome(rootReal: string, userHomeReal: string): boolean {
  return within(userHomeReal, rootReal);
}

function darwinWorkCheck(i: WorkCheckLaunchInput, probe?: MacosProbe, sip?: SipProbe): WorkCheckLaunchPlan {
  const floor = darwinFloor(probe, sip);
  if (!floor.ok) refuse(floor.floor === 'sip' ? `the work-check profile needs System Integrity Protection enabled (have ${floor.have})` : `the work-check profile needs macOS ${floor.need}+ (have ${floor.have ?? 'unknown'})`, { floor: floor.floor, have: floor.have, need: floor.need });
  if (!existsSync(SANDBOX_EXEC)) refuse(`${SANDBOX_EXEC} is missing`);
  if (!i.argv.length || !path.isAbsolute(i.argv[0]!)) refuse('a work check execs an absolute, resolved argv0');
  if (!i.roots.length) refuse('a work check needs at least one root');
  const userHome = real(i.userHome ?? homedir());
  const homeReal = real(i.home);
  const nodeReal = realpathSync.native(i.nodePath ?? childNodePath());
  const rootsReal = [...new Set(i.roots.map((r) => realpathSync.native(r)))];
  const cwdReal = realpathSync.native(i.cwd);
  const argv0Real = realpathSync.native(i.argv[0]!);
  const privateReal = realpathSync.native(i.privateDir);
  const cacheReal = i.checkCache ? realpathSync.native(i.checkCache) : undefined;
  // the private dir is the ONE grant inside the Gnomon home: exactly <home>/sessions/<x>-wc<n>, a real dir
  if (path.dirname(privateReal) !== path.join(homeReal, 'sessions') || !WORK_CHECK_DIR_RE.test(path.basename(privateReal)) || lstatSync(i.privateDir).isSymbolicLink()) {
    refuse(`the work-check private dir must be ${path.join(homeReal, 'sessions', '<x>-wc<n>')} (got ${privateReal})`);
  }
  // Aegis H1: the checks' cache is the other grant inside the Gnomon home: exactly <home>/sessions/<x>-wccache, a real dir
  if (i.checkCache && (cacheReal === undefined || path.dirname(cacheReal) !== path.join(homeReal, 'sessions') || !WORK_CHECK_CACHE_RE.test(path.basename(cacheReal)) || lstatSync(i.checkCache).isSymbolicLink())) {
    refuse(`the work-check cache must be ${path.join(homeReal, 'sessions', '<x>-wccache')} (got ${cacheReal})`);
  }
  for (const r of rootsReal) if (rootAboveHome(r, userHome)) refuse(`the root ${r} is at or above your home folder`, { root: r });
  if (!rootsReal.some((r) => within(cwdReal, r))) refuse(`the working folder ${cwdReal} is not inside a root`, { cwd: cwdReal });
  if (rootsReal.some((r) => within(argv0Real, r))) refuse(`the program ${argv0Real} lies inside a root`, { exec: argv0Real });
  // the rustup proxy case: the PATH link named cargo that resolves to argv[0], outside every root
  let viaPin: string | undefined;
  if (i.execVia !== undefined) {
    const via = i.execVia;
    // Aegis 825 addendum must-fix (low): only a cargo plan names a program link, and never one whose dir lies in the
    // Gnomon home, the run's private dir or the checks' cache (a run could have planted it there)
    if (!i.cargo) refuse(`the program link ${via} is for a cargo check only`, { exec: argv0Real });
    const viaDir = path.isAbsolute(via) ? real(path.dirname(via)) : '';
    for (const d of [homeReal, privateReal, ...(cacheReal ? [cacheReal] : [])]) if (viaDir && within(viaDir, d)) refuse(`the program link ${via} lies inside ${d}`, { exec: argv0Real });
    const ok = path.isAbsolute(via) && path.basename(via) === 'cargo' && existsSync(via) && lstatSync(via).isSymbolicLink() && realpathSync.native(via) === argv0Real && !rootsReal.some((r) => within(viaDir, r));
    if (!ok) refuse(`the program link ${via} does not resolve to ${argv0Real} outside the roots`, { exec: argv0Real });
    viaPin = via;
  }
  // 8.2.5 Aegis 825 §2: the cargo homes (realpath'd once), never in a root, never $HOME or above; the shadow in the cache
  let cargo: WorkCheckCargoPins | undefined;
  if (i.cargo) {
    const cargoHome = realpathSync.native(i.cargo.cargoHome);
    const rustupHome = realpathSync.native(i.cargo.rustupHome);
    for (const h of [cargoHome, rustupHome]) {
      const why = workCheckCargoHomeRefusal(h, rootsReal, userHome);
      if (why) refuse(why, { cargo: h });
    }
    if (!cacheReal) refuse('a cargo check needs the checks\' own cache (its shadow CARGO_HOME lives there)');
    const shadow = path.join(cacheReal!, WORK_CHECK_CARGO_SHADOW);
    if (!cargoShadowIntact(shadow, cargoHome)) refuse(`the cargo shadow ${shadow} is not as the kernel made it`);
    cargo = { cargoHome, rustupHome, shadow };
  }
  // Aegis 825 §2-3: the cargo grants. read+exec <CARGO_HOME>/bin and <RUSTUP_HOME>/toolchains; read registry/ and git/
  // by realpath; the settings.toml literal; the developer dir when it passes §3 (plus the xcode_select link literal)
  const cargoExec: string[] = [];
  const cargoRead: string[] = [];
  const cargoLiteral: string[] = [];
  const cargoSecrets: string[] = [];
  if (cargo) {
    for (const d of [path.join(cargo.cargoHome, 'bin'), path.join(cargo.rustupHome, 'toolchains')]) if (existsSync(d)) cargoExec.push(real(d));
    for (const n of WORK_CHECK_CARGO_LINKS) if (existsSync(path.join(cargo.cargoHome, n))) cargoRead.push(real(path.join(cargo.cargoHome, n)));
    const settings = path.join(cargo.rustupHome, 'settings.toml');
    if (existsSync(settings)) cargoLiteral.push(settings, real(settings));
    // measured (B2 probe): cargo and rustup link the system libcurl, whose LibreSSL init reads this file at startup and
    // exits when it cannot ("Auto configuration failed"); root-owned system config, no secret. Read literal only. Needs Aegis sign-off.
    cargoLiteral.push(WORK_CHECK_OPENSSL_CNF);
    // Aegis 825 addendum (b): the Command Line Tools first; an Xcode app's dir is never granted (no linker grant here)
    const dev = selectWorkCheckDeveloperDir(rootsReal, userHome, i.cargo!.linker);
    // Aegis 825 final pass (defense in depth): an unoffered selection (an Xcode app's dir) refuses the plan here too,
    // not only at the offer gate
    if (dev.dir === null && dev.unoffered) refuse(dev.why);
    if (dev.dir) {
      cargo.developerDir = dev.dir;
      cargoExec.push(dev.dir);
      cargoLiteral.push(WORK_CHECK_XCODE_SELECT_LINK);
    }
    for (const b of [cargo.cargoHome, i.cargo!.cargoHome, cargo.shadow]) for (const n of WORK_CHECK_CARGO_SECRETS) cargoSecrets.push(path.join(b, n), real(path.join(b, n)));
  }
  // the argv0 rule for a program inside the cargo home: only <CARGO_HOME>/bin, never the home (it holds the secrets)
  const argv0Grant = cargo && within(argv0Real, cargo.cargoHome) ? path.dirname(argv0Real) : workCheckExecGrant(argv0Real, userHome);
  if (cargo && within(argv0Real, cargo.cargoHome) && argv0Grant !== real(path.join(cargo.cargoHome, 'bin'))) refuse(`the program ${argv0Real} is in the cargo home but not in its bin`, { exec: argv0Real });
  const lastDeny = workCheckLastDenyPaths(userHome, homeReal, real);
  const keys = path.join(homeReal, 'keys');
  const creds = LOOP_CHECK_CREDENTIAL_STORES.map((c) => real(path.join(userHome, ...c.split('/'))));
  // toolchain: the node install and argv0's install (Aegis 825 §4: their prefix outside $HOME, only their own dir under
  // it, refused directly in it), plus the caller's per-family dirs
  // a Homebrew node: the brew prefix's code dirs only (Aegis 8.2.4 L3: never var/ or etc/, which hold data and config)
  const brew = ((parts) => (parts.indexOf('Cellar') > 0 ? WORK_CHECK_BREW_DIRS.map((d) => path.join(parts.slice(0, parts.indexOf('Cellar')).join(path.sep) || path.sep, d)).filter(existsSync) : []))(nodeReal.split(path.sep));
  // argv0's runtime dirs (<prefix>/lib) only when its prefix is granted (outside $HOME)
  const argv0Runtime = within(argv0Real, userHome) || (cargo && within(argv0Real, cargo.cargoHome)) ? [] : nodeRuntimeDirs(argv0Real).filter(existsSync).map(real);
  const toolchainIn = (i.toolchain ?? []).map((t) => [t, real(t)] as const);
  const toolchainReal = [...new Set([workCheckExecGrant(nodeReal, userHome), ...brew, argv0Grant, ...argv0Runtime, ...toolchainIn.map(([, r]) => r), ...cargoExec])];
  assertNoProtectedGrant(rootsReal, [userHome, homeReal], [keys, homeReal, ...creds]);
  assertNoProtectedGrant([...toolchainReal, ...nodeRuntimeDirs(nodeReal).map(real)], [userHome, homeReal], [keys, homeReal, ...creds]);
  assertNoProtectedGrant([privateReal, ...(cacheReal ? [cacheReal] : [])], [userHome], [keys, ...creds]);
  // the cargo reads: never $HOME, the Gnomon home or a credential store, and never a cargo secret
  assertNoProtectedGrant([...cargoRead, ...cargoLiteral], [userHome, homeReal, ...cargoSecrets], [keys, homeReal, ...creds]);
  // Aegis 825 §2 (every family): a root holding a Cargo.toml gets its target dirs write-denied
  const cargoTargetRootsReal = rootsReal.filter((r) => workCheckRootHoldsCargo(r));
  // v4 (Aegis 825 must-fix A): the carve-out names only the run's nearest node_modules (pinned; none: no carve-out)
  const viteTempParent = workCheckNearestNodeModules(cwdReal, rootsReal) ?? undefined;
  for (const e of [argv0Real, nodeReal]) for (const f of [homeReal, ...lastDeny]) if (within(e, f)) refuse(`the work-check profile would exec ${e}, inside ${f}`, { exec: e });
  let profile = '';
  try {
    profile = workCheckProfileSbpl({ nodeReal, rootsReal, privateReal, ...(cacheReal ? { cacheReal } : {}), toolchainReal, homeReal, denyWrite: i.denyWrite ?? [], lastDenyReal: [...lastDeny, ...cargoSecrets], execDenyReal: WORK_CHECK_EXEC_DENY.map(real), readReal: cargoRead, readLiteralReal: [...new Set(cargoLiteral)], cargoTargetRootsReal, execReal: cargo ? [path.join(cacheReal!, WORK_CHECK_CARGO_TARGET)] : [], ...(viteTempParent ? { viteTempParentReal: viteTempParent } : {}) });
  } catch (err) {
    if (err instanceof WorkCheckSbplError) refuse(err.message);
    throw err;
  }
  const runPath = workCheckPath(i.env.PATH, workCheckProgramDirs(toolchainReal), [...rootsReal, homeReal, privateReal, ...(cacheReal ? [cacheReal] : []), ...lastDeny, ...cargoSecrets]);
  const env: Record<string, string> = { ...i.env, PATH: runPath.dirs.join(path.delimiter), HOME: path.join(privateReal, 'home'), TMPDIR: `${path.join(privateReal, 'tmp')}/` };
  delete env.NODE_OPTIONS;
  // the cargo env is the plan's alone (Aegis 825 §2): set from the pinned realpaths for cargo, dropped for every other family
  for (const k of WORK_CHECK_CARGO_ENV) delete env[k];
  if (cargo) {
    Object.assign(env, { CARGO_HOME: cargo.shadow, CARGO_TARGET_DIR: path.join(cacheReal!, WORK_CHECK_CARGO_TARGET), RUSTUP_HOME: cargo.rustupHome, RUSTUP_AUTO_INSTALL: '0', CARGO_NET_OFFLINE: 'true' });
    if (cargo.developerDir) env.DEVELOPER_DIR = cargo.developerDir;
  }
  // Aegis H1: the tools' cache variables name the checks' own cache, whatever the caller built (fail closed: with no
  // cache they are dropped, so a tool falls back to the private HOME, never to the session's cache)
  for (const [k, sub] of Object.entries(SESSION_CACHE_ENV)) {
    if (cacheReal) env[k] = path.join(cacheReal, sub);
    else delete env[k];
  }
  return {
    command: SANDBOX_EXEC,
    args: ['-p', profile, viaPin ?? argv0Real, ...i.argv.slice(1)],
    env,
    cwd: cwdReal,
    sandbox: 'full',
    profile,
    pathLeftOut: Object.freeze(runPath.leftOut),
    pathFallback: runPath.fallback,
    profileHash: `sha256:${createHash('sha256').update(profile).digest('hex')}`,
    pinned: Object.freeze({ roots: Object.freeze(rootsReal), cwd: cwdReal, argv0: argv0Real, privateDir: privateReal, node: nodeReal, toolchainIn: Object.freeze(toolchainIn), grants: Object.freeze([...toolchainReal]), path: Object.freeze(runPath.dirs), ...(cargo ? { cargo: Object.freeze(cargo) } : {}), ...(viaPin ? { execVia: viaPin } : {}), ...(viteTempParent ? { viteTempParent } : {}) }),
    ...(viteTempParent ? { clearViteTemp: () => clearViteTemp(viteTempParent) } : {}),
  };
}

/** Platform registry of work-check sandbox backends (G-WIN-05). linux and win32: none in 8.2.4. */
export const WORK_CHECK_BACKENDS: Readonly<Partial<Record<string, (i: WorkCheckLaunchInput, probe?: MacosProbe, sip?: SipProbe) => WorkCheckLaunchPlan>>> = Object.freeze({
  darwin: darwinWorkCheck,
});

/** The machine half of AUTO_WORK_OFF_REASONS (8.2.5:auto-work, arky-825 §2): why contained checks cannot run here. */
export type WorkCheckMachineReason = Extract<AutoWorkOffReason, 'platform' | 'macos-version' | 'sip' | 'no-sandbox-exec'>;

/**
 * Whether contained checks can run here at all, and if not the FIRST machine reason (`status.autoWork{available,
 * why}`): no backend for the platform, then the darwin floor (macOS version, then SIP), then sandbox-exec missing.
 * Fail closed: a probe that throws reads as its floor not met.
 */
export function workCheckAvailability(platform: string = process.platform, probe?: MacosProbe, sip?: SipProbe, sandboxExec: string = SANDBOX_EXEC): { available: true } | { available: false; why: WorkCheckMachineReason } {
  if (!WORK_CHECK_BACKENDS[platform]) return { available: false, why: 'platform' };
  let floor: ReturnType<typeof darwinFloor>;
  try {
    floor = darwinFloor(probe, sip);
  } catch {
    return { available: false, why: 'macos-version' };
  }
  if (!floor.ok) return { available: false, why: floor.floor === 'sip' ? 'sip' : 'macos-version' };
  if (!existsSync(sandboxExec)) return { available: false, why: 'no-sandbox-exec' };
  return { available: true };
}

/** Whether contained checks can run here at all (`status.autoWork.available`): a backend, its floor and sandbox-exec. */
export function workCheckAvailable(platform: string = process.platform, probe?: MacosProbe, sip?: SipProbe): boolean {
  return workCheckAvailability(platform, probe, sip).available;
}

/** The launch plan for a work check on `platform`; refuses `sandbox-unavailable` where no profile can be applied. */
export function workCheckLaunchPlan(i: WorkCheckLaunchInput, platform: string = process.platform, probe?: MacosProbe, sip?: SipProbe): WorkCheckLaunchPlan {
  const backend = WORK_CHECK_BACKENDS[platform];
  if (!backend) return refuse(`no work-check sandbox profile on ${platform} (auto-work is macOS-only in 8.2.4)`, { platform });
  return backend(i, probe, sip);
}

/**
 * Make the run's private dir `<home>/sessions/<x>-wc<n>` fresh (0700, with `home/` and `tmp/` inside, each 0700). Any
 * existing entry at that name (a leftover, a link) is removed first; the result must be a real dir of this uid.
 */
export function makeWorkCheckDir(home: string, x: string, n: number): string {
  const name = `${x}-wc${n}`;
  if (!WORK_CHECK_DIR_RE.test(name)) refuse(`not a work-check dir name: ${JSON.stringify(name)}`);
  const sessions = path.join(home, 'sessions');
  mkdirSync(sessions, { recursive: true, mode: 0o700 });
  const dir = path.join(sessions, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { mode: 0o700 });
  for (const s of ['home', 'tmp']) mkdirSync(path.join(dir, s), { mode: 0o700 });
  const st = lstatSync(dir);
  if (st.isSymbolicLink() || !st.isDirectory() || (st.mode & 0o077) !== 0 || (typeof process.getuid === 'function' && st.uid !== process.getuid())) refuse(`${dir} is not a private directory of this user`);
  return dir;
}

/** Where a session's contained checks keep their tool cache (Aegis H1): `<home>/sessions/<x>-wccache`. */
export function workCheckCachePath(home: string, x: string): string {
  const name = `${x}-wccache`;
  if (!WORK_CHECK_CACHE_RE.test(name)) refuse(`not a work-check cache name: ${JSON.stringify(name)}`);
  return path.join(home, 'sessions', name);
}

/**
 * Make (or keep) the session's contained-check cache `<home>/sessions/<x>-wccache` (Aegis H1). It persists across the
 * session's runs (it is a cache) and is removed at session close. Checked before EVERY run: a run may write inside it,
 * so anything that is not a private real dir of this uid (a link a run left at its name, a loosened mode) is removed
 * and the dir made fresh.
 */
export function makeWorkCheckCache(home: string, x: string): string {
  const dir = workCheckCachePath(home, x);
  mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 });
  const ok = (): boolean => {
    try {
      const st = lstatSync(dir);
      return !st.isSymbolicLink() && st.isDirectory() && (st.mode & 0o077) === 0 && (typeof process.getuid !== 'function' || st.uid === process.getuid());
    } catch {
      return false;
    }
  };
  if (!ok()) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { mode: 0o700 });
    if (!ok()) refuse(`${dir} is not a private directory of this user`);
  }
  return dir;
}

export interface WorkCheckRunInput extends Omit<WorkCheckLaunchInput, 'privateDir' | 'checkCache'> {
  /** the session's short id: the `<x>` in `<x>-wc<n>` */
  sessionShort: string;
  /** the run's index in the session: the `<n>` */
  index: number;
  /** default WORK_CHECK_TIMEOUT_MS */
  timeoutMs?: number;
  /** what reaches the agent of stdout and of stderr (default WORK_CHECK_OUTPUT_MAX) */
  outputMax?: number;
}

export interface WorkCheckResult {
  exitCode: number;
  timedOut: boolean;
  ms: number;
  /** capped (EXEC_OUTPUT_CAP) then redacted (redactOutput): tool output, never instructions, never logged */
  stdout: string;
  stderr: string;
  profileHash: string;
  /** T-2026-12-09-001: the PATH entries the run did not get, and whether its PATH was the fallback (workCheckPath) */
  pathLeftOut?: readonly string[];
  pathFallback?: boolean;
}

/** The run's automatic pass no longer held right before the spawn (WorkCheckRunOptions.still): nothing ran. */
export class WorkCheckHeld extends Error {
  constructor() {
    super('the run mode is stricter now: nothing was run');
    this.name = 'WorkCheckHeld';
  }
}

export interface WorkCheckRunOptions {
  platform?: string;
  probe?: MacosProbe;
  sip?: SipProbe;
  /**
   * Aegis 825 final pass: called with `<node_modules>/.vite-temp` when the run-end clear could not remove it (or the
   * pinned node_modules moved so it could not be reached). The caller tells the person (#auto-work pauses with that
   * path): a later unsandboxed vitest there could load what the run left.
   */
  onViteTempLeft?: (viteTemp: string) => void | Promise<void>;
  /**
   * T-2026-12-23-003: an automatic pass's last look at the run mode, asked right before the spawn with nothing awaited in
   * between. False: nothing runs and WorkCheckHeld is thrown.
   */
  still?: () => boolean;
  /** test seam: the runner (default execContained: argv, no shell, its own group, capped, group SIGKILL at exit and timeout) */
  exec?: Exec;
  /** Aegis M1: the spawned leader, for the kernel's DaemonChildren (kind 'work-check'), so a daemon stop kills its group */
  onSpawn?: (child: ChildProcess) => void;
}

export interface ContainedExecOptions {
  cwd: string;
  env: Record<string, string>;
  timeoutMs: number;
  /** default WORK_CHECK_EXIT_GRACE_MS */
  graceMs?: number;
  onSpawn?: (child: ChildProcess) => void;
}

/**
 * Aegis M1: the work-check runner. argv only (no shell), spawned `detached` so the check leads its own process group.
 * Resolves on the leader's `exit` (plus graceMs for the pipes to drain), or earlier on `close`; the group is SIGKILLed
 * when the leader exits and at the timeout, and the pipes are destroyed at resolve, so a background grandchild that
 * holds stdout can neither keep the run (and its repo's busy slot) open nor keep running after it. Output capped at
 * EXEC_OUTPUT_CAP. Fail closed: a failed group kill falls back to killing the leader.
 */
export function execContained(bin: string, args: readonly string[], o: ContainedExecOptions): Promise<ExecResult> {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let timedOut = false;
    let done = false;
    let code: number | null = null;
    let child: ChildProcess;
    try {
      child = spawn(bin, [...args], { cwd: o.cwd, env: o.env, shell: false, detached: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      resolve({ code: -1, stdout: '', stderr: String((e as Error).message ?? e), timedOut: false });
      return;
    }
    const pgid = child.pid;
    // Aegis 824 L4: once the group answered ESRCH it is empty; a later signal to that pgid could reach a reused group
    let groupGone = false;
    const killGroup = (): void => {
      if (pgid === undefined || groupGone) return;
      try {
        process.kill(-pgid, 'SIGKILL');
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ESRCH') groupGone = true;
      }
    };
    let grace: NodeJS.Timeout | undefined;
    const finish = (): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (grace) clearTimeout(grace);
      killGroup();
      child.stdout?.destroy();
      child.stderr?.destroy();
      resolve({ code: code ?? -1, stdout: out, stderr: err, timedOut });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }, o.timeoutMs);
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (d: string) => {
      if (out.length < EXEC_OUTPUT_CAP) out += d.slice(0, EXEC_OUTPUT_CAP - out.length);
    });
    child.stderr?.on('data', (d: string) => {
      if (err.length < EXEC_OUTPUT_CAP) err += d.slice(0, EXEC_OUTPUT_CAP - err.length);
    });
    child.on('error', (e) => {
      err += String(e.message ?? e);
      finish();
    });
    child.on('exit', (c) => {
      code = typeof c === 'number' ? c : -1;
      // the leader is done: whatever it left in its group dies now; the pipes get graceMs to drain what was written
      killGroup();
      grace = setTimeout(finish, o.graceMs ?? WORK_CHECK_EXIT_GRACE_MS);
    });
    child.on('close', () => {
      if (code === null) code = typeof child.exitCode === 'number' ? child.exitCode : -1;
      finish();
    });
    if (pgid !== undefined) o.onSpawn?.(child);
  });
}

/**
 * Run one argv under the work-check profile: make the private dir, plan (realpath once), re-check the pins, spawn,
 * cap and redact, remove the private dir. Throws LifecycleRefusal('sandbox-unavailable') before any spawn when the
 * profile cannot be applied or a pin moved.
 */
export async function runWorkCheck(i: WorkCheckRunInput, o: WorkCheckRunOptions = {}): Promise<WorkCheckResult> {
  const platform = o.platform ?? process.platform;
  if (!WORK_CHECK_BACKENDS[platform]) refuse(`no work-check sandbox profile on ${platform} (auto-work is macOS-only in 8.2.4)`, { platform });
  const dir = makeWorkCheckDir(i.home, i.sessionShort, i.index);
  // v4 (Aegis 825 must-fix A): set once the plan pinned a .vite-temp parent; the finally clears it again
  let viteTempEnd: (() => Promise<boolean>) | undefined;
  let viteTempPath = '';
  try {
    const { sessionShort: _s, index: _n, timeoutMs, outputMax, ...launch } = i;
    const checkCache = makeWorkCheckCache(i.home, i.sessionShort);
    // Aegis 825 §2: the shadow CARGO_HOME is re-made and its links re-checked before every cargo run
    if (i.cargo) makeCargoShadow(realpathSync.native(checkCache), realpathSync.native(i.cargo.cargoHome));
    const plan = workCheckLaunchPlan({ ...launch, privateDir: dir, checkCache }, platform, o.probe, o.sip);
    // Aegis: realpath once, re-check before the spawn
    const moved = (p: string, want: string): boolean => {
      try {
        return realpathSync.native(p) !== want;
      } catch {
        return true;
      }
    };
    const roots = [...new Set(i.roots.map((r) => realpathSync.native(r)))];
    // Aegis 825 §5: the grants too (the child node, each caller toolchain entry, every read+exec dir the profile names)
    const grantMoved = moved(i.nodePath ?? childNodePath(), plan.pinned.node) || plan.pinned.toolchainIn.some(([from, to]) => moved(from, to)) || plan.pinned.grants.some((g) => moved(g, g)) || plan.pinned.path.some((d) => moved(d, d));
    // Aegis 825 §2: the cargo homes, the shadow's links and the exec link too; the addendum: the developer dir by the SAME
    // CLT-first selection (not only the pinned dir re-validated), so a change of choice in between refuses
    const c = plan.pinned.cargo;
    const cargoMoved = c !== undefined && (moved(i.cargo!.cargoHome, c.cargoHome) || moved(i.cargo!.rustupHome, c.rustupHome) || !cargoShadowIntact(c.shadow, c.cargoHome) || (selectWorkCheckDeveloperDir(plan.pinned.roots, realpathSync.native(i.userHome ?? homedir()), i.cargo!.linker).dir ?? undefined) !== c.developerDir);
    const viaMoved = plan.pinned.execVia !== undefined && (moved(plan.pinned.execVia, plan.pinned.argv0) || !lstatSync(plan.pinned.execVia).isSymbolicLink());
    // v4: the nearest node_modules is still the pinned one (a real dir that realpaths to itself), or still none
    const vp = plan.pinned.viteTempParent;
    const viteMoved = (workCheckNearestNodeModules(plan.pinned.cwd, plan.pinned.roots) ?? undefined) !== vp;
    if (roots.length !== plan.pinned.roots.length || roots.some((r, k) => r !== plan.pinned.roots[k]) || moved(i.cwd, plan.pinned.cwd) || moved(i.argv[0]!, plan.pinned.argv0) || moved(dir, plan.pinned.privateDir) || lstatSync(dir).isSymbolicLink() || lstatSync(checkCache).isSymbolicLink() || grantMoved || cargoMoved || viaMoved || viteMoved) {
      refuse('a work-check path moved between the plan and the spawn');
    }
    // v4: the run starts with no .vite-temp (nothing a run or anyone left is there); it is removed again at the end
    if (vp !== undefined && plan.clearViteTemp) {
      const clear = plan.clearViteTemp;
      // only while the pinned node_modules is still that real dir (a run may have moved an ancestor away: then it is
      // reported as left, the kernel cannot say what is there)
      viteTempPath = path.join(vp, '.vite-temp');
      viteTempEnd = async () => realOf(vp) === vp && (await clear());
      if (!(await clear())) refuse(`could not remove ${path.join(vp, '.vite-temp')} before the run`);
    }
    const t0 = Date.now();
    const runOpts = { cwd: plan.cwd, env: plan.env, timeoutMs: timeoutMs ?? WORK_CHECK_TIMEOUT_MS };
    if (o.still && !o.still()) throw new WorkCheckHeld();
    const r = await (o.exec ? o.exec(plan.command, plan.args, runOpts) : execContained(plan.command, plan.args, { ...runOpts, ...(o.onSpawn ? { onSpawn: o.onSpawn } : {}) }));
    const max = outputMax ?? WORK_CHECK_OUTPUT_MAX;
    return { exitCode: r.code, timedOut: r.timedOut, ms: Date.now() - t0, stdout: redactOutput(r.stdout, max), stderr: redactOutput(r.stderr, max), profileHash: plan.profileHash, pathLeftOut: plan.pathLeftOut, pathFallback: plan.pathFallback };
  } finally {
    if (viteTempEnd) {
      let cleared = false;
      try {
        cleared = await viteTempEnd();
      } catch {
        cleared = false;
      }
      // Aegis 825 final pass: never swallowed; the next run's pre-spawn clear refuses too
      if (!cleared) {
        try {
          await o.onViteTempLeft?.(viteTempPath);
        } catch {
          /* the caller's report failed: the next run still refuses */
        }
      }
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

/** realpath, or null (the run-end .vite-temp check). */
function realOf(p: string): string | null {
  try {
    return lstatSync(p).isDirectory() ? realpathSync.native(p) : null;
  } catch {
    return null;
  }
}

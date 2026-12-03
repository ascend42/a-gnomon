/**
 * @symbol #auto-work
 *
 * #auto-work, the classifier (8.2.4 plan §B "The classifier, #auto-work"; TD-2026-11-30-560 F3). A PURE function
 * from the structured input of the kernel verb `gnomon_check` — `{command: test|build|lint|typecheck|run, script?,
 * args?, cwd?, family?}`, never a shell string — to the exact argv, env and cwd the kernel will spawn inside the
 * #work-check profile, or a refusal carrying one closed `WORK_CHECK_REASONS` value. The kernel builds argv; the
 * model only names what it wants. Default deny, fail closed: anything not named below is `bad-input`.
 *
 * Families (F3; `WORK_CHECK_FAMILIES`):
 *   js     `<pm> test` or `<pm> run <script>`. The pm (npm, pnpm, yarn, bun) comes from the ROOT's lockfile only
 *          (none, or two different ones, refuses). The script must match SCRIPT_RE and exist in the package.json npm
 *          would use (the nearest one from the cwd up to its root; the root's own when the cwd is the root). Extra
 *          arguments are positional path words only (npm forwards them to the script; `--` is refused, so no flag
 *          can reach npm itself). bun runs `bun run test` (bare `bun test` is bun's own runner, not the script).
 *   npx    `npx --no-install tsc|vitest|eslint`, each with a closed flag list (no config, plugin, root or output
 *          option: a config file is code the tool loads).
 *   cargo  `cargo test|build|check|clippy --offline --locked` with a closed flag list (no --config, -Z, --target-dir).
 *          8.2.5 (Aegis 825 §2): --locked is forced (Cargo.lock is not gate-class); the context's cargoHome and
 *          rustupHome (realpath'd once, cargoHomesOf) must lie outside every root and neither equal nor contain $HOME;
 *          the env names the checks' own shadow CARGO_HOME `<cacheDir>/cargo` (the kernel makes it, #work-check),
 *          CARGO_TARGET_DIR `<cacheDir>/cargo-target` (never `<root>/target`), RUSTUP_HOME, RUSTUP_AUTO_INSTALL=0 and
 *          CARGO_NET_OFFLINE. A rustup proxy argv0 (`cargo` → `rustup`) keeps its realpath as argv[0] and names the
 *          PATH hit as `via` (rustup picks its tool by the name it was run as; the kernel pins both).
 *   go     `go test|build|vet` (`./...` when no package is named) with GOFLAGS=-mod=readonly GOPROXY=off and
 *          GOTOOLCHAIN=local; package patterns are `.` or `./…` only; no -exec/-toolexec/-overlay/-modfile/-o.
 *
 * Every argument: printable ASCII, at most AUTO_WORK_MAX_ARGS of them, `--` refused outright, and each passes
 * argMatchRefusal (#prefix-policy: no CHDIR/config option, no path leaving the roots, no gate-class path).
 * argv0: looked up on the session PATH, skipping PATH dirs inside a root, and its REALPATH must lie outside every
 * root (a symlink from a PATH dir into a root refuses; the search never continues past a hit). argv[0] is that
 * realpath, so a swap after classification cannot change which file the kernel names.
 * cwd (K1): a root or a directory inside one, by realpath; a root that is the user's home, above it or the
 * filesystem root refuses `home-root`.
 * env: built here, never inherited: PATH minus dirs inside the roots, the private HOME and TMPDIR the kernel made,
 * SESSION_CACHE_ENV under the session cache, CI=1, npm_config_offline=true; NODE_OPTIONS is never set.
 *
 * `bashCheckOf` is the Bash steer's matcher (F1, wired by B3): a Bash command string that is ONE literal simple
 * command (simpleArgv: no ; && || |, no $( or backticks, no VAR= assignment, no redirection) naming a family is
 * mapped to the structured input it would be; `env`, paths as argv0 and anything else read null.
 *
 * Residual (Aegis): the classifier is NOT the boundary — containment is (Aegis floor §4). A test script is repo
 * code; the profile, not this file, decides what it can reach.
 */
import * as fs from 'node:fs';
import { homedir } from 'node:os';
import * as path from 'node:path';
import type { WorkCheckFamily, WorkCheckReason } from '@a-company/gnomon-contracts';
import { SESSION_CACHE_ENV } from '../manifest/policy.js';
import { isHomeOrAbove } from '../broker/run-mode.js';
import { argMatchRefusal } from './prefix-policy.js';
import { simpleArgv } from './shell-readonly.js';
import { selectWorkCheckDeveloperDir, type DeveloperDirSeams } from '../../platform/darwin/work-check-linker.js';

export const AUTO_WORK_COMMANDS = ['test', 'build', 'lint', 'typecheck', 'run'] as const;
export type AutoWorkCommand = (typeof AUTO_WORK_COMMANDS)[number];
/** An allowlisted package.json script name (TD-2026-11-30-560 F3). */
export const SCRIPT_RE = /^(test|build|lint|typecheck|check|tsc)(:[a-z0-9_-]{1,32})?$/;
export const AUTO_WORK_MAX_ARGS = 32;
export const AUTO_WORK_MAX_ARG_LEN = 1024;
export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';
/** Root lockfile → package manager (the model never picks the pm). */
export const LOCKFILE_PM: Readonly<Record<string, PackageManager>> = Object.freeze({
  'package-lock.json': 'npm',
  'npm-shrinkwrap.json': 'npm',
  'pnpm-lock.yaml': 'pnpm',
  'yarn.lock': 'yarn',
  'bun.lockb': 'bun',
  'bun.lock': 'bun',
});
export const NPX_TOOLS = ['tsc', 'vitest', 'eslint'] as const;
export type NpxTool = (typeof NPX_TOOLS)[number];
export const CARGO_SUBS = ['test', 'build', 'check', 'clippy'] as const;
export const GO_SUBS = ['test', 'build', 'vet'] as const;

export interface AutoWorkInput {
  command: AutoWorkCommand;
  /** js: the package.json script; npx: the tool (tsc|vitest|eslint). */
  script?: string;
  args?: readonly string[];
  /** absolute, or relative to the first root; default the first root */
  cwd?: string;
  /** which toolchain, when the root has more than one manifest (else detected) */
  family?: WorkCheckFamily;
}

/** The filesystem reads the classifier makes (injectable; default node:fs). */
export interface AutoWorkFs {
  readText(p: string): string | null;
  realpath(p: string): string | null;
  isFile(p: string): boolean;
}

export interface AutoWorkContext {
  /** the session roots */
  roots: readonly string[];
  /** the session PATH, in order */
  pathDirs: readonly string[];
  /** the run's private HOME and TMPDIR (made 0700 by the kernel) */
  home: string;
  tmpdir: string;
  /** the session's Gnomon-made tool cache dir (SESSION_CACHE_ENV values are subdirs of it) */
  cacheDir: string;
  /** the human's home, for the home-root refusal (default os.homedir()) */
  userHome?: string;
  /**
   * 8.2.5 (Aegis 825 §2), the cargo family only: the real CARGO_HOME and RUSTUP_HOME (cargoHomesOf: the kernel env or
   * ~/.cargo, ~/.rustup, realpath'd once). Absent ⇒ a cargo check refuses `unavailable`.
   */
  cargoHome?: string;
  rustupHome?: string;
  /**
   * 8.2.5 (Aegis 825 addendum (b)), darwin cargo only. TEST SEAM: the developer dir lookup (default the CLT, then
   * xcode-select -p). A Mac whose only developer dir is an Xcode app's refuses cargo `unavailable`.
   */
  linker?: DeveloperDirSeams;
  platform?: NodeJS.Platform;
  fs?: AutoWorkFs;
}

export type AutoWorkVerdict =
  | { ok: true; family: WorkCheckFamily; argv: string[]; env: Record<string, string>; cwd: string; root: string; pm?: PackageManager; via?: string }
  | { ok: false; why: WorkCheckReason; detail: string };

export const nodeAutoWorkFs: AutoWorkFs = {
  readText: (p) => {
    try {
      return fs.readFileSync(p, 'utf8');
    } catch {
      return null;
    }
  },
  realpath: (p) => {
    try {
      return fs.realpathSync.native(p);
    } catch {
      return null;
    }
  },
  isFile: (p) => {
    try {
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  },
};

const refuse = (why: WorkCheckReason, detail: string): AutoWorkVerdict => ({ ok: false, why, detail });
const PRINTABLE = /^[\x21-\x7e]+$/;
const LITERAL = /^[\x20-\x7e]{1,256}$/;
const ARG_RE = /^[\x20-\x7e]+$/;

function insideOf(root: string, p: string, platform: NodeJS.Platform): boolean {
  const fold = platform === 'darwin' || platform === 'win32' ? (s: string) => s.toLowerCase() : (s: string) => s;
  const rel = path.relative(fold(root), fold(p));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/* ── per-family flag lists (closed) ───────────────────────────────────────── */

/** bool: a switch; lit: a literal value; int: digits; path: a path inside the roots; one-of: a fixed set */
type FlagKind = 'bool' | 'lit' | 'int' | 'path' | readonly string[];
interface ToolSpec {
  flags: Readonly<Record<string, FlagKind>>;
  /** what a positional word may be */
  positional: 'none' | 'path' | 'lit' | 'gopkg';
  /** Go-style flags: single dash, `-flag=v` or `-flag v` */
  single?: boolean;
}

const VITEST_SUBS = new Set(['run']);
export const TOOL_SPECS: Readonly<Record<string, ToolSpec>> = Object.freeze({
  js: { flags: {}, positional: 'path' },
  tsc: { flags: { '--noEmit': 'bool', '--pretty': 'bool', '--build': 'bool', '-b': 'bool', '--project': 'path', '-p': 'path', '--incremental': 'bool', '--listFilesOnly': 'bool' }, positional: 'none' },
  vitest: { flags: { '--run': 'bool', '-t': 'lit', '--testNamePattern': 'lit', '--passWithNoTests': 'bool', '--bail': 'int', '--reporter': ['default', 'verbose', 'dot', 'basic', 'json'], '--silent': 'bool', '--no-color': 'bool' }, positional: 'path' },
  eslint: { flags: { '--quiet': 'bool', '--max-warnings': 'int', '--format': ['stylish', 'json'], '-f': ['stylish', 'json'], '--no-color': 'bool' }, positional: 'path' },
  cargo: { flags: { '--workspace': 'bool', '--all-targets': 'bool', '--lib': 'bool', '--bins': 'bool', '--tests': 'bool', '--release': 'bool', '--locked': 'bool', '--frozen': 'bool', '-p': 'lit', '--package': 'lit', '--features': 'lit', '--all-features': 'bool', '--no-default-features': 'bool', '-q': 'bool', '--quiet': 'bool', '-v': 'bool', '--verbose': 'bool', '--no-fail-fast': 'bool' }, positional: 'none' },
  'cargo-test': { flags: {}, positional: 'lit' },
  go: { flags: { '-v': 'bool', '-race': 'bool', '-short': 'bool', '-cover': 'bool', '-run': 'lit', '-count': 'int', '-timeout': 'lit', '-failfast': 'bool', '-json': 'bool' }, positional: 'gopkg', single: true },
});

function checkArgs(args: readonly string[], specs: readonly ToolSpec[], roots: readonly string[], skipFirst?: ReadonlySet<string>): string | null {
  const flags: Record<string, FlagKind> = {};
  for (const s of specs) Object.assign(flags, s.flags);
  const positional = specs.map((s) => s.positional).find((p) => p !== 'none') ?? 'none';
  const single = specs.some((s) => s.single);
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (i === 0 && skipFirst?.has(a)) continue;
    if (a.startsWith('-')) {
      const eq = a.indexOf('=');
      const name = eq > 0 && (single || a.startsWith('--')) ? a.slice(0, eq) : a;
      const kind = flags[name];
      if (kind === undefined) return `${name}: not an allowed option`;
      if (kind === 'bool') {
        if (eq > 0 && name !== a) return `${name}: takes no value`;
        continue;
      }
      let v: string;
      if (eq > 0 && name !== a) v = a.slice(eq + 1);
      else {
        if (i + 1 >= args.length) return `${name}: needs a value`;
        v = args[++i]!;
      }
      const bad = valueBad(kind, v, roots);
      if (bad) return `${name}: ${bad}`;
      continue;
    }
    if (positional === 'none') return `${a}: no positional argument here`;
    if (positional === 'lit' && !LITERAL.test(a)) return `${a}: not a literal`;
    if (positional === 'gopkg' && !(a === '.' || a === './...' || a.startsWith('./'))) return `${a}: a Go package is . or ./…`;
  }
  return null;
}

function valueBad(kind: FlagKind, v: string, roots: readonly string[]): string | null {
  if (v.startsWith('-')) return 'a value cannot start with -';
  if (Array.isArray(kind)) return kind.includes(v) ? null : `${v} is not one of ${kind.join(', ')}`;
  if (kind === 'int') return /^\d{1,6}$/.test(v) ? null : 'not a small integer';
  if (kind === 'lit') return LITERAL.test(v) ? null : 'not a literal';
  if (kind === 'path') return argMatchRefusal(v, roots);
  return null;
}

/* ── the classifier ───────────────────────────────────────────────────────── */

interface Located {
  dir: string;
  file: string;
}
/** The nearest `name` from `dir` up to `root` (inclusive), or null. */
function nearest(dir: string, root: string, name: string, f: AutoWorkFs, platform: NodeJS.Platform): Located | null {
  let d = dir;
  for (let i = 0; i < 64 && insideOf(root, d, platform); i++) {
    const p = path.join(d, name);
    if (f.isFile(p)) return { dir: d, file: p };
    if (d === root) break;
    d = path.dirname(d);
  }
  return null;
}

function resolveProgram(name: string, ctx: AutoWorkContext, roots: readonly string[], f: AutoWorkFs, platform: NodeJS.Platform): { real: string; hit: string } | null {
  const names = platform === 'win32' ? [`${name}.exe`, `${name}.cmd`, name] : [name];
  for (const d of ctx.pathDirs) {
    if (!d || !path.isAbsolute(d)) continue;
    const rd = f.realpath(d) ?? d;
    if (roots.some((r) => insideOf(r, rd, platform))) continue;
    for (const n of names) {
      const p = path.join(d, n);
      if (!f.isFile(p)) continue;
      const real = f.realpath(p);
      // a hit decides: never continue past a binary whose realpath is in a root (fail closed)
      if (!real || roots.some((r) => insideOf(r, real, platform))) return null;
      return { real, hit: p };
    }
  }
  return null;
}

/** The run's env, built by the kernel (never inherited; NODE_OPTIONS never set). */
export function autoWorkEnv(family: WorkCheckFamily, ctx: AutoWorkContext, roots: readonly string[]): Record<string, string> {
  const platform = ctx.platform ?? process.platform;
  const f = ctx.fs ?? nodeAutoWorkFs;
  const keep = ctx.pathDirs.filter((d) => d && path.isAbsolute(d) && !roots.some((r) => insideOf(r, f.realpath(d) ?? d, platform)));
  const env: Record<string, string> = { PATH: [...new Set(keep)].join(platform === 'win32' ? ';' : ':'), HOME: ctx.home, TMPDIR: ctx.tmpdir, CI: '1', npm_config_offline: 'true' };
  for (const [k, sub] of Object.entries(SESSION_CACHE_ENV)) env[k] = path.join(ctx.cacheDir, sub);
  if (family === 'go') Object.assign(env, { GOFLAGS: '-mod=readonly', GOPROXY: 'off', GOTOOLCHAIN: 'local' });
  if (family === 'cargo') {
    // Aegis 825 §2: the checks' own shadow CARGO_HOME and target dir (the kernel re-points both at the realpath'd cache)
    env.CARGO_NET_OFFLINE = 'true';
    env.CARGO_HOME = path.join(ctx.cacheDir, AUTO_WORK_CARGO_SHADOW);
    env.CARGO_TARGET_DIR = path.join(ctx.cacheDir, AUTO_WORK_CARGO_TARGET);
    env.RUSTUP_AUTO_INSTALL = '0';
    // the registry is read-only to a run: no cache GC attempt against it
    env.CARGO_CACHE_AUTO_CLEAN_FREQUENCY = 'never';
    if (ctx.rustupHome) env.RUSTUP_HOME = ctx.rustupHome;
  }
  return env;
}

/** The shadow CARGO_HOME and the target dir, inside the checks' own cache `<x>-wccache` (Aegis 825 §2). */
export const AUTO_WORK_CARGO_SHADOW = 'cargo';
export const AUTO_WORK_CARGO_TARGET = 'cargo-target';

/**
 * 8.2.5 (Aegis 825 §2): the real CARGO_HOME and RUSTUP_HOME, realpath'd ONCE: the kernel's own env (absolute values
 * only) or ~/.cargo and ~/.rustup. Null when either is missing.
 */
export function cargoHomesOf(userHome: string, env: NodeJS.ProcessEnv = process.env, f: AutoWorkFs = nodeAutoWorkFs): { cargoHome: string; rustupHome: string } | null {
  const pick = (v: string | undefined, d: string): string => (v && path.isAbsolute(v) ? v : path.join(userHome, d));
  const cargoHome = f.realpath(pick(env.CARGO_HOME, '.cargo'));
  const rustupHome = f.realpath(pick(env.RUSTUP_HOME, '.rustup'));
  return cargoHome && rustupHome ? { cargoHome, rustupHome } : null;
}

/** Why a cargo home cannot be used (inside a root; equal to or containing the user's home), or null. */
export function cargoHomeRefusal(home: string, roots: readonly string[], userHomeReal: string | undefined, platform: NodeJS.Platform): string | null {
  if (roots.some((r) => insideOf(r, home, platform))) return `${home} lies inside a root`;
  if (userHomeReal && insideOf(home, userHomeReal, platform)) return `${home} is your home folder or contains it`;
  return null;
}

function detectFamily(input: AutoWorkInput, cwd: string, root: string, f: AutoWorkFs, platform: NodeJS.Platform): WorkCheckFamily | string {
  if (input.family) return input.family;
  const has = (n: string) => nearest(cwd, root, n, f, platform) !== null;
  const found: WorkCheckFamily[] = [];
  if (has('package.json')) found.push('js');
  if (has('Cargo.toml')) found.push('cargo');
  if (has('go.mod')) found.push('go');
  if (found.length === 1) return found[0]!;
  return found.length ? `more than one toolchain here (${found.join(', ')}): name the family` : 'no package.json, Cargo.toml or go.mod here';
}

export function classifyAutoWork(input: AutoWorkInput, ctx: AutoWorkContext): AutoWorkVerdict {
  const f = ctx.fs ?? nodeAutoWorkFs;
  const platform = ctx.platform ?? process.platform;
  if (!input || typeof input !== 'object') return refuse('bad-input', 'input is not an object');
  if (!(AUTO_WORK_COMMANDS as readonly string[]).includes(input.command)) return refuse('bad-input', `command ${String(input.command)} is not one of ${AUTO_WORK_COMMANDS.join(', ')}`);
  const args = input.args ?? [];
  if (!Array.isArray(args) || args.length > AUTO_WORK_MAX_ARGS) return refuse('bad-input', `args: at most ${AUTO_WORK_MAX_ARGS}`);
  for (const a of args) {
    // no shell is involved (the kernel spawns argv), so a space is a plain character; nothing else non-printable
    if (typeof a !== 'string' || a.length > AUTO_WORK_MAX_ARG_LEN || !ARG_RE.test(a)) return refuse('bad-input', 'args are printable ASCII words');
    if (a === '--') return refuse('bad-input', '`--` is refused');
  }
  if (input.script !== undefined && (typeof input.script !== 'string' || !PRINTABLE.test(input.script))) return refuse('bad-input', 'script is a printable ASCII word');

  // roots: realpath'd; a home-or-above root refuses everything
  const roots: string[] = [];
  for (const r of ctx.roots) {
    const rr = f.realpath(r);
    if (!rr) continue;
    if (isHomeOrAbove(rr, ctx.userHome, platform)) return refuse('home-root', `${rr} is the home folder, above it, or the filesystem root`);
    roots.push(rr);
  }
  if (!roots.length) return refuse('not-a-root', 'no session roots');

  // cwd (K1)
  const want = input.cwd === undefined ? roots[0]! : path.isAbsolute(input.cwd) ? input.cwd : path.resolve(roots[0]!, input.cwd);
  const cwd = typeof want === 'string' ? f.realpath(want) : null;
  const root = cwd ? roots.find((r) => insideOf(r, cwd, platform)) : undefined;
  if (!cwd || !root) return refuse('not-a-root', 'the cwd is not a root or a folder inside one');

  const fam = detectFamily(input, cwd, root, f, platform);
  if (!['js', 'npx', 'cargo', 'go'].includes(fam)) return refuse('bad-input', fam);
  const family = fam as WorkCheckFamily;

  for (const a of args) {
    const bad = argMatchRefusal(a, roots);
    if (bad) return refuse('bad-input', bad);
  }

  let program: string;
  let tail: string[];
  let pm: PackageManager | undefined;
  switch (family) {
    case 'js': {
      const pms = new Set<PackageManager>();
      for (const [lock, p] of Object.entries(LOCKFILE_PM)) if (f.isFile(path.join(root, lock))) pms.add(p);
      if (pms.size !== 1) return refuse('bad-input', pms.size ? `lockfiles of more than one package manager in the root (${[...pms].join(', ')})` : 'no lockfile in the root: the package manager is never guessed');
      pm = [...pms][0]!;
      const script = input.script ?? (input.command === 'run' ? undefined : input.command);
      if (!script) return refuse('bad-input', 'run needs a script');
      if (!SCRIPT_RE.test(script)) return refuse('bad-input', `${script} is not an allowed script name`);
      const pj = nearest(cwd, root, 'package.json', f, platform);
      let scripts: unknown;
      try {
        scripts = pj ? (JSON.parse(f.readText(pj.file) ?? 'null') as { scripts?: unknown } | null)?.scripts : undefined;
      } catch {
        scripts = undefined;
      }
      if (!scripts || typeof scripts !== 'object' || typeof (scripts as Record<string, unknown>)[script] !== 'string') return refuse('bad-input', `no script ${script} in package.json`);
      const bad = checkArgs(args, [TOOL_SPECS.js!], roots);
      if (bad) return refuse('bad-input', bad);
      program = pm;
      tail = script === 'test' && pm !== 'bun' ? ['test', ...args] : ['run', script, ...args];
      break;
    }
    case 'npx': {
      const def: Partial<Record<AutoWorkCommand, NpxTool>> = { typecheck: 'tsc', build: 'tsc', test: 'vitest', lint: 'eslint' };
      const tool = input.script ?? def[input.command];
      if (!tool || !(NPX_TOOLS as readonly string[]).includes(tool)) return refuse('bad-input', `npx runs only ${NPX_TOOLS.join(', ')}`);
      const bad = checkArgs(args, [TOOL_SPECS[tool]!], roots, tool === 'vitest' ? VITEST_SUBS : undefined);
      if (bad) return refuse('bad-input', bad);
      program = 'npx';
      // 8.2.5 (measured, p-work-check-families): vitest's fsModuleCache (default on) persists transformed modules that a
      // later run EXECUTES, so the profile never lets a run write it; the kernel turns it off instead of failing the run
      tail = ['--no-install', tool, ...args, ...(tool === 'vitest' ? ['--no-fsModuleCache'] : [])];
      break;
    }
    case 'cargo': {
      const def: Partial<Record<AutoWorkCommand, string>> = { test: 'test', build: 'build', typecheck: 'check', lint: 'clippy' };
      const sub = input.command === 'run' ? input.script : def[input.command];
      if (!sub || !(CARGO_SUBS as readonly string[]).includes(sub)) return refuse('bad-input', `cargo runs only ${CARGO_SUBS.join(', ')}`);
      if (!nearest(cwd, root, 'Cargo.toml', f, platform)) return refuse('bad-input', 'no Cargo.toml here');
      const bad = checkArgs(args, sub === 'test' ? [TOOL_SPECS.cargo!, TOOL_SPECS['cargo-test']!] : [TOOL_SPECS.cargo!], roots);
      if (bad) return refuse('bad-input', bad);
      // Aegis 825 §2: the cargo homes, realpath'd once by the caller, never in a root and never $HOME or above it
      if (!ctx.cargoHome || !ctx.rustupHome) return refuse('unavailable', 'no CARGO_HOME or RUSTUP_HOME here');
      const uh = ctx.userHome ? (f.realpath(ctx.userHome) ?? ctx.userHome) : undefined;
      for (const h of [ctx.cargoHome, ctx.rustupHome]) {
        const why = cargoHomeRefusal(h, roots, uh, platform);
        if (why) return refuse('unavailable', why);
      }
      // Aegis 825 addendum (b): the Command Line Tools first; an Xcode app's Developer dir is never offered
      if (platform === 'darwin') {
        const dev = selectWorkCheckDeveloperDir(roots, uh ?? f.realpath(homedir()) ?? homedir(), ctx.linker);
        if (dev.dir === null && dev.unoffered) return refuse('unavailable', dev.why);
      }
      program = 'cargo';
      // --locked is forced (Cargo.lock is not gate-class): a run never rewrites the lock the next build trusts
      tail = [sub, '--offline', '--locked', ...args.filter((a) => a !== '--locked')];
      break;
    }
    case 'go': {
      const def: Partial<Record<AutoWorkCommand, string>> = { test: 'test', build: 'build', typecheck: 'vet', lint: 'vet' };
      const sub = input.command === 'run' ? input.script : def[input.command];
      if (!sub || !(GO_SUBS as readonly string[]).includes(sub)) return refuse('bad-input', `go runs only ${GO_SUBS.join(', ')}`);
      if (!nearest(cwd, root, 'go.mod', f, platform) && !nearest(cwd, root, 'go.work', f, platform)) return refuse('bad-input', 'no go.mod here');
      const bad = checkArgs(args, [TOOL_SPECS.go!], roots);
      if (bad) return refuse('bad-input', bad);
      program = 'go';
      tail = [sub, ...args];
      if (!args.some((a) => !a.startsWith('-') && (a === '.' || a.startsWith('./')))) tail.push('./...');
      break;
    }
  }

  const hit = resolveProgram(program, ctx, roots, f, platform);
  if (!hit) return refuse('bad-input', `${program} is not on the session PATH outside the roots`);
  // a rustup proxy (`cargo` → rustup): rustup picks its tool by the name it runs as, so the kernel execs the PATH hit
  // (pinned to resolve to argv[0]); argv[0] stays the realpath
  const via = family === 'cargo' && /^rustup(\.exe)?$/i.test(path.basename(hit.real)) ? { via: hit.hit } : {};
  return { ok: true, family, argv: [hit.real, ...tail], env: autoWorkEnv(family, ctx, roots), cwd, root, ...(pm ? { pm } : {}), ...via };
}

/* ── the Bash steer's matcher (F1; wired by B3) ───────────────────────────── */

export interface BashCheck {
  family: WorkCheckFamily;
  input: AutoWorkInput;
}

const PMS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
/**
 * A Bash command naming an allowlisted family, as the structured input it would be; else null. Only ONE literal
 * simple command qualifies (simpleArgv refuses ; && || |, $( and backticks, VAR= assignments and redirection);
 * `env …`, a path as argv0 and anything outside the families read null. The input is NOT classified here: B3
 * runs classifyAutoWork on it to decide whether the steer applies.
 */
export function bashCheckOf(command: string): BashCheck | null {
  if (typeof command !== 'string' || command.length > 4096) return null;
  const argv = simpleArgv(command);
  if (!argv || argv.length < 2) return null;
  const [a0, a1, ...rest] = argv as [string, string, ...string[]];
  if (a0.includes('/') || a0.includes('\\') || a0.includes('=')) return null;
  const p = a0.toLowerCase();
  if (PMS.has(p)) {
    if (a1 === 'test' || a1 === 't') return { family: 'js', input: { command: 'test', args: rest } };
    if ((a1 === 'run' || a1 === 'run-script') && rest[0] && SCRIPT_RE.test(rest[0])) return { family: 'js', input: { command: 'run', script: rest[0], args: rest.slice(1) } };
    if (p === 'yarn' && SCRIPT_RE.test(a1)) return { family: 'js', input: { command: 'run', script: a1, args: rest } };
    return null;
  }
  if (p === 'npx') {
    const words = [a1, ...rest];
    while (words[0] === '--no-install' || words[0] === '--no') words.shift();
    const tool = words[0];
    if (!tool || !(NPX_TOOLS as readonly string[]).includes(tool)) return null;
    return { family: 'npx', input: { command: 'run', script: tool, args: words.slice(1), family: 'npx' } };
  }
  if (p === 'cargo' && (CARGO_SUBS as readonly string[]).includes(a1)) return { family: 'cargo', input: { command: 'run', script: a1, args: rest.filter((w) => w !== '--offline'), family: 'cargo' } };
  if (p === 'go' && (GO_SUBS as readonly string[]).includes(a1)) return { family: 'go', input: { command: 'run', script: a1, args: rest, family: 'go' } };
  return null;
}

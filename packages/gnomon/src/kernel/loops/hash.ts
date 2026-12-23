/**
 * @symbol #loop-registry
 *
 * #loop-registry, the content hash (docs/specs/gnomon-loops.md §3.1 "Content hash"; build plan LP2 and the LP1
 * review notes). A loop's content hash is sha256 over canonicalJson of:
 *
 *   - `def`: sha256 of canonicalJson(the PARSED compiled definition), never the file bytes;
 *   - `argv`: per run check, argv0 as the runner resolves it (resolveArgv0: a path word against the repo root, a
 *     bare name in `<repo>/node_modules/.bin` then the session PATH), its realpath and sha256, and the shebang
 *     interpreter's realpath and sha256 when argv0 is a script (`#!/usr/bin/env node` resolves `node` the way the
 *     runner will: the kernel's child node, childNodePath()); plus the realpath and sha256 of every file an argv word
 *     names, in or out of the repo (a directory by its realpath; a missing path-like word as `missing`, so a file
 *     that appears later changes the hash);
 *   - `closure`: the config closure, a digest of the gate-class files a check reads (closureOf: test config,
 *     tsconfig*, package.json and lockfiles, lint configs, env files, npm/yarn rc, per manifest/layers.ts
 *     gateClassPathRule) in the repo root and in every directory on the way to an argv path, never under
 *     node_modules;
 *   - `calls`: each call node's pin and the callee's CURRENT content hash (so any change to a callee changes the
 *     caller's hash, and re-trusting a callee pauses the caller until it is re-trusted too: G-LOOP-21).
 *
 * `coreHash` is the same without the closure, so the registry can tell a closure-only change (§3.1 "Closure changes
 * by origin") from a definition, argv or callee change. Pure functions of the filesystem; file digests are cached
 * by (dev, ino, size, mtime, ctime): ctime cannot be set back from user space, so a same-size edit still rehashes.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { canonicalJson } from '@a-company/gnomon-contracts';
import { argvPathWords, type CompiledLoop } from '../../loops/index.js';
import { defaultSessionPath, sessionNodeDir } from '../runner/env.js';
import { readShebang, resolveShebangInterpreter } from './shebang.js';
import { repoEnvFiles } from './loop-env.js';
import { GLOB_ANY, GLOB_STAR, matchGlob, type GlobPart } from '../manifest/glob-match.js';
import { isClosureName } from '../manifest/layers.js';
import { childNodePath } from '../lifecycle/sea.js';

export { readShebang, shebangProgram } from './shebang.js';

export const LOOP_HASH_VERSION = 1;
/** The card lists at most this many closure files (every file is hashed; the rest are counted in `truncated`). */
export const CLOSURE_MAX_FILES = 512;
/** A file larger than this is hashed by its stat identity only (a 2 GiB fixture is not read on every rescan). */
export const HASH_MAX_BYTES = 512 * 1024 * 1024;

const shaHex = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');
const tagged = (hex: string): string => `sha256:${hex}`;

export interface FileHashCache {
  get(real: string, st: fs.Stats): string | undefined;
  set(real: string, st: fs.Stats, sha: string): void;
}

/** The default digest cache, keyed by realpath and validated by (dev, ino, size, mtime, ctime). */
export function createFileHashCache(max = 4096): FileHashCache {
  const m = new Map<string, { id: string; sha: string }>();
  const idOf = (st: fs.Stats): string => `${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
  return {
    get: (real, st) => {
      const e = m.get(real);
      return e && e.id === idOf(st) ? e.sha : undefined;
    },
    set: (real, st, sha) => {
      m.delete(real);
      m.set(real, { id: idOf(st), sha });
      while (m.size > max) m.delete(m.keys().next().value as string);
    },
  };
}

export interface HashContext {
  /** The repo root the loop runs in (realpath'd by the caller). Relative argv words resolve against it. */
  repoRoot: string;
  /** The node a `#!/usr/bin/env node` script runs under (the runner's node). Default childNodePath() (#kernel-sea). */
  execPath?: string;
  /** Where a bare argv0 is looked up after `<repo>/node_modules/.bin` (the session PATH). Default defaultSessionPath. */
  pathDirs?: readonly string[];
  cache?: FileHashCache;
  platform?: NodeJS.Platform;
}

/** The default PATH a bare argv0 is looked up on (the kernel's session PATH; never process.env). */
export function defaultLoopPathDirs(platform: NodeJS.Platform = process.platform, execPath: string = childNodePath()): string[] {
  const nodeDir = sessionNodeDir(execPath, { platform }) ?? undefined;
  return defaultSessionPath({ platform, ...(nodeDir ? { nodeDir } : {}) }) ?? (nodeDir ? [nodeDir] : []);
}

export interface FileDigest {
  /** the word as the argv names it */
  word: string;
  kind: 'file' | 'dir' | 'missing' | 'unreadable';
  real?: string;
  sha256?: string;
}

export interface InterpreterDigest {
  /** the shebang line, without `#!` */
  shebang: string;
  /** the program the shebang runs (`node` for `/usr/bin/env node`) */
  program: string;
  /** how the kernel resolved it: the runner's node, an absolute path, or the PATH */
  via: 'kernel-node' | 'absolute' | 'path' | 'unresolved';
  real?: string;
  sha256?: string;
}

export interface Argv0Digest {
  argv0: string;
  /** the path the runner will exec, or null when not found */
  resolved: string | null;
  real?: string;
  sha256?: string;
  interpreter?: InterpreterDigest;
}

export interface NodeArgvDigest {
  node: string;
  argv0: Argv0Digest;
  files: FileDigest[];
}

export interface ClosureFile {
  /** repo-relative, forward slashes */
  rel: string;
  sha256: string;
}

export interface Closure {
  /** sha256 over EVERY closure file */
  digest: string;
  /** the listing the card shows (capped at CLOSURE_MAX_FILES) */
  files: ClosureFile[];
  /** how many files the listing leaves out (they are still in the digest) */
  truncated: number;
  /** every closure file (protected set, change lists) */
  all: ClosureFile[];
}

export interface CallDigest {
  node: string;
  pin: string;
  callee: string;
  /** the callee's current content hash, or null (absent, refused or a cycle) */
  calleeHash: string | null;
}

export interface LoopHash {
  contentHash: string;
  /** the hash without the closure (definition, argv and calls) */
  coreHash: string;
  defHash: string;
  argv: NodeArgvDigest[];
  closure: Closure;
  calls: CallDigest[];
}

const realOf = (p: string): string | null => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
};

/** sha256 hex of a regular file (cached), or null when it cannot be read. Never follows a FIFO or device. */
export function fileSha(p: string, cache?: FileHashCache): { real: string; sha256: string } | null {
  const real = realOf(p);
  if (!real) return null;
  let st: fs.Stats;
  try {
    st = fs.statSync(real);
  } catch {
    return null;
  }
  const sha256 = st.isFile() ? regularSha(real, st, cache) : null;
  return sha256 === null ? null : { real, sha256 };
}

/** The sha256 of the regular file `real`, whose stat is `st` (cached), or null when it cannot be read. */
function regularSha(real: string, st: fs.Stats, cache?: FileHashCache): string | null {
  const hit = cache?.get(real, st);
  if (hit) return hit;
  let sha: string;
  if (st.size > HASH_MAX_BYTES) {
    sha = shaHex(`oversize:${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`);
  } else {
    const h = createHash('sha256');
    let fd: number | null = null;
    try {
      fd = fs.openSync(real, 'r');
      const buf = Buffer.allocUnsafe(Math.min(1 << 20, st.size + 1)); // most config files are small
      for (;;) {
        const n = fs.readSync(fd, buf, 0, buf.length, null);
        if (n <= 0) break;
        h.update(buf.subarray(0, n));
      }
    } catch {
      return null;
    } finally {
      if (fd !== null) fs.closeSync(fd);
    }
    sha = h.digest('hex');
  }
  cache?.set(real, st, sha);
  return sha;
}

const isPathWord = (w: string): boolean => w.includes('/') || w.includes('\\');
const regularFile = (p: string): boolean => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

/**
 * argv0 as the loop runner execs it (the runner MUST resolve through this function): an absolute path as is, a
 * path word against the repo root, a bare name in `<repo>/node_modules/.bin`, then the session PATH (on win32 the
 * name, then the name with `.exe`). null when nothing is found.
 */
export function resolveArgv0(argv0: string, ctx: Pick<HashContext, 'repoRoot' | 'pathDirs' | 'platform' | 'execPath'>): string | null {
  if (path.isAbsolute(argv0)) return argv0;
  if (isPathWord(argv0)) return path.resolve(ctx.repoRoot, argv0);
  const names = (ctx.platform ?? process.platform) === 'win32' && !/\.exe$/i.test(argv0) ? [argv0, `${argv0}.exe`] : [argv0];
  const dirs = [path.join(ctx.repoRoot, 'node_modules', '.bin'), ...(ctx.pathDirs ?? defaultLoopPathDirs(ctx.platform, ctx.execPath))];
  for (const d of dirs) for (const n of names) if (regularFile(path.join(d, n))) return path.join(d, n);
  return null;
}

function interpreterOf(shebang: string, ctx: HashContext): InterpreterDigest {
  // the ONE shebang parser the sandbox uses too (shebang.ts): NAME=value words skipped, `env node` = the kernel's node
  const i = resolveShebangInterpreter(shebang, { ...(ctx.execPath ? { execPath: ctx.execPath } : {}), pathDirs: ctx.pathDirs ?? defaultLoopPathDirs(ctx.platform, ctx.execPath) });
  const base = { shebang, program: i.program };
  if (!i.real) return { ...base, via: 'unresolved' };
  const d = fileSha(i.real, ctx.cache);
  return d ? { ...base, via: i.via as InterpreterDigest['via'], real: d.real, sha256: d.sha256 } : { ...base, via: 'unresolved' };
}

/** argv0's digest: what the runner execs, its realpath and sha256, and its shebang interpreter. */
export function argv0Digest(argv0: string, ctx: HashContext): Argv0Digest {
  const resolved = resolveArgv0(argv0, ctx);
  if (!resolved) return { argv0, resolved: null };
  const d = fileSha(resolved, ctx.cache);
  if (!d) return { argv0, resolved };
  const sb = readShebang(d.real);
  return { argv0, resolved, real: d.real, sha256: d.sha256, ...(sb ? { interpreter: interpreterOf(sb, ctx) } : {}) };
}

/** The candidate path words of argv[1..] (`--opt=value` values too). */
function argvWords(run: readonly string[]): string[] {
  const out: string[] = [];
  for (const w of run.slice(1)) {
    const v = w.startsWith('-') ? (w.includes('=') ? w.slice(w.indexOf('=') + 1) : '') : w;
    if (v && !v.startsWith('-')) out.push(v);
  }
  return out;
}

/** The files the argv words name (argv[1..]), in or out of the repo. */
export function argvFileDigests(run: readonly string[], ctx: HashContext): FileDigest[] {
  const out: FileDigest[] = [];
  const seen = new Set<string>();
  for (const w of argvWords(run)) {
    if (seen.has(w)) continue;
    seen.add(w);
    const looksLikePath = path.isAbsolute(w) || isPathWord(w) || /\.[A-Za-z0-9]+$/.test(w);
    const abs = path.isAbsolute(w) ? w : path.resolve(ctx.repoRoot, w);
    let st: fs.Stats | null = null;
    try {
      st = fs.statSync(abs);
    } catch {
      st = null;
    }
    if (!st) {
      if (looksLikePath) out.push({ word: w, kind: 'missing' });
      continue;
    }
    if (st.isDirectory()) {
      out.push({ word: w, kind: 'dir', real: realOf(abs) ?? abs });
      continue;
    }
    const d = fileSha(abs, ctx.cache);
    out.push(d ? { word: w, kind: 'file', real: d.real, sha256: d.sha256 } : { word: w, kind: 'unreadable' });
  }
  return out;
}

export { isClosureName };

const inside = (root: string, p: string): boolean => {
  const rel = path.relative(root, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/**
 * The config closure of a loop's run checks: the closure files directly in the repo root and in every directory on
 * the way (inside the repo) to argv0 and to each argv path, never under node_modules or .git. Builtins are
 * kernel-pinned and add nothing. A loop with no run check has an empty closure.
 */
export function closureOf(compiled: CompiledLoop, ctx: HashContext): Closure {
  const root = realOf(ctx.repoRoot) ?? ctx.repoRoot;
  const dirs = new Set<string>();
  const addChain = (p: string): void => {
    let d = p;
    for (let i = 0; i < 64 && inside(root, d); i++) {
      const segs = path.relative(root, d).split(path.sep);
      if (!segs.includes('node_modules') && !segs.includes('.git')) dirs.add(d);
      if (d === root) break;
      d = path.dirname(d);
    }
  };
  let anyRun = false;
  for (const n of compiled.nodes) {
    if (n.type !== 'check' || !n.run) continue;
    anyRun = true;
    const a0 = resolveArgv0(n.run[0]!, ctx);
    if (a0) addChain(path.dirname(path.resolve(a0)));
    for (const w of argvWords(n.run)) {
      const abs = path.isAbsolute(w) ? w : path.resolve(root, w);
      let isDir = false;
      try {
        isDir = fs.statSync(abs).isDirectory();
      } catch {
        isDir = false;
      }
      addChain(isDir ? abs : path.dirname(abs));
    }
  }
  if (!anyRun) return { digest: tagged(shaHex(canonicalJson({ files: [] }))), files: [], truncated: 0, all: [] };
  dirs.add(root);
  // TD-2026-10-23-268: the loop's own repo env files are not closure: the kernel reads only the names the loop declares
  // and the check copy never carries them, so editing a value needs no re-trust (the file NAMES are in the definition)
  const ownEnv = new Set(repoEnvFiles(compiled.envFiles));
  const files = closureFilesIn(root, dirs, ctx.cache, (rel) => ownEnv.has(rel));
  // EVERY closure file is hashed (Aegis LP2 #3); only the listing the card shows is capped
  const digest = tagged(shaHex(canonicalJson({ files })));
  const truncated = Math.max(0, files.length - CLOSURE_MAX_FILES);
  return { digest, files: files.slice(0, CLOSURE_MAX_FILES), truncated, all: files };
}

/** `.cargo` in any case: the disk may not tell `.Cargo` from it. */
const isCargoDir = (name: string): boolean => name.toLowerCase() === '.cargo';
/** The names in a dir that closureFilesIn looks at. */
const isListedName = (name: string): boolean => isClosureName(name) || isCargoDir(name);

/** A path that is not there. Any other error (no permission, a loop of links) hides what is there: the closure is cut. */
const isAbsent = (e: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '');

/**
 * The closure files (isClosureName) directly in each of `dirs` (all inside `root`), repo-relative and sorted. With
 * `cargoConfig`, also `<dir>/.cargo/config` and `<dir>/.cargo/config.toml` (cargo reads them in every ancestor).
 * `unlisted` is called for a dir that is there and could not be listed. `listed`: dirs the caller has listed already.
 */
function closureFilesIn(root: string, dirs: Iterable<string>, cache: FileHashCache | undefined, skip: (rel: string) => boolean = () => false, cargoConfig = false, unlisted: () => void = () => undefined, listed?: ReadonlyMap<string, WorkspaceDir>): ClosureFile[] {
  const files: ClosureFile[] = [];
  const add = (abs: string): void => {
    const rel = path.relative(root, abs).split(path.sep).join('/');
    if (skip(rel)) return;
    let st: fs.Stats;
    try {
      st = fs.lstatSync(abs);
    } catch {
      return;
    }
    if (!st.isFile() && !st.isSymbolicLink()) return;
    const sha = st.isFile() ? regularSha(abs, st, cache) : fileSha(abs, cache)?.sha256;
    files.push({ rel, sha256: sha ?? 'unreadable' });
  };
  for (const d of [...dirs].sort()) {
    let names = listed?.get(d)?.names;
    try {
      names ??= fs.readdirSync(d).filter(isListedName);
    } catch (e) {
      if (!isAbsent(e)) unlisted();
      continue;
    }
    for (const name of names.sort()) if (isClosureName(name)) add(path.join(d, name));
    if (cargoConfig && names.some(isCargoDir)) for (const n of ['config', 'config.toml']) add(path.join(d, '.cargo', n));
  }
  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return files;
}

/* ── closureOfRoots (#auto-work suspension; 8.2.4 plan §B) ────────────────── */

/**
 * Workspace package dirs a root may declare are expanded at most this deep / this many; past it the closure is capped.
 * The closure is read in one go before every check: measured at these limits with 5 protected files in every package
 * (2026-12-22, load 4), about 0.8 s the first time and 0.3 s after, so that it stays under 1 s.
 */
export const WORKSPACE_MAX_DEPTH = 64;
export const WORKSPACE_MAX_DIRS = 6144;
/** Expanding every pattern of every root looks at this many folders and names in all, matching or not. */
export const WORKSPACE_MAX_STEPS = 50_000;

export interface RootsClosureFile extends ClosureFile {
  /** the realpath'd root `rel` is relative to */
  root: string;
}
export interface RootsClosure {
  /** sha256 over every closure file of every root */
  digest: string;
  /** every closure file, by root then rel */
  all: RootsClosureFile[];
  /** how many dirs were walked (roots, workspace package dirs, extra dirs and their chains) */
  dirs: number;
  /**
   * part of the workspaces was not read: a pattern was cut at WORKSPACE_MAX_DEPTH, _DIRS or _STEPS, a brace or bracket
   * pattern named nothing, or a folder or a declaration could not be read. A member may be missing, so no check passes on this closure without a card
   */
  capped: boolean;
}
export interface ClosureOfRootsOptions {
  /** the shared digest cache (the loop registry's, so a file is hashed once) */
  cache?: FileHashCache;
  /** extra directories (a check's cwd, path arguments): each adds its chain up to its root */
  dirs?: readonly string[];
}

const SKIP_SEG = (seg: string): boolean => seg === 'node_modules' || seg === '.git';

/** Aegis 8.2.4: at most this many `.yarn/releases` files are hashed; more is one `count` entry (still a change). */
export const YARN_RELEASES_MAX = 64;
/**
 * Aegis 8.2.4: Yarn's pinned release (`.yarnrc.yml` yarnPath → `.yarn/releases/*.cjs`) runs on every `yarn`, so the
 * files in `<root>/.yarn/releases` are closure files (a directory rule, so isClosureName never names them).
 */
function yarnReleases(root: string, cache: FileHashCache | undefined, unlisted: () => void): ClosureFile[] {
  const dir = path.join(root, '.yarn', 'releases');
  let names: string[];
  try {
    names = fs.readdirSync(dir).sort();
  } catch (e) {
    if (!isAbsent(e)) unlisted();
    return [];
  }
  const out: ClosureFile[] = [];
  for (const name of names.slice(0, YARN_RELEASES_MAX)) {
    const abs = path.join(dir, name);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(abs);
    } catch {
      continue;
    }
    if (!st.isFile() && !st.isSymbolicLink()) continue;
    const dg = fileSha(abs, cache);
    out.push({ rel: `.yarn/releases/${name}`, sha256: dg ? dg.sha256 : 'unreadable' });
  }
  if (names.length > YARN_RELEASES_MAX) out.push({ rel: '.yarn/releases', sha256: `count:${names.length}` });
  return out;
}

/** Is `rest`, the end of a YAML line after a value, empty or a comment? */
const yamlEnd = (rest: string): boolean => rest.trim() === '' || /^\s+#/.test(rest);

/**
 * One `- pattern` line of pnpm-workspace.yaml, or null when it is anything else YAML allows there (an escape, a tag, a
 * list in a list, a key): the caller then says that the list was not read. By hand: the line has no length limit.
 */
function pnpmPattern(line: string): string | null {
  const s = line.trimStart();
  if (!/^-\s/.test(s)) return null;
  const item = s.slice(1).trimStart();
  const q = item[0];
  if (q === "'" || q === '"') {
    const end = item.indexOf(q, 1);
    const text = item.slice(1, end);
    return end > 1 && yamlEnd(item.slice(end + 1)) && !(q === '"' && text.includes('\\')) ? text : null;
  }
  const comment = item.search(/\s#/);
  const text = (comment < 0 ? item : item.slice(0, comment)).trimEnd();
  return text === '' || /^(?:[#&!|>{}[\]%@`,]|[-?:](?:\s|$))|:(?:\s|$)/.test(text) ? null : text;
}

/** The patterns of `packages: ['a', "b", c]` on one line (from the `[` on), or null when it is anything else. */
function pnpmFlowList(text: string): string[] | null {
  const out: string[] = [];
  const next = /\s*(?:'([^']+)'|"([^"\\]+)"|([^\s'"#&!|>{}[\]%@`,:][^\s'"#{}[\],:]*))\s*(?:,|(?=\]))/y;
  let at = 1;
  for (;;) {
    next.lastIndex = at;
    const m = next.exec(text);
    if (!m) break;
    out.push((m[1] ?? m[2] ?? m[3])!);
    at = next.lastIndex;
  }
  const rest = text.slice(at).trimStart();
  return text[0] === '[' && rest[0] === ']' && yamlEnd(rest.slice(1)) ? out : null;
}

/** The `packages` list of pnpm-workspace.yaml. A form this does not read calls `unread`; no `packages` key does not. */
function pnpmPatterns(yaml: string, unread: () => void): string[] {
  const out: string[] = [];
  let found = false;
  let elsewhere = false;
  let inList = false;
  for (const line of yaml.split(/\r?\n/)) {
    if (/^\s*(?:#|$)/.test(line)) continue;
    const key = /^(?:packages|'packages'|"packages")\s*:(?=\s|$)/.exec(line);
    if (key) {
      const value = line.slice(key[0].length);
      found = true;
      inList = yamlEnd(value);
      const list = inList ? [] : pnpmFlowList(value.trimStart());
      if (list) out.push(...list);
      else unread();
      continue;
    }
    if (inList && /^(?!-\s|-$)\S/.test(line)) inList = false;
    if (!inList) {
      elsewhere ||= /\bpackages['"]?\s*:/.test(line);
      continue;
    }
    const p = pnpmPattern(line);
    if (p !== null) out.push(p);
    else unread();
  }
  if (!found && elsewhere) unread(); // an indented or one-line document
  return out;
}

/** What follows `open`'s first match up to `close`, or null. No `close` after the first match: none after a later one. */
function between(text: string, open: RegExp, close: string): string | null {
  const m = open.exec(text);
  if (!m) return null;
  const from = m.index + m[0].length;
  const to = text.indexOf(close, from);
  return to < 0 ? null : text.slice(from, to);
}

/**
 * The workspace patterns a root declares: package.json workspaces, pnpm-workspace.yaml, Cargo [workspace] members,
 * go.work use. The files have no size limit and none is skipped (a member would be missing): every step is linear.
 * `unread` is called for a file that is there and could not be read.
 */
export function workspacePatterns(root: string, unread: () => void = () => undefined): string[] {
  const out: string[] = [];
  const read = (n: string): string | null => {
    try {
      return fs.readFileSync(path.join(root, n), 'utf8').replace(/^\uFEFF/, '');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') unread();
      return null;
    }
  };
  const pj = read('package.json');
  if (pj) {
    try {
      const w = (JSON.parse(pj) as { workspaces?: unknown }).workspaces;
      const list = Array.isArray(w) ? w : w && typeof w === 'object' && Array.isArray((w as { packages?: unknown }).packages) ? (w as { packages: unknown[] }).packages : [];
      for (const x of list) if (typeof x === 'string') out.push(x);
    } catch {
      /* an unparsable package.json is itself a closure file; it names no workspaces */
    }
  }
  const pnpm = read('pnpm-workspace.yaml');
  if (pnpm) for (const p of pnpmPatterns(pnpm, unread)) out.push(p);
  const cargo = read('Cargo.toml');
  if (cargo) {
    const ws = /^\[workspace\][ \t]*$([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(cargo);
    const members = ws ? between(ws[1]!, /^[ \t]*members\s*=\s*\[/m, ']') : null;
    if (members !== null) for (const q of members.matchAll(/["']([^"']+)["']/g)) out.push(q[1]!);
  }
  const gw = read('go.work');
  if (gw) {
    const block = between(gw, /\buse\s*\(/, ')');
    const words = block !== null ? block.split(/\s+/) : [...gw.matchAll(/^[ \t]*use\s+(\S+)/gm)].map((m) => m[1]!);
    for (const w of words) if (w && !w.startsWith('//')) out.push(w);
  }
  return out;
}

/** What the walks of one closureOfRoots call share: what they may still spend, and the folders they have read. */
interface WorkspaceBudget {
  /** folders a pattern may still name */
  left: number;
  /** folders and names that may still be looked at */
  steps: number;
  capped: boolean;
  listed: Map<string, WorkspaceDir>;
}

/** A folder that was listed once: the folders in it, and its names that closureFilesIn looks at. */
interface WorkspaceDir {
  subdirs: string[];
  names: string[];
}

/** One pattern segment: `**`, a plain name, or the parts of a glob (`*` and `?`; neither takes a line break). */
type WorkspaceSeg = string | typeof GLOB_STAR | GlobPart[];
const wildChar = (c: string): boolean => !/[\n\r\u2028\u2029]/.test(c);
function workspaceSegs(segs: readonly string[]): WorkspaceSeg[] {
  const out: WorkspaceSeg[] = [];
  for (const seg of segs) {
    if (seg === '**') {
      if (out[out.length - 1] !== GLOB_STAR) out.push(GLOB_STAR); // `**/**` names what `**` names
    } else if (!/[*?]/.test(seg)) out.push(seg);
    else {
      const parts: GlobPart[] = [];
      for (const c of seg.split('')) if (c !== '*' || parts[parts.length - 1] !== GLOB_STAR) parts.push(c === '*' ? GLOB_STAR : c === '?' ? GLOB_ANY : c);
      out.push(parts);
    }
  }
  return out;
}

/** Expand one workspace pattern (`*`, `**` and `?` per segment) to the dirs it names, at their realpaths (`root` is one). Excludes (`!x`) are ignored: over-including is the safe side. */
function expandPattern(root: string, pattern: string, budget: WorkspaceBudget): string[] {
  let pat = pattern.replace(/\\/g, '/').replace(/^\.\//, '');
  let end = pat.length;
  while (pat[end - 1] === '/') end--;
  pat = pat.slice(0, end);
  if (!pat || pat.startsWith('!') || pat.startsWith('/') || /^[A-Za-z]:/.test(pat)) return [];
  const names = pat.split('/').filter((x) => x && x !== '.');
  if (names.includes('..')) return [];
  const segs = workspaceSegs(names);
  const out: string[] = [];
  const spend = (n: number): boolean => {
    budget.steps -= n;
    if (budget.steps >= 0) return true;
    budget.capped = true;
    return false;
  };
  const subdirs = (d: string): string[] => {
    let l = budget.listed.get(d);
    if (!l) {
      l = { subdirs: [], names: [] };
      try {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          if (e.isDirectory() && !SKIP_SEG(e.name)) l.subdirs.push(e.name);
          if (isListedName(e.name)) l.names.push(e.name);
        }
        l.subdirs.sort();
      } catch (e) {
        if (!isAbsent(e)) budget.capped = true;
      }
      budget.listed.set(d, l);
    }
    return spend(l.subdirs.length) ? l.subdirs : [];
  };
  const there = (d: string): boolean => {
    try {
      fs.statSync(d);
      return true;
    } catch (e) {
      if (!isAbsent(e)) budget.capped = true;
      return false;
    }
  };
  // a folder reached twice at the same segment names the same folders (its depth is its own)
  const seen = new Set<string>();
  // `listed`: every folder on the way was found by listing its parent, so `d` is there and is its own realpath
  const walk = (d: string, i: number, depth: number, listed: boolean): void => {
    const key = `${i}\0${d}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (!spend(1)) return;
    const cut = budget.left <= 0 || depth > WORKSPACE_MAX_DEPTH;
    if (cut || i === segs.length) {
      if ((cut && budget.capped) || (!listed && !there(d))) return; // a plain name is joined unseen: there may be no such folder
      if (cut) {
        budget.capped = true;
        return;
      }
      const real = listed ? d : realOf(d);
      if (real) out.push(real);
      budget.left--;
      return;
    }
    const seg = segs[i]!;
    if (seg === GLOB_STAR) {
      walk(d, i + 1, depth, listed);
      for (const n of subdirs(d)) walk(path.join(d, n), i, depth + 1, listed);
    } else if (typeof seg === 'string') {
      if (!SKIP_SEG(seg)) walk(path.join(d, seg), i + 1, depth + 1, false);
    } else {
      // a long name against a long pattern costs more than one look
      for (const n of subdirs(d)) if (spend((n.length * seg.length) >> 8) && matchGlob(seg, n.split(''), { wild: wildChar })) walk(path.join(d, n), i + 1, depth + 1, listed);
    }
  };
  walk(root, 0, 0, true);
  // `{a,b}`, `[ab]` and `@(a|b)` are read as plain characters here: the package manager may find folders by them
  if (out.length === 0 && /[{[(]/.test(pat)) budget.capped = true;
  return out;
}

/**
 * #auto-work suspension (8.2.4 plan §B "Suspension when gate-class files change"): the config closure of a set of
 * roots — the closure files (isClosureName, plus `.cargo/config[.toml]`) in each root, in every package dir a
 * workspace declaration names (package.json `workspaces`, pnpm-workspace.yaml, Cargo `[workspace] members`,
 * go.work `use`), and on the chain from each extra dir up to its root; never under node_modules or .git. Shares
 * closureOf's digest cache and file hashing. A root that does not exist adds nothing; a symlinked package dir
 * leaving its root is skipped.
 */
export function closureOfRoots(roots: readonly string[], opts: ClosureOfRootsOptions = {}): RootsClosure {
  const all: RootsClosureFile[] = [];
  let ndirs = 0;
  const budget: WorkspaceBudget = { left: WORKSPACE_MAX_DIRS, steps: WORKSPACE_MAX_STEPS, capped: false, listed: new Map() };
  const realRoots = [...new Set(roots.map((r) => realOf(r)).filter((r): r is string => r !== null))].sort();
  for (const root of realRoots) {
    const dirs = new Set<string>([root]);
    const addChain = (p: string): void => {
      let d = p;
      // up to the root, or to a folder that is in already: its own chain is too
      while (!dirs.has(d) && inside(root, d)) {
        if (!path.relative(root, d).split(path.sep).some(SKIP_SEG)) dirs.add(d);
        d = path.dirname(d);
      }
    };
    const cut = (): void => void (budget.capped = true);
    for (const pat of new Set(workspacePatterns(root, cut))) for (const d of expandPattern(root, pat, budget)) {
      if (inside(root, d)) addChain(d);
    }
    for (const x of opts.dirs ?? []) addChain(realOf(x) ?? x);
    ndirs += dirs.size;
    for (const f of closureFilesIn(root, dirs, opts.cache, undefined, true, cut, budget.listed)) all.push({ root, ...f });
    for (const f of yarnReleases(root, opts.cache, cut)) all.push({ root, ...f });
  }
  const digest = tagged(shaHex(canonicalJson({ roots: realRoots.map((root) => ({ root, files: all.filter((f) => f.root === root).map(({ rel, sha256 }) => ({ rel, sha256 })) })) })));
  return { digest, all, dirs: ndirs, capped: budget.capped };
}

/** The repo-relative paths that differ between two closures of the same roots (added, removed or changed), sorted. */
export function closureChanges(before: RootsClosure, after: RootsClosure): Array<{ root: string; rel: string }> {
  const key = (f: RootsClosureFile): string => `${f.root}\u0000${f.rel}`;
  const a = new Map(before.all.map((f) => [key(f), f.sha256]));
  const b = new Map(after.all.map((f) => [key(f), f.sha256]));
  const out: Array<{ root: string; rel: string }> = [];
  for (const k of new Set([...a.keys(), ...b.keys()])) if (a.get(k) !== b.get(k)) {
    const [root, rel] = k.split('\u0000') as [string, string];
    out.push({ root, rel });
  }
  return out.sort((x, y) => (x.root + x.rel < y.root + y.rel ? -1 : 1));
}

/** The repo-relative argv path words of every run check (for the protected set). */
export function runPathWords(compiled: CompiledLoop): string[] {
  const out: string[] = [];
  for (const n of compiled.nodes) if (n.type === 'check' && n.run) out.push(...argvPathWords(n.run));
  return out;
}

/**
 * The content hash (see the header). `parsed` is the JSON.parse of the file (hashed canonically), `calleeHash`
 * gives each callee's current content hash (or null).
 */
export function computeLoopHash(parsed: unknown, compiled: CompiledLoop, ctx: HashContext, calleeHash: (callee: string) => string | null): LoopHash {
  const defHash = tagged(shaHex(canonicalJson(parsed)));
  const argv: NodeArgvDigest[] = [];
  const calls: CallDigest[] = [];
  for (const n of compiled.nodes) {
    if (n.type === 'check' && n.run) argv.push({ node: n.id, argv0: argv0Digest(n.run[0]!, ctx), files: argvFileDigests(n.run, ctx) });
    if (n.type === 'call') calls.push({ node: n.id, pin: n.loop, callee: n.callee, calleeHash: calleeHash(n.callee) });
  }
  const closure = closureOf(compiled, ctx);
  const core = { v: LOOP_HASH_VERSION, def: defHash, argv, calls };
  const coreHash = tagged(shaHex(canonicalJson(core)));
  const contentHash = tagged(shaHex(canonicalJson({ ...core, closure: closure.digest })));
  return { contentHash, coreHash, defHash, argv, closure, calls };
}

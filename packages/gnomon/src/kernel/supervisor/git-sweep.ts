/**
 * @symbol #git-sweep
 * @symbol #file-marks
 * Gnomon taint arc D4 §4a "sweep" (arky-d4-plan): after each Bash or gnomon_check / gnomon_run result in a tainted
 * session, and at stop, drain and exit, the kernel lists the worktree's changed paths, hashes them, and writes
 * file.written{tool:'sweep'} for each file whose hash is new since the baseline taken at first taint.
 *
 *   pure     parseStatusZ (`git status -z --porcelain=v1 -uall`), parseNameOnlyZ (`git diff --name-only -z`),
 *            underPrefix (repo-top paths → root-relative), sweepDiff (baseline map vs current map → the new writes
 *            and the next baseline)
 *   impure   gitSweepPaths(root, {anchorHead?, timeoutMs?}) runs git with execFile (cwd = root) and hashPaths reads the
 *            files. Addendum 2: with `timeoutMs` (the kernel passes SWEEP_GIT_TIMEOUT_MS) a git the kernel spawned itself
 *            past the bound is killed (execFile's own child, nothing else) and the sweep is 'timeout': the caller writes
 *            no rows and records session.anomaly{why:sweep-timeout}. Nothing else is ever signalled. git runs with the anchored command-scope config
 *            (#shell-readonly ANCHOR_GIT_CONFIG: no fsmonitor, hooks, pager or credential helper) and
 *            GIT_OPTIONAL_LOCKS=0 (status takes no index lock).
 *
 * Gitignored files are not swept (Aegis risk 9). Memory dirs are not git worktrees: the caller hashes them directly
 * and feeds sweepDiff the same way.
 */
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ANCHOR_GIT_CONFIG } from './shell-readonly.js';

/** One `git status --porcelain=v1 -z` entry (paths repo-top-relative, '/'-separated). */
export interface StatusEntry {
  /** the two status letters, e.g. ' M', '??', 'R ' */
  xy: string;
  path: string;
  /** a rename's or copy's source */
  from?: string;
}

/** Parse `git status -z --porcelain=v1 [-uall]` output. Ignored entries (`!!`) are dropped. */
export function parseStatusZ(out: string): StatusEntry[] {
  const parts = out.split('\0');
  const res: StatusEntry[] = [];
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i]!;
    if (rec.length < 4 || rec[2] !== ' ') continue;
    const xy = rec.slice(0, 2);
    const p = rec.slice(3);
    if (xy === '!!') continue;
    if (xy[0] === 'R' || xy[0] === 'C' || xy[1] === 'R' || xy[1] === 'C') {
      const from = parts[++i];
      res.push(from !== undefined && from !== '' ? { xy, path: p, from } : { xy, path: p });
      continue;
    }
    res.push({ xy, path: p });
  }
  return res;
}

/** Parse `git diff --name-only -z` output. */
export function parseNameOnlyZ(out: string): string[] {
  return out.split('\0').filter((s) => s.length > 0);
}

/** The paths under a root's repo prefix (`git rev-parse --show-prefix`, '' or 'sub/dir/'), made root-relative. */
export function underPrefix(paths: readonly string[], prefix: string): string[] {
  const pre = prefix.replace(/\\/g, '/');
  if (pre === '') return [...paths];
  const p = pre.endsWith('/') ? pre : `${pre}/`;
  return paths.filter((x) => x.startsWith(p)).map((x) => x.slice(p.length));
}

/** The paths a status lists that may hold new content: everything but pure deletions (a deleted file has no hash). */
export function statusPaths(entries: readonly StatusEntry[]): string[] {
  const out = new Set<string>();
  for (const e of entries) if (!(e.xy === ' D' || e.xy === 'D ' || e.xy === 'DD')) out.add(e.path);
  return [...out];
}

/** A path → content hash (`sha256:<hex>`), or null when unreadable or gone. */
export type HashMap = ReadonlyMap<string, string | null>;

/**
 * The sweep step: every path whose current hash is present and differs from the baseline's is a new write (one
 * file.written{tool:'sweep'} each). `next` is the baseline for the following sweep: the old one with the current
 * hashes laid over it (a path that went clean keeps its old hash, so going dirty again with the same content is
 * no new write).
 */
export function sweepDiff(baseline: HashMap, current: HashMap): { changed: Array<{ path: string; postHash: string }>; next: Map<string, string | null> } {
  const changed: Array<{ path: string; postHash: string }> = [];
  const next = new Map(baseline);
  for (const [p, h] of current) {
    if (h !== null && baseline.get(p) !== h) changed.push({ path: p, postHash: h });
    next.set(p, h);
  }
  changed.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { changed, next };
}

/* ── impure: git and the files (never kills or signals anything) ──────────────────────────────────────────────── */

const MAX_BUFFER = 32 * 1024 * 1024;

/**
 * Aegis 8.2.4 M4: the kernel's git in a session-controlled worktree must not run a program the SESSION chose. The
 * session can write files in the tree (an in-tree `.gitattributes` naming a filter driver, `diff=`/`-diff`, `text`,
 * `ident`, `working-tree-encoding`) but not the git dir's config or info/ (the profile denies them), nor the user's
 * global config. So the kernel's git reads NO in-tree attributes: GIT_ATTR_SOURCE names the empty tree (git 2.42+;
 * a git too old to know it ignores the variable, and the per-driver blanking below still holds), plus
 * core.attributesFile=/dev/null, GIT_ATTR_NOSYSTEM and GIT_CONFIG_NOSYSTEM. Every filter driver the readable config
 * names is blanked too (clean, smudge and process empty, required off), and diff calls pass --no-textconv and
 * --no-ext-diff. git then compares raw bytes, so a filter can neither run nor lie about content.
 */
export const KERNEL_GIT_ATTR_CONFIG: ReadonlyArray<readonly [string, string]> = Object.freeze([['core.attributesFile', '/dev/null']] as const);

/** The empty tree in each object format (git knows it without the object being stored). */
export const EMPTY_TREE = Object.freeze({ sha1: '4b825dc642cb6eb9a060e54bf8d69288fbee4904', sha256: '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321' } as const);

/** The env git runs with: the anchored command-scope config, no optional locks, no pager, no lazy fetch, no prompt. */
export function sweepGitEnv(base: NodeJS.ProcessEnv = process.env, extra: ReadonlyArray<readonly [string, string]> = []): NodeJS.ProcessEnv {
  const config = [...ANCHOR_GIT_CONFIG, ...KERNEL_GIT_ATTR_CONFIG, ...extra];
  const env: NodeJS.ProcessEnv = { ...base, GIT_OPTIONAL_LOCKS: '0', GIT_PAGER: 'cat', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1', GIT_CONFIG_COUNT: String(config.length) };
  config.forEach(([k, v], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = k;
    env[`GIT_CONFIG_VALUE_${i}`] = v;
  });
  return env;
}

/**
 * Aegis 8.2.4 M4: the env for the kernel's git in `root` (sweepGitEnv plus GIT_ATTR_SOURCE = the empty tree of the
 * repo's object format, and every configured filter driver blanked). Two config reads run first (rev-parse and
 * config, neither reads attributes or runs a filter); their answers are cached per root for FORMAT_CACHE_MS.
 */
export function kernelGitEnv(root: string, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const probe = probeRepo(root, base);
  const env = sweepGitEnv(base, probe.drivers.flatMap((d) => [[`filter.${d}.clean`, ''], [`filter.${d}.smudge`, ''], [`filter.${d}.process`, ''], [`filter.${d}.required`, 'false']] as const));
  env.GIT_ATTR_SOURCE = EMPTY_TREE[probe.format];
  return env;
}

/**
 * Aegis 8.2.4 M4, for a caller with its own hardened env (localGitEnv: no global or system config): GIT_ATTR_SOURCE,
 * GIT_ATTR_NOSYSTEM, GIT_CONFIG_NOSYSTEM and the GIT_CONFIG_COUNT entries (the anchored config, attributesFile and
 * the filter blanking). Spread it over that env; it carries no other variable.
 */
export function attrNeutral(root: string): Record<string, string> {
  const e = kernelGitEnv(root);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(e)) if (v !== undefined && (k.startsWith('GIT_CONFIG_') || k === 'GIT_ATTR_SOURCE' || k === 'GIT_ATTR_NOSYSTEM')) out[k] = v;
  return out;
}

const FORMAT_CACHE_MS = 10_000;
const probeCache = new Map<string, { at: number; format: 'sha1' | 'sha256'; drivers: string[] }>();

function probeRepo(root: string, base: NodeJS.ProcessEnv): { format: 'sha1' | 'sha256'; drivers: string[] } {
  const hit = probeCache.get(root);
  if (hit && Date.now() - hit.at < FORMAT_CACHE_MS) return hit;
  const env = sweepGitEnv(base);
  const run = (args: string[]): string | null => {
    try {
      return execFileSync('git', args, { cwd: root, env, timeout: 5_000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, encoding: 'utf8' });
    } catch {
      return null;
    }
  };
  const format = run(['rev-parse', '--show-object-format'])?.trim() === 'sha256' ? 'sha256' : 'sha1';
  const drivers = new Set<string>();
  for (const line of (run(['config', '-z', '--name-only', '--get-regexp', '^filter\\.']) ?? '').split('\0')) {
    const m = /^filter\.(.+)\.[^.]+$/s.exec(line.trim());
    if (m && m[1]!.length <= 256) drivers.add(m[1]!);
  }
  const r = { at: Date.now(), format, drivers: [...drivers].slice(0, 64) } as const;
  probeCache.set(root, { ...r, drivers: [...r.drivers] });
  return { format: r.format, drivers: [...r.drivers] };
}

/** Addendum 2: the sweep's bound on one git call (the git child the kernel spawned is killed past it). */
export const SWEEP_GIT_TIMEOUT_MS = 30_000;

/** A git call's outcome: its stdout, a timeout (its own child killed), or null on any other failure. */
export type GitOut = string | null | { timeout: true };

/** Run git in `root`. Without `timeoutMs` git ends on its own; with it, ONLY this git child is killed past the bound. */
export function runGitBounded(root: string, args: readonly string[], env: NodeJS.ProcessEnv = kernelGitEnv(root), timeoutMs?: number): Promise<GitOut> {
  return new Promise((resolve) => {
    try {
      execFile('git', [...args], { cwd: root, env, windowsHide: true, maxBuffer: MAX_BUFFER, encoding: 'utf8', ...(timeoutMs ? { timeout: timeoutMs, killSignal: 'SIGKILL' as const } : {}) }, (err, out) => {
        if (err && timeoutMs && (err as { killed?: boolean }).killed === true) resolve({ timeout: true });
        else resolve(err ? null : String(out));
      });
    } catch {
      resolve(null);
    }
  });
}

/** Run git in `root`; resolves its stdout, or null on any failure. No timeout and no kill: git ends on its own. */
export async function runGit(root: string, args: readonly string[], env: NodeJS.ProcessEnv = kernelGitEnv(root)): Promise<string | null> {
  const r = await runGitBounded(root, args, env);
  return typeof r === 'string' ? r : null;
}

/**
 * The root-relative paths a sweep hashes: `git status -z --porcelain=v1 -uall` (tracked changes and untracked files,
 * not ignored ones), plus, given the anchor HEAD, `git diff --name-only -z <anchor>` (content the session committed
 * since the anchor). null when git fails (the caller treats the sweep as not done).
 */
export async function gitSweepPaths(root: string, o: { anchorHead?: string | null; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<string[] | null | 'timeout'> {
  const env = o.env ?? kernelGitEnv(root);
  const [status, prefix] = await Promise.all([
    runGitBounded(root, ['-c', 'core.quotepath=off', 'status', '-z', '--porcelain=v1', '-uall'], env, o.timeoutMs),
    runGitBounded(root, ['rev-parse', '--show-prefix'], env, o.timeoutMs),
  ]);
  if (typeof status === 'object' && status !== null) return 'timeout';
  if (typeof prefix === 'object' && prefix !== null) return 'timeout';
  if (status === null || prefix === null) return null;
  const pre = prefix.trim();
  const out = new Set(underPrefix(statusPaths(parseStatusZ(status)), pre));
  if (o.anchorHead && /^[0-9a-f]{40,64}$/.test(o.anchorHead)) {
    const committed = await runGitBounded(root, ['diff', '--name-only', '--no-renames', '-z', o.anchorHead, '--'], env, o.timeoutMs);
    if (typeof committed === 'object' && committed !== null) return 'timeout';
    // an anchor git can't resolve (gone, or never a commit here) loses only the committed half: the status still sweeps
    if (committed !== null) for (const p of underPrefix(parseNameOnlyZ(committed), pre)) out.add(p);
  }
  return [...out].sort();
}

/** Hash root-relative paths as file.written's postHash (`sha256:<hex>` of the bytes); unreadable or gone = null. */
export async function hashPaths(root: string, rels: readonly string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  for (const rel of rels) {
    try {
      const st = await fs.promises.lstat(path.join(root, rel));
      if (!st.isFile()) {
        out.set(rel, null);
        continue;
      }
      out.set(rel, `sha256:${createHash('sha256').update(await fs.promises.readFile(path.join(root, rel))).digest('hex')}`);
    } catch {
      out.set(rel, null);
    }
  }
  return out;
}

/** Aegis 8.2.4 H1: the most files a memory-dir sweep lists (a dir past it is listed up to the cap, in name order). */
export const MEMORY_SWEEP_CAP = 2000;

/**
 * Aegis 8.2.4 H1: the dir-relative ('/'-separated) regular files under a Claude memory dir, for the sweep to hash
 * (a memory dir is not a git worktree). Symlinks are not followed (lstat); a missing dir is empty. Bounded by `cap`
 * and a depth of 8; sorted.
 */
export async function memoryDirFiles(root: string, cap = MEMORY_SWEEP_CAP): Promise<string[]> {
  const out: string[] = [];
  const walk = async (rel: string, depth: number): Promise<void> => {
    if (depth > 8 || out.length >= cap) return;
    let names: fs.Dirent[];
    try {
      names = await fs.promises.readdir(path.join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    names.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const d of names) {
      if (out.length >= cap) return;
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isFile()) out.push(r);
      else if (d.isDirectory()) await walk(r, depth + 1);
    }
  };
  await walk('', 0);
  return out.sort();
}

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
 *   impure   gitSweepPaths(root, {anchorHead?}) runs git with execFile (cwd = root) and hashPaths reads the files.
 *            They never kill or signal anything: no timeout, no kill. git runs with the anchored command-scope config
 *            (#shell-readonly ANCHOR_GIT_CONFIG: no fsmonitor, hooks, pager or credential helper) and
 *            GIT_OPTIONAL_LOCKS=0 (status takes no index lock).
 *
 * Gitignored files are not swept (Aegis risk 9). Memory dirs are not git worktrees: the caller hashes them directly
 * and feeds sweepDiff the same way.
 */
import { execFile } from 'node:child_process';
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

/** The env git runs with: the anchored command-scope config, no optional locks, no pager, no lazy fetch, no prompt. */
export function sweepGitEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, GIT_OPTIONAL_LOCKS: '0', GIT_PAGER: 'cat', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_COUNT: String(ANCHOR_GIT_CONFIG.length) };
  ANCHOR_GIT_CONFIG.forEach(([k, v], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = k;
    env[`GIT_CONFIG_VALUE_${i}`] = v;
  });
  return env;
}

/** Run git in `root`; resolves its stdout, or null on any failure. No timeout and no kill: git ends on its own. */
export function runGit(root: string, args: readonly string[], env: NodeJS.ProcessEnv = sweepGitEnv()): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      execFile('git', [...args], { cwd: root, env, windowsHide: true, maxBuffer: MAX_BUFFER, encoding: 'utf8' }, (err, out) => resolve(err ? null : String(out)));
    } catch {
      resolve(null);
    }
  });
}

/**
 * The root-relative paths a sweep hashes: `git status -z --porcelain=v1 -uall` (tracked changes and untracked files,
 * not ignored ones), plus, given the anchor HEAD, `git diff --name-only -z <anchor>` (content the session committed
 * since the anchor). null when git fails (the caller treats the sweep as not done).
 */
export async function gitSweepPaths(root: string, o: { anchorHead?: string | null; env?: NodeJS.ProcessEnv } = {}): Promise<string[] | null> {
  const env = o.env ?? sweepGitEnv();
  const [status, prefix] = await Promise.all([
    runGit(root, ['-c', 'core.quotepath=off', 'status', '-z', '--porcelain=v1', '-uall'], env),
    runGit(root, ['rev-parse', '--show-prefix'], env),
  ]);
  if (status === null || prefix === null) return null;
  const pre = prefix.trim();
  const out = new Set(underPrefix(statusPaths(parseStatusZ(status)), pre));
  if (o.anchorHead && /^[0-9a-f]{40,64}$/.test(o.anchorHead)) {
    const committed = await runGit(root, ['diff', '--name-only', '--no-renames', '-z', o.anchorHead, '--'], env);
    if (committed === null) return null;
    for (const p of underPrefix(parseNameOnlyZ(committed), pre)) out.add(p);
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

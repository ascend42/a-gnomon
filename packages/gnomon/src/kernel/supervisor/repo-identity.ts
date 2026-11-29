/**
 * @symbol #always-rules
 *
 * #always-rules repo identity (TD-2026-11-29-483 item 2, 8.2.3 slice A). A learned rule and a standing grant are
 * keyed on the REPO, not on the session's root set: `ruleRepoKeyOf(roots)` = sha256(realpath(git common dir)) of
 * the roots, so a rule learned in one worktree session applies in the next worktree session and in the main
 * checkout of the same repository, and never in another repository. The roots still bound argument matching
 * (#prefix-policy, the auto-edits pass); only the KEY changes.
 *
 * Resolution, kernel-side and fail closed (any doubt ⇒ the legacy key, which is the old, narrower behaviour):
 *   1. every root is realpath'd; walk up from each to the first `.git` entry (lstat, never followed);
 *   2. a `.git` DIRECTORY is the common dir;
 *   3. a `.git` FILE (a linked worktree) must be one line `gitdir: <abs>`; that gitdir must hold `commondir`
 *      (relative or absolute) AND a `gitdir` file pointing BACK at this `.git` file (realpath equal), so a stray
 *      `.git` file in a downloaded tree cannot borrow another repo's rules: the back link lives inside the other
 *      repo's own `.git`, which no session can write (the session profile write-denies `.git`);
 *   4. every root must resolve to the SAME common dir, else the legacy key.
 * MIGRATION: rules learned before 8.2.3 carry `repoKeyOf(roots)`; `legacyRepoKeyOf` is that key and the matcher
 * takes both (match either key: the old key cannot be re-derived into the new one, a hash is one-way).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { repoKeyOf } from './repo-hooks.js';

const sha = (s: string): string => `sha256:${createHash('sha256').update(s, 'utf8').digest('hex')}`;
const MAX_GIT_FILE_BYTES = 4096;
const MAX_WALK = 64;

const real = (p: string): string | null => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
};

function smallText(p: string): string | null {
  try {
    const st = fs.lstatSync(p);
    if (!st.isFile() || st.size > MAX_GIT_FILE_BYTES) return null;
    return fs.readFileSync(p, 'utf8');
  } catch {
    return null;
  }
}

/** The realpath of the git common dir of `root`, or null (not a repo, or a linkage that does not verify). */
export function gitCommonDirOf(root: string): string | null {
  let dir = real(root);
  for (let i = 0; dir && i < MAX_WALK; i++) {
    const dotGit = path.join(dir, '.git');
    let st: fs.Stats | null = null;
    try {
      st = fs.lstatSync(dotGit);
    } catch {
      st = null;
    }
    if (st?.isDirectory()) return real(dotGit);
    if (st?.isFile()) {
      const text = smallText(dotGit);
      const m = text ? /^gitdir: (.+)\r?\n?$/.exec(text) : null;
      if (!m) return null;
      const gitdir = real(path.resolve(dir, m[1]!.trim()));
      if (!gitdir) return null;
      // the back link: <gitdir>/gitdir names THIS .git file (git writes it for every linked worktree)
      const back = smallText(path.join(gitdir, 'gitdir'));
      if (!back || real(path.resolve(gitdir, back.trim())) !== real(dotGit)) return null;

      const common = smallText(path.join(gitdir, 'commondir'));
      if (!common) return null;
      const c = real(path.resolve(gitdir, common.trim()));
      return c && fs.existsSync(path.join(c, 'HEAD')) ? c : null;
    }
    if (st) return null; // a .git that is neither (a symlink, a socket): fail closed
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
  return null;
}

/** The pre-8.2.3 key: the session's realpath'd, deduped root set (repo-hooks.ts repoKeyOf). */
export function legacyRepoKeyOf(roots: readonly string[]): string {
  return repoKeyOf(roots);
}

/** The repo key a learned rule and a standing grant use: sha256 of the git common dir's realpath, else the legacy key. */
export function ruleRepoKeyOf(roots: readonly string[]): string {
  if (!roots.length) return repoKeyOf(roots);
  const dirs = new Set<string | null>(roots.map((r) => gitCommonDirOf(r)));
  if (dirs.size !== 1 || dirs.has(null)) return repoKeyOf(roots);
  return sha([...dirs][0]!);
}

/** Every key a rule for these roots may be stored under: the repo key first, then the legacy key when it differs. */
export function ruleRepoKeysOf(roots: readonly string[]): string[] {
  const k = ruleRepoKeyOf(roots);
  const old = repoKeyOf(roots);
  return k === old ? [k] : [k, old];
}

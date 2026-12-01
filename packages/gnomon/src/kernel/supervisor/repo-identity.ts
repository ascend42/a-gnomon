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
 *      (relative or absolute) AND a `gitdir` file pointing BACK at this `.git` file (realpath equal), AND (Aegis
 *      #158 H1) the gitdir must sit exactly in `<common>/worktrees/` (realpath(dirname(gitdir)) ===
 *      realpath(common)/worktrees), AND the common dir must not lie inside the session's own roots unless it is a
 *      root's own `.git`. The session profile does NOT write-deny `.git` (spec §15.5 :2026), so a session can build
 *      any link file inside its roots: these checks make a link that resolves to another repo's common dir need
 *      files inside THAT repo's `.git/worktrees`, which lies outside the roots (a session writes only there);
 *   4. every root must resolve to the SAME common dir, else the legacy key.
 * MIGRATION: rules learned before 8.2.3 carry `repoKeyOf(roots)`; `legacyRepoKeyOf` is that key and the matcher
 * takes both (match either key: the old key cannot be re-derived into the new one, a hash is one-way).
 *
 * 8.2.4 (T-2026-11-29-011, Aegis lows on #158):
 *   - DOMAIN-SEPARATED (item 3): the key is sha256("gitdir\0" + realpath(common dir) + "\0" + discriminator), never a
 *     bare path hash, so it can never equal another sha256-of-a-string key.
 *   - RE-CLONE DISCRIMINATOR (item 2): `dev:ino:birthtimeNs` of the common dir (one lstat, bigint). A repo deleted
 *     and another cloned at the same path gets a new `.git` dir, so a new inode and birth time, so a new key: the
 *     old repo's rules do not carry over. Chosen over the root commit because it is one kernel-side stat (no git
 *     spawn, no reading the session-writable object store), it tells apart a fork or a lookalike of the same
 *     project (which share the root commit) and it exists for an empty repo (which has no commit). Costs, fail
 *     closed: a re-clone of the SAME repo, a restore from backup or a move to another volume also starts with no
 *     rules (they are learned again). Residual: on a Linux file system without birth time (birthtimeNs 0) only
 *     dev:ino remain, and an inode reused for the new `.git` would keep the old key. A stat failure ⇒ the legacy key.
 *   - REKEY (item 1): the 8.2.3 key (sha256 of the bare path, `repoKeyV823Of`) and the pre-8.2.3 root-set key are
 *     both legacy. `ruleRepoKeysOf` lists the new key first, then the legacy keys; the daemon writes
 *     approval.rule.rekeyed{ruleId, from, to} on a rule's first match through a legacy key, and the RuleBook then
 *     holds it under the new key only (rules.ts). A legacy rule cannot be told apart across a re-clone (its key
 *     has no discriminator): it matches, and rekeys, once in whatever repo sits at its path (stated residual).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { repoKeyOf } from './repo-hooks.js';

const sha = (s: string): string => `sha256:${createHash('sha256').update(s, 'utf8').digest('hex')}`;
/** T-2026-11-29-011 item 3: the repo key's hash domain (sha256("gitdir\0" + path + "\0" + discriminator)). */
export const REPO_KEY_DOMAIN = 'gitdir';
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
export function gitCommonDirOf(root: string, sessionRoots: readonly string[] = [root]): string | null {
  const roots = sessionRoots.map((r) => real(r)).filter((r): r is string => r !== null);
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
      if (!c || !fs.existsSync(path.join(c, 'HEAD'))) return null;
      // Aegis #158 H1: git keeps a linked worktree's gitdir at <common>/worktrees/<name>, nowhere else
      if (real(path.dirname(gitdir)) !== path.join(c, 'worktrees')) return null;
      // … and a common dir inside the session's own roots (writable by the session) is never another repo's identity,
      // unless it is a root's own .git
      if (roots.some((r) => (c === r || c.startsWith(r + path.sep)) && c !== path.join(r, '.git'))) return null;
      return c;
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

/** The one git common dir every root resolves to, or null (no roots, no repo, or roots in different repos). */
function commonDirOfRoots(roots: readonly string[]): string | null {
  if (!roots.length) return null;
  const dirs = new Set<string | null>(roots.map((r) => gitCommonDirOf(r, roots)));
  return dirs.size !== 1 || dirs.has(null) ? null : [...dirs][0]!;
}

/** T-2026-11-29-011 item 2: the common dir's re-clone discriminator `dev:ino:birthtimeNs` (lstat, bigint), or null. */
export function gitDirDiscriminator(commonDir: string): string | null {
  try {
    const st = fs.lstatSync(commonDir, { bigint: true });
    if (!st.isDirectory()) return null;
    return `${st.dev}:${st.ino}:${st.birthtimeNs}`;
  } catch {
    return null;
  }
}

/** The repo key of a common dir: sha256("gitdir\0" + path + "\0" + discriminator) (items 2 and 3), or null. */
export function repoKeyOfCommonDir(commonDir: string): string | null {
  const d = gitDirDiscriminator(commonDir);
  return d === null ? null : sha(`${REPO_KEY_DOMAIN}\0${commonDir}\0${d}`);
}

/**
 * The repo key a learned rule and a standing grant use: the domain-separated, re-clone-discriminated hash of the git
 * common dir (repoKeyOfCommonDir), else the legacy root-set key (fail closed: the old, narrower behaviour).
 */
export function ruleRepoKeyOf(roots: readonly string[]): string {
  const c = commonDirOfRoots(roots);
  return (c !== null ? repoKeyOfCommonDir(c) : null) ?? repoKeyOf(roots);
}

/** The 8.2.3 repo key (sha256 of the common dir's bare realpath), now legacy; null where 8.2.3 used the root-set key. */
export function repoKeyV823Of(roots: readonly string[]): string | null {
  const c = commonDirOfRoots(roots);
  return c === null ? null : sha(c);
}

/**
 * Every key a rule for these roots may be stored under, deduped: the repo key first, then the legacy keys (the 8.2.3
 * bare-path key, then the pre-8.2.3 root-set key). A match through any but the first rekeys the rule (rules.ts).
 */
export function ruleRepoKeysOf(roots: readonly string[]): string[] {
  const out = [ruleRepoKeyOf(roots)];
  for (const k of [repoKeyV823Of(roots), repoKeyOf(roots)]) if (k !== null && !out.includes(k)) out.push(k);
  return out;
}

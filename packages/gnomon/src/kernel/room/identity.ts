/**
 * @symbol #repo-room
 *
 * #repo-room identity (spec §3.10 "Concepts", 8.3:linked-sessions slice 7; G-ROOM-01): which room a session is in,
 * and on which lane.
 *
 *   repoId  `repoKeyOfCommonDir` (supervisor/repo-identity.ts) of the VERIFIED git common dir every root resolves
 *           to (`gitCommonDirOf`, with its worktree back-link, `<common>/worktrees/` and inside-the-roots checks).
 *           Non-null only: roots with no verified common dir, roots in two repos and a plain folder have NO room
 *           (null). The root-set fallback key (`ruleRepoKeyOf`) is never a repoId and is not imported here. The main
 *           checkout and every linked worktree of one repo share the repoId; two clones do not (another common
 *           dir, and the key carries the dir's dev:ino:birthtime).
 *   lane    `main` when the `.git` above the lane root is a DIRECTORY (and is the common dir); `wt:<name>` when it
 *           is a FILE that `gitCommonDirOf` verified, where <name> is the basename of the worktree's git dir
 *           (`<common>/worktrees/<name>`, git's own name for it). The name is agent-influenced: it must be clean
 *           display text of at most 80 code points, else the root has no lane and so no room.
 *   branch  from the lane's own HEAD (lanes.ts `readHead`); left out when HEAD is detached, refused, or on a branch the
 *           room cannot name.
 *
 * A repository opened through a macOS alias (manifest/path-spelling.ts) has the room, the lane and the top of its plain path.
 *
 * Everything here reads the file system through bounded pointer reads and lstat; nothing spawns git, and no call
 * throws. The supervisor calls `roomPlaceOf` once at open and once at resume (slice 10).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ROOM_TEXT_MAX, type RoomLane } from '@a-company/gnomon-contracts';
import { readGitPointer } from '../manifest/layers.js';
import { gitCommonDirOf, repoKeyOfCommonDir } from '../supervisor/repo-identity.js';
import { isCleanRoomText, readHead } from './lanes.js';
import { unaliasedReal } from '../manifest/path-spelling.js';

const MAX_WALK = 64;

const real = (p: string): string | null => {
  try {
    return unaliasedReal(fs.realpathSync.native(p));
  } catch {
    return null;
  }
};

/** The one verified git common dir every root resolves to, or null (no roots, no repo, an unverified link, two repos). */
export function commonDirOfRoots(roots: readonly string[]): string | null {
  if (!roots.length) return null;
  let common: string | null = null;
  for (const r of roots) {
    let c: string | null;
    try {
      c = gitCommonDirOf(r, roots);
    } catch {
      c = null;
    }
    if (c !== null) c = unaliasedReal(c);
    if (c === null || (common !== null && c !== common)) return null;
    common = c;
  }
  return common;
}

/** The room of a session's roots: the repo key of their verified common dir, or null (no room). */
export function repoIdOfRoots(roots: readonly string[]): string | null {
  const c = commonDirOfRoots(roots);
  return c === null ? null : repoKeyOfCommonDir(c);
}

export interface LanePlace {
  lane: RoomLane;
  /** the verified common dir (realpath) */
  commonDir: string;
  /** the lane's own HEAD file: `<common>/HEAD`, or `<common>/worktrees/<name>/HEAD` */
  headPath: string;
  /** the checkout's top folder (realpath): the folder that holds the `.git` entry. A repo-relative path is relative to it. */
  top: string;
}

/** The lane of one root, or null (no verified common dir, or a worktree name that is not clean display text). */
export function laneOfRoot(root: string, sessionRoots: readonly string[] = [root]): LanePlace | null {
  let commonDir: string | null;
  try {
    commonDir = gitCommonDirOf(root, sessionRoots);
  } catch {
    commonDir = null;
  }
  if (commonDir === null) return null;
  commonDir = unaliasedReal(commonDir);
  let dir = real(root);
  for (let i = 0; dir && i < MAX_WALK; i++) {
    const dotGit = path.join(dir, '.git');
    let st: fs.Stats | null = null;
    try {
      st = fs.lstatSync(dotGit);
    } catch {
      st = null;
    }
    if (st?.isDirectory()) {
      if (real(dotGit) !== commonDir) return null;
      return { lane: { kind: 'main' }, commonDir, headPath: path.join(commonDir, 'HEAD'), top: dir };
    }
    if (st?.isFile()) {
      let text: string;
      try {
        text = readGitPointer(dotGit);
      } catch {
        return null;
      }
      const m = /^gitdir: (.+)\r?\n?$/.exec(text);
      if (!m) return null;
      const gitdir = real(path.resolve(dir, m[1]!.trim()));
      // the same placement gitCommonDirOf verified, checked on the path this read resolved (the file may have changed)
      if (!gitdir || real(path.dirname(gitdir)) !== path.join(commonDir, 'worktrees')) return null;
      const name = path.basename(gitdir);
      if (!isCleanRoomText(name, ROOM_TEXT_MAX.name)) return null;
      return { lane: { kind: 'wt', name }, commonDir, headPath: path.join(gitdir, 'HEAD'), top: dir };
    }
    if (st) return null;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
  return null;
}

export interface RoomPlace extends LanePlace {
  repoId: string;
  /** the lane's HEAD as a room row carries it (`refs/heads/<branch>`, a commit id or `unnamed`); null when refused */
  head: string | null;
  /** the lane's branch; absent when HEAD is detached, refused or `unnamed` */
  branch?: string;
}

/**
 * Where a session stands: its room (all `roots` must share one verified common dir) and the lane of `laneRoot` (the
 * folder it works in: its worktree when it has one, else its cwd). Null: the session has no room.
 */
export function roomPlaceOf(roots: readonly string[], laneRoot: string | undefined = roots[0]): RoomPlace | null {
  if (laneRoot === undefined) return null;
  const repoId = repoIdOfRoots(roots);
  if (repoId === null) return null;
  const place = laneOfRoot(laneRoot, roots);
  if (place === null || repoKeyOfCommonDir(place.commonDir) !== repoId) return null;
  const head = readHead(place.headPath);
  return { repoId, ...place, head: head.ok ? head.head : null, ...(head.ok && head.branch !== undefined ? { branch: head.branch } : {}) };
}

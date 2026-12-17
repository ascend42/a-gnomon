/**
 * #repo-room identity (spec §3.10, G-ROOM-01): the main checkout and a worktree of one repo share a repoId; two
 * clones do not; a plain folder and roots with no verified common dir have no room. Real git repositories in a temp
 * dir (no network); skipped where git is not installed.
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validateKindPayload } from '@a-company/gnomon-contracts';
import { commonDirOfRoots, laneKey, laneOfRoot, repoIdOfRoots, roomPlaceOf } from '../src/kernel/room/index.js';
import { ruleRepoKeyOf } from '../src/kernel/supervisor/repo-identity.js';

const HAVE_GIT = spawnSync('git', ['--version']).status === 0;
const HSID = 'hsid:v1:01JZ0000000000000000000000';

describe.skipIf(!HAVE_GIT)('G-ROOM-01: repoId and lane from real repositories', () => {
  let base = '';
  let main = '';
  let wt = '';
  let clone = '';
  let plain = '';
  const git = (cwd: string, ...a: string[]): void => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
  };

  beforeAll(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-room-id-')));
    main = path.join(base, 'main');
    wt = path.join(base, 'side');
    clone = path.join(base, 'clone');
    plain = path.join(base, 'plain');
    for (const d of [main, plain]) fs.mkdirSync(d);
    git(main, 'init', '-q');
    git(main, 'symbolic-ref', 'HEAD', 'refs/heads/trunk');
    fs.mkdirSync(path.join(main, 'sub'));
    fs.writeFileSync(path.join(main, 'sub', 'a.txt'), 'a\n');
    git(main, 'add', '.');
    git(main, 'commit', '-q', '-m', 'init');
    git(main, 'worktree', 'add', '-q', '-b', 'feat/room', wt);
    git(base, 'clone', '-q', main, clone);
  });
  afterAll(() => {
    if (base) fs.rmSync(base, { recursive: true, force: true });
  });

  it('the main checkout and its worktree share one repoId, alone or together', () => {
    const id = repoIdOfRoots([main]);
    expect(id).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(repoIdOfRoots([wt])).toBe(id);
    expect(repoIdOfRoots([main, wt])).toBe(id);
    expect(repoIdOfRoots([path.join(main, 'sub')])).toBe(id);
    expect(commonDirOfRoots([wt])).toBe(path.join(main, '.git'));
  });

  it('two clones do not share it, and roots in two repos have no room', () => {
    const id = repoIdOfRoots([main]);
    const other = repoIdOfRoots([clone]);
    expect(other).toMatch(/^sha256:/);
    expect(other).not.toBe(id);
    expect(repoIdOfRoots([main, clone])).toBeNull();
    expect(roomPlaceOf([main, clone])).toBeNull();
  });

  it('a plain folder, no roots and a missing folder have no room; the root-set fallback key is never a repoId', () => {
    expect(repoIdOfRoots([plain])).toBeNull();
    expect(repoIdOfRoots([])).toBeNull();
    expect(repoIdOfRoots([path.join(base, 'gone')])).toBeNull();
    expect(repoIdOfRoots([main, plain])).toBeNull();
    expect(roomPlaceOf([plain])).toBeNull();
    expect(roomPlaceOf([])).toBeNull();
    // the rule key still falls back to a root-set key for the same folder: that key must not become a room
    expect(ruleRepoKeyOf([plain])).toMatch(/^sha256:/);
    expect(laneOfRoot(plain)).toBeNull();
  });

  it('a worktree link that does not verify (no back link in the common dir) has no room', () => {
    const forged = path.join(base, 'forged');
    fs.mkdirSync(forged);
    fs.writeFileSync(path.join(forged, '.git'), `gitdir: ${path.join(main, '.git', 'worktrees', 'side')}\n`);
    expect(repoIdOfRoots([forged])).toBeNull();
    expect(laneOfRoot(forged)).toBeNull();
    expect(roomPlaceOf([forged])).toBeNull();
    // a .git that is a symlink to the real one is neither a directory nor a file: refused
    const linked = path.join(base, 'linked');
    fs.mkdirSync(linked);
    let made = true;
    try {
      fs.symlinkSync(path.join(main, '.git'), path.join(linked, '.git'), 'dir');
    } catch {
      made = false; // no symlink right on this host
    }
    if (made) expect(repoIdOfRoots([linked])).toBeNull();
  });

  it('lanes: main where .git is a directory, wt:<name> for the verified worktree, each with its own HEAD and branch', () => {
    const m = roomPlaceOf([main])!;
    expect(m.lane).toEqual({ kind: 'main' });
    expect(laneKey(m.lane)).toBe('main');
    expect(m.branch).toBe('trunk');
    expect(m.head).toBe('refs/heads/trunk');
    expect(m.headPath).toBe(path.join(main, '.git', 'HEAD'));
    expect(m.top).toBe(main);

    const w = roomPlaceOf([wt])!;
    expect(w.repoId).toBe(m.repoId);
    expect(w.lane).toEqual({ kind: 'wt', name: 'side' });
    expect(laneKey(w.lane)).toBe('wt:side');
    expect(w.branch).toBe('feat/room');
    expect(w.headPath).toBe(path.join(main, '.git', 'worktrees', 'side', 'HEAD'));
    expect(w.top).toBe(wt);

    // a session with both roots works in the lane the wiring names
    expect(roomPlaceOf([main, wt], wt)!.lane).toEqual({ kind: 'wt', name: 'side' });
    expect(roomPlaceOf([main, wt])!.lane).toEqual({ kind: 'main' });
    // a root below the top is still the main lane, and the top is the checkout's
    const sub = roomPlaceOf([path.join(main, 'sub')])!;
    expect(sub.lane).toEqual({ kind: 'main' });
    expect(sub.top).toBe(main);
  });

  it('what a join would write passes the contract; a detached HEAD leaves the branch out', () => {
    const w = roomPlaceOf([wt])!;
    expect(validateKindPayload('room.joined', { hsid: HSID, repoId: w.repoId, lane: w.lane, branch: w.branch, view: 'full' })).toEqual([]);
    git(clone, 'checkout', '-q', '--detach');
    const d = roomPlaceOf([clone])!;
    expect(d.branch).toBeUndefined();
    expect(d.head).toMatch(/^[0-9a-f]{40}([0-9a-f]{24})?$/);
    expect(validateKindPayload('room.joined', { hsid: HSID, repoId: d.repoId, lane: d.lane, view: 'full' })).toEqual([]);
  });
});

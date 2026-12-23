/**
 * #repo-room HEAD watchers (spec §3.10 "Reading HEAD"; 8.3:linked-sessions slice 11), on the service rig with real
 * git repositories:
 *   - a real `git checkout -b` in a lane with a live participant produces one `room.lane` row with from and to;
 *   - the event is a trigger only: 1,000 rapid rewrites of HEAD write one row, the newest head follows after the
 *     10 s gap, and a room never gets more than 60 rows an hour;
 *   - a watcher that errors, or that cannot be opened, does not break the session, and the next room tool call
 *     reads HEAD all the same;
 *   - one watch per lane, held while the lane has a live participant: closed at the last leave and at close(), and
 *     an open watch never keeps the process alive.
 * Platform-neutral: the watch is on HEAD's directory, and every assertion waits on the row, not on an event order.
 * Skipped where git is not installed.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LANE_ROW_MIN_GAP_MS, type RoomWatchDir } from '../src/kernel/room/index.js';
import { HAVE_GIT, MIN, git, gitWorld, serviceRig, type GitWorld, type ServiceRig } from './room-service-rig.js';

const worlds: GitWorld[] = [];
const rigs: ServiceRig[] = [];
const world = (): GitWorld => {
  const g = gitWorld();
  worlds.push(g);
  return g;
};
const rig = (o: Parameters<typeof serviceRig>[0] = {}): ServiceRig => {
  const r = serviceRig(o);
  rigs.push(r);
  return r;
};
afterEach(async () => {
  for (const r of rigs.splice(0)) await r.cleanup();
  for (const g of worlds.splice(0)) g.cleanup();
});

const lanes = (r: ServiceRig): Array<Record<string, unknown>> => r.roomRows().filter((x) => x.kind === 'room.lane').map((x) => x.payload);
async function until(cond: () => boolean, ms = 10_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return true;
    await new Promise((res) => setTimeout(res, 25));
  }
  return cond();
}
const pause = (ms: number): Promise<void> => new Promise((res) => setTimeout(res, ms));
/** Replace HEAD the way git does: a lock file renamed over it. */
function setHead(repo: string, branch: string): void {
  const head = path.join(repo, '.git', 'HEAD');
  fs.writeFileSync(`${head}.lock`, `ref: refs/heads/${branch}\n`);
  fs.renameSync(`${head}.lock`, head);
}
/** A directory watch the test fires by hand. */
function fakeWatch(): { watchDir: RoomWatchDir; open: Array<{ dir: string; fire: (file: string | null) => void; fail: () => void; closed: boolean }> } {
  const open: Array<{ dir: string; fire: (file: string | null) => void; fail: () => void; closed: boolean }> = [];
  return {
    open,
    watchDir: (dir, onEvent, onError) => {
      const w = { dir, fire: onEvent, fail: onError, closed: false };
      open.push(w);
      return { close: () => void (w.closed = true) };
    },
  };
}

describe.skipIf(!HAVE_GIT)('#repo-room HEAD watchers', () => {
  it('HEAD is read at most once per lane per second: triggers and tool calls inside the gap are one later read', async () => {
    const g = world();
    const f = fakeWatch();
    const r = rig({ watchDir: f.watchDir });
    const a = await r.session(g.main);
    setHead(g.main, 'one');
    f.open[0]!.fire('HEAD');
    await r.service.idle();
    expect(lanes(r).map((x) => x.to)).toEqual(['refs/heads/one']);
    // inside the same second: a flood of triggers and a tool call read nothing
    r.advance(10_000);
    f.open[0]!.fire('HEAD'); // the read gap of the FIRST read is long over: this one reads (HEAD unchanged: no row)
    await r.service.idle();
    setHead(g.main, 'two');
    for (let i = 0; i < 500; i++) f.open[0]!.fire('HEAD');
    await r.service.idle();
    await r.call(a, 'gnomon_room', {});
    expect(lanes(r)).toHaveLength(1);
    // the gap is over: the timer's tick makes the ONE read that stands for all of them
    r.advance(1_000);
    await r.service.tick();
    expect(lanes(r).map((x) => x.to)).toEqual(['refs/heads/one', 'refs/heads/two']);
  });

  it('a real git checkout -b produces one room.lane row with from and to', async () => {
    const g = world();
    const r = rig({ realClock: true });
    const a = await r.session(g.main);
    expect(r.service.watching).toBe(1);
    expect(lanes(r)).toEqual([]);
    await pause(150); // the watch has been open for a moment before git moves HEAD
    git(g.main, 'checkout', '-q', '-b', 'feature/moved');
    expect(await until(() => lanes(r).length > 0), 'a room.lane row').toBe(true);
    await pause(300);
    await r.service.idle();
    const joined = r.roomRows().find((x) => x.kind === 'room.joined')!.payload;
    expect(lanes(r)).toEqual([{ repoId: joined.repoId, lane: { kind: 'main' }, from: 'refs/heads/trunk', to: 'refs/heads/feature/moved', branch: 'feature/moved' }]);
    // the roster follows the row
    const seen = await r.call(a, 'gnomon_room', {});
    const me = (seen.fence!.json.participants as Array<{ hsid: string; branchRef: string }>).find((p) => p.hsid === a)!;
    expect(seen.fence!.blocks.get(me.branchRef)!.text).toBe('feature/moved');
    // a change in the git dir that is not HEAD writes nothing
    fs.writeFileSync(path.join(g.main, '.git', 'description'), 'x\n');
    git(g.main, 'commit', '-q', '--allow-empty', '-m', 'more');
    await pause(300);
    await r.service.idle();
    expect(lanes(r)).toHaveLength(1);
  });

  it('a real checkout of a branch the room cannot name, and back: a row each way, the old branch gone from the status and the tool, none of its text anywhere', async () => {
    const g = world();
    const f = fakeWatch();
    const r = rig({ watchDir: f.watchDir });
    const a = await r.session(g.main);
    const branches = async (): Promise<unknown[]> => [
      r.service.humanRooms()[0]!.participants.map((p) => p.branch),
      ((await r.call(a, 'gnomon_room', {})).fence!.json.participants as Array<Record<string, unknown>>).map((p) => 'branchRef' in p),
    ];
    const move = async (...args: string[]): Promise<void> => {
      git(g.main, 'checkout', '-q', ...args);
      r.advance(LANE_ROW_MIN_GAP_MS);
      f.open[0]!.fire('HEAD');
      await r.service.idle();
    };
    expect(await branches()).toEqual([['trunk'], [true]]);
    await move('-b', 'feature/#1-secret');
    expect(lanes(r)).toEqual([{ repoId: expect.any(String), lane: { kind: 'main' }, from: 'refs/heads/trunk', to: 'unnamed' }]);
    expect(await branches()).toEqual([[undefined], [false]]);
    // from one such branch to another: what the room says is still true
    await move('-b', 'feature/#2-secret');
    expect(lanes(r)).toHaveLength(1);
    // a session that joins there has no branch, and leaving it is a row
    const b = await r.session(g.main);
    expect('branch' in r.roomRows().find((x) => x.kind === 'room.joined' && x.payload.hsid === b)!.payload).toBe(false);
    await move('trunk');
    expect(lanes(r).slice(1)).toEqual([{ repoId: expect.any(String), lane: { kind: 'main' }, from: 'unnamed', to: 'refs/heads/trunk', branch: 'trunk' }]);
    expect(await branches()).toEqual([['trunk', 'trunk'], [true, true]]);
    expect(JSON.stringify([r.roomRows(), r.service.humanRooms(), (await r.call(a, 'gnomon_room', {})).text])).not.toContain('secret');
    // a lane that starts there: the join is the baseline
    const g2 = world();
    git(g2.main, 'checkout', '-q', '-b', 'feature/#3');
    const f2 = fakeWatch();
    const r2 = rig({ watchDir: f2.watchDir });
    await r2.session(g2.main);
    git(g2.main, 'checkout', '-q', 'trunk');
    f2.open[0]!.fire('HEAD');
    await r2.service.idle();
    expect(lanes(r2).map((x) => [x.from, x.to])).toEqual([['unnamed', 'refs/heads/trunk']]);
  });

  it('1,000 rapid rewrites of HEAD hold the rate: one row, then the newest head after 10 s', async () => {
    const g = world();
    const r = rig();
    await r.session(g.main);
    await pause(150);
    for (let i = 0; i < 1000; i++) setHead(g.main, i % 2 === 0 ? 'flip' : 'flop');
    setHead(g.main, 'last');
    expect(await until(() => lanes(r).length > 0), 'a room.lane row').toBe(true);
    await pause(500);
    await r.service.idle();
    // the clock did not move: every move after the first row is coalesced
    expect(lanes(r)).toHaveLength(1);
    expect(lanes(r)[0]).toMatchObject({ from: 'refs/heads/trunk' });
    r.advance(10_000);
    await r.service.tick();
    expect(lanes(r).length).toBeLessThanOrEqual(2);
    expect(lanes(r).at(-1)).toMatchObject({ to: 'refs/heads/last', branch: 'last' });
  });

  it('a room gets at most 60 room.lane rows an hour, however often HEAD moves', async () => {
    const g = world();
    const f = fakeWatch();
    const r = rig({ watchDir: f.watchDir });
    await r.session(g.main);
    expect(f.open).toHaveLength(1);
    expect(f.open[0]!.dir).toBe(path.join(g.main, '.git'));
    for (let i = 0; i < 90; i++) {
      setHead(g.main, `b${i}`);
      // a burst of events for one move is one read
      for (let k = 0; k < 20; k++) f.open[0]!.fire(k % 2 === 0 ? 'HEAD' : 'HEAD.lock');
      f.open[0]!.fire('index');
      await r.service.idle();
      r.advance(10_000);
      await r.service.tick();
    }
    // 90 moves in 15 minutes: 60 rows, then the lane is churning and nothing more is written
    expect(lanes(r)).toHaveLength(60);
    r.advance(46 * MIN);
    await r.service.tick();
    expect(lanes(r).length).toBeGreaterThan(60);
    expect(lanes(r).at(-1)).toMatchObject({ to: 'refs/heads/b89' });
  });

  it('a watcher that errors or cannot be opened does not break the session; the next tool call reads HEAD', async () => {
    const g = world();
    const f = fakeWatch();
    const r = rig({ watchDir: f.watchDir });
    const a = await r.session(g.main);
    expect(r.service.watching).toBe(1);
    f.open[0]!.fail();
    expect(f.open[0]!.closed).toBe(true);
    expect(r.service.watching).toBe(0);
    f.open[0]!.fail(); // a second error after the close changes nothing
    // the session carries on, and its next room call picks the move up
    setHead(g.main, 'after-error');
    const seen = await r.call(a, 'gnomon_room', {});
    expect(seen.ok).toBe(true);
    expect(lanes(r)).toEqual([expect.objectContaining({ from: 'refs/heads/trunk', to: 'refs/heads/after-error' })]);
    // a watch that cannot be opened at all: the join still happens
    const r2 = rig({
      watchDir: () => {
        throw new Error('EMFILE');
      },
    });
    const b = await r2.session(g.side);
    expect(r2.service.hasRoom(b)).toBe(true);
    expect(r2.service.watching).toBe(0);
    expect((await r2.call(b, 'gnomon_lease', { targets: [{ path: 'src/a/' }] })).ok).toBe(true);
  });

  it('one watch per lane, closed at the last leave and at close; an open watch does not keep the process alive', async () => {
    const g = world();
    const f = fakeWatch();
    const r = rig({ watchDir: f.watchDir });
    const a = await r.session(g.main);
    const b = await r.session(g.main);
    const w = await r.session(g.main, { worktree: g.side });
    // two lanes, two watches (the worktree's HEAD is in its own git dir)
    expect(f.open.map((x) => x.dir)).toEqual([path.join(g.main, '.git'), path.join(g.main, '.git', 'worktrees', path.basename(g.side))]);
    expect(r.service.watching).toBe(2);
    await r.service.left(a, 'exited');
    expect(f.open[0]!.closed).toBe(false);
    // a drain is a leave of the lane too: the process is gone
    await r.service.left(b, 'drained');
    expect(f.open[0]!.closed).toBe(true);
    expect(r.service.watching).toBe(1);
    // an event of a closed watch reads nothing and writes nothing
    setHead(g.main, 'nobody-here');
    f.open[0]!.fire('HEAD');
    await r.service.idle();
    expect(lanes(r)).toEqual([]);
    await r.service.close();
    expect(f.open[1]!.closed).toBe(true);
    expect(r.service.watching).toBe(0);
    void w;
    // the real watch: not persistent and unref'd, so it is not among the resources that keep the loop alive
    const before = process.getActiveResourcesInfo().filter((x) => /FSEvent|FSWatch/i.test(x)).length;
    const real = rig();
    const c = await real.session(g.main);
    expect(real.service.watching).toBe(1);
    expect(process.getActiveResourcesInfo().filter((x) => /FSEvent|FSWatch/i.test(x)).length).toBe(before);
    expect(real.service.holdsLoop).toBe(false);
    await real.service.left(c, 'exited');
    expect(real.service.watching).toBe(0);
  });
});

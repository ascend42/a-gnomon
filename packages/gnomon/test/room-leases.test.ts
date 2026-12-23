/**
 * #repo-room lease engine (spec §3.10 "Lease semantics", `$cowork-lease`): the pure halves of G-ROOM-03, 04, 05, the
 * state half of 07, the engine halves of 08 and 13, and the caps half of 10. The engine returns rows; the rig plays
 * the wiring (checks each row against the contract, stamps it as the kernel's, observes it). The clock is injected,
 * and nothing here starts a timer.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LEASE_ID_PATTERN, LEASE_TTL_MIN, ROOM_CAPS } from '@a-company/gnomon-contracts';
import {
  LEASE_COOLDOWN_MS,
  LEASE_REFUSED_GAP_MS,
  LEASE_STALE_MS,
  OVERLAPS_PER_HOUR,
  OVERLAP_GAP_MS,
  canonLeasePath,
  canonTarget,
  foldRoomRows,
  overlapRows,
  pathCovers,
  pathsOverlap,
  roomsDigest,
  type RoomRow,
} from '../src/kernel/room/index.js';
import { PKG_ROOT, walk } from './helpers.js';
import { K, MAIN, MIN, REPO, REPO2, SIDE, kinds, makeRig, type Rig } from './room-rig.js';

const CONN = 'conn:01JZ0000000000000000000001';
const leasesIn = (r: Rig, repoId = REPO): string[] => [...(r.engine.state.rooms.get(repoId)?.leases.keys() ?? [])];
const lease = (r: Rig, id: string, repoId = REPO) => r.engine.state.rooms.get(repoId)!.leases.get(id)!;
const payloads = (rows: Array<{ payload: unknown }>): Array<Record<string, unknown>> => rows.map((x) => x.payload as Record<string, unknown>);

describe('targets: repo-relative, NFC, folded on darwin, a file or a subtree; overlap is a prefix test', () => {
  it('canonical paths', () => {
    expect(canonLeasePath('src/a.ts', 'linux')).toBe('src/a.ts');
    expect(canonLeasePath('Src/A.ts', 'linux')).toBe('Src/A.ts');
    expect(canonLeasePath('Src/A.ts', 'darwin')).toBe('src/a.ts');
    expect(canonLeasePath('cafe\u0301/', 'linux')).toBe('caf\u00e9/');
    expect(canonLeasePath('packages/', 'linux')).toBe('packages/');
    // no globs: a star is a plain character of a file name, never a pattern
    expect(canonLeasePath('app/[id]/*.tsx', 'linux')).toBe('app/[id]/*.tsx');
    for (const bad of ['', '/', '/abs', 'a//b', 'a/../b', './a', 'a/./b', '..', 'a\\b', 'C:/x', 'a\u0000b', 'a\nb', 'x//', 'a'.repeat(1025), 7, null, undefined, {}]) expect(canonLeasePath(bad, 'linux'), JSON.stringify(bad)).toBeNull();
  });
  it('targets of the closed shape only', () => {
    expect(canonTarget({ path: 'a/b' }, 'linux')).toEqual({ path: 'a/b' });
    expect(canonTarget({ resource: 'tests-full' }, 'linux')).toEqual({ resource: 'tests-full' });
    for (const bad of [{}, { path: 'a', resource: 'git' }, { path: '../a' }, { resource: 'Git' }, { resource: 'a b' }, { resource: 'x'.repeat(41) }, { resource: '' }, { glob: '*' }, { path: 'a', extra: 1 }, 'a', null, ['a']]) expect(canonTarget(bad, 'linux'), JSON.stringify(bad)).toBeNull();
  });
  it('the prefix test', () => {
    expect(pathCovers('src/', 'src/a.ts')).toBe(true);
    expect(pathCovers('src/', 'src/deep/')).toBe(true);
    expect(pathCovers('src/', 'src/')).toBe(true);
    expect(pathCovers('src/', 'src')).toBe(true);
    expect(pathCovers('src/', 'src2/a.ts')).toBe(false);
    expect(pathCovers('src/a.ts', 'src/a.ts')).toBe(true);
    expect(pathCovers('src/a.ts', 'src/a.tsx')).toBe(false);
    expect(pathCovers('src/a', 'src/a/b')).toBe(false);
    expect(pathsOverlap('src/a.ts', 'src/')).toBe(true);
    expect(pathsOverlap('src/a.ts', 'src/b.ts')).toBe(false);
    expect(pathsOverlap('a/b/', 'a/c/')).toBe(false);
  });
});

describe('F4: a lease row written under a narrower folding (darwin)', () => {
  it('still covers, waits, conflicts and holds back what it did, live and replayed; its row is left as it is', () => {
    const r = makeRig({ platform: 'darwin' });
    const [a, b] = [r.join(), r.join()];
    const g = r.engine.take({ hsid: a, targets: [{ path: 'strasse/' }] });
    // the row as the kernel before this one keyed it
    const old = g.rows.map((x) => ({ ...x, payload: { ...(x.payload as object), target: { path: 'stra\u00dfe/' } } }));
    const id = g.answer.granted[0]!.leaseId;
    r.commit(old as never);
    r.commit(r.engine.enforce(id, CONN).rows);
    const replayed = makeRig({ platform: 'darwin' });
    replayed.engine.seed(r.log);
    for (const e of [r.engine, replayed.engine]) {
      for (const p of ['strasse/x', 'stra\u00dfe/x', 'STRASSE/deep/x']) {
        expect(e.checkWrite({ hsid: b, path: p }).deny, p).toMatchObject({ leaseId: id });
        expect(e.checkLand({ hsid: b, repoId: REPO, lane: MAIN, paths: [p] }).paths, p).toMatchObject([{ path: p, lease: { leaseId: id } }]);
      }
      expect(e.checkWrite({ hsid: b, path: 'strass/x' }).deny).toBeNull();
      expect(e.take({ hsid: b, targets: [{ path: 'strasse/x' }] }).answer).toMatchObject({ ok: false, refused: 'lease-conflict', conflicts: [{ leaseId: id }] });
    }
    expect(lease(r, id).target).toEqual({ path: 'stra\u00dfe/' });
    // the hold-back mark carries the old key too
    expect(r.engine.noteBlocked(id)).toBe(true);
    r.run(r.engine.release({ hsid: a, leaseIds: [id] }));
    expect(r.engine.take({ hsid: a, targets: [{ path: 'strasse/x' }] }).answer.refused).toBe('lease-cooldown');
    // and another participant's lease on it ends the hold
    const theirs = r.run(r.engine.take({ hsid: b, targets: [{ path: 'strasse/' }] }));
    r.run(r.engine.release({ hsid: b, leaseIds: [theirs.answer.granted[0]!.leaseId] }));
    expect(r.engine.take({ hsid: a, targets: [{ path: 'strasse/x' }] }).answer.ok).toBe(true);
  });
});

describe('G-ROOM-03: the overlap matrix, all or nothing', () => {
  it('a same-lane exclusive overlap writes lease.refused before the answer and grants nothing', () => {
    const r = makeRig();
    const a = r.join();
    const b = r.join();
    const t = r.run(r.engine.take({ hsid: a, targets: [{ path: 'src/a.ts' }] }));
    expect(t.answer).toMatchObject({ ok: true, conflicts: [], mergeRisk: [] });
    const held = t.answer.granted[0]!;
    expect(held).toMatchObject({ gen: 1, target: { path: 'src/a.ts' }, state: 'advisory', expiresAt: new Date(r.now() + LEASE_TTL_MIN.path.default * MIN).toISOString() });
    expect(held.leaseId).toMatch(LEASE_ID_PATTERN);
    expect(t.rows).toEqual([{ kind: 'lease.taken', session: a, payload: { leaseId: held.leaseId, gen: 1, holder: a, repoId: REPO, lane: MAIN, target: { path: 'src/a.ts' }, scope: 'lane', mode: 'exclusive', state: 'advisory', expiresAt: held.expiresAt } }]);

    for (const [target, mode] of [[{ path: 'src/a.ts' }, 'exclusive'], [{ path: 'src/' }, 'exclusive'], [{ path: 'src/a.ts' }, 'shared']] as const) {
      const before = r.engine.fold.digest();
      const out = r.engine.take({ hsid: b, targets: [target], mode });
      expect(out.answer).toEqual({ ok: false, refused: 'lease-conflict', granted: [], conflicts: [{ target, leaseId: held.leaseId, heldBy: a, expiresAt: held.expiresAt }], mergeRisk: [] });
      expect(out.rows).toEqual([{ kind: 'lease.refused', session: b, payload: { holder: b, repoId: REPO, target, why: 'conflict', against: [held.leaseId] } }]);
      r.commit(out.rows);
      expect(leasesIn(r)).toEqual([held.leaseId]);
      expect(JSON.parse(r.engine.fold.digest()).rooms[0].leases).toEqual(JSON.parse(before).rooms[0].leases);
      r.advance(LEASE_REFUSED_GAP_MS);
    }
    // a name that only starts the same is no overlap
    expect(r.run(r.engine.take({ hsid: b, targets: [{ path: 'src/a.tsx' }, { path: 'src2/' }] })).answer.ok).toBe(true);
  });

  it('shared with shared is granted; exclusive against shared, and shared against exclusive, conflict', () => {
    const r = makeRig();
    const [a, b, c] = [r.join(), r.join(), r.join()];
    expect(r.run(r.engine.take({ hsid: a, targets: [{ path: 'docs/' }], mode: 'shared' })).answer.ok).toBe(true);
    const s2 = r.run(r.engine.take({ hsid: b, targets: [{ path: 'docs/guide.md' }], mode: 'shared' }));
    expect(s2.answer).toMatchObject({ ok: true, conflicts: [] });
    expect(kinds(s2.rows)).toEqual(['lease.taken']);
    const x = r.run(r.engine.take({ hsid: c, targets: [{ path: 'docs/guide.md' }] }));
    expect(x.answer.refused).toBe('lease-conflict');
    expect(x.answer.conflicts.map((k) => k.heldBy).sort()).toEqual([a, b].sort());
    expect((x.rows[0]!.payload.against as string[]).length).toBe(2);
    expect(leasesIn(r)).toHaveLength(2);
  });

  it('a path overlap in another lane is granted with mergeRisk; a lane resource is per lane, a repo resource is not', () => {
    const r = makeRig();
    const a = r.join(MAIN);
    const w = r.join(SIDE);
    const held = r.run(r.engine.take({ hsid: a, targets: [{ path: 'src/' }, { resource: 'git' }, { resource: 'release' }] })).answer.granted;
    const t = r.run(r.engine.take({ hsid: w, targets: [{ path: 'src/a.ts' }, { path: 'other/b.ts' }, { resource: 'git' }] }));
    expect(t.answer.ok).toBe(true);
    expect(t.answer.granted).toHaveLength(3);
    expect(t.answer.mergeRisk).toEqual([{ target: { path: 'src/a.ts' }, leaseId: held[0]!.leaseId, heldBy: a, lane: MAIN }]);
    expect(payloads(t.rows).map((p) => p.lane)).toEqual([SIDE, SIDE, SIDE]);
    // tests-full, paradigm-commit and release cover the repo: the other lane conflicts
    const rel = r.run(r.engine.take({ hsid: w, targets: [{ resource: 'release' }] }));
    expect(rel.answer).toMatchObject({ ok: false, refused: 'lease-conflict', conflicts: [{ target: { resource: 'release' }, leaseId: held[2]!.leaseId, heldBy: a }] });
    expect(lease(r, held[2]!.leaseId).scope).toBe('repo');
    expect(lease(r, held[1]!.leaseId).scope).toBe('lane');
  });

  it('all or nothing: one conflicting target of sixteen grants none of them', () => {
    const r = makeRig();
    const [a, b] = [r.join(), r.join()];
    r.run(r.engine.take({ hsid: a, targets: [{ path: 'src/a.ts' }] }));
    const targets = [...Array.from({ length: 15 }, (_, i) => ({ path: `free/f${i}.ts` })), { path: 'src/a.ts' }];
    const out = r.run(r.engine.take({ hsid: b, targets }));
    expect(out.answer).toMatchObject({ ok: false, refused: 'lease-conflict', granted: [] });
    expect(kinds(out.rows)).toEqual(['lease.refused']);
    expect(leasesIn(r)).toHaveLength(1);
    // 1..16 targets, a closed mode, a whole ttlMin: anything else refuses before any row
    for (const bad of [{ targets: [] }, { targets: Array.from({ length: 17 }, (_, i) => ({ path: `g${i}` })) }, { targets: 'src/' }, { targets: [{ path: 'x' }], mode: 'mine' }, { targets: [{ path: 'x' }], ttlMin: 7.5 }, { targets: [{ path: 'x' }], ttlMin: '60' }]) {
      expect(r.engine.take({ hsid: b, ...bad } as never), JSON.stringify(bad).slice(0, 60)).toEqual({ rows: [], answer: { ok: false, refused: 'bad-params', granted: [], conflicts: [], mergeRisk: [] } });
    }
    for (const bad of [[{ path: '../x' }], [{ path: 'ok' }, { resource: 'NOPE' }], [{ path: 'a', resource: 'git' }], [null]]) {
      expect(r.engine.take({ hsid: b, targets: bad })).toEqual({ rows: [], answer: { ok: false, refused: 'bad-target', granted: [], conflicts: [], mergeRisk: [] } });
    }
    expect(r.engine.take({ hsid: r.hsid(), targets: [{ path: 'x' }] }).answer.refused).toBe('not-member');
    expect(leasesIn(r)).toHaveLength(1);
  });

  it('the holder’s own overlap merges and renews', () => {
    const r = makeRig();
    const a = r.join();
    const first = r.run(r.engine.take({ hsid: a, targets: [{ path: 'src/a.ts' }, { path: 'src/b.ts' }], ttlMin: 10 })).answer.granted;
    r.advance(5 * MIN);
    // the same target again: one lease.renewed, the same lease, the next gen
    const again = r.run(r.engine.take({ hsid: a, targets: [{ path: 'src/a.ts' }], ttlMin: 10 }));
    expect(again.rows).toEqual([{ kind: 'lease.renewed', session: a, payload: { leaseId: first[0]!.leaseId, gen: 2, expiresAt: new Date(r.now() + 10 * MIN).toISOString() } }]);
    expect(again.answer.granted).toEqual([{ leaseId: first[0]!.leaseId, gen: 2, target: { path: 'src/a.ts' }, state: 'advisory', expiresAt: new Date(r.now() + 10 * MIN).toISOString() }]);
    // a renewal never shortens
    const short = r.run(r.engine.take({ hsid: a, targets: [{ path: 'src/a.ts' }], ttlMin: 5 }));
    expect(short.rows).toEqual([]);
    expect(short.answer.granted[0]).toMatchObject({ leaseId: first[0]!.leaseId, gen: 2 });
    // a wider target: one new lease, and the two it covers are released into it
    const wide = r.run(r.engine.take({ hsid: a, targets: [{ path: 'src/' }] }));
    expect(kinds(wide.rows)).toEqual(['lease.released', 'lease.released', 'lease.taken']);
    expect(payloads(wide.rows).slice(0, 2)).toEqual([{ leaseId: first[0]!.leaseId, gen: 2, reason: 'released' }, { leaseId: first[1]!.leaseId, gen: 1, reason: 'released' }]);
    expect(leasesIn(r)).toEqual([wide.answer.granted[0]!.leaseId]);
    // a target the wide lease covers renews the wide lease, and asks nothing new
    r.advance(MIN);
    const inner = r.run(r.engine.take({ hsid: a, targets: [{ path: 'src/deep/c.ts' }] }));
    expect(kinds(inner.rows)).toEqual(['lease.renewed']);
    expect(inner.answer.granted[0]).toMatchObject({ leaseId: wide.answer.granted[0]!.leaseId, gen: 2, target: { path: 'src/' } });
    expect(leasesIn(r)).toHaveLength(1);
  });

  it('one lease.refused per target per 60 s, under a flood', () => {
    const r = makeRig();
    const [a, b] = [r.join(), r.join()];
    r.run(r.engine.take({ hsid: a, targets: [{ path: 'src/a.ts' }, { path: 'src/b.ts' }] }));
    let rows = 0;
    for (let i = 0; i < 500; i++) {
      const out = r.run(r.engine.take({ hsid: b, targets: [{ path: 'src/a.ts' }] }));
      expect(out.answer.refused).toBe('lease-conflict');
      rows += out.rows.length;
      r.advance(100);
    }
    expect(rows).toBe(1); // 50 s of asking
    // another target has its own minute
    expect(r.run(r.engine.take({ hsid: b, targets: [{ path: 'src/b.ts' }] })).rows).toHaveLength(1);
    r.advance(LEASE_REFUSED_GAP_MS);
    expect(r.run(r.engine.take({ hsid: b, targets: [{ path: 'src/a.ts' }] })).rows).toHaveLength(1);
    expect(r.log.filter((x) => x.kind === 'lease.refused')).toHaveLength(3);
  });
});

describe('G-ROOM-04: every way a lease ends writes its reason; a drain keeps leases and a refused resume releases them', () => {
  it('the holder’s release, the human’s release, the TTL, the exit and the orphan sweep', () => {
    const r = makeRig();
    const [a, b, c] = [r.join(), r.join(), r.join()];
    const mine = r.run(r.engine.take({ hsid: a, targets: [{ path: 'a1' }, { path: 'a2' }, { path: 'a3' }], ttlMin: 5 })).answer.granted.map((g) => g.leaseId);
    const theirs = r.run(r.engine.take({ hsid: b, targets: [{ path: 'b1' }, { resource: 'git' }] })).answer.granted.map((g) => g.leaseId);
    const cs = r.run(r.engine.take({ hsid: c, targets: [{ path: 'c1' }] })).answer.granted.map((g) => g.leaseId);

    // only the holder releases its own: another session's id is skipped (RM3)
    const rel = r.run(r.engine.release({ hsid: a, leaseIds: [mine[0]!, theirs[0]!] }));
    expect(rel.rows).toEqual([{ kind: 'lease.released', session: a, payload: { leaseId: mine[0], gen: 1, reason: 'released' } }]);
    expect(rel.answer).toEqual({ released: [mine[0]] });
    // the human releases any lease
    expect(r.run(r.engine.humanRelease(theirs[0]!)).rows).toEqual([{ kind: 'lease.released', session: b, payload: { leaseId: theirs[0], gen: 1, reason: 'human' } }]);
    expect(r.engine.humanRelease(theirs[0]!)).toEqual({ rows: [], answer: { ok: false, refused: 'not-found' } });

    // the TTL: a log-derived deadline, and nothing before it
    const due = r.now() + 5 * MIN;
    expect(r.engine.nextDeadline()).toBe(due);
    r.advance(5 * MIN - 1);
    expect(r.engine.expire()).toEqual([]);
    r.advance(1);
    const exp = r.engine.expire();
    expect(payloads(exp)).toEqual([{ leaseId: mine[1], gen: 1, reason: 'expired' }, { leaseId: mine[2], gen: 1, reason: 'expired' }, { leaseId: theirs[1], gen: 1, reason: 'expired' }]);
    r.commit(exp);
    expect(r.engine.expire()).toEqual([]);
    expect(r.engine.nextDeadline()).toBe(Date.parse(lease(r, cs[0]!).expiresAt));

    // exit: the leases first, then the participant
    const again = r.run(r.engine.take({ hsid: b, targets: [{ path: 'b2' }] })).answer.granted[0]!.leaseId;
    const exit = r.run(r.engine.leave(b, 'exited'));
    expect(exit.rows).toEqual([
      { kind: 'lease.released', session: b, payload: { leaseId: again, gen: 1, reason: 'holder-exited' } },
      { kind: 'room.left', session: b, payload: { hsid: b, repoId: REPO, reason: 'exited' } },
    ]);
    expect(exit.answer).toEqual({ left: true, released: [again] });

    // the boot orphan sweep: everyone the kernel is not resuming
    const sweep = r.engine.orphanSweep(new Set([a]));
    expect(sweep).toEqual([
      { kind: 'lease.released', session: c, payload: { leaseId: cs[0], gen: 1, reason: 'holder-exited' } },
      { kind: 'room.left', session: c, payload: { hsid: c, repoId: REPO, reason: 'orphaned' } },
    ]);
    r.commit(sweep);
    expect([...r.engine.state.rooms.get(REPO)!.participants.keys()]).toEqual([a]);
    expect(leasesIn(r)).toEqual([]);
    expect(r.engine.nextDeadline()).toBeNull();
    r.commit(r.engine.orphanSweep());
    expect(r.engine.state.rooms.size).toBe(0);
  });

  it('a drained then resumed session keeps its leases', () => {
    const r = makeRig();
    const [a, b] = [r.join(), r.join()];
    const held = r.run(r.engine.take({ hsid: a, targets: [{ path: 'src/' }, { resource: 'git' }] })).answer.granted;
    const drain = r.run(r.engine.leave(a, 'drained'));
    expect(drain.rows).toEqual([{ kind: 'room.left', session: a, payload: { hsid: a, repoId: REPO, reason: 'drained' } }]);
    const room = r.engine.state.rooms.get(REPO)!;
    expect(room.participants.has(a)).toBe(false);
    expect([...room.away.keys()]).toEqual([a]);
    expect(leasesIn(r)).toEqual(held.map((g) => g.leaseId));
    // nothing sweeps a lease whose holder is only away, and it still holds the target
    expect(r.engine.expire()).toEqual([]);
    expect(r.engine.orphanSweep(new Set([a, b]))).toEqual([]);
    expect(r.engine.take({ hsid: b, targets: [{ path: 'src/x.ts' }] }).answer.refused).toBe('lease-conflict');
    expect(r.engine.checkGit({ hsid: b })?.leaseId).toBe(held[1]!.leaseId);

    r.advance(30_000);
    r.run(r.engine.join({ hsid: a, repoId: REPO, lane: MAIN, view: 'full', resumed: true }));
    expect(room.away.size).toBe(0);
    expect(room.participants.get(a)).toMatchObject({ resumed: true });
    expect(leasesIn(r)).toEqual(held.map((g) => g.leaseId));
    expect(r.run(r.engine.release({ hsid: a })).answer.released).toEqual(held.map((g) => g.leaseId));
  });

  it('a refused resume releases them, and so does a sweep that is not told to keep the session', () => {
    for (const end of ['refused', 'sweep'] as const) {
      const r = makeRig();
      const [a, b] = [r.join(), r.join()];
      const held = r.run(r.engine.take({ hsid: a, targets: [{ path: 'src/' }, { resource: 'git' }] })).answer.granted.map((g) => g.leaseId);
      r.run(r.engine.leave(a, 'drained'));
      const rows = end === 'refused' ? r.engine.leave(a, 'refused').rows : r.engine.orphanSweep(new Set([b]));
      expect(kinds(rows).sort()).toEqual(['lease.released', 'lease.released', 'room.left']);
      expect(payloads(rows.filter((x) => x.kind === 'lease.released'))).toEqual(held.map((leaseId) => ({ leaseId, gen: 1, reason: 'holder-exited' })));
      expect(rows.find((x) => x.kind === 'room.left')!.payload).toEqual({ hsid: a, repoId: REPO, reason: end === 'refused' ? 'refused' : 'orphaned' });
      r.commit(rows);
      expect(leasesIn(r)).toEqual([]);
      expect(r.engine.state.rooms.get(REPO)!.away.size).toBe(0);
      expect(r.run(r.engine.take({ hsid: b, targets: [{ path: 'src/x.ts' }, { resource: 'git' }] })).answer.ok).toBe(true);
    }
  });

  it('a lease whose holder left without a release row is swept, with a row', () => {
    const r = makeRig();
    const [a, b] = [r.join(), r.join()];
    const id = r.run(r.engine.take({ hsid: a, targets: [{ path: 'src/' }] })).answer.granted[0]!.leaseId;
    // a room.left with no lease.released before it (not what the engine writes): the fold keeps the lease
    r.commit([{ kind: 'room.left', payload: { hsid: a, repoId: REPO, reason: 'exited' } }]);
    expect(leasesIn(r)).toEqual([id]);
    expect(r.engine.nextDeadline()).toBe(r.now());
    // it blocks nobody meanwhile, and a take sweeps it first
    expect(r.engine.checkWrite({ hsid: b, path: 'src/a.ts' })).toEqual({ deny: null, overlaps: [] });
    const t = r.run(r.engine.take({ hsid: b, targets: [{ path: 'src/a.ts' }] }));
    expect(kinds(t.rows)).toEqual(['lease.released', 'lease.taken']);
    expect(t.rows[0]!.payload).toEqual({ leaseId: id, gen: 1, reason: 'holder-exited' });
  });

  it('no timer or watcher holds the daemon open: only the service arms timers and opens watchers (each unref\'d)', () => {
    const files = walk(path.join(PKG_ROOT, 'src', 'kernel', 'room'), (f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThanOrEqual(5);
    for (const f of files) {
      const code = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
      if (path.basename(f) === 'service.ts') {
        // slice 10: the one owner of the state arms ONE timer and unrefs it (test/room-service.test.ts `holdsLoop`)
        // the lease timer and the bound on one append: each is unref'd where it is armed
        expect(code.match(/\bsetTimeout\b/g)).toHaveLength(2);
        // slice 11: the HEAD watchers. ONE `fs.watch` call site, not persistent and unref'd where it is opened
        // (test/room-watch.test.ts: it is closed at the last leave and at close, and never keeps the process alive)
        expect(code.match(/\bwatch\s*\(/g)).toHaveLength(1);
        expect(code).toMatch(/fs\.watch\(dir, \{ persistent: false \}/);
        expect(code.match(/\.unref\(\);/g)).toHaveLength(3);
        expect(/\b(setInterval|setImmediate)\b|\bwatchFile\s*\(|\bconsole\./.test(code), f).toBe(false);
        continue;
      }
      expect(/\b(setTimeout|setInterval|setImmediate)\b|\bwatch(File)?\s*\(|\bconsole\./.test(code), f).toBe(false);
    }
  });
});

describe('G-ROOM-05: stale holders', () => {
  it('a holder with a pending card is never stale; a stale lease stops blocking; a takeover writes lease.released{idle} first', () => {
    const r = makeRig();
    const [a, b] = [r.join(), r.join()];
    r.engine.noteActivity(a);
    const id = r.run(r.engine.take({ hsid: a, targets: [{ path: 'src/' }], ttlMin: 240 })).answer.granted[0]!.leaseId;
    r.run(r.engine.enforce(id, CONN));

    // a card of A waits on the human for 45 minutes, with no turn activity at all
    r.engine.setPendingCards(a, 1);
    r.advance(LEASE_STALE_MS + 25 * MIN);
    expect(r.engine.participantState(a)!.state).toBe('waiting-on-human');
    expect(r.engine.stale(id)).toBe(false);
    expect(r.engine.checkWrite({ hsid: b, path: 'src/a.ts' }).deny).toMatchObject({ leaseId: id, stale: false });
    expect(r.engine.checkLand({ hsid: b, repoId: REPO, lane: MAIN, paths: ['src/a.ts'] }).waits).toBe(true);
    const held = r.run(r.engine.take({ hsid: b, targets: [{ path: 'src/a.ts' }] }));
    expect(held.answer.refused).toBe('lease-conflict');
    expect(kinds(held.rows)).toEqual(['lease.refused']);
    expect(leasesIn(r)).toEqual([id]);

    // the human answers the card and the holder still does nothing: now it is stale
    r.engine.setPendingCards(a, 0);
    expect(r.engine.participantState(a)!.state).toBe('idle');
    expect(r.engine.stale(id)).toBe(true);
    expect(leasesIn(r)).toEqual([id]); // still in the fold, so still shown
    expect(r.engine.checkWrite({ hsid: b, path: 'src/a.ts' })).toEqual({ deny: null, overlaps: [{ other: a, via: 'lease', leaseId: id }] });
    expect(r.engine.checkLand({ hsid: b, repoId: REPO, lane: MAIN, paths: ['src/a.ts'] }).waits).toBe(false);
    expect(r.engine.expire()).toEqual([]); // staleness alone removes nothing

    r.advance(LEASE_REFUSED_GAP_MS);
    const over = r.run(r.engine.take({ hsid: b, targets: [{ path: 'src/a.ts' }] }));
    expect(over.answer).toMatchObject({ ok: true, conflicts: [] });
    expect(over.rows).toEqual([
      { kind: 'lease.released', session: a, payload: { leaseId: id, gen: 1, reason: 'idle' } },
      { kind: 'lease.taken', session: b, payload: expect.objectContaining({ holder: b, target: { path: 'src/a.ts' }, state: 'advisory' }) },
    ]);
    expect(leasesIn(r)).toEqual([over.answer.granted[0]!.leaseId]);
    // the stale holder comes back: it has no lease, and takes like anyone else
    r.engine.noteActivity(a);
    expect(r.engine.take({ hsid: a, targets: [{ path: 'src/' }] }).answer.refused).toBe('lease-conflict');
  });

  it('turn activity keeps a holder fresh; 20 minutes without any makes it stale; shared stale leases are left alone', () => {
    const r = makeRig();
    const [a, b] = [r.join(), r.join()];
    const id = r.run(r.engine.take({ hsid: a, targets: [{ path: 'src/' }], mode: 'shared', ttlMin: 240 })).answer.granted[0]!.leaseId;
    for (let i = 0; i < 5; i++) {
      r.advance(LEASE_STALE_MS - 1);
      expect(r.engine.stale(id)).toBe(false);
      r.engine.noteActivity(a);
    }
    r.advance(LEASE_STALE_MS);
    expect(r.engine.stale(id)).toBe(true);
    expect(r.engine.participantState(a)).toEqual({ state: 'idle', lastActiveAt: new Date(r.now() - LEASE_STALE_MS).toISOString() });
    // shared with shared never needed a takeover: nothing is released
    const t = r.run(r.engine.take({ hsid: b, targets: [{ path: 'src/a.ts' }], mode: 'shared' }));
    expect(kinds(t.rows)).toEqual(['lease.taken']);
    expect(leasesIn(r)).toContain(id);
    // a session the wiring has fed nothing about is measured from its join
    const c = r.join();
    const cid = r.run(r.engine.take({ hsid: c, targets: [{ path: 'c/' }], ttlMin: 240 })).answer.granted[0]!.leaseId;
    r.advance(LEASE_STALE_MS - 1);
    expect(r.engine.stale(cid)).toBe(false);
    r.advance(1);
    expect(r.engine.stale(cid)).toBe(true);
    r.engine.setWorking(c, true);
    r.engine.noteActivity(c);
    expect(r.engine.participantState(c)!.state).toBe('working');
    expect(r.engine.stale(cid)).toBe(false);
  });
});

describe('G-ROOM-07 (the state half): who makes a lease enforced', () => {
  it('every agent-taken path lease is advisory, whatever its depth, until the human enforces it', () => {
    const r = makeRig();
    const a = r.join();
    const t = r.run(r.engine.take({ hsid: a, targets: [{ path: 'packages/' }, { path: 'a' }, { path: 'x/y/z/file.ts' }, { path: 'top.md' }] }));
    expect(t.answer.granted.map((g) => g.state)).toEqual(['advisory', 'advisory', 'advisory', 'advisory']);
    expect(payloads(t.rows).map((p) => p.state)).toEqual(['advisory', 'advisory', 'advisory', 'advisory']);
    for (const mode of ['shared', 'exclusive'] as const) for (const tainted of [true, false]) expect(r.engine.take({ hsid: a, targets: [{ path: `m/${mode}/${tainted}/` }], mode, tainted }).rows[0]!.payload.state).toBe('advisory');
    // renewing, widening and re-taking never enforce
    r.advance(MIN);
    r.run(r.engine.renew({ hsid: a }));
    r.run(r.engine.take({ hsid: a, targets: [{ path: 'x/' }] }));
    expect([...r.engine.state.rooms.get(REPO)!.leases.values()].every((l) => l.state === 'advisory' && l.enforcedBy === undefined)).toBe(true);

    const id = t.answer.granted[0]!.leaseId;
    const e = r.run(r.engine.enforce(id, CONN));
    expect(e.rows).toEqual([{ kind: 'lease.enforced', session: a, payload: { leaseId: id, gen: lease(r, id).gen, connId: CONN } }]);
    expect(e.answer).toEqual({ ok: true, changed: true });
    expect(lease(r, id)).toMatchObject({ state: 'enforced', enforcedBy: CONN });
    expect(r.engine.enforce(id, CONN)).toEqual({ rows: [], answer: { ok: true, changed: false } });
    expect(r.engine.enforce('lease:01JZ0000000000000000000000', CONN).answer).toEqual({ ok: false, changed: false, refused: 'not-found' });
  });

  it('a known resource is enforced at grant; an unknown one is advisory, and enforce on it refuses bad-target', () => {
    const r = makeRig();
    const a = r.join();
    const t = r.run(r.engine.take({ hsid: a, targets: [{ resource: 'git' }, { resource: 'install' }, { resource: 'build' }, { resource: 'tests-full' }, { resource: 'paradigm-commit' }, { resource: 'release' }, { resource: 'db-migrations' }] }));
    expect(t.answer.granted.map((g) => g.state)).toEqual(['enforced', 'enforced', 'enforced', 'enforced', 'enforced', 'enforced', 'advisory']);
    expect(payloads(t.rows).map((p) => p.scope)).toEqual(['lane', 'lane', 'lane', 'repo', 'repo', 'repo', 'lane']);
    const unknown = t.answer.granted[6]!.leaseId;
    const e = r.run(r.engine.enforce(unknown, CONN));
    expect(e.answer).toEqual({ ok: false, changed: false, refused: 'bad-target' });
    expect(e.rows).toEqual([{ kind: 'lease.refused', session: a, payload: { holder: a, repoId: REPO, target: { resource: 'db-migrations' }, why: 'bad-target', against: [unknown] } }]);
    expect(lease(r, unknown).state).toBe('advisory');
    // a known resource is already enforced: the human's enforce writes nothing
    expect(r.engine.enforce(t.answer.granted[0]!.leaseId, CONN)).toEqual({ rows: [], answer: { ok: true, changed: false } });
  });

  it('a tainted holder’s git lease is advisory, and blocks nothing; it cannot keep an enforced one by renewing', () => {
    const r = makeRig();
    const [a, b] = [r.join(), r.join()];
    r.tainted.add(a);
    const t = r.run(r.engine.take({ hsid: a, targets: [{ resource: 'git' }, { resource: 'release' }, { path: 'src/' }] }));
    expect(t.answer.granted.map((g) => g.state)).toEqual(['advisory', 'advisory', 'advisory']);
    expect(r.engine.checkGit({ hsid: b })).toBeNull();
    expect(r.engine.checkLand({ hsid: b, repoId: REPO, lane: MAIN, paths: ['src/a.ts'] })).toEqual({ waits: false, git: null, paths: [] });
    expect(r.engine.resourceLeases({ hsid: b, resource: 'git' })).toMatchObject([{ holder: a, state: 'advisory' }]);
    r.run(r.engine.release({ hsid: a }));

    // taken clean (enforced), then tainted: a renew releases it and takes it again as advisory
    r.tainted.delete(a);
    const clean = r.run(r.engine.take({ hsid: a, targets: [{ resource: 'git' }] })).answer.granted[0]!;
    expect(clean.state).toBe('enforced');
    expect(r.engine.checkGit({ hsid: b })?.leaseId).toBe(clean.leaseId);
    r.tainted.add(a);
    r.advance(MIN);
    for (const how of ['renew', 'take'] as const) {
      const out = how === 'renew' ? r.engine.renew({ hsid: a }) : r.engine.take({ hsid: a, targets: [{ resource: 'git' }] });
      expect(kinds(out.rows)).toEqual(['lease.released', 'lease.taken']);
      expect(out.rows[0]!.payload).toEqual({ leaseId: clean.leaseId, gen: 1, reason: 'released' });
      expect(out.rows[1]!.payload).toMatchObject({ holder: a, target: { resource: 'git' }, state: 'advisory' });
    }
    r.run(r.engine.renew({ hsid: a }));
    expect(r.engine.checkGit({ hsid: b })).toBeNull();
    // an unreadable taint is taint
    const odd = makeRig();
    const x = odd.join();
    expect(odd.engine.take({ hsid: x, targets: [{ resource: 'git' }], tainted: true }).rows[0]!.payload.state).toBe('advisory');
  });
});

describe('G-ROOM-08 (the engine half): the git lease, holding back, and ttl bounds', () => {
  it('a foreign enforced git lease is what refuses a git verb and makes a land wait; the holder’s own verb passes', () => {
    const r = makeRig();
    const [a, b] = [r.join(), r.join()];
    const w = r.join(SIDE);
    expect(r.engine.checkGit({ hsid: b })).toBeNull();
    const g = r.run(r.engine.take({ hsid: a, targets: [{ resource: 'git' }] })).answer.granted[0]!;
    expect(g).toMatchObject({ state: 'enforced', expiresAt: new Date(r.now() + LEASE_TTL_MIN.resource.default * MIN).toISOString() });
    expect(r.engine.checkGit({ hsid: b })).toEqual({ leaseId: g.leaseId, holder: a, target: { resource: 'git' }, mode: 'exclusive', state: 'enforced', expiresAt: g.expiresAt, stale: false });
    expect(r.engine.checkGit({ hsid: a })).toBeNull();
    expect(r.engine.checkGit({ hsid: w })).toBeNull(); // git is per lane
    expect(r.engine.checkGit({ repoId: REPO, lane: MAIN })?.leaseId).toBe(g.leaseId); // a loop land has no participant
    expect(r.engine.checkLand({ repoId: REPO, lane: MAIN, paths: ['src/a.ts'] })).toMatchObject({ waits: true, git: { leaseId: g.leaseId }, paths: [] });
    expect(r.engine.checkLand({ repoId: REPO, lane: SIDE, paths: ['src/a.ts'] }).waits).toBe(false);
    // a human-enforced path lease makes a land of a path inside it wait; an advisory one does not
    const p = r.run(r.engine.take({ hsid: b, targets: [{ path: 'src/' }, { path: 'docs/' }] })).answer.granted;
    r.run(r.engine.release({ hsid: a }));
    expect(r.engine.checkLand({ repoId: REPO, lane: MAIN, paths: ['src/a.ts', 'docs/x.md'] }).waits).toBe(false);
    r.run(r.engine.enforce(p[0]!.leaseId, CONN));
    expect(r.engine.checkLand({ repoId: REPO, lane: MAIN, paths: ['lib/z.ts', 'src/a.ts', 'docs/x.md'] })).toMatchObject({ waits: true, git: null, paths: [{ path: 'src/a.ts', lease: { leaseId: p[0]!.leaseId } }] });
    r.advance(LEASE_TTL_MIN.resource.default * MIN);
    expect(r.engine.checkGit({ hsid: b })).toBeNull();
  });

  it('a landed path, or a written one, that no room row can carry is covered like any other; its overlap row has no path', () => {
    for (const platform of ['linux', 'darwin']) {
      const r = makeRig({ platform });
      const [a, b] = [r.join(), r.join()];
      const id = r.run(r.engine.take({ hsid: a, targets: [{ path: 'shared/' }] })).answer.granted[0]!.leaseId;
      const land = (...paths: string[]) => r.engine.checkLand({ hsid: b, repoId: REPO, lane: MAIN, paths });
      const names = ['back\\slash.txt', 'a\tb', 'a\nb', 'a\u001bb', 'a\u007fb', 'n'.repeat(1100)];
      for (const n of names) {
        expect(land(`shared/${n}`).waits, JSON.stringify(n)).toBe(false);
        const c = r.engine.checkWrite({ hsid: b, path: `shared/${n}` });
        expect(c, JSON.stringify(n)).toEqual({ deny: null, overlaps: [{ other: a, via: 'lease', leaseId: id }] });
        expect(r.engine.overlapRows({ hsid: b, path: `shared/${n}`, overlaps: c.overlaps })).toEqual([{ kind: 'room.overlap', session: b, payload: { repoId: REPO, hsid: b, other: a, via: 'lease', leaseId: id } }]);
      }
      r.run(r.engine.enforce(id, CONN));
      for (const n of names) {
        expect(land('lib/z.ts', `shared/${n}`), JSON.stringify(n)).toMatchObject({ waits: true, git: null, paths: [{ path: `shared/${n}`, lease: { leaseId: id } }] });
        expect(r.engine.checkWrite({ hsid: b, path: `shared/${n}` }).deny?.leaseId, JSON.stringify(n)).toBe(id);
        for (const out of [`shared2/${n}`, `shared${n}`, `lib/shared/${n}`, n]) {
          expect(land(out).waits, JSON.stringify(out)).toBe(false);
          expect(r.engine.checkWrite({ hsid: b, path: out }).deny, JSON.stringify(out)).toBeNull();
        }
        // the case is folded as a plain path's is: on darwin only
        expect(land(`Shared/${n}`).waits, JSON.stringify(n)).toBe(platform === 'darwin');
      }
    }
  });

  it('a holder whose lease caused a refusal cannot renew or retake past expiresAt until another held it or 5 minutes passed', () => {
    for (const end of ['another-held', 'five-minutes', 'released-early'] as const) {
      const r = makeRig();
      const [a, b] = [r.join(), r.join()];
      const g = r.run(r.engine.take({ hsid: a, targets: [{ resource: 'git' }], ttlMin: 5 })).answer.granted[0]!;
      const expiresAt = Date.parse(g.expiresAt);
      r.advance(MIN);
      // free to renew until its lease has refused someone
      expect(r.run(r.engine.renew({ hsid: a, ttlMin: 5 })).answer.ok).toBe(true);
      const exp2 = Date.parse(lease(r, g.leaseId).expiresAt);
      expect(exp2).toBe(expiresAt + MIN);
      // the wiring refused B's git verb `leased` and tells the engine which lease did it
      expect(r.engine.checkGit({ hsid: b })?.leaseId).toBe(g.leaseId);
      expect(r.engine.noteBlocked(g.leaseId)).toBe(true);
      expect(r.engine.noteBlocked('lease:01JZ0000000000000000000000')).toBe(false);

      r.advance(MIN);
      const renew = r.run(r.engine.renew({ hsid: a, ttlMin: 15 }));
      expect(renew.answer).toEqual({ ok: false, refused: 'lease-cooldown', renewed: [] });
      expect(renew.rows).toEqual([{ kind: 'lease.refused', session: a, payload: { holder: a, repoId: REPO, target: { resource: 'git' }, why: 'cooldown', against: [] } }]);
      const retake = r.run(r.engine.take({ hsid: a, targets: [{ resource: 'git' }, { path: 'free.ts' }] }));
      expect(retake.answer).toMatchObject({ ok: false, refused: 'lease-cooldown', granted: [] });
      expect(retake.rows).toEqual([]); // the one lease.refused of this minute is written
      expect(Date.parse(lease(r, g.leaseId).expiresAt)).toBe(exp2);
      // other targets are its own to take
      expect(r.run(r.engine.take({ hsid: a, targets: [{ path: 'free.ts' }] })).answer.ok).toBe(true);

      if (end === 'released-early') {
        r.run(r.engine.release({ hsid: a, leaseIds: [g.leaseId] }));
        const endedAt = r.now();
        r.advance(LEASE_COOLDOWN_MS - 1);
        expect(r.engine.take({ hsid: a, targets: [{ resource: 'git' }] }).answer.refused).toBe('lease-cooldown');
        r.advance(1);
        expect(r.now()).toBe(endedAt + LEASE_COOLDOWN_MS);
        expect(r.run(r.engine.take({ hsid: a, targets: [{ resource: 'git' }] })).answer.ok).toBe(true);
        continue;
      }
      // the lease runs out at its current expiresAt, and the holder still cannot retake
      r.advance(exp2 - r.now());
      r.commit(r.engine.expire());
      expect(leasesIn(r)).not.toContain(g.leaseId);
      expect(r.engine.checkGit({ hsid: b })).toBeNull();
      r.advance(MIN);
      expect(r.run(r.engine.take({ hsid: a, targets: [{ resource: 'git' }] })).answer.refused).toBe('lease-cooldown');
      if (end === 'another-held') {
        const theirs = r.run(r.engine.take({ hsid: b, targets: [{ resource: 'git' }], ttlMin: 1 }));
        expect(theirs.answer.ok).toBe(true);
        // while B holds it A conflicts like anyone; once B is done A may take it again, inside the 5 minutes
        expect(r.engine.take({ hsid: a, targets: [{ resource: 'git' }] }).answer.refused).toBe('lease-conflict');
        r.run(r.engine.release({ hsid: b }));
        expect(r.now()).toBeLessThan(exp2 + LEASE_COOLDOWN_MS);
        expect(r.run(r.engine.take({ hsid: a, targets: [{ resource: 'git' }] })).answer.ok).toBe(true);
      } else {
        r.advance(LEASE_COOLDOWN_MS - MIN - 1);
        expect(r.engine.take({ hsid: a, targets: [{ resource: 'git' }] }).answer.refused).toBe('lease-cooldown');
        r.advance(1);
        expect(r.now()).toBe(exp2 + LEASE_COOLDOWN_MS);
        expect(r.run(r.engine.take({ hsid: a, targets: [{ resource: 'git' }] })).answer.ok).toBe(true);
      }
    }
  });

  it('a resource ttlMin over 15 refuses; a path takes 5..240; defaults are 5 and 60', () => {
    const r = makeRig();
    const a = r.join();
    const refused = { rows: [], answer: { ok: false, refused: 'bad-params', granted: [], conflicts: [], mergeRisk: [] } };
    for (const ttlMin of [16, 60, 0, -1]) expect(r.engine.take({ hsid: a, targets: [{ resource: 'git' }], ttlMin }), String(ttlMin)).toEqual(refused);
    for (const ttlMin of [4, 241, 0]) expect(r.engine.take({ hsid: a, targets: [{ path: 'src/' }], ttlMin }), String(ttlMin)).toEqual(refused);
    // one ttlMin for the call: it must fit every target (all or nothing)
    expect(r.engine.take({ hsid: a, targets: [{ path: 'src/' }, { resource: 'git' }], ttlMin: 60 })).toEqual(refused);
    expect(r.engine.take({ hsid: a, targets: [{ resource: 'db-migrations' }], ttlMin: 16 })).toEqual(refused);
    const at = (m: number): string => new Date(r.now() + m * MIN).toISOString();
    expect(r.engine.take({ hsid: a, targets: [{ resource: 'git' }], ttlMin: 15 }).answer.granted[0]!.expiresAt).toBe(at(15));
    expect(r.engine.take({ hsid: a, targets: [{ resource: 'git' }], ttlMin: 1 }).answer.granted[0]!.expiresAt).toBe(at(1));
    expect(r.engine.take({ hsid: a, targets: [{ path: 'src/' }], ttlMin: 240 }).answer.granted[0]!.expiresAt).toBe(at(240));
    expect(r.engine.take({ hsid: a, targets: [{ path: 'src/' }], ttlMin: 5 }).answer.granted[0]!.expiresAt).toBe(at(5));
    expect(r.engine.take({ hsid: a, targets: [{ path: 'src/' }, { resource: 'git' }] }).answer.granted.map((g) => g.expiresAt)).toEqual([at(60), at(5)]);
    const held = r.run(r.engine.take({ hsid: a, targets: [{ resource: 'git' }] })).answer.granted[0]!;
    expect(r.engine.renew({ hsid: a, leaseIds: [held.leaseId], ttlMin: 16 }).answer).toEqual({ ok: false, refused: 'bad-params', renewed: [] });
  });
});

describe('G-ROOM-10 (the caps half): caps refuse and nothing is evicted', () => {
  it('32 leases per participant', () => {
    const r = makeRig();
    const a = r.join();
    for (let c = 0; c < 2; c++) expect(r.run(r.engine.take({ hsid: a, targets: Array.from({ length: 16 }, (_, i) => ({ path: `f${c}/${i}.ts` })) })).answer.ok).toBe(true);
    const before = leasesIn(r);
    expect(before).toHaveLength(ROOM_CAPS.leasesPerParticipant);
    const over = r.run(r.engine.take({ hsid: a, targets: [{ path: 'one-more.ts' }] }));
    expect(over.answer).toEqual({ ok: false, refused: 'lease-cap', granted: [], conflicts: [], mergeRisk: [] });
    expect(over.rows).toEqual([{ kind: 'lease.refused', session: a, payload: { holder: a, repoId: REPO, target: { path: 'one-more.ts' }, why: 'cap', against: [] } }]);
    expect(leasesIn(r)).toEqual(before);
    // a renewal and a merge need no new slot
    expect(r.run(r.engine.take({ hsid: a, targets: [{ path: 'f0/3.ts' }], ttlMin: 240 })).answer.ok).toBe(true);
    const merged = r.run(r.engine.take({ hsid: a, targets: [{ path: 'f0/' }] }));
    expect(merged.answer.ok).toBe(true);
    expect(leasesIn(r)).toHaveLength(17);
    // all or nothing at the cap: 16 asked, 15 free
    expect(r.run(r.engine.take({ hsid: a, targets: Array.from({ length: 16 }, (_, i) => ({ path: `g/${i}.ts` })) })).answer.refused).toBe('lease-cap');
    expect(leasesIn(r)).toHaveLength(17);
  });

  it('256 leases per room', () => {
    const r = makeRig();
    const holders = Array.from({ length: 8 }, () => r.join());
    for (const [n, h] of holders.entries()) for (let c = 0; c < 2; c++) expect(r.run(r.engine.take({ hsid: h, targets: Array.from({ length: 16 }, (_, i) => ({ path: `h${n}/c${c}/${i}.ts` })), mode: 'shared' })).answer.ok).toBe(true);
    const before = leasesIn(r);
    expect(before).toHaveLength(ROOM_CAPS.leasesPerRoom);
    const late = r.join();
    const over = r.run(r.engine.take({ hsid: late, targets: [{ path: 'late.ts' }] }));
    expect(over.answer.refused).toBe('lease-cap');
    expect(kinds(over.rows)).toEqual(['lease.refused']);
    expect(leasesIn(r)).toEqual(before);
    // another room has its own count
    const other = r.join(MAIN, REPO2);
    expect(r.run(r.engine.take({ hsid: other, targets: [{ path: 'late.ts' }] })).answer.ok).toBe(true);
    // a slot freed by its holder can be taken
    r.run(r.engine.release({ hsid: holders[0]!, leaseIds: [before[0]!] }));
    expect(r.run(r.engine.take({ hsid: late, targets: [{ path: 'late.ts' }] })).answer.ok).toBe(true);
  });

  it('64 participants per room: the 65th join is refused with no row, and nobody is dropped', () => {
    const r = makeRig();
    const all = Array.from({ length: ROOM_CAPS.participants }, () => r.join());
    const out = r.engine.join({ hsid: r.hsid(), repoId: REPO, lane: MAIN, view: 'full' });
    expect(out).toEqual({ rows: [], answer: { joined: false, refused: 'room-full' } });
    expect([...r.engine.state.rooms.get(REPO)!.participants.keys()]).toEqual(all);
    r.run(r.engine.leave(all[3]!, 'exited'));
    expect(r.engine.join({ hsid: r.hsid(), repoId: REPO, lane: MAIN, view: 'full' }).answer).toEqual({ joined: true });
  });

  it('room.overlap: one per (hsid, other, path) per 10 minutes and 60 per room per hour, under a flood', () => {
    const r = makeRig({ platform: 'darwin' });
    const [a, b] = [r.join(), r.join()];
    r.run(r.engine.take({ hsid: a, targets: [{ path: 'Src/' }], ttlMin: 240 }));
    const write = (p: string): number => {
      const c = r.engine.checkWrite({ hsid: b, path: p });
      expect(c.deny).toBeNull();
      return r.commit(r.engine.overlapRows({ hsid: b, path: p, overlaps: c.overlaps })).length;
    };
    let rows = 0;
    for (let i = 0; i < 300; i++) {
      rows += write(i % 2 ? 'src/a.ts' : 'SRC/A.ts'); // one file on darwin, however it is spelled
      r.advance(1000);
    }
    expect(rows).toBe(1);
    expect(r.log.find((x) => x.kind === 'room.overlap')!.payload).toMatchObject({ repoId: REPO, hsid: b, other: a, path: 'SRC/A.ts', via: 'lease' });
    r.advance(OVERLAP_GAP_MS);
    expect(write('src/a.ts')).toBe(1);
    // many files: the room's hour holds at 60
    let many = 0;
    for (let i = 0; i < 500; i++) many += write(`src/gen/f${i}.ts`);
    expect(r.log.filter((x) => x.kind === 'room.overlap')).toHaveLength(OVERLAPS_PER_HOUR);
    expect(many).toBe(OVERLAPS_PER_HOUR - 2);
    r.advance(60 * MIN);
    expect(write('src/gen/f499.ts')).toBe(1);
  });

  it('room.overlap with no path: one per (hsid, other, lease or footprint) per 10 minutes, inside the same 60 an hour; it and a named row never hold each other back', () => {
    const r = makeRig();
    const [a, b, c] = [r.join(), r.join(), r.join()];
    r.run(r.engine.take({ hsid: a, targets: [{ path: 'one/' }, { path: 'two/' }], ttlMin: 240 }));
    r.footprints.set(a, new Set(['x\ty', 'x\tz']));
    const write = (p: string, hsid = b): Array<Record<string, unknown>> => r.commit(r.engine.overlapRows({ hsid, path: p, overlaps: r.engine.checkWrite({ hsid, path: p }).overlaps })).map((x) => x.payload as Record<string, unknown>);
    const first = write('one/a\tb');
    expect(first).toEqual([{ repoId: REPO, hsid: b, other: a, via: 'lease', leaseId: expect.any(String) }]);
    // another odd name in the same lease: nothing; in the other lease, by footprint, and by another session: a row each
    expect(write('one/c\td')).toEqual([]);
    const second = write('two/a\tb');
    expect(second).toHaveLength(1);
    expect(second[0]!.leaseId).not.toBe(first[0]!.leaseId);
    expect(write('x\ty')).toEqual([{ repoId: REPO, hsid: b, other: a, via: 'footprint' }]);
    expect(write('x\tz')).toEqual([]);
    expect(write('one/a\tb', c)).toHaveLength(1);
    // a named row of the same lease is written after a pathless one, and a pathless one after a named one
    expect(write('one/plain.ts').map((x) => x.path)).toEqual(['one/plain.ts']);
    expect(write('two/plain.ts', c).map((x) => x.path)).toEqual(['two/plain.ts']);
    expect(write('two/a\tb', c)).toHaveLength(1);
    // the replay holds the same rate state, and the same bytes
    const again = foldRoomRows(r.log, K);
    expect(roomsDigest(again)).toBe(r.engine.fold.digest());
    expect(overlapRows(again, { hsid: b, path: 'one/e\tf', overlaps: r.engine.checkWrite({ hsid: b, path: 'one/e\tf' }).overlaps }, { now: r.now(), platform: 'linux' })).toEqual([]);
    r.advance(OVERLAP_GAP_MS);
    expect(write('one/c\td')).toHaveLength(1);
    // the hour is shared: once plain names fill it, an odd one writes nothing
    for (let i = 0; r.log.filter((x) => x.kind === 'room.overlap').length < OVERLAPS_PER_HOUR; i++) expect(write(`one/f${i}.ts`)).toHaveLength(1);
    r.advance(OVERLAP_GAP_MS);
    expect(write('two/a\tb')).toEqual([]);
  });
});

describe('G-ROOM-06 and G-ROOM-13 (the engine form): what one session can cause in another', () => {
  it('an advisory lease or a footprint never denies: the answer is a note, and one room.overlap row', () => {
    const r = makeRig();
    const [a, b] = [r.join(), r.join()];
    const loop = r.join(MAIN, REPO, 'lane-state');
    const w = r.join(SIDE);
    const id = r.run(r.engine.take({ hsid: a, targets: [{ path: 'src/' }] })).answer.granted[0]!.leaseId;
    r.footprints.set(a, new Set(['lib/z.ts', 'src/a.ts']));
    r.footprints.set(loop, new Set(['lib/z.ts']));
    r.footprints.set(w, new Set(['lib/z.ts']));
    expect(r.engine.checkWrite({ hsid: b, path: 'src/a.ts' })).toEqual({ deny: null, overlaps: [{ other: a, via: 'lease', leaseId: id }] });
    // a footprint: only of a `full` participant on the same lane (a loop session shows lane and state only)
    const fp = r.engine.checkWrite({ hsid: b, path: 'lib/z.ts' });
    expect(fp).toEqual({ deny: null, overlaps: [{ other: a, via: 'footprint' }] });
    expect(r.engine.overlapRows({ hsid: b, path: 'lib/z.ts', overlaps: fp.overlaps })).toEqual([{ kind: 'room.overlap', session: b, payload: { repoId: REPO, hsid: b, other: a, path: 'lib/z.ts', via: 'footprint' } }]);
    // the holder's own write, an unrelated path and another lane: nothing
    expect(r.engine.checkWrite({ hsid: a, path: 'src/a.ts' })).toEqual({ deny: null, overlaps: [] });
    expect(r.engine.checkWrite({ hsid: b, path: 'docs/x.md' })).toEqual({ deny: null, overlaps: [] });
    expect(r.engine.checkWrite({ hsid: w, path: 'src/a.ts' })).toEqual({ deny: null, overlaps: [] });
    expect(r.engine.checkWrite({ hsid: r.hsid(), path: 'src/a.ts' })).toEqual({ deny: null, overlaps: [] });

    // only the human's enforce turns it into a deny, in that lane only
    r.run(r.engine.enforce(id, CONN));
    expect(r.engine.checkWrite({ hsid: b, path: 'src/a.ts' })).toEqual({ deny: { leaseId: id, holder: a, target: { path: 'src/' }, mode: 'exclusive', state: 'enforced', expiresAt: lease(r, id).expiresAt, stale: false }, overlaps: [] });
    expect(r.engine.checkWrite({ hsid: a, path: 'src/a.ts' }).deny).toBeNull();
    expect(r.engine.checkWrite({ hsid: w, path: 'src/a.ts' }).deny).toBeNull();
    expect(r.engine.checkWrite({ hsid: b, path: 'srcx/a.ts' }).deny).toBeNull();
    r.run(r.engine.humanRelease(id));
    expect(r.engine.checkWrite({ hsid: b, path: 'src/a.ts' }).deny).toBeNull();
  });

  it('no sequence of take, renew and release by A turns B’s write from pass to deny; only a human enforce does', () => {
    let seed = 0x5eed1234;
    const rnd = (n: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % n;
    };
    const paths = ['src/', 'src/a.ts', 'src/deep/', 'src/deep/b.ts', 'docs/', 'docs/x.md', 'pkg.json', 'a/', 'a/b/', 'a/b/c.ts'];
    const resources = ['git', 'install', 'build', 'tests-full', 'paradigm-commit', 'release', 'scratch'];
    const writes = ['src/a.ts', 'src/deep/b.ts', 'src/new.ts', 'docs/x.md', 'pkg.json', 'a/b/c.ts', 'other.ts'];
    const r = makeRig();
    const [a, b] = [r.join(), r.join()];
    const denies = (): number => writes.filter((p) => r.engine.checkWrite({ hsid: b, path: p }).deny !== null).length;
    let grants = 0;
    for (let step = 0; step < 1500; step++) {
      const op = rnd(10);
      if (op < 5) {
        const n = 1 + rnd(4);
        const targets = Array.from({ length: n }, () => (rnd(4) === 0 ? { resource: resources[rnd(resources.length)]! } : { path: paths[rnd(paths.length)]! }));
        const hasResource = targets.some((t) => 'resource' in t);
        const out = r.run(r.engine.take({ hsid: a, targets, mode: rnd(2) ? 'shared' : 'exclusive', ...(rnd(3) === 0 ? { ttlMin: hasResource ? 5 + rnd(11) : 5 + rnd(236) } : {}), tainted: rnd(5) === 0 }));
        if (out.answer.ok) grants++;
        for (const row of out.rows) if (row.kind === 'lease.taken' && 'path' in (row.payload.target as object)) expect(row.payload.state).toBe('advisory');
      } else if (op < 7) r.run(r.engine.renew({ hsid: a, tainted: rnd(5) === 0 }));
      else if (op < 9) {
        const mine = leasesIn(r);
        r.run(r.engine.release({ hsid: a, ...(rnd(2) && mine.length ? { leaseIds: [mine[rnd(mine.length)]!] } : {}) }));
      } else {
        r.advance(rnd(30) * MIN);
        r.engine.noteActivity(a);
        r.commit(r.engine.expire());
      }
      expect(denies(), `step ${step}`).toBe(0);
      expect(r.log.some((x) => x.kind === 'lease.enforced')).toBe(false);
    }
    expect(grants).toBeGreaterThan(100);
    // the same room, the same leases: the human enforces one, and now B's write into it is denied
    r.run(r.engine.release({ hsid: a }));
    const id = r.run(r.engine.take({ hsid: a, targets: [{ path: 'src/' }] })).answer.granted[0]!.leaseId;
    expect(denies()).toBe(0);
    r.run(r.engine.enforce(id, CONN));
    expect(denies()).toBe(3);
  });

  it('decision 8 (overruled): a human-enforced lease stops every session but its holder, whatever its mode', () => {
    const r = makeRig();
    const [a, b, c] = [r.join(), r.join(), r.join()];
    const id = r.run(r.engine.take({ hsid: a, targets: [{ path: 'docs/' }], mode: 'shared' })).answer.granted[0]!.leaseId;
    // B holds its own shared lease over the path: shared with shared is granted
    expect(r.run(r.engine.take({ hsid: b, targets: [{ path: 'docs/guide.md' }], mode: 'shared' })).answer.ok).toBe(true);
    expect(r.engine.checkWrite({ hsid: b, path: 'docs/guide.md' }).deny).toBeNull();
    r.run(r.engine.enforce(id, CONN));
    // B's own shared lease does not carry it through A's human-enforced one
    expect(r.engine.checkWrite({ hsid: b, path: 'docs/guide.md' }).deny?.leaseId).toBe(id);
    expect(r.engine.checkWrite({ hsid: b, path: 'docs/other.md' }).deny?.leaseId).toBe(id);
    expect(r.engine.checkWrite({ hsid: c, path: 'docs/guide.md' }).deny?.leaseId).toBe(id);
    expect(r.engine.checkWrite({ hsid: a, path: 'docs/guide.md' }).deny).toBeNull();
    expect(r.engine.checkLand({ hsid: b, repoId: REPO, lane: MAIN, paths: ['docs/guide.md'] }).waits).toBe(true);
  });

  it('a shared resource lease the KERNEL enforced at grant still lets a session that shares it through', () => {
    const r = makeRig();
    const [a, b, c] = [r.join(), r.join(), r.join()];
    expect(r.run(r.engine.take({ hsid: a, targets: [{ resource: 'git' }], mode: 'shared' })).answer.granted[0]!.state).toBe('enforced');
    expect(r.run(r.engine.take({ hsid: b, targets: [{ resource: 'git' }], mode: 'shared' })).answer.ok).toBe(true);
    expect(r.engine.checkGit({ hsid: b })).toBeNull();
    expect(r.engine.checkGit({ hsid: c })?.holder).toBe(a);
  });

  it('decision 13 (both directions): a session whose view is not full neither receives nor produces an overlap', () => {
    for (const view of ['lane-state', 'lane-leases'] as const) {
      const r = makeRig();
      const full = r.join();
      const narrow = r.join(MAIN, REPO, view);
      r.footprints.set(full, new Set(['src/a.ts']));
      r.footprints.set(narrow, new Set(['src/b.ts']));
      const lease = r.run(r.engine.take({ hsid: full, targets: [{ path: 'lib/' }] })).answer.granted[0]!.leaseId;
      // the other's view: a full asker gets no footprint overlap against the narrow session
      expect(r.engine.checkWrite({ hsid: full, path: 'src/b.ts' }).overlaps).toEqual([]);
      // the asker's view: the narrow session's write yields none, by footprint or by lease
      expect(r.engine.checkWrite({ hsid: narrow, path: 'src/a.ts' }).overlaps).toEqual([]);
      expect(r.engine.checkWrite({ hsid: narrow, path: 'lib/x.ts' }).overlaps).toEqual([]);
      // and a third full session still gets both
      const third = r.join();
      expect(r.engine.checkWrite({ hsid: third, path: 'src/a.ts' }).overlaps).toEqual([{ other: full, via: 'footprint' }]);
      expect(r.engine.checkWrite({ hsid: third, path: 'lib/x.ts' }).overlaps).toEqual([{ other: full, via: 'lease', leaseId: lease }]);
      // the deny under a human-enforced lease still holds for the narrow session
      r.run(r.engine.enforce(lease, CONN));
      expect(r.engine.checkWrite({ hsid: narrow, path: 'lib/x.ts' }).deny?.leaseId).toBe(lease);
    }
  });
});

describe('property: random sequences keep the invariants', () => {
  it('no lease leaves without a row, the caps hold, every row passes the contract, and a replay equals the live state', () => {
    for (const start of [1, 7, 99]) {
      let seed = start * 2654435761;
      const rnd = (n: number): number => {
        seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
        return (seed >>> 8) % n;
      };
      const r = makeRig({ platform: rnd(2) ? 'darwin' : 'linux' });
      const lanes = [MAIN, SIDE, { kind: 'wt', name: 'two' } as const];
      const live: string[] = [];
      const drained: string[] = [];
      const everHeld = new Set<string>();
      const pick = <T>(xs: readonly T[]): T => xs[rnd(xs.length)]!;
      const target = (): Record<string, string> => (rnd(5) === 0 ? { resource: pick(['git', 'build', 'release', 'tests-full', 'misc']) } : { path: pick(['a/', 'a/x.ts', 'a/b/', 'a/b/y.ts', 'B/', 'b/z.ts', 'c.ts', 'd/e/f.ts', 'd/']) });
      for (let step = 0; step < 1200; step++) {
        const op = rnd(20);
        const who = live.length ? pick(live) : undefined;
        if (op < 2 || !who) {
          if (rnd(3) === 0 && drained.length) {
            const h = drained.splice(rnd(drained.length), 1)[0]!;
            if (rnd(2)) {
              r.run(r.engine.join({ hsid: h, repoId: REPO, lane: pick(lanes), view: 'full', resumed: true }));
              live.push(h);
            } else r.run(r.engine.leave(h, 'refused'));
          } else live.push(r.join(pick(lanes), rnd(6) === 0 ? REPO2 : REPO, pick(['full', 'full', 'lane-leases'] as const)));
        } else if (op < 11) {
          const targets = Array.from({ length: 1 + rnd(5) }, target);
          const res = targets.some((t) => 'resource' in t);
          r.run(r.engine.take({ hsid: who, targets, mode: rnd(3) ? 'exclusive' : 'shared', ...(rnd(2) ? { ttlMin: res ? 1 + rnd(15) : 5 + rnd(236) } : {}), tainted: rnd(6) === 0 }));
        } else if (op < 13) r.run(r.engine.renew({ hsid: who }));
        else if (op < 15) r.run(r.engine.release({ hsid: who }));
        else if (op < 16) {
          const ids = leasesIn(r);
          if (ids.length) {
            const id = pick(ids);
            if (rnd(2)) r.run(r.engine.enforce(id, CONN));
            else r.run(r.engine.humanRelease(id));
            if (rnd(2)) r.engine.noteBlocked(id);
          }
        } else if (op < 17) {
          const reason = pick(['exited', 'drained'] as const);
          r.run(r.engine.leave(who, reason));
          live.splice(live.indexOf(who), 1);
          if (reason === 'drained') drained.push(who);
        } else if (op < 18) r.engine.noteActivity(who);
        else {
          r.advance(rnd(25) * MIN + rnd(1000));
          r.commit(r.engine.expire());
        }
        for (const room of r.engine.state.rooms.values()) {
          expect(room.leases.size).toBeLessThanOrEqual(ROOM_CAPS.leasesPerRoom);
          expect(room.participants.size).toBeLessThanOrEqual(ROOM_CAPS.participants);
          const per = new Map<string, number>();
          for (const l of room.leases.values()) {
            everHeld.add(l.leaseId);
            per.set(l.holder, (per.get(l.holder) ?? 0) + 1);
            // RM3 in state: a path lease is enforced only by a human connection; an unknown resource never
            if ('path' in l.target && l.state === 'enforced') expect(l.enforcedBy).toBe(CONN);
            if ('resource' in l.target && l.target.resource === 'misc') expect(l.state).toBe('advisory');
          }
          for (const n of per.values()) expect(n).toBeLessThanOrEqual(ROOM_CAPS.leasesPerParticipant);
        }
      }
      // no lease without a row trail: taken by a row, and gone only by a lease.released row
      const taken = new Set(r.log.filter((x) => x.kind === 'lease.taken').map((x) => (x.payload as { leaseId: string }).leaseId));
      const released = new Set(r.log.filter((x) => x.kind === 'lease.released').map((x) => (x.payload as { leaseId: string }).leaseId));
      const held = new Set([...r.engine.state.rooms.values()].flatMap((room) => [...room.leases.keys()]));
      expect(taken.size).toBeGreaterThan(50);
      expect([...everHeld].every((id) => taken.has(id))).toBe(true);
      for (const id of taken) expect(held.has(id) !== released.has(id), id).toBe(true);
      // no two holders are left with competing leases when either is exclusive
      for (const room of r.engine.state.rooms.values()) {
        const all = [...room.leases.values()];
        for (const x of all) {
          for (const y of all) {
            if (x.holder === y.holder || (x.mode === 'shared' && y.mode === 'shared')) continue;
            const lane = (l: typeof x): string => (l.lane.kind === 'main' ? 'main' : `wt:${l.lane.name}`);
            const clash = 'path' in x.target && 'path' in y.target ? lane(x) === lane(y) && pathsOverlap(x.target.path, y.target.path) : 'resource' in x.target && 'resource' in y.target && x.target.resource === y.target.resource && (x.scope === 'repo' || lane(x) === lane(y));
            expect(clash, `${JSON.stringify(x.target)} ${JSON.stringify(y.target)}`).toBe(false);
          }
        }
      }
      // a replay of the log is the live state
      const replayed: RoomRow[] = JSON.parse(JSON.stringify(r.log));
      expect(roomsDigest(foldRoomRows(replayed, K))).toBe(r.engine.fold.digest());
      expect(new Set(r.log.map((x) => x.principal))).toEqual(new Set([K]));
    }
  });
});

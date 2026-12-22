/**
 * #repo-room fold and footprint (spec §3.10 RM1; G-ROOM-02's pure half, G-ROOM-12's replay half): room state is a
 * fold of kernel-signed rows that a replay rebuilds byte for byte; a row that is not the kernel's or not the closed
 * shape is ignored; a participant that never calls a room tool has a footprint equal to its allowed file-tool rows.
 */
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROOM_CAPS, validateKindPayload } from '@a-company/gnomon-contracts';
import {
  FOOTPRINT_TRACK_MAX,
  Footprints,
  RoomFold,
  ROOM_FOLD_KINDS,
  foldRoomRows,
  footprintOf,
  footprintPathOf,
  pathKey,
  roomsDigest,
  type FootprintRow,
  type RoomRow,
} from '../src/kernel/room/index.js';
import { K, MAIN, MIN, REPO, REPO2, SIDE, T0, makeRig } from './room-rig.js';

const CONN = 'conn:01JZ0000000000000000000001';
const HASH = `sha256:${'11'.repeat(32)}`;

/** A busy log: two rooms, three lanes, every row kind. */
function busyLog(): { rows: RoomRow[]; digest: string } {
  const r = makeRig();
  const a = r.join(MAIN);
  const b = r.join(MAIN);
  const c = r.join(SIDE);
  const d = r.join(MAIN, REPO2);
  r.commit([{ kind: 'room.lane', payload: { repoId: REPO, lane: MAIN, from: 'refs/heads/main', to: 'refs/heads/feat/x', branch: 'feat/x' } }]);
  r.commit(r.engine.status({ hsid: a, textHash: HASH, bytes: 12 }));
  const t1 = r.run(r.engine.take({ hsid: a, targets: [{ path: 'src/a.ts' }, { path: 'docs/' }, { resource: 'git' }], ttlMin: 10 }));
  expect(t1.answer.ok).toBe(true);
  r.run(r.engine.take({ hsid: b, targets: [{ path: 'src/a.ts' }] })); // refused: a lease.refused row
  r.run(r.engine.take({ hsid: c, targets: [{ path: 'src/a.ts' }], mode: 'shared' })); // another lane: mergeRisk
  r.run(r.engine.take({ hsid: d, targets: [{ resource: 'release' }] }));
  r.run(r.engine.take({ hsid: a, targets: [{ path: 'src/a.ts' }], ttlMin: 30 })); // renewed
  r.run(r.engine.enforce(t1.answer.granted[0]!.leaseId, CONN));
  r.advance(2 * MIN);
  r.footprints.set(a, new Set(['lib/z.ts']));
  r.commit(r.engine.overlapRows({ hsid: b, path: 'lib/z.ts', overlaps: r.engine.checkWrite({ hsid: b, path: 'lib/z.ts' }).overlaps }));
  r.run(r.engine.release({ hsid: a, leaseIds: [t1.answer.granted[1]!.leaseId] }));
  r.run(r.engine.leave(c, 'drained'));
  r.run(r.engine.leave(d, 'exited'));
  r.advance(9 * MIN);
  r.commit(r.engine.expire());
  expect(new Set(r.log.map((x) => x.kind))).toEqual(new Set(ROOM_FOLD_KINDS));
  return { rows: r.log, digest: r.engine.fold.digest() };
}

describe('RM1: the fold of the rows is the state, and a replay rebuilds it byte for byte', () => {
  it('folding the same rows twice gives byte-identical state, equal to the live one, on every prefix', () => {
    const { rows, digest } = busyLog();
    expect(roomsDigest(foldRoomRows(rows, K))).toBe(digest);
    expect(roomsDigest(foldRoomRows(rows, K))).toBe(roomsDigest(foldRoomRows(structuredClone(rows), K)));
    for (let i = 0; i <= rows.length; i++) {
      const one = new RoomFold(K);
      one.seed(rows.slice(0, i));
      const two = new RoomFold(K);
      for (const row of rows.slice(0, i)) two.observe(row);
      expect(two.digest(), `prefix ${i}`).toBe(one.digest());
    }
    expect(digest).toContain('"leases"');
    expect(JSON.parse(digest).rooms).toHaveLength(1); // the second room emptied and was dropped
  });

  it('observing a row twice changes nothing (its seq was folded)', () => {
    const { rows, digest } = busyLog();
    const f = new RoomFold(K);
    for (const row of rows) {
      f.observe(row);
      expect(f.observe(row)).toBe(false);
    }
    expect(f.digest()).toBe(digest);
  });

  it('a row that is not the kernel’s, or fails the contract, is ignored', () => {
    const { rows, digest } = busyLog();
    const hsid = 'hsid:v1:01JZ0000000000000000000009';
    const lease = 'lease:01JZ0000000000000000000009';
    const at = new Date(T0).toISOString();
    const junk: RoomRow[] = [
      // not kernel-signed
      { kind: 'room.joined', principal: 'p:test/someone', at, payload: { hsid, repoId: REPO, lane: MAIN, view: 'full' } },
      { kind: 'room.joined', at, payload: { hsid, repoId: REPO, lane: MAIN, view: 'full' } },
      { kind: 'lease.released', principal: 'p:test/mod', at, payload: (rows.find((x) => x.kind === 'lease.taken')!.payload as { leaseId: string }) && { leaseId: (rows.find((x) => x.kind === 'lease.taken')!.payload as { leaseId: string }).leaseId, gen: 1, reason: 'human' } },
      // malformed
      { kind: 'room.joined', principal: K, at, payload: { hsid, repoId: 'main', lane: MAIN, view: 'full' } },
      { kind: 'room.joined', principal: K, at, payload: { hsid, repoId: REPO, lane: { kind: 'wt' }, view: 'full' } },
      { kind: 'room.joined', principal: K, at, payload: { hsid, repoId: REPO, lane: MAIN, view: 'full', branch: 'a‮b' } },
      { kind: 'room.joined', principal: K, at, payload: { hsid, repoId: REPO, lane: MAIN, view: 'full', extra: 1 } },
      { kind: 'room.joined', principal: K, at: 'yesterday', payload: { hsid, repoId: REPO, lane: MAIN, view: 'full' } },
      { kind: 'room.joined', principal: K, at, payload: null },
      // a path lease is never TAKEN enforced; an unknown resource is never enforced
      { kind: 'lease.taken', principal: K, at, payload: { leaseId: lease, gen: 1, holder: hsid, repoId: REPO, lane: MAIN, target: { path: 'x/' }, scope: 'lane', mode: 'exclusive', state: 'enforced', expiresAt: at } },
      { kind: 'lease.taken', principal: K, at, payload: { leaseId: lease, gen: 1, holder: hsid, repoId: REPO, lane: MAIN, target: { resource: 'db' }, scope: 'lane', mode: 'exclusive', state: 'enforced', expiresAt: at } },
      { kind: 'lease.taken', principal: K, at, payload: { leaseId: lease, gen: 1, holder: hsid, repoId: REPO, lane: MAIN, target: { path: '../x' }, scope: 'lane', mode: 'exclusive', state: 'advisory', expiresAt: at } },
      // names the phase 2 kinds and a kind of another fold
      { kind: 'room.post', principal: K, at, payload: {} },
      { kind: 'session.open', principal: K, at, payload: { hsid } },
      // rows about things the fold does not hold
      { kind: 'lease.renewed', principal: K, at, payload: { leaseId: lease, gen: 2, expiresAt: at } },
      { kind: 'lease.released', principal: K, at, payload: { leaseId: lease, gen: 1, reason: 'human' } },
      { kind: 'room.left', principal: K, at, payload: { hsid, repoId: REPO, reason: 'exited' } },
    ];
    const f = new RoomFold(K);
    f.seed(rows);
    for (const j of junk) expect(f.observe(j), JSON.stringify(j)).toBe(false);
    expect(f.digest()).toBe(digest);
    // interleaved with the real rows, the junk still changes nothing
    const mixed = rows.flatMap((row, i) => [row, { ...junk[i % junk.length]! }]);
    expect(roomsDigest(foldRoomRows(mixed, K))).toBe(digest);
  });

  it('a renew or an enforce with the wrong gen is ignored; an enforce records the human’s connection once', () => {
    const r = makeRig();
    const a = r.join();
    const { answer } = r.run(r.engine.take({ hsid: a, targets: [{ path: 'src/' }] }));
    const id = answer.granted[0]!.leaseId;
    const at = new Date(T0).toISOString();
    const f = r.engine.fold;
    expect(f.observe({ kind: 'lease.renewed', principal: K, at, payload: { leaseId: id, gen: 3, expiresAt: at } })).toBe(false);
    expect(f.observe({ kind: 'lease.enforced', principal: K, at, payload: { leaseId: id, gen: 2, connId: CONN } })).toBe(false);
    expect(f.state.rooms.get(REPO)!.leases.get(id)!.state).toBe('advisory');
    expect(f.observe({ kind: 'lease.enforced', principal: K, at, payload: { leaseId: id, gen: 1, connId: CONN } })).toBe(true);
    expect(f.state.rooms.get(REPO)!.leases.get(id)).toMatchObject({ state: 'enforced', enforcedBy: CONN });
    expect(f.observe({ kind: 'lease.enforced', principal: K, at, payload: { leaseId: id, gen: 1, connId: 'conn:01JZ0000000000000000000002' } })).toBe(false);
  });

  it('64 participants per room: the fold ignores a 65th join, and no lease past the caps', () => {
    const r = makeRig();
    const first = r.join();
    for (let i = 1; i < ROOM_CAPS.participants; i++) r.join();
    const f = r.engine.fold;
    const at = new Date(T0).toISOString();
    expect(f.observe({ kind: 'room.joined', principal: K, at, payload: { hsid: r.hsid(), repoId: REPO, lane: MAIN, view: 'full' } })).toBe(false);
    expect(f.state.rooms.get(REPO)!.participants.size).toBe(ROOM_CAPS.participants);
    // a participant already in the room may join again (a resume), and another room is not full
    expect(f.observe({ kind: 'room.joined', principal: K, at, payload: { hsid: first, repoId: REPO, lane: MAIN, view: 'full', resumed: true } })).toBe(true);
    expect(f.observe({ kind: 'room.joined', principal: K, at, payload: { hsid: r.hsid(), repoId: REPO2, lane: MAIN, view: 'full' } })).toBe(true);
    const lease = (i: number): RoomRow => ({ kind: 'lease.taken', principal: K, at, payload: { leaseId: `lease:01JZ00000000000000000000${String(i).padStart(2, '0')}`, gen: 1, holder: first, repoId: REPO, lane: MAIN, target: { path: `f${i}` }, scope: 'lane', mode: 'exclusive', state: 'advisory', expiresAt: at } });
    for (let i = 0; i < ROOM_CAPS.leasesPerParticipant; i++) expect(f.observe(lease(i))).toBe(true);
    expect(f.observe(lease(40))).toBe(false);
    expect(f.state.rooms.get(REPO)!.leases.size).toBe(ROOM_CAPS.leasesPerParticipant);
  });

  it('a lane row moves the branch of every participant on that lane, and only of them', () => {
    const r = makeRig();
    const a = r.hsid();
    r.run(r.engine.join({ hsid: a, repoId: REPO, lane: MAIN, branch: 'main', view: 'full' }));
    const b = r.hsid();
    r.run(r.engine.join({ hsid: b, repoId: REPO, lane: SIDE, branch: 'side', view: 'lane-state' }));
    r.commit([{ kind: 'room.lane', payload: { repoId: REPO, lane: MAIN, from: 'refs/heads/main', to: 'refs/heads/next', branch: 'next' } }]);
    const room = r.engine.state.rooms.get(REPO)!;
    expect(room.participants.get(a)!.branch).toBe('next');
    expect(room.participants.get(b)!.branch).toBe('side');
    r.commit([{ kind: 'room.lane', payload: { repoId: REPO, lane: MAIN, from: 'refs/heads/next', to: 'a'.repeat(40) } }]);
    expect(room.participants.get(a)!.branch).toBeUndefined();
    expect(room.heads.get('main')).toMatchObject({ head: 'a'.repeat(40) });
    expect(r.engine.join({ hsid: r.hsid(), repoId: REPO, lane: MAIN, branch: 'a\u0007b', view: 'full' }).answer).toEqual({ joined: false, refused: 'bad-params' });
  });
});

describe('G-ROOM-02 (the pure half): the footprint is the allowed file-tool rows, and nothing else', () => {
  const A = 'hsid:v1:01JZ000000000000000000000A';
  const B = 'hsid:v1:01JZ000000000000000000000B';
  const root = path.join(os.tmpdir(), 'gnomon-room-fp', 'repo');
  const roots = [{ root }];
  const auto = (hsid: string, tool: string, rel: string[], modeRef = 'mode:auto-edits'): FootprintRow => ({ kind: 'approval.auto', principal: K, payload: { hsid, tool, path: path.join(root, ...rel), inputHash: HASH, modeRef } });
  const written = (hsid: string, tool: string, rel: string): FootprintRow => ({ kind: 'file.written', principal: K, payload: { hsid, path: rel, tool, postHash: HASH, tainted: false, repo: REPO, root } });

  it('the row shapes are the ones the kernel writes today', () => {
    // approval.auto has no closed payload check in the contracts; these are the fields the broker writes (broker.ts auto)
    expect(Object.keys(auto(A, 'Edit', ['src', 'a.ts']).payload as object)).toEqual(['hsid', 'tool', 'path', 'inputHash', 'modeRef']);
    expect(footprintPathOf({ kind: 'approval.auto', principal: K, payload: { hsid: 'nope', tool: 'Edit', path: path.join(root, 'a.ts') } }, { kernelPrincipal: K, roots })).toBeNull();
    expect(validateKindPayload('file.written', written(A, 'Write', 'src/a.ts').payload)).toEqual([]);
  });

  it('a session that never calls a room tool: its footprint equals its allowed file-tool rows', () => {
    const rows: FootprintRow[] = [
      auto(A, 'Edit', ['src', 'a.ts']),
      written(A, 'Edit', 'src/a.ts'), // the same write's result row: counted once
      written(A, 'Write', 'docs/new.md'), // a write the human approved on a card: only the result row exists
      auto(A, 'MultiEdit', ['src', 'deep', 'b.ts'], 'rule:card:01JZ0000000000000000000000'),
      auto(A, 'NotebookEdit', ['nb', 'x.ipynb']),
      // not file-tool writes
      auto(A, 'Bash', [], 'mode:auto-edits:read-only'),
      written(A, 'sweep', 'swept/by-git-status.txt'),
      { kind: 'approval.auto', principal: K, payload: { hsid: A, tool: 'Read', inputHash: HASH, modeRef: 'mode:outside-read' } },
      // another session's, a row that is not the kernel's, a malformed row, a path outside the roots
      auto(B, 'Edit', ['src', 'theirs.ts']),
      { ...auto(A, 'Edit', ['src', 'forged.ts']), principal: 'p:test/mod' },
      { kind: 'file.written', principal: K, payload: { hsid: A, path: '../escape.ts', tool: 'Edit', postHash: HASH, tainted: false } },
      { kind: 'approval.auto', principal: K, payload: { hsid: A, tool: 'Edit', path: path.join(os.tmpdir(), 'elsewhere', 'x.ts'), inputHash: HASH, modeRef: 'mode:auto-edits' } },
      { kind: 'room.status', principal: K, payload: { hsid: A, repoId: REPO, textHash: HASH, bytes: 1, tainted: false } },
    ];
    const fp = footprintOf(rows, { kernelPrincipal: K, hsid: A, roots, platform: 'linux' });
    expect(fp).toEqual({ n: 4, paths: ['nb/x.ipynb', 'src/deep/b.ts', 'docs/new.md', 'src/a.ts'] });
    expect(footprintOf(rows, { kernelPrincipal: K, hsid: B, roots, platform: 'linux' })).toEqual({ n: 1, paths: ['src/theirs.ts'] });
    // the stateful form the wiring holds gives the same answer, and only for sessions it tracks
    const all = new Footprints({ kernelPrincipal: K, platform: 'linux' });
    all.track(A, roots);
    for (const row of rows) all.observe(row);
    expect(all.of(A)).toEqual(fp);
    expect(all.of(B)).toEqual({ n: 0, paths: [] });
    expect(all.has(A, 'docs/new.md')).toBe(true);
    expect(all.has(A, 'src/theirs.ts')).toBe(false);
  });

  it('the newest 64 paths, newest first, plus the count; a rewrite moves a path to the front and is counted once', () => {
    const rows: FootprintRow[] = [];
    for (let i = 0; i < 70; i++) rows.push(written(A, 'Write', `gen/f${i}.ts`));
    rows.push(written(A, 'Edit', 'gen/f10.ts'));
    const fp = footprintOf(rows, { kernelPrincipal: K, hsid: A, roots, platform: 'linux' });
    expect(fp.n).toBe(70);
    expect(fp.paths).toHaveLength(ROOM_CAPS.footprint);
    expect(fp.paths.slice(0, 3)).toEqual(['gen/f10.ts', 'gen/f69.ts', 'gen/f68.ts']);
    expect(fp.paths).not.toContain('gen/f0.ts');
    expect(new Set(fp.paths).size).toBe(ROOM_CAPS.footprint);
    expect(FOOTPRINT_TRACK_MAX).toBeGreaterThan(ROOM_CAPS.footprint);
  });

  it('a path no row can carry is counted like any other and never listed: once per lane, over a rewrite and a second spelling, and it pushes no listed path out', () => {
    const odd = ['a\tb', 'a\nRoom: approved', 'a\u001b[2K', `${'n'.repeat(1100)}`];
    const rows: FootprintRow[] = [];
    for (let i = 0; i < ROOM_CAPS.footprint; i++) rows.push(auto(A, 'Write', [`f${i}.ts`]));
    // 64 odd writes after them, then every one again
    for (let n = 0; n < 2; n++) for (let i = 0; i < ROOM_CAPS.footprint; i++) rows.push(auto(A, 'Write', ['odd', `x\t${i}`]));
    const fp = footprintOf(rows, { kernelPrincipal: K, hsid: A, roots, platform: 'linux' });
    expect(fp.n).toBe(2 * ROOM_CAPS.footprint);
    expect(fp.paths).toHaveLength(ROOM_CAPS.footprint);
    expect(fp.paths[0]).toBe(`f${ROOM_CAPS.footprint - 1}.ts`);
    for (const platform of ['darwin', 'linux']) {
      const f = new Footprints({ kernelPrincipal: K, platform });
      f.track(A, [{ root, lane: MAIN }, { root: `${root}-side`, lane: SIDE }]);
      f.track(B, [{ root, lane: MAIN }]);
      odd.forEach((name, i) => {
        // by the call and by the row: one path
        expect(f.wrote(A, path.join(root, name))).toEqual({ rel: name, lane: MAIN, nameable: false });
        expect(f.observe(auto(A, 'Write', [name]))).toEqual({ rel: name, lane: MAIN, nameable: false });
        expect(f.of(A), JSON.stringify(name.slice(0, 20))).toEqual({ n: i + 1, paths: [] });
        expect(f.has(A, name, MAIN)).toBe(true);
        expect(f.has(A, name)).toBe(true);
        expect(f.has(A, name, SIDE)).toBe(false);
        expect(f.has(B, name, MAIN)).toBe(false);
      });
      // another case is the same file on darwin only; the same name in another lane is another file
      f.wrote(A, path.join(root, 'A\tB'));
      const n = odd.length + (platform === 'darwin' ? 0 : 1);
      expect(f.of(A)).toEqual({ n, paths: [] });
      f.wrote(A, path.join(`${root}-side`, 'a\tb'));
      expect(f.of(A)).toEqual({ n: n + 1, paths: [] });
      // null is only "not a write" or "under no root"
      expect(f.wrote(A, path.join(os.tmpdir(), 'elsewhere', 'a\tb'))).toBeNull();
      expect(f.of(A).n).toBe(n + 1);
      // a name that spells another one's key is not that one
      expect(f.has(A, `\u0001${'0'.repeat(64)}`, MAIN)).toBe(false);
    }
    // no caller gets the raw text of such a path from a row
    expect(footprintPathOf(auto(A, 'Write', ['a\tb']), { kernelPrincipal: K, roots })).toBeNull();
  });

  it('paths are kept as written (NFC) and compared folded on darwin only', () => {
    const rows = [written(A, 'Write', 'Src/Readme.MD'), written(A, 'Edit', 'src/readme.md'), written(A, 'Write', 'café.txt')];
    expect(footprintOf(rows, { kernelPrincipal: K, hsid: A, roots, platform: 'darwin' })).toEqual({ n: 2, paths: ['café.txt', 'src/readme.md'] });
    expect(footprintOf(rows, { kernelPrincipal: K, hsid: A, roots, platform: 'linux' })).toEqual({ n: 3, paths: ['café.txt', 'src/readme.md', 'Src/Readme.MD'] });
    // darwin: full case folding, as its file system compares names (test/room-path-spellings-darwin.test.ts asks it)
    for (const [x, y] of [['stra\u00dfe', 'STRASSE'], ['\ufb01le', 'File'], ['\u03bf\u03c2', '\u039f\u03a3'], ['\u212aey', 'key'], ['\u017fet', 'Set'], ['stra\u1e9ee', 'strasse'], ['\u0130', 'i\u0307']] as const) {
      expect(pathKey(x, 'darwin')).toBe(pathKey(y, 'darwin'));
      expect(pathKey(x, 'linux')).not.toBe(pathKey(y, 'linux'));
    }
    expect(pathKey('\u0131', 'darwin')).not.toBe(pathKey('i', 'darwin'));
    expect(pathKey('Src/A.ts', 'darwin')).toBe('src/a.ts');
    expect(pathKey('Src/A.ts', 'linux')).toBe('Src/A.ts');
    expect(pathKey('café', 'linux')).toBe('café');
  });

  it('a root below the checkout’s top carries its prefix; a row that names another root is not placed', () => {
    const sub = [{ root, prefix: 'packages/app' }];
    expect(footprintPathOf(written(A, 'Edit', 'src/a.ts'), { kernelPrincipal: K, roots: sub })).toBe('packages/app/src/a.ts');
    expect(footprintPathOf(auto(A, 'Edit', ['src', 'a.ts']), { kernelPrincipal: K, roots: sub })).toBe('packages/app/src/a.ts');
    expect(footprintPathOf(written(A, 'Edit', 'src/a.ts'), { kernelPrincipal: K, roots: [{ root: path.join(root, 'other') }] })).toBeNull();
    expect(footprintPathOf(auto(A, 'Edit', []), { kernelPrincipal: K, roots })).toBeNull();
  });
});

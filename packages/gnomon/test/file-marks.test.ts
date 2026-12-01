/**
 * #file-marks (8.2.4 D4 §4a, decision F5 path-sticky): the pure mark fold and its lookups. Roots are built with
 * path.join(os.tmpdir(), …) so the test holds on every platform; no file is touched.
 */
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { validateKindPayload } from '@a-company/gnomon-contracts';
import { EMPTY_SHA256, FileMarks, foldFileMarks, normRel, type MarkLogRow, type Retirement } from '../src/kernel/supervisor/file-marks.js';

const ROOT = path.join(os.tmpdir(), 'gn-marks', 'repo');
const WT = path.join(os.tmpdir(), 'gn-marks', 'worktree');
const MEM = path.join(os.tmpdir(), 'gn-marks', 'memory');
const REPO = `sha256:${'a'.repeat(64)}`;
const OTHER = `sha256:${'b'.repeat(64)}`;
const H1 = `sha256:${'1'.repeat(64)}`;
const H2 = `sha256:${'2'.repeat(64)}`;
const H3 = `sha256:${'3'.repeat(64)}`;
const HSID = 'hs_writer';
let t = 0;
const at = (): string => new Date(Date.UTC(2026, 11, 1, 0, 0, t++)).toISOString();

const written = (p: string, postHash: string, tainted = true, extra: Record<string, unknown> = {}): MarkLogRow => ({
  kind: 'file.written', at: at(), payload: { hsid: HSID, path: p, tool: 'Write', postHash, tainted, repo: REPO, root: ROOT, ...extra },
});
const reviewed = (p: string, postHash: string, repo = REPO): MarkLogRow => ({
  kind: 'file.reviewed', at: at(), payload: { repo, root: ROOT, path: p, postHash, by: 'human:me', cardId: 'card:01J000000000000000000000AB', shownHash: H3 },
});
const retired = (p: string, postHash: string, why: 'reverted' | 'deleted'): MarkLogRow => ({ kind: 'file.mark.retired', at: at(), payload: { repo: REPO, path: p, postHash, why } });

describe('#file-marks: the fold', () => {
  it('a tainted non-empty write is live; a clean or empty one is not', () => {
    const m = foldFileMarks([written('src/a.ts', H1), written('src/b.ts', H2, false), written('src/c.ts', EMPTY_SHA256)]);
    expect(m.map((x) => x.rel)).toEqual(['src/a.ts']);
    expect(m[0]).toMatchObject({ repo: REPO, root: ROOT, postHash: H1, hsid: HSID, hashes: [H1] });
  });

  it('a review or a retirement ends the mark; a later tainted write starts a new one', () => {
    expect(foldFileMarks([written('a.ts', H1), reviewed('a.ts', H1)])).toEqual([]);
    expect(foldFileMarks([written('a.ts', H1), retired('a.ts', H1, 'reverted')])).toEqual([]);
    expect(foldFileMarks([written('a.ts', H1), retired('a.ts', H1, 'deleted')])).toEqual([]); // no PATH mark (H4: hash-only)
    const again = foldFileMarks([written('a.ts', H1), reviewed('a.ts', H1), written('a.ts', H2)]);
    expect(again.map((x) => x.hashes)).toEqual([[H2]]);
    // a review of another repo's path leaves this one live
    expect(foldFileMarks([written('a.ts', H1), reviewed('a.ts', H1, OTHER)])).toHaveLength(1);
  });

  it('path-sticky (F5): a later clean write (a human edit, a format-on-save) leaves the mark live; tainted writes add hashes', () => {
    const m = foldFileMarks([written('a.ts', H1), written('a.ts', H2, false), written('a.ts', H3)]);
    expect(m).toHaveLength(1);
    expect(m[0]!.hashes).toEqual([H1, H3]);
    expect(m[0]!.postHash).toBe(H3);
  });

  it('rows a client forged are skipped when the kernel principal is named; paths are normalised', () => {
    const forged = { ...written('a.ts', H1), principal: 'human:me' };
    expect(foldFileMarks([forged], { kernelPrincipal: 'kernel' })).toEqual([]);
    expect(foldFileMarks([{ ...written('a.ts', H1), principal: 'kernel' }], { kernelPrincipal: 'kernel' })).toHaveLength(1);
    expect(normRel('./src\\x/')).toBe('src/x');
    expect(normRel('.')).toBe('');
  });

  it('a C4 row with no repo is placed by its writer session, or skipped', () => {
    const c4: MarkLogRow = { kind: 'file.written', at: at(), payload: { hsid: HSID, path: 'a.ts', tool: 'Edit', postHash: H1, tainted: true } };
    expect(foldFileMarks([c4])).toEqual([]);
    expect(foldFileMarks([c4], { placeOf: (h) => (h === HSID ? { repo: REPO, root: ROOT } : null) })[0]).toMatchObject({ repo: REPO, root: ROOT });
  });

  it('Aegis 824 Q9: a row whose repo is not the writer\'s common-dir key is re-placed by hsid; memory rows and unplaced writers keep theirs', () => {
    const LEGACY = `sha256:${'c'.repeat(64)}`; // an older key form (the 8.2.3 bare-path or the root-set key)
    const placeOf = (h: string) => (h === HSID ? { repo: REPO, root: ROOT } : null);
    const legacy = written('src/a.ts', H1, true, { repo: LEGACY });
    expect(foldFileMarks([legacy], { placeOf })).toMatchObject([{ repo: REPO, root: ROOT, rel: 'src/a.ts' }]);
    // the re-placed mark is the same mark a current-form row extends (path-sticky), not a second one
    expect(foldFileMarks([legacy, written('src/a.ts', H2)], { placeOf })).toMatchObject([{ repo: REPO, hashes: [H1, H2] }]);
    // a legacy-keyed review of the same root and path still ends it
    expect(foldFileMarks([legacy, reviewed('src/a.ts', H1, LEGACY)], { placeOf })).toEqual([]);
    // a memory dir is its own repo, never re-placed
    expect(foldFileMarks([written('MEMORY.md', H1, true, { repo: `memory:${MEM}`, root: MEM })], { placeOf })).toMatchObject([{ repo: `memory:${MEM}` }]);
    // a writer with no place keeps the row's repo (nothing to re-place by)
    expect(foldFileMarks([legacy])).toMatchObject([{ repo: LEGACY }]);
    // the lookups see it under the common-dir key
    const fm = FileMarks.fromRows([legacy], { placeOf });
    expect(fm.liveFor(REPO).map((m) => m.rel)).toEqual(['src/a.ts']);
    expect(fm.liveFor(LEGACY)).toEqual([]);
  });

  it('the D5 rows are valid closed payloads (sweep tool, memory repo)', () => {
    const hsid = 'hsid:v1:01J0000000000000000000000A';
    expect(validateKindPayload('file.written', { ...(written('a.ts', H1, true, { tool: 'sweep' }).payload as object), hsid })).toEqual([]);
    expect(validateKindPayload('file.written', { ...(written('MEMORY.md', H1, true, { repo: `memory:${MEM}`, root: MEM }).payload as object), hsid })).toEqual([]);
    expect(validateKindPayload('file.mark.retired', retired('a.ts', H1, 'reverted').payload)).toEqual([]);
  });
});

describe('#file-marks: the lookups', () => {
  it('isLive by (root, path); liveFor by repo; anyLiveUnder by scope', () => {
    const f = FileMarks.fromRows([written('src/deep/a.ts', H1), written('docs/b.md', H2)]);
    expect(f.isLive(ROOT, 'src/deep/a.ts')).toBe(true);
    expect(f.isLive(ROOT, './src/deep/a.ts')).toBe(true);
    expect(f.isLive(ROOT, 'src/deep/other.ts')).toBe(false);
    expect(f.isLive(WT, 'src/deep/a.ts')).toBe(false);
    expect(f.liveFor(REPO).map((m) => m.rel).sort()).toEqual(['docs/b.md', 'src/deep/a.ts']);
    expect(f.liveFor(OTHER)).toEqual([]);
    expect(f.anyLiveUnder(ROOT, 'src')?.rel).toBe('src/deep/a.ts');
    expect(f.anyLiveUnder(ROOT, '.')).not.toBeNull();
    expect(f.anyLiveUnder(ROOT, 'sr')).toBeNull();
    expect(f.anyLiveUnder(ROOT, 'lib')).toBeNull();
    expect(f.repos()).toEqual([REPO]);
  });

  it('the hash index catches a copy anywhere in the repo, not in another repo', () => {
    const f = FileMarks.fromRows([written('src/a.ts', H1)]);
    expect(f.hashLive(REPO, H1)?.rel).toBe('src/a.ts');
    expect(f.hashLive(REPO, H2)).toBeNull();
    expect(f.hashLive(OTHER, H1)).toBeNull();
  });

  it('apply keeps the view current: a review drops the path and its hashes', () => {
    const f = FileMarks.fromRows([written('a.ts', H1)]);
    f.apply(written('b.ts', H2));
    expect(f.isLive(ROOT, 'b.ts')).toBe(true);
    f.apply(reviewed('a.ts', H1));
    expect(f.isLive(ROOT, 'a.ts')).toBe(false);
    expect(f.hashLive(REPO, H1)).toBeNull();
    f.apply({ kind: 'session.open', at: at(), payload: { path: 'b.ts', repo: REPO } });
    expect(f.isLive(ROOT, 'b.ts')).toBe(true);
  });

  it('retirement is checked lazily: reverted or deleted leaves the view and is reported once', () => {
    const gone = new Set<string>();
    const out: Retirement[] = [];
    const f = FileMarks.fromRows([written('a.ts', H1), written('b.ts', H2)], { retireCheck: (m) => (gone.has(m.rel) ? (m.rel === 'a.ts' ? 'reverted' : 'deleted') : null), onRetire: (r) => out.push(r) });
    expect(f.isLive(ROOT, 'a.ts')).toBe(true);
    gone.add('a.ts');
    expect(f.isLive(ROOT, 'a.ts')).toBe(false);
    expect(f.isLive(ROOT, 'a.ts')).toBe(false);
    gone.add('b.ts');
    // Aegis 8.2.4 H4: deleted retires the path, the hashes stay (hash-only) until reviewed
    expect(f.hashLive(REPO, H2)).toMatchObject({ rel: 'b.ts', deleted: true });
    expect(f.isLive(ROOT, 'b.ts')).toBe(false);
    expect(out).toEqual([{ repo: REPO, path: 'a.ts', postHash: H1, why: 'reverted' }, { repo: REPO, path: 'b.ts', postHash: H2, why: 'deleted' }]);
    expect(f.liveFor(REPO)).toEqual([]);
    expect(f.deletedFor(REPO).map((m) => m.rel)).toEqual(['b.ts']);
    expect(f.hashLive(REPO, H1)).toBeNull(); // reverted ends the mark
  });

  it('G-TNT-65 (Aegis 8.2.4 H4): a deleted mark is hash-only until reviewed, in the fold and from the log; a tainted write marks the path again', () => {
    const f = FileMarks.fromRows([written('a.ts', H1), retired('a.ts', H1, 'deleted')]);
    expect(f.isLive(ROOT, 'a.ts')).toBe(false);
    expect(f.hashLive(REPO, H1)).toMatchObject({ rel: 'a.ts', deleted: true });
    expect(f.repos()).toEqual([REPO]);
    f.apply(written('a.ts', H2));
    expect(f.isLive(ROOT, 'a.ts')).toBe(true);
    expect(f.hashLive(REPO, H1)?.deleted).toBeUndefined();
    f.apply(retired('a.ts', H2, 'deleted'));
    f.apply(reviewed('a.ts', H2));
    expect(f.hashLive(REPO, H1)).toBeNull();
    expect(f.deletedFor(REPO)).toEqual([]);
  });

  it('a content change is not a retirement (path-sticky): the hook only answers revert or delete', () => {
    const f = FileMarks.fromRows([written('a.ts', H1), written('a.ts', H2, false)], { retireCheck: () => null });
    expect(f.isLive(ROOT, 'a.ts')).toBe(true);
  });

  it('memory dirs are their own repo; locate finds the longest marked root', () => {
    const memRepo = `memory:${MEM}`;
    const inner = path.join(ROOT, 'packages', 'x');
    const f = FileMarks.fromRows([written('MEMORY.md', H1, true, { repo: memRepo, root: MEM }), written('a.ts', H2), written('b.ts', H3, true, { root: inner })]);
    expect(f.liveFor(memRepo).map((m) => m.rel)).toEqual(['MEMORY.md']);
    expect(f.isLive(MEM, 'MEMORY.md')).toBe(true);
    expect(f.locate(path.join(MEM, 'MEMORY.md'))).toEqual({ root: MEM, rel: 'MEMORY.md' });
    expect(f.locate(path.join(inner, 'b.ts'))).toEqual({ root: inner, rel: 'b.ts' });
    expect(f.locate(path.join(ROOT, 'src', 'a.ts'))).toEqual({ root: ROOT, rel: 'src/a.ts' });
    expect(f.locate(path.join(os.tmpdir(), 'elsewhere', 'a.ts'))).toBeNull();
    expect(f.locate(ROOT)).toBeNull();
  });
});

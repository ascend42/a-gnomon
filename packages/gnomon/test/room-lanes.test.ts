/**
 * #repo-room lanes (spec §3.10 "Reading HEAD", the HEAD and rate halves of G-ROOM-10): a FIFO or symlink at HEAD
 * neither blocks nor is read; oversize, non-regular and garbage content, and a branch git itself refuses, is refused; a
 * branch git accepts and the room cannot name is the fixed head `unnamed`, with none of its text; `room.lane` holds its rate under a HEAD rewritten 1,000 times, coalescing and `churning`.
 * The clock is injected; no watcher and no timer runs.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { validateKindPayload } from '@a-company/gnomon-contracts';
import {
  HEAD_MAX_BYTES,
  LANE_HOUR_MS,
  LANE_ROWS_PER_HOUR,
  LANE_ROW_MIN_GAP_MS,
  createLaneRate,
  gitWouldAcceptBranch,
  isCleanRoomText,
  laneBaseline,
  laneChurning,
  laneFlush,
  laneMoved,
  laneNextDeadline,
  laneRateObserve,
  parseHead,
  readHead,
  type RoomRowDraft,
} from '../src/kernel/room/index.js';

const K = 'p:test/kernel';
const REPO = `sha256:${'ab'.repeat(32)}`;
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-room-lanes-'));
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));
let n = 0;
const headWith = (content: string | Buffer): string => {
  const dir = fs.mkdtempSync(path.join(base, `h${n++}-`));
  const p = path.join(dir, 'HEAD');
  fs.writeFileSync(p, content);
  return p;
};
// FIFOs and symlinks are POSIX facts; on win32 those cases do not apply (the bound and the content rule still do)
const POSIX = path.sep === '/';
const HAVE_GIT = spawnSync('git', ['--version']).status === 0;

describe('reading HEAD', () => {
  it('accepts a plain branch ref and a 40 or 64 hex commit id, with at most one trailing newline', () => {
    expect(readHead(headWith('ref: refs/heads/main\n'))).toEqual({ ok: true, head: 'refs/heads/main', branch: 'main' });
    expect(readHead(headWith('ref: refs/heads/feat/room-1.x'))).toEqual({ ok: true, head: 'refs/heads/feat/room-1.x', branch: 'feat/room-1.x' });
    expect(readHead(headWith(`${'a1'.repeat(20)}\n`))).toEqual({ ok: true, head: 'a1'.repeat(20) });
    expect(readHead(headWith('0f'.repeat(32)))).toEqual({ ok: true, head: '0f'.repeat(32) });
    expect(readHead(headWith(`ref: refs/heads/${'b'.repeat(80)}\n`)).ok).toBe(true);
  });

  it('refuses garbage content, and never returns any of it', () => {
    const bad = [
      '',
      '\n',
      'main\n',
      'ref: refs/tags/v1\n',
      'ref: refs/remotes/origin/main\n',
      'ref:refs/heads/main\n',
      ' ref: refs/heads/main\n',
      'ref: refs/heads/main\n\n',
      'ref: refs/heads/main\nref: refs/heads/other\n',
      'ref: refs/heads/main\r\n',
      'ref: refs/heads/a..b\n',
      'ref: refs/heads/x y\n',
      'ref: refs/heads//lead\n',
      'ref: refs/heads/trail/\n',
      'ref: refs/heads/-rf\n',
      'ref: refs/heads/main.lock\n',
      // names git refuses: they never become `unnamed`
      'ref: refs/heads/\n',
      'ref: refs/heads/.invalid\n', // the stub HEAD of a reftable repository
      'ref: refs/heads/a/.b\n',
      'ref: refs/heads/a.lock/b\n',
      'ref: refs/heads/a//b\n',
      'ref: refs/heads/a.\n',
      'ref: refs/heads/@\n',
      'ref: refs/heads/a@{1}\n',
      ...[...'~^:?*[\\'].map((c) => `ref: refs/heads/a${c}b\n`),
      'ref: refs/heads/#1..2\n',
      'unnamed\n',
      `${'a'.repeat(39)}\n`,
      `${'a'.repeat(41)}\n`,
      `${'A'.repeat(40)}\n`,
      `${'g'.repeat(40)}\n`,
      `${'a'.repeat(40)} extra\n`,
    ];
    for (const b of bad) expect(readHead(headWith(b)), JSON.stringify(b)).toEqual({ ok: false, why: 'bad-content' });
  });

  it('a branch git accepts and the room cannot name is the fixed head `unnamed`, with no branch and none of its text', () => {
    const names = ['feature/#123', 'a@b', '@/x', 'a=b', 'wow!', '100%', 'a&b', "it's", '(x)', 'a,b', 'a;b', '<x>', '{x}', 'a|b', '"q"', '$HOME', '`x`', 'é', '日本', 'b'.repeat(81), 'x'.repeat(2000), '\u200b', '\u202eabc', '\u2066', '\u00a0', '\ufeff', '\ud800'];
    for (const b of names) {
      expect(gitWouldAcceptBranch(b), JSON.stringify(b)).toBe(true);
      expect(readHead(headWith(`ref: refs/heads/${b}\n`)), JSON.stringify(b)).toEqual({ ok: true, head: 'unnamed' });
    }
    // a real branch of that name is a branch like any other
    expect(parseHead('ref: refs/heads/unnamed\n')).toEqual({ ok: true, head: 'refs/heads/unnamed', branch: 'unnamed' });
  });

  it.skipIf(!HAVE_GIT)('gitWouldAcceptBranch agrees with git itself', () => {
    const names = ['main', 'feature/#1', 'a b', 'a..b', 'a.', '.a', 'a/.b', 'a.lock', 'a.lock/b', 'a.lockx', 'a//b', '/a', 'a/', '-a', 'a/-b', '@a', 'a@', 'a@{', 'a@{1}b', 'a{', '{@', 'a~b', 'a^b', 'a:b', 'a?b', 'a*b', 'a[b', 'a]b', 'a\\b', 'a\tb', 'a\u007fb', 'a.b', 'a/b.', 'é', '日本', '\u200b', "'", '"', '`', '$x', '(', ')', '<', '>', '|', '&', ';', ',', '%', '!', '=', '+', '_'];
    // ('@' alone is refused above; to git's own check it is short for HEAD)
    for (const b of names) expect([b, gitWouldAcceptBranch(b)]).toEqual([b, spawnSync('git', ['check-ref-format', '--branch', b], { cwd: base }).status === 0]);
  });

  it('a branch with a control character or a space is refused: git takes none', () => {
    for (const ch of ['\u0007', '\u001b[31m', '\u0000', '\u007f', ' ']) {
      const r = readHead(headWith(`ref: refs/heads/ma${ch}in\n`));
      expect(r, JSON.stringify(ch)).toEqual({ ok: false, why: 'bad-content' });
      expect(parseHead(`ref: refs/heads/ma${ch}in\n`).ok).toBe(false);
    }
    expect(readHead(headWith(Buffer.from([0x72, 0x65, 0x66, 0x3a, 0x20, 0xff, 0xfe, 0x0a]))).ok).toBe(false);
    expect(isCleanRoomText('feat/room', 80)).toBe(true);
    expect(isCleanRoomText('a‮b', 80)).toBe(false);
    expect(isCleanRoomText('x'.repeat(81), 80)).toBe(false);
    expect(isCleanRoomText('', 80)).toBe(false);
  });

  it('a file over 4096 bytes is refused, never read to its end; a missing file and a directory are refused', () => {
    expect(HEAD_MAX_BYTES).toBe(4096);
    expect(readHead(headWith(`${'a'.repeat(40)}\n${'x'.repeat(HEAD_MAX_BYTES)}`))).toEqual({ ok: false, why: 'unreadable' });
    expect(readHead(headWith('x'.repeat(HEAD_MAX_BYTES + 1)))).toEqual({ ok: false, why: 'unreadable' });
    // at the bound it is read (and then judged on its content)
    expect(readHead(headWith('x'.repeat(HEAD_MAX_BYTES)))).toEqual({ ok: false, why: 'bad-content' });
    expect(readHead(path.join(base, 'no-such', 'HEAD'))).toEqual({ ok: false, why: 'unreadable' });
    const dir = fs.mkdtempSync(path.join(base, 'dir-'));
    fs.mkdirSync(path.join(dir, 'HEAD'));
    expect(readHead(path.join(dir, 'HEAD'))).toEqual({ ok: false, why: 'unreadable' });
  });

  it.skipIf(!POSIX)('a FIFO at HEAD neither blocks nor is read', () => {
    const dir = fs.mkdtempSync(path.join(base, 'fifo-'));
    const p = path.join(dir, 'HEAD');
    execFileSync('mkfifo', [p]);
    const t0 = Date.now();
    for (let i = 0; i < 20; i++) expect(readHead(p)).toEqual({ ok: false, why: 'unreadable' });
    expect(Date.now() - t0).toBeLessThan(1000);
  }, 5_000);

  it.skipIf(!POSIX)('a symlink at HEAD is refused, whether it points at a good HEAD, at a device or at nothing', () => {
    const good = headWith('ref: refs/heads/main\n');
    for (const target of [good, '/dev/zero', path.join(base, 'nowhere')]) {
      const dir = fs.mkdtempSync(path.join(base, 'link-'));
      const p = path.join(dir, 'HEAD');
      fs.symlinkSync(target, p);
      expect(readHead(p), target).toEqual({ ok: false, why: 'unreadable' });
    }
  });
});

describe('the room.lane rate rule (clock injected)', () => {
  const lane = { kind: 'main' } as const;
  const ref = (i: number): string => `refs/heads/b${i}`;
  const check = (rows: RoomRowDraft[]): void => {
    for (const r of rows) expect(validateKindPayload(r.kind, r.payload), JSON.stringify(r.payload)).toEqual([]);
  };

  it('a HEAD rewritten 1,000 times: one row per 10 s, 60 per hour, then churning and nothing written', () => {
    const p = headWith('ref: refs/heads/b0\n');
    const s = createLaneRate();
    const t0 = Date.parse('2026-12-15T10:00:00.000Z');
    let now = t0;
    laneBaseline(s, REPO, lane, 'refs/heads/b0');
    const rows: Array<{ at: number; row: RoomRowDraft }> = [];
    let coalesced = 0;
    let churned = 0;
    for (let i = 1; i <= 1000; i++) {
      now += 1000;
      for (const row of laneFlush(s, now)) rows.push({ at: now, row });
      fs.writeFileSync(p, `ref: ${ref(i)}\n`);
      const m = laneMoved(s, { repoId: REPO, lane, read: readHead(p), now });
      if (m.row) rows.push({ at: now, row: m.row });
      if (m.why === 'coalesced') coalesced++;
      if (m.why === 'churning') churned++;
    }
    check(rows.map((r) => r.row));
    expect(rows.length).toBe(LANE_ROWS_PER_HOUR);
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i]!.at - rows[i - 1]!.at).toBeGreaterThanOrEqual(LANE_ROW_MIN_GAP_MS);
      // moves between two rows are coalesced: each row starts where the last one ended
      expect(rows[i]!.row.payload.from).toBe(rows[i - 1]!.row.payload.to);
    }
    expect(rows[0]!.row.payload).toEqual({ repoId: REPO, lane: { kind: 'main' }, from: ref(0), to: ref(1), branch: 'b1' });
    expect(coalesced).toBeGreaterThan(400);
    expect(churned).toBeGreaterThan(300);
    expect(laneChurning(s, REPO, lane)).toBe(true);
    expect(laneFlush(s, now)).toEqual([]);

    // the hour gets room again when its oldest row is an hour old: one row, from the last written head to the newest
    const due = laneNextDeadline(s, now);
    expect(due).toBe(rows[0]!.at + LANE_HOUR_MS);
    expect(laneFlush(s, due! - 1)).toEqual([]);
    const late = laneFlush(s, due!);
    check(late);
    expect(late.map((r) => r.payload)).toEqual([{ repoId: REPO, lane: { kind: 'main' }, from: rows[rows.length - 1]!.row.payload.to, to: ref(1000), branch: 'b1000' }]);
    expect(laneChurning(s, REPO, lane)).toBe(false);
    expect(laneNextDeadline(s, due!)).toBeNull();
  });

  it('1,000 moves in one instant write one row; the newest head follows 10 s later, and a move back writes nothing', () => {
    const s = createLaneRate();
    let now = 5_000_000;
    laneBaseline(s, REPO, lane, ref(0));
    const rows: RoomRowDraft[] = [];
    for (let i = 1; i <= 1000; i++) {
      const m = laneMoved(s, { repoId: REPO, lane, read: { ok: true, head: ref(i), branch: `b${i}` }, now });
      if (m.row) rows.push(m.row);
    }
    expect(rows.length).toBe(1);
    expect(laneNextDeadline(s, now)).toBe(now + LANE_ROW_MIN_GAP_MS);
    expect(laneFlush(s, now + LANE_ROW_MIN_GAP_MS - 1)).toEqual([]);
    now += LANE_ROW_MIN_GAP_MS;
    expect(laneFlush(s, now).map((r) => r.payload)).toEqual([{ repoId: REPO, lane: { kind: 'main' }, from: ref(1), to: ref(1000), branch: 'b1000' }]);
    // a move away and back inside the window: nothing waits
    expect(laneMoved(s, { repoId: REPO, lane, read: { ok: true, head: ref(7), branch: 'b7' }, now: now + 1 }).why).toBe('coalesced');
    expect(laneMoved(s, { repoId: REPO, lane, read: { ok: true, head: ref(1000), branch: 'b1000' }, now: now + 2 }).why).toBe('same');
    expect(laneNextDeadline(s, now + 2)).toBeNull();
    expect(laneFlush(s, now + LANE_HOUR_MS)).toEqual([]);
  });

  it('a refused HEAD changes nothing; a lane with no known head takes the first good one as its baseline; a detached row has no branch', () => {
    const s = createLaneRate();
    const wt = { kind: 'wt', name: 'side' } as const;
    expect(laneMoved(s, { repoId: REPO, lane: wt, read: { ok: false, why: 'bad-content' }, now: 1 })).toEqual({ row: null, why: 'refused', churning: false, dueAt: null });
    expect(laneMoved(s, { repoId: REPO, lane: wt, read: { ok: true, head: ref(1), branch: 'b1' }, now: 2 }).why).toBe('baseline');
    const sha = 'c'.repeat(40);
    const m = laneMoved(s, { repoId: REPO, lane: wt, read: { ok: true, head: sha }, now: 3 });
    expect(m.row?.payload).toEqual({ repoId: REPO, lane: { kind: 'wt', name: 'side' }, from: ref(1), to: sha });
    check([m.row!]);
    // lanes are counted apart for the gap, together for the hour
    expect(laneMoved(s, { repoId: REPO, lane, read: { ok: true, head: ref(1), branch: 'b1' }, now: 4 }).why).toBe('baseline');
    expect(laneMoved(s, { repoId: REPO, lane, read: { ok: true, head: ref(2), branch: 'b2' }, now: 5 }).why).toBe('written');
  });

  it('onto a branch the room cannot name and back: a row each way, from the join\'s baseline too; between two such branches nothing', () => {
    const s = createLaneRate();
    const at = (name: string, now: number) => laneMoved(s, { repoId: REPO, lane, read: parseHead(`ref: refs/heads/${name}`), now });
    laneBaseline(s, REPO, lane, 'refs/heads/main');
    const out = at('feature/#1', 1_000_000);
    expect(out.row?.payload).toEqual({ repoId: REPO, lane: { kind: 'main' }, from: 'refs/heads/main', to: 'unnamed' });
    expect(at('feature/#2', 1_020_000)).toEqual({ row: null, why: 'same', churning: false, dueAt: null });
    const back = at('main', 1_040_000);
    expect(back.row?.payload).toEqual({ repoId: REPO, lane: { kind: 'main' }, from: 'unnamed', to: 'refs/heads/main', branch: 'main' });
    check([out.row!, back.row!]);
    // a lane whose first known head has no name: leaving it is a row
    const j = createLaneRate();
    const read = parseHead('ref: refs/heads/feature/#1');
    laneBaseline(j, REPO, lane, read.ok ? read.head : null);
    expect(laneMoved(j, { repoId: REPO, lane, read: parseHead('ref: refs/heads/main'), now: 5 }).row?.payload).toMatchObject({ from: 'unnamed', to: 'refs/heads/main' });
  });

  it('the caps hold across a restart: a state seeded from the log rows is churning at once', () => {
    const live = createLaneRate();
    laneBaseline(live, REPO, lane, ref(0));
    const t0 = Date.parse('2026-12-15T10:00:00.000Z');
    const log: Array<{ kind: string; principal: string; at: string; payload: Record<string, unknown> }> = [];
    for (let i = 1; i <= LANE_ROWS_PER_HOUR; i++) {
      const now = t0 + i * LANE_ROW_MIN_GAP_MS;
      const m = laneMoved(live, { repoId: REPO, lane, read: { ok: true, head: ref(i), branch: `b${i}` }, now });
      expect(m.why).toBe('written');
      const row = { kind: 'room.lane', principal: K, at: new Date(now).toISOString(), payload: m.row!.payload };
      log.push(row);
      laneRateObserve(live, row, K); // the state's own row, observed after the commit: not counted twice
    }
    const end = t0 + (LANE_ROWS_PER_HOUR + 1) * LANE_ROW_MIN_GAP_MS;
    expect(laneMoved(live, { repoId: REPO, lane, read: { ok: true, head: ref(99), branch: 'b99' }, now: end }).why).toBe('churning');

    const booted = createLaneRate();
    for (const row of log) laneRateObserve(booted, row, K);
    laneRateObserve(booted, { ...log[0]!, principal: 'p:test/someone' }, K);
    laneRateObserve(booted, { kind: 'room.lane', principal: K, at: new Date(end).toISOString(), payload: { repoId: REPO, lane, from: 'nope', to: ref(3) } }, K);
    const m = laneMoved(booted, { repoId: REPO, lane, read: { ok: true, head: ref(99), branch: 'b99' }, now: end });
    expect(m.why).toBe('churning');
    expect(m.row).toBeNull();
    expect(m.dueAt).toBe(t0 + LANE_ROW_MIN_GAP_MS + LANE_HOUR_MS);
    const late = laneFlush(booted, m.dueAt!);
    expect(late.map((r) => r.payload)).toEqual([{ repoId: REPO, lane: { kind: 'main' }, from: ref(LANE_ROWS_PER_HOUR), to: ref(99), branch: 'b99' }]);
  });
});

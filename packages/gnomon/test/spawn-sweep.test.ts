/**
 * #net-guard sweep attribution (8.2.4 D4 chunk D2 for D3; arky-d4-plan §2c step 4, Addendum 2, the INCIDENT RULE).
 * Pure: the process table is a fixture. A pid is a candidate only with BOTH kernel-spawn ancestry (ppid chain with
 * monotone start times from the recorded claude pid, or the recorded pgid started after the spawn) AND marker-denied +
 * control-allowed. Everything else is never returned; marker matches without ancestry are only counted.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { attributeSweep, parseSweepRows, sweepCandidates, type ProcRow, type SpawnRecord } from '../src/platform/darwin/spawn-sweep.js';

const T = 1_765_000_000_000; // ms
const us = (ms: number): number => ms * 1000;
const spawn: SpawnRecord = { claudePid: 500, pgid: 500, startedAtMs: T, markerPath: '/m', controlPath: '/c' };
const row = (pid: number, ppid: number, pgid: number, atMs: number, marker = 1, control = 0): ProcRow => ({ pid, ppid, pgid, startUs: us(atMs), marker, control });

let dir = '';
afterEach(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  dir = '';
});

describe('#net-guard sweepCandidates attribution', () => {
  it('claude, its descendants and its group (marker-denied, control-allowed) are candidates', () => {
    const rows = [row(1, 0, 1, T - 1e9, 0, 0), row(500, 300, 500, T + 50), row(501, 500, 500, T + 1000), row(502, 501, 777, T + 2000), row(503, 1, 500, T + 3000)];
    expect(attributeSweep(spawn, rows, 99).candidates.sort()).toEqual([500, 501, 502, 503]);
  });

  it('INCIDENT: an app-sandboxed process (marker AND control denied) is never a candidate, even in the tree', () => {
    const rows = [row(500, 300, 500, T + 50), row(600, 500, 500, T + 100, 1, 1), row(601, 1, 601, T + 100, 1, 1)];
    const a = attributeSweep(spawn, rows, 99);
    expect(a.candidates).toEqual([500]);
    expect(a.unattributed).toBe(0);
  });

  it('a marker match with no ancestry (an orphan that left the tree and the group) is counted, never returned', () => {
    const rows = [row(500, 300, 500, T + 50), row(700, 1, 700, T + 5000)];
    expect(attributeSweep(spawn, rows, 99, us(T + 10_000))).toMatchObject({ candidates: [500], unattributed: 1 });
  });

  it('a reused claude pid (start time far from the spawn) roots nothing; a reused ancestor breaks the chain', () => {
    const reused = [row(500, 300, 500, T + 60_000), row(501, 500, 501, T + 61_000)];
    expect(attributeSweep(spawn, reused, 99)).toMatchObject({ candidates: [], unattributed: 2 });
    // 510 claims parent 501, but 501 started AFTER 510: 501 is a reused pid, so 510 is not attributable through it
    const chain = [row(500, 300, 500, T + 50), row(501, 500, 501, T + 9000), row(510, 501, 510, T + 4000)];
    expect(attributeSweep(spawn, chain, 99)).toMatchObject({ candidates: [500, 501], unattributed: 1 });
    // the group needs a start after the spawn
    expect(attributeSweep(spawn, [row(800, 1, 500, T - 10_000)], 99)).toMatchObject({ candidates: [], unattributed: 1 });
  });

  it('never the caller, never pid 1, never a not-denied or errored check', () => {
    const rows = [row(500, 300, 500, T + 50), row(99, 500, 500, T + 60), row(1, 0, 1, T), row(520, 500, 500, T + 70, 0, 0), row(521, 500, 500, T + 70, -1, 0)];
    expect(attributeSweep(spawn, rows, 99).candidates).toEqual([500]);
  });

  it('parses the helper rows; sweepCandidates fails closed without its files or a source', async () => {
    expect(parseSweepRows('500 300 500 1765000000050000 1 0\nbad\n12 1 12 5 -1 0\n')).toEqual([
      { pid: 500, ppid: 300, pgid: 500, startUs: 1765000000050000, marker: 1, control: 0 },
      { pid: 12, ppid: 1, pgid: 12, startUs: 5, marker: -1, control: 0 },
    ]);
    expect((await sweepCandidates(spawn)).ok).toBe(false); // missing files: sandbox_check answers 1 for a missing path
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-sweep-'));
    const m = path.join(dir, 'marker');
    const c = path.join(dir, 'control');
    fs.writeFileSync(m, '');
    fs.writeFileSync(c, '');
    const rec = { ...spawn, markerPath: m, controlPath: c };
    expect((await sweepCandidates(rec)).ok).toBe(false); // no source
    expect((await sweepCandidates({ ...rec, controlPath: m }, { source: async () => [] })).ok).toBe(false);
    expect((await sweepCandidates(rec, { source: async () => Promise.reject(new Error('x')) })).ok).toBe(false);
    const r = await sweepCandidates(rec, { source: async () => [row(500, 300, 500, T + 50), row(9, 1, 9, T, 1, 1)] });
    expect(r).toMatchObject({ ok: true, candidates: [500], unattributed: 0, scanned: 2 });
  });
});

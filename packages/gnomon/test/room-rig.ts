/**
 * Test rig for the #repo-room engine tests: a RoomEngine on an injected clock, and a `commit` that plays the wiring
 * (slice 10): every returned row is checked against the contract, stamped as the kernel's and fed back through
 * `observe`. The rows are kept as the "log", so a test can replay them.
 */
import { expect } from 'vitest';
import { monotonicUlidFactory, validateKindPayload } from '@a-company/gnomon-contracts';
import { RoomEngine, type Outcome, type RoomRow, type RoomRowDraft } from '../src/kernel/room/index.js';

export const K = 'p:test/kernel';
export const REPO = `sha256:${'ab'.repeat(32)}`;
export const REPO2 = `sha256:${'cd'.repeat(32)}`;
export const MAIN = { kind: 'main' } as const;
export const SIDE = { kind: 'wt', name: 'side' } as const;
export const T0 = Date.parse('2026-12-15T10:00:00.000Z');
export const MIN = 60_000;

export interface Rig {
  engine: RoomEngine;
  log: RoomRow[];
  tainted: Set<string>;
  footprints: Map<string, Set<string>>;
  now(): number;
  advance(ms: number): void;
  /** append the rows as the kernel and observe them; returns the committed rows */
  commit(rows: RoomRowDraft[]): RoomRow[];
  /** run an operation and commit its rows; returns the answer and the drafts */
  run<A>(out: Outcome<A>): { answer: A; rows: RoomRowDraft[] };
  hsid(): string;
  join(lane?: { kind: 'main' } | { kind: 'wt'; name: string }, repoId?: string, view?: 'full' | 'lane-state' | 'lane-leases'): string;
}

export function makeRig(o: { platform?: string } = {}): Rig {
  let t = T0;
  let seq = 0;
  const ulid = monotonicUlidFactory({ clock: () => t });
  const log: RoomRow[] = [];
  const tainted = new Set<string>();
  const footprints = new Map<string, Set<string>>();
  const engine = new RoomEngine({
    kernelPrincipal: K,
    now: () => t,
    platform: o.platform ?? 'linux',
    mintLeaseId: () => `lease:${ulid()}`,
    tainted: (h) => tainted.has(h),
    footprintHas: (h, p) => footprints.get(h)?.has(p) ?? false,
  });
  const rig: Rig = {
    engine,
    log,
    tainted,
    footprints,
    now: () => t,
    advance: (ms) => {
      t += ms;
    },
    commit(rows) {
      const out: RoomRow[] = [];
      for (const r of rows) {
        expect(validateKindPayload(r.kind, r.payload), `${r.kind} ${JSON.stringify(r.payload)}`).toEqual([]);
        const row: RoomRow = { kind: r.kind, principal: K, at: new Date(t).toISOString(), seq: ++seq, payload: structuredClone(r.payload) };
        log.push(row);
        expect(engine.observe(row), `${r.kind} was not folded: ${JSON.stringify(r.payload)}`).toBe(true);
        out.push(row);
      }
      return out;
    },
    run(out) {
      rig.commit(out.rows);
      return { answer: out.answer, rows: out.rows };
    },
    hsid: () => `hsid:v1:${ulid()}`,
    join(lane = MAIN, repoId = REPO, view = 'full') {
      const hsid = rig.hsid();
      const r = rig.run(engine.join({ hsid, repoId, lane, view }));
      expect(r.answer).toEqual({ joined: true });
      return hsid;
    },
  };
  return rig;
}

export const kinds = (rows: Array<{ kind: string }>): string[] => rows.map((r) => r.kind);

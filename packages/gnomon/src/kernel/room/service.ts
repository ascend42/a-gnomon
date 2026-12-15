/**
 * @symbol #repo-room
 *
 * #repo-room service (spec §3.10; 8.3:linked-sessions slice 10): the one owner of the room's state in a running
 * kernel. It holds the RoomEngine (the fold and the live inputs), the Footprints and the lane rate state, and it is
 * the only thing that appends a `room.*` or `lease.*` row.
 *
 * ONE QUEUE. Every operation (a join, a leave, the boot sweep, a tool call, the timer's expiry) runs on one
 * kernel-wide promise chain, one at a time. It is not per room: a join can move a session from one room to another.
 * ORDER PER OPERATION. Refresh the live inputs of the caller's room, call the engine, `await` the append of each
 * returned row in order, then answer. The engine never appends and this file never changes the fold directly: the
 * state changes ONLY in `observe`, which the daemon registers as a `log.onCommit` listener. KernelLog calls its commit
 * listeners synchronously inside the append, before the append's promise resolves (log/kernel-log.ts `#notifyCommit`;
 * asserted in test/room-service.test.ts), so when an `await append` returns, the row is in the fold.
 * AN APPEND THAT FAILS answers `engine`. The rows before it are committed and folded; a lease this operation had
 * already taken is released by an operation queued right behind it, so no half-taken lease stays.
 *
 * LIVE INPUTS ARE PULLED. `live(hsid)` is one read-only getter of the supervisor: is a turn running, how many of the
 * session's cards wait on the human, is it tainted. It is read at the start of each operation for every holder of
 * the caller's room. An hsid the supervisor does not know reads as TAINTED (the narrower grant) and idle. Turn
 * activity and footprints come from the commit listener: a kernel `turn.*`, `approval.auto` or `file.written` row of
 * a participant is activity, and the last two feed its footprint.
 *
 * WHAT IS KEPT IN MEMORY ONLY (one kernel lifetime): the live inputs, the footprints, the hold-back marks, the
 * notices and the texts of statuses and notes. The kernel has no blob store, so a status or note text is held here by
 * its hash; when it is not held (after a restart), the status or note is shown by hash and byte count.
 *
 * THE TIMER. After each folded room row, one unref'd timer is armed for the earlier of the engine's next lease
 * deadline and the lane rate's next flush. It never holds the daemon open. `close()` clears it.
 *
 * Membership (the supervisor calls these, one call per event): `joined`, `left`, `resumeRefused`; the daemon calls
 * `sweep` once at boot. None of them throws or rejects.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { HSID_PATTERN, ROOM_CAPS, isPlainObject, type LeaseMode, type LeaseScope, type LeaseState, type LeaseTarget, type RoomLane, type RoomParticipantState, type RoomView } from '@a-company/gnomon-contracts';
import { ROOM_FOLD_KINDS, leaseById, roomOfSession, type FoldRoom, type RoomRow } from './fold.js';
import { FOOTPRINT_KINDS, Footprints, type Footprint, type FootprintRoot } from './footprint.js';
import { roomPlaceOf, type RoomPlace } from './identity.js';
import { createLaneRate, laneBaseline, laneFlush, laneForget, laneNextDeadline, laneRateObserve, type LaneRateState, type RoomRowDraft } from './lanes.js';
import { RoomEngine, leaseStale, type TakeAnswer } from './leases.js';
import type { NoRoomWhy, RoomNotice } from './lines.js';

/** What the supervisor knows of a live session that no row carries. */
export interface RoomLive {
  /** a turn permit is outstanding */
  working: boolean;
  /** the session's cards waiting on the human */
  pendingCards: number;
  tainted: boolean;
}

/** A committed log row as the commit listener gets it. */
export interface RoomCommit extends RoomRow {
  session?: string | null;
}

export interface RoomServiceOptions {
  kernelPrincipal: string;
  /** append one kernel row; resolves after the log's commit listeners ran */
  append: (kind: string, payload: Record<string, unknown>, ids: { session?: string }) => Promise<unknown>;
  /** the supervisor's read-only getter; null: it does not know the hsid */
  live?: (hsid: string) => RoomLive | null;
  /** kernel clock (ms); default Date.now */
  now?: () => number;
  platform?: string;
  mintLeaseId?: () => string;
  /** where a session stands (default identity.ts `roomPlaceOf`) */
  placeOf?: (roots: readonly string[], laneRoot: string) => RoomPlace | null;
}

/** One session becoming live (the supervisor's join call). */
export interface RoomJoin {
  hsid: string;
  /** the session's roots: its cwd, and its worktree when it has one */
  roots: readonly string[];
  /** the folder it works in: the worktree when it has one, else the cwd */
  laneRoot: string;
  /** the roots its file tools are judged against (supervisor `#editRoots`) */
  editRoots: readonly string[];
  /** a loop-origin session: its roster entry is lane and state only */
  loop: boolean;
  /** a resume after a drain: its kept leases are its own again */
  resumed: boolean;
}

export interface RoomSnapshotParticipant {
  hsid: string;
  lane: RoomLane;
  view: RoomView;
  branch?: string;
  state: RoomParticipantState;
  lastActiveAt: string;
  footprint: Footprint;
  leases: string[];
  status?: { hash: string; bytes: number; tainted: boolean; at: string; text?: string };
}
export interface RoomSnapshotLease {
  leaseId: string;
  gen: number;
  holder: string;
  lane: RoomLane;
  target: LeaseTarget;
  scope: LeaseScope;
  mode: LeaseMode;
  state: LeaseState;
  stale: boolean;
  expiresAt: string;
  note?: { hash: string; text?: string };
}
/** The caller's room as the kernel holds it, texts included; verbs.ts applies each participant's view and the fence. */
export interface RoomSnapshot {
  repoId: string;
  you: { hsid: string; lane: RoomLane };
  participants: RoomSnapshotParticipant[];
  leases: RoomSnapshotLease[];
  notices: RoomNotice[];
}

export type RoomAnswer<T> = ({ ok: true } & T) | { ok: false; why: 'no-room'; reason: NoRoomWhy } | { ok: false; why: 'engine' };

/** An append failed: the rows before it are committed. */
class AppendFailed extends Error {
  constructor(readonly committed: RoomRowDraft[]) {
    super('#repo-room: a row could not be appended');
  }
}

const sha = (text: string): string => `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;
const realOr = (p: string): string | null => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
};
/** Session texts kept (statuses and notes); a session holds one status and at most 32 notes. */
const TEXT_SESSIONS_MAX = 1024;
/** How long the timer waits before trying again after an expiry whose append failed. */
const TIMER_RETRY_MS = 5_000;
const TIMER_MAX_MS = 2 ** 31 - 1;

export class RoomService {
  readonly engine: RoomEngine;
  readonly footprints: Footprints;
  readonly #o: RoomServiceOptions;
  readonly #rate: LaneRateState = createLaneRate();
  #chain: Promise<void> = Promise.resolve();
  #timer: NodeJS.Timeout | null = null;
  #retryAt = 0;
  #closed = false;
  /** hsid → why it has no room (a session that asked to join and could not) */
  readonly #noRoom = new Map<string, NoRoomWhy>();
  /** hsid → the footprint roots its next `room.joined` row starts tracking under */
  readonly #joining = new Map<string, FootprintRoot[]>();
  /** repoId → its newest notices, oldest first */
  readonly #notices = new Map<string, RoomNotice[]>();
  /** hsid → text hash → the text a session wrote (a status or a note) and whether its writer was tainted then */
  readonly #texts = new Map<string, Map<string, { text: string; tainted: boolean }>>();

  constructor(o: RoomServiceOptions) {
    this.#o = o;
    this.footprints = new Footprints({ kernelPrincipal: o.kernelPrincipal, ...(o.platform !== undefined ? { platform: o.platform } : {}) });
    this.engine = new RoomEngine({
      kernelPrincipal: o.kernelPrincipal,
      now: () => this.#now(),
      ...(o.platform !== undefined ? { platform: o.platform } : {}),
      ...(o.mintLeaseId ? { mintLeaseId: o.mintLeaseId } : {}),
      footprintHas: (hsid, rel) => this.footprints.has(hsid, rel),
      tainted: (hsid) => this.#tainted(hsid),
    });
  }

  #now(): number {
    return (this.#o.now ?? Date.now)();
  }
  #liveOf(hsid: string): RoomLive | null {
    try {
      return this.#o.live?.(hsid) ?? null;
    } catch {
      return null;
    }
  }
  /** An hsid the supervisor does not know is tainted: advisory is the narrower grant. */
  #tainted(hsid: string): boolean {
    const l = this.#liveOf(hsid);
    return l === null ? true : l.tainted !== false;
  }
  /** Pull the live inputs of every holder of a room into the engine. */
  #refresh(room: FoldRoom | undefined): void {
    if (!room) return;
    for (const hsid of [...room.participants.keys(), ...room.away.keys()]) {
      const l = this.#liveOf(hsid);
      this.engine.setWorking(hsid, l?.working === true);
      this.engine.setPendingCards(hsid, l && Number.isFinite(l.pendingCards) ? l.pendingCards : 0);
    }
  }

  /* ── the queue ──────────────────────────────────────────────────────────────────────────────────────────────── */

  #enqueue<T>(f: () => Promise<T>): Promise<T> {
    const run = this.#chain.then(f);
    this.#chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
  /** Append the rows in order; each is folded by `observe` (the commit listener) before its append returns. */
  async #commit(rows: readonly RoomRowDraft[]): Promise<void> {
    const done: RoomRowDraft[] = [];
    for (const r of rows) {
      try {
        await this.#o.append(r.kind, r.payload, r.session !== undefined ? { session: r.session } : {});
      } catch {
        throw new AppendFailed(done);
      }
      done.push(r);
    }
  }
  /** The operations queued so far have settled (tests, and `close`). */
  idle(): Promise<void> {
    return this.#chain;
  }

  /* ── the log ────────────────────────────────────────────────────────────────────────────────────────────────── */

  /** Boot: fold the room rows read from the log, in seq order. */
  seed(rows: Iterable<RoomCommit>): void {
    for (const r of rows) this.#fold(r);
    this.#arm();
  }

  /** The commit listener: every committed row. Never throws, never appends. */
  observe(e: RoomCommit): void {
    try {
      if (ROOM_FOLD_KINDS.includes(e.kind)) {
        if (this.#fold(e)) this.#arm();
        return;
      }
      if (e.principal !== this.#o.kernelPrincipal) return;
      const footprint = FOOTPRINT_KINDS.includes(e.kind);
      if (!footprint && !e.kind.startsWith('turn.')) return;
      const hsid = isPlainObject(e.payload) && typeof e.payload.hsid === 'string' ? e.payload.hsid : typeof e.session === 'string' ? e.session : null;
      if (hsid === null || !roomOfSession(this.engine.state, hsid)) return;
      this.engine.noteActivity(hsid, this.#now());
      if (footprint) this.footprints.observe(e);
    } catch {
      /* a row this listener cannot read changes nothing */
    }
  }

  /** One room row into the fold, the lane rate, the notices and the per-session memory. Returns whether it counted. */
  #fold(e: RoomCommit): boolean {
    const p = isPlainObject(e.payload) ? e.payload : {};
    // a lease's holder and target are read BEFORE the row that removes it is folded
    const lease = typeof p.leaseId === 'string' && e.kind !== 'lease.taken' ? leaseById(this.engine.state, p.leaseId) : undefined;
    const before = lease ? { hsid: lease.holder, target: { ...lease.target }, repoId: lease.repoId } : null;
    if (!this.engine.observe(e)) return false;
    laneRateObserve(this.#rate, e, this.#o.kernelPrincipal);
    const repoId = typeof p.repoId === 'string' ? p.repoId : before?.repoId;
    const hsid = typeof p.hsid === 'string' ? p.hsid : undefined;
    const note = (n: RoomNotice): void => {
      if (repoId === undefined) return;
      const list = this.#notices.get(repoId) ?? [];
      list.push(n);
      while (list.length > ROOM_CAPS.notices) list.shift();
      this.#notices.set(repoId, list);
    };
    switch (e.kind) {
      case 'room.joined':
        if (hsid !== undefined) {
          const roots = this.#joining.get(hsid);
          this.#joining.delete(hsid);
          if (roots) this.footprints.track(hsid, roots);
          this.#noRoom.delete(hsid);
        }
        break;
      case 'room.left':
        // a drained session comes back as itself: its memory is kept until it joins again or its resume is refused
        if (hsid !== undefined && p.reason !== 'drained') this.#forget(hsid);
        break;
      case 'lease.taken':
        note({ kind: 'taken', at: e.at, hsid: p.holder as string, target: p.target as LeaseTarget, mode: p.mode as LeaseMode, state: p.state as LeaseState });
        break;
      case 'lease.released':
        if (before) note({ kind: 'released', at: e.at, hsid: before.hsid, target: before.target, reason: p.reason as 'released' });
        break;
      case 'lease.enforced':
        if (before) note({ kind: 'enforced', at: e.at, hsid: before.hsid, target: before.target });
        break;
      case 'lease.refused':
        note({ kind: 'refused', at: e.at, hsid: p.holder as string, target: p.target as LeaseTarget, why: p.why as 'conflict' });
        break;
      case 'room.lane':
        note({ kind: 'lane', at: e.at, lane: p.lane as RoomLane, ...(typeof p.branch === 'string' ? { branch: p.branch } : {}) });
        break;
      case 'room.overlap':
        note({ kind: 'overlap', at: e.at, hsid: p.hsid as string, other: p.other as string, path: p.path as string });
        break;
      default:
        break;
    }
    // the room emptied: what was held for it goes
    if (repoId !== undefined && !this.engine.state.rooms.has(repoId)) {
      this.#notices.delete(repoId);
      laneForget(this.#rate, repoId);
    }
    return true;
  }

  #forget(hsid: string): void {
    this.footprints.forget(hsid);
    this.engine.forget(hsid);
    this.#texts.delete(hsid);
  }
  #keepText(hsid: string, hash: string, text: string, tainted: boolean): void {
    let m = this.#texts.get(hsid);
    if (!m) {
      while (this.#texts.size >= TEXT_SESSIONS_MAX) this.#texts.delete(this.#texts.keys().next().value as string);
      m = new Map();
      this.#texts.set(hsid, m);
    }
    m.set(hash, { text, tainted });
    while (m.size > ROOM_CAPS.leasesPerParticipant + 1) m.delete(m.keys().next().value as string);
  }

  /* ── the timer ──────────────────────────────────────────────────────────────────────────────────────────────── */

  #arm(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    if (this.#closed) return;
    const now = this.#now();
    const a = this.engine.nextDeadline(now);
    const b = laneNextDeadline(this.#rate, now);
    const next = a === null ? b : b === null ? a : Math.min(a, b);
    if (next === null) return;
    const wait = Math.min(TIMER_MAX_MS, Math.max(0, Math.max(next, this.#retryAt) - now));
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.tick();
    }, wait);
    this.#timer.unref();
  }
  /** Is the timer armed? */
  get armed(): boolean {
    return this.#timer !== null;
  }
  /** Does the armed timer keep the process alive? Always false: it is unref'd when it is armed. */
  get holdsLoop(): boolean {
    return this.#timer?.hasRef() === true;
  }

  /** The timer's work: release every lease that is due, and write the lane moves whose wait is over. */
  tick(): Promise<void> {
    return this.#enqueue(async () => {
      if (this.#closed) return;
      const now = this.#now();
      try {
        await this.#commit([...this.engine.expire(now), ...laneFlush(this.#rate, now)]);
        this.#retryAt = 0;
      } catch {
        this.#retryAt = now + TIMER_RETRY_MS;
      }
      this.#arm();
    }).catch(() => undefined);
  }

  /** Daemon shutdown: no timer stays, and the queued operations have settled. */
  async close(): Promise<void> {
    this.#closed = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    await this.#chain;
  }

  /* ── membership ─────────────────────────────────────────────────────────────────────────────────────────────── */

  /** Would a session with these roots have a room? A pure read of the file system (the host line asks at spawn). */
  hasRoomAt(roots: readonly string[], laneRoot: string): boolean {
    return this.#place(roots, laneRoot) !== null;
  }
  #place(roots: readonly string[], laneRoot: string): RoomPlace | null {
    try {
      return (this.#o.placeOf ?? roomPlaceOf)(roots, laneRoot);
    } catch {
      return null;
    }
  }
  /** Each edit root that lies in the lane's checkout, in both its written and its real form, with where it sits under the top. */
  #footRoots(place: RoomPlace, editRoots: readonly string[]): FootprintRoot[] {
    const out: FootprintRoot[] = [];
    for (const r of editRoots) {
      const real = realOr(r);
      if (real === null) continue;
      const rel = path.relative(place.top, real);
      if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
      const prefix = rel.split(path.sep).join('/');
      for (const root of new Set([real, path.resolve(r)])) if (!out.some((x) => x.root === root)) out.push({ root, prefix });
    }
    return out;
  }

  /** The session is live: it joins the room of its roots. Roots with no verified git common dir: no room, no row. */
  joined(m: RoomJoin): Promise<void> {
    return this.#enqueue(async () => {
      if (this.#closed || !HSID_PATTERN.test(m.hsid)) return;
      const place = this.#place(m.roots, m.laneRoot);
      if (place === null) {
        this.#noRoom.set(m.hsid, 'no-repo');
        // a session that came back with no room keeps nothing in the one it had
        await this.#commit(this.engine.leave(m.hsid, 'exited').rows);
        return;
      }
      this.#refresh(this.engine.state.rooms.get(place.repoId));
      const out = this.engine.join({ hsid: m.hsid, repoId: place.repoId, lane: place.lane, ...(place.branch !== undefined ? { branch: place.branch } : {}), view: m.loop ? 'lane-state' : 'full', ...(m.resumed ? { resumed: true } : {}) });
      if (!out.answer.joined) {
        this.#noRoom.set(m.hsid, out.answer.refused === 'room-full' ? 'room-full' : 'no-repo');
        return;
      }
      this.#joining.set(m.hsid, this.#footRoots(place, m.editRoots));
      laneBaseline(this.#rate, place.repoId, place.lane, place.head);
      try {
        await this.#commit(out.rows);
      } finally {
        this.#joining.delete(m.hsid);
      }
    }).catch(() => undefined);
  }

  /** The session's process ended. `drained` keeps its leases; `exited` releases them. */
  left(hsid: string, reason: 'exited' | 'drained'): Promise<void> {
    return this.#enqueue(async () => {
      this.#noRoom.delete(hsid);
      await this.#commit(this.engine.leave(hsid, reason).rows);
    }).catch(() => undefined);
  }

  /** A drained session's resume was refused: the leases it kept are released. */
  resumeRefused(hsid: string): Promise<void> {
    return this.#enqueue(async () => {
      await this.#commit(this.engine.leave(hsid, 'refused').rows);
      this.#forget(hsid);
    }).catch(() => undefined);
  }

  /** Boot: every participant and drained holder this kernel is not about to resume leaves `orphaned`. */
  sweep(keep: ReadonlySet<string>): Promise<void> {
    return this.#enqueue(async () => {
      await this.#commit(this.engine.orphanSweep(keep));
    }).catch(() => undefined);
  }

  /** Is the session a participant of a room now? */
  hasRoom(hsid: string): boolean {
    return roomOfSession(this.engine.state, hsid) !== undefined;
  }

  /* ── the four tools (verbs.ts checks the input, applies the caps and writes the fence) ──────────────────────── */

  #noRoomAnswer(hsid: string): { ok: false; why: 'no-room'; reason: NoRoomWhy } {
    return { ok: false, why: 'no-room', reason: this.#noRoom.get(hsid) ?? 'no-repo' };
  }

  /** gnomon_room: the caller's own room. Writes no row. */
  room(hsid: string): Promise<RoomAnswer<{ room: RoomSnapshot }>> {
    return this.#enqueue(async (): Promise<RoomAnswer<{ room: RoomSnapshot }>> => {
      const at = roomOfSession(this.engine.state, hsid);
      if (!at) return this.#noRoomAnswer(hsid);
      const { room, participant } = at;
      this.#refresh(room);
      const ctx = { now: this.#now(), live: (h: string) => this.engine.live(h) };
      const participants: RoomSnapshotParticipant[] = [...room.participants.values()].map((p) => {
        const st = this.engine.participantState(p.hsid) ?? { state: 'idle' as const, lastActiveAt: p.joinedAt };
        const text = p.status ? this.#texts.get(p.hsid)?.get(p.status.textHash)?.text : undefined;
        return {
          hsid: p.hsid,
          lane: { ...p.lane },
          view: p.view,
          ...(p.branch !== undefined ? { branch: p.branch } : {}),
          state: st.state,
          lastActiveAt: st.lastActiveAt,
          footprint: this.footprints.of(p.hsid),
          leases: [...room.leases.values()].filter((l) => l.holder === p.hsid).map((l) => l.leaseId),
          ...(p.status ? { status: { hash: p.status.textHash, bytes: p.status.bytes, tainted: p.status.tainted, at: p.status.at, ...(text !== undefined ? { text } : {}) } } : {}),
        };
      });
      const leases: RoomSnapshotLease[] = [...room.leases.values()].map((l) => {
        const kept = l.noteHash !== undefined ? this.#texts.get(l.holder)?.get(l.noteHash) : undefined;
        return {
          leaseId: l.leaseId,
          gen: l.gen,
          holder: l.holder,
          lane: { ...l.lane },
          target: { ...l.target },
          scope: l.scope,
          mode: l.mode,
          state: l.state,
          stale: leaseStale(room, l, ctx),
          expiresAt: l.expiresAt,
          // a note whose writer was tainted, or whose text is not held, goes by its hash
          ...(l.noteHash !== undefined ? { note: { hash: l.noteHash, ...(kept && !kept.tainted ? { text: kept.text } : {}) } } : {}),
        };
      });
      return { ok: true, room: { repoId: room.repoId, you: { hsid, lane: { ...participant.lane } }, participants, leases, notices: [...(this.#notices.get(room.repoId) ?? [])] } };
    }).catch((): RoomAnswer<{ room: RoomSnapshot }> => ({ ok: false, why: 'engine' }));
  }

  /** gnomon_lease: all or nothing. The `lease.refused` rows of a refusal are appended before the answer. */
  lease(hsid: string, req: { targets: unknown; mode?: unknown; ttlMin?: unknown; note?: string }): Promise<RoomAnswer<{ answer: TakeAnswer }>> {
    return this.#enqueue(async (): Promise<RoomAnswer<{ answer: TakeAnswer }>> => {
      const at = roomOfSession(this.engine.state, hsid);
      if (!at) return this.#noRoomAnswer(hsid);
      this.#refresh(at.room);
      const tainted = this.#tainted(hsid);
      const noteHash = req.note !== undefined ? sha(req.note) : undefined;
      const out = this.engine.take({ hsid, targets: req.targets, ...(req.mode !== undefined ? { mode: req.mode } : {}), ...(req.ttlMin !== undefined ? { ttlMin: req.ttlMin } : {}), ...(noteHash !== undefined ? { noteHash } : {}), tainted });
      // the note's text is held before its row is committed, so no reader finds the hash without it
      if (out.answer.ok && req.note !== undefined && noteHash !== undefined) this.#keepText(hsid, noteHash, req.note, tainted);
      try {
        await this.#commit(out.rows);
      } catch (err) {
        const taken = err instanceof AppendFailed ? err.committed.filter((r) => r.kind === 'lease.taken').map((r) => String(r.payload.leaseId)) : [];
        // all or nothing: a lease this call already took is released by the next operation in the queue
        if (taken.length) void this.#enqueue(() => this.#commit(this.engine.release({ hsid, leaseIds: taken }).rows)).catch(() => undefined);
        return { ok: false, why: 'engine' };
      }
      return { ok: true, answer: out.answer };
    }).catch((): RoomAnswer<{ answer: TakeAnswer }> => ({ ok: false, why: 'engine' }));
  }

  /** gnomon_lease_release: the caller's own leases (none named: all of them). */
  release(hsid: string, leaseIds?: readonly string[]): Promise<RoomAnswer<{ released: string[] }>> {
    return this.#enqueue(async (): Promise<RoomAnswer<{ released: string[] }>> => {
      if (!roomOfSession(this.engine.state, hsid)) return this.#noRoomAnswer(hsid);
      const out = this.engine.release({ hsid, ...(leaseIds !== undefined ? { leaseIds } : {}) });
      const done: string[] = [];
      try {
        await this.#commit(out.rows);
        done.push(...out.answer.released);
      } catch (err) {
        if (!(err instanceof AppendFailed) || err.committed.length === 0) return { ok: false, why: 'engine' };
        // a release is not all or nothing: the leases whose rows were committed are released, and the answer says which
        done.push(...err.committed.map((r) => String(r.payload.leaseId)));
      }
      return { ok: true, released: done };
    }).catch((): RoomAnswer<{ released: string[] }> => ({ ok: false, why: 'engine' }));
  }

  /** gnomon_room_status: the caller's one status line (verbs.ts checked that it is clean, single-line text). */
  status(hsid: string, text: string): Promise<RoomAnswer<object>> {
    return this.#enqueue(async (): Promise<RoomAnswer<object>> => {
      if (!roomOfSession(this.engine.state, hsid)) return this.#noRoomAnswer(hsid);
      const tainted = this.#tainted(hsid);
      const textHash = sha(text);
      this.#keepText(hsid, textHash, text, tainted);
      try {
        await this.#commit(this.engine.status({ hsid, textHash, bytes: Buffer.byteLength(text, 'utf8'), tainted }));
      } catch {
        return { ok: false, why: 'engine' };
      }
      return { ok: true };
    }).catch((): RoomAnswer<object> => ({ ok: false, why: 'engine' }));
  }
}

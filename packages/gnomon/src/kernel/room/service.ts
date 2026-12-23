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
 * already taken is released INSIDE the same operation. A release that fails too is owed: its lease id is kept and the
 * timer's tick retries it until the lease is gone. The answer names the caller's own narrower leases that a wider
 * take had already released, and says when a release is still owed.
 * EVERY APPEND IS BOUNDED (ROOM_APPEND_WAIT_MS, 5 s; the supervisor's own in-process waits are 1 to 15 s). An append
 * that has not settled by then counts as failed and the queue moves on; a membership call then returns and the
 * session opens or exits without the room. No row is written for that: no existing anomaly reason fits, and this
 * slice adds no contract kind. If the late append commits after all, its row is folded like any other, and a
 * `lease.taken` that arrives late is owed a release.
 * ROW BUDGETS per holder per minute: 10 `lease.refused` rows (a further refusal is answered with no row) and 64
 * `lease.taken` rows (a further take is refused with no row). They are counted from the committed rows.
 * VIEWS. A loop session joins `lane-state`. A session the human hid (`hidden`, the #session-names fold) joins
 * `lane-leases`; a kernel `session.hidden` row of a participant re-joins it at the view the row asks for.
 *
 * LIVE INPUTS ARE PULLED. `live(hsid)` is one read-only getter of the supervisor: is a turn running, how many of the
 * session's cards wait on the human, is it tainted. It is read at the start of each operation for every holder of
 * the caller's room. An hsid the supervisor does not know reads as TAINTED (the narrower grant) and idle. Turn
 * activity and footprints come from the commit listener: a kernel `turn.*`, `approval.auto` or `file.written` row of
 * a participant is activity, and the last two feed its footprint. A local-model session's allowed write leaves neither
 * row; the local lane reports it with `wrote` (same footprint, same overlap notice, nothing a replay rebuilds).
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
 *
 * WHERE A LEASE ACTS (slice 11; spec §3.10 "Where the kernel acts on another participant's lease"). Three reads, each
 * synchronous, none of which throws:
 *   - `gate` (the supervisor's ONE call per permission request, ahead of every allow route): gate.ts over the fold. It
 *     refreshes nothing, awaits nothing, queues nothing and reads no file. IF THE GATE THROWS: when the asker's lane
 *     holds a path lease of another participant that the human enforced (a flag kept current at each folded row), a
 *     file tool is denied with ROOM_GATE_FAILED_LINE and `failed: true` (the supervisor logs it apart) and no card; otherwise the answer is null and the request goes on
 *     as if there were no room. No row is written for a throw: no existing kind or anomaly reason fits one.
 *   - `gitGate` (git/kernel-verbs.ts, through its injected `leased`): the refusal line of a git verb under a foreign
 *     enforced `git` lease on the caller's lane; the holder is then held back (`noteBlocked`).
 *   - `landGate` (git/land.ts, through loops/land.ts): the land-wait detail when a foreign enforced `git` lease is on
 *     the lane landed into, or a landed path is inside a path lease the human enforced; `noteBlocked` likewise.
 * `room.overlap` is written from the COMMIT LISTENER: a footprint row of a participant (its allowed write, by any
 * allow route) whose path another participant leased or changed queues one append. The permission path never waits
 * for it.
 *
 * WHO MAY HOLD AN ENFORCED RESOURCE LEASE. A tainted holder and a holder in MANUAL run mode (`RoomLive.manual`) are
 * granted a known resource as `advisory`. A session that becomes tainted while it holds a kernel-enforced lease (the
 * supervisor's `session.tainted` row, seen by the commit listener) has it released and taken again advisory, the
 * same rows a tainted renew writes. The git and land gates also pass over a lease whose holder is tainted or manual
 * NOW and queue that same downgrade.
 *
 * THE HEAD WATCHERS. One `fs.watch` per lane with a live participant, on the DIRECTORY that holds the lane's HEAD
 * (git replaces HEAD by rename), not persistent and unref'd, opened at the first join in the lane and closed at the
 * last leave and at `close()`. An event is only a trigger: the service then reads HEAD with lanes.ts `readHead` and
 * applies the lane rate rule, appending through the queue. A watcher that errors is closed and the session carries
 * on. Every `gnomon_room` and `gnomon_lease` call reads the caller's lane HEAD the same way, so a platform whose
 * directory watch misses a rename still gets its `room.lane` row at the next call.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { HSID_PATTERN, ROOM_CAPS, ROOM_HEAD_COMMIT_PATTERN, ROOM_HEAD_UNNAMED, isPlainObject, validateStatusRooms, type StatusRoom, type LeaseMode, type LeaseScope, type LeaseState, type LeaseTarget, type RoomLane, type RoomParticipantState, type RoomView } from '@a-company/gnomon-contracts';
import { ROOM_FOLD_KINDS, leaseById, leasesOf, roomOfSession, type FoldRoom, type RoomRow } from './fold.js';
import { FOOTPRINT_KINDS, Footprints, type Footprint, type FootprintRoot, type PlacedPath } from './footprint.js';
import { unaliasedReal } from '../manifest/path-spelling.js';
import { laneOfRoot, roomPlaceOf, type RoomPlace } from './identity.js';
import { isGateWriteTool, roomGate, type GateAnswer, type GateQuery, type GateReads } from './gate.js';
import { createLaneRate, laneBaseline, laneFlush, laneForget, laneKey, laneMoved, laneNextDeadline, laneRateObserve, readHead, sameLane, type LaneRateState, type RoomRowDraft } from './lanes.js';
import { RoomEngine, leaseStale, type LeaseHit, type TakeAnswer } from './leases.js';
import { STATUS_ROOMS_MAX, roomLabelOf, statusRoomOf } from './status.js';
import { ROOM_GATE_FAILED_LINE, gitLeasedLine, landLeasedLine, type NameOf, type NoRoomWhy, type RoomNotice } from './lines.js';

/** What the supervisor knows of a live session that no row carries. */
export interface RoomLive {
  /** a turn permit is outstanding */
  working: boolean;
  /** the session's cards waiting on the human */
  pendingCards: number;
  tainted: boolean;
  /** the session's effective run mode is `manual` (its own git verbs wait on a plan, so its resource lease must not stop others) */
  manual?: boolean;
}

/** An open directory watch (the default is `fs.watch`). */
export interface RoomWatchHandle {
  close(): void;
}
/** Watch one directory: `onEvent` with the changed entry's name (null: not known), `onError` once when the watch fails. */
export type RoomWatchDir = (dir: string, onEvent: (file: string | null) => void, onError: () => void) => RoomWatchHandle | null;

/** A committed log row as the commit listener gets it. */
export interface RoomCommit extends RoomRow {
  session?: string | null;
  /** the human connection a row was written for (the envelope's connId) */
  connId?: string | null;
}

export interface RoomServiceOptions {
  kernelPrincipal: string;
  /** append one kernel row; resolves after the log's commit listeners ran */
  append: (kind: string, payload: Record<string, unknown>, ids: { session?: string; connId?: string }) => Promise<unknown>;
  /** the supervisor's read-only getter; null: it does not know the hsid */
  live?: (hsid: string) => RoomLive | null;
  /** kernel clock (ms); default Date.now */
  now?: () => number;
  platform?: string;
  mintLeaseId?: () => string;
  /** where a session stands (default identity.ts `roomPlaceOf`) */
  placeOf?: (roots: readonly string[], laneRoot: string) => RoomPlace | null;
  /** did the human hide the session (#session-names `isHidden`)? Such a participant shows lane and leases only */
  hidden?: (hsid: string) => boolean;
  /** how long one append may take before it counts as failed; default ROOM_APPEND_WAIT_MS */
  appendWaitMs?: number;
  /** the human-set name of a session (#session-names `nameOf`), for the deny, refusal, land-wait and card lines */
  nameOf?: NameOf;
  /** TEST seam: the directory watch behind the HEAD watchers (default `fs.watch`, not persistent, unref'd) */
  watchDir?: RoomWatchDir;
  /** an internal fault that no row fits (a `status.rooms` entry that failed its own check and was left out) */
  onFault?: (event: string, data: Record<string, unknown>) => void;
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
  /** holders whose lease PATHS another agent is shown as a hash and a byte count (a tainted holder; the human still reads them) */
  hidePaths?: string[];
}

export type RoomAnswer<T> =
  | ({ ok: true } & T)
  | { ok: false; why: 'no-room'; reason: NoRoomWhy }
  /** `lost`: the caller's own leases the failed call had already released; `owed`: leases it took that are still being released */
  | { ok: false; why: 'engine'; lost?: string[]; owed?: number }
  /** past a per-holder row budget: nothing was written */
  | { ok: false; why: 'rate' };

/** One append may take this long; then it counts as failed and the queue moves on. */
export const ROOM_APPEND_WAIT_MS = 5_000;
/** `lease.refused` rows one holder may cause per minute; a further refusal is answered with no row. */
export const LEASE_REFUSED_ROWS_PER_MINUTE = 10;
/** `lease.taken` rows one holder may cause per minute; a further take is refused with no row. */
export const LEASE_TAKEN_ROWS_PER_MINUTE = 64;
/** Of the notices a room result keeps, at most this many are refusals, so a flood of refusals leaves the rest in place. */
export const ROOM_NOTICE_REFUSALS = 3;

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
/** Why a lane row names no branch: a detached commit, or a branch the room cannot name (lines.ts `RoomNotice`). */
const headKind = (to: unknown): { head?: 'commit' | 'unnamed' } => (to === ROOM_HEAD_UNNAMED ? { head: 'unnamed' } : typeof to === 'string' && ROOM_HEAD_COMMIT_PATTERN.test(to) ? { head: 'commit' } : {});
/** Session texts kept (statuses and notes); a session holds one status and at most 32 notes. */
const TEXT_SESSIONS_MAX = 1024;
/** How long the timer waits before trying again after an expiry whose append failed. */
const TIMER_RETRY_MS = 5_000;
const TIMER_MAX_MS = 2 ** 31 - 1;
/** Room labels kept (one per repository a session joined from). */
const LABELS_MAX = 256;

/** The default directory watch: an event is a trigger only, and the watch never keeps the process alive. */
const watchDirDefault: RoomWatchDir = (dir, onEvent, onError) => {
  const h = fs.watch(dir, { persistent: false }, (_type, file) => onEvent(typeof file === 'string' ? file : null));
  h.on('error', onError);
  h.unref();
  return h;
};
/** The entries of HEAD's directory whose change may be a move of HEAD (git writes HEAD.lock and renames it over HEAD). */
const HEAD_ENTRIES: readonly string[] = ['HEAD', 'HEAD.lock'];
const lanePlaceKey = (repoId: string, lane: RoomLane): string => `${repoId}\u0000${laneKey(lane)}`;

interface LaneWatch {
  repoId: string;
  lane: RoomLane;
  headPath: string;
  /** the participants of the lane this watch is held for */
  refs: Set<string>;
  handle: RoomWatchHandle | null;
  /** a read of HEAD is already queued for this lane */
  queued: boolean;
  /** the kernel time of the lane's last read of HEAD; null: none yet */
  lastReadAt: number | null;
  /** a trigger arrived inside the read gap: the kernel time the one read that stands for it is due; null: none waits */
  due: number | null;
}
/** HEAD of one lane is read at most once per this long; triggers between are one later read. */
export const HEAD_READ_MIN_GAP_MS = 1_000;
/** Lane tops remembered per room (a room has at most 64 participants). */
const TOPS_PER_ROOM = 128;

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
  /** hsid → the repository it is joining and the footprint roots the `room.joined` row OF THAT REPOSITORY starts tracking under (kept for a row that commits late, until the session leaves) */
  readonly #joining = new Map<string, { repoId: string; roots: FootprintRoot[] }>();
  /** repoId → the checkout top of each lane a session joined from or holds a root in (the gate places a path of another lane under it) */
  readonly #tops = new Map<string, FootprintRoot[]>();
  /** repoId → its newest notices that are not refusals, oldest first */
  readonly #notices = new Map<string, RoomNotice[]>();
  /** repoId → its newest refusal notices (kept apart, so neither kind pushes the other out) */
  readonly #refusals = new Map<string, RoomNotice[]>();
  /** holder → the kernel times of its lease.refused and lease.taken rows inside the last minute */
  readonly #rowTimes = new Map<string, { refused: number[]; taken: number[] }>();
  /** the repositories whose `status.rooms` entry failed its check at the last read (the fault is reported once) */
  readonly #statusFaults = new Set<string>();
  /** repoId → the repo folder's name, as display text (set at a join; bounded) */
  readonly #labels = new Map<string, string>();
  /** leaseId → holder: leases a failed call took whose release could not be written yet (retried on every tick) */
  readonly #owed = new Map<string, string>();
  /** hsid → the newest `session.hidden` row seen for a participant */
  readonly #hiddenSeen = new Map<string, boolean>();
  /** hsid → text hash → the text a session wrote (a status or a note) and whether its writer was tainted then */
  readonly #texts = new Map<string, Map<string, { text: string; tainted: boolean }>>();
  /** repo and lane → its HEAD watch (one per lane with a live participant) */
  readonly #watches = new Map<string, LaneWatch>();
  /** hsid → the key of the watch it holds */
  readonly #watchOf = new Map<string, string>();
  /** hsid → the repo and lane it stands in (rebuilt at each folded row; the gate's failure rule reads it) */
  readonly #laneOf = new Map<string, string>();
  /** repo and lane → the holders of its path leases the human enforced (rebuilt at each folded row) */
  readonly #enforcedIn = new Map<string, Set<string>>();
  /** holders that took a lease while tainted: their lease paths stay hashed for other agents this kernel lifetime */
  readonly #taintedTakers = new Set<string>();
  readonly #gateReads: GateReads;

  constructor(o: RoomServiceOptions) {
    this.#o = o;
    this.footprints = new Footprints({ kernelPrincipal: o.kernelPrincipal, ...(o.platform !== undefined ? { platform: o.platform } : {}) });
    this.engine = new RoomEngine({
      kernelPrincipal: o.kernelPrincipal,
      now: () => this.#now(),
      ...(o.platform !== undefined ? { platform: o.platform } : {}),
      ...(o.mintLeaseId ? { mintLeaseId: o.mintLeaseId } : {}),
      footprintHas: (hsid, rel) => this.footprints.has(hsid, rel),
      footprintIn: (hsid, rel, lane) => this.footprints.has(hsid, rel, lane),
      tainted: (hsid) => this.#tainted(hsid),
    });
    const engine = this.engine;
    this.#gateReads = {
      get state() {
        return engine.state;
      },
      checkWrite: (q) => this.engine.checkWrite(q),
      resourceLeases: (q) => this.engine.resourceLeases(q),
      relOf: (hsid, abs) => this.footprints.relOf(hsid, abs, this.#tops.get(roomOfSession(this.engine.state, hsid)?.room.repoId ?? '') ?? []),
      foreignEnforced: (hsid) => this.#foreignEnforced(hsid),
      nameOf: (hsid) => this.#o.nameOf?.(hsid),
    };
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
  /** A holder that gets no kernel-enforced lease: tainted, or in manual run mode. */
  #advisoryOnly(hsid: string): boolean {
    return this.#tainted(hsid) || this.#liveOf(hsid)?.manual === true;
  }
  /** Does the lane `hsid` stands in hold a path lease of ANOTHER participant that the human enforced? A read of two maps. */
  #foreignEnforced(hsid: string): boolean {
    const k = this.#laneOf.get(hsid);
    const holders = k === undefined ? undefined : this.#enforcedIn.get(k);
    if (!holders) return false;
    for (const h of holders) if (h !== hsid) return true;
    return false;
  }
  /** Rebuild the two maps `#foreignEnforced` reads, from the fold. */
  #reflag(): void {
    this.#laneOf.clear();
    this.#enforcedIn.clear();
    for (const room of this.engine.state.rooms.values()) {
      for (const p of room.participants.values()) this.#laneOf.set(p.hsid, lanePlaceKey(room.repoId, p.lane));
      for (const l of room.leases.values()) {
        if (!('path' in l.target) || l.enforcedBy === undefined) continue;
        const k = lanePlaceKey(room.repoId, l.lane);
        const set = this.#enforcedIn.get(k) ?? new Set<string>();
        set.add(l.holder);
        this.#enforcedIn.set(k, set);
      }
    }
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
  /** One append, bounded: `timeout` when it has not settled in time (it may still commit later). */
  #bounded(p: Promise<unknown>): Promise<'ok' | 'failed' | 'timeout'> {
    return new Promise((resolve) => {
      const t = setTimeout(() => resolve('timeout'), this.#o.appendWaitMs ?? ROOM_APPEND_WAIT_MS);
      t.unref();
      p.then(
        () => (clearTimeout(t), resolve('ok')),
        () => (clearTimeout(t), resolve('failed')),
      );
    });
  }
  /** Append the rows in order; each is folded by `observe` (the commit listener) before its append returns. `connId`: the human connection that asked. */
  async #commit(rows: readonly RoomRowDraft[], connId?: string): Promise<void> {
    const done: RoomRowDraft[] = [];
    for (const r of rows) {
      const p = Promise.resolve().then(() => this.#o.append(r.kind, r.payload, { ...(r.session !== undefined ? { session: r.session } : {}), ...(connId !== undefined ? { connId } : {}) }));
      const how = await this.#bounded(p);
      if (how !== 'ok') {
        // a take that commits after its call was answered `engine` is owed a release
        if (how === 'timeout' && r.kind === 'lease.taken') void p.then(() => this.#owe([String(r.payload.leaseId)], String(r.payload.holder)), () => undefined);
        throw new AppendFailed(done);
      }
      done.push(r);
    }
  }
  /** Keep lease ids whose release is owed, and have the timer retry them. */
  #owe(leaseIds: readonly string[], holder: string): void {
    for (const id of leaseIds) this.#owed.set(id, holder);
    this.#retryAt = this.#now() + TIMER_RETRY_MS;
    this.#arm();
  }
  /** The row times of a holder inside the last minute. */
  #recent(hsid: string): { refused: number[]; taken: number[] } {
    const now = this.#now();
    const e = this.#rowTimes.get(hsid) ?? { refused: [], taken: [] };
    e.refused = e.refused.filter((t) => now - t < 60_000);
    e.taken = e.taken.filter((t) => now - t < 60_000);
    this.#rowTimes.set(hsid, e);
    return e;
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

  /** The commit listener: every committed row. Never throws and never appends itself: what a row calls for is queued. */
  observe(e: RoomCommit): void {
    try {
      if (ROOM_FOLD_KINDS.includes(e.kind)) {
        if (this.#fold(e)) this.#arm();
        return;
      }
      if (e.principal !== this.#o.kernelPrincipal) return;
      if (e.kind === 'session.hidden' || e.kind === 'session.open') {
        const h = isPlainObject(e.payload) && typeof e.payload.hsid === 'string' ? e.payload.hsid : null;
        if (h === null || !roomOfSession(this.engine.state, h)) return;
        // a (re)open clears the flag, as in the names fold; a hide or unhide of a participant changes its view
        this.#hiddenSeen.set(h, e.kind === 'session.hidden' && (e.payload as Record<string, unknown>).hidden === true);
        void this.#enqueue(() => this.#review(h)).catch(() => undefined);
        return;
      }
      if (e.kind === 'session.tainted') {
        // late taint: a holder that becomes tainted keeps no kernel-enforced lease (RM3)
        const h = isPlainObject(e.payload) && typeof e.payload.hsid === 'string' ? e.payload.hsid : null;
        if (h !== null && roomOfSession(this.engine.state, h)) this.#downgrade(h);
        return;
      }
      const footprint = FOOTPRINT_KINDS.includes(e.kind);
      if (!footprint && !e.kind.startsWith('turn.')) return;
      const hsid = isPlainObject(e.payload) && typeof e.payload.hsid === 'string' ? e.payload.hsid : typeof e.session === 'string' ? e.session : null;
      if (hsid === null || !roomOfSession(this.engine.state, hsid)) return;
      this.engine.noteActivity(hsid, this.#now());
      if (!footprint) return;
      const placed = this.footprints.observe(e);
      if (placed !== null) this.#overlap(hsid, placed);
    } catch {
      /* a row this listener cannot read changes nothing */
    }
  }

  /**
   * A write of `hsid` that the kernel allowed and that left no `file.written` row: a local-model session's write_file
   * or edit, after its write check was allowed (supervisor/local-session.ts), or an accepted edit whose path that row
   * cannot carry or name (supervisor.ts `#recordWrite`). `abs` is the kernel's own form of the path. A write that also
   * left an `approval.auto` row has the same key, so it counts once. It feeds the same in-memory footprint and the same `room.overlap` notice as a row
   * of the commit listener, under the same caps. It never throws, writes no footprint row, and is not rebuilt by a
   * replay: after a restart the footprint starts empty.
   */
  wrote(hsid: string, abs: string): void {
    try {
      if (this.#closed || !roomOfSession(this.engine.state, hsid)) return;
      this.engine.noteActivity(hsid, this.#now());
      const placed = this.footprints.wrote(hsid, abs);
      if (placed !== null) this.#overlap(hsid, placed);
    } catch {
      /* a write this cannot place changes nothing */
    }
  }

  /** A participant's allowed write landed on `rel`: when another participant leased or changed it, queue the `room.overlap` rows. */
  #overlap(hsid: string, placed: PlacedPath): void {
    // judged in the lane the file is in (the lane of the root it was placed under), as the gate judged it
    const q = { hsid, path: placed.rel, ...(placed.lane ? { lane: placed.lane } : {}) };
    if (this.#closed || this.engine.checkWrite(q).overlaps.length === 0) return;
    void this.#enqueue(async () => {
      if (this.#closed) return;
      // read again inside the queue: the caps of overlapRows are counted from the rows folded so far
      const c = this.engine.checkWrite(q);
      await this.#commit(this.engine.overlapRows({ hsid, path: placed.rel, overlaps: c.overlaps }));
    }).catch(() => undefined);
  }
  /** A holder that is tainted or manual keeps no kernel-enforced lease: each is released and taken again advisory (queued). */
  #downgrade(hsid: string): void {
    if (this.#closed) return;
    void this.#enqueue(async () => {
      const at = roomOfSession(this.engine.state, hsid);
      if (this.#closed || !at) return;
      const ids = leasesOf(at.room, hsid).filter((l) => l.state === 'enforced' && l.enforcedBy === undefined).map((l) => l.leaseId);
      if (!ids.length) return;
      // the rows of a tainted renew; a holder that is held back on the target is only released
      const out = this.engine.renew({ hsid, leaseIds: ids, tainted: true });
      await this.#commit(out.answer.ok ? out.rows : this.engine.release({ hsid, leaseIds: ids }).rows);
    }).catch(() => undefined);
  }

  /** One room row into the fold, the lane rate, the notices and the per-session memory. Returns whether it counted. */
  #fold(e: RoomCommit): boolean {
    const p = isPlainObject(e.payload) ? e.payload : {};
    // a lease's holder and target are read BEFORE the row that removes it is folded
    const lease = typeof p.leaseId === 'string' && e.kind !== 'lease.taken' ? leaseById(this.engine.state, p.leaseId) : undefined;
    const before = lease ? { hsid: lease.holder, target: { ...lease.target }, repoId: lease.repoId } : null;
    if (!this.engine.observe(e)) return false;
    this.#reflag();
    laneRateObserve(this.#rate, e, this.#o.kernelPrincipal);
    const repoId = typeof p.repoId === 'string' ? p.repoId : before?.repoId;
    const hsid = typeof p.hsid === 'string' ? p.hsid : undefined;
    const note = (n: RoomNotice): void => {
      if (repoId === undefined) return;
      const [map, max] = n.kind === 'refused' ? [this.#refusals, ROOM_NOTICE_REFUSALS] : [this.#notices, ROOM_CAPS.notices];
      const list = map.get(repoId) ?? [];
      list.push(n);
      while (list.length > max) list.shift();
      map.set(repoId, list);
    };
    // counted at the row's own time, so rows read back at boot do not count as new
    if (e.kind === 'lease.taken' && typeof p.holder === 'string') this.#recent(p.holder).taken.push(Date.parse(e.at));
    // a refusal row a human connection asked for (request.lease.enforce on an unknown resource) is not the holder's doing
    if (e.kind === 'lease.refused' && typeof p.holder === 'string' && typeof e.connId !== 'string') this.#recent(p.holder).refused.push(Date.parse(e.at));
    if (e.kind === 'lease.released' && typeof p.leaseId === 'string') this.#owed.delete(p.leaseId);
    switch (e.kind) {
      case 'room.joined':
        if (hsid !== undefined) {
          const j = this.#joining.get(hsid);
          // a row of another repository (a view change, after a move that failed) leaves the tracking as it is
          if (j && j.repoId === repoId) {
            this.#joining.delete(hsid);
            this.footprints.track(hsid, j.roots);
          }
          this.#noRoom.delete(hsid);
        }
        break;
      case 'room.left':
        // its process is gone either way: the lane's HEAD watch is no longer held for it
        if (hsid !== undefined) this.#unwatch(hsid);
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
        note({ kind: 'lane', at: e.at, lane: p.lane as RoomLane, ...(typeof p.branch === 'string' ? { branch: p.branch } : headKind(p.to)) });
        break;
      case 'room.overlap':
        note({ kind: 'overlap', at: e.at, hsid: p.hsid as string, other: p.other as string, ...(typeof p.path === 'string' ? { path: p.path } : {}) });
        break;
      default:
        break;
    }
    // the room emptied: what was held for it goes
    if (repoId !== undefined && !this.engine.state.rooms.has(repoId)) {
      this.#notices.delete(repoId);
      this.#refusals.delete(repoId);
      this.#tops.delete(repoId);
      laneForget(this.#rate, repoId);
    }
    return true;
  }

  #forget(hsid: string): void {
    this.footprints.forget(hsid);
    this.engine.forget(hsid);
    this.#texts.delete(hsid);
    this.#rowTimes.delete(hsid);
    this.#hiddenSeen.delete(hsid);
    this.#taintedTakers.delete(hsid);
  }
  /** The view a session joins at: a loop session lane and state, a session the human hid lane and leases. */
  #viewOf(hsid: string, loop: boolean): 'full' | 'lane-state' | 'lane-leases' {
    if (loop) return 'lane-state';
    let hidden = this.#hiddenSeen.get(hsid);
    if (hidden === undefined) {
      try {
        hidden = this.#o.hidden?.(hsid) === true;
      } catch {
        hidden = true; // an unreadable flag shows less
      }
    }
    return hidden ? 'lane-leases' : 'full';
  }
  /** A participant was hidden or shown again: it joins again at the view that asks for (one room.joined row). */
  async #review(hsid: string): Promise<void> {
    const at = roomOfSession(this.engine.state, hsid);
    if (!at || at.participant.view === 'lane-state') return;
    const view = this.#viewOf(hsid, false);
    if (view === at.participant.view) return;
    const p = at.participant;
    await this.#commit(this.engine.join({ hsid, repoId: at.room.repoId, lane: p.lane, ...(p.branch !== undefined ? { branch: p.branch } : {}), view }).rows);
  }
  #keepText(hsid: string, hash: string, text: string, tainted: boolean): void {
    let m = this.#texts.get(hsid);
    if (!m) {
      while (this.#texts.size >= TEXT_SESSIONS_MAX) this.#texts.delete(this.#texts.keys().next().value as string);
      m = new Map();
      this.#texts.set(hsid, m);
    }
    // sticky: a text a tainted writer wrote once stays tainted for that holder in this kernel lifetime
    m.set(hash, { text, tainted: tainted || m.get(hash)?.tainted === true });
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
    let next = a === null ? b : b === null ? a : Math.min(a, b);
    // an owed release is retried even when no lease deadline is near
    if (this.#owed.size) next = next === null ? Math.max(now, this.#retryAt) : Math.min(next, Math.max(now, this.#retryAt));
    // a HEAD read that waits out the read gap
    for (const w of this.#watches.values()) if (w.due !== null) next = next === null ? w.due : Math.min(next, w.due);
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
        // owed releases first: a lease a failed call took must not stay while its holder was told nothing was leased
        const owed: RoomRowDraft[] = [];
        for (const [id, holder] of [...this.#owed]) {
          if (!leaseById(this.engine.state, id)) this.#owed.delete(id);
          else owed.push(...this.engine.release({ hsid: holder, leaseIds: [id] }).rows);
        }
        const due = this.engine.expire(now).filter((r) => !owed.some((o) => o.payload.leaseId === r.payload.leaseId));
        await this.#commit([...owed, ...due, ...laneFlush(this.#rate, now)]);
        this.#retryAt = 0;
        // the HEAD reads whose gap is over
        for (const w of [...this.#watches.values()]) if (w.due !== null && w.due <= now) await this.#headRead(w);
      } catch {
        this.#retryAt = now + TIMER_RETRY_MS;
      }
      this.#arm();
    }).catch(() => undefined);
  }

  /** Daemon shutdown: no timer and no watcher stays, and the queued operations have settled. */
  async close(): Promise<void> {
    this.#closed = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    for (const w of this.#watches.values()) this.#shut(w);
    this.#watches.clear();
    this.#watchOf.clear();
    await this.#chain;
  }

  /* ── the HEAD watchers ──────────────────────────────────────────────────────────────────────────────────────── */

  /** How many lanes have an open watch (tests). */
  get watching(): number {
    let n = 0;
    for (const w of this.#watches.values()) if (w.handle !== null) n += 1;
    return n;
  }
  #shut(w: LaneWatch): void {
    try {
      w.handle?.close();
    } catch {
      /* a watch that cannot be closed is dropped all the same */
    }
    w.handle = null;
  }
  /** A participant is live in a lane: hold the lane's watch for it (opened at the lane's first). Never throws. */
  #holdWatch(hsid: string, place: RoomPlace): void {
    if (this.#closed) return;
    const key = lanePlaceKey(place.repoId, place.lane);
    const prev = this.#watchOf.get(hsid);
    if (prev === key) return;
    if (prev !== undefined) this.#unwatch(hsid);
    let w = this.#watches.get(key);
    if (!w) {
      const made: LaneWatch = { repoId: place.repoId, lane: { ...place.lane }, headPath: place.headPath, refs: new Set(), handle: null, queued: false, lastReadAt: null, due: null };
      const onError = (): void => this.#shut(made); // the session carries on; the read at each tool call remains
      try {
        made.handle = (this.#o.watchDir ?? watchDirDefault)(path.dirname(place.headPath), (file) => (file === null || HEAD_ENTRIES.includes(file) ? this.#headTrigger(made) : undefined), onError);
      } catch {
        made.handle = null;
      }
      this.#watches.set(key, made);
      w = made;
    }
    w.refs.add(hsid);
    this.#watchOf.set(hsid, key);
  }
  /** The participant left its lane: the watch closes with its last holder. */
  #unwatch(hsid: string): void {
    const key = this.#watchOf.get(hsid);
    if (key === undefined) return;
    this.#watchOf.delete(hsid);
    const w = this.#watches.get(key);
    if (!w) return;
    w.refs.delete(hsid);
    if (w.refs.size > 0) return;
    this.#shut(w);
    this.#watches.delete(key);
  }
  /** A watch event: queue ONE read of the lane's HEAD (events that arrive before it runs are that same read). */
  #headTrigger(w: LaneWatch): void {
    if (this.#closed || w.queued || w.due !== null) return;
    const wait = this.#headWait(w);
    if (wait !== null) {
      // inside the read gap: this trigger and every later one are the ONE read the timer makes when the gap is over
      w.due = wait;
      this.#arm();
      return;
    }
    w.queued = true;
    void this.#enqueue(async () => {
      w.queued = false;
      await this.#headRead(w);
    }).catch(() => undefined);
  }
  /** Read the lane's HEAD with the bounded reader and apply the lane rate rule (inside the queue). */
  async #headRead(w: LaneWatch | undefined): Promise<void> {
    if (!w || this.#closed || w.refs.size === 0) return;
    w.due = null;
    w.lastReadAt = this.#now();
    const move = laneMoved(this.#rate, { repoId: w.repoId, lane: w.lane, read: readHead(w.headPath), now: this.#now() });
    if (move.row) await this.#commit([move.row]);
    else if (move.dueAt !== null) this.#arm();
  }
  /** When the lane's next read of HEAD may run, or null: now (at most one read per lane per HEAD_READ_MIN_GAP_MS). */
  #headWait(w: LaneWatch): number | null {
    const now = this.#now();
    return w.lastReadAt !== null && now >= w.lastReadAt && now - w.lastReadAt < HEAD_READ_MIN_GAP_MS ? w.lastReadAt + HEAD_READ_MIN_GAP_MS : null;
  }
  /** The caller's lane, read at a tool call (the fallback where a directory watch misses a rename). Never throws. */
  async #headOf(hsid: string): Promise<void> {
    try {
      const key = this.#watchOf.get(hsid);
      const w = key !== undefined ? this.#watches.get(key) : undefined;
      // the same read gap as a watch event: a call inside it reads nothing
      if (w && this.#headWait(w) === null) await this.#headRead(w);
    } catch {
      /* a lane row that could not be written changes no tool answer */
    }
  }

  /* ── where a lease acts ─────────────────────────────────────────────────────────────────────────────────────── */

  /**
   * The permission gate (see the header and gate.ts): what the room says about one `can_use_tool` request. Not async.
   * It never throws: on a fault inside, a file tool is denied only when the asker's lane holds a foreign path lease
   * the human enforced, and anything else gets null.
   */
  gate(q: GateQuery): GateAnswer | null {
    try {
      return roomGate(q, this.#gateReads);
    } catch {
      let closed = false;
      try {
        closed = isGateWriteTool(q.tool) && this.#foreignEnforced(q.hsid);
      } catch {
        closed = false;
      }
      return closed ? { deny: ROOM_GATE_FAILED_LINE, failed: true } : null;
    }
  }

  /** The hits whose holder may hold a kernel-enforced lease now; a tainted or manual holder's is passed over and downgraded. */
  #fitHits(hits: readonly LeaseHit[]): LeaseHit[] {
    const out: LeaseHit[] = [];
    for (const h of hits) {
      if (this.#advisoryOnly(h.holder)) this.#downgrade(h.holder);
      else out.push(h);
    }
    return out;
  }

  /**
   * A git verb of `hsid` is about to run: the kernel line that refuses it `leased`, or null. A refusal starts the
   * holder's hold-back. A lease whose holder is tainted or in manual mode now does not refuse; it is downgraded.
   */
  gitGate(hsid: string): string | null {
    try {
      const at = roomOfSession(this.engine.state, hsid);
      if (!at) return null;
      this.#refresh(at.room);
      // every holder is judged (two shared holders): the verb is refused only when some holder's lease is truly in force
      const hits = this.#fitHits(this.engine.gitHits({ hsid }));
      const hit = hits[0];
      if (!hit) return null;
      for (const h of hits) this.engine.noteBlocked(h.leaseId);
      return gitLeasedLine(hit.holder, hit.expiresAt, at.participant.lane, this.#gateReads.nameOf);
    } catch {
      return null;
    }
  }

  /**
   * A loop is about to land into the checkout whose top is `repo`: the detail of `loop.land.waiting{reason:'leased'}`,
   * or null. `paths` null: the `git` lease alone (asked before the land takes the index lock); an array: the landed
   * paths (repo-relative) against the path leases the human enforced, and the `git` lease again. `approved`: the HUMAN
   * approved this land, so an agent's `git` lease does not hold it back (RM4: a lease never undoes a human act); a
   * path lease the human enforced still does, being the human's own instruction. A wait starts the hold-back of each
   * lease that caused it.
   */
  landGate(repo: string, paths: readonly string[] | null, approved = false): string | null {
    try {
      const place = this.#place([repo], repo);
      const room = place ? this.engine.state.rooms.get(place.repoId) : undefined;
      if (!place || !room) return null;
      this.#refresh(room);
      const c = this.engine.checkLand({ repoId: place.repoId, lane: place.lane, paths: paths ?? [] });
      const gits = approved ? [] : this.#fitHits(this.engine.gitHits({ repoId: place.repoId, lane: place.lane }));
      const git = gits[0] ?? null;
      if (!git && c.paths.length === 0) return null;
      for (const h of gits) this.engine.noteBlocked(h.leaseId);
      for (const id of new Set(c.paths.map((x) => x.lease.leaseId))) this.engine.noteBlocked(id);
      const first = c.paths[0];
      return landLeasedLine({ ...(git ? { git: { holder: git.holder, expiresAt: git.expiresAt } } : {}), paths: c.paths.length, ...(first ? { pathHolder: first.lease.holder } : {}), lane: place.lane }, this.#gateReads.nameOf);
    } catch {
      return null;
    }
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
  #footRoots(place: RoomPlace, editRoots: readonly string[], roots: readonly string[] = []): FootprintRoot[] {
    const out: FootprintRoot[] = [];
    for (const r of editRoots) {
      const asIs = realOr(r);
      if (asIs === null) continue;
      const real = unaliasedReal(asIs);
      // the root's OWN checkout: a kernel worktree under the session's folder is another lane of the same repository
      let own: { top: string; lane: RoomLane } | null = null;
      try {
        const at = laneOfRoot(real, [...roots, real]);
        if (at !== null && at.commonDir === place.commonDir) own = { top: at.top, lane: at.lane };
      } catch {
        own = null;
      }
      own ??= { top: place.top, lane: place.lane };
      const rel = path.relative(own.top, real);
      if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
      const prefix = rel.split(path.sep).join('/');
      for (const root of new Set([real, asIs, path.resolve(r)])) if (!out.some((x) => x.root === root)) out.push({ root, prefix, lane: { ...own.lane } });
      this.#keepTop(place.repoId, own.top, own.lane);
    }
    this.#keepTop(place.repoId, place.top, place.lane);
    return out;
  }
  /** Remember a lane's checkout top for its room (bounded; dropped when the room empties). */
  #keepTop(repoId: string, top: string, lane: RoomLane): void {
    const list = this.#tops.get(repoId) ?? [];
    if (list.some((t) => t.root === top)) return;
    list.push({ root: top, prefix: '', lane: { ...lane } });
    while (list.length > TOPS_PER_ROOM) list.shift();
    this.#tops.set(repoId, list);
  }

  /** The session is live: it joins the room of its roots. Roots with no verified git common dir: no room, no row. */
  joined(m: RoomJoin): Promise<void> {
    return this.#enqueue(async () => {
      if (this.#closed || !HSID_PATTERN.test(m.hsid)) return;
      this.#joining.delete(m.hsid);
      const place = this.#place(m.roots, m.laneRoot);
      if (place === null) {
        this.#noRoom.set(m.hsid, 'no-repo');
        // a session that came back with no room keeps nothing in the one it had
        await this.#commit(this.engine.leave(m.hsid, 'exited').rows);
        return;
      }
      this.#refresh(this.engine.state.rooms.get(place.repoId));
      const out = this.engine.join({ hsid: m.hsid, repoId: place.repoId, lane: place.lane, ...(place.branch !== undefined ? { branch: place.branch } : {}), view: this.#viewOf(m.hsid, m.loop), ...(m.resumed ? { resumed: true } : {}) });
      if (!out.answer.joined) {
        this.#noRoom.set(m.hsid, out.answer.refused === 'room-full' ? 'room-full' : 'no-repo');
        return;
      }
      this.#joining.set(m.hsid, { repoId: place.repoId, roots: this.#footRoots(place, m.editRoots, m.roots) });
      this.#labels.delete(place.repoId);
      this.#labels.set(place.repoId, roomLabelOf(place.commonDir, place.repoId));
      while (this.#labels.size > LABELS_MAX) this.#labels.delete(this.#labels.keys().next().value as string);
      laneBaseline(this.#rate, place.repoId, place.lane, place.head);
      try {
        await this.#commit(out.rows);
      } finally {
        // when no row was folded (its append failed, or has not settled in time), a session that is a participant from
        // before (seeded at boot, now resumed) is tracked and watched all the same; for any other the roots wait for the
        // late row
        if (roomOfSession(this.engine.state, m.hsid)?.room.repoId === place.repoId) {
          const j = this.#joining.get(m.hsid);
          this.#joining.delete(m.hsid);
          if (j) this.footprints.track(m.hsid, j.roots);
          this.#holdWatch(m.hsid, place);
        }
      }
    }).catch(() => undefined);
  }

  /** The session's process ended. `drained` keeps its leases; `exited` releases them. */
  left(hsid: string, reason: 'exited' | 'drained'): Promise<void> {
    return this.#enqueue(async () => {
      this.#noRoom.delete(hsid);
      this.#joining.delete(hsid);
      await this.#commit(this.engine.leave(hsid, reason).rows);
    }).catch(() => undefined);
  }

  /** A drained session's resume was refused: the leases it kept are released. */
  resumeRefused(hsid: string): Promise<void> {
    return this.#enqueue(async () => {
      // the supervisor calls this for any resume that throws; one that named a session that is LIVE changes nothing
      if (this.#liveOf(hsid) !== null) return;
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
      await this.#headOf(hsid);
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
      const hidePaths = [...new Set(leases.map((l) => l.holder))].filter((h) => this.#taintedTakers.has(h) || this.#tainted(h));
      return { ok: true, room: { repoId: room.repoId, you: { hsid, lane: { ...participant.lane } }, participants, leases, notices: this.#noticesOf(room), hidePaths } };
    }).catch((): RoomAnswer<{ room: RoomSnapshot }> => ({ ok: false, why: 'engine' }));
  }

  /** The notices of a room result: at most 10, of which at most 3 refusals, in time order. */
  #noticesOf(room: FoldRoom): RoomNotice[] {
    const refusals = this.#refusals.get(room.repoId) ?? [];
    const rest = (this.#notices.get(room.repoId) ?? []).slice(-(ROOM_CAPS.notices - refusals.length));
    const shownLane = (lane: RoomLane): boolean => [...room.participants.values()].some((x) => x.view !== 'lane-state' && sameLane(x.lane, lane));
    return [...refusals, ...rest]
      .sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0))
      // a lane only loop sessions are on shows that it moved, never to what
      .map((n) => (n.kind === 'lane' && !shownLane(n.lane) ? { kind: 'lane', at: n.at, lane: n.lane } : n));
  }

  /** gnomon_lease: all or nothing. The `lease.refused` rows of a refusal are appended before the answer. */
  lease(hsid: string, req: { targets: unknown; mode?: unknown; ttlMin?: unknown; note?: string }): Promise<RoomAnswer<{ answer: TakeAnswer }>> {
    return this.#enqueue(async (): Promise<RoomAnswer<{ answer: TakeAnswer }>> => {
      const at = roomOfSession(this.engine.state, hsid);
      if (!at) return this.#noRoomAnswer(hsid);
      await this.#headOf(hsid);
      this.#refresh(at.room);
      const noteHash = req.note !== undefined ? sha(req.note) : undefined;
      const tainted = this.#tainted(hsid) || (noteHash !== undefined && this.#texts.get(hsid)?.get(noteHash)?.tainted === true);
      const out = this.engine.take({ hsid, targets: req.targets, ...(req.mode !== undefined ? { mode: req.mode } : {}), ...(req.ttlMin !== undefined ? { ttlMin: req.ttlMin } : {}), ...(noteHash !== undefined ? { noteHash } : {}), tainted: this.#advisoryOnly(hsid) });
      // a tainted holder's lease paths reach other agents as a hash (the human still reads them)
      if (this.#tainted(hsid)) this.#taintedTakers.add(hsid);
      // the per-holder row budgets (varied targets do not get around them: they count rows, not targets)
      const recent = this.#recent(hsid);
      const takes = out.rows.filter((r) => r.kind === 'lease.taken').length;
      if (takes > 0 && recent.taken.length + takes > LEASE_TAKEN_ROWS_PER_MINUTE) return { ok: false, why: 'rate' };
      let refusalsLeft = Math.max(0, LEASE_REFUSED_ROWS_PER_MINUTE - recent.refused.length);
      const rows = out.rows.filter((r) => r.kind !== 'lease.refused' || refusalsLeft-- > 0);
      // the note's text is held before its row is committed, so no reader finds the hash without it
      if (out.answer.ok && req.note !== undefined && noteHash !== undefined) this.#keepText(hsid, noteHash, req.note, tainted);
      try {
        await this.#commit(rows);
      } catch (err) {
        const committed = err instanceof AppendFailed ? err.committed : [];
        const taken = committed.filter((r) => r.kind === 'lease.taken').map((r) => String(r.payload.leaseId));
        // the caller's own narrower leases a wider take had already released: they are gone, and the answer says so
        const lost = committed.filter((r) => r.kind === 'lease.released' && r.session === hsid && r.payload.reason === 'released').map((r) => String(r.payload.leaseId));
        let owed = 0;
        if (taken.length) {
          // all or nothing: what this call took is released here, in the same operation
          try {
            await this.#commit(this.engine.release({ hsid, leaseIds: taken }).rows);
          } catch {
            const left = taken.filter((id) => leaseById(this.engine.state, id) !== undefined);
            owed = left.length;
            this.#owe(left, hsid);
          }
        }
        return { ok: false, why: 'engine', ...(lost.length ? { lost } : {}), ...(owed ? { owed } : {}) };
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
      const textHash = sha(text);
      const tainted = this.#tainted(hsid) || this.#texts.get(hsid)?.get(textHash)?.tainted === true;
      this.#keepText(hsid, textHash, text, tainted);
      try {
        await this.#commit(this.engine.status({ hsid, textHash, bytes: Buffer.byteLength(text, 'utf8'), tainted }));
      } catch {
        return { ok: false, why: 'engine' };
      }
      return { ok: true };
    }).catch((): RoomAnswer<object> => ({ ok: false, why: 'engine' }));
  }

  /* ── the human's surface (slice 12: status.rooms and the two requests; requests.ts checks the asker and the payload) ── */

  /**
   * status.rooms: every room with a participant or a lease, as the HUMAN reads it (real status, note and path text,
   * sanitized and capped), each participant at its view. `hiddenNow`: the sessions the asking human hid, read now; such
   * a participant is listed at `lane-leases`, and `hidden.n` counts the participants listed at that view. Bounded:
   * STATUS_ROOMS_MAX rooms, and per room the contract's caps (status.ts). Each room is checked with the contract's
   * validator; one that fails is left out and reported through `onFault`. Synchronous, writes nothing, never throws.
   */
  humanRooms(hiddenNow: (hsid: string) => boolean = () => false): StatusRoom[] {
    const out: StatusRoom[] = [];
    try {
      for (const room of this.engine.state.rooms.values()) {
        if (out.length >= STATUS_ROOMS_MAX) break;
        if (room.participants.size === 0 && room.leases.size === 0) continue;
        try {
          this.#refresh(room);
          const ctx = { now: this.#now(), live: (h: string) => this.engine.live(h) };
          const entry = statusRoomOf({
            repoId: room.repoId,
            label: this.#labels.get(room.repoId) ?? roomLabelOf(null, room.repoId),
            participants: [...room.participants.values()].map((p) => {
              const st = this.engine.participantState(p.hsid) ?? { state: 'idle' as const, lastActiveAt: p.joinedAt };
              let hidden = true; // an unreadable flag shows less
              try {
                hidden = hiddenNow(p.hsid) === true;
              } catch {
                hidden = true;
              }
              const text = p.status ? this.#texts.get(p.hsid)?.get(p.status.textHash)?.text : undefined;
              return {
                hsid: p.hsid,
                lane: { ...p.lane },
                view: p.view === 'lane-state' ? ('lane-state' as const) : p.view === 'lane-leases' || hidden ? ('lane-leases' as const) : ('full' as const),
                ...(p.branch !== undefined ? { branch: p.branch } : {}),
                state: st.state,
                lastActiveAt: st.lastActiveAt,
                // the supervisor's taint fact, as the lease engine reads it: a session it does not know is tainted
                tainted: this.#tainted(p.hsid),
                footprint: this.footprints.of(p.hsid),
                leases: [...room.leases.values()].filter((l) => l.holder === p.hsid).map((l) => l.leaseId),
                // the human reads the text whoever wrote it; a status whose text this kernel does not hold is left out
                ...(p.status && text !== undefined ? { status: { text, at: p.status.at, tainted: p.status.tainted } } : {}),
              };
            }),
            leases: [...room.leases.values()].map((l) => {
              const note = l.noteHash !== undefined ? this.#texts.get(l.holder)?.get(l.noteHash)?.text : undefined;
              return { leaseId: l.leaseId, gen: l.gen, holder: l.holder, lane: { ...l.lane }, target: { ...l.target }, scope: l.scope, mode: l.mode, state: l.state, stale: leaseStale(room, l, ctx), expiresAt: l.expiresAt, ...(note !== undefined ? { note } : {}) };
            }),
          });
          const errs = validateStatusRooms([entry]);
          if (errs.length) {
            // reported once per repository while it stays invalid, so a status poll does not repeat it
            if (!this.#statusFaults.has(room.repoId)) this.#fault('status-invalid', { repoId: room.repoId, n: errs.length, first: String(errs[0]).slice(0, 200) });
            this.#statusFaults.add(room.repoId);
            while (this.#statusFaults.size > LABELS_MAX) this.#statusFaults.delete(this.#statusFaults.values().next().value as string);
          } else {
            this.#statusFaults.delete(room.repoId);
            out.push(entry);
          }
        } catch {
          this.#fault('status-failed', { repoId: room.repoId });
        }
      }
    } catch {
      this.#fault('status-failed', {});
    }
    return out;
  }
  #fault(event: string, data: Record<string, unknown>): void {
    try {
      this.#o.onFault?.(event, data);
    } catch {
      /* a fault report that fails changes nothing */
    }
  }

  /**
   * request.lease.release: the human releases any lease. The request row, then `lease.released{reason:'human'}`, both
   * stamped with the asking connection. `not-found`: no such lease now (unknown, or already released); nothing is written.
   */
  humanRelease(leaseId: string, connId: string): Promise<{ ok: true; holder: string } | { ok: false; why: 'not-found' | 'engine' }> {
    return this.#enqueue(async (): Promise<{ ok: true; holder: string } | { ok: false; why: 'not-found' | 'engine' }> => {
      const l = leaseById(this.engine.state, leaseId);
      const out = this.engine.humanRelease(leaseId);
      if (!l || !out.answer.ok) return { ok: false, why: 'not-found' };
      try {
        await this.#commit([{ kind: 'request.lease.release', payload: { leaseId }, session: l.holder }, ...out.rows], connId);
      } catch {
        return { ok: false, why: 'engine' };
      }
      return { ok: true, holder: l.holder };
    }).catch((): { ok: false; why: 'engine' } => ({ ok: false, why: 'engine' }));
  }

  /**
   * request.lease.enforce: the human enforces a PATH lease, whoever holds it (the request row, then
   * `lease.enforced{leaseId, gen, connId}`). A lease that is already enforced answers `changed: false` and writes
   * nothing. A known RESOURCE lease is the kernel's to enforce, at grant and for an untainted holder in a run mode other
   * than manual: one that is advisory stays advisory (`changed: false`, nothing written). An unknown resource is
   * `bad-target` (the engine's `lease.refused` row is written with the asker's connId on its envelope; it does not count
   * against the holder's row budget).
   */
  humanEnforce(leaseId: string, connId: string): Promise<{ ok: true; holder: string; gen: number; state: LeaseState; changed: boolean } | { ok: false; why: 'not-found' | 'bad-target' | 'engine' }> {
    type A = { ok: true; holder: string; gen: number; state: LeaseState; changed: boolean } | { ok: false; why: 'not-found' | 'bad-target' | 'engine' };
    return this.#enqueue(async (): Promise<A> => {
      const l = leaseById(this.engine.state, leaseId);
      if (!l) return { ok: false, why: 'not-found' };
      const { holder, gen } = l;
      const resource = 'resource' in l.target;
      const out = this.engine.enforce(leaseId, connId);
      if (out.answer.refused === 'bad-target') {
        // the human's own refusal: the row carries the asking connection on its envelope and is not counted against the
        // holder's refusal budget (the engine writes at most one per target a minute; requests.ts bounds the asker)
        await this.#commit(out.rows, connId).catch(() => undefined);
        return { ok: false, why: 'bad-target' };
      }
      if (!out.answer.ok) return { ok: false, why: 'not-found' };
      // a resource lease is never enforced by a request: it is `enforced` from its grant, or advisory by the holder's taint or run mode
      if (resource || !out.answer.changed) return { ok: true, holder, gen, state: l.state, changed: false };
      try {
        await this.#commit([{ kind: 'request.lease.enforce', payload: { leaseId }, session: holder }, ...out.rows], connId);
      } catch {
        return { ok: false, why: 'engine' };
      }
      const now = leaseById(this.engine.state, leaseId);
      return now && now.state === 'enforced' ? { ok: true, holder, gen: now.gen, state: 'enforced', changed: true } : { ok: false, why: 'engine' };
    }).catch((): A => ({ ok: false, why: 'engine' }));
  }
}

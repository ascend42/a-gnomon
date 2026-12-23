/**
 * @symbol #repo-room
 *
 * #repo-room fold (spec §3.10 RM1, 8.3:linked-sessions slice 8; G-ROOM-12's replay half): room state is a pure fold
 * of the kernel-signed `room.*` and `lease.*` rows, with no state of its own. A replay of the same rows rebuilds it
 * byte for byte (`roomsDigest`).
 *
 * A row counts only when its kind is one of the ten room rows, its principal is the kernel's, its payload passes
 * contracts `validateKindPayload` and its `at` is a time. Anything else is ignored, never repaired. A row with a
 * `seq` at or below the last one folded is ignored too, so observing a row twice changes nothing.
 *
 *   room.joined    the session is a participant of the repoId (lane, branch?, view). A room holds at most 64
 *                  participants; a join past that is ignored (the engine refuses it before any row).
 *   room.left      the participant leaves the roster. `drained`: its leases are KEPT, and it is held as `away` until
 *                  it joins again or its last lease ends. Every other reason: the fold removes no lease (see below).
 *   room.status    the participant's latest status (hash, bytes, tainted, at). The text is a blob, never here.
 *   room.lane      the lane's HEAD (and branch) as of the row; every participant on that lane takes the branch.
 *   room.overlap   kept for an hour, for the overlap rate cap (leases.ts).
 *   lease.taken    a lease enters (ignored past 32 per holder or 256 per room: caps refuse, never evict).
 *   lease.renewed  gen must be the held gen + 1; sets expiresAt.
 *   lease.enforced gen must be the held gen; an advisory path or known-resource lease becomes `enforced` and records
 *                  the human's connId. Ignored for an unknown resource.
 *   lease.released the lease leaves. NO LEASE LEAVES THE FOLD WITHOUT THIS ROW: a holder's exit does not remove its
 *                  leases here; the engine writes their `lease.released` rows.
 *   lease.refused  kept for 60 s, for the refusal rate cap.
 *
 * A room exists while it has a participant, an away holder or a lease, and is dropped with its rate memory when it
 * has none. What is NOT in a row is not in the fold: a participant's state (working, idle, waiting on the human),
 * its last turn activity, its taint and a lane's `churning` mark are live inputs the wiring feeds to leases.ts and
 * lanes.ts.
 */
import {
  ROOM_CAPS,
  ROOM_ROW_KINDS,
  canonicalJson,
  isKnownLeaseResource,
  validateKindPayload,
  type LeaseMode,
  type LeaseScope,
  type LeaseState,
  type LeaseTarget,
  type RoomLane,
  type RoomView,
} from '@a-company/gnomon-contracts';
import { laneKey } from './lanes.js';

/** The persistent rows the fold reads at boot (log.read kinds). */
export const ROOM_FOLD_KINDS: readonly string[] = Object.freeze([...ROOM_ROW_KINDS]);
/** How long a `lease.refused` row is remembered (the refusal rate cap's window). */
export const REFUSED_MEMORY_MS = 60_000;
/** How long a `room.overlap` row is remembered (the overlap rate cap's hour). */
export const OVERLAP_MEMORY_MS = 60 * 60_000;
/** Hard bounds of the two rate memories (the engine's caps keep them far below). */
const REFUSED_MEMORY_MAX = 512;
const OVERLAP_MEMORY_MAX = 512;

/** A committed log row, as the other kernel folds take it. */
export interface RoomRow {
  kind: string;
  principal?: string;
  /** the row's kernel time (ISO) */
  at: string;
  /** the row's log seq, when the reader has it (makes a second observe of the row a no-op) */
  seq?: number;
  payload?: unknown;
}

export interface FoldLease {
  leaseId: string;
  gen: number;
  holder: string;
  repoId: string;
  lane: RoomLane;
  target: LeaseTarget;
  scope: LeaseScope;
  mode: LeaseMode;
  state: LeaseState;
  expiresAt: string;
  /** the `lease.taken` row's time */
  takenAt: string;
  /** the time of the newest `lease.taken` or `lease.renewed` row of this lease (a lease call is turn activity) */
  touchedAt: string;
  noteHash?: string;
  /** the human connection that enforced it (`lease.enforced`); absent: enforced by the kernel at grant, or advisory */
  enforcedBy?: string;
}
export interface FoldStatus {
  textHash: string;
  bytes: number;
  tainted: boolean;
  at: string;
}
export interface FoldParticipant {
  hsid: string;
  repoId: string;
  lane: RoomLane;
  branch?: string;
  view: RoomView;
  joinedAt: string;
  resumed?: true;
  status?: FoldStatus;
}
/** A drained holder: off the roster, its leases kept. */
export interface FoldAway {
  hsid: string;
  lane: RoomLane;
  at: string;
}
export interface FoldLaneHead {
  lane: RoomLane;
  head: string;
  branch?: string;
  at: string;
}
export interface FoldRefusal {
  target: LeaseTarget;
  at: string;
}
export interface FoldOverlap {
  hsid: string;
  other: string;
  /** absent: the write landed on a path no row can carry */
  path?: string;
  /** the lease the write landed in; absent: another session's footprint */
  leaseId?: string;
  at: string;
}
export interface FoldRoom {
  repoId: string;
  /** join order */
  participants: Map<string, FoldParticipant>;
  away: Map<string, FoldAway>;
  /** grant order */
  leases: Map<string, FoldLease>;
  /** laneKey → the lane's HEAD as of its newest `room.lane` row */
  heads: Map<string, FoldLaneHead>;
  refused: FoldRefusal[];
  overlaps: FoldOverlap[];
}
export interface RoomsState {
  kernelPrincipal: string;
  rooms: Map<string, FoldRoom>;
  /** leaseId → repoId */
  leaseRoom: Map<string, string>;
  /** hsid → the repoId it is a participant of */
  hsidRoom: Map<string, string>;
  /** the highest seq folded (-1: none carried one) */
  lastSeq: number;
}

export function emptyRooms(kernelPrincipal: string): RoomsState {
  return { kernelPrincipal, rooms: new Map(), leaseRoom: new Map(), hsidRoom: new Map(), lastSeq: -1 };
}

const ms = (iso: string): number => Date.parse(iso);
const cloneLane = (l: RoomLane): RoomLane => (l.kind === 'main' ? { kind: 'main' } : { kind: 'wt', name: l.name ?? '' });
const cloneTarget = (t: LeaseTarget): LeaseTarget => ('path' in t ? { path: t.path } : { resource: t.resource });

function roomFor(s: RoomsState, repoId: string): FoldRoom {
  let r = s.rooms.get(repoId);
  if (!r) {
    r = { repoId, participants: new Map(), away: new Map(), leases: new Map(), heads: new Map(), refused: [], overlaps: [] };
    s.rooms.set(repoId, r);
  }
  return r;
}
function prune(s: RoomsState, r: FoldRoom): void {
  if (r.participants.size === 0 && r.away.size === 0 && r.leases.size === 0) s.rooms.delete(r.repoId);
}
/** The leases one session holds in a room, in grant order. */
export function leasesOf(r: FoldRoom, hsid: string): FoldLease[] {
  return [...r.leases.values()].filter((l) => l.holder === hsid);
}

/**
 * Fold one committed row into the state. Returns whether the row counted. Pure in (state, row): no clock, no file
 * system, no platform.
 */
export function observeRoomRow(s: RoomsState, row: RoomRow): boolean {
  if (!ROOM_FOLD_KINDS.includes(row.kind) || row.principal !== s.kernelPrincipal) return false;
  if (typeof row.at !== 'string' || !Number.isFinite(ms(row.at))) return false;
  if (row.seq !== undefined) {
    if (!Number.isSafeInteger(row.seq) || row.seq <= s.lastSeq) return false;
  }
  if (validateKindPayload(row.kind, row.payload).length) return false;
  const counted = apply(s, row.kind, row.payload as Record<string, unknown>, row.at);
  if (counted && row.seq !== undefined) s.lastSeq = row.seq;
  return counted;
}

function apply(s: RoomsState, kind: string, p: Record<string, unknown>, at: string): boolean {
  switch (kind) {
    case 'room.joined': {
      const { hsid, repoId, lane, branch, view, resumed } = p as { hsid: string; repoId: string; lane: RoomLane; branch?: string; view: RoomView; resumed?: true };
      const existing = s.rooms.get(repoId);
      if (existing && !existing.participants.has(hsid) && existing.participants.size >= ROOM_CAPS.participants) return false;
      const was = s.hsidRoom.get(hsid);
      if (was !== undefined && was !== repoId) {
        const old = s.rooms.get(was);
        if (old) {
          old.participants.delete(hsid);
          prune(s, old);
        }
      }
      const r = roomFor(s, repoId);
      // the join read the lane's HEAD itself: its branch is the newest fact for this participant
      r.participants.delete(hsid);
      r.participants.set(hsid, { hsid, repoId, lane: cloneLane(lane), ...(branch !== undefined ? { branch } : {}), view, joinedAt: at, ...(resumed === true ? { resumed: true } : {}) });
      r.away.delete(hsid);
      s.hsidRoom.set(hsid, repoId);
      return true;
    }
    case 'room.left': {
      const { hsid, repoId, reason } = p as { hsid: string; repoId: string; reason: string };
      const r = s.rooms.get(repoId);
      if (!r) return false;
      const part = r.participants.get(hsid);
      if (!part && !r.away.has(hsid)) return false;
      if (part) {
        r.participants.delete(hsid);
        if (s.hsidRoom.get(hsid) === repoId) s.hsidRoom.delete(hsid);
      }
      if (reason === 'drained' && part && leasesOf(r, hsid).length > 0) r.away.set(hsid, { hsid, lane: cloneLane(part.lane), at });
      else if (reason !== 'drained') r.away.delete(hsid);
      prune(s, r);
      return true;
    }
    case 'room.status': {
      const { hsid, repoId, textHash, bytes, tainted } = p as { hsid: string; repoId: string; textHash: string; bytes: number; tainted: boolean };
      const part = s.rooms.get(repoId)?.participants.get(hsid);
      if (!part) return false;
      part.status = { textHash, bytes, tainted, at };
      return true;
    }
    case 'room.lane': {
      const { repoId, lane, to, branch } = p as { repoId: string; lane: RoomLane; to: string; branch?: string };
      const r = s.rooms.get(repoId);
      if (!r) return false;
      const k = laneKey(lane);
      r.heads.set(k, { lane: cloneLane(lane), head: to, ...(branch !== undefined ? { branch } : {}), at });
      for (const part of r.participants.values()) {
        if (laneKey(part.lane) !== k) continue;
        if (branch !== undefined) part.branch = branch;
        else delete part.branch;
      }
      return true;
    }
    case 'room.overlap': {
      const { repoId, hsid, other, path, leaseId } = p as { repoId: string; hsid: string; other: string; path?: string; leaseId?: string };
      const r = s.rooms.get(repoId);
      if (!r) return false;
      const now = ms(at);
      r.overlaps = r.overlaps.filter((o) => now - ms(o.at) < OVERLAP_MEMORY_MS);
      r.overlaps.push({ hsid, other, ...(path !== undefined ? { path } : {}), ...(leaseId !== undefined ? { leaseId } : {}), at });
      while (r.overlaps.length > OVERLAP_MEMORY_MAX) r.overlaps.shift();
      return true;
    }
    case 'lease.taken': {
      const { leaseId, gen, holder, repoId, lane, target, scope, mode, state, expiresAt, noteHash } = p as unknown as Omit<FoldLease, 'takenAt' | 'touchedAt' | 'enforcedBy'>;
      if (s.leaseRoom.has(leaseId)) return false;
      const existing = s.rooms.get(repoId);
      if (existing && (existing.leases.size >= ROOM_CAPS.leasesPerRoom || leasesOf(existing, holder).length >= ROOM_CAPS.leasesPerParticipant)) return false;
      const r = roomFor(s, repoId);
      r.leases.set(leaseId, { leaseId, gen, holder, repoId, lane: cloneLane(lane), target: cloneTarget(target), scope, mode, state, expiresAt, takenAt: at, touchedAt: at, ...(noteHash !== undefined ? { noteHash } : {}) });
      s.leaseRoom.set(leaseId, repoId);
      return true;
    }
    case 'lease.renewed': {
      const { leaseId, gen, expiresAt } = p as { leaseId: string; gen: number; expiresAt: string };
      const l = leaseById(s, leaseId);
      if (!l || gen !== l.gen + 1) return false;
      l.gen = gen;
      l.expiresAt = expiresAt;
      l.touchedAt = at;
      return true;
    }
    case 'lease.enforced': {
      const { leaseId, gen, connId } = p as { leaseId: string; gen: number; connId: string };
      const l = leaseById(s, leaseId);
      if (!l || gen !== l.gen || l.enforcedBy !== undefined) return false;
      // nothing in the kernel reads an unknown resource, so it is never enforced
      if ('resource' in l.target && !isKnownLeaseResource(l.target.resource)) return false;
      l.state = 'enforced';
      l.enforcedBy = connId;
      return true;
    }
    case 'lease.released': {
      const { leaseId } = p as { leaseId: string };
      const repoId = s.leaseRoom.get(leaseId);
      const r = repoId === undefined ? undefined : s.rooms.get(repoId);
      const l = r?.leases.get(leaseId);
      if (!r || !l) return false;
      r.leases.delete(leaseId);
      s.leaseRoom.delete(leaseId);
      if (r.away.has(l.holder) && leasesOf(r, l.holder).length === 0) r.away.delete(l.holder);
      prune(s, r);
      return true;
    }
    case 'lease.refused': {
      const { repoId, target } = p as { repoId: string; target: LeaseTarget };
      const r = s.rooms.get(repoId);
      if (!r) return false;
      const now = ms(at);
      r.refused = r.refused.filter((x) => now - ms(x.at) < REFUSED_MEMORY_MS);
      r.refused.push({ target: cloneTarget(target), at });
      while (r.refused.length > REFUSED_MEMORY_MAX) r.refused.shift();
      return true;
    }
    default:
      return false;
  }
}

export function leaseById(s: RoomsState, leaseId: string): FoldLease | undefined {
  const repoId = s.leaseRoom.get(leaseId);
  return repoId === undefined ? undefined : s.rooms.get(repoId)?.leases.get(leaseId);
}
/** The room a session is a participant of, with its entry; undefined when it has none. */
export function roomOfSession(s: RoomsState, hsid: string): { room: FoldRoom; participant: FoldParticipant } | undefined {
  const repoId = s.hsidRoom.get(hsid);
  const room = repoId === undefined ? undefined : s.rooms.get(repoId);
  const participant = room?.participants.get(hsid);
  return room && participant ? { room, participant } : undefined;
}

/** Fold rows (in log order) into a fresh state. */
export function foldRoomRows(rows: Iterable<RoomRow>, kernelPrincipal: string): RoomsState {
  const s = emptyRooms(kernelPrincipal);
  for (const r of rows) observeRoomRow(s, r);
  return s;
}

/** The whole state as plain data: rooms by repoId, participants in join order, leases in grant order. */
export function snapshotRooms(s: RoomsState): Record<string, unknown> {
  return {
    rooms: [...s.rooms.values()]
      .sort((a, b) => (a.repoId < b.repoId ? -1 : a.repoId > b.repoId ? 1 : 0))
      .map((r) => ({
        repoId: r.repoId,
        participants: [...r.participants.values()].map((x) => structuredClone(x)),
        away: [...r.away.values()].map((x) => structuredClone(x)),
        leases: [...r.leases.values()].map((x) => structuredClone(x)),
        heads: [...r.heads.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, h]) => structuredClone(h)),
        refused: r.refused.map((x) => structuredClone(x)),
        overlaps: r.overlaps.map((x) => structuredClone(x)),
      })),
  };
}

/** The canonical bytes of the state: two folds of the same rows give the same string (RM1). */
export function roomsDigest(s: RoomsState): string {
  return canonicalJson(snapshotRooms(s));
}

/** The fold as the daemon holds it: seeded from the log at boot, then fed every commit. */
export class RoomFold {
  readonly state: RoomsState;

  constructor(kernelPrincipal: string) {
    this.state = emptyRooms(kernelPrincipal);
  }

  /** Boot: fold the room rows read from the log, in seq order. */
  seed(rows: Iterable<RoomRow>): void {
    for (const r of rows) observeRoomRow(this.state, r);
  }

  /** One committed row. Only the kernel's own, well-formed rows count. */
  observe(row: RoomRow): boolean {
    return observeRoomRow(this.state, row);
  }

  snapshot(): Record<string, unknown> {
    return snapshotRooms(this.state);
  }

  digest(): string {
    return roomsDigest(this.state);
  }
}

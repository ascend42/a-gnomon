/**
 * @symbol #repo-room
 *
 * #repo-room lanes (spec §3.10 "Reading HEAD", 8.3:linked-sessions slice 7; Aegis block 5): what a lane's HEAD holds,
 * and when a move of it becomes a `room.lane` row.
 *
 * READING HEAD. A session can write its own `.git/HEAD`, so the file is agent-influenced:
 *   - it is read through manifest/layers.ts `readGitPointer` (the kernel's one bounded pointer read): opened
 *     O_RDONLY | O_NOFOLLOW | O_NONBLOCK, the DESCRIPTOR is fstat'd, only a regular file of at most 4096 bytes is
 *     accepted, and the bytes come from that descriptor. A FIFO never blocks and is not read; a symlink is refused;
 *   - the content is accepted only as `ref: refs/heads/<name>`, with a name git itself would accept
 *     (`gitWouldAcceptBranch`), or a 40 or 64 hex commit id, with at most one trailing newline. Anything else is
 *     refused (`bad-content`);
 *   - a branch the room can name is a plain ref name (contracts ROOM_BRANCH_PATTERN, at most 80 characters) that the
 *     §4.5 display sanitizer leaves unchanged and unflagged. Any other name git accepts (`feature/#1`, a long or a
 *     non-ASCII name) reads as the fixed head ROOM_HEAD_UNNAMED with no branch: the lane is no longer said to be on
 *     the branch it left, and no text of the name is kept. A move between two such branches is no move.
 * `readHead` never throws.
 *
 * THE RATE RULE. `fs.watch` is a trigger only and belongs to the wiring (slice 11): the wiring calls `laneMoved`
 * with what `readHead` returned and the kernel clock, appends the row it gets back, and asks `laneNextDeadline` when
 * to call `laneFlush`. Nothing here starts a watcher or a timer.
 *   - at most ONE `room.lane` row per lane per LANE_ROW_MIN_GAP_MS (10 s). Moves inside the window are coalesced:
 *     the newest head is kept, and the next row goes from the last WRITTEN head to it. A lane that moved back to the
 *     written head writes nothing;
 *   - at most LANE_ROWS_PER_HOUR (60) rows per room per rolling hour. Past that the lane is marked `churning` and
 *     nothing is written; the newest head is still kept, and the lane leaves `churning` with its next row, once the
 *     hour has room;
 *   - a lane with no known head (never read, or its HEAD was refused) takes the first good head as its baseline and
 *     writes nothing: a row needs both `from` and `to`.
 * The state is seeded from the log (`laneRateObserve` on each kernel `room.lane` row) and from each join
 * (`laneBaseline`), so the caps hold across a restart. `churning` and the coalesced head are not in any row.
 */
import {
  ROOM_HEAD_COMMIT_PATTERN,
  ROOM_HEAD_REF_PREFIX,
  ROOM_HEAD_UNNAMED,
  ROOM_TEXT_MAX,
  isRoomBranch,
  isRoomHead,
  isRoomText,
  sanitizeDisplayText,
  validateKindPayload,
  type RoomLane,
} from '@a-company/gnomon-contracts';
import { GIT_POINTER_MAX, readGitPointer } from '../manifest/layers.js';

/** The most HEAD may hold (spec §3.10): the kernel's git pointer bound. */
export const HEAD_MAX_BYTES = GIT_POINTER_MAX;
/** One `room.lane` row per lane per this long; moves between are coalesced into the next row. */
export const LANE_ROW_MIN_GAP_MS = 10_000;
/** `room.lane` rows per room per rolling hour; past it the lane is `churning`. */
export const LANE_ROWS_PER_HOUR = 60;
export const LANE_HOUR_MS = 60 * 60_000;

/** A row the kernel is to append (the room modules never append). */
export interface RoomRowDraft {
  kind: string;
  payload: Record<string, unknown>;
  /** the session the row is about, for the envelope (absent: a row about a lane or a room) */
  session?: string;
}

/** `main`, or `wt:<name>`: the one text key of a lane. */
export function laneKey(lane: RoomLane): string {
  return lane.kind === 'main' ? 'main' : `wt:${lane.name ?? ''}`;
}
export function sameLane(a: RoomLane, b: RoomLane): boolean {
  return laneKey(a) === laneKey(b);
}

/** Agent-influenced display text the room may carry: single-line, capped, and unchanged and unflagged by the §4.5 sanitizer. */
export function isCleanRoomText(v: unknown, max: number): v is string {
  if (!isRoomText(v, max)) return false;
  const s = sanitizeDisplayText(v);
  return s.text === v && s.flags.length === 0;
}

export type HeadRefusal = 'unreadable' | 'bad-content';
export type HeadRead =
  /** `head` is `refs/heads/<branch>` (then `branch` is set), a commit id (detached: no branch) or ROOM_HEAD_UNNAMED (no branch) */
  { ok: true; head: string; branch?: string } | { ok: false; why: HeadRefusal };

/**
 * Would git take `name` as a branch (`git check-ref-format --branch`, without the `@{-N}` forms)? Pure. No component
 * starts with `.`, ends with `.lock` or is empty; no `..`, `@{`, control character, DEL, space or any of `~^:?*[\`; no
 * trailing `.`; not `@`; no leading `-`. A text with a lone surrogate or U+FFFD (bytes that are no UTF-8) is passed on:
 * git takes any bytes.
 */
export function gitWouldAcceptBranch(name: string): boolean {
  // eslint-disable-next-line no-control-regex
  if (name === '' || name === '@' || name.startsWith('-') || name.endsWith('.') || /[\u0000-\u0020\u007f~^:?*[\\]|\.\.|@\{/.test(name)) return false;
  return name.split('/').every((c) => c !== '' && !c.startsWith('.') && !c.endsWith('.lock'));
}

/** The content rule alone (pure): `ref: refs/heads/<name git accepts>` or a 40 or 64 hex id, at most one trailing newline. */
export function parseHead(text: string): HeadRead {
  const body = text.endsWith('\n') ? text.slice(0, -1) : text;
  if (ROOM_HEAD_COMMIT_PATTERN.test(body)) return { ok: true, head: body };
  const prefix = `ref: ${ROOM_HEAD_REF_PREFIX}`;
  if (!body.startsWith(prefix)) return { ok: false, why: 'bad-content' };
  const branch = body.slice(prefix.length);
  if (!gitWouldAcceptBranch(branch)) return { ok: false, why: 'bad-content' };
  if (!isRoomBranch(branch) || !isCleanRoomText(branch, ROOM_TEXT_MAX.branch)) return { ok: true, head: ROOM_HEAD_UNNAMED };
  return { ok: true, head: `${ROOM_HEAD_REF_PREFIX}${branch}`, branch };
}

/** Read one lane's HEAD file (see the header). Never throws and never blocks. */
export function readHead(headPath: string): HeadRead {
  let text: string;
  try {
    text = readGitPointer(headPath, HEAD_MAX_BYTES);
  } catch {
    return { ok: false, why: 'unreadable' };
  }
  return parseHead(text);
}

/* ── the room.lane rate rule ──────────────────────────────────────────────────────────────────────────────────── */

interface LaneRate {
  repoId: string;
  lane: RoomLane;
  /** the last WRITTEN head (a row's `to`), or the baseline; null: not known yet */
  head: string | null;
  /** the kernel time of this lane's last row; null: none */
  lastRowAt: number | null;
  /** the newest head not yet in a row; null: nothing waits */
  pending: string | null;
  churning: boolean;
}
export interface LaneRateState {
  lanes: Map<string, LaneRate>;
  /** repoId → the kernel times of its rows inside the last hour, oldest first */
  rooms: Map<string, number[]>;
}
export function createLaneRate(): LaneRateState {
  return { lanes: new Map(), rooms: new Map() };
}

const rateKey = (repoId: string, lane: RoomLane): string => `${repoId}\u0000${laneKey(lane)}`;
function hourOf(s: LaneRateState, repoId: string, now: number): number[] {
  const kept = (s.rooms.get(repoId) ?? []).filter((t) => now - t < LANE_HOUR_MS);
  if (kept.length) s.rooms.set(repoId, kept);
  else s.rooms.delete(repoId);
  return kept;
}
function entry(s: LaneRateState, repoId: string, lane: RoomLane): LaneRate {
  const k = rateKey(repoId, lane);
  let e = s.lanes.get(k);
  if (!e) {
    e = { repoId, lane: lane.kind === 'main' ? { kind: 'main' } : { kind: 'wt', name: lane.name ?? '' }, head: null, lastRowAt: null, pending: null, churning: false };
    s.lanes.set(k, e);
  }
  return e;
}
const branchOfHead = (head: string): string | undefined => (head.startsWith(ROOM_HEAD_REF_PREFIX) ? head.slice(ROOM_HEAD_REF_PREFIX.length) : undefined);

/** When this lane may write its next row: the later of its own 10 s gap and the room's hour having room. */
function dueAt(s: LaneRateState, e: LaneRate, now: number): number {
  const hour = hourOf(s, e.repoId, now);
  const gap = e.lastRowAt === null ? now : e.lastRowAt + LANE_ROW_MIN_GAP_MS;
  const room = hour.length >= LANE_ROWS_PER_HOUR ? hour[hour.length - LANE_ROWS_PER_HOUR]! + LANE_HOUR_MS : now;
  return Math.max(gap, room);
}

function writeRow(s: LaneRateState, e: LaneRate, to: string, now: number): RoomRowDraft {
  const branch = branchOfHead(to);
  const row: RoomRowDraft = { kind: 'room.lane', payload: { repoId: e.repoId, lane: { ...e.lane }, from: e.head!, to, ...(branch !== undefined ? { branch } : {}) } };
  e.head = to;
  e.pending = null;
  e.churning = false;
  e.lastRowAt = now;
  s.rooms.set(e.repoId, [...hourOf(s, e.repoId, now), now]);
  return row;
}

/** A join: the lane's head as the join read it, taken as the baseline when the lane has none (no row). */
export function laneBaseline(s: LaneRateState, repoId: string, lane: RoomLane, head: string | null): void {
  const e = entry(s, repoId, lane);
  if (e.head === null && head !== null && isRoomHead(head)) e.head = head;
}

export type LaneMoveWhy = 'written' | 'same' | 'baseline' | 'coalesced' | 'churning' | 'refused';
export interface LaneMove {
  /** the row to append, or null (see `why`) */
  row: RoomRowDraft | null;
  why: LaneMoveWhy;
  churning: boolean;
  /** when `laneFlush` will have a row for this lane; null: nothing waits */
  dueAt: number | null;
}

/**
 * The trigger fired for a lane and `readHead` gave `read`; `now` is the kernel clock (ms). Pure in the state and the
 * clock. A refused HEAD changes nothing.
 */
export function laneMoved(s: LaneRateState, o: { repoId: string; lane: RoomLane; read: HeadRead; now: number }): LaneMove {
  const e = entry(s, o.repoId, o.lane);
  if (!o.read.ok || !isRoomHead(o.read.head)) return { row: null, why: 'refused', churning: e.churning, dueAt: e.pending !== null ? dueAt(s, e, o.now) : null };
  const head = o.read.head;
  if (e.head === null) {
    e.head = head;
    return { row: null, why: 'baseline', churning: false, dueAt: null };
  }
  if (head === e.head) {
    // back on the written head: nothing waits any more
    e.pending = null;
    e.churning = false;
    return { row: null, why: 'same', churning: false, dueAt: null };
  }
  const hour = hourOf(s, o.repoId, o.now);
  if (hour.length >= LANE_ROWS_PER_HOUR) {
    e.pending = head;
    e.churning = true;
    return { row: null, why: 'churning', churning: true, dueAt: dueAt(s, e, o.now) };
  }
  if (e.lastRowAt !== null && o.now - e.lastRowAt < LANE_ROW_MIN_GAP_MS) {
    e.pending = head;
    return { row: null, why: 'coalesced', churning: e.churning, dueAt: dueAt(s, e, o.now) };
  }
  return { row: writeRow(s, e, head, o.now), why: 'written', churning: false, dueAt: null };
}

/** The rows of every lane whose coalesced move is due at `now`, oldest lane first. */
export function laneFlush(s: LaneRateState, now: number): RoomRowDraft[] {
  const out: RoomRowDraft[] = [];
  for (const e of s.lanes.values()) {
    if (e.pending === null || e.head === null) continue;
    if (dueAt(s, e, now) > now) continue;
    out.push(writeRow(s, e, e.pending, now));
  }
  return out;
}

/** The earliest time `laneFlush` will have a row, or null (log-derived: the wiring arms one unref'd timer from it). */
export function laneNextDeadline(s: LaneRateState, now: number): number | null {
  let next: number | null = null;
  for (const e of s.lanes.values()) {
    if (e.pending === null || e.head === null) continue;
    const d = dueAt(s, e, now);
    if (next === null || d < next) next = d;
  }
  return next;
}

/** Is the lane past the room's hourly cap with a move it could not write? */
export function laneChurning(s: LaneRateState, repoId: string, lane: RoomLane): boolean {
  return s.lanes.get(rateKey(repoId, lane))?.churning === true;
}

/** Boot and every commit: a kernel `room.lane` row sets the lane's written head and counts in the room's hour. */
export function laneRateObserve(s: LaneRateState, row: { kind: string; principal?: string; at: string; payload?: unknown }, kernelPrincipal: string): void {
  if (row.kind !== 'room.lane' || row.principal !== kernelPrincipal) return;
  if (validateKindPayload('room.lane', row.payload).length) return;
  const at = Date.parse(row.at);
  if (!Number.isFinite(at)) return;
  const p = row.payload as { repoId: string; lane: RoomLane; to: string };
  const e = entry(s, p.repoId, p.lane);
  // the row this state wrote itself (a lane never has two rows inside one gap): already counted
  if (e.lastRowAt !== null && e.head === p.to && Math.abs(at - e.lastRowAt) < LANE_ROW_MIN_GAP_MS) return;
  e.head = p.to;
  if (e.pending === p.to) e.pending = null;
  if (e.lastRowAt === null || at > e.lastRowAt) e.lastRowAt = at;
  const times = s.rooms.get(p.repoId) ?? [];
  if (!times.includes(at)) s.rooms.set(p.repoId, [...times, at].sort((a, b) => a - b));
}

/** The room emptied, or a lane has no participant left: drop what is held for it (bounded memory). */
export function laneForget(s: LaneRateState, repoId: string, lane?: RoomLane): void {
  if (lane !== undefined) {
    s.lanes.delete(rateKey(repoId, lane));
    return;
  }
  for (const [k, e] of s.lanes) if (e.repoId === repoId) s.lanes.delete(k);
  s.rooms.delete(repoId);
}

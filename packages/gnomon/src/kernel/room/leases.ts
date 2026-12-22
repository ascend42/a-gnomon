/**
 * @symbol #repo-room
 *
 * #repo-room leases (spec §3.10 "Lease semantics" and "Where the kernel acts", `$cowork-lease`, `^lease-holder`;
 * 8.3:linked-sessions slice 9): the lease engine. Pure functions over the fold's state (fold.ts), and `RoomEngine`,
 * a small stateful wrapper that holds the fold and the live inputs no row carries.
 *
 * THE ENGINE NEVER APPENDS. Every operation returns `{rows, answer}`: the rows the kernel is to append, in order,
 * and the answer for the caller. The wiring (slice 10) runs one operation at a time: it appends the rows, feeds each
 * committed row back through `observe`, and only then answers. State changes ONLY by observing a row, so a replay of
 * the log rebuilds it, and no lease leaves the fold without a `lease.released` row.
 *
 * Targets. A path is repo-relative, NFC and case-folded on darwin (`canonLeasePath`; the ROW carries that key), a
 * file or a subtree written with one trailing slash. No globs: `*` is a plain character and overlap is a prefix
 * test. A resource name matches [a-z0-9-]{1,40}; git, install, build have lane scope, tests-full, paradigm-commit,
 * release repo scope, any other name lane scope.
 * State. EVERY path lease an agent takes is `advisory`. Only `enforceLease` (the human's request.lease.enforce)
 * makes one `enforced`. A known resource is `enforced` at grant for an untainted holder; an unknown resource and
 * every lease of a tainted holder is `advisory`; enforce on an unknown resource refuses `bad-target`.
 * TTL. Paths 5..240 minutes, default 60; resources 1..15, default 5; out of range refuses (`bad-params`).
 * Overlap. Same lane (or same repo, for a repo-scope resource): exclusive against anything is a conflict, shared
 * with shared is granted. Paths in different lanes are granted and listed in `mergeRisk`. The holder's own overlap
 * merges and renews. `takeLeases` is all or nothing over 1..16 targets.
 * Holding back. `noteBlocked(leaseId)` records that a lease caused a `leased` refusal or a land wait. Its holder
 * then cannot renew it, nor retake that target once it ended, until another participant has held the target or
 * LEASE_COOLDOWN_MS (5 minutes) have passed since it ended (`lease.refused{why:'cooldown'}`).
 * Caps refuse, never evict: 32 leases per participant, 256 per room, 64 participants per room.
 * Expiry. TTL (`expired`), the holder's exit and the boot orphan sweep (`holder-exited`), the human (`human`), the
 * holder (`released`). A holder with no turn activity for LEASE_STALE_MS (20 minutes) is stale: its lease is still
 * in the fold and shown, and stops blocking; a holder with a PENDING CARD is never stale. Taking over a stale lease
 * writes `lease.released{reason:'idle'}` first. A drain keeps leases; a refused resume releases them.
 * Timers. `nextDeadline` and `expireLeases` are pure functions of the state and a clock; nothing here arms a timer.
 *
 * Live inputs (never in a row; the wiring feeds them, see RoomEngine): a session's last turn activity, whether it
 * has a pending card, whether it is tainted, the footprints, and which lease caused a refusal.
 *
 * RM4 / RM5. Nothing here makes a write pass, and the only answers that stop another session are `checkWrite`'s
 * deny (a HUMAN-enforced path lease), `checkGit` (an enforced `git` lease) and `checkLand`.
 */
import {
  LEASE_KNOWN_RESOURCES,
  LEASE_MODES,
  LEASE_RESOURCE_PATTERN,
  LEASE_TTL_MIN,
  ROOM_CAPS,
  ROOM_LEFT_REASONS,
  ROOM_VIEWS,
  isKnownLeaseResource,
  isLeasePath,
  isPlainObject,
  isRoomBranch,
  isRoomFilePath,
  ulid,
  type LeaseMode,
  type LeaseScope,
  type LeaseState,
  type LeaseTarget,
  type RoomLane,
  type RoomParticipantState,
  type RoomView,
} from '@a-company/gnomon-contracts';
import { RoomFold, leaseById, leasesOf, roomOfSession, type FoldLease, type FoldOverlap, type FoldRoom, type RoomRow, type RoomsState } from './fold.js';
import { pathKey } from './footprint.js';
import { sameLane, type RoomRowDraft } from './lanes.js';

/** A holder with no turn activity for this long is stale. */
export const LEASE_STALE_MS = 20 * 60_000;
/** How long a held-back holder waits after its lease ended. */
export const LEASE_COOLDOWN_MS = 5 * 60_000;
/** One `lease.refused` per target per this long. */
export const LEASE_REFUSED_GAP_MS = 60_000;
/** One `room.overlap` per (hsid, other, path) per this long. */
export const OVERLAP_GAP_MS = 10 * 60_000;
/** `room.overlap` rows per room per rolling hour. */
export const OVERLAPS_PER_HOUR = 60;
export const OVERLAP_HOUR_MS = 60 * 60_000;
/** Hold-back marks kept (bounded memory; the oldest falls out). */
export const COOLDOWN_MARKS_MAX = 1024;

export type { RoomRowDraft };
export interface Outcome<A> {
  /** the rows to append, in this order */
  rows: RoomRowDraft[];
  answer: A;
}

/** What the wiring knows of a session that no row carries. */
export interface HolderLive {
  /** kernel time (ms) of its last turn activity; null: none seen since this kernel started */
  lastActiveAt: number | null;
  /** a card of this session is waiting on the human (then it is never stale) */
  pendingCard: boolean;
  /** a turn is running */
  working?: boolean;
}
export interface LeaseCtx {
  /** the kernel clock (ms) */
  now: number;
  live?: (hsid: string) => HolderLive | undefined;
  /** default process.platform; 'darwin' folds case */
  platform?: string;
  /** default `lease:<ULID>` */
  mintLeaseId?: () => string;
  cooldowns?: CooldownState;
  /** did this session's file tools write the path (footprint.ts `Footprints.has`)? */
  footprintHas?: (hsid: string, relPath: string) => boolean;
  /**
   * Lane-aware form (the service gives it): did this session's file tools write the path IN THIS LANE? A session can
   * write a file of a lane it does not stand in (a kernel worktree under its folder), so with this set the footprint
   * of every full-view participant is asked, whatever lane it stands in.
   */
  footprintIn?: (hsid: string, relPath: string, lane: RoomLane) => boolean;
}

const ms = (iso: string): number => Date.parse(iso);
const iso = (t: number): string => new Date(t).toISOString();
const platformOf = (ctx: { platform?: string }): string => ctx.platform ?? process.platform;

/* ── targets ──────────────────────────────────────────────────────────────────────────────────────────────────── */

/** A path target as a lease row carries it: NFC, case-folded on darwin, a file or a subtree with one trailing slash. Null: not one. */
export function canonLeasePath(v: unknown, platform: string = process.platform): string | null {
  if (typeof v !== 'string') return null;
  const k = pathKey(v, platform);
  return isLeasePath(k) ? k : null;
}
/** A target of the closed shape, canonical; null for anything else (refused `bad-target` before any row). */
export function canonTarget(v: unknown, platform: string = process.platform): LeaseTarget | null {
  if (!isPlainObject(v)) return null;
  const keys = Object.keys(v);
  if (keys.length !== 1) return null;
  if (keys[0] === 'path') {
    const p = canonLeasePath(v.path, platform);
    return p === null ? null : { path: p };
  }
  if (keys[0] === 'resource') return typeof v.resource === 'string' && LEASE_RESOURCE_PATTERN.test(v.resource) ? { resource: v.resource } : null;
  return null;
}
const stem = (p: string): string => (p.endsWith('/') ? p.slice(0, -1) : p);
/** Does the lease path `a` cover `b` (both canonical)? A subtree covers itself and everything under it; a file only itself. */
export function pathCovers(a: string, b: string): boolean {
  const x = stem(a);
  const y = stem(b);
  if (a.endsWith('/')) return y === x || y.startsWith(`${x}/`);
  return !b.endsWith('/') && y === x;
}
/** The prefix test: one covers the other. */
export function pathsOverlap(a: string, b: string): boolean {
  return pathCovers(a, b) || pathCovers(b, a);
}
export function targetKey(t: LeaseTarget): string {
  return 'path' in t ? `p:${t.path}` : `r:${t.resource}`;
}
/** A path lease and an unknown or lane resource cover the holder's lane; tests-full, paradigm-commit, release the repo. */
export function scopeOfTarget(t: LeaseTarget): LeaseScope {
  return 'resource' in t && (LEASE_KNOWN_RESOURCES.repo as readonly string[]).includes(t.resource) ? 'repo' : 'lane';
}
/** A lease's state at grant (RM3). */
export function stateAtGrant(t: LeaseTarget, tainted: boolean): LeaseState {
  return 'resource' in t && isKnownLeaseResource(t.resource) && !tainted ? 'enforced' : 'advisory';
}
/** The TTL in ms for a target kind, or null when `ttlMin` is out of its range. */
export function ttlMsOf(t: LeaseTarget, ttlMin: number | undefined): number | null {
  const b = 'path' in t ? LEASE_TTL_MIN.path : LEASE_TTL_MIN.resource;
  const m = ttlMin ?? b.default;
  return Number.isSafeInteger(m) && m >= b.min && m <= b.max ? m * 60_000 : null;
}
/**
 * A STORED target against a target asked about, both by today's key. A lease row carries the key of the kernel that wrote
 * it, and one written under a narrower folding must cover what it covered then; the row itself is left as it is.
 */
const keyed = (t: LeaseTarget, platform: string): LeaseTarget => ('path' in t ? { path: pathKey(t.path, platform) } : t);
const covers = (a: LeaseTarget, b: LeaseTarget): boolean => ('path' in a && 'path' in b ? pathCovers(a.path, b.path) : 'resource' in a && 'resource' in b && a.resource === b.resource);
/** Do the lease and a target asked for on `lane` compete (same lane and overlapping paths, or the same resource in its scope)? */
function competes(l: FoldLease, lane: RoomLane, t: LeaseTarget, platform: string): boolean {
  if ('path' in l.target && 'path' in t) return sameLane(l.lane, lane) && pathsOverlap(pathKey(l.target.path, platform), pathKey(t.path, platform));
  if ('resource' in l.target && 'resource' in t) return l.target.resource === t.resource && (l.scope === 'repo' || sameLane(l.lane, lane));
  return false;
}

/* ── liveness ─────────────────────────────────────────────────────────────────────────────────────────────────── */

const expired = (l: FoldLease, now: number): boolean => ms(l.expiresAt) <= now;
const holderGone = (r: FoldRoom, l: FoldLease): boolean => !r.participants.has(l.holder) && !r.away.has(l.holder);

/** The newest sign of life of a holder: its join (or its drain), its lease calls, and the turn activity the wiring fed. */
export function lastActiveOf(r: FoldRoom, hsid: string, ctx: Pick<LeaseCtx, 'live'>): number {
  const base = r.participants.get(hsid)?.joinedAt ?? r.away.get(hsid)?.at;
  let last = base === undefined ? Number.NEGATIVE_INFINITY : ms(base);
  for (const l of r.leases.values()) if (l.holder === hsid) last = Math.max(last, ms(l.touchedAt));
  const fed = ctx.live?.(hsid)?.lastActiveAt;
  return typeof fed === 'number' ? Math.max(last, fed) : last;
}
/** Is the lease's holder stale (no turn activity for 20 minutes, and no pending card)? A stale lease stops blocking. */
export function leaseStale(r: FoldRoom, l: FoldLease, ctx: Pick<LeaseCtx, 'now' | 'live'>): boolean {
  if (ctx.live?.(l.holder)?.pendingCard === true) return false;
  return ctx.now - lastActiveOf(r, l.holder, ctx) >= LEASE_STALE_MS;
}
/** A participant's state for the roster, from the live inputs. */
export function participantStateOf(r: FoldRoom, hsid: string, ctx: Pick<LeaseCtx, 'live'>): { state: RoomParticipantState; lastActiveAt: string } {
  const h = ctx.live?.(hsid);
  const last = lastActiveOf(r, hsid, ctx);
  return { state: h?.pendingCard ? 'waiting-on-human' : h?.working ? 'working' : 'idle', lastActiveAt: iso(Number.isFinite(last) ? last : 0) };
}

/* ── rows ─────────────────────────────────────────────────────────────────────────────────────────────────────── */

const releasedRow = (l: FoldLease, reason: 'released' | 'expired' | 'holder-exited' | 'idle' | 'human'): RoomRowDraft => ({ kind: 'lease.released', payload: { leaseId: l.leaseId, gen: l.gen, reason }, session: l.holder });
const cloneLane = (l: RoomLane): RoomLane => (l.kind === 'main' ? { kind: 'main' } : { kind: 'wt', name: l.name ?? '' });

/** One `lease.refused` row, or none when the target had one inside the last 60 s (also inside this outcome). */
function refusedRows(r: FoldRoom, holder: string, target: LeaseTarget, why: 'conflict' | 'cap' | 'cooldown' | 'bad-target', against: readonly string[], now: number, seen: Set<string>): RoomRowDraft[] {
  const k = targetKey(target);
  if (seen.has(k) || r.refused.some((x) => targetKey(x.target) === k && now - ms(x.at) < LEASE_REFUSED_GAP_MS)) return [];
  seen.add(k);
  return [{ kind: 'lease.refused', payload: { holder, repoId: r.repoId, target: { ...target }, why, against: [...new Set(against)].slice(0, ROOM_CAPS.leasesPerRoom) }, session: holder }];
}

/** The leases of a room that are due to leave now: past their TTL (`expired`), or held by nobody (`holder-exited`). */
function dueOf(r: FoldRoom, now: number): Array<{ lease: FoldLease; reason: 'expired' | 'holder-exited' }> {
  const out: Array<{ lease: FoldLease; reason: 'expired' | 'holder-exited' }> = [];
  for (const l of r.leases.values()) {
    if (expired(l, now)) out.push({ lease: l, reason: 'expired' });
    else if (holderGone(r, l)) out.push({ lease: l, reason: 'holder-exited' });
  }
  return out;
}

/** Log-derived timer, part 1: the kernel time of the next lease that will be due, `now` when one already is, else null. */
export function nextDeadline(s: RoomsState, now: number): number | null {
  let next: number | null = null;
  for (const r of s.rooms.values()) {
    for (const l of r.leases.values()) {
      const t = holderGone(r, l) ? now : Math.max(now, ms(l.expiresAt));
      if (next === null || t < next) next = t;
    }
  }
  return next;
}
/** Log-derived timer, part 2: the `lease.released` rows of every lease due at `now`. */
export function expireLeases(s: RoomsState, now: number): RoomRowDraft[] {
  const rows: RoomRowDraft[] = [];
  for (const r of s.rooms.values()) for (const d of dueOf(r, now)) rows.push(releasedRow(d.lease, d.reason));
  return rows;
}

/* ── holding back ─────────────────────────────────────────────────────────────────────────────────────────────── */

export interface CooldownMark {
  leaseId: string;
  holder: string;
  repoId: string;
  lane: RoomLane;
  scope: LeaseScope;
  target: LeaseTarget;
  /** the lease's expiresAt when it caused the refusal (ms) */
  expiresAt: number;
  /** when the lease left the fold (ms); null while it is held */
  endedAt: number | null;
}
export interface CooldownState {
  marks: Map<string, CooldownMark>;
}
export function createCooldowns(): CooldownState {
  return { marks: new Map() };
}
const markEnd = (m: CooldownMark): number => (m.endedAt === null ? m.expiresAt : Math.min(m.endedAt, m.expiresAt));

/** The wiring saw this lease cause a `leased` refusal or a land wait: its holder is held back on that target. */
export function noteBlocked(s: RoomsState, c: CooldownState, leaseId: string): boolean {
  const l = leaseById(s, leaseId);
  if (!l) return false;
  if (!c.marks.has(leaseId)) {
    c.marks.set(leaseId, { leaseId, holder: l.holder, repoId: l.repoId, lane: cloneLane(l.lane), scope: l.scope, target: { ...l.target }, expiresAt: ms(l.expiresAt), endedAt: null });
    while (c.marks.size > COOLDOWN_MARKS_MAX) c.marks.delete(c.marks.keys().next().value as string);
  }
  return true;
}
function markCompetes(m: CooldownMark, repoId: string, lane: RoomLane, t: LeaseTarget, platform: string): boolean {
  if (m.repoId !== repoId) return false;
  if ('path' in m.target && 'path' in t) return sameLane(m.lane, lane) && pathsOverlap(pathKey(m.target.path, platform), pathKey(t.path, platform));
  if ('resource' in m.target && 'resource' in t) return m.target.resource === t.resource && (m.scope === 'repo' || sameLane(m.lane, lane));
  return false;
}
/** A committed row: a marked lease that ended starts its 5 minutes; another participant's lease on the target ends the hold. */
export function cooldownObserve(c: CooldownState, row: RoomRow, kernelPrincipal: string, platform: string = process.platform): void {
  if (row.principal !== kernelPrincipal || !isPlainObject(row.payload) || c.marks.size === 0) return;
  const at = ms(row.at);
  if (!Number.isFinite(at)) return;
  const p = row.payload;
  if (row.kind === 'lease.released' && typeof p.leaseId === 'string') {
    const m = c.marks.get(p.leaseId);
    if (m && m.endedAt === null) m.endedAt = at;
  } else if (row.kind === 'lease.taken' && typeof p.holder === 'string' && typeof p.repoId === 'string' && isPlainObject(p.lane) && isPlainObject(p.target)) {
    for (const [id, m] of c.marks) if (m.holder !== p.holder && markCompetes(m, p.repoId, p.lane as unknown as RoomLane, p.target as LeaseTarget, platform)) c.marks.delete(id);
  }
}
/** The mark that holds `hsid` back on this target now, or null. Marks whose 5 minutes passed are dropped. */
export function cooldownOn(c: CooldownState | undefined, q: { hsid: string; repoId: string; lane: RoomLane; target: LeaseTarget }, now: number, platform: string = process.platform): CooldownMark | null {
  if (!c) return null;
  let hit: CooldownMark | null = null;
  for (const [id, m] of c.marks) {
    if (now >= markEnd(m) + LEASE_COOLDOWN_MS) {
      c.marks.delete(id);
      continue;
    }
    if (hit === null && m.holder === q.hsid && markCompetes(m, q.repoId, q.lane, q.target, platform)) hit = m;
  }
  return hit;
}

/* ── take, renew, release ─────────────────────────────────────────────────────────────────────────────────────── */

/** On the wire: lease-conflict, lease-cap, lease-cooldown, bad-target; bad-params and not-member are the caller's own BAD_REQUEST and FORBIDDEN. */
export type LeaseRefusal = 'lease-conflict' | 'lease-cap' | 'lease-cooldown' | 'bad-target' | 'bad-params' | 'not-member';
export interface Granted {
  leaseId: string;
  gen: number;
  target: LeaseTarget;
  state: LeaseState;
  expiresAt: string;
}
export interface Conflict {
  target: LeaseTarget;
  leaseId: string;
  heldBy: string;
  expiresAt: string;
}
export interface MergeRisk {
  target: LeaseTarget;
  leaseId: string;
  heldBy: string;
  lane: RoomLane;
}
export interface TakeAnswer {
  ok: boolean;
  refused?: LeaseRefusal;
  granted: Granted[];
  conflicts: Conflict[];
  mergeRisk: MergeRisk[];
}
export interface TakeRequest {
  /** the channel's hsid, never a parameter of the tool */
  hsid: string;
  /** 1..16 of {path} | {resource} (checked here) */
  targets: unknown;
  mode?: unknown;
  ttlMin?: unknown;
  /** the note's blob hash (the tool stores the text; a note never travels in a row) */
  noteHash?: string;
  /** is the session tainted now (supervisor `taint !== null`)? */
  tainted: boolean;
}

interface Wanted {
  target: LeaseTarget;
  ttlMs: number;
  takeover: FoldLease[];
  own: FoldLease[];
}

/**
 * gnomon_lease: all or nothing. On a refusal nothing is granted and the rows are the `lease.released` rows of leases
 * that were due anyway, then the `lease.refused` rows; on a grant: due releases, `lease.released{idle}` of every
 * stale lease taken over, the holder's own leases a wider one replaces, `lease.taken`, `lease.renewed`.
 */
export function takeLeases(s: RoomsState, req: TakeRequest, ctx: LeaseCtx): Outcome<TakeAnswer> {
  const refuse = (refused: LeaseRefusal, rows: RoomRowDraft[] = [], conflicts: Conflict[] = []): Outcome<TakeAnswer> => ({ rows, answer: { ok: false, refused, granted: [], conflicts, mergeRisk: [] } });
  const at = roomOfSession(s, req.hsid);
  if (!at) return refuse('not-member');
  const { room, participant } = at;
  const platform = platformOf(ctx);
  if (!Array.isArray(req.targets) || req.targets.length < 1 || req.targets.length > ROOM_CAPS.targetsPerCall) return refuse('bad-params');
  const mode = (req.mode ?? 'exclusive') as LeaseMode;
  if (!(LEASE_MODES as readonly unknown[]).includes(mode)) return refuse('bad-params');
  if (req.ttlMin !== undefined && (typeof req.ttlMin !== 'number' || !Number.isSafeInteger(req.ttlMin))) return refuse('bad-params');
  const ttlMin = req.ttlMin as number | undefined;

  let wanted: Wanted[] = [];
  for (const raw of req.targets as unknown[]) {
    const target = canonTarget(raw, platform);
    if (target === null) return refuse('bad-target'); // malformed: refused before any row
    const ttlMs = ttlMsOf(target, ttlMin);
    if (ttlMs === null) return refuse('bad-params');
    if (!wanted.some((w) => targetKey(w.target) === targetKey(target))) wanted.push({ target, ttlMs, takeover: [], own: [] });
  }
  // a target another target of this call covers adds nothing
  wanted = wanted.filter((w) => !wanted.some((o) => o !== w && covers(o.target, w.target)));

  const rows: RoomRowDraft[] = [];
  const due = dueOf(room, ctx.now);
  for (const d of due) rows.push(releasedRow(d.lease, d.reason));
  const dueIds = new Set(due.map((d) => d.lease.leaseId));
  const work = [...room.leases.values()].filter((l) => !dueIds.has(l.leaseId));

  const conflicts: Conflict[] = [];
  const conflicted: Array<{ target: LeaseTarget; against: string[] }> = [];
  const cooled: LeaseTarget[] = [];
  const mergeRisk: MergeRisk[] = [];
  for (const w of wanted) {
    const comp = work.filter((l) => competes(l, participant.lane, w.target, platformOf(ctx)));
    w.own = comp.filter((l) => l.holder === req.hsid);
    const blockers = comp.filter((l) => l.holder !== req.hsid && (mode === 'exclusive' || l.mode === 'exclusive'));
    const fresh = blockers.filter((l) => !leaseStale(room, l, ctx));
    w.takeover = blockers.filter((l) => leaseStale(room, l, ctx));
    if (fresh.length) {
      conflicted.push({ target: w.target, against: fresh.map((l) => l.leaseId) });
      for (const l of fresh) conflicts.push({ target: { ...w.target }, leaseId: l.leaseId, heldBy: l.holder, expiresAt: l.expiresAt });
    }
    if (cooldownOn(ctx.cooldowns, { hsid: req.hsid, repoId: room.repoId, lane: participant.lane, target: w.target }, ctx.now, platformOf(ctx))) cooled.push(w.target);
    if ('path' in w.target) {
      const p = w.target.path;
      for (const l of work) {
        if (l.holder !== req.hsid && 'path' in l.target && !sameLane(l.lane, participant.lane) && pathsOverlap(pathKey(l.target.path, platformOf(ctx)), p)) mergeRisk.push({ target: { ...w.target }, leaseId: l.leaseId, heldBy: l.holder, lane: cloneLane(l.lane) });
      }
    }
  }
  const seen = new Set<string>();
  if (conflicted.length) {
    for (const c of conflicted) rows.push(...refusedRows(room, req.hsid, c.target, 'conflict', c.against, ctx.now, seen));
    return refuse('lease-conflict', rows, conflicts);
  }
  if (cooled.length) {
    for (const t of cooled) rows.push(...refusedRows(room, req.hsid, t, 'cooldown', [], ctx.now, seen));
    return refuse('lease-cooldown', rows);
  }

  const mint = ctx.mintLeaseId ?? ((): string => `lease:${ulid()}`);
  const gone = new Map<string, { lease: FoldLease; reason: 'idle' | 'released' }>();
  const renews = new Map<string, { lease: FoldLease; expiresAt: number }>();
  const takes: Array<{ w: Wanted; leaseId: string; state: LeaseState; expiresAt: string }> = [];
  const grants: Array<{ renew: FoldLease } | { take: number }> = [];
  for (const w of wanted) {
    for (const l of w.takeover) gone.set(l.leaseId, { lease: l, reason: 'idle' });
    const cover = w.own.find((l) => !gone.has(l.leaseId) && covers(keyed(l.target, platformOf(ctx)), w.target) && (l.mode === 'exclusive' || mode === 'shared'));
    // RM3: a tainted holder keeps no kernel-enforced lease alive by renewing it; it is released and taken again, advisory
    const downgrade = cover !== undefined && req.tainted && cover.state === 'enforced' && cover.enforcedBy === undefined;
    if (cover && !downgrade) {
      const cur = renews.get(cover.leaseId)?.expiresAt ?? ms(cover.expiresAt);
      const next = Math.max(cur, ctx.now + w.ttlMs);
      // a lease the human enforced ends at the expiry the human saw: its holder's retake answers it as it is, with no row
      if (next > ms(cover.expiresAt) && cover.enforcedBy === undefined) renews.set(cover.leaseId, { lease: cover, expiresAt: next });
      grants.push({ renew: cover });
      continue;
    }
    if (cover && downgrade) gone.set(cover.leaseId, { lease: cover, reason: 'released' });
    // the holder's own narrower leases the new one covers merge into it (never one the human enforced)
    for (const l of w.own) {
      if (!gone.has(l.leaseId) && covers(w.target, keyed(l.target, platformOf(ctx))) && (mode === 'exclusive' || l.mode === 'shared') && l.enforcedBy === undefined) gone.set(l.leaseId, { lease: l, reason: 'released' });
    }
    takes.push({ w, leaseId: mint(), state: stateAtGrant(w.target, req.tainted), expiresAt: iso(ctx.now + w.ttlMs) });
    grants.push({ take: takes.length - 1 });
  }

  // caps refuse, never evict (a takeover and a merge free their own slots)
  const goneOwn = [...gone.values()].filter((g) => g.lease.holder === req.hsid).length;
  const holderAfter = work.filter((l) => l.holder === req.hsid).length - goneOwn + takes.length;
  const roomAfter = work.length - gone.size + takes.length;
  if (takes.length && (holderAfter > ROOM_CAPS.leasesPerParticipant || roomAfter > ROOM_CAPS.leasesPerRoom)) {
    rows.push(...refusedRows(room, req.hsid, takes[0]!.w.target, 'cap', [], ctx.now, seen));
    return refuse('lease-cap', rows);
  }

  for (const g of gone.values()) if (g.reason === 'idle') rows.push(releasedRow(g.lease, 'idle'));
  for (const g of gone.values()) if (g.reason === 'released') rows.push(releasedRow(g.lease, 'released'));
  for (const t of takes) {
    rows.push({
      kind: 'lease.taken',
      payload: { leaseId: t.leaseId, gen: 1, holder: req.hsid, repoId: room.repoId, lane: cloneLane(participant.lane), target: { ...t.w.target }, scope: scopeOfTarget(t.w.target), mode, state: t.state, expiresAt: t.expiresAt, ...(req.noteHash !== undefined ? { noteHash: req.noteHash } : {}) },
      session: req.hsid,
    });
  }
  for (const r of renews.values()) rows.push({ kind: 'lease.renewed', payload: { leaseId: r.lease.leaseId, gen: r.lease.gen + 1, expiresAt: iso(r.expiresAt) }, session: req.hsid });

  const granted: Granted[] = [];
  for (const g of grants) {
    if ('take' in g) {
      const t = takes[g.take]!;
      granted.push({ leaseId: t.leaseId, gen: 1, target: { ...t.w.target }, state: t.state, expiresAt: t.expiresAt });
    } else if (!granted.some((x) => x.leaseId === g.renew.leaseId)) {
      const r = renews.get(g.renew.leaseId);
      granted.push({ leaseId: g.renew.leaseId, gen: r ? g.renew.gen + 1 : g.renew.gen, target: { ...g.renew.target }, state: g.renew.state, expiresAt: r ? iso(r.expiresAt) : g.renew.expiresAt });
    }
  }
  return { rows, answer: { ok: true, granted, conflicts: [], mergeRisk } };
}

export interface RenewAnswer {
  ok: boolean;
  refused?: LeaseRefusal;
  renewed: Granted[];
}
/**
 * Renew the caller's own leases (all of them, or the named ones; another session's id is skipped). All or nothing: a
 * held-back lease refuses the call with `lease.refused{why:'cooldown'}`.
 */
export function renewLeases(s: RoomsState, req: { hsid: string; leaseIds?: readonly string[]; ttlMin?: number; tainted: boolean }, ctx: LeaseCtx): Outcome<RenewAnswer> {
  const refuse = (refused: LeaseRefusal, rows: RoomRowDraft[] = []): Outcome<RenewAnswer> => ({ rows, answer: { ok: false, refused, renewed: [] } });
  const at = roomOfSession(s, req.hsid);
  if (!at) return refuse('not-member');
  const { room, participant } = at;
  if (req.ttlMin !== undefined && !Number.isSafeInteger(req.ttlMin)) return refuse('bad-params');
  const rows: RoomRowDraft[] = [];
  const due = dueOf(room, ctx.now);
  for (const d of due) rows.push(releasedRow(d.lease, d.reason));
  const dueIds = new Set(due.map((d) => d.lease.leaseId));
  const mine = leasesOf(room, req.hsid).filter((l) => !dueIds.has(l.leaseId) && (req.leaseIds === undefined || req.leaseIds.includes(l.leaseId)));
  const ttls = mine.map((l) => ttlMsOf(l.target, req.ttlMin));
  if (ttls.some((t) => t === null)) return refuse('bad-params');
  const seen = new Set<string>();
  const cooled = mine.filter((l) => cooldownOn(ctx.cooldowns, { hsid: req.hsid, repoId: room.repoId, lane: l.lane, target: l.target }, ctx.now, platformOf(ctx)) !== null);
  if (cooled.length) {
    for (const l of cooled) rows.push(...refusedRows(room, req.hsid, l.target, 'cooldown', [], ctx.now, seen));
    return refuse('lease-cooldown', rows);
  }
  const mint = ctx.mintLeaseId ?? ((): string => `lease:${ulid()}`);
  const renewed: Granted[] = [];
  mine.forEach((l, i) => {
    const expiresAt = iso(Math.max(ms(l.expiresAt), ctx.now + ttls[i]!));
    if (req.tainted && l.state === 'enforced' && l.enforcedBy === undefined) {
      // RM3: released and taken again, advisory
      const leaseId = mint();
      rows.push(releasedRow(l, 'released'));
      rows.push({ kind: 'lease.taken', payload: { leaseId, gen: 1, holder: req.hsid, repoId: room.repoId, lane: cloneLane(participant.lane), target: { ...l.target }, scope: l.scope, mode: l.mode, state: 'advisory', expiresAt, ...(l.noteHash !== undefined ? { noteHash: l.noteHash } : {}) }, session: req.hsid });
      renewed.push({ leaseId, gen: 1, target: { ...l.target }, state: 'advisory', expiresAt });
      return;
    }
    // a lease the human enforced ends at the expiry the human saw: a renew answers it as it is, with no row
    if (expiresAt === l.expiresAt || l.enforcedBy !== undefined) {
      renewed.push({ leaseId: l.leaseId, gen: l.gen, target: { ...l.target }, state: l.state, expiresAt: l.expiresAt });
      return;
    }
    rows.push({ kind: 'lease.renewed', payload: { leaseId: l.leaseId, gen: l.gen + 1, expiresAt }, session: req.hsid });
    renewed.push({ leaseId: l.leaseId, gen: l.gen + 1, target: { ...l.target }, state: l.state, expiresAt });
  });
  return { rows, answer: { ok: true, renewed } };
}

/** gnomon_lease_release: the caller's own leases (none named: all of them). Another session's lease is never released (RM3). */
export function releaseLeases(s: RoomsState, req: { hsid: string; leaseIds?: readonly string[] }): Outcome<{ released: string[] }> {
  const at = roomOfSession(s, req.hsid);
  if (!at) return { rows: [], answer: { released: [] } };
  const mine = leasesOf(at.room, req.hsid).filter((l) => req.leaseIds === undefined || req.leaseIds.includes(l.leaseId));
  return { rows: mine.map((l) => releasedRow(l, 'released')), answer: { released: mine.map((l) => l.leaseId) } };
}

/** request.lease.release: the human releases any lease. */
export function humanRelease(s: RoomsState, req: { leaseId: string }): Outcome<{ ok: boolean; refused?: 'not-found' }> {
  const l = leaseById(s, req.leaseId);
  if (!l) return { rows: [], answer: { ok: false, refused: 'not-found' } };
  return { rows: [releasedRow(l, 'human')], answer: { ok: true } };
}

/**
 * request.lease.enforce: ONLY the human makes a path lease `enforced` (the dispatcher serves it to a human on a gui or
 * device credential; `connId` is that connection). An unknown resource refuses `bad-target`: nothing in the kernel
 * reads it. A lease that is already enforced writes nothing.
 */
export function enforceLease(s: RoomsState, req: { leaseId: string; connId: string }, ctx: Pick<LeaseCtx, 'now'>): Outcome<{ ok: boolean; changed: boolean; refused?: 'not-found' | 'bad-target' }> {
  const l = leaseById(s, req.leaseId);
  const room = l ? s.rooms.get(l.repoId) : undefined;
  if (!l || !room) return { rows: [], answer: { ok: false, changed: false, refused: 'not-found' } };
  if ('resource' in l.target && !isKnownLeaseResource(l.target.resource)) {
    return { rows: refusedRows(room, l.holder, l.target, 'bad-target', [l.leaseId], ctx.now, new Set()), answer: { ok: false, changed: false, refused: 'bad-target' } };
  }
  if (l.state === 'enforced') return { rows: [], answer: { ok: true, changed: false } };
  return { rows: [{ kind: 'lease.enforced', payload: { leaseId: l.leaseId, gen: l.gen, connId: req.connId }, session: l.holder }], answer: { ok: true, changed: true } };
}

/* ── membership (the supervisor's four sites: open, exit, drain, resume) ──────────────────────────────────────── */

export interface JoinRequest {
  hsid: string;
  repoId: string;
  lane: RoomLane;
  branch?: string;
  view: RoomView;
  /** a resume after a drain: the session's kept leases are its own again */
  resumed?: boolean;
}
/** Open and resume: `room.joined`, or a refusal with no row when the room holds 64 participants. */
export function joinRoom(s: RoomsState, req: JoinRequest): Outcome<{ joined: boolean; refused?: 'room-full' | 'bad-params' }> {
  if (!(ROOM_VIEWS as readonly string[]).includes(req.view) || (req.branch !== undefined && !isRoomBranch(req.branch))) return { rows: [], answer: { joined: false, refused: 'bad-params' } };
  const room = s.rooms.get(req.repoId);
  if (room && !room.participants.has(req.hsid) && room.participants.size >= ROOM_CAPS.participants) return { rows: [], answer: { joined: false, refused: 'room-full' } };
  const rows: RoomRowDraft[] = [];
  const was = roomOfSession(s, req.hsid);
  if (was && was.room.repoId !== req.repoId) rows.push(...leaveRoom(s, { hsid: req.hsid, reason: 'exited' }).rows);
  rows.push({ kind: 'room.joined', payload: { hsid: req.hsid, repoId: req.repoId, lane: cloneLane(req.lane), ...(req.branch !== undefined ? { branch: req.branch } : {}), view: req.view, ...(req.resumed === true ? { resumed: true } : {}) }, session: req.hsid });
  return { rows, answer: { joined: true } };
}

export type LeaveReason = (typeof ROOM_LEFT_REASONS)[number];
/**
 * Exit (`exited`), drain (`drained`: the leases are KEPT) and a refused resume (`refused`: the kept leases are
 * released). Every reason but `drained` writes `lease.released{holder-exited}` for each of the session's leases, then
 * `room.left`.
 */
export function leaveRoom(s: RoomsState, req: { hsid: string; reason: LeaveReason }): Outcome<{ left: boolean; released: string[] }> {
  const room = roomOfSession(s, req.hsid)?.room ?? [...s.rooms.values()].find((r) => r.away.has(req.hsid));
  if (!room) return { rows: [], answer: { left: false, released: [] } };
  const present = room.participants.has(req.hsid);
  const left: RoomRowDraft = { kind: 'room.left', payload: { hsid: req.hsid, repoId: room.repoId, reason: req.reason }, session: req.hsid };
  if (req.reason === 'drained') return present ? { rows: [left], answer: { left: true, released: [] } } : { rows: [], answer: { left: false, released: [] } };
  const mine = leasesOf(room, req.hsid);
  // room.left first for an away holder: its entry ends with the row, and the releases follow
  const rows = present ? [...mine.map((l) => releasedRow(l, 'holder-exited')), left] : [left, ...mine.map((l) => releasedRow(l, 'holder-exited'))];
  return { rows, answer: { left: true, released: mine.map((l) => l.leaseId) } };
}

/**
 * The boot orphan sweep: every participant and every drained holder the kernel is not about to resume (`keep`) leaves
 * `orphaned`, its leases `holder-exited`; a lease nobody holds is released too.
 */
export function orphanSweep(s: RoomsState, o: { keep?: ReadonlySet<string> } = {}): RoomRowDraft[] {
  const rows: RoomRowDraft[] = [];
  for (const r of s.rooms.values()) {
    const done = new Set<string>();
    for (const hsid of [...r.participants.keys(), ...r.away.keys()]) {
      if (o.keep?.has(hsid)) continue;
      const left: RoomRowDraft = { kind: 'room.left', payload: { hsid, repoId: r.repoId, reason: 'orphaned' }, session: hsid };
      const present = r.participants.has(hsid);
      // as leaveRoom: room.left first for an away holder (its entry ends with the row), last for a participant
      if (!present) rows.push(left);
      for (const l of leasesOf(r, hsid)) {
        rows.push(releasedRow(l, 'holder-exited'));
        done.add(l.leaseId);
      }
      if (present) rows.push(left);
    }
    for (const l of r.leases.values()) if (!done.has(l.leaseId) && holderGone(r, l)) rows.push(releasedRow(l, 'holder-exited'));
  }
  return rows;
}

/** gnomon_room_status: the `room.status` row (the tool stores the text as a blob and passes its hash). */
export function statusRows(s: RoomsState, req: { hsid: string; textHash: string; bytes: number; tainted: boolean }): RoomRowDraft[] {
  const at = roomOfSession(s, req.hsid);
  return at ? [{ kind: 'room.status', payload: { hsid: req.hsid, repoId: at.room.repoId, textHash: req.textHash, bytes: req.bytes, tainted: req.tainted }, session: req.hsid }] : [];
}

/* ── what blocks (slice 11 calls these; none of them writes) ──────────────────────────────────────────────────── */

export interface LeaseHit {
  leaseId: string;
  holder: string;
  target: LeaseTarget;
  mode: LeaseMode;
  state: LeaseState;
  expiresAt: string;
  stale: boolean;
}
export interface OverlapNote {
  other: string;
  via: 'lease' | 'footprint';
  leaseId?: string;
}
export interface WriteCheck {
  /** a foreign path lease the HUMAN enforced covers the path: the edit is denied with the kernel line, and no card is raised */
  deny: LeaseHit | null;
  /** foreign advisory leases and footprints on the path: the pass is unchanged; one line on a card that exists anyway, one room.overlap each */
  overlaps: OverlapNote[];
}
const hitOf = (r: FoldRoom, l: FoldLease, ctx: Pick<LeaseCtx, 'now' | 'live'>): LeaseHit => ({ leaseId: l.leaseId, holder: l.holder, target: { ...l.target }, mode: l.mode, state: l.state, expiresAt: l.expiresAt, stale: leaseStale(r, l, ctx) });
/**
 * Is the lease in force against `asker` acting on `thing` now: another's, enforced, not past its TTL, its holder
 * present and not stale? Shared with shared: a session whose own live shared lease covers `thing` is not stopped by
 * a shared lease the KERNEL enforced at grant. A lease the human enforced has no such exemption: it stops every
 * session but its holder, whatever its mode (RM4: an agent's own lease never undoes a human act).
 */
function inForce(r: FoldRoom, l: FoldLease, asker: string | undefined, thing: LeaseTarget, ctx: Pick<LeaseCtx, 'now' | 'live' | 'platform'>): boolean {
  if (l.holder === asker || l.state !== 'enforced' || expired(l, ctx.now) || holderGone(r, l) || leaseStale(r, l, ctx)) return false;
  // a lease the human enforced stops every session but its holder, whatever its mode
  if (l.mode === 'shared' && l.enforcedBy === undefined && asker !== undefined) {
    for (const o of r.leases.values()) if (o.holder === asker && o.mode === 'shared' && !expired(o, ctx.now) && competes(o, l.lane, thing, platformOf(ctx)) && covers(keyed(o.target, platformOf(ctx)), thing)) return false;
  }
  return true;
}
function placeOf(s: RoomsState, q: { hsid?: string; repoId?: string; lane?: RoomLane }): { room: FoldRoom; lane: RoomLane } | null {
  const at = q.hsid !== undefined ? roomOfSession(s, q.hsid) : undefined;
  const room = q.repoId !== undefined ? s.rooms.get(q.repoId) : at?.room;
  const lane = q.lane ?? at?.participant.lane;
  return room && lane ? { room, lane } : null;
}

/**
 * A file tool of `hsid` is about to write `path` (repo-relative, as written) in its lane. The ONLY deny is a foreign
 * path lease the human enforced; an agent's take, renew or release can never produce one (G-ROOM-13). The path is
 * compared by its key (`pathKey`) whatever its name: one that no row can carry is covered like a sibling with a plain
 * name, and the row `overlapRows` writes for it has no `path`.
 */
export function checkWrite(s: RoomsState, q: { hsid: string; path: string; repoId?: string; lane?: RoomLane }, ctx: LeaseCtx): WriteCheck {
  const at = placeOf(s, q);
  const p = pathKey(q.path, platformOf(ctx));
  if (!at || p.endsWith('/')) return { deny: null, overlaps: [] };
  const { room, lane } = at;
  let deny: LeaseHit | null = null;
  const notes = new Map<string, OverlapNote>();
  for (const l of room.leases.values()) {
    if (l.holder === q.hsid || !('path' in l.target) || !sameLane(l.lane, lane) || !pathCovers(pathKey(l.target.path, platformOf(ctx)), p)) continue;
    if (expired(l, ctx.now) || holderGone(room, l)) continue;
    if (l.enforcedBy !== undefined && inForce(room, l, q.hsid, { path: p }, ctx)) deny ??= hitOf(room, l, ctx);
    else if (!notes.has(l.holder)) notes.set(l.holder, { other: l.holder, via: 'lease', leaseId: l.leaseId });
  }
  // an asker whose view is not `full` (a loop, a hidden or sensitive session) produces no room.overlap: the row
  // would carry its hsid and path. The deny above still holds for it.
  const askerView = room.participants.get(q.hsid)?.view;
  if (askerView !== undefined && askerView !== 'full') return { deny, overlaps: [] };
  if (ctx.footprintIn) {
    for (const part of room.participants.values()) {
      if (part.hsid === q.hsid || part.view !== 'full' || notes.has(part.hsid)) continue;
      if (ctx.footprintIn(part.hsid, q.path, lane)) notes.set(part.hsid, { other: part.hsid, via: 'footprint' });
    }
  } else if (ctx.footprintHas) {
    for (const part of room.participants.values()) {
      if (part.hsid === q.hsid || part.view !== 'full' || !sameLane(part.lane, lane) || notes.has(part.hsid)) continue;
      if (ctx.footprintHas(part.hsid, q.path)) notes.set(part.hsid, { other: part.hsid, via: 'footprint' });
    }
  }
  // a denied edit does not happen: it has no overlap to note
  return { deny, overlaps: deny === null ? [...notes.values()] : [] };
}

/** The foreign lease on a resource that is in force for `hsid` on its lane (the kernel's `git` choke point), or null. */
export function checkResource(s: RoomsState, q: { hsid?: string; resource: string; repoId?: string; lane?: RoomLane }, ctx: LeaseCtx): LeaseHit | null {
  const at = placeOf(s, q);
  if (!at) return null;
  for (const l of at.room.leases.values()) {
    if (competes(l, at.lane, { resource: q.resource }, platformOf(ctx)) && inForce(at.room, l, q.hsid, { resource: q.resource }, ctx)) return hitOf(at.room, l, ctx);
  }
  return null;
}
/** Every foreign lease on a resource that is in force for `hsid` on its lane (two shared holders give two). */
export function checkResourceAll(s: RoomsState, q: { hsid?: string; resource: string; repoId?: string; lane?: RoomLane }, ctx: LeaseCtx): LeaseHit[] {
  const at = placeOf(s, q);
  if (!at) return [];
  const out: LeaseHit[] = [];
  for (const l of at.room.leases.values()) {
    if (competes(l, at.lane, { resource: q.resource }, platformOf(ctx)) && inForce(at.room, l, q.hsid, { resource: q.resource }, ctx)) out.push(hitOf(at.room, l, ctx));
  }
  return out;
}
/** A git verb on the lane: the enforced foreign `git` lease that refuses it `leased`, or null. */
export function checkGit(s: RoomsState, q: { hsid?: string; repoId?: string; lane?: RoomLane }, ctx: LeaseCtx): LeaseHit | null {
  return checkResource(s, { ...q, resource: 'git' }, ctx);
}

export interface LandCheck {
  /** loop land waits (`loop.land.waiting{reason:'leased'}`) while this is true */
  waits: boolean;
  git: LeaseHit | null;
  /** landed paths inside a foreign human-enforced path lease of the lane landed into, as given: a path here may hold control characters (service.ts `landGate` uses the count and the lease only) */
  paths: Array<{ path: string; lease: LeaseHit }>;
}
/** A loop is about to land `paths` (repo-relative) into `lane` of `repoId`. */
export function checkLand(s: RoomsState, q: { hsid?: string; repoId: string; lane: RoomLane; paths: readonly string[] }, ctx: LeaseCtx): LandCheck {
  const git = checkGit(s, q, ctx);
  const room = s.rooms.get(q.repoId);
  const hits: Array<{ path: string; lease: LeaseHit }> = [];
  if (room) {
    for (const raw of q.paths) {
      const p = pathKey(raw, platformOf(ctx)); // whatever its name, as checkWrite
      if (p.endsWith('/')) continue;
      for (const l of room.leases.values()) {
        if ('path' in l.target && l.enforcedBy !== undefined && sameLane(l.lane, q.lane) && pathCovers(pathKey(l.target.path, platformOf(ctx)), p) && inForce(room, l, q.hsid, { path: p }, ctx)) {
          hits.push({ path: raw, lease: hitOf(room, l, ctx) });
          break;
        }
      }
    }
  }
  return { waits: git !== null || hits.length > 0, git, paths: hits };
}

/** Every foreign lease on a resource, in force or not (the Bash card's display line). */
export function resourceLeases(s: RoomsState, q: { hsid: string; resource: string }, ctx: LeaseCtx): LeaseHit[] {
  const at = placeOf(s, q);
  if (!at) return [];
  return [...at.room.leases.values()].filter((l) => l.holder !== q.hsid && !expired(l, ctx.now) && competes(l, at.lane, { resource: q.resource }, platformOf(ctx))).map((l) => hitOf(at.room, l, ctx));
}

/**
 * The `room.overlap` rows of one write that `checkWrite` found overlaps for: at most one per (hsid, other, path) per 10
 * minutes and 60 per room per hour (both read from the fold, so they hold across a restart). A path a row cannot carry
 * gives a row with no `path`, at most one per (hsid, other, lease; or the footprint) per 10 minutes: a write into one
 * lease never hides one into another, and a row with a path and one without never hold each other back.
 */
export function overlapRows(s: RoomsState, q: { hsid: string; path: string; overlaps: readonly OverlapNote[] }, ctx: Pick<LeaseCtx, 'now' | 'platform'>): RoomRowDraft[] {
  const at = roomOfSession(s, q.hsid);
  const p = q.path.normalize('NFC');
  if (!at) return [];
  const nameable = isRoomFilePath(p);
  const { room } = at;
  const platform = platformOf(ctx);
  const k = pathKey(p, platform);
  const hour = room.overlaps.filter((o) => ctx.now - ms(o.at) < OVERLAP_HOUR_MS).length;
  const rows: RoomRowDraft[] = [];
  const others = new Set<string>();
  for (const n of q.overlaps) {
    if (hour + rows.length >= OVERLAPS_PER_HOUR) break;
    if (n.other === q.hsid || others.has(n.other)) continue;
    const leaseId = n.via === 'lease' ? n.leaseId : undefined;
    const same = (o: FoldOverlap): boolean => (nameable ? o.path !== undefined && pathKey(o.path, platform) === k : o.path === undefined && o.leaseId === leaseId);
    if (room.overlaps.some((o) => o.hsid === q.hsid && o.other === n.other && ctx.now - ms(o.at) < OVERLAP_GAP_MS && same(o))) continue;
    others.add(n.other);
    rows.push({ kind: 'room.overlap', payload: { repoId: room.repoId, hsid: q.hsid, other: n.other, ...(nameable ? { path: p } : {}), via: n.via, ...(leaseId !== undefined ? { leaseId } : {}) }, session: q.hsid });
  }
  return rows;
}

/* ── the wrapper ──────────────────────────────────────────────────────────────────────────────────────────────── */

export interface RoomEngineOptions {
  kernelPrincipal: string;
  /** kernel clock (ms); default Date.now */
  now?: () => number;
  platform?: string;
  mintLeaseId?: () => string;
  /** footprint.ts `Footprints.has` */
  footprintHas?: (hsid: string, relPath: string) => boolean;
  /** is the session tainted now? default: never */
  tainted?: (hsid: string) => boolean;
  /** the lane-aware footprint read (LeaseCtx.footprintIn) */
  footprintIn?: (hsid: string, relPath: string, lane: RoomLane) => boolean;
}

/**
 * The fold plus the live inputs. The wiring feeds it: `seed` and `observe` (every committed row), `noteActivity`
 * (each turn start, tool call and result of a session), `setPendingCards` (the count of a session's cards waiting on
 * the human, on every change), `setWorking`, `noteBlocked` (a lease caused a `leased` refusal or a land wait) and
 * `forget` (a session is gone for good). Each operation returns rows; none is applied until it is observed.
 */
export class RoomEngine {
  readonly fold: RoomFold;
  readonly cooldowns: CooldownState = createCooldowns();
  readonly #o: RoomEngineOptions;
  readonly #live = new Map<string, { lastActiveAt: number | null; pendingCards: number; working: boolean }>();

  constructor(o: RoomEngineOptions) {
    this.#o = o;
    this.fold = new RoomFold(o.kernelPrincipal);
  }

  get state(): RoomsState {
    return this.fold.state;
  }
  #now(): number {
    return (this.#o.now ?? Date.now)();
  }
  #ctx(): LeaseCtx {
    return {
      now: this.#now(),
      live: (hsid) => this.live(hsid),
      cooldowns: this.cooldowns,
      ...(this.#o.platform !== undefined ? { platform: this.#o.platform } : {}),
      ...(this.#o.mintLeaseId ? { mintLeaseId: this.#o.mintLeaseId } : {}),
      ...(this.#o.footprintHas ? { footprintHas: this.#o.footprintHas } : {}),
      ...(this.#o.footprintIn ? { footprintIn: this.#o.footprintIn } : {}),
    };
  }
  #tainted(hsid: string): boolean {
    try {
      // an unreadable taint is taint (advisory is the narrower grant)
      return this.#o.tainted ? this.#o.tainted(hsid) !== false : false;
    } catch {
      return true;
    }
  }

  seed(rows: Iterable<RoomRow>): void {
    for (const r of rows) this.observe(r);
  }
  /** One committed row: the fold, and the hold-back marks. */
  observe(row: RoomRow): boolean {
    const counted = this.fold.observe(row);
    if (counted) cooldownObserve(this.cooldowns, row, this.#o.kernelPrincipal, this.#o.platform);
    return counted;
  }

  /* live inputs */
  #entry(hsid: string): { lastActiveAt: number | null; pendingCards: number; working: boolean } {
    let e = this.#live.get(hsid);
    if (!e) {
      e = { lastActiveAt: null, pendingCards: 0, working: false };
      this.#live.set(hsid, e);
    }
    return e;
  }
  noteActivity(hsid: string, at: number = this.#now()): void {
    const e = this.#entry(hsid);
    e.lastActiveAt = Math.max(e.lastActiveAt ?? at, at);
  }
  setPendingCards(hsid: string, n: number): void {
    this.#entry(hsid).pendingCards = Math.max(0, Math.trunc(n));
  }
  setWorking(hsid: string, working: boolean): void {
    this.#entry(hsid).working = working;
  }
  forget(hsid: string): void {
    this.#live.delete(hsid);
  }
  live(hsid: string): HolderLive | undefined {
    const e = this.#live.get(hsid);
    return e ? { lastActiveAt: e.lastActiveAt, pendingCard: e.pendingCards > 0, working: e.working } : undefined;
  }
  noteBlocked(leaseId: string): boolean {
    return noteBlocked(this.state, this.cooldowns, leaseId);
  }

  /* operations: rows to append, and the answer */
  join(req: JoinRequest): Outcome<{ joined: boolean; refused?: 'room-full' | 'bad-params' }> {
    return joinRoom(this.state, req);
  }
  leave(hsid: string, reason: LeaveReason): Outcome<{ left: boolean; released: string[] }> {
    return leaveRoom(this.state, { hsid, reason });
  }
  orphanSweep(keep?: ReadonlySet<string>): RoomRowDraft[] {
    return orphanSweep(this.state, keep ? { keep } : {});
  }
  take(req: Omit<TakeRequest, 'tainted'> & { tainted?: boolean }): Outcome<TakeAnswer> {
    return takeLeases(this.state, { ...req, tainted: req.tainted ?? this.#tainted(req.hsid) }, this.#ctx());
  }
  renew(req: { hsid: string; leaseIds?: readonly string[]; ttlMin?: number; tainted?: boolean }): Outcome<RenewAnswer> {
    return renewLeases(this.state, { ...req, tainted: req.tainted ?? this.#tainted(req.hsid) }, this.#ctx());
  }
  release(req: { hsid: string; leaseIds?: readonly string[] }): Outcome<{ released: string[] }> {
    return releaseLeases(this.state, req);
  }
  humanRelease(leaseId: string): Outcome<{ ok: boolean; refused?: 'not-found' }> {
    return humanRelease(this.state, { leaseId });
  }
  enforce(leaseId: string, connId: string): Outcome<{ ok: boolean; changed: boolean; refused?: 'not-found' | 'bad-target' }> {
    return enforceLease(this.state, { leaseId, connId }, this.#ctx());
  }
  status(req: { hsid: string; textHash: string; bytes: number; tainted?: boolean }): RoomRowDraft[] {
    return statusRows(this.state, { ...req, tainted: req.tainted ?? this.#tainted(req.hsid) });
  }

  /* timers (log-derived; the wiring arms one unref'd timer from nextDeadline) */
  nextDeadline(now: number = this.#now()): number | null {
    return nextDeadline(this.state, now);
  }
  expire(now: number = this.#now()): RoomRowDraft[] {
    return expireLeases(this.state, now);
  }

  /* what blocks */
  checkWrite(q: { hsid: string; path: string; repoId?: string; lane?: RoomLane }): WriteCheck {
    return checkWrite(this.state, q, this.#ctx());
  }
  /** every foreign `git` lease in force on the lane */
  gitHits(q: { hsid?: string; repoId?: string; lane?: RoomLane }): LeaseHit[] {
    return checkResourceAll(this.state, { ...q, resource: 'git' }, this.#ctx());
  }
  checkGit(q: { hsid?: string; repoId?: string; lane?: RoomLane }): LeaseHit | null {
    return checkGit(this.state, q, this.#ctx());
  }
  checkLand(q: { hsid?: string; repoId: string; lane: RoomLane; paths: readonly string[] }): LandCheck {
    return checkLand(this.state, q, this.#ctx());
  }
  resourceLeases(q: { hsid: string; resource: string }): LeaseHit[] {
    return resourceLeases(this.state, q, this.#ctx());
  }
  overlapRows(q: { hsid: string; path: string; overlaps: readonly OverlapNote[] }): RoomRowDraft[] {
    return overlapRows(this.state, q, this.#ctx());
  }

  /* views */
  stale(leaseId: string): boolean {
    const l = leaseById(this.state, leaseId);
    const r = l ? this.state.rooms.get(l.repoId) : undefined;
    return l !== undefined && r !== undefined && leaseStale(r, l, this.#ctx());
  }
  participantState(hsid: string): { state: RoomParticipantState; lastActiveAt: string } | null {
    const at = roomOfSession(this.state, hsid);
    return at ? participantStateOf(at.room, hsid, this.#ctx()) : null;
  }
}

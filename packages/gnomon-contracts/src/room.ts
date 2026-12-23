/**
 * #repo-room (spec §3.10, TD-2026-12-15-790; reservation 8.3:linked-sessions, the arc's ONE clientApiId move): the
 * shared shapes of a room. Sessions of one kernel that work in one repository see each other and lease what they are
 * about to change. This file is contracts only: the closed values, the caps, the shape checks of the ten kernel-owned
 * rows (room.joined, room.left, room.status, room.lane, room.overlap, lease.taken, lease.renewed, lease.enforced,
 * lease.released, lease.refused), the two human asks (request.lease.release, request.lease.enforce) and status.rooms.
 * The kernel builds the room in later slices (kernel/room/); nothing here serves a request.
 *
 * Every row is kernel-owned (event.ts TABLE): no principal appends one, and none is in the mod feed's kind list.
 * Agent-influenced text (a branch, a worktree name, a status, a note) is display data: single-line, capped, with no
 * control, format or separator character. A status and a note travel as a hash and a blob, never in a row.
 *
 * Platform-neutral like the rest of the package: no node:*, and it imports nothing from event.ts (event.ts calls into
 * this file, so the two never form a cycle).
 */
import { Checker, ISO_DATE_TIME, SHA256_TAGGED, isPlainObject } from './internal.js';
import { HSID_PATTERN, ID_PATTERNS } from './ids.js';

/** The hello feature a kernel that serves rooms advertises (a kernel without it gets location groups and no room key). */
export const ROOMS_HELLO_FEATURE = 'rooms' as const;

/** The ten rows, in the spec's order. */
export const ROOM_ROW_KINDS = ['room.joined', 'room.left', 'room.status', 'room.lane', 'room.overlap', 'lease.taken', 'lease.renewed', 'lease.enforced', 'lease.released', 'lease.refused'] as const;
/** The human's two asks (a gui or device credential; no presence). */
export const LEASE_REQUEST_KINDS = ['request.lease.release', 'request.lease.enforce'] as const;
/** The four tools of the kernel's `gnomon` MCP server (served from slice 10; a loop session gets none). */
export const ROOM_TOOLS = ['gnomon_room', 'gnomon_lease', 'gnomon_lease_release', 'gnomon_room_status'] as const;

/**
 * Phase 2 names, RESERVED ONLY (spec §3.10, the Phase 2 paragraph): the kinds are registered so the names cannot be
 * taken, they have no payload check (so the kernel cannot append one), and neither tool is ever in a tools list.
 */
export const ROOM_RESERVED_KINDS = ['room.post', 'room.read', 'request.room.post'] as const;
export const ROOM_RESERVED_TOOLS = ['gnomon_room_post', 'gnomon_room_read'] as const;

/** A lane: the main checkout, or a linked worktree (`wt`, with its name). */
export const ROOM_LANE_KINDS = ['main', 'wt'] as const;
export type RoomLaneKind = (typeof ROOM_LANE_KINDS)[number];
export interface RoomLane {
  kind: RoomLaneKind;
  /** the worktree's name; present exactly when kind is `wt` */
  name?: string;
}
/** What a participant shows: everything; lane and state only (a loop session); lane and leases only (hidden or sensitive). */
export const ROOM_VIEWS = ['full', 'lane-state', 'lane-leases'] as const;
export type RoomView = (typeof ROOM_VIEWS)[number];
export const ROOM_PARTICIPANT_STATES = ['working', 'idle', 'waiting-on-human'] as const;
export type RoomParticipantState = (typeof ROOM_PARTICIPANT_STATES)[number];
/** room.left{reason} (CLOSED). */
export const ROOM_LEFT_REASONS = ['exited', 'orphaned', 'drained', 'refused'] as const;
/** room.overlap{via} (CLOSED): the other session's footprint, or its advisory lease (then leaseId names it). */
export const ROOM_OVERLAP_VIAS = ['footprint', 'lease'] as const;

/** A lease's state: every agent-taken path lease is advisory until the human enforces it; a known resource is enforced at grant. */
export const LEASE_STATES = ['advisory', 'enforced'] as const;
export type LeaseState = (typeof LEASE_STATES)[number];
export const LEASE_MODES = ['exclusive', 'shared'] as const;
export type LeaseMode = (typeof LEASE_MODES)[number];
/** What a lease covers: its holder's lane, or the whole repo (tests-full, paradigm-commit, release). */
export const LEASE_SCOPES = ['lane', 'repo'] as const;
export type LeaseScope = (typeof LEASE_SCOPES)[number];
/** lease.released{reason} (CLOSED). */
export const LEASE_RELEASE_REASONS = ['released', 'expired', 'holder-exited', 'idle', 'human'] as const;
/** lease.refused{why} (CLOSED); on the wire the refusal reasons are lease-conflict, lease-cap, lease-cooldown, bad-target. */
export const LEASE_REFUSED_WHYS = ['conflict', 'cap', 'cooldown', 'bad-target'] as const;

/** A resource name (closed charset, so it stays in a tool result's JSON line). */
export const LEASE_RESOURCE_PATTERN = /^[a-z0-9-]{1,40}$/;
/** The resources the kernel knows, by scope. Any other name is leased as advisory and nothing in the kernel reads it. */
export const LEASE_KNOWN_RESOURCES = Object.freeze({ lane: Object.freeze(['git', 'install', 'build'] as const), repo: Object.freeze(['tests-full', 'paradigm-commit', 'release'] as const) });
export const LEASE_KNOWN_RESOURCE_NAMES: readonly string[] = Object.freeze([...LEASE_KNOWN_RESOURCES.lane, ...LEASE_KNOWN_RESOURCES.repo]);
export function isKnownLeaseResource(name: unknown): boolean {
  return typeof name === 'string' && LEASE_KNOWN_RESOURCE_NAMES.includes(name);
}

/** Caps refuse, never evict. */
export const ROOM_CAPS = Object.freeze({
  /** leases one participant holds */
  leasesPerParticipant: 32,
  /** leases in one room */
  leasesPerRoom: 256,
  /** participants in one room */
  participants: 64,
  /** targets of one gnomon_lease call */
  targetsPerCall: 16,
  /** paths a footprint lists (newest first; the count says how many there were) */
  footprint: 64,
  /** kernel-composed notices in one gnomon_room result */
  notices: 10,
} as const);
/** ttlMin bounds and defaults, in minutes: a path lease, and a known resource lease. */
export const LEASE_TTL_MIN = Object.freeze({ path: Object.freeze({ min: 5, max: 240, default: 60 }), resource: Object.freeze({ min: 1, max: 15, default: 5 }) });
/** Caps of agent-influenced text, in code points. */
export const ROOM_TEXT_MAX = Object.freeze({ branch: 80, name: 80, status: 200, note: 120 } as const);
/** The longest path a row carries (the house cap of a repo-relative path). */
export const ROOM_PATH_MAX = 1024;
/** A lease id (kernel-minted). */
export const LEASE_ID_PATTERN = /^lease:[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
/** room.lane{from, to}: what the lane's HEAD held: a branch ref, a detached commit id (40 or 64 hex), or ROOM_HEAD_UNNAMED. */
export const ROOM_HEAD_COMMIT_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
export const ROOM_HEAD_REF_PREFIX = 'refs/heads/' as const;
/**
 * room.lane{from, to}: the lane is on a branch git accepts and a row cannot carry (ROOM_BRANCH_PATTERN). A fixed kernel
 * word, never text of the branch; it is neither a ref nor hex, so a branch called `unnamed` is another value.
 */
export const ROOM_HEAD_UNNAMED = 'unnamed' as const;

const TEXT_UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u;
/** Single-line display text of 1..max code points: no control, format, line or paragraph separator, no lone surrogate. */
export function isRoomText(v: unknown, max: number): v is string {
  if (typeof v !== 'string' || v.length === 0 || v.length > max * 2) return false;
  return [...v].length <= max && !TEXT_UNSAFE.test(v);
}
/**
 * A branch as a room row carries it: a plain ref name of at most 80 characters (the session panel's rule, shorter):
 * no control, space or `..`, no leading `/` or `-`, no trailing `/`, no `.lock` suffix. A branch that is not one is
 * left out of the row.
 */
export const ROOM_BRANCH_PATTERN = /^(?![-/])(?!.*\.\.)(?!.*\/$)(?!.*\.lock$)[A-Za-z0-9._/+-]{1,80}$/;
export function isRoomBranch(v: unknown): v is string {
  return typeof v === 'string' && ROOM_BRANCH_PATTERN.test(v);
}
/** room.lane{from, to}: `refs/heads/<plain branch>`, a commit id, or ROOM_HEAD_UNNAMED. */
export function isRoomHead(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  if (v === ROOM_HEAD_UNNAMED || ROOM_HEAD_COMMIT_PATTERN.test(v)) return true;
  return v.startsWith(ROOM_HEAD_REF_PREFIX) && isRoomBranch(v.slice(ROOM_HEAD_REF_PREFIX.length));
}

function relSegmentsOk(p: string): boolean {
  if (p.length === 0 || p.length > ROOM_PATH_MAX) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(p) || p.startsWith('/') || /^[A-Za-z]:/.test(p)) return false;
  if (p !== p.normalize('NFC')) return false;
  return p.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..');
}
/** A repo-relative FILE path in NFC (event.ts isRepoRelPath's rule, plus NFC): '/'-separated, no '.', '..' or empty segment. */
export function isRoomFilePath(v: unknown): v is string {
  return typeof v === 'string' && relSegmentsOk(v);
}
/** A lease's path target: a file, or a subtree written with ONE trailing slash. No globs: overlap is a prefix test. */
export function isLeasePath(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  return relSegmentsOk(v.endsWith('/') ? v.slice(0, -1) : v);
}

export type LeaseTarget = { path: string } | { resource: string };

/** A lane object: {kind:'main'} or {kind:'wt', name}. */
export function checkRoomLane(c: Checker, path: string, v: unknown): void {
  if (!c.obj(path, v)) return;
  c.closed(path, v, ['kind', 'name']);
  c.required(path, v, ['kind']);
  if ('kind' in v) c.closedEnum(`${path}.kind`, v.kind, ROOM_LANE_KINDS);
  if (v.kind === 'wt' && !('name' in v)) c.fail(`${path}.name`, 'a worktree lane names its worktree');
  if (v.kind === 'main' && 'name' in v) c.fail(`${path}.name`, 'the main checkout has no name');
  if ('name' in v && !isRoomText(v.name, ROOM_TEXT_MAX.name)) c.fail(`${path}.name`, `must be single-line text of 1..${ROOM_TEXT_MAX.name} code points, no control or format character`);
}

/** A lease target: exactly one of {path} (a file or a subtree) and {resource} (a name of the closed charset). */
export function checkLeaseTarget(c: Checker, path: string, v: unknown): void {
  if (!c.obj(path, v)) return;
  c.closed(path, v, ['path', 'resource']);
  if ('path' in v === 'resource' in v) {
    c.fail(path, 'names exactly one of path and resource');
    return;
  }
  if ('path' in v && !isLeasePath(v.path)) c.fail(`${path}.path`, 'must be a repo-relative path in NFC (a subtree ends with one "/")');
  if ('resource' in v) c.str(`${path}.resource`, v.resource, LEASE_RESOURCE_PATTERN, 'a resource name ([a-z0-9-]{1,40})');
}

const nonNeg = (c: Checker, path: string, v: unknown): void => {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) c.fail(path, 'must be a non-negative integer');
};
const repoId = (c: Checker, path: string, v: unknown): void => void c.str(path, v, SHA256_TAGGED, 'sha256:<hex> (the repo key of the verified git common dir)');
const hsid = (c: Checker, path: string, v: unknown): void => void c.str(path, v, HSID_PATTERN, 'an hsid');
const leaseId = (c: Checker, path: string, v: unknown): void => void c.str(path, v, LEASE_ID_PATTERN, 'lease:<ULID>');
const branch = (c: Checker, path: string, v: unknown): void => {
  if (!isRoomBranch(v)) c.fail(path, `must be a plain branch name of at most ${ROOM_TEXT_MAX.branch} characters`);
};

/** Payload keys of the room rows and the two asks, and which may be absent (event.ts publishes both tables). */
export const ROOM_KIND_PAYLOADS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'room.joined': Object.freeze(['hsid', 'repoId', 'lane', 'branch', 'view', 'resumed']),
  'room.left': Object.freeze(['hsid', 'repoId', 'reason']),
  'room.status': Object.freeze(['hsid', 'repoId', 'textHash', 'bytes', 'tainted']),
  'room.lane': Object.freeze(['repoId', 'lane', 'from', 'to', 'branch']),
  'room.overlap': Object.freeze(['repoId', 'hsid', 'other', 'path', 'via', 'leaseId']),
  'lease.taken': Object.freeze(['leaseId', 'gen', 'holder', 'repoId', 'lane', 'target', 'scope', 'mode', 'state', 'expiresAt', 'noteHash']),
  'lease.renewed': Object.freeze(['leaseId', 'gen', 'expiresAt']),
  'lease.enforced': Object.freeze(['leaseId', 'gen', 'connId']),
  'lease.released': Object.freeze(['leaseId', 'gen', 'reason']),
  'lease.refused': Object.freeze(['holder', 'repoId', 'target', 'why', 'against']),
  'request.lease.release': Object.freeze(['leaseId']),
  'request.lease.enforce': Object.freeze(['leaseId']),
});
export const ROOM_KIND_PAYLOAD_OPTIONAL: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'room.joined': Object.freeze(['branch', 'resumed']),
  'room.lane': Object.freeze(['branch']),
  // no path: the write landed on a file whose path a row cannot carry (isRoomFilePath)
  'room.overlap': Object.freeze(['leaseId', 'path']),
  'lease.taken': Object.freeze(['noteHash']),
});

/**
 * The value checks of one room row (event.ts validateKindPayload has already checked that the payload is a closed
 * object with every required key). Returns false for a kind that is not a room row.
 */
export function checkRoomKindPayload(c: Checker, kind: string, v: Record<string, unknown>): boolean {
  switch (kind) {
    case 'room.joined':
      if ('hsid' in v) hsid(c, 'hsid', v.hsid);
      if ('repoId' in v) repoId(c, 'repoId', v.repoId);
      if ('lane' in v) checkRoomLane(c, 'lane', v.lane);
      if ('branch' in v) branch(c, 'branch', v.branch);
      if ('view' in v) c.closedEnum('view', v.view, ROOM_VIEWS);
      if ('resumed' in v && v.resumed !== true) c.fail('resumed', 'is true or absent');
      return true;
    case 'room.left':
      if ('hsid' in v) hsid(c, 'hsid', v.hsid);
      if ('repoId' in v) repoId(c, 'repoId', v.repoId);
      if ('reason' in v) c.closedEnum('reason', v.reason, ROOM_LEFT_REASONS);
      return true;
    case 'room.status':
      if ('hsid' in v) hsid(c, 'hsid', v.hsid);
      if ('repoId' in v) repoId(c, 'repoId', v.repoId);
      if ('textHash' in v) c.str('textHash', v.textHash, SHA256_TAGGED, 'sha256:<hex> (the status text is a blob)');
      if ('bytes' in v) nonNeg(c, 'bytes', v.bytes);
      if ('tainted' in v) c.bool('tainted', v.tainted);
      return true;
    case 'room.lane':
      if ('repoId' in v) repoId(c, 'repoId', v.repoId);
      if ('lane' in v) checkRoomLane(c, 'lane', v.lane);
      for (const k of ['from', 'to'] as const) if (k in v && !isRoomHead(v[k])) c.fail(k, `must be refs/heads/<plain branch>, a 40 or 64 hex commit id, or ${ROOM_HEAD_UNNAMED}`);
      if ('branch' in v) branch(c, 'branch', v.branch);
      if ('branch' in v && v.to === ROOM_HEAD_UNNAMED) c.fail('branch', `is absent when to is ${ROOM_HEAD_UNNAMED}`);
      return true;
    case 'room.overlap':
      if ('repoId' in v) repoId(c, 'repoId', v.repoId);
      if ('hsid' in v) hsid(c, 'hsid', v.hsid);
      if ('other' in v) hsid(c, 'other', v.other);
      if ('hsid' in v && 'other' in v && v.hsid === v.other) c.fail('other', 'is another session');
      if ('path' in v && !isRoomFilePath(v.path)) c.fail('path', 'must be a repo-relative file path in NFC');
      if ('via' in v) c.closedEnum('via', v.via, ROOM_OVERLAP_VIAS);
      if ('leaseId' in v) leaseId(c, 'leaseId', v.leaseId);
      if (v.via === 'lease' && !('leaseId' in v)) c.fail('leaseId', 'names the lease when via is lease');
      if (v.via === 'footprint' && 'leaseId' in v) c.fail('leaseId', 'is only for via lease');
      return true;
    case 'lease.taken':
      if ('leaseId' in v) leaseId(c, 'leaseId', v.leaseId);
      if ('gen' in v) c.int('gen', v.gen, 1);
      if ('holder' in v) hsid(c, 'holder', v.holder);
      if ('repoId' in v) repoId(c, 'repoId', v.repoId);
      if ('lane' in v) checkRoomLane(c, 'lane', v.lane);
      if ('target' in v) checkLeaseTarget(c, 'target', v.target);
      if ('scope' in v) c.closedEnum('scope', v.scope, LEASE_SCOPES);
      if ('mode' in v) c.closedEnum('mode', v.mode, LEASE_MODES);
      if ('state' in v) c.closedEnum('state', v.state, LEASE_STATES);
      if ('expiresAt' in v) c.str('expiresAt', v.expiresAt, ISO_DATE_TIME, 'an ISO date-time');
      if ('noteHash' in v) c.str('noteHash', v.noteHash, SHA256_TAGGED, 'sha256:<hex> (the note is a blob)');
      if (isPlainObject(v.target)) {
        const t = v.target;
        // a path lease covers its lane; a resource the kernel knows has the scope the spec gives it
        if ('path' in t && v.scope === 'repo') c.fail('scope', 'a path lease has lane scope');
        // a path lease is never TAKEN enforced: only the human's request.lease.enforce enforces one, as a later
        // lease.enforced{connId} row
        if ('path' in t && v.state === 'enforced') c.fail('state', 'a path lease is taken advisory');
        if (typeof t.resource === 'string') {
          const known = (LEASE_KNOWN_RESOURCES.lane as readonly string[]).includes(t.resource) ? 'lane' : (LEASE_KNOWN_RESOURCES.repo as readonly string[]).includes(t.resource) ? 'repo' : null;
          if (known !== null && (v.scope === 'lane' || v.scope === 'repo') && v.scope !== known) c.fail('scope', `${t.resource} has ${known} scope`);
          // nothing in the kernel reads an unknown resource, so it is never enforced
          if (known === null && v.state === 'enforced') c.fail('state', 'an unknown resource is advisory');
        }
      }
      return true;
    case 'lease.renewed':
      if ('leaseId' in v) leaseId(c, 'leaseId', v.leaseId);
      if ('gen' in v) c.int('gen', v.gen, 1);
      if ('expiresAt' in v) c.str('expiresAt', v.expiresAt, ISO_DATE_TIME, 'an ISO date-time');
      return true;
    case 'lease.enforced':
      if ('leaseId' in v) leaseId(c, 'leaseId', v.leaseId);
      if ('gen' in v) c.int('gen', v.gen, 1);
      if ('connId' in v) c.str('connId', v.connId, ID_PATTERNS.conn, "conn:<ULID> (the human's connection)");
      return true;
    case 'lease.released':
      if ('leaseId' in v) leaseId(c, 'leaseId', v.leaseId);
      if ('gen' in v) c.int('gen', v.gen, 1);
      if ('reason' in v) c.closedEnum('reason', v.reason, LEASE_RELEASE_REASONS);
      return true;
    case 'lease.refused':
      if ('holder' in v) hsid(c, 'holder', v.holder);
      if ('repoId' in v) repoId(c, 'repoId', v.repoId);
      // a bad-target refusal still names a target of the closed shape: the kernel refuses a malformed one before any row
      if ('target' in v) checkLeaseTarget(c, 'target', v.target);
      if ('why' in v) c.closedEnum('why', v.why, LEASE_REFUSED_WHYS);
      if ('against' in v && c.arr('against', v.against)) {
        if (v.against.length > ROOM_CAPS.leasesPerRoom) c.fail('against', `names at most ${ROOM_CAPS.leasesPerRoom} leases`);
        v.against.forEach((x, i) => leaseId(c, `against[${i}]`, x));
        if (new Set(v.against).size !== v.against.length) c.fail('against', 'names each lease once');
      }
      return true;
    case 'request.lease.release':
    case 'request.lease.enforce':
      if ('leaseId' in v) leaseId(c, 'leaseId', v.leaseId);
      return true;
    default:
      return false;
  }
}

/* ── status.rooms (the human class only) ──────────────────────────────────────────────────────────────────────── */

export const STATUS_ROOM_KEYS = ['repoId', 'label', 'participants', 'hidden', 'leases'] as const;
export const STATUS_ROOM_PARTICIPANT_KEYS = ['hsid', 'lane', 'branch', 'view', 'state', 'lastActiveAt', 'tainted', 'footprint', 'status', 'leases'] as const;
export const STATUS_ROOM_PARTICIPANT_OPTIONAL = ['branch', 'status'] as const;
export const STATUS_ROOM_FOOTPRINT_KEYS = ['n', 'paths'] as const;
export const STATUS_ROOM_STATUS_KEYS = ['text', 'at', 'tainted'] as const;
export const STATUS_ROOM_HIDDEN_KEYS = ['n'] as const;
export const STATUS_ROOM_LEASE_KEYS = ['leaseId', 'gen', 'holder', 'lane', 'target', 'scope', 'mode', 'state', 'stale', 'expiresAt', 'note'] as const;
export const STATUS_ROOM_LEASE_OPTIONAL = ['note'] as const;
/** The room's label: the repo folder's name as the kernel shows it (display text). */
export const ROOM_LABEL_MAX = 80;

export interface StatusRoomLease {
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
  note?: string;
}
export interface StatusRoomParticipant {
  hsid: string;
  lane: RoomLane;
  branch?: string;
  view: RoomView;
  state: RoomParticipantState;
  lastActiveAt: string;
  /** the kernel's own taint fact for the session now, at every view (a session the kernel does not know reads as tainted) */
  tainted: boolean;
  /** `n` counts every distinct path written, one a row cannot carry too; `paths` lists only those a row can carry */
  footprint: { n: number; paths: string[] };
  status?: { text: string; at: string; tainted: boolean };
  leases: string[];
}
export interface StatusRoom {
  repoId: string;
  label: string;
  participants: StatusRoomParticipant[];
  hidden: { n: number };
  leases: StatusRoomLease[];
}

/** status.rooms: the closed check of the whole list (strict: what the kernel emits). Returns errors; [] = valid. */
export function validateStatusRooms(value: unknown): string[] {
  const c = new Checker('strict');
  if (!c.arr('rooms', value)) return c.errors;
  value.forEach((room, i) => {
    const p = `rooms[${i}]`;
    if (!c.obj(p, room)) return;
    c.closed(p, room, STATUS_ROOM_KEYS);
    c.required(p, room, STATUS_ROOM_KEYS);
    if ('repoId' in room) repoId(c, `${p}.repoId`, room.repoId);
    if ('label' in room && !isRoomText(room.label, ROOM_LABEL_MAX)) c.fail(`${p}.label`, `must be single-line text of 1..${ROOM_LABEL_MAX} code points`);
    if ('participants' in room && c.arr(`${p}.participants`, room.participants)) {
      if (room.participants.length > ROOM_CAPS.participants) c.fail(`${p}.participants`, `at most ${ROOM_CAPS.participants}`);
      room.participants.forEach((x, j) => checkParticipant(c, `${p}.participants[${j}]`, x));
    }
    if ('hidden' in room && c.obj(`${p}.hidden`, room.hidden)) {
      c.closed(`${p}.hidden`, room.hidden, STATUS_ROOM_HIDDEN_KEYS);
      c.required(`${p}.hidden`, room.hidden, STATUS_ROOM_HIDDEN_KEYS);
      if ('n' in room.hidden) nonNeg(c, `${p}.hidden.n`, room.hidden.n);
    }
    if ('leases' in room && c.arr(`${p}.leases`, room.leases)) {
      if (room.leases.length > ROOM_CAPS.leasesPerRoom) c.fail(`${p}.leases`, `at most ${ROOM_CAPS.leasesPerRoom}`);
      room.leases.forEach((x, j) => checkStatusLease(c, `${p}.leases[${j}]`, x));
    }
  });
  return c.errors;
}

function checkParticipant(c: Checker, p: string, x: unknown): void {
  if (!c.obj(p, x)) return;
  c.closed(p, x, STATUS_ROOM_PARTICIPANT_KEYS);
  c.required(p, x, STATUS_ROOM_PARTICIPANT_KEYS.filter((k) => !(STATUS_ROOM_PARTICIPANT_OPTIONAL as readonly string[]).includes(k)));
  if ('hsid' in x) hsid(c, `${p}.hsid`, x.hsid);
  if ('lane' in x) checkRoomLane(c, `${p}.lane`, x.lane);
  if ('branch' in x) branch(c, `${p}.branch`, x.branch);
  if ('view' in x) c.closedEnum(`${p}.view`, x.view, ROOM_VIEWS);
  if ('state' in x) c.closedEnum(`${p}.state`, x.state, ROOM_PARTICIPANT_STATES);
  if ('lastActiveAt' in x) c.str(`${p}.lastActiveAt`, x.lastActiveAt, ISO_DATE_TIME, 'an ISO date-time');
  if ('tainted' in x) c.bool(`${p}.tainted`, x.tainted);
  if ('footprint' in x && c.obj(`${p}.footprint`, x.footprint)) {
    const f = x.footprint;
    c.closed(`${p}.footprint`, f, STATUS_ROOM_FOOTPRINT_KEYS);
    c.required(`${p}.footprint`, f, STATUS_ROOM_FOOTPRINT_KEYS);
    if ('n' in f) nonNeg(c, `${p}.footprint.n`, f.n);
    if ('paths' in f && c.arr(`${p}.footprint.paths`, f.paths)) {
      if (f.paths.length > ROOM_CAPS.footprint) c.fail(`${p}.footprint.paths`, `at most ${ROOM_CAPS.footprint}`);
      f.paths.forEach((q, k) => {
        if (!isRoomFilePath(q)) c.fail(`${p}.footprint.paths[${k}]`, 'must be a repo-relative file path in NFC');
      });
      if (typeof f.n === 'number' && f.n < f.paths.length) c.fail(`${p}.footprint.n`, 'counts at least the paths listed');
    }
  }
  if ('status' in x && c.obj(`${p}.status`, x.status)) {
    const s = x.status;
    c.closed(`${p}.status`, s, STATUS_ROOM_STATUS_KEYS);
    c.required(`${p}.status`, s, STATUS_ROOM_STATUS_KEYS);
    if ('text' in s && !isRoomText(s.text, ROOM_TEXT_MAX.status)) c.fail(`${p}.status.text`, `must be single-line text of 1..${ROOM_TEXT_MAX.status} code points`);
    if ('at' in s) c.str(`${p}.status.at`, s.at, ISO_DATE_TIME, 'an ISO date-time');
    if ('tainted' in s) c.bool(`${p}.status.tainted`, s.tainted);
  }
  if ('leases' in x && c.arr(`${p}.leases`, x.leases)) {
    if (x.leases.length > ROOM_CAPS.leasesPerParticipant) c.fail(`${p}.leases`, `at most ${ROOM_CAPS.leasesPerParticipant}`);
    x.leases.forEach((q, k) => leaseId(c, `${p}.leases[${k}]`, q));
  }
  // a loop session shows lane and state only; a hidden or sensitive one shows lane and leases only
  if (x.view === 'lane-state' || x.view === 'lane-leases') {
    if ('branch' in x) c.fail(`${p}.branch`, `is not shown at view ${String(x.view)}`);
    if ('status' in x) c.fail(`${p}.status`, `is not shown at view ${String(x.view)}`);
    if (isPlainObject(x.footprint) && Array.isArray(x.footprint.paths) && (x.footprint.paths.length > 0 || x.footprint.n !== 0)) c.fail(`${p}.footprint`, `is empty at view ${String(x.view)}`);
  }
  if (x.view === 'lane-state' && Array.isArray(x.leases) && x.leases.length > 0) c.fail(`${p}.leases`, 'is empty at view lane-state');
}

function checkStatusLease(c: Checker, p: string, x: unknown): void {
  if (!c.obj(p, x)) return;
  c.closed(p, x, STATUS_ROOM_LEASE_KEYS);
  c.required(p, x, STATUS_ROOM_LEASE_KEYS.filter((k) => !(STATUS_ROOM_LEASE_OPTIONAL as readonly string[]).includes(k)));
  if ('leaseId' in x) leaseId(c, `${p}.leaseId`, x.leaseId);
  if ('gen' in x) c.int(`${p}.gen`, x.gen, 1);
  if ('holder' in x) hsid(c, `${p}.holder`, x.holder);
  if ('lane' in x) checkRoomLane(c, `${p}.lane`, x.lane);
  if ('target' in x) checkLeaseTarget(c, `${p}.target`, x.target);
  if ('scope' in x) c.closedEnum(`${p}.scope`, x.scope, LEASE_SCOPES);
  if ('mode' in x) c.closedEnum(`${p}.mode`, x.mode, LEASE_MODES);
  if ('state' in x) c.closedEnum(`${p}.state`, x.state, LEASE_STATES);
  if ('stale' in x) c.bool(`${p}.stale`, x.stale);
  if ('expiresAt' in x) c.str(`${p}.expiresAt`, x.expiresAt, ISO_DATE_TIME, 'an ISO date-time');
  if ('note' in x && !isRoomText(x.note, ROOM_TEXT_MAX.note)) c.fail(`${p}.note`, `must be single-line text of 1..${ROOM_TEXT_MAX.note} code points`);
}

/** What the client API descriptor publishes of the room (client-api.ts `rooms`), so a change to any of it moves clientApiId. */
export const ROOMS_DESCRIPTOR = Object.freeze({
  feature: ROOMS_HELLO_FEATURE,
  rows: [...ROOM_ROW_KINDS],
  requests: [...LEASE_REQUEST_KINDS],
  tools: [...ROOM_TOOLS],
  reserved: { kinds: [...ROOM_RESERVED_KINDS], tools: [...ROOM_RESERVED_TOOLS] },
  laneKinds: [...ROOM_LANE_KINDS],
  views: [...ROOM_VIEWS],
  participantStates: [...ROOM_PARTICIPANT_STATES],
  leftReasons: [...ROOM_LEFT_REASONS],
  overlapVias: [...ROOM_OVERLAP_VIAS],
  lease: {
    idPattern: LEASE_ID_PATTERN.source,
    states: [...LEASE_STATES],
    modes: [...LEASE_MODES],
    scopes: [...LEASE_SCOPES],
    releaseReasons: [...LEASE_RELEASE_REASONS],
    refusedWhys: [...LEASE_REFUSED_WHYS],
    targetKeys: ['path', 'resource'],
    resourcePattern: LEASE_RESOURCE_PATTERN.source,
    knownResources: { lane: [...LEASE_KNOWN_RESOURCES.lane], repo: [...LEASE_KNOWN_RESOURCES.repo] },
    ttlMin: { path: { ...LEASE_TTL_MIN.path }, resource: { ...LEASE_TTL_MIN.resource } },
  },
  caps: { ...ROOM_CAPS },
  textMax: { ...ROOM_TEXT_MAX, label: ROOM_LABEL_MAX },
  pathMax: ROOM_PATH_MAX,
  branchPattern: ROOM_BRANCH_PATTERN.source,
  head: { refPrefix: ROOM_HEAD_REF_PREFIX, commitPattern: ROOM_HEAD_COMMIT_PATTERN.source, unnamed: ROOM_HEAD_UNNAMED },
  status: {
    field: 'status.rooms',
    keys: [...STATUS_ROOM_KEYS],
    participantKeys: [...STATUS_ROOM_PARTICIPANT_KEYS],
    participantOptional: [...STATUS_ROOM_PARTICIPANT_OPTIONAL],
    footprintKeys: [...STATUS_ROOM_FOOTPRINT_KEYS],
    statusKeys: [...STATUS_ROOM_STATUS_KEYS],
    hiddenKeys: [...STATUS_ROOM_HIDDEN_KEYS],
    leaseKeys: [...STATUS_ROOM_LEASE_KEYS],
    leaseOptional: [...STATUS_ROOM_LEASE_OPTIONAL],
  },
});

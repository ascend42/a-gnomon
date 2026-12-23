/**
 * @symbol #gui-room
 *
 * #gui-room (spec §3.10 "Client API and GUI", 8.3:linked-sessions slices 13 and 14; design: luna-room-ui.md
 * revision 3): the page's room state and the view model of the session rail. PURE: no DOM, no clock of its own.
 *
 *   RoomState  what the kernel said about rooms: `status.rooms`, each entry checked again with the contract's
 *              validator (an entry that fails is dropped), then the followed `room.*` and `lease.*` rows of the ONE
 *              log follow, each checked with the contract's payload check and applied in seq order. A row at or
 *              before the status read, a row older than the last one applied, a row that is not the kernel's, and a
 *              row about a room or a lease this page does not hold are ignored.
 *   buildRail  the rail's view model: sessions grouped by LOCATION. A session that is a participant of a room is in
 *              that repo's group, across lanes. Any other session is grouped by its folder. A session with no
 *              folder is a group of its own. Groups: repos, then folders, then the rest, each by name. Rows: open
 *              order. Lanes: the main checkout, then worktrees by name.
 *
 * A location is keyed by a HASH, never a path: a room by its `repoId`, a plain folder by `folderLocationHash`
 * (sha256 of a fixed prefix and the folder, computed in the page). The two preference keys `groupsCollapsed` and
 * `pinnedLocations` hold only these hashes. A pinned location with no live session is named from a folder the page
 * already holds from kernel rows (a past session's folder), found by hashing those folders.
 *
 * Text from the room (labels, branch and worktree names) is carried here as plain strings; the DOM layer writes each
 * with textContent. Nothing an agent wrote is part of a control's label: `toggleLabel`, `addLabel`, `pinLabel` and the
 * room key's words are composed from the kernel's label or a folder name the human chose, and counts.
 */
import { displayPath } from './launch.js';
import { ROOMS_HELLO_FEATURE, ROOM_ROW_KINDS, isKnownLeaseResource, sha256Tagged, validateKindPayload, validateStatusRooms, type RoomLane, type StatusRoom, type StatusRoomLease, type StatusRoomParticipant } from '@a-company/gnomon-contracts';

export const ROOMS_FEATURE = ROOMS_HELLO_FEATURE;
/** The most location hashes a preference list holds (the contract's cap). */
export const LOCATION_LIST_MAX = 64;
/** A location hash: the repoId format. */
export const LOCATION_HASH = /^sha256:[0-9a-f]{64}$/;
/** Rows of a group past which its quiet rows fold under one key. */
export const FOLD_OVER = 8;
/** Collision rows kept per room (the room leaf composes its notices from them). */
export const ROOM_NOTICES_MAX = 20;
/** Leases whose holder and target the page remembers after they leave status (a notice names them). */
export const LEASES_SEEN_MAX = 512;
/** How long the line "Unpinned … · Undo" stands. */
export const UNPIN_UNDO_MS = 8000;

const FOLDER_PREFIX = 'gnomon-gui:location:v1\n';
const SESSION_PREFIX = 'gnomon-gui:location-session:v1\n';

/** The page's own key of a plain folder: a hash in the repoId format. The folder itself is never stored or sent. */
export function folderLocationHash(folder: string): string {
  return sha256Tagged(FOLDER_PREFIX + folder);
}
const sessionLocationHash = (hsid: string): string => sha256Tagged(SESSION_PREFIX + hsid);
export const isLocationHash = (v: unknown): v is string => typeof v === 'string' && LOCATION_HASH.test(v);

/** A preference list as the page uses it: location hashes only, each once, at most 64. */
export function hashList(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return [...new Set(v.filter(isLocationHash))].slice(-LOCATION_LIST_MAX);
}
/** Add or remove hashes; the oldest entries go when the list would pass its cap. */
export function withHashes(list: readonly string[], keys: readonly string[], on: boolean): string[] {
  const ks = keys.filter(isLocationHash);
  const rest = list.filter((k) => isLocationHash(k) && !ks.includes(k));
  return on ? [...rest, ...new Set(ks)].slice(-LOCATION_LIST_MAX) : rest;
}

/* ── the room state ───────────────────────────────────────────────────────────────────────────────────────────── */

export interface RoomRow {
  seq: number;
  kind: string;
  at?: string;
  principal?: string;
  payload?: unknown;
}
/** A followed collision or lease row the room leaf composes a notice from. */
export interface RoomNotice {
  seq: number;
  kind: string;
  at: string | null;
  payload: Record<string, unknown>;
}
const ROW_KINDS: ReadonlySet<string> = new Set(ROOM_ROW_KINDS);
export const isRoomRowKind = (kind: string): boolean => ROW_KINDS.has(kind);

const cloneRoom = (r: StatusRoom): StatusRoom => structuredClone(r);

export class RoomState {
  /** the kernel negotiated the hello feature `rooms` */
  negotiated = false;
  readonly rooms = new Map<string, StatusRoom>();
  readonly #notices = new Map<string, RoomNotice[]>();
  readonly #seen = new Map<string, number>();
  #watermark = 0;
  #lastSeq = 0;
  /** entries of the last status read that failed the contract's check */
  dropped = 0;
  /** every lease this page has seen (status or a followed lease.taken), so a notice can name a lease that has since left status */
  readonly #leaseSeen = new Map<string, { holder: string; target: StatusRoomLease['target'] }>();

  /** The holder and target of a lease the page has seen, or null. */
  leaseSeen(leaseId: string): { holder: string; target: StatusRoomLease['target'] } | null {
    return this.#leaseSeen.get(leaseId) ?? null;
  }
  #see(l: { leaseId: string; holder: string; target: StatusRoomLease['target'] }): void {
    this.#leaseSeen.delete(l.leaseId);
    this.#leaseSeen.set(l.leaseId, { holder: l.holder, target: structuredClone(l.target) });
    while (this.#leaseSeen.size > LEASES_SEEN_MAX) this.#leaseSeen.delete(this.#leaseSeen.keys().next().value as string);
  }

  /** A new connection: nothing is known until its status is read. */
  reset(negotiated: boolean): void {
    this.negotiated = negotiated;
    this.rooms.clear();
    this.#notices.clear();
    this.#watermark = 0;
    this.#lastSeq = 0;
    this.dropped = 0;
  }

  /**
   * `status.rooms` as read, with the log seq the page had applied when it arrived. Each entry is checked alone, so
   * one bad entry does not drop the others. Without the feature, or with no list, there are no rooms.
   */
  setStatus(raw: unknown, headSeq: number): void {
    this.rooms.clear();
    this.dropped = 0;
    this.#watermark = Math.max(this.#watermark, headSeq);
    if (!this.negotiated || !Array.isArray(raw)) return;
    for (const entry of raw.slice(0, LOCATION_LIST_MAX)) {
      if (validateStatusRooms([entry]).length > 0) {
        this.dropped++;
        continue;
      }
      const r = cloneRoom(entry as StatusRoom);
      if (this.rooms.has(r.repoId)) this.dropped++;
      else {
        this.rooms.set(r.repoId, r);
        for (const l of r.leases) this.#see(l);
      }
    }
    for (const k of [...this.#notices.keys()]) if (!this.rooms.has(k)) this.#notices.delete(k);
  }

  /** The room a session is a participant of. */
  roomOf(hsid: string): StatusRoom | null {
    for (const r of this.rooms.values()) if (r.participants.some((p) => p.hsid === hsid)) return r;
    return null;
  }
  notices(repoId: string): readonly RoomNotice[] {
    return this.#notices.get(repoId) ?? [];
  }
  /** The human looked at the room: its collisions so far no longer mark the group. */
  markSeen(repoId: string): void {
    this.#seen.set(repoId, this.#lastSeq);
  }
  /** A collision the human has not looked at, between two sessions that are both still in the room. */
  conflict(repoId: string): boolean {
    const r = this.rooms.get(repoId);
    if (!r) return false;
    const here = (h: unknown): boolean => typeof h === 'string' && r.participants.some((p) => p.hsid === h);
    const seen = this.#seen.get(repoId) ?? 0;
    return this.notices(repoId).some((n) => {
      if (n.seq <= seen) return false;
      if (n.kind === 'room.overlap') return here(n.payload.hsid) && here(n.payload.other);
      return n.kind === 'lease.refused' && n.payload.why === 'conflict' && here(n.payload.holder);
    });
  }

  /**
   * One followed row. True when it changed what the page holds (the caller then reads status again: a row carries
   * no label, status text or taint). Ignored: another kind, a seq at or before the status read or the last row
   * applied, a principal that is not the kernel's, a payload the contract refuses, an unknown room or lease.
   */
  applyRow(row: RoomRow, o: { kernelPrincipal?: string | null } = {}): boolean {
    if (!this.negotiated || !row || !isRoomRowKind(row.kind)) return false;
    if (!Number.isFinite(row.seq) || row.seq <= this.#watermark || row.seq <= this.#lastSeq) return false;
    if (o.kernelPrincipal && row.principal !== o.kernelPrincipal) return false;
    if (validateKindPayload(row.kind, row.payload).length > 0) return false;
    const p = row.payload as Record<string, unknown>;
    if (!this.#apply(row, p)) return false;
    this.#lastSeq = row.seq;
    return true;
  }

  #leaseRoom(leaseId: unknown): { room: StatusRoom; lease: StatusRoomLease } | null {
    for (const room of this.rooms.values()) {
      const lease = room.leases.find((l) => l.leaseId === leaseId);
      if (lease) return { room, lease };
    }
    return null;
  }
  #note(repoId: string, row: RoomRow, p: Record<string, unknown>): void {
    const list = this.#notices.get(repoId) ?? [];
    list.push({ seq: row.seq, kind: row.kind, at: typeof row.at === 'string' ? row.at : null, payload: structuredClone(p) });
    while (list.length > ROOM_NOTICES_MAX) list.shift();
    this.#notices.set(repoId, list);
  }
  #dropIfEmpty(room: StatusRoom): void {
    if (room.participants.length === 0 && room.leases.length === 0) {
      this.rooms.delete(room.repoId);
      this.#notices.delete(room.repoId);
    }
  }

  #apply(row: RoomRow, p: Record<string, unknown>): boolean {
    const at = typeof row.at === 'string' ? row.at : new Date(0).toISOString();
    switch (row.kind) {
      case 'room.joined': {
        const repoId = p.repoId as string;
        const hsid = p.hsid as string;
        for (const other of this.rooms.values()) {
          if (other.repoId === repoId) continue;
          const had = other.participants.length;
          other.participants = other.participants.filter((x) => x.hsid !== hsid);
          if (other.participants.length !== had) this.#dropIfEmpty(other);
        }
        let room = this.rooms.get(repoId);
        if (!room) {
          if (this.rooms.size >= LOCATION_LIST_MAX) return false;
          // the label arrives with the next status read; until then the rail names the group by its folder
          room = { repoId, label: '', participants: [], hidden: { n: 0 }, leases: [] };
          this.rooms.set(repoId, room);
        }
        const was = room.participants.find((x) => x.hsid === hsid);
        const view = p.view as StatusRoomParticipant['view'];
        const next: StatusRoomParticipant = {
          hsid,
          lane: structuredClone(p.lane) as RoomLane,
          ...(typeof p.branch === 'string' && view === 'full' ? { branch: p.branch } : {}),
          view,
          state: was?.state ?? 'idle',
          lastActiveAt: at,
          tainted: was?.tainted ?? false,
          footprint: was?.footprint ?? { n: 0, paths: [] },
          leases: was?.leases ?? [],
        };
        room.participants = [...room.participants.filter((x) => x.hsid !== hsid), next];
        room.hidden = { n: room.participants.filter((x) => x.view === 'lane-leases').length };
        this.#note(repoId, row, p);
        return true;
      }
      case 'room.left': {
        const room = this.rooms.get(p.repoId as string);
        if (!room || !room.participants.some((x) => x.hsid === p.hsid)) return false;
        room.participants = room.participants.filter((x) => x.hsid !== p.hsid);
        room.leases = room.leases.filter((l) => l.holder !== p.hsid);
        room.hidden = { n: room.participants.filter((x) => x.view === 'lane-leases').length };
        this.#note(room.repoId, row, p);
        this.#dropIfEmpty(room);
        return true;
      }
      case 'room.status': {
        const room = this.rooms.get(p.repoId as string);
        return !!room && room.participants.some((x) => x.hsid === p.hsid);
      }
      case 'room.lane': {
        const room = this.rooms.get(p.repoId as string);
        if (!room) return false;
        const lane = p.lane as RoomLane;
        for (const x of room.participants) {
          if (!sameLane(x.lane, lane) || x.view !== 'full') continue;
          if (typeof p.branch === 'string') x.branch = p.branch;
          else delete x.branch;
        }
        this.#note(room.repoId, row, p);
        return true;
      }
      case 'room.overlap':
      case 'lease.refused': {
        const room = this.rooms.get(p.repoId as string);
        if (!room) return false;
        this.#note(room.repoId, row, p);
        return true;
      }
      case 'lease.taken': {
        const room = this.rooms.get(p.repoId as string);
        const holder = room?.participants.find((x) => x.hsid === p.holder);
        if (!room || !holder) return false;
        const lease: StatusRoomLease = {
          leaseId: p.leaseId as string,
          gen: p.gen as number,
          holder: holder.hsid,
          lane: structuredClone(p.lane) as RoomLane,
          target: structuredClone(p.target) as StatusRoomLease['target'],
          scope: p.scope as StatusRoomLease['scope'],
          mode: p.mode as StatusRoomLease['mode'],
          state: p.state as StatusRoomLease['state'],
          stale: false,
          expiresAt: p.expiresAt as string,
        };
        room.leases = [...room.leases.filter((l) => l.leaseId !== lease.leaseId), lease];
        this.#see(lease);
        if (!holder.leases.includes(lease.leaseId) && holder.view !== 'lane-state') holder.leases = [...holder.leases, lease.leaseId];
        this.#note(room.repoId, row, p);
        return true;
      }
      case 'lease.renewed':
      case 'lease.enforced':
      case 'lease.released': {
        const hit = this.#leaseRoom(p.leaseId);
        if (!hit || (p.gen as number) < hit.lease.gen) return false;
        const { room, lease } = hit;
        if (row.kind === 'lease.released') {
          room.leases = room.leases.filter((l) => l.leaseId !== lease.leaseId);
          for (const x of room.participants) x.leases = x.leases.filter((id) => id !== lease.leaseId);
        } else {
          lease.gen = p.gen as number;
          if (row.kind === 'lease.renewed') {
            lease.expiresAt = p.expiresAt as string;
            lease.stale = false;
          } else lease.state = 'enforced';
        }
        this.#note(room.repoId, row, p);
        this.#dropIfEmpty(room);
        return true;
      }
      default:
        return false;
    }
  }
}

const sameLane = (a: RoomLane, b: RoomLane): boolean => a.kind === b.kind && (a.name ?? '') === (b.name ?? '');

/* ── the rail's view model ────────────────────────────────────────────────────────────────────────────────────── */

/** A session as the rail knows it from kernel rows (the store), with what the page already says about it. */
export interface RailSession {
  hsid: string;
  /** the row's display title (the store's sessionTitle) */
  title: string;
  /** the name the human gave it; null when it has none */
  name: string | null;
  state: string;
  /** cards waiting on the human */
  pending: number;
  openedSeq: number;
  /** the folder the kernel opened it in (session.open cwd) */
  cwd: string | null;
  /** the repo name of its rows' scope, when it has one */
  repo: string | null;
  /** the worktree folder the kernel logged at open, when it runs in one */
  worktree: string | null;
  loop: boolean;
  /** removed from the sidebar on this device (an undo line may still stand in its place) */
  hidden: boolean;
  lastAt: string | null;
}
/** A folder the page holds from kernel rows, for naming a pinned location that has no live session. */
export interface KnownFolder {
  folder: string;
  repo: string | null;
}
export type StapleForm = 'enf' | 'solid' | 'adv' | 'stale';
export interface RailRowView {
  hsid: string;
  staple: StapleForm | null;
  /** the staple in words (for a screen reader and the title) */
  stapleWords: string | null;
  /** the kernel's taint fact for a room participant */
  tainted: boolean;
  loop: boolean;
}
export interface RailLaneView {
  kind: 'main' | 'wt' | 'flat';
  /** a worktree's name (a name a session can write: shown dash-underlined, never in a control) */
  name: string | null;
  /** the lane's branch (the same) */
  branch: string | null;
  rows: RailRowView[];
  /** quiet rows folded under "▸ N idle" */
  folded: RailRowView[];
  foldKey: string;
  foldOpen: boolean;
  hidden: { n: number; words: string; staple: StapleForm | null } | null;
}
export interface RoomKeyView {
  repoId: string;
  /** "4 leases · 1 enforced", or "no leases" */
  words: string;
  /** the key's full name: kernel words and counts only */
  label: string;
}
export interface RailGroupView {
  /** the location hash */
  key: string;
  /** every hash this location answers to (a room also answers to its folder's hash) */
  keys: string[];
  kind: 'repo' | 'folder' | 'none' | 'undo';
  /** the group's name: a room's label, else a folder's name */
  name: string;
  /** a plain folder's path for display, cut in the middle by the DOM layer: head and tail */
  path: { head: string; tail: string } | null;
  /** the folder a session started from this group opens in: the one the page holds from kernel rows */
  folder: string | null;
  /** the key of the project hue */
  hueKey: string;
  /** sessions shown or foldable (not hidden ones) */
  count: number;
  hiddenN: number;
  collapsed: boolean;
  pinned: boolean;
  canPin: boolean;
  /** a pinned location with no live session: one line, no caret */
  empty: boolean;
  /** the count text of the header line, and the part in the warning ink */
  countText: string;
  attention: string | null;
  conflict: boolean;
  /** collapsed, with an enforced lease inside */
  enforced: boolean;
  /** the header's counts in full words, without the name (kernel counts and fixed words only) */
  summary: string;
  /** the header in full words: the name, then the summary */
  toggleLabel: string;
  addLabel: string;
  pinLabel: string;
  lanes: RailLaneView[];
  roomKey: RoomKeyView | null;
  /** a search is on: the group shows its matches and does not fold */
  searching: boolean;
}
export interface RailView {
  groups: RailGroupView[];
  /** sessions listed (the "Active n" count) */
  total: number;
}
export interface RailInput {
  sessions: readonly RailSession[];
  rooms: RoomState;
  collapsed: readonly string[];
  pinned: readonly string[];
  known?: readonly KnownFolder[];
  /** labels and folders of rooms seen in this page load, by repoId (a pinned room that emptied keeps its name) */
  remembered?: ReadonlyMap<string, { label: string; folder: string | null }>;
  /** the lowercased search text; '' when none */
  query?: string;
  /** whether a session matches the search (the page's one search rule), given its group's name */
  matches?: (s: RailSession, groupName: string) => boolean;
  /** fold keys the human opened */
  unfolded?: ReadonlySet<string>;
  /** the centre session: never folded */
  focused?: string | null;
  /** a location just unpinned while empty: its undo line stands where the location was */
  undo?: { key: string; name: string; folder: string | null; repo: boolean } | null;
}

const baseName = (p: string): string => displayPath(p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p);
/** A folder for display: the home folder reads as `~`. Head and tail, so the DOM layer cuts the middle. */
export function folderParts(folder: string): { head: string; tail: string } {
  const p = folder.replace(/[\\/]+$/, '') || folder;
  const m = /^(?:\/Users\/[^/]+|\/home\/[^/]+)(\/[\s\S]*)?$/.exec(p);
  const shown = displayPath(m ? `~${m[1] ?? ''}` : p);
  const cut = shown.lastIndexOf('/');
  return cut <= 0 ? { head: '', tail: shown } : { head: shown.slice(0, cut), tail: shown.slice(cut) };
}
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** A session's name in a kernel sentence: the human's name for it, else "session <short id>". Never its derived title. */
export function sessionSaidName(s: { name?: string | null; hsid: string }): string {
  return s.name ? s.name : `session ${s.hsid.slice(-4)}`;
}
const WORKING: ReadonlySet<string> = new Set(['streaming', 'working', 'running']);
const isWorking = (s: RailSession, part: StatusRoomParticipant | null): boolean => (part ? part.state === 'working' : false) || WORKING.has(s.state);
const TERMINAL_STATES: ReadonlySet<string> = new Set(['ended', 'failed', 'orphaned', 'refused', 'stopped', 'seen']);

/**
 * The state word of a grouped row (design 2c): new, working, idle 12m. Cards, a failure and the page's other notes
 * are the row's own (store.ts sessionNote); this is only the plain state.
 */
export function railStateWord(state: string, lastAt: string | null, now: number): string {
  if (state === 'open') return 'new';
  if (WORKING.has(state)) return 'working';
  if (state !== 'idle') return state;
  const t = lastAt ? Date.parse(lastAt) : NaN;
  const mins = Number.isFinite(t) ? Math.floor((now - t) / 60000) : 0;
  if (mins < 1) return 'idle';
  if (mins < 60) return `idle ${mins}m`;
  if (mins < 60 * 24) return `idle ${Math.floor(mins / 60)}h`;
  return `idle ${Math.floor(mins / (60 * 24))}d`;
}

const STAPLE_WORDS: Readonly<Record<StapleForm, string>> = Object.freeze({
  enf: 'holds an enforced lease',
  solid: 'holds a shared resource, in force',
  adv: 'holds an advisory lease',
  stale: 'holds a stale lease',
});
/** One staple for the leases a session holds: enforced path, then a resource in force, then advisory; dashed when every one is stale. */
export function stapleOf(leases: readonly StatusRoomLease[]): StapleForm | null {
  if (leases.length === 0) return null;
  const fresh = leases.filter((l) => !l.stale);
  if (fresh.length === 0) return 'stale';
  if (fresh.some((l) => 'path' in l.target && l.state === 'enforced')) return 'enf';
  if (fresh.some((l) => 'resource' in l.target && l.state === 'enforced')) return 'solid';
  return 'adv';
}
/** What hidden sessions of a lane hold, in kernel words: resources the kernel knows by name, anything else as a count. */
function holdsWords(leases: readonly StatusRoomLease[]): string {
  const names = [...new Set(leases.map((l) => ('resource' in l.target && isKnownLeaseResource(l.target.resource) ? l.target.resource : null)).filter((x): x is string => x !== null))];
  const other = leases.filter((l) => !('resource' in l.target) || !isKnownLeaseResource(l.target.resource)).length;
  const parts = [...names, ...(other ? [other === 1 ? 'a lease' : `${other} leases`] : [])];
  if (parts.length === 0) return '';
  return `holds ${parts.length <= 2 ? parts.join(' and ') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`}`;
}

interface Draft {
  key: string;
  keys: string[];
  kind: 'repo' | 'folder' | 'none';
  name: string;
  folder: string | null;
  room: StatusRoom | null;
  sessions: RailSession[];
}

const laneOrder = (a: RailLaneView, b: RailLaneView): number => (a.kind === b.kind ? (a.name ?? '').localeCompare(b.name ?? '') : a.kind === 'main' ? -1 : 1);
const KIND_ORDER: Readonly<Record<RailGroupView['kind'], number>> = Object.freeze({ repo: 0, folder: 1, none: 2, undo: 0 });

export function buildRail(input: RailInput): RailView {
  const { rooms } = input;
  const q = input.query ?? '';
  const collapsed = new Set(input.collapsed);
  const pinned = new Set(input.pinned);
  const drafts = new Map<string, Draft>();
  const byFolder = new Map<string, Draft>();
  const outside: RailSession[] = [];

  // 1. room participants: one group per repo, across lanes
  for (const s of input.sessions) {
    const room = rooms.negotiated ? rooms.roomOf(s.hsid) : null;
    if (!room) {
      outside.push(s);
      continue;
    }
    let d = drafts.get(room.repoId);
    if (!d) drafts.set(room.repoId, (d = { key: room.repoId, keys: [room.repoId], kind: 'repo', name: room.label, folder: null, room, sessions: [] }));
    d.sessions.push(s);
  }
  for (const d of drafts.values()) {
    const inMain = d.sessions.filter((s) => s.cwd && d.room!.participants.find((p) => p.hsid === s.hsid)?.lane.kind === 'main');
    const first = [...(inMain.length ? inMain : d.sessions.filter((s) => s.cwd))].sort((a, b) => a.openedSeq - b.openedSeq)[0];
    d.folder = first?.cwd ?? input.remembered?.get(d.key)?.folder ?? null;
    if (!d.name) d.name = input.remembered?.get(d.key)?.label || (d.folder ? baseName(d.folder) : 'repository');
    for (const s of d.sessions) {
      if (!s.cwd) continue;
      const fk = folderLocationHash(s.cwd);
      if (!d.keys.includes(fk)) d.keys.push(fk);
      if (!byFolder.has(fk)) byFolder.set(fk, d);
    }
  }
  // 2. every other session: by its folder (a folder a room already covers joins that room's group), else alone
  for (const s of outside) {
    if (!s.cwd) {
      const key = sessionLocationHash(s.hsid);
      drafts.set(key, { key, keys: [key], kind: 'none', name: s.repo ? baseName(s.repo) : 'no folder', folder: null, room: null, sessions: [s] });
      continue;
    }
    const fk = folderLocationHash(s.cwd);
    let d = byFolder.get(fk);
    if (!d) {
      d = { key: fk, keys: [fk], kind: s.repo ? 'repo' : 'folder', name: baseName(s.cwd), folder: s.cwd, room: null, sessions: [] };
      drafts.set(fk, d);
      byFolder.set(fk, d);
    } else if (!d.room && s.repo) d.kind = 'repo';
    d.sessions.push(s);
  }

  const groups: RailGroupView[] = [];
  let total = 0;
  for (const d of drafts.values()) {
    const g = groupView(d, input, collapsed, pinned, q);
    if (!g) continue;
    total += g.count;
    groups.push(g);
  }

  // 3. pinned locations with no live session, named from a folder the page holds
  {
    const live = new Set(groups.flatMap((g) => g.keys));
    const all = new Set([...drafts.values()].flatMap((d) => d.keys));
    const byHash = new Map<string, KnownFolder>();
    for (const k of input.known ?? []) if (k.folder && !byHash.has(folderLocationHash(k.folder))) byHash.set(folderLocationHash(k.folder), k);
    const done = new Set<string>();
    const empties: Array<{ key: string; name: string; folder: string | null; repo: boolean }> = [];
    for (const key of input.pinned) {
      if (all.has(key) || live.has(key)) continue;
      const k = byHash.get(key);
      const r = input.remembered?.get(key);
      const folder = k?.folder ?? r?.folder ?? null;
      if (!folder || done.has(folder)) continue;
      done.add(folder);
      empties.push({ key, name: r?.label || baseName(folder), folder, repo: !!r || !!k?.repo });
    }
    for (const e of empties) {
      const keys = [...new Set([e.key, folderLocationHash(e.folder!), ...[...(input.remembered ?? [])].filter(([, v]) => v.folder === e.folder).map(([id]) => id)])];
      if (q && !e.name.toLowerCase().includes(q)) continue;
      groups.push(emptyGroup(e, keys, true));
    }
    const u = input.undo;
    if (u && !all.has(u.key) && !groups.some((g) => g.keys.includes(u.key))) groups.push({ ...emptyGroup(u, [u.key], false), kind: 'undo' });
  }

  groups.sort((a, b) => {
    const ka = a.kind === 'undo' ? (a.path ? 1 : 0) : KIND_ORDER[a.kind];
    const kb = b.kind === 'undo' ? (b.path ? 1 : 0) : KIND_ORDER[b.kind];
    return ka - kb || a.name.localeCompare(b.name) || a.key.localeCompare(b.key);
  });
  return { groups, total };
}

function emptyGroup(e: { key: string; name: string; folder: string | null; repo: boolean }, keys: string[], pinned: boolean): RailGroupView {
  const path = !e.repo && e.folder ? folderParts(e.folder) : null;
  const shown = path ? `${path.head}${path.tail}` : e.name;
  return {
    key: e.key, keys, kind: e.repo ? 'repo' : 'folder', name: e.name, path, folder: e.folder, hueKey: e.folder ?? e.name, count: 0, hiddenN: 0, collapsed: false, pinned, canPin: true, empty: true,
    countText: 'none live', attention: null, conflict: false, enforced: false, summary: 'no live session', toggleLabel: `${shown} · no live session`, addLabel: `New session in ${shown}`, pinLabel: `${pinned ? 'Unpin' : 'Pin'} ${shown}`, lanes: [], roomKey: null, searching: false,
  };
}

function groupView(d: Draft, input: RailInput, collapsedSet: ReadonlySet<string>, pinnedSet: ReadonlySet<string>, q: string): RailGroupView | null {
  const room = d.room;
  const partOf = (hsid: string): StatusRoomParticipant | null => room?.participants.find((p) => p.hsid === hsid) ?? null;
  const path = d.kind === 'folder' && d.folder ? folderParts(d.folder) : null;
  const shown = path ? `${path.head}${path.tail}` : d.name;
  const searching = q !== '';
  const listed = [...d.sessions].sort((a, b) => a.openedSeq - b.openedSeq || a.hsid.localeCompare(b.hsid));
  const sessions = searching ? listed.filter((s) => (input.matches ? input.matches(s, d.name) : true)) : listed;
  if (sessions.length === 0) return null;
  const counted = sessions.filter((s) => !s.hidden);
  const leasesOf = (hsid: string): StatusRoomLease[] => (room ? room.leases.filter((l) => l.holder === hsid) : []);

  // lanes: a room's participants by their lane; anything else in one flat list
  const lanes = new Map<string, RailLaneView>();
  const laneFor = (lane: RailLaneView['kind'], name: string | null): RailLaneView => {
    const k = `${lane}\n${name ?? ''}`;
    let l = lanes.get(k);
    if (!l) lanes.set(k, (l = { kind: lane, name, branch: null, rows: [], folded: [], foldKey: sha256Tagged(`gnomon-gui:fold:v1\n${d.key}\n${k}`), foldOpen: false, hidden: null }));
    return l;
  };
  const rowsShown = new Set(sessions.map((s) => s.hsid));
  for (const s of sessions) {
    const part = partOf(s.hsid);
    const lane = part ? laneFor(part.lane.kind, part.lane.kind === 'wt' ? (part.lane.name ?? null) : null) : room ? laneFor(s.worktree ? 'wt' : 'main', s.worktree ? baseName(s.worktree) : null) : laneFor('flat', null);
    if (part?.branch && !lane.branch) lane.branch = part.branch;
    const held = part && part.view !== 'lane-state' ? leasesOf(s.hsid) : [];
    const staple = stapleOf(held);
    lane.rows.push({ hsid: s.hsid, staple, stapleWords: staple ? STAPLE_WORDS[staple] : null, tainted: part ? part.tainted : false, loop: s.loop || part?.view === 'lane-state' });
  }
  // hidden sessions of the room: a line of their lane, never a row
  let hiddenN = 0;
  if (room && !searching) {
    for (const p of room.participants) {
      if (p.view !== 'lane-leases' || rowsShown.has(p.hsid)) continue;
      hiddenN++;
      const lane = laneFor(p.lane.kind, p.lane.kind === 'wt' ? (p.lane.name ?? null) : null);
      const prev = lane.hidden;
      const mine = [...(prev ? room.leases.filter((l) => room.participants.some((x) => x.view === 'lane-leases' && !rowsShown.has(x.hsid) && x.hsid === l.holder && sameLane(x.lane, p.lane))) : leasesOf(p.hsid))];
      const n = (prev?.n ?? 0) + 1;
      const words = holdsWords(mine);
      lane.hidden = { n, words: `${n} hidden${words ? ` · ${words}` : ''}`, staple: stapleOf(mine) };
    }
    // a lane's branch, from any participant on it that shows one
    for (const l of lanes.values()) if (!l.branch) l.branch = room.participants.find((p) => p.branch && sameLane(p.lane, { kind: l.kind === 'wt' ? 'wt' : 'main', ...(l.name ? { name: l.name } : {}) }))?.branch ?? null;
  }
  const laneList = [...lanes.values()].sort(laneOrder);
  // a single row with nothing beside it stays flat under its header (no lane line)
  const flat = !room || (laneList.length === 1 && laneList[0]!.kind === 'main' && laneList[0]!.rows.length <= 1 && !laneList[0]!.hidden);
  if (flat) for (const l of laneList) l.kind = 'flat';

  // of many, the quiet rows fold: idle, no card, no lease, not the centre session, not removed
  const byId = new Map(sessions.map((s) => [s.hsid, s]));
  if (!searching && counted.length > FOLD_OVER) {
    for (const l of laneList) {
      const quiet = (r: RailRowView): boolean => {
        const s = byId.get(r.hsid)!;
        return !s.hidden && s.pending === 0 && r.staple === null && s.hsid !== input.focused && !isWorking(s, partOf(s.hsid)) && !TERMINAL_STATES.has(s.state) && s.state !== 'open';
      };
      const fold = l.rows.filter(quiet);
      if (fold.length < 2) continue;
      l.foldOpen = input.unfolded?.has(l.foldKey) ?? false;
      l.folded = fold;
      l.rows = l.rows.filter((r) => !fold.includes(r));
    }
  }

  const cards = counted.reduce((n, s) => n + s.pending, 0);
  const working = counted.filter((s) => isWorking(s, partOf(s.hsid)) && s.pending === 0).length;
  const failed = counted.filter((s) => s.state === 'failed').length;
  const conflict = room ? input.rooms.conflict(room.repoId) : false;
  const isCollapsed = !searching && d.keys.some((k) => collapsedSet.has(k));
  const enforcedN = room ? room.leases.filter((l) => l.state === 'enforced' && !l.stale).length : 0;
  const all = listed.filter((s) => !s.hidden).length;
  let countText = searching && counted.length !== all ? `${counted.length} of ${all}` : String(counted.length);
  // folded with a card or a failure to show: those take the line, and the hidden count is left to the summary words
  if (hiddenN && !(isCollapsed && (cards || failed))) countText += ` · ${hiddenN} hidden`;
  if (isCollapsed && working && !cards && !failed) countText += ` · ${working} working`;
  const att = [...(isCollapsed && cards ? [plural(cards, 'card')] : []), ...(isCollapsed && failed ? [`✕ ${failed} failed`] : []), ...(conflict ? ['◆'] : [])];
  const summary = [
    plural(counted.length, 'session'),
    ...(hiddenN ? [`${hiddenN} hidden`] : []),
    ...(working ? [`${working} working`] : []),
    ...(cards ? [`${plural(cards, 'card')} waiting on you`] : []),
    ...(failed ? [`${failed} failed`] : []),
    ...(enforcedN ? [plural(enforcedN, 'enforced lease')] : []),
    ...(conflict ? ['lease conflict'] : []),
    ...(searching ? ['showing matches'] : []),
  ].join(' · ');
  const isPinned = d.keys.some((k) => pinnedSet.has(k));
  const leaseN = room ? room.leases.length : 0;
  const roomWords = room ? (leaseN ? [plural(leaseN, 'lease'), ...(enforcedN ? [`${enforcedN} enforced`] : [])].join(' · ') : 'no leases') : '';
  return {
    key: d.key,
    keys: d.keys,
    kind: d.kind,
    name: d.name,
    path,
    folder: d.folder,
    hueKey: d.folder ?? d.name,
    count: counted.length,
    hiddenN,
    collapsed: isCollapsed,
    pinned: isPinned,
    canPin: d.kind !== 'none' && d.folder !== null,
    empty: false,
    countText,
    attention: att.length ? att.join(' ') : null,
    conflict,
    enforced: isCollapsed && enforcedN > 0,
    summary,
    toggleLabel: `${shown} · ${summary}`,
    addLabel: `New session in ${shown}`,
    pinLabel: `${isPinned ? 'Unpin' : 'Pin'} ${shown}`,
    lanes: laneList,
    roomKey: room && input.rooms.negotiated && !searching ? { repoId: room.repoId, words: roomWords, label: `Open the room of ${d.name} · ${roomWords}` } : null,
    searching,
  };
}

/**
 * The hash a pin of this group writes: its folder's hash. A room is pinned by its folder too, so the pin is found
 * again when the room is empty and only a past session's folder names it.
 */
export function pinKeysOf(g: Pick<RailGroupView, 'key' | 'folder'>): string[] {
  return [g.folder ? folderLocationHash(g.folder) : g.key];
}
/** The hashes an unpin removes: every hash the group answers to, and its pin's. */
export function unpinKeysOf(g: Pick<RailGroupView, 'key' | 'keys' | 'folder'>): string[] {
  return [...new Set([...g.keys, ...pinKeysOf(g)])];
}

/* ── starting a session from a group ──────────────────────────────────────────────────────────────────────────── */

export interface GroupLaunch {
  /** the folder session.open is sent with: the one the page holds for the group from kernel rows */
  cwd: string;
  /** the sheet's title */
  title: string;
  /** "billing-ui is working here too · same checkout", "3 sessions here too · 1 working · 1 hidden · same checkout", or null when nobody is there */
  fact: string | null;
}
/**
 * What `+` on a group opens the sheet with. The folder is the group's own (never a stored path, never text a session
 * wrote), and there is no worktree choice: a second session starts in the same checkout.
 */
export function groupLaunch(g: RailGroupView, sessions: readonly RailSession[]): GroupLaunch | null {
  if (!g.folder) return null;
  const main = g.lanes.filter((l) => l.kind !== 'wt');
  const ids = new Set(main.flatMap((l) => [...l.rows, ...l.folded]).map((r) => r.hsid));
  const here = sessions.filter((s) => ids.has(s.hsid) && !s.hidden && !TERMINAL_STATES.has(s.state));
  const hiddenHere = main.reduce((n, l) => n + (l.hidden?.n ?? 0), 0);
  const n = here.length + hiddenHere;
  const working = here.filter((s) => WORKING.has(s.state)).length;
  // one other session is named as its rail row names it (the human's name for it, else the row's title); more are
  // counted as they are: how many are here, and how many of those are working
  const one = here.length === 1 && hiddenHere === 0 ? here[0]! : null;
  const fact = n === 0 ? null : one ? `${one.name || one.title} is ${working ? 'working ' : ''}here too · same checkout` : n === 1 ? '1 hidden session is here too · same checkout' : `${n} sessions here too${working ? ` · ${working} working` : ''}${hiddenHere ? ` · ${hiddenHere} hidden` : ''} · same checkout`;
  const shown = g.path ? `${g.path.head}${g.path.tail}` : g.name;
  return { cwd: g.folder, title: `New session in ${shown}`, fact };
}
/** The session.open request of a launch from a group: the folder, the model, attended. No worktree field. */
export function groupOpenRequest(l: GroupLaunch, model: string): { cwd: string; model: string; attended: true } {
  return { cwd: l.cwd, model, attended: true };
}

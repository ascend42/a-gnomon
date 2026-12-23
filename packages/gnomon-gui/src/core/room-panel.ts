/**
 * @symbol #gui-room
 *
 * #gui-room, the room leaf's view model (design luna-room-ui.md revision 3, sections 2d to 2j, 3 and 5; spec §3.10
 * "Client API and GUI"; 8.3:linked-sessions slice 15). PURE: no DOM and no clock of its own (the caller passes `now`).
 * ui/room-panel.ts draws what this builds.
 *
 * Whose words (design 2e, the security review's conditions 2 and 5):
 *   - every sentence here is composed by the GUI from kernel fields and fixed words. A session is named by the name
 *     the human gave it, else "session 4f2a" (sessionSaidName), never by its derived title.
 *   - text an agent wrote (a status, a lease note, a path, an unknown resource's name, a branch) is never part of a
 *     sentence: it is carried as a QUOTED part (`{q}`), which the DOM draws inside a quoted region with a kernel lead,
 *     or quoted and dash-underlined inside a notice. A worktree name is an underlined part (`{u}`).
 *   - a key's accessible name uses kernel words only ("Enforce the lease on a folder held by billing-api"), never a
 *     path or a note.
 *
 * The leaseId of a press (condition 3) is read from the CURRENT status at the moment of the press: `leaseForPress`.
 */
import { ROOM_HEAD_UNNAMED, isKnownLeaseResource, type RoomLane, type StatusRoom, type StatusRoomLease, type StatusRoomParticipant } from '@a-company/gnomon-contracts';
import { railStateWord, sessionSaidName, stapleOf, type RoomNotice, type RoomState, type StapleForm } from './room.js';

/** Lease rows past which the leases group by holder (design 3). */
export const LEASE_GROUP_OVER = 8;
/** The step-2 enforce key takes no press for this long after it appears (design 2h). */
export const ENFORCE_ARM_MS = 500;
/** Every `release` key takes no press for this long after a paint draws another list or order of leases (design D6). */
export const RELEASE_HOLD_MS = ENFORCE_ARM_MS;
/** An enforced path lease is said to be ending this long before its end (design revision 4, the lease-ending notice). */
export const LEASE_ENDING_LEAD_MS = 300000;
export const TAINT_LINE = '◌ tainted: it has read outside text';
export const ENFORCE_DOES = 'Enforcing denies their edits there, with no approval card, and holds approved landings that touch it.';

/** A piece of a composed line: plain kernel words, bold kernel words, a warning, a quoted agent text, an underlined name. */
export type Part = string | { b: string } | { w: string } | { q: string } | { u: string };

export interface SessionFacts {
  /** the name the human gave it; null when it has none */
  name: string | null;
  /** the kernel's model for it, when known */
  model: string | null;
  /** its effective run mode (ask, auto-edits, manual), when live */
  mode: string | null;
  /** cards waiting on the human */
  pending: number;
  /**
   * the rail's title of a session the human has not named: its first message, cut as the rail cuts it (sessionTitle);
   * null when it has a name or no first message. Text the session's first turn carried: drawn only in a quoted region.
   */
  railTitle: string | null;
}
export interface LeafInput {
  room: StatusRoom | null;
  /** the kernel negotiated `rooms` and the status was read at least once */
  ready: boolean;
  notices: readonly RoomNotice[];
  facts: (hsid: string) => SessionFacts;
  /** the holder and target of a lease the page has seen, though it may have left status (RoomState.leaseSeen) */
  leaseSeen?: (leaseId: string) => { holder: string; target: StatusRoomLease['target'] } | null;
  /** the session voice is attached to, or null */
  talking: string | null;
  /** the time of the last kernel restart the page read (the second daemon.start or later), or null */
  restartAt: string | null;
  /** the link is up */
  linkUp: boolean;
  /** when the status the leaf shows was read (ms) */
  statusAt: number | null;
  now: number;
}

export const clock = (iso: string | number | null | undefined): string => {
  if (iso === null || iso === undefined || iso === '') return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const andList = (xs: readonly string[]): string => (xs.length <= 2 ? xs.join(' and ') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const possessive = (name: string): string => `${name}’s`;
const isFull = (p: StatusRoomParticipant): boolean => p.view === 'full';
const sameLane = (a: RoomLane, b: RoomLane): boolean => a.kind === b.kind && (a.name ?? '') === (b.name ?? '');
const shortModel = (m: string | null): string | null => {
  if (!m) return null;
  const k = /\b(opus|sonnet|haiku)\b/i.exec(m);
  return k ? k[1]!.toLowerCase() : m;
};

/** A participant's name in a kernel sentence; a session hidden from this human is "a hidden session". */
export function nameOf(room: StatusRoom | null, hsid: string, facts: (hsid: string) => SessionFacts): string {
  const p = room?.participants.find((x) => x.hsid === hsid);
  if (p && !isFull(p)) return 'a hidden session';
  return sessionSaidName({ name: facts(hsid).name, hsid });
}

/* ── lease words ─────────────────────────────────────────────────────────────────────────────────────────────── */

type PathShape = 'file' | 'top' | 'folder' | 'repo';
const pathShape = (p: string): PathShape => {
  if (p === '' || p === '/') return 'repo';
  if (!p.endsWith('/')) return 'file';
  return p.slice(0, -1).includes('/') ? 'folder' : 'top';
};
const KIND_WORDS: Readonly<Record<PathShape, string>> = Object.freeze({ file: 'one file', top: 'a top-level folder', folder: 'a folder', repo: 'the whole repo' });
const COVERS_WORDS: Readonly<Record<PathShape, string>> = Object.freeze({ file: 'one file', top: 'a whole folder at the top of the repo', folder: 'a whole folder', repo: 'the whole repo' });
export const UNKNOWN_RESOURCE = 'a resource Gnomon doesn’t know';

/** A lease's kind in kernel words: "one file", "a folder", "a top-level folder", "the whole repo", a known resource's name. */
export function leaseKindWords(l: Pick<StatusRoomLease, 'target'>): string {
  if ('path' in l.target) return KIND_WORDS[pathShape(l.target.path)];
  return isKnownLeaseResource(l.target.resource) ? l.target.resource : UNKNOWN_RESOURCE;
}
const isPath = (l: Pick<StatusRoomLease, 'target'>): l is StatusRoomLease & { target: { path: string } } => 'path' in l.target;
const isUnknown = (l: Pick<StatusRoomLease, 'target'>): boolean => 'resource' in l.target && !isKnownLeaseResource(l.target.resource);
/** What a lease is about, as a notice part: a path or an unknown name quoted, a known resource in kernel words. */
const targetPart = (t: StatusRoomLease['target']): Part => ('path' in t ? { q: t.path } : isKnownLeaseResource(t.resource) ? t.resource : { q: t.resource });

export interface LeaseRowView {
  leaseId: string;
  holder: string;
  holderName: string;
  staple: StapleForm;
  /** the staple in words */
  stapleWords: string;
  kind: string;
  /** line 2, always in words */
  state: Part[];
  /** line 3: the quoted region, or null for a known resource with no note */
  quote: { asked: string | null; note: string | null; noteLead: string } | null;
  enforce: { label: string } | null;
  release: { label: string };
  /** the lease in kernel words: "a folder held by billing-api" */
  words: string;
}

/** The lease.taken row a lease came from, when the page followed it (its time and whether it carried a note). */
function takenOf(notices: readonly RoomNotice[], leaseId: string): RoomNotice | null {
  for (let i = notices.length - 1; i >= 0; i--) if (notices[i]!.kind === 'lease.taken' && notices[i]!.payload.leaseId === leaseId) return notices[i]!;
  return null;
}

export function leaseRow(room: StatusRoom, l: StatusRoomLease, input: Pick<LeafInput, 'facts' | 'notices' | 'restartAt' | 'now'>): LeaseRowView {
  const holder = room.participants.find((p) => p.hsid === l.holder) ?? null;
  const holderName = nameOf(room, l.holder, input.facts);
  const tainted = holder?.tainted === true;
  const kind = leaseKindWords(l);
  const taken = takenOf(input.notices, l.leaseId);
  const state: Part[] = [];
  const manual = input.facts(l.holder).mode === 'manual';
  if (isPath(l)) {
    if (l.state === 'enforced') state.push({ b: `enforced by you until ${clock(l.expiresAt)}` }, ' · not extendable');
    else state.push('advisory: warns only', ...(taken?.at ? [` · asked ${clock(taken.at)}`] : []));
    if (tainted) state.push(' · ', { w: '◌ holder is tainted' });
  } else if (isUnknown(l)) {
    state.push('advisory: warns only · it can’t be enforced');
    if (tainted) state.push(' · ', { w: '◌ holder is tainted' });
  } else if (l.state === 'enforced') {
    state.push('a shared resource · ', { b: `in force until ${clock(l.expiresAt)}` });
  } else {
    state.push('a shared resource · advisory: warns only');
    if (tainted) state.push(', because ', { w: '◌ the holder is tainted' });
    else if (manual) state.push(', because the holder runs in manual mode');
  }
  if (l.stale && holder) state.push(` · ${railStateWord('idle', holder.lastActiveAt, input.now)}`);
  else if (l.stale) state.push(' · stale');
  const noteMissing = !l.note && input.restartAt && taken && typeof taken.payload.noteHash === 'string' && taken.at && taken.at < input.restartAt;
  if (noteMissing) state.push(` · its note is missing since the restart at ${clock(input.restartAt)}`);
  const asked = isPath(l) ? l.target.path : isUnknown(l) ? (l.target as { resource: string }).resource : null;
  const quote = asked !== null || l.note ? { asked, note: l.note ?? null, noteLead: tainted ? 'its note, from a tainted session' : 'its note' } : null;
  const staple = stapleOf([l])!;
  const words = `${kind} held by ${holderName}`;
  return {
    leaseId: l.leaseId,
    holder: l.holder,
    holderName,
    staple,
    stapleWords: { enf: 'enforced', solid: 'a shared resource in force', adv: 'advisory', stale: 'stale' }[staple],
    kind,
    state,
    quote,
    // every path lease that is not enforced can be enforced; an unknown resource never; there is no "enforce all"
    enforce: isPath(l) && l.state !== 'enforced' ? { label: `Enforce the lease on ${words}` } : null,
    release: { label: `Release the lease on ${words}` },
    words,
  };
}

export interface LeaseGroupView {
  /** the holder's name and count, when the leases are grouped by holder; null when they are one list */
  head: string | null;
  rows: LeaseRowView[];
}
/** The leases: one list, or grouped by holder past eight (design 3). */
export function leaseGroups(room: StatusRoom, input: Pick<LeafInput, 'facts' | 'notices' | 'restartAt' | 'now'>): LeaseGroupView[] {
  const rows = room.leases.map((l) => leaseRow(room, l, input));
  if (rows.length <= LEASE_GROUP_OVER) return rows.length ? [{ head: null, rows }] : [];
  const by = new Map<string, LeaseRowView[]>();
  for (const r of rows) by.set(r.holder, [...(by.get(r.holder) ?? []), r]);
  return [...by.values()].map((rs) => ({ head: `${rs[0]!.holderName} · ${plural(rs.length, 'lease')}`, rows: rs }));
}

/* ── the roster ──────────────────────────────────────────────────────────────────────────────────────────────── */

export interface RosterRowView {
  hsid: string;
  name: string;
  seal: string;
  state: string;
  stateKind: 'work' | 'need' | 'plain';
  tainted: boolean;
  /** an unnamed session's rail title, quoted with its kernel lead (design D1); null when it has a name or no first message */
  rail: { lead: string; text: string } | null;
  /** the quoted status, with its kernel lead */
  status: { lead: string; text: string } | null;
  /** said in place of a status lost to a kernel restart (a dotted rule, not a quote) */
  none: string | null;
  facts: string;
  talking: boolean;
  talkLabel: string;
  openLabel: string;
}
export interface RosterLaneView {
  head: Part[];
  rows: RosterRowView[];
  /** sessions of this lane hidden from this human, with what they hold */
  hidden: { words: string; why: string; staple: StapleForm | null } | null;
}

const laneHead = (lane: RoomLane, branch: string | undefined): Part[] => (lane.kind === 'main' ? ['main checkout', ...(branch ? [' · on ', { u: branch } as Part] : [])] : ['worktree ', { u: lane.name ?? '' }]);
const laneWords = (lane: RoomLane): Part[] => (lane.kind === 'main' ? ['the main checkout'] : ['worktree ', { u: lane.name ?? '' }]);
const restarted = (restartAt: string | null, lastActiveAt: string): boolean => !!restartAt && lastActiveAt <= restartAt;

/**
 * The hidden row's second line (design D2). A participant is listed at `lane-leases` when the kernel reads it as hidden
 * (also when it cannot read the flag); a session the human removed is never a live participant, so the line says only
 * what the kernel says.
 */
export function hiddenWhy(n: number): string {
  return n === 1 ? 'the kernel lists it as hidden · it shows its lane and leases only' : 'the kernel lists them as hidden · they show their lanes and leases only';
}

export function rosterLanes(room: StatusRoom, input: Pick<LeafInput, 'facts' | 'talking' | 'restartAt' | 'now'>): RosterLaneView[] {
  const lanes: Array<{ lane: RoomLane; ps: StatusRoomParticipant[] }> = [];
  for (const p of room.participants) {
    const at = lanes.find((x) => sameLane(x.lane, p.lane));
    if (at) at.ps.push(p);
    else lanes.push({ lane: p.lane, ps: [p] });
  }
  lanes.sort((a, b) => (a.lane.kind === b.lane.kind ? (a.lane.name ?? '').localeCompare(b.lane.name ?? '') : a.lane.kind === 'main' ? -1 : 1));
  return lanes.map(({ lane, ps }) => {
    const shown = ps.filter(isFull);
    const hid = ps.filter((p) => !isFull(p));
    const hiddenLeases = room.leases.filter((l) => hid.some((p) => p.hsid === l.holder));
    const holds = hiddenLeases.length ? ` · holds ${andList([...new Set(hiddenLeases.map((l) => (isPath(l) || isUnknown(l) ? 'a lease' : leaseKindWords(l))))])}` : '';
    return {
      head: laneHead(lane, shown.find((p) => p.branch)?.branch),
      rows: shown.map((p) => rosterRow(p, input)),
      hidden: hid.length ? { words: `${plural(hid.length, 'hidden session')}${holds}`, why: hiddenWhy(hid.length), staple: stapleOf(hiddenLeases) } : null,
    };
  });
}

function rosterRow(p: StatusRoomParticipant, input: Pick<LeafInput, 'facts' | 'talking' | 'restartAt' | 'now'>): RosterRowView {
  const f = input.facts(p.hsid);
  const name = sessionSaidName({ name: f.name, hsid: p.hsid });
  const tail = name.split(/[\s_-]+/).filter(Boolean).pop() ?? name;
  const cards = f.pending > 0 ? ` · ${plural(f.pending, 'card')}` : '';
  const state = p.state === 'working' ? `working · ${clock(p.lastActiveAt)}` : p.state === 'waiting-on-human' ? `waiting on you${cards}` : `${railStateWord('idle', p.lastActiveAt, input.now)}${cards}`;
  const gone = restarted(input.restartAt, p.lastActiveAt);
  const edits = p.footprint.n === 0 && gone ? `no edits since ${clock(input.restartAt)} · earlier edits aren’t listed` : p.footprint.n === 0 ? 'no edits yet' : `edited ${plural(p.footprint.n, 'file')}`;
  const talking = input.talking === p.hsid;
  return {
    hsid: p.hsid,
    name,
    seal: (tail[0] ?? '·').toLowerCase(),
    state,
    stateKind: p.state === 'working' ? 'work' : p.state === 'waiting-on-human' ? 'need' : 'plain',
    tainted: p.tainted,
    rail: !f.name && f.railTitle ? { lead: 'the rail lists it as', text: f.railTitle } : null,
    status: p.status ? { lead: p.status.tainted ? 'it says, from a tainted session' : 'it says', text: p.status.text } : null,
    none: !p.status && gone ? `no status since the kernel restarted at ${clock(input.restartAt)} · it shows again when the session next sets one` : null,
    facts: [shortModel(f.model), f.mode, edits].filter(Boolean).join(' · '),
    talking,
    talkLabel: `Talk to ${name}`, // the pressed state says it is attached (Mika B11)
    openLabel: `Open ${name}`,
  };
}

/* ── the head ────────────────────────────────────────────────────────────────────────────────────────────────── */

export interface LeafHeadView {
  /** the line under the head: counts, or a state */
  sub: string;
  /**
   * the same line under 600px of leaf (design D5): only what the segment key does not say (enforced, tainted, hidden,
   * the kernel restart), '' when there is none; a state (link down, opening) is said in full at every width
   */
  subNarrow: string;
  /** the line is a warning (the link is down) */
  down: boolean;
  /** the request keys are off */
  keysOff: boolean;
  /** "Only billing-ui is here." */
  alone: string | null;
  counts: { sessions: number; leases: number; notices: number };
  /** the foot key to the leases (design D3): "Leases 4 · 1 enforced"; null with no lease */
  toLeases: string | null;
}
export function leafHead(input: LeafInput): LeafHeadView {
  const r = input.room;
  const counts = { sessions: r ? r.participants.filter(isFull).length : 0, leases: r ? r.leases.length : 0, notices: noticeLines(input).length };
  const downSub = `Kernel link is down · showing ${clock(input.statusAt)} · leases may have changed`;
  if (!input.linkUp) return { sub: downSub, subNarrow: downSub, down: true, keysOff: true, alone: null, counts, toLeases: null };
  if (!input.ready || !r) return { sub: 'opening the room…', subNarrow: 'opening the room…', down: false, keysOff: true, alone: null, counts, toLeases: null };
  const hidden = r.participants.length - counts.sessions;
  const tainted = r.participants.filter((p) => isFull(p) && p.tainted).length;
  const lanes = new Set(r.participants.map((p) => `${p.lane.kind}:${p.lane.name ?? ''}`)).size;
  const enforced = r.leases.filter((l) => l.state === 'enforced').length;
  const parts = [
    `${plural(counts.sessions, 'session')}${hidden ? ` and ${hidden} hidden` : ''}`,
    tainted ? `${tainted} tainted` : '',
    plural(lanes, 'lane'),
    counts.leases ? `${plural(counts.leases, 'lease')}${enforced ? `, ${enforced} enforced` : ''}` : 'no leases',
  ].filter(Boolean);
  const restart = input.restartAt && r.participants.some((p) => restarted(input.restartAt, p.lastActiveAt)) ? `the kernel restarted at ${clock(input.restartAt)}` : '';
  if (restart) parts.push(restart);
  const narrow = [enforced ? `${plural(enforced, 'lease')} enforced` : '', tainted ? `${plural(tainted, 'session')} tainted` : '', hidden ? `${hidden} hidden` : '', restart].filter(Boolean);
  const only = r.participants.length === 1 && isFull(r.participants[0]!) ? `Only ${nameOf(r, r.participants[0]!.hsid, input.facts)} is here.` : null;
  return { sub: parts.join(' · '), subNarrow: narrow.join(' · '), down: false, keysOff: false, alone: only, counts, toLeases: counts.leases ? `Leases ${counts.leases}${enforced ? ` · ${enforced} enforced` : ''}` : null };
}

/* ── notices (design 2j) ─────────────────────────────────────────────────────────────────────────────────────── */

export type NoticeMark = 'fact' | 'you' | 'warn';
export interface NoticeLine {
  seq: number;
  time: string;
  mark: NoticeMark;
  parts: Part[];
  /** set on a lease-ending line the page derived (never a kernel row): its lease, and the live region's sentence */
  ending?: { leaseId: string; say: string };
}
const NOTICE_GLYPH: Readonly<Record<NoticeMark, string>> = Object.freeze({ fact: '⊙', you: '●', warn: '◆' });
export const noticeGlyph = (m: NoticeMark): string => NOTICE_GLYPH[m];
/** A lane's head in a notice: a branch or a commit quoted; a branch the kernel could not name in fixed words, never quoted as one. */
const branchOf = (head: unknown): Part => (head === ROOM_HEAD_UNNAMED ? 'a branch whose name can’t be shown' : typeof head === 'string' && head.startsWith('refs/heads/') ? { q: head.slice('refs/heads/'.length) } : typeof head === 'string' ? { q: head.slice(0, 12) } : 'nothing');
const mins = (from: string | null, to: unknown): string => {
  const ms = typeof to === 'string' && from ? Date.parse(to) - Date.parse(from) : NaN;
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const m = Math.round(ms / 60000);
  return m < 60 ? ` for ${m}m` : ` for ${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}`;
};

/**
 * The enforced path leases inside their last five minutes (LEASE_ENDING_LEAD_MS), from the current status and `now`.
 * Never a shared resource in force (the human did not enforce it), and not a lease whose `lease.enforced` row the page
 * holds from inside those five minutes ("You enforced … until 14:45" just said it). `next` is the moment the answer
 * next changes (a line comes due, or its lease ends), for the leaf's one timer; null when nothing is ahead.
 */
export function leasesEnding(input: Pick<LeafInput, 'room' | 'notices' | 'now'>): { due: Array<{ lease: StatusRoomLease; at: number }>; next: number | null } {
  const due: Array<{ lease: StatusRoomLease; at: number }> = [];
  let next: number | null = null;
  const ahead = (t: number): void => void (next = next === null ? t : Math.min(next, t));
  for (const l of input.room?.leases ?? []) {
    if (!isPath(l) || l.state !== 'enforced') continue;
    const end = Date.parse(l.expiresAt);
    if (!Number.isFinite(end) || input.now >= end) continue;
    const at = end - LEASE_ENDING_LEAD_MS;
    if (input.notices.some((n) => n.kind === 'lease.enforced' && n.payload.leaseId === l.leaseId && !!n.at && Date.parse(n.at) >= at)) continue;
    if (input.now < at) ahead(at);
    else {
      due.push({ lease: l, at });
      ahead(end);
    }
  }
  return { due: due.sort((a, b) => a.at - b.at), next };
}

/**
 * The notices of a room, oldest first: kernel sentences composed from the followed rows (RoomState.notices), and, in
 * time order among them, one derived line per enforced path lease that is ending (leasesEnding; never stored).
 */
export function noticeLines(input: Pick<LeafInput, 'room' | 'notices' | 'facts' | 'leaseSeen' | 'now'>): NoticeLine[] {
  const room = input.room;
  // what the page knows of each lease: the current status, then the lease.taken rows it followed
  const known = new Map<string, { holder: string; target: StatusRoomLease['target']; enforced: boolean }>();
  const lookup = (id: string): { holder: string; target: StatusRoomLease['target']; enforced: boolean } | undefined => {
    const k = known.get(id);
    if (k) return k;
    const seen = input.leaseSeen?.(id);
    return seen ? { ...seen, enforced: false } : undefined;
  };
  for (const n of input.notices) if (n.kind === 'lease.taken') known.set(n.payload.leaseId as string, { holder: n.payload.holder as string, target: n.payload.target as StatusRoomLease['target'], enforced: n.payload.state === 'enforced' });
  for (const l of room?.leases ?? []) known.set(l.leaseId, { holder: l.holder, target: l.target, enforced: l.state === 'enforced' });
  const name = (hsid: unknown): string => (typeof hsid === 'string' ? nameOf(room, hsid, input.facts) : 'a session');
  const out: NoticeLine[] = [];
  const ending = leasesEnding(input).due;
  const endingLine = (e: { lease: StatusRoomLease; at: number }): NoticeLine => {
    const l = e.lease;
    const until = clock(l.expiresAt);
    return {
      seq: 0,
      time: clock(e.at),
      mark: 'fact',
      parts: [`${possessive(name(l.holder))} lease on `, targetPart(l.target), `, which you enforced, ends at ${until} and can’t be extended. After that, other sessions’ edits there go ahead until a new lease is taken and you enforce it.`],
      ending: { leaseId: l.leaseId, say: `The enforced lease on ${leaseKindWords(l)} held by ${name(l.holder)} ends at ${until}.` },
    };
  };
  for (const n of input.notices) {
    // a derived line sits before the first kernel row written after it became true
    while (ending.length && !!n.at && Date.parse(n.at) > ending[0]!.at) out.push(endingLine(ending.shift()!));
    const p = n.payload;
    const line = (mark: NoticeMark, ...parts: Part[]): void => void out.push({ seq: n.seq, time: clock(n.at), mark, parts });
    const lease = lookup(p.leaseId as string);
    const onWhat = (): Part[] => (lease ? [`${possessive(name(lease.holder))} lease on `, targetPart(lease.target)] : ['a lease']);
    switch (n.kind) {
      case 'room.joined': {
        const lane = p.lane as RoomLane;
        const beside = (room?.participants ?? []).filter((x) => x.hsid !== p.hsid && isFull(x) && sameLane(x.lane, lane)).map((x) => name(x.hsid));
        line('fact', `${name(p.hsid)} ${p.resumed === true ? 'came back' : 'joined'}, in `, ...laneWords(lane), ...(beside.length ? [` beside ${andList(beside)}`] : []));
        break;
      }
      case 'room.left':
        line('fact', `${name(p.hsid)} left`);
        break;
      case 'room.lane':
        line('fact', ...laneWords(p.lane as RoomLane), ' changed branch: ', branchOf(p.from), ' to ', branchOf(p.to));
        break;
      case 'room.overlap': {
        // the kernel writes this row for an edit that went ahead only: whatever the lease is now, it did not stop it
        const passed = '. The edit went ahead: the lease was not blocking it.';
        if (typeof p.path !== 'string') {
          const what = `${name(p.hsid)} edited a file whose name can’t be shown, `;
          if (p.via === 'lease') line('warn', `${what}inside ${possessive(name(p.other))} lease`, ...(lease ? [' on ', targetPart(lease.target)] : []), passed);
          else line('warn', `${what}which ${name(p.other)} edited too. The edit went ahead.`);
        } else if (p.via === 'lease') line('warn', `${name(p.hsid)} edited `, { q: p.path }, `, inside ${possessive(name(p.other))} lease${passed}`);
        else line('warn', `${name(p.hsid)} edited `, { q: p.path }, `, a file ${name(p.other)} edited too. The edit went ahead.`);
        break;
      }
      case 'lease.taken':
        line('fact', `${name(p.holder)} took `, targetPart(p.target as StatusRoomLease['target']), mins(n.at, p.expiresAt));
        break;
      case 'lease.enforced': {
        const until = room?.leases.find((l) => l.leaseId === p.leaseId)?.expiresAt;
        line('you', 'You enforced ', ...onWhat(), ...(until ? [` until ${clock(until)}`] : []));
        break;
      }
      case 'lease.released': {
        const why = p.reason;
        if (why === 'human') line('you', 'You released ', ...onWhat());
        else if (why === 'expired') line('fact', ...onWhat(), ' expired');
        else if (why === 'holder-exited') line('fact', ...onWhat(), ' ended when it left');
        else if (why === 'idle') line('fact', ...onWhat(), ' ended: its holder was idle and another session took it');
        else if (lease) line('fact', `${name(lease.holder)} released its lease on `, targetPart(lease.target));
        else line('fact', 'a lease was released');
        break;
      }
      case 'lease.refused': {
        const t = targetPart(p.target as StatusRoomLease['target']);
        const against = Array.isArray(p.against) ? (p.against as string[]).map((id) => known.get(id)).filter((x) => !!x) : [];
        if (p.why === 'conflict') line('warn', `${name(p.holder)} asked for `, t, ` and was refused: ${against.length ? `${andList([...new Set(against.map((a) => name(a!.holder)))])} holds it` : 'another session holds it'}`);
        else if (p.why === 'cap') line('fact', `${name(p.holder)} asked for `, t, ' and was refused: it holds the most leases a session may');
        else if (p.why === 'cooldown') line('fact', `${name(p.holder)} asked for `, t, ' again too soon and was refused');
        else line('fact', `Enforcing ${possessive(name(p.holder))} lease on `, t, ' was refused: Gnomon doesn’t know that resource, so nothing reads it');
        break;
      }
      default:
        break; // room.status and lease.renewed say nothing new in the room
    }
  }
  for (const e of ending) out.push(endingLine(e));
  return out;
}

/* ── the enforce sheet (design 2h) ───────────────────────────────────────────────────────────────────────────── */

export interface EnforceView {
  leaseId: string;
  asked: string;
  covers: string;
  coversBold: boolean;
  lane: Part[];
  holder: Part[];
  ends: string;
  /** who it blocks, short, and every name in full */
  blocks: { short: string; full: string };
  until: string;
  /** the two-step form's reasons; empty for the normal form */
  reasons: string[];
  step1: string;
  step2: string;
}

/** The readout of an enforce, from the lease as the CURRENT status has it; null when it is not a path lease there. */
export function enforceView(room: StatusRoom, leaseId: string, facts: (hsid: string) => SessionFacts): EnforceView | null {
  const l = room.leases.find((x) => x.leaseId === leaseId);
  if (!l || !isPath(l)) return null;
  const shape = pathShape(l.target.path);
  const holder = room.participants.find((p) => p.hsid === l.holder);
  const holderName = nameOf(room, l.holder, facts);
  const tainted = holder?.tainted === true;
  const others = room.participants.filter((p) => p.hsid !== l.holder && sameLane(p.lane, l.lane));
  const named = others.filter(isFull).map((p) => nameOf(room, p.hsid, facts));
  const hid = others.length - named.length;
  const hidWords = hid ? plural(hid, 'hidden session') : '';
  const all = [...named, ...(hidWords ? [hidWords] : [])];
  const full = all.length ? andList(all) : '';
  const short = all.length === 0 ? '' : all.length <= 2 ? full : `${all[0]} and ${all.length - 1} others`;
  const blocks = all.length ? { short: `${short}, the other sessions in this lane`, full: `${full}, the other sessions in this lane` } : { short: 'nobody else is in this lane now', full: 'nobody else is in this lane now' };
  const until = clock(l.expiresAt);
  const reasons = [...(tainted ? ['the holder is tainted'] : []), ...(shape === 'top' ? ['the path is a top-level folder'] : shape === 'repo' ? ['the path is the whole repo'] : [])];
  const across = shape === 'top' ? 'a top-level folder' : shape === 'repo' ? 'the whole repo' : shape === 'file' ? 'one file' : 'a folder';
  return {
    leaseId: l.leaseId,
    asked: l.target.path,
    covers: COVERS_WORDS[shape],
    coversBold: shape === 'top' || shape === 'repo',
    lane: laneWords(l.lane),
    holder: tainted ? [`${holderName} · `, { b: TAINT_LINE }] : [`${holderName} · not tainted`],
    ends: `${until} · the holder can’t extend it`,
    blocks,
    until,
    reasons,
    step1: `Two steps, because ${andList(reasons)}.`,
    step2: `Step 2 of 2. ${tainted ? 'A session that has read outside text' : holderName} would block ${all.length ? short : 'nobody else in this lane now'} across ${across} until ${until}.`,
  };
}

/* ── presses and answers (the security review's conditions 3 and 4) ──────────────────────────────────────────── */

/** The lease a press acts on, read from the CURRENT status at the moment of the press; null: it is gone, send nothing. */
export function leaseForPress(rooms: Pick<RoomState, 'rooms'>, repoId: string, leaseId: string): StatusRoomLease | null {
  return rooms.rooms.get(repoId)?.leases.find((l) => l.leaseId === leaseId) ?? null;
}
/** The request a press sends: the leaseId is the status's own value. */
export function leaseRequest(kind: 'release' | 'enforce', lease: StatusRoomLease): { kind: 'request.lease.release' | 'request.lease.enforce'; payload: { leaseId: string } } {
  return { kind: kind === 'release' ? 'request.lease.release' : 'request.lease.enforce', payload: { leaseId: lease.leaseId } };
}

/**
 * Design D6: did this paint draw another list of lease ids, or the same ids in another order, than the paint before?
 * The first paint of an open leaf (`before` null) changes nothing; a status read that moves no row arms nothing.
 */
export function leaseListChanged(before: readonly string[] | null, drawn: readonly string[]): boolean {
  return before !== null && (before.length !== drawn.length || before.some((id, i) => id !== drawn[i]));
}

/** The polite line after a release (design 3: a release says what it did, for one column and for a screen reader). */
export const releasedLine = (r: Pick<LeaseRowView, 'words'>): string => `You released the lease on ${r.words}. Its holder is told.`;
export const SHEET_DOWN = 'The kernel link is down, so nothing can be enforced now. It comes back on its own.';

export type LeaseOutcome =
  | { kind: 'done'; toast: string | null }
  /** re-read status, refresh the leaf, then say why and what next */
  | { kind: 'refused'; reread: boolean; why: string; next: string };

/** What an answer means (spec §3.10, socket/room requests.ts ANSWERS and REFUSALS), in the design's words. */
export function leaseOutcome(kind: 'release' | 'enforce', answer: { ok: true; result: Record<string, unknown> } | { ok: false; code: string; reason: string | null }, until: string): LeaseOutcome {
  if (answer.ok) {
    if (kind === 'release') return { kind: 'done', toast: null };
    if (answer.result.changed === true) return { kind: 'done', toast: `Enforced until ${until} · release is one press` };
    return { kind: 'refused', reread: true, why: answer.result.state === 'enforced' ? 'That lease was already in force, so nothing changed.' : 'The kernel did not enforce that lease: its holder is tainted or runs in manual mode.', next: 'The leases here are as the kernel has them now.' };
  }
  if (answer.code === 'NOT_FOUND') return { kind: 'refused', reread: true, why: `That lease has ended, so nothing was ${kind === 'release' ? 'released' : 'enforced'}.`, next: 'The leases here are as the kernel has them now.' };
  if (answer.reason === 'bad-target') return { kind: 'refused', reread: true, why: 'Gnomon can’t enforce a resource it doesn’t know, so nothing was enforced.', next: 'Release it if it is in your way.' };
  if (answer.reason === 'rate-limited') return { kind: 'refused', reread: false, why: 'Too many lease requests in a minute, so nothing was sent.', next: 'Try again in a minute.' };
  if (answer.code === 'FORBIDDEN') return { kind: 'refused', reread: false, why: 'Only you, on this GUI or a paired device, can change a lease.', next: 'Nothing was sent.' };
  return { kind: 'refused', reread: true, why: `The kernel could not ${kind} that lease.`, next: 'Nothing changed; try again.' };
}

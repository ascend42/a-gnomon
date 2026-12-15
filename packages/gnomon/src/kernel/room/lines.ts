/**
 * @symbol #repo-room
 *
 * #repo-room lines (spec §3.10 "Agent-influenced text"; 8.3:linked-sessions slice 10): the kernel-composed sentences
 * of the room: the refusals a room tool answers with, and the notices of a `gnomon_room` result. Pure: no clock, no
 * file system, no state.
 *
 * WHO AND WHERE. A line names a holder by its HUMAN-SET session name (`session.renamed`, read through the
 * #session-names fold's `nameOf`, which holds no other name) and else by the tail of its hsid; it never carries a
 * derived title (the kernel holds none: the GUI derives a title from the transcript). A name that is not clean
 * display text of at most 80 code points is left out and the tail is used. A lane is "the main checkout" or
 * "a worktree": a worktree's name is agent-influenced and never enters a line.
 *
 * WHAT. A line never carries a path, a branch, a status or a note. The caller passes the words for a target: in a
 * tool result that is the ref of a fence block (fence.ts), so the sentence stays kernel text.
 */
import { HSID_PATTERN, ROOM_CAPS, ROOM_TEXT_MAX, type LeaseTarget, type RoomLane } from '@a-company/gnomon-contracts';
import { isCleanRoomText } from './lanes.js';

/** The human-set name of a session, or null (#session-names `nameOf`). */
export type NameOf = (hsid: string) => string | null | undefined;

/** The last six characters of an hsid, lower-cased. */
export function hsidTail(hsid: string): string {
  return HSID_PATTERN.test(hsid) ? hsid.slice(-6).toLowerCase() : 'unknown';
}

/** How a line names a session: its human-set name, else `session <hsid tail>`. */
export function holderWords(hsid: string, nameOf?: NameOf): string {
  let name: string | null | undefined;
  try {
    name = nameOf?.(hsid);
  } catch {
    name = null;
  }
  return typeof name === 'string' && isCleanRoomText(name, ROOM_TEXT_MAX.name) ? name : `session ${hsidTail(hsid)}`;
}

/** How a line names a lane. */
export function laneWords(lane: RoomLane): string {
  return lane.kind === 'main' ? 'the main checkout' : 'a worktree';
}

/** A time in a line: `HH:MM UTC` of an ISO time ("an unknown time" when it is not one). */
export function timeWords(iso: string): string {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? `${new Date(t).toISOString().slice(11, 16)} UTC` : 'an unknown time';
}

/** The deny line of a file tool under a foreign path lease the human enforced (spec §3.10 "Where the kernel acts"). */
export function leasedDenyLine(holder: string, untilIso: string, nameOf?: NameOf): string {
  return `Leased by ${holderWords(holder, nameOf)} until ${timeWords(untilIso)}; the human enforced it.`;
}

/** Why a session has no room. */
export type NoRoomWhy = 'no-repo' | 'room-full';
export function noRoomLine(why: NoRoomWhy): string {
  return why === 'room-full'
    ? `This session has no room: the room of this repository already holds ${ROOM_CAPS.participants} sessions. Nothing was leased or listed.`
    : 'This session has no room: its folder is not inside a git repository that Gnomon could verify, so there is no other session to see and nothing to lease.';
}

export const ROOM_LOOP_LINE = 'Loop sessions never run room tools.';
export const ROOM_ENGINE_LINE = 'Gnomon could not record this in its log. Nothing was leased or changed by this call.';
/**
 * The line of a call whose rows could not all be written. `lost`: how many of the caller's own leases a wider take had
 * already released before it failed; `owed`: how many leases the call took that Gnomon is still releasing.
 */
export function engineLine(lost = 0, owed = 0): string {
  if (lost === 0 && owed === 0) return ROOM_ENGINE_LINE;
  return [
    'Gnomon could not record this in its log. Nothing new was leased.',
    ...(lost ? [`${lost} of your earlier leases ${lost === 1 ? 'was' : 'were'} released while this call merged them and ${lost === 1 ? 'is' : 'are'} no longer held (see released).`] : []),
    ...(owed ? [`${owed} ${owed === 1 ? 'lease this call took is' : 'leases this call took are'} still being released; ${owed === 1 ? 'it shows' : 'they show'} in gnomon_room until then.`] : []),
    'Call gnomon_room to see what you hold.',
  ].join(' ');
}
/** The line of a take past the per-holder budget of new leases. */
export const LEASE_RATE_LINE = 'gnomon_lease: at most 64 new leases a minute per session. Nothing was leased. Wait before leasing more.';
/** Said with every granted path lease, and in the tool description. */
export const PATH_LEASE_ADVISORY_LINE = 'A path lease only warns other sessions until the human enforces it.';

/** The line of a call past its tool cap. */
export function toolCapLine(tool: string, n: number, windowMs: number): string {
  const per = windowMs === 60_000 ? 'a minute' : `per ${Math.round(windowMs / 1000)} seconds`;
  return `${tool}: at most ${n} ${n === 1 ? 'call' : 'calls'} ${per}. Wait before calling it again.`;
}

/** The line of a call whose input is not of the tool's closed shape. */
export function badInputLine(tool: string, what: string): string {
  return `${tool}: ${what}. Nothing was done.`;
}

export type LeaseRefusalWord = 'lease-conflict' | 'lease-cap' | 'lease-cooldown' | 'bad-target' | 'bad-params' | 'not-member';
/** The line of a refused `gnomon_lease`. It names no holder and no target: the result's `conflicts` carry both by id and by ref. */
export function leaseRefusedLine(refused: LeaseRefusalWord, conflicts = 0): string {
  switch (refused) {
    case 'lease-conflict':
      return `Not leased: ${conflicts === 1 ? 'one lease of another session covers' : 'leases of other sessions cover'} what you asked for. Nothing was granted; see conflicts.`;
    case 'lease-cap':
      return `Not leased: a session holds at most ${ROOM_CAPS.leasesPerParticipant} leases and a room ${ROOM_CAPS.leasesPerRoom}. Nothing was granted; release what you no longer need.`;
    case 'lease-cooldown':
      return 'Not leased: your lease on this target just held another session back. You can take it again once another session has held it or 5 minutes have passed since it ended.';
    case 'bad-target':
      return 'Not leased: a target is {path} (a repo-relative file, or a folder with one trailing slash) or {resource} (a-z, 0-9 and "-", at most 40 characters). There are no globs: "*" is a literal character.';
    case 'bad-params':
      return `Not leased: give 1 to ${ROOM_CAPS.targetsPerCall} targets, mode exclusive or shared, and ttlMin 5 to 240 for paths or 1 to 15 for resources.`;
    default:
      return noRoomLine('no-repo');
  }
}

/** One thing that happened in a room, kept by the service from a committed row and worded at read time. */
export type RoomNotice =
  | { kind: 'taken'; at: string; hsid: string; target: LeaseTarget; mode: 'exclusive' | 'shared'; state: 'advisory' | 'enforced' }
  | { kind: 'released'; at: string; hsid: string; target: LeaseTarget; reason: 'released' | 'expired' | 'holder-exited' | 'idle' | 'human' }
  | { kind: 'enforced'; at: string; hsid: string; target: LeaseTarget }
  | { kind: 'refused'; at: string; hsid: string; target: LeaseTarget; why: 'conflict' | 'cap' | 'cooldown' | 'bad-target' }
  | { kind: 'lane'; at: string; lane: RoomLane; branch?: string }
  | { kind: 'overlap'; at: string; hsid: string; other: string; path: string };

/** The words of the agent-influenced parts of a notice (in a tool result: refs into fence blocks). */
export interface NoticeWords {
  nameOf?: NameOf;
  /** a lease target of `hsid` */
  target(t: LeaseTarget, hsid: string): string;
  /** a file path `hsid` wrote */
  path(p: string, hsid: string): string;
  branch(b: string): string;
}

const RELEASED: Record<string, string> = {
  released: 'its holder released it',
  expired: 'it expired',
  'holder-exited': 'its holder exited',
  idle: 'its holder went idle and another session took it over',
  human: 'the human released it',
};
const REFUSED: Record<string, string> = {
  conflict: 'another session holds it',
  cap: 'a lease cap was reached',
  cooldown: 'its last lease there held another session back',
  'bad-target': 'nothing in Gnomon reads that resource',
};

/** One notice as a sentence. */
export function noticeLine(n: RoomNotice, w: NoticeWords): string {
  const who = (hsid: string): string => holderWords(hsid, w.nameOf);
  const when = timeWords(n.at);
  switch (n.kind) {
    case 'taken':
      return `${when}: ${who(n.hsid)} took ${n.mode === 'shared' ? 'a shared' : 'an exclusive'} lease on ${w.target(n.target, n.hsid)}${n.state === 'enforced' ? ', enforced' : ''}.`;
    case 'released':
      return `${when}: the lease of ${who(n.hsid)} on ${w.target(n.target, n.hsid)} ended: ${RELEASED[n.reason] ?? 'it ended'}.`;
    case 'enforced':
      return `${when}: the human enforced the lease of ${who(n.hsid)} on ${w.target(n.target, n.hsid)}.`;
    case 'refused':
      return `${when}: ${who(n.hsid)} was refused a lease on ${w.target(n.target, n.hsid)}: ${REFUSED[n.why] ?? 'it was refused'}.`;
    case 'lane': {
      const lane = laneWords(n.lane);
      return `${when}: ${lane.charAt(0).toUpperCase()}${lane.slice(1)} moved${n.branch !== undefined ? ` to branch ${w.branch(n.branch)}` : ' to a detached commit'}.`;
    }
    default:
      return `${when}: ${who(n.hsid)} wrote ${w.path(n.path, n.hsid)}, which ${who(n.other)} also changed or leased.`;
  }
}

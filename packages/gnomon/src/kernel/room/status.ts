/**
 * @symbol #repo-room
 *
 * `status.rooms` (spec §3.10 "Client API and GUI", 8.3:linked-sessions slice 12): one room as the HUMAN class reads
 * it, in the contract's shape (gnomon-contracts room.ts `StatusRoom`). Pure: service.ts gathers the fold, the live
 * state and the texts it holds, and this file applies each participant's view, the text rule and the bounds.
 *
 * TAINT. Every participant carries `tainted` at every view: the kernel's own taint fact for the session now.
 *
 * VIEWS. `full`: everything. `lane-state` (a loop session): lane, state and lastActiveAt; no branch, status, footprint
 * or lease, and its leases are not listed. `lane-leases` (a session the asking human hid, or one that joined at that
 * view): lane, state, lastActiveAt and its lease ids; no branch, status or footprint. `hidden.n` counts the participants listed at
 * `lane-leases`.
 *
 * TEXT. The human reads the real status, note and path text, a tainted writer's included (`status.tainted` says so).
 * Every such string still passes `sanitizeDisplayText`, has its line breaks turned into spaces, and is cut to its cap in
 * code points (status 200, note 120, label 80); a
 * text that is not clean single-line display text after that is left out. A branch that is not a plain ref name is
 * left out. A footprint path that is not a repo-relative file path is left out (the count keeps it).
 *
 * BOUNDS (the contract's caps): 64 participants, 256 leases, 32 lease ids per participant and 64 footprint paths per
 * participant in one room; STATUS_ROOMS_MAX rooms in one status.
 */
import * as path from 'node:path';
import { ROOM_CAPS, ROOM_LABEL_MAX, ROOM_TEXT_MAX, isRoomBranch, isRoomFilePath, isRoomText, sanitizeDisplayText, type LeaseMode, type LeaseScope, type LeaseState, type LeaseTarget, type RoomLane, type RoomParticipantState, type RoomView, type StatusRoom, type StatusRoomLease, type StatusRoomParticipant } from '@a-company/gnomon-contracts';

/** Rooms one `status` lists. */
export const STATUS_ROOMS_MAX = 64;

export interface StatusRoomInput {
  repoId: string;
  label: string;
  participants: Array<{
    hsid: string;
    lane: RoomLane;
    /** the view at read time */
    view: RoomView;
    branch?: string;
    state: RoomParticipantState;
    lastActiveAt: string;
    /** the kernel's taint fact for the session now (unknown reads as true) */
    tainted: boolean;
    footprint: { n: number; paths: string[] };
    leases: string[];
    status?: { text: string; at: string; tainted: boolean };
  }>;
  leases: Array<{ leaseId: string; gen: number; holder: string; lane: RoomLane; target: LeaseTarget; scope: LeaseScope; mode: LeaseMode; state: LeaseState; stale: boolean; expiresAt: string; note?: string }>;
}

/** Agent-influenced text as the human's status carries it: sanitized, put on one line, capped in code points; null when it is not clean display text then. */
export function roomDisplayText(raw: unknown, max: number): string | null {
  if (typeof raw !== 'string') return null;
  // the sanitizer keeps line breaks (its text may span lines); a room text is one line, so each run of them becomes a space
  const text = Array.from(sanitizeDisplayText(raw).text.replace(/\s*[\r\n]+\s*/g, ' ').trim()).slice(0, max).join('').trim();
  return isRoomText(text, max) ? text : null;
}

/** The room's label: the name of the folder that holds the repository's `.git`, else a stand-in from the repo id. */
export function roomLabelOf(commonDir: string | null, repoId: string): string {
  const standIn = `repository ${repoId.replace(/[^A-Za-z0-9]/g, '').slice(-8) || 'unknown'}`;
  if (commonDir === null) return standIn;
  const base = path.basename(commonDir);
  const name = base === '.git' ? path.basename(path.dirname(commonDir)) : base.replace(/\.git$/, '');
  return roomDisplayText(name, ROOM_LABEL_MAX) ?? standIn;
}

export function statusRoomOf(r: StatusRoomInput): StatusRoom {
  const shown = r.participants.slice(0, ROOM_CAPS.participants);
  const viewOf = new Map(r.participants.map((p) => [p.hsid, p.view]));
  const participants: StatusRoomParticipant[] = shown.map((p) => {
    const base = { hsid: p.hsid, lane: { ...p.lane }, view: p.view, state: p.state, lastActiveAt: p.lastActiveAt, tainted: p.tainted !== false };
    if (p.view === 'lane-state') return { ...base, footprint: { n: 0, paths: [] }, leases: [] };
    const leases = p.leases.slice(0, ROOM_CAPS.leasesPerParticipant);
    if (p.view === 'lane-leases') return { ...base, footprint: { n: 0, paths: [] }, leases };
    const paths = p.footprint.paths.filter((x) => isRoomFilePath(x)).slice(0, ROOM_CAPS.footprint);
    const text = p.status ? roomDisplayText(p.status.text, ROOM_TEXT_MAX.status) : null;
    return {
      ...base,
      ...(p.branch !== undefined && isRoomBranch(p.branch) ? { branch: p.branch } : {}),
      footprint: { n: Math.max(Number.isSafeInteger(p.footprint.n) && p.footprint.n >= 0 ? p.footprint.n : 0, paths.length), paths },
      ...(p.status && text !== null ? { status: { text, at: p.status.at, tainted: p.status.tainted === true } } : {}),
      leases,
    };
  });
  const leases: StatusRoomLease[] = r.leases
    // a loop session's entry is lane and state only: a lease folded for one is not listed
    .filter((l) => viewOf.get(l.holder) !== 'lane-state')
    .slice(0, ROOM_CAPS.leasesPerRoom)
    .map((l) => {
      const note = l.note !== undefined ? roomDisplayText(l.note, ROOM_TEXT_MAX.note) : null;
      return { leaseId: l.leaseId, gen: l.gen, holder: l.holder, lane: { ...l.lane }, target: { ...l.target }, scope: l.scope, mode: l.mode, state: l.state, stale: l.stale, expiresAt: l.expiresAt, ...(note !== null ? { note } : {}) };
    });
  return { repoId: r.repoId, label: r.label, participants, hidden: { n: participants.filter((p) => p.view === 'lane-leases').length }, leases };
}

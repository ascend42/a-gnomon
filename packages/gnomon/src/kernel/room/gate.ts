/**
 * @symbol #repo-room
 *
 * #repo-room permission gate (spec §3.10 "Where the kernel acts on another participant's lease"; 8.3:linked-sessions
 * slice 11): what the room says about ONE `can_use_tool` request, before any allow route of the supervisor is tried.
 *
 * SYNCHRONOUS AND PURE OVER THE FOLD. `roomGate` is one read of the fold (`checkWrite`, or `resourceLeases` for a
 * Bash command): it awaits nothing, queues nothing, appends nothing and reads no file. The path it judges is the
 * landing path the supervisor's auto-edits pass already resolved; when that pass gave none (manual mode, a
 * gate-class path, a flagged card) it is the tool's own absolute path, taken as written. Either is placed under the
 * roots the session joined with by a prefix test (footprint.ts `relOf`).
 *
 * WHAT IT CAN SAY.
 *   - `deny`: a path lease of ANOTHER participant that the HUMAN enforced covers the path in the asker's lane. The
 *     edit is denied with the fixed kernel line and no card is raised. Nothing an agent does produces this (RM3).
 *   - `cardLine`: an advisory lease or a footprint of another participant overlaps the path, or (Bash) the first word
 *     is git, npm, pnpm, yarn or bun and another participant leased the matching resource, or a human-enforced path
 *     lease is in force in the lane. One kernel line for a card that exists anyway. It changes no pass (RM4) and
 *     raises no card (RM5). The Bash line is a display heuristic: a command's paths are never read.
 *   - null: the room has nothing to say.
 * A line names a holder by its human-set name, else its hsid tail, and a lane as "the main checkout" or "a worktree"
 * (lines.ts). It never carries a path, a branch, a status, a note or any other agent text.
 *
 * The caller (service.ts `gate`) holds the failure rule: a throw here denies only when the asker's lane has a foreign
 * human-enforced path lease, and otherwise lets the request go on as if there were no room.
 */
import * as path from 'node:path';
import type { RoomLane } from '@a-company/gnomon-contracts';
import { roomOfSession, type RoomsState } from './fold.js';
import type { LeaseHit, WriteCheck } from './leases.js';
import { enforcedLaneCardLine, leasedDenyLine, overlapCardLine, resourceCardLine, type NameOf } from './lines.js';

/** One permission request as the supervisor hands it over. */
export interface GateQuery {
  hsid: string;
  tool: string;
  input: unknown;
  /** where the write lands, as the auto-edits pass resolved it (absolute); null or absent: the pass gave no path */
  landing?: string | null;
}
/** What the room says: `deny` is the kernel line of a denied edit (no card); `cardLine` one line for a card that exists anyway. */
export interface GateAnswer {
  deny?: string;
  cardLine?: string;
}
/** The reads the gate makes; each is synchronous and touches no file. */
export interface GateReads {
  state: RoomsState;
  checkWrite(q: { hsid: string; path: string }): WriteCheck;
  resourceLeases(q: { hsid: string; resource: string }): LeaseHit[];
  /** an absolute path under the session's joined roots, repo-relative (footprint.ts `Footprints.relOf`) */
  relOf(hsid: string, abs: string): string | null;
  /** does the asker's lane hold a path lease of another participant that the human enforced? */
  foreignEnforced(hsid: string): boolean;
  nameOf?: NameOf;
}

/** The file tools the gate judges, and the input key that names the file. */
export const GATE_WRITE_TOOLS: Readonly<Record<string, string>> = Object.freeze({ Edit: 'file_path', Write: 'file_path', MultiEdit: 'file_path', NotebookEdit: 'notebook_path' });
/** The first words of a Bash command that get the resource line. */
export const GATE_BASH_WORDS: readonly string[] = Object.freeze(['git', 'npm', 'pnpm', 'yarn', 'bun']);

const INSTALL = new Set(['install', 'i', 'add', 'ci', 'remove', 'rm', 'uninstall', 'update', 'upgrade', 'up', 'link', 'dedupe']);

/** The known resource a Bash command's first words point at, or null (a display heuristic, never a parse of the command). */
export function bashResourceOf(command: unknown): string | null {
  if (typeof command !== 'string') return null;
  const words = command.trimStart().split(/\s+/, 4);
  const first = words[0] ?? '';
  if (!GATE_BASH_WORDS.includes(first)) return null;
  if (first === 'git') return 'git';
  const sub = words[1] === 'run' ? (words[2] ?? '') : (words[1] ?? '');
  if (sub === 'build') return 'build';
  if (sub === 'test' || sub === 't') return 'tests-full';
  if (sub === 'publish') return 'release';
  return INSTALL.has(sub) || sub === '' ? 'install' : null;
}

/** Is the tool one whose write the gate can deny? */
export function isGateWriteTool(tool: unknown): boolean {
  return typeof tool === 'string' && Object.hasOwn(GATE_WRITE_TOOLS, tool);
}

/** See the header. Not async: it returns its answer, never a promise. */
export function roomGate(q: GateQuery, r: GateReads): GateAnswer | null {
  const at = roomOfSession(r.state, q.hsid);
  if (!at) return null;
  const lane: RoomLane = at.participant.lane;
  const input = q.input !== null && typeof q.input === 'object' && !Array.isArray(q.input) ? (q.input as Record<string, unknown>) : {};
  if (isGateWriteTool(q.tool)) {
    const raw = input[GATE_WRITE_TOOLS[q.tool]!];
    const abs = typeof q.landing === 'string' && q.landing !== '' ? q.landing : typeof raw === 'string' && raw !== '' && !raw.includes('\u0000') && path.isAbsolute(raw) ? path.resolve(raw) : null;
    if (abs === null) return null;
    const rel = r.relOf(q.hsid, abs);
    if (rel === null) return null;
    const c = r.checkWrite({ hsid: q.hsid, path: rel });
    if (c.deny !== null) return { deny: leasedDenyLine(c.deny.holder, c.deny.expiresAt, r.nameOf) };
    const first = c.overlaps[0];
    return first ? { cardLine: overlapCardLine({ other: first.other, via: first.via, more: c.overlaps.length - 1, lane }, r.nameOf) } : null;
  }
  if (q.tool === 'Bash') {
    const resource = bashResourceOf(input.command);
    if (resource !== null) {
      const hit = r.resourceLeases({ hsid: q.hsid, resource }).find((h) => !h.stale);
      if (hit) return { cardLine: resourceCardLine({ holder: hit.holder, resource, expiresAt: hit.expiresAt, lane }, r.nameOf) };
    }
    return r.foreignEnforced(q.hsid) ? { cardLine: enforcedLaneCardLine(lane) } : null;
  }
  return null;
}

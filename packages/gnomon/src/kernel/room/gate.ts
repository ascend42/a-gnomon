/**
 * @symbol #repo-room
 *
 * #repo-room permission gate (spec §3.10 "Where the kernel acts on another participant's lease"; 8.3:linked-sessions
 * slice 11): what the room says about ONE `can_use_tool` request, before any allow route of the supervisor is tried.
 *
 * SYNCHRONOUS AND PURE OVER THE FOLD. `roomGate` is one read of the fold (`checkWrite`, or `resourceLeases` for a
 * Bash command): it awaits nothing, queues nothing, appends nothing and reads no file. The CALLER resolves the path
 * (supervisor/permission.ts `writeForms`: a relative path against the session's cwd, then both the lexical form and
 * the form the write lands on, symlinks followed) and passes every form in `paths`; the gate denies when ANY form is
 * covered. Each form is placed by a prefix test under the deepest root that holds it: a root the session joined with,
 * or the top of another lane of its room (footprint.ts `relOf`). It is judged against the leases of THE LANE THE
 * FILE IS IN, which is not always the lane the session stands in (a kernel worktree under its folder; the main
 * checkout seen from a worktree). A path's NAME never changes the answer: one that no room row can carry (a backslash, a
 * control character, over 1024 units) is judged like a sibling with a plain name.
 *
 * WHAT IT CAN SAY.
 *   - `deny`: a path lease of ANOTHER participant that the HUMAN enforced, in the lane the FILE is in, covers the path. The
 *     edit is denied with the fixed kernel line and no card is raised. Nothing an agent does produces this (RM3).
 *     A file below a leased folder is covered whatever its name.
 *   - `cardLine`: an advisory lease or a footprint of another participant overlaps the path, or (Bash) the first word
 *     is git, npm, pnpm, yarn or bun and another participant leased the matching resource, or a human-enforced path
 *     lease is in force in the lane. One kernel line for a card that exists anyway. It changes no pass (RM4) and
 *     raises no card (RM5). The Bash line is a display heuristic: a command's paths are never read.
 *   - null: the room has nothing to say (the file is under no root of the room, or nobody else leased or changed it).
 * A line names a holder by its human-set name, else its hsid tail, and a lane as "the main checkout" or "a worktree"
 * (lines.ts). It never carries a path, a branch, a status, a note or any other agent text.
 *
 * The caller (service.ts `gate`) holds the failure rule: a throw here denies only when the asker's lane has a foreign
 * human-enforced path lease, and otherwise lets the request go on as if there were no room. `roomGate` itself throws
 * when a file tool names a path and no absolute form of it was given. An input that names no usable path (none, an empty one, one with
 * a NUL) can write no file, and gets null.
 */
import * as path from 'node:path';
import type { RoomLane } from '@a-company/gnomon-contracts';
import { FILE_WRITE_TOOL_SET, editPathOf } from '../supervisor/intake-sources.js';
import { roomOfSession, type RoomsState } from './fold.js';
import type { GatePlace } from './footprint.js';
import type { LeaseHit, WriteCheck } from './leases.js';
import { enforcedLaneCardLine, leasedDenyLine, overlapCardLine, resourceCardLine, type NameOf } from './lines.js';

/**
 * Stands in a list of forms for those the kernel gave up looking for (permission.ts `writeForms`, its step budget
 * spent); a NUL is in no path. The gate judges the forms that are there and passes over this one. Whoever asked the gate
 * then denies the write itself, lease or no lease, room or no room (`formsUnresolved`): a form nobody found is never
 * "under no root".
 */
export const UNRESOLVED_FORM = '\u0000unresolved';

/** One permission request as the supervisor hands it over. */
export interface GateQuery {
  hsid: string;
  tool: string;
  input: unknown;
  /** the absolute forms of the file the tool writes (lexical, and where the write lands), UNRESOLVED_FORM among them when some are not known; absent: the tool's own absolute path */
  paths?: readonly string[] | null;
}
/**
 * What the room says: `deny` is the kernel line of a denied edit (no card); `cardLine` one line for a card that exists
 * anyway; `failed` marks a deny given because the check itself failed (service.ts `gate`), never a real lease hit.
 */
export interface GateAnswer {
  deny?: string;
  cardLine?: string;
  failed?: true;
}
/** The reads the gate makes; each is synchronous and touches no file. */
export interface GateReads {
  state: RoomsState;
  checkWrite(q: { hsid: string; path: string; lane?: RoomLane }): WriteCheck;
  resourceLeases(q: { hsid: string; resource: string }): LeaseHit[];
  /** an absolute path placed in a checkout of the session's room (footprint.ts `relOf`); null: under none; throws: the session has no tracked roots */
  relOf(hsid: string, abs: string): GatePlace | null;
  /** does the asker's lane hold a path lease of another participant that the human enforced? */
  foreignEnforced(hsid: string): boolean;
  nameOf?: NameOf;
}

/**
 * The path a file tool names, as written and of any length, or null: not a file tool, or an input that can write no file
 * (no path, an empty one, one with a NUL). The one reader for the gate and for its caller (permission.ts `writeForms`).
 */
export function gateWritePathOf(tool: unknown, input: unknown): string | null {
  const raw = isGateWriteTool(tool) ? editPathOf(tool as string, input) : null;
  return raw !== null && !raw.includes('\u0000') ? raw : null;
}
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
  return typeof tool === 'string' && FILE_WRITE_TOOL_SET.has(tool);
}

/** See the header. Not async: it returns its answer, never a promise. */
export function roomGate(q: GateQuery, r: GateReads): GateAnswer | null {
  const at = roomOfSession(r.state, q.hsid);
  if (!at) return null;
  const lane: RoomLane = at.participant.lane;
  const input = q.input !== null && typeof q.input === 'object' && !Array.isArray(q.input) ? (q.input as Record<string, unknown>) : {};
  if (isGateWriteTool(q.tool)) {
    const raw = gateWritePathOf(q.tool, q.input);
    const given = Array.isArray(q.paths) ? q.paths.filter((p): p is string => typeof p === 'string' && p !== '' && path.isAbsolute(p)) : [];
    const forms = given.length ? [...new Set(given)] : raw !== null && path.isAbsolute(raw) ? [path.resolve(raw)] : [];
    // a file is named and nothing says where it is: the check could not be made, which is not "no lease"
    if (forms.length === 0 && raw !== null) throw new Error('#repo-room: a file tool names a path with no absolute form');
    let line: string | undefined;
    for (const abs of forms) {
      const at2 = r.relOf(q.hsid, abs);
      if (at2 === null) continue;
      const fileLane = at2.lane ?? lane;
      const c = r.checkWrite({ hsid: q.hsid, path: at2.rel, lane: fileLane });
      // any form inside a lease the human enforced denies (a symlink whose target is leased; a leased link)
      if (c.deny !== null) return { deny: leasedDenyLine(c.deny.holder, c.deny.expiresAt, r.nameOf) };
      const first = c.overlaps[0];
      if (first && line === undefined) line = overlapCardLine({ other: first.other, via: first.via, more: c.overlaps.length - 1, lane: fileLane }, r.nameOf);
    }
    return line !== undefined ? { cardLine: line } : null;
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

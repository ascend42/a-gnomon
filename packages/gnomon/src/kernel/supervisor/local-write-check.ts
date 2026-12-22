/**
 * @symbol #repo-room
 *
 * The kernel's half of the local-lane WRITE CHECK (spec §3.10 "Where the kernel acts on another participant's
 * lease"; G-ROOM-14). A local-model session writes files inside the `gnomon-local` child with no permission request,
 * so the room's edit gate is asked over the child's own wire: before each write the child sends
 *   {type:'write_check', id, toolCallId, tool:'write_file'|'edit', paths:[1..3 absolute forms]}
 * and writes only when the kernel answers {type:'write_verdict', id, allow:true}. The wire is private to
 * @a-company/gnomon and @a-company/gnomon-local.
 *
 * `answerWriteCheck` is SYNCHRONOUS: it awaits nothing and reads no file but the path forms `writeForms` resolves. It
 * is called in the lane's stdout handler, ahead of the serial queue. Its answer comes from ONE call to the room's
 * `gate` (room/service.ts), with the child's forms and the kernel's own forms of each (supervisor/permission.ts
 * `writeForms`), so a deny carries the same line as the Claude lane's.
 *
 * BOUNDS, each checked before the gate is asked (`parseWriteCheck`, then the turn's count):
 *   - the line starts with WRITE_CHECK_PREFIX and is at most WRITE_CHECK_LINE_MAX bytes;
 *   - it is a JSON object with exactly the keys type, id, toolCallId, tool, paths;
 *   - `id` and `toolCallId` match WRITE_CHECK_ID_RE; `tool` is write_file or edit;
 *   - `paths` has 1 to 3 strings, each absolute, normalised, at most WRITE_CHECK_PATH_MAX bytes, with no NUL, and
 *     lexically under one of the session's roots (no file is read to decide that);
 *   - an id is answered once per turn, and a turn gets at most WRITE_CHECKS_PER_TURN answers from the gate, and none
 *     once its checks have taken WRITE_CHECK_TURN_STEPS file-system steps together.
 * A line that fails a bound gets a deny verdict with WRITE_CHECK_REFUSED_LINE; a line with no usable id gets no
 * answer (the child refuses the write when its own wait ends). `toolCallId` is a label: it is never looked up.
 */
import { createHash } from 'node:crypto';
import * as path from 'node:path';
import type { GateAnswer, GateQuery } from '../room/gate.js';
import { ROOM_GATE_FAILED_LINE } from '../room/lines.js';
import { RESOLVE_STEPS_MAX, ResolveSteps } from '../manifest/policy.js';
import { formsUnresolved, PATH_UNRESOLVED_LINE, writeForms } from './permission.js';

export const WRITE_CHECK_PREFIX = '{"type":"write_check"';
export const WRITE_CHECK_LINE_MAX = 32 * 1024;
export const WRITE_CHECK_PATH_MAX = 4096;
export const WRITE_CHECK_PATHS_MAX = 3;
export const WRITE_CHECKS_PER_TURN = 256;
/**
 * The file-system steps all the checks of one turn may take (one check: RESOLVE_STEPS_MAX). 32 checks at that bound, about
 * 1.4 s of kernel time; 256 honest checks of three deep paths each take under 50,000.
 */
export const WRITE_CHECK_TURN_STEPS = 32 * RESOLVE_STEPS_MAX;
export const WRITE_CHECK_ID_RE = /^[A-Za-z0-9_:-]{1,64}$/;
export const WRITE_CHECK_TOOLS: readonly string[] = Object.freeze(['write_file', 'edit']);
/** The deny line of a write check that failed a bound (it names no lease: none was looked at). */
export const WRITE_CHECK_REFUSED_LINE = 'Denied: Gnomon did not accept this write check. Nothing was written.';
/** The longest `line` a verdict carries (gnomon-local WRITE_VERDICT_LINE_MAX). */
export const WRITE_VERDICT_LINE_MAX = 512;

export type WriteCheckWhy = 'room-lease' | 'room-lease-check-failed' | 'path-unresolved' | 'write-check-refused';

/** The label a tool call id travels under in a write check: as is when it fits, else `h:` and 32 hex chars of its sha256 (the child computes the same). */
export function writeCheckLabel(toolCallId: string): string {
  return WRITE_CHECK_ID_RE.test(toolCallId) ? toolCallId : `h:${createHash('sha256').update(toolCallId, 'utf8').digest('hex').slice(0, 32)}`;
}

export interface WriteCheck {
  id: string;
  toolCallId: string;
  tool: 'write_file' | 'edit';
  paths: string[];
}
/** `id: null`: nothing to answer. */
export type WriteCheckParse = { ok: true; check: WriteCheck } | { ok: false; id: string | null; bound: string };

const under = (root: string, p: string): boolean => {
  const rel = path.relative(root, p);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};

/** One stdout line against the bounds of the header. Reads no file. */
export function parseWriteCheck(line: string, roots: readonly string[]): WriteCheckParse {
  if (!line.startsWith(WRITE_CHECK_PREFIX)) return { ok: false, id: null, bound: 'prefix' };
  if (line.length > WRITE_CHECK_LINE_MAX || Buffer.byteLength(line, 'utf8') > WRITE_CHECK_LINE_MAX) return { ok: false, id: null, bound: 'line-size' };
  let j: unknown;
  try {
    j = JSON.parse(line);
  } catch {
    return { ok: false, id: null, bound: 'json' };
  }
  if (j === null || typeof j !== 'object' || Array.isArray(j)) return { ok: false, id: null, bound: 'json' };
  const e = j as Record<string, unknown>;
  if (e.type !== 'write_check' || typeof e.id !== 'string' || !WRITE_CHECK_ID_RE.test(e.id)) return { ok: false, id: null, bound: 'id' };
  const no = (bound: string): WriteCheckParse => ({ ok: false, id: e.id as string, bound });
  if (Object.keys(e).some((k) => !['type', 'id', 'toolCallId', 'tool', 'paths'].includes(k))) return no('keys');
  if (typeof e.toolCallId !== 'string' || !WRITE_CHECK_ID_RE.test(e.toolCallId)) return no('toolCallId');
  if (typeof e.tool !== 'string' || !WRITE_CHECK_TOOLS.includes(e.tool)) return no('tool');
  if (!Array.isArray(e.paths) || e.paths.length < 1 || e.paths.length > WRITE_CHECK_PATHS_MAX) return no('paths');
  for (const p of e.paths as unknown[]) {
    if (typeof p !== 'string' || p.includes('\u0000') || Buffer.byteLength(p, 'utf8') > WRITE_CHECK_PATH_MAX) return no('path');
    if (!path.isAbsolute(p) || path.resolve(p) !== p) return no('path-form');
    if (!roots.some((r) => under(r, p))) return no('path-root');
  }
  return { ok: true, check: { id: e.id, toolCallId: e.toolCallId, tool: e.tool as WriteCheck['tool'], paths: [...(e.paths as string[])] } };
}

/** What one turn has asked so far (the lane resets it when a run starts). */
export interface WriteCheckTurn {
  ids: Set<string>;
  count: number;
  /** the file-system steps its checks took */
  steps: number;
}
export const newWriteCheckTurn = (): WriteCheckTurn => ({ ids: new Set(), count: 0, steps: 0 });

export interface WriteCheckAnswer {
  id: string;
  allow: boolean;
  /** a deny's line for the model (a kernel line; never a path) */
  line?: string;
  why?: WriteCheckWhy;
  /** the label of the tool call, when the line gave a valid one */
  toolCallId?: string;
}

/**
 * The verdict of one `write_check` line, or null (no usable id: no answer). `gate` absent: the session is not one that
 * asks (no room, or a loop session), and every check is denied.
 */
export function answerWriteCheck(line: string, o: { hsid: string; cwd: string; roots: readonly string[]; turn: WriteCheckTurn; gate?: ((q: GateQuery) => GateAnswer | null) | undefined }): WriteCheckAnswer | null {
  const q = parseWriteCheck(line, o.roots);
  const id = q.ok ? q.check.id : q.id;
  if (id === null) return null;
  const refused: WriteCheckAnswer = { id, allow: false, line: WRITE_CHECK_REFUSED_LINE, why: 'write-check-refused', ...(q.ok ? { toolCallId: q.check.toolCallId } : {}) };
  if (!q.ok || !o.gate) return refused;
  if (o.turn.ids.has(id) || o.turn.count >= WRITE_CHECKS_PER_TURN || o.turn.steps >= WRITE_CHECK_TURN_STEPS) return refused;
  o.turn.ids.add(id);
  o.turn.count += 1;
  const c = q.check;
  const forms = new Set<string>(c.paths);
  const steps = new ResolveSteps(); // one budget for the whole check, however many paths it names
  for (const p of c.paths) for (const f of writeForms('Write', { file_path: p }, o.cwd, null, steps) ?? []) forms.add(f);
  o.turn.steps += steps.used;
  let says: GateAnswer | null;
  try {
    says = o.gate({ hsid: o.hsid, tool: 'Write', input: { file_path: c.paths[0] }, paths: [...forms] });
  } catch {
    // the room's gate does not throw; a caller-supplied one that does is a failed check, and a failed check here writes nothing
    says = { deny: ROOM_GATE_FAILED_LINE, failed: true };
  }
  // a lease the room could name keeps its own line; otherwise a form nobody found is a deny, lease or no lease
  if (says?.deny === undefined && formsUnresolved([...forms])) return { id, allow: false, line: PATH_UNRESOLVED_LINE, why: 'path-unresolved', toolCallId: c.toolCallId };
  if (says?.deny === undefined) return { id, allow: true, toolCallId: c.toolCallId };
  return { id, allow: false, line: says.deny.slice(0, WRITE_VERDICT_LINE_MAX), why: says.failed ? 'room-lease-check-failed' : 'room-lease', toolCallId: c.toolCallId };
}

/**
 * The `session.inject` payload of a denied write check, as the Claude lane writes a denied permission answer: the
 * hash and size of the verdict line the child was sent, the reason, and the tool call's label. No path, no
 * repo-relative form and no verdict text.
 */
export function writeCheckDenyRow(hsid: string, a: WriteCheckAnswer, verdictLine: string): Record<string, unknown> {
  return { hsid, origin: 'kernel', hash: `sha256:${createHash('sha256').update(verdictLine).digest('hex')}`, bytes: Buffer.byteLength(verdictLine, 'utf8'), why: a.why ?? 'write-check-refused', ...(a.toolCallId !== undefined ? { toolUseId: a.toolCallId } : {}) };
}

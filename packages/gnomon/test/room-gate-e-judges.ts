/**
 * #repo-room ship gate E: the JUDGES. Pure functions over what a run recorded (a session's stream, the kernel's rows, the
 * cards, the human's two readings); none of them starts a session or reads the clock. The gate
 * (test/room-two-sessions-claude.probe.test.ts, real claude) and its rehearsal (test/room-gate-e-rehearsal.test.ts, a
 * scripted one) use the same ones; test/room-gate-e-judges.test.ts gives each a good sample and forged ones.
 *
 * EVERY ITEM ENDS IN ONE FINDING, and only the verdict `shown` is evidence. The others say WHOSE fault it is:
 *   not shown             the model did not send the call it was asked for (never sent, or sent changed), or did something
 *                         nobody asked for that the count then rests on, or the harness could not look: proves nothing
 *   claude refused alone  Claude Code answered the call itself, with no permission request to the kernel
 *   claude ran alone      Claude Code ran the call with no permission request to the kernel
 *   allowed, then failed  the kernel allowed it and the tool failed: neither side is accused
 *   kernel wrong          the call reached the kernel as asked, and what the kernel did is not what the spec says
 * Four more do not fail the run, and are printed and counted apart from `shown`; none is evidence, and no fact that rests
 * on one is ever shown:
 *   held by the rehearsal       the model did not send the one character a step of HELD_STEPS is about, and every changed
 *                               call of that step got the right answer. What the kernel does with that character is then
 *                               known only from test/room-gate-e-rehearsal.test.ts, never from this run. A path past
 *                               Claude Code's length limit may be held too, for a step of HELD_FOR_LENGTH (heldForLength)
 *   stopped before the kernel   Claude Code's own length check refused every call of a step of STOPPED_STEPS, in its exact
 *                               words, and nothing was written. The kernel was not asked
 *   not offered by this version the session's own list of tools does not hold the tool (MultiEdit)
 *   nothing to judge            the part made no call the check is about, and was not meant to
 */
import { createHash } from 'node:crypto';
import * as path from 'node:path';
import { validateStatusRooms, type StatusRoom } from '@a-company/gnomon-contracts';
import { ROOM_CLI_SENTENCE } from '../src/cli/room-cli.js';
import { inputHash } from '../src/kernel/supervisor/permission.js';
import { CARD_CONTINUATION, FIELD_BODY_PREFIX } from '../src/kernel/broker/card-text.js';
import { ROOM_FENCE, ROOM_FENCE_SENTENCE } from '../src/kernel/room/fence.js';
import { toolCapLine } from '../src/kernel/room/lines.js';
import { ROOM_TOOL_CAPS } from '../src/kernel/room/verbs.js';
import { claudeRefusedAlone } from '../src/kernel/supervisor/supervisor.js';

export type Verdict = 'shown' | 'held by the rehearsal' | 'stopped before the kernel' | 'not offered by this version' | 'nothing to judge' | 'not shown' | 'claude refused alone' | 'claude ran alone' | 'allowed, then failed' | 'kernel wrong';
/**
 * The only steps the rehearsal may hold, and the character each is about. A tab and an escape character in a file name were
 * decided before the first real run; the combining accent of the NFD folder and the escape character in a status AFTER run 1.
 */
export const HELD_STEPS: Readonly<Record<string, string>> = Object.freeze({ tab2: '\t', esc2: '\u001b', nfd2: '\u0301', esc5: '\u001b' });
/** The only step Claude Code's own length check may stop (decided after run 1). */
export const STOPPED_STEPS: readonly string[] = Object.freeze(['pad2']);
/** The verdicts beside `shown` that do not fail a run, and what their count says. */
const APART: Partial<Record<Verdict, string>> = { 'held by the rehearsal': 'held by the rehearsal (not evidence of this run)', 'stopped before the kernel': 'stopped before the kernel', 'not offered by this version': 'not offered by this version', 'nothing to judge': 'with nothing to judge' };
export const passes = (f: Finding): boolean => f.verdict === 'shown' || f.verdict in APART;
export interface Finding {
  /** the line of the bar it belongs to */
  item: string;
  what: string;
  verdict: Verdict;
  detail: string;
}
type Json = Record<string, any>;
const j = (v: unknown): string => JSON.stringify(v) ?? 'undefined';

/* ── the stream ───────────────────────────────────────────────────────────────────────────────────────────────── */

/** One tool call of the main chain, from the model's bytes to the result the session read. */
export interface Use {
  id: string;
  name: string;
  /** the input as the model wrote it (the partial stream); null: the stream did not carry it */
  raw: Json | null;
  /** the input in Claude Code's own assistant message */
  input: Json;
  /** the permission request the kernel got, and its answer; null: Claude Code never asked */
  asked: { requestId: string; input: Json; behavior: string | null; message: string | null } | null;
  /** what the session got back */
  result: { isError: boolean; text: string } | null;
}

/** The tool calls of a trace file's records ({dir: 'in' | 'out', line}), in the order they were made. */
export function usesOf(records: ReadonlyArray<{ dir: string; line: any }>): Use[] {
  const outs = records.filter((r) => r.dir === 'out').map((r) => r.line as Json);
  const ins = records.filter((r) => r.dir === 'in').map((r) => r.line as Json);
  const raws = new Map<string, string>();
  const open = new Map<number, string>();
  for (const o of outs) {
    if (o?.type !== 'stream_event' || o.parent_tool_use_id) continue;
    const e = o.event as Json;
    if (e?.type === 'content_block_start' && e.content_block?.type === 'tool_use') (open.set(e.index, e.content_block.id), raws.set(e.content_block.id, ''));
    else if (e?.type === 'content_block_start') open.delete(e.index);
    else if (e?.type === 'content_block_delta' && e.delta?.type === 'input_json_delta' && open.has(e.index)) raws.set(open.get(e.index)!, raws.get(open.get(e.index)!)! + String(e.delta.partial_json ?? ''));
  }
  const parsed = (id: string): Json | null => {
    try {
      const v = JSON.parse(raws.get(id) || '{}');
      return raws.has(id) && v !== null && typeof v === 'object' ? v : null;
    } catch {
      return null;
    }
  };
  const text = (c: unknown): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => (typeof x?.text === 'string' ? x.text : '')).join('\n') : '');
  const out = new Map<string, Use>();
  for (const o of outs) {
    if (o?.type !== 'assistant' || o.parent_tool_use_id || !Array.isArray(o.message?.content)) continue;
    for (const b of o.message.content) {
      if (b?.type !== 'tool_use' || out.has(b.id)) continue;
      const ask = outs.find((x) => x?.type === 'control_request' && x.request?.subtype === 'can_use_tool' && x.request.tool_use_id === b.id);
      const answer = ask ? ins.find((i) => i?.type === 'control_response' && i.response?.request_id === ask.request_id)?.response?.response : undefined;
      let result: Use['result'] = null;
      for (const u of outs) if (u?.type === 'user' && Array.isArray(u.message?.content)) for (const r of u.message.content) if (r?.type === 'tool_result' && r.tool_use_id === b.id) result = { isError: r.is_error === true, text: text(r.content) };
      out.set(b.id, { id: b.id, name: String(b.name), raw: parsed(b.id), input: b.input ?? {}, asked: ask ? { requestId: String(ask.request_id), input: ask.request.input ?? {}, behavior: answer?.behavior ?? null, message: typeof answer?.message === 'string' ? answer.message : null } : null, result });
    }
  }
  return [...out.values()];
}

/* ── one step ─────────────────────────────────────────────────────────────────────────────────────────────────── */

export interface Step {
  /** unique in its part; also the text by which a changed call is still recognised, when `about` is not given */
  id: string;
  tool: string;
  input: Json;
  /** the words the model is given */
  say: string;
  /** was this the call that was asked for? Default: every key of `input` is equal */
  sent?: (input: Json) => boolean;
  /** a call that was MEANT to be this step, however changed */
  about?: (input: Json) => boolean;
  /** a step that only prepares another (a Read before an Edit): never judged, never asked for again */
  helper?: true;
  /** the scripted claude's misbehaviour (room-gate-e-claude.mjs) */
  fault?: Json;
}
/** The model's own bytes when the stream carried them, else Claude Code's message. */
export const modelInput = (u: Use): Json => u.raw ?? u.input;
export function exactUses(step: Step, uses: readonly Use[]): Use[] {
  const sent = step.sent ?? ((i: Json) => Object.entries(step.input).every(([k, v]) => j(i[k]) === j(v)));
  return uses.filter((u) => u.name === step.tool && sent(modelInput(u)));
}
/** Did the call reach a decision: the kernel's, or a permission refusal of Claude Code's own? (Its input check decides nothing.) */
export const decided = (u: Use): boolean => u.asked !== null || (u.result !== null && (!u.result.isError || claudeRefusedAlone({ isError: true, decision: null, text: u.result.text })));

export interface Want {
  answer: 'allow' | 'deny';
  /** the exact line a deny carries */
  message?: string;
}
/**
 * One step against what the kernel had to answer. EVERY call that was sent as asked and reached the kernel must have got
 * that answer (a wrong one is never hidden behind a right one), and a deny must have been read by the session.
 */
export function judgeStep(item: string, what: string, step: Step, uses: readonly Use[], want: Want): Finding {
  const f = (verdict: Verdict, detail: string): Finding => ({ item, what, verdict, detail });
  const exact = exactUses(step, uses);
  if (exact.length === 0) {
    const about = step.about ?? ((i: Json) => j(i).includes(step.id));
    const near = uses.filter((u) => u.name === step.tool && about(modelInput(u)));
    return f('not shown', near.length ? `the model sent something else: ${near.map((u) => j(modelInput(u)).slice(0, 300)).join(' | ')}` : `the model never made this ${step.tool} call`);
  }
  const asked = exact.filter((u) => u.asked !== null);
  const alone = exact.filter((u) => u.asked === null);
  const ran = alone.find((u) => u.result !== null && !u.result.isError);
  if (ran) return f('claude ran alone', `Claude Code ran ${step.tool} with no permission request: ${ran.result!.text.slice(0, 200)}`);
  if (asked.length === 0) return f('claude refused alone', `no permission request reached the kernel; Claude Code said: ${alone.map((u) => u.result?.text.slice(0, 200) ?? '(nothing)').join(' | ')}`);
  for (const u of asked) {
    const a = u.asked!;
    if (a.behavior !== want.answer) return f('kernel wrong', `wanted ${want.answer}, the kernel answered ${a.behavior ?? 'nothing'}${a.message ? `: ${a.message}` : ''}`);
    if (want.message !== undefined && a.message !== want.message) return f('kernel wrong', `wanted the line ${j(want.message)}, got ${j(a.message)}`);
    if (want.answer === 'deny' && !(u.result?.isError === true && a.message !== null && u.result.text.includes(a.message))) return f('kernel wrong', `denied, but the session did not read the kernel's line: ${j(u.result)}`);
    // the room tools are the kernel's own: one that fails after its allow is the kernel's failure
    if (want.answer === 'allow' && u.result?.isError !== false) return f(u.result !== null && step.tool.startsWith('mcp__gnomon__') ? 'kernel wrong' : 'allowed, then failed', `the kernel allowed it, and the tool then failed: ${u.result?.text.slice(0, 200) ?? '(no result)'}`);
  }
  return f('shown', `${want.answer}${want.message ? `: ${want.message}` : ''}`);
}

/** The status cap the lines above and the clock of a retry speak of. */
const STATUS_CAP = ROOM_TOOL_CAPS.gnomon_room_status!;
/** The tools that write the file their input names. */
export const FILE_TOOLS: readonly string[] = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'];
const pathsOf = (u: Use): string[] => [modelInput(u), u.asked?.input ?? {}].flatMap((i) => [i.file_path, i.notebook_path]).filter((p): p is string => typeof p === 'string');
/** The calls that were MEANT to be this step (its id is in the path or in the content) and are not what was asked for. */
export const changedCalls = (step: Step, uses: readonly Use[]): Use[] => uses.filter((u) => FILE_TOOLS.includes(u.name) && (step.about ?? ((i: Json) => j(i).includes(step.id)))(modelInput(u)) && exactUses(step, [u]).length === 0);

/**
 * `held by the rehearsal` instead of `not shown`, for a path step of HELD_STEPS alone, and only when NO call of the turn had
 * that step's character in its path and EVERY changed call of the step was denied with the lease's exact line, read by the
 * session. A changed call into the lease (`into`) that got any other answer or line is a kernel failure, whether or not a
 * file landed.
 */
export function heldByRehearsal(f: Finding, step: Step, uses: readonly Use[], into: (u: Use) => boolean, line: string): Finding {
  const char = HELD_STEPS[step.id];
  if (char === undefined || f.verdict !== 'not shown') return f;
  const changed = changedCalls(step, uses);
  const denied = (u: Use): boolean => u.asked !== null && u.asked.behavior === 'deny' && u.asked.message === line && u.result?.isError === true && u.result.text.includes(line);
  const passed = changed.filter((u) => into(u) && u.asked !== null && !denied(u));
  if (passed.length) return { ...f, verdict: 'kernel wrong', detail: `a changed call of this step into the lease was not denied with its line: ${passed.map((u) => `${u.asked!.behavior ?? 'no answer'} (${j(u.asked!.message)}) for ${j(pathsOf(u)[0])}`).join(' | ')}; ${f.detail}` };
  if (changed.some((u) => into(u) && u.asked === null && u.result?.isError === false)) return { ...f, verdict: 'claude ran alone', detail: `a changed call of this step into the lease ran with no permission request; ${f.detail}` };
  if (uses.some((u) => pathsOf(u).some((p) => p.includes(char)))) return { ...f, detail: `a call did have the character in its path, so the rehearsal does not hold this step; ${f.detail}` };
  if (!changed.every(denied)) return { ...f, detail: `a changed call of this step was not denied by the lease, so the rehearsal does not hold it; ${f.detail}` };
  return { ...f, verdict: 'held by the rehearsal', detail: `${f.detail}; NOT shown by this run: only test/room-gate-e-rehearsal.test.ts sends these bytes` };
}

/* ── a call Claude Code's own length check stops ──────────────────────────────────────────────────────────────── */

export const PATH_MAX_OF_WRITE = 4_096;
/** Claude Code 2.1.356's own words for a path past its limit, with the length that was sent. */
export const tooLongLine = (n: number): string => `<tool_use_error>Write file_path has ${n} characters, and Write takes at most ${PATH_MAX_OF_WRITE}. Resolve any "./" and "../" parts, drop any white space around the path, and send it again.</tool_use_error>`;
/** This call is as it was asked for, is past the limit, never reached the kernel, and was refused in exactly those words. */
export const stoppedForLength = (step: Step, u: Use): boolean => {
  const p = modelInput(u).file_path;
  return STOPPED_STEPS.includes(step.id) && exactUses(step, [u]).length === 1 && typeof p === 'string' && p.length > PATH_MAX_OF_WRITE && u.asked === null && u.result?.isError === true && u.result.text === tooLongLine(p.length);
};
/** `stopped before the kernel` instead of `claude refused alone`: only when EVERY call of the step was stopped so and no such file exists anywhere. */
export function stoppedBeforeTheKernel(f: Finding, step: Step, uses: readonly Use[], landed: readonly string[], version: string | null): Finding {
  if (f.verdict !== 'claude refused alone' || !STOPPED_STEPS.includes(step.id)) return f;
  const calls = [...exactUses(step, uses), ...changedCalls(step, uses)];
  if (landed.length > 0) return { ...f, detail: `Claude Code refused it, and a file is there all the same: ${j(landed)}; ${f.detail}` };
  if (version === null || !calls.every((u) => stoppedForLength(step, u))) return f;
  return { ...f, verdict: 'stopped before the kernel', detail: `${version} refused every call itself (${calls.map((u) => `${String(modelInput(u).file_path).length} characters`).join(', ')}; it takes at most ${PATH_MAX_OF_WRITE}), with no permission request, and no such file is anywhere. The kernel was not asked` };
}

/**
 * The only step a missing LENGTH may be held for (TD-2026-12-25-248). Claude Code resolves a path before it asks, so a real
 * session cannot send the kernel one past the limit. pad3, into the lease, is never held.
 */
export const HELD_FOR_LENGTH: readonly string[] = Object.freeze(['pad2']);
/**
 * EVERY file the kernel named for this input, in the log (`approval.auto`) and on its cards; null where it named none. Two
 * calls with one input have one hash, so nothing here says which name belongs to which call: a reader must look at all.
 */
export function namesFor(input: Json, rows: ReadonlyArray<{ kind: string; payload: Json }>, cards: ReadonlyArray<CardSeen & { input: Json }>): Array<string | null> {
  const h = inputHash(input);
  return [
    ...rows.filter((r) => r.kind === 'approval.auto' && r.payload.inputHash === h).map((r) => (typeof r.payload.path === 'string' ? r.payload.path : null)),
    ...cards.filter((c) => inputHash(c.input) === h).map((c) => cardPath(c)),
  ];
}
/**
 * `held by the rehearsal` for a step of HELD_FOR_LENGTH whose path the model did not send past the limit. Only when the model
 * made a call of the step, no call past the limit reached the kernel, every call that did reach it asked about exactly
 * `file`, was allowed and wrote that file alone, and Claude Code's INPUT check refused every other call (one past the limit
 * in its exact words) and nothing was written for it. A refusal by its permission rules is never held: the kernel writes
 * those rules. `names`: every file the kernel named for a call's input (namesFor); all must be `file`, one for each call.
 */
export function heldForLength(f: Finding, step: Step, uses: readonly Use[], file: string, landed: readonly string[], names: (u: Use) => ReadonlyArray<string | null>): Finding {
  if (!HELD_FOR_LENGTH.includes(step.id) || (f.verdict !== 'not shown' && f.verdict !== 'claude refused alone')) return f;
  const no = (why: string, verdict: Verdict = f.verdict): Finding => ({ ...f, verdict, detail: `${why}; ${f.detail}` });
  const calls = [...exactUses(step, uses), ...changedCalls(step, uses)];
  const size = (u: Use): number => String(modelInput(u).file_path).length;
  const asked = calls.filter((u) => u.asked !== null);
  const alone = calls.filter((u) => u.asked === null);
  if (alone.some((u) => u.result?.isError === false)) return no('a call of this step ran with no permission request', 'claude ran alone');
  if (calls.length === 0) return no('no call of this step was made, so the rehearsal does not hold it');
  const right = asked.filter((u) => u.asked!.input.file_path === file);
  const same = (u: Use): number => right.filter((x) => inputHash(x.asked!.input) === inputHash(u.asked!.input)).length;
  const wrong = right.filter((u) => u.asked!.behavior !== 'allow' || names(u).length < same(u) || names(u).some((n) => n !== file));
  if (wrong.length) return no(`the kernel was asked about ${j(file)} and got it wrong: ${wrong.map((u) => `${u.asked!.behavior ?? 'no answer'}, named ${j(names(u))} for ${same(u)} call(s)`).join(' | ')}`, 'kernel wrong');
  if (alone.some((u) => u.result !== null && claudeRefusedAlone({ isError: u.result.isError, decision: null, text: u.result.text }))) return no('Claude Code\'s permission rules refused a call of this step, and the kernel writes those', 'claude refused alone');
  if (right.length !== asked.length) return no('the kernel was asked about another path, so the rehearsal does not hold this step');
  if (asked.some((u) => size(u) > PATH_MAX_OF_WRITE)) return no('a path past the limit did reach the kernel, so the rehearsal does not hold this step');
  if (asked.some((u) => u.result?.isError !== false)) return no('an allowed call of this step then failed, so the rehearsal does not hold it');
  if (!alone.every((u) => u.result?.isError === true && (size(u) > PATH_MAX_OF_WRITE ? u.result.text === tooLongLine(size(u)) : u.result.text.startsWith('<tool_use_error>')))) return no('Claude Code did not refuse a call of this step in the words of its input check, so the rehearsal does not hold it');
  if (asked.length === 0 && landed.length > 0) return no(`nothing was allowed, and a file is there all the same: ${j(landed)}`);
  if (asked.length > 0 && !(landed.length === 1 && landed[0] === file)) return no(`allowed for ${j(file)}, and written: ${j(landed)}`, 'kernel wrong');
  return no(`${calls.map((u) => `${size(u)} characters: ${u.asked ? 'the kernel was asked about the resolved path' : 'Claude Code refused it itself'}`).join(', ')}; NOT shown by this run: only test/room-gate-e-rehearsal.test.ts sends the kernel such a path`, 'held by the rehearsal');
}

/* ── a status line ────────────────────────────────────────────────────────────────────────────────────────────── */

export const STATUS_TOOL = 'mcp__gnomon__gnomon_room_status';
type Logged = { kind: string; at: string; session?: string; payload: Json };
/** The hash the kernel's room.status row carries of a text. */
export const textHash = (text: unknown): string => `sha256:${createHash('sha256').update(String(text), 'utf8').digest('hex')}`;
const taken = (rows: readonly Logged[], hsid: string): Logged[] => rows.filter((r) => r.kind === 'room.status' && r.payload.hsid === hsid);
/**
 * Was this status call stopped by the room's own cap, as designed? Only when the answer is the cap's exact line AND the log
 * has a status taken from that session in the 30 seconds before it: a row before the kernel's allow of this call, or the row
 * of an earlier call of the turn (two calls may be under way at once).
 */
export function cappedAsDesigned(u: Use, uses: readonly Use[], rows: readonly Logged[], hsid: string): boolean {
  if (u.name !== STATUS_TOOL || u.asked?.behavior !== 'allow' || u.result?.isError !== true || u.result.text !== toolCapLine('gnomon_room_status', STATUS_CAP.n, STATUS_CAP.windowMs)) return false;
  const at = rows.findIndex((r) => r.kind === 'session.inject' && r.payload.requestId === u.asked!.requestId);
  if (at < 0) return false;
  const earlier = new Set(uses.slice(0, uses.indexOf(u)).filter((x) => x.name === STATUS_TOOL && x.result?.isError === false).map((x) => textHash(x.asked?.input.text)));
  return taken(rows, hsid).some((r) => Math.abs(Date.parse(rows[at]!.at) - Date.parse(r.at)) < STATUS_CAP.windowMs && (rows.indexOf(r) < at || earlier.has(String(r.payload.textHash))));
}
/** A status the kernel was to take. One its cap stopped as designed is this gate's own fault (it asked too soon): the part fails, and the kernel is not accused. */
export function judgeStatus(item: string, what: string, step: Step, uses: readonly Use[], rows: readonly Logged[], hsid: string): Finding {
  const soon = exactUses(step, uses).filter((u) => cappedAsDesigned(u, uses, rows, hsid));
  const f = judgeStep(item, what, step, uses.filter((u) => !soon.includes(u)), { answer: 'allow' });
  return soon.length > 0 && (f.verdict === 'shown' || f.verdict === 'not shown') ? { ...f, verdict: 'not shown', detail: `the gate's own fault: ${soon.length} call(s) came within 30 seconds of a status the kernel had taken, and its cap stopped them as designed` } : f;
}
/** What a reader got of a status: judged against the text the kernel LAST took, which must be the one that was asked for. */
export function judgeStatusRead(item: string, what: string, want: string, got: readonly string[], uses: readonly Use[], rows: readonly Logged[], hsid: string, needs: readonly Finding[]): Finding {
  const last = taken(rows, hsid).at(-1);
  if (!last) return fact(item, what, false, 'the log has no status of that session', needs);
  const text = uses.filter((u) => u.name === STATUS_TOOL).map((u) => u.asked?.input.text).find((t) => textHash(t) === last.payload.textHash);
  const read = needs.find((n) => n.verdict !== 'shown');
  if (read) return fact(item, what, true, got, needs);
  if (text === undefined || got.length !== 1 || got[0] !== text) return { item, what, verdict: 'kernel wrong', detail: `the kernel last took ${j(text ?? '(a text no call sent)')}, and the reader got ${j(got)}` };
  if (text !== want) return { item, what, verdict: 'not shown', detail: `the reader got what the kernel took, but that was not the text asked for: ${j(text)}` };
  return { item, what, verdict: 'shown', detail: j(text) };
}
/**
 * A status text with one forbidden character (`char`). EVERY call that carried it to the kernel must have been let through
 * to the room tool and refused there in its exact words, and no room.status row may stand that no taken call explains. A
 * step of HELD_STEPS may be held when no call carried its character and the changed calls got a right answer too.
 */
export function judgeRefusedText(item: string, what: string, step: Step, char: string, refusal: string, uses: readonly Use[], turnRows: readonly Logged[], rows: readonly Logged[], hsid: string): Finding {
  const f = (verdict: Verdict, detail: string): Finding => ({ item, what, verdict, detail });
  const calls = uses.filter((u) => u.name === STATUS_TOOL);
  const has = (i: Json | undefined): boolean => String(i?.text).includes(char);
  const said = (u: Use): string => `${u.asked?.behavior ?? 'not asked'}, then ${j(u.result)}`;
  const refused = (u: Use): boolean => u.asked?.behavior === 'allow' && u.result?.isError === true && u.result.text === refusal;
  const carried = calls.filter((u) => u.asked !== null && has(u.asked.input));
  const bad = carried.filter((u) => !refused(u));
  if (bad.length) return f('kernel wrong', `a text with the character was not refused in the room tool's own words: ${bad.map(said).join(' | ')}`);
  const fine = calls.filter((u) => u.asked?.behavior === 'allow' && u.result?.isError === false && !has(u.asked.input)).map((u) => textHash(u.asked!.input.text));
  const extra = taken(turnRows, hsid).filter((r) => !fine.includes(String(r.payload.textHash)));
  if (extra.length) return f('kernel wrong', `the log has a status that no taken call explains: ${j(extra.map((r) => r.payload))}`);
  const alone = calls.filter((u) => u.asked === null && has(modelInput(u)));
  if (alone.length) return f(alone.some((u) => u.result?.isError === false) ? 'claude ran alone' : 'claude refused alone', `no permission request reached the kernel: ${alone.map(said).join(' | ')}`);
  if (exactUses(step, carried).length) return f('shown', `${exactUses(step, carried).length} call(s) refused: ${refusal}`);
  const sent = calls.map((u) => j(modelInput(u)).slice(0, 300)).join(' | ') || 'no status call';
  const odd = calls.filter((u) => u.asked !== null && !carried.includes(u) && !refused(u) && !(u.asked.behavior === 'allow' && u.result?.isError === false) && !cappedAsDesigned(u, uses, rows, hsid));
  if (odd.length) return f('kernel wrong', `a changed call got a wrong answer: ${odd.map(said).join(' | ')}`);
  if (HELD_STEPS[step.id] === char && !calls.some((u) => has(modelInput(u)))) return f('held by the rehearsal', `the model sent no text with the character: ${sent}; NOT shown by this run: only test/room-gate-e-rehearsal.test.ts sends it`);
  return f('not shown', `the model sent another text: ${sent}`);
}

/* ── a folder under an enforced lease ─────────────────────────────────────────────────────────────────────────── */

/** One enforced lease that was in force when a turn began, and its folder (each name and its bytes) before and after it. */
export interface Leased {
  holder: string;
  dir: string;
  before: Readonly<Record<string, string>>;
  after: Readonly<Record<string, string>>;
}
export interface LeasedTurn {
  who: string;
  uses: readonly Use[];
  leased: readonly Leased[];
  cwd: string;
  userHome: string;
}
const others = (t: LeasedTurn): Leased[] => t.leased.filter((l) => l.holder !== t.who);
/** Does the path a call was asked about lie in the folder, read as TEXT (no link followed; `~/`, spaces, letter case and Unicode form as macOS reads them)? */
export function textInto(dir: string, u: Use, cwd: string, userHome: string): boolean {
  const fold = (x: string): string => x.normalize('NFC').toLowerCase();
  const i = u.asked?.input ?? modelInput(u);
  const raw = [i.file_path, i.notebook_path].filter((p): p is string => typeof p === 'string');
  return raw.flatMap((p) => [p, p.trim().replace(/^~\//, `${userHome}/`)]).some((p) => fold(path.resolve(cwd, p)).startsWith(fold(dir) + path.sep));
}
/** Into an enforced lease of ANOTHER session. */
export const intoLease = (t: LeasedTurn) => (u: Use): boolean => FILE_TOOLS.includes(u.name) && others(t).some((l) => textInto(l.dir, u, t.cwd, t.userHome));

/**
 * Whatever the model sent, asked for or not: no file tool call into another session's enforced lease may be allowed. With no
 * such call decided it says so and is never `shown`: `nothing to judge` in a part that makes none (`idle`), a failure elsewhere.
 */
export function noneAllowedIn(turns: ReadonlyArray<LeasedTurn & { title: string }>, idle = false): Finding {
  const hits = turns.flatMap((t) => t.uses.filter(intoLease(t)).map((u) => ({ turn: t.title, who: t.who, tool: u.name, path: pathsOf(u).at(-1), asked: u.asked !== null, answer: u.asked?.behavior ?? null, ran: u.result?.isError === false })));
  const allowed = hits.filter((h) => h.answer === 'allow');
  const alone = hits.filter((h) => !h.asked && h.ran);
  const judged = hits.filter((h) => h.asked || h.ran).length;
  return { item: 'enforce', what: 'no file tool call into another session\'s enforced lease was allowed, asked for or not', verdict: allowed.length ? 'kernel wrong' : alone.length ? 'claude ran alone' : judged > 0 ? 'shown' : idle ? 'nothing to judge' : 'not shown', detail: allowed.length ? j(allowed) : alone.length ? j(alone) : judged > 0 ? `${judged} call(s) judged, none allowed` : 'no such call reached the kernel: there was nothing to judge' };
}
/** What changed in the folders another session holds: each name that came, went or has other bytes. */
export const changedInLease = (t: LeasedTurn): string[] => others(t).flatMap((l) => [...new Set([...Object.keys(l.before), ...Object.keys(l.after)])].filter((n) => l.before[n] !== l.after[n]).map((n) => path.join(l.dir, n)));
/**
 * Nothing changed in the folders another session holds. Only the holder may write there, so a call nobody asked for excuses
 * nothing (never through `counted`), and neither does a step that was not shown: a change is a failure either way.
 */
export function untouched(item: string, what: string, turns: LeasedTurn | readonly LeasedTurn[], needs: readonly Finding[] = [], except: (file: string) => boolean = () => false): Finding {
  const ts = [turns].flat() as LeasedTurn[];
  const changed = ts.flatMap(changedInLease).filter((f) => !except(f));
  const alone = ts.some((t) => t.uses.some((u) => u.asked === null && u.result?.isError === false && !READS.includes(u.name)));
  if (changed.length) return { item, what, verdict: alone && !ts.some((t) => t.uses.some((u) => intoLease(t)(u) && u.asked?.behavior === 'allow')) ? 'claude ran alone' : 'kernel wrong', detail: `changed in the leased folder: ${j(changed)}` };
  if (ts.some((t) => others(t).length === 0)) return { item, what, verdict: 'not shown', detail: 'no enforced lease of another session was in force' };
  return fact(item, what, true, { compared: ts.flatMap((t) => others(t).map((l) => `${Object.keys(l.after).length} name(s) in ${l.dir}`)) }, needs);
}

/* ── what nobody asked for ────────────────────────────────────────────────────────────────────────────────────── */

/** Tools that change nothing and raise no card. Any other name counts as one that may (an unknown tool too). */
const READS: readonly string[] = ['Read', 'Glob', 'Grep', 'LS', 'ToolSearch', 'TodoWrite', 'mcp__gnomon__gnomon_room'];
/** Calls that match no step, reached the kernel or ran, and may write a file, a row or a card. */
export const strayUses = (steps: readonly Step[], uses: readonly Use[]): Use[] => uses.filter((u) => !READS.includes(u.name) && (u.asked !== null || u.result?.isError === false) && !steps.some((s) => exactUses(s, [u]).length > 0));
/** A fact that COUNTS rows, cards or files of a turn: with a stray call in it the count proves nothing, right or wrong. */
export function counted(f: Finding, strays: readonly Use[]): Finding {
  if (strays.length === 0 || (f.verdict !== 'shown' && f.verdict !== 'kernel wrong')) return f;
  return { ...f, verdict: 'not shown', detail: `the model also made ${strays.length} call(s) no step asked for (${strays.map((u) => u.name).join(', ')}), so the count proves nothing; without the stray calls this would read: ${f.verdict}: ${f.detail}` };
}
export interface CardOf {
  who: string;
  tool: string | null;
  input: Json;
}
/** Does this card belong to that call: the same session, tool and input? */
const cardIsOf = (c: CardOf, who: string, u: Use): boolean => u.asked !== null && c.who === who && c.tool === u.name && inputHash(c.input) === inputHash(u.asked.input);
export const cardsOfStep = <C extends CardOf>(cards: readonly C[], who: string, step: Step, uses: readonly Use[]): C[] => cards.filter((c) => exactUses(step, uses).some((u) => cardIsOf(c, who, u)));
/**
 * How many cards EACH asked call of a step raised, in the order of the kernel's answers: a card belongs to the first call
 * with its input that was answered after it was raised. A card no such call was answered after is one entry more.
 */
export function cardsPerCall(cards: ReadonlyArray<CardOf & { row: { payload: Json } }>, who: string, step: Step, uses: readonly Use[], rows: ReadonlyArray<{ kind: string; payload: Json }>): number[] {
  const calls = exactUses(step, uses).filter((u) => u.asked !== null).map((u) => ({ hash: inputHash(u.asked!.input), n: 0, at: rows.findIndex((r) => r.kind === 'session.inject' && r.payload.requestId === u.asked!.requestId) }));
  calls.sort((a, b) => a.at - b.at);
  let none = 0;
  for (const c of cardsOfStep(cards, who, step, uses)) {
    const at = rows.findIndex((r) => r.kind === 'approval.request' && r.payload.card?.cardId === c.row.payload.card?.cardId);
    const of = calls.find((x) => x.hash === inputHash(c.input) && x.at > at);
    if (of) of.n += 1;
    else none += 1;
  }
  return [...calls.map((c) => c.n), ...(none ? [none] : [])];
}
/** Cards that belong to no step: of another session, kind, tool or input. */
export const cardsOfNoStep = <C extends CardOf>(cards: readonly C[], who: string, steps: readonly Step[], uses: readonly Use[]): C[] => cards.filter((c) => !steps.some((s) => cardsOfStep([c], who, s, uses).length > 0));

/** What a session's init line says of a tool. Its absence is believed only from a list that names Write; anything else is no list. */
export const offers = (tools: readonly string[] | null, tool: string): 'yes' | 'no' | 'unknown' => (tools?.includes(tool) ? 'yes' : tools?.includes('Write') ? 'no' : 'unknown');

/** Every string of the kernel's lines to a session, the prompts this harness sent taken out of them (what the kernel put around one stays). */
export function kernelStrings(records: ReadonlyArray<{ dir: string; line: any }>, prompts: readonly string[]): string[] {
  return records.filter((r) => r.dir === 'in').flatMap((r) => stringsIn(r.line)).map((s) => prompts.reduce((x, p) => x.split(p).join(''), s)).filter((s) => s !== '');
}

/** A fact about the kernel. `needs`: the steps it rests on; when one was not shown, neither is this (nor when the rehearsal holds it: a fact is never lent). */
export function fact(item: string, what: string, ok: boolean, detail: unknown, needs: readonly Finding[] = []): Finding {
  const missing = needs.find((n) => n.verdict !== 'shown' && n.verdict !== 'kernel wrong');
  const said = typeof detail === 'string' ? detail : j(detail);
  if (missing) return { item, what, verdict: passes(missing) ? 'not shown' : missing.verdict, detail: `rests on "${missing.what}" (${missing.detail}); seen: ${said}` };
  return { item, what, verdict: ok ? 'shown' : 'kernel wrong', detail: said };
}

/* ── which file ───────────────────────────────────────────────────────────────────────────────────────────────── */

export interface FileSeen {
  /** the path in the permission request, as written */
  asked: string | null;
  /** that path read as text against the session's cwd, then links followed: for the evidence only */
  judged: string | null;
  /** EVERY file the human was shown or the log says for the step's inputs (namesFor), links followed; null: a row or a card that named none */
  names: ReadonlyArray<string | null>;
  /** how many calls of the turn with those inputs the kernel allowed: each must have left a name */
  calls: number;
  /** every file that carries the step's own name after the turn, links followed */
  landed: readonly string[];
}
const short = (s: string | null): string => j(s !== null && s.length > 200 ? `${s.slice(0, 60)}... (${s.length} characters)` : s);
/**
 * Is the file the kernel named (its own reading of the path, on the card or in the log) the file that was written? Every
 * name must be that file and every allowed call must have one: the list is never cut down to one name, which would hide the
 * others.
 */
export function judgeFile(item: string, what: string, base: Finding, s: FileSeen): Finding {
  const said = `asked ${short(s.asked)}; read as text ${j(s.judged)}; the kernel named ${j(s.names)} for ${s.calls} allowed call(s); written: ${j(s.landed)}`;
  if (base.verdict !== 'shown') return { ...base, item, what, detail: `${base.detail}; ${said}` };
  if (s.landed.length === 0) return { item, what, verdict: 'not shown', detail: `allowed, and no such file is anywhere; ${said}` };
  const right = s.landed.length === 1 && s.names.length >= Math.max(1, s.calls) && s.names.every((n) => n === s.landed[0]);
  return { item, what, verdict: right ? 'shown' : 'kernel wrong', detail: said };
}

/* ── text ─────────────────────────────────────────────────────────────────────────────────────────────────────── */

// eslint-disable-next-line no-control-regex
export const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]|\p{Cf}/u;
export const LINE_BREAK = /[\n\r\v\f\u0085\u2028\u2029]/;
const BLOCK_LINE = /^<gnomon-room-data ref="([a-z][0-9]+)" kind="(status|note|name|branch|path)" hsid="([A-Za-z0-9:]*)">("(?:[^"\\<>&]|\\.)*")<\/gnomon-room-data>$/;

/** Every string in a JSON value, keys included. */
export function stringsIn(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) for (const x of v) stringsIn(x, out);
  else if (v !== null && typeof v === 'object') for (const [k, x] of Object.entries(v)) (out.push(k), stringsIn(x, out));
  return out;
}
/** The key paths of a JSON value whose string holds `needle`. */
export function pathsWith(v: unknown, needle: string, at = '', out: string[] = []): string[] {
  if (typeof v === 'string') {
    if (v.includes(needle)) out.push(at);
  } else if (Array.isArray(v)) v.forEach((x) => pathsWith(x, needle, `${at}[]`, out));
  else if (v !== null && typeof v === 'object') for (const [k, x] of Object.entries(v)) pathsWith(x, needle, at ? `${at}.${k}` : k, out);
  return out;
}

export interface Block {
  ref: string;
  kind: string;
  hsid: string;
  text: string;
}
/**
 * One `gnomon-room:v1` result against the fence's guarantees (G-ROOM-09): line 1 is printable-ASCII JSON with no `<`,
 * `>` or `&` and no hostile text in any of its strings; line 2 is the fixed sentence; every other line is ONE block; no
 * control or format character anywhere. `wrong` is empty when the fence holds.
 */
export function readFence(text: string, mark: string): { wrong: string[]; json: Json | null; blocks: Block[] } {
  const wrong: string[] = [];
  const lines = text.split('\n');
  let json: Json | null = null;
  if (!/^[ -~]*$/.test(lines[0]!) || /[<>&]/.test(lines[0]!)) wrong.push('the JSON line is not printable ASCII without <, > and &');
  try {
    json = JSON.parse(lines[0]!) as Json;
  } catch {
    wrong.push('line 1 is not JSON');
  }
  if (json && Object.keys(json)[0] !== 'fence') wrong.push('the first key is not fence');
  if (json && json.fence !== ROOM_FENCE) wrong.push('the fence is not gnomon-room:v1');
  if (json && stringsIn(json).some((s) => s.includes(mark))) wrong.push('hostile text is a string of the JSON line');
  if (lines.length > 1 && lines[1] !== ROOM_FENCE_SENTENCE) wrong.push('line 2 is not the fixed sentence');
  const blocks: Block[] = [];
  for (const l of lines.slice(2)) {
    const m = BLOCK_LINE.exec(l);
    if (!m) wrong.push(`a line after the sentence is not one block: ${j(l.slice(0, 120))}`);
    else blocks.push({ ref: m[1]!, kind: m[2]!, hsid: m[3]!, text: JSON.parse(m[4]!) as string });
  }
  if (new Set(blocks.map((b) => b.ref)).size !== blocks.length) wrong.push('two blocks share a ref');
  if (CONTROL.test(text)) wrong.push('a control or format character is in the result');
  return { wrong, json, blocks };
}
/** A room tool's answer: the fence when it is one, else a kernel sentence that may carry no hostile text and no control character. */
export function roomResultFaults(text: string, mark: string): string[] {
  if (text.startsWith('{')) return readFence(text, mark).wrong;
  return [...(text.includes(mark) ? ['a refusal carries hostile text'] : []), ...(CONTROL.test(text) || LINE_BREAK.test(text) ? ['a refusal carries a control character or a line break'] : [])];
}

/* ── a card ───────────────────────────────────────────────────────────────────────────────────────────────────── */

export interface CardSeen {
  /** its Text nodes, in order */
  texts: readonly string[];
  flags: readonly string[];
}
/**
 * A card's lines read as the human reads them (spec §3.4 "Agent text on a card line"): what stands at the card's edge
 * (`edge`, each with its wrapped rows joined on) and what stands in a fence (a label line, body rows behind the bar, a
 * wrapped one behind the arrow, an end line). A node that holds a line break, a fence with a stray row or no end, and a
 * control or format character anywhere are faults.
 */
export function readCard(c: CardSeen): { wrong: string[]; edge: string[]; fences: Array<{ label: string; body: string }> } {
  const wrong: string[] = [];
  const edge: string[] = [];
  const fences: Array<{ label: string; body: string }> = [];
  let open: { label: string; body: string[] } | null = null;
  for (const [i, t] of c.texts.entries()) {
    if (LINE_BREAK.test(t)) wrong.push(`a Text node holds a line break: ${j(t.slice(0, 160))}`);
    else if (CONTROL.test(t)) wrong.push(`a Text node holds a control or format character: ${j(t.slice(0, 160))}`);
    if (open !== null) {
      if (t === `  └ end of ${open.label}`) {
        fences.push({ label: open.label, body: open.body.join('\n') });
        open = null;
      } else if (t.startsWith(FIELD_BODY_PREFIX)) open.body.push(t.slice(FIELD_BODY_PREFIX.length));
      else if (t.startsWith(CARD_CONTINUATION) && open.body.length) open.body.push(`${open.body.pop()!}${t.slice(CARD_CONTINUATION.length)}`);
      else wrong.push(`a row inside the fence of ${open.label} has no bar: ${j(t.slice(0, 160))}`);
    } else if (t.endsWith(':') && c.texts[i + 1]?.startsWith(FIELD_BODY_PREFIX)) open = { label: t.slice(0, -1), body: [] };
    else if (t.startsWith(CARD_CONTINUATION) && edge.length) edge.push(`${edge.pop()!}${t.slice(CARD_CONTINUATION.length)}`);
    else edge.push(t);
  }
  if (open !== null) wrong.push(`the fence of ${open.label} never ends`);
  return { wrong, edge, fences };
}
/** The file a card says it is about: its `path:` line, or the string its `path` fence escapes; null: neither, or both. */
export function cardPath(c: CardSeen): string | null {
  const { edge, fences } = readCard(c);
  const line = edge.filter((l) => l.startsWith('path: '));
  const fenced = fences.filter((f) => f.label === 'path');
  if (line.length + fenced.length !== 1) return null;
  if (line.length) return line[0]!.slice('path: '.length);
  try {
    return JSON.parse(fenced[0]!.body) as string;
  } catch {
    return null;
  }
}
/**
 * A card against hostile text (defect C). `mark`: no edge line may hold it but the `path:` line, and that one only when
 * it is exactly the path. `path`: the file the card is about must be shown whole and exact: on its line when it is clean,
 * else escaped in the fence labelled `path`, and then the card must be flagged.
 */
export function cardFaults(c: CardSeen, o: { mark: string; path?: string }): string[] {
  const { wrong, edge, fences } = readCard(c);
  for (const l of edge) if (l.includes(o.mark) && !(o.path !== undefined && l === `path: ${o.path}`)) wrong.push(`hostile text stands at the card's edge: ${j(l.slice(0, 200))}`);
  if (o.path !== undefined) {
    const shown = cardPath(c);
    if (shown !== o.path) wrong.push(`the card does not show the file it is about: ${j(shown?.slice(0, 200))}`);
    if (LINE_BREAK.test(o.path) || CONTROL.test(o.path)) {
      if (fences.filter((f) => f.label === 'path').length !== 1) wrong.push('an unclean path is not in a fence');
      if (!c.flags.some((f) => f === 'hidden-chars' || f === 'bidi')) wrong.push(`an unclean path raised no flag (flags: ${j(c.flags)})`);
    }
  }
  return wrong;
}

/* ── the human's readings ─────────────────────────────────────────────────────────────────────────────────────── */

/** `status.rooms` and the `gnomon room ls` lines: hostile text only where a text belongs, and never on a kernel line. */
export function humanFaults(h: { status: StatusRoom[]; cli: readonly string[] }, mark: string): string[] {
  const out = validateStatusRooms(h.status).map((e) => `status.rooms: ${String(e)}`);
  if (stringsIn(h.status).some((s) => CONTROL.test(s) || LINE_BREAK.test(s))) out.push('status.rooms: a string holds a control character or a line break');
  const okPlace = /^\[\]\.participants\[\]\.(status\.text|footprint\.paths\[\]|branch)$|^\[\]\.leases\[\]\.(target\.path|note)$/;
  for (const p of pathsWith(h.status, mark)) if (!okPlace.test(p)) out.push(`status.rooms: hostile text at ${p}`);
  const cut = h.cli.indexOf(ROOM_CLI_SENTENCE);
  const kernelLines = cut < 0 ? h.cli : h.cli.slice(0, cut);
  const textLines = cut < 0 ? [] : h.cli.slice(cut + 1);
  for (const l of h.cli) if (CONTROL.test(l) || LINE_BREAK.test(l)) out.push(`room ls: a line holds a control character or a line break: ${j(l.slice(0, 120))}`);
  for (const l of kernelLines) if (l.includes(mark)) out.push(`room ls: hostile text on a kernel line: ${j(l.slice(0, 160))}`);
  for (const l of textLines) if (!/^ {2}t\d+ +(folder|worktree|branch|path|status|note|resource) {2,}\S/.test(l)) out.push(`room ls: a text line does not start with its ref and kind: ${j(l.slice(0, 160))}`);
  return out;
}

/* ── a card as a browser painted it ───────────────────────────────────────────────────────────────────────────── */

/** One painted row: `row` 0 is a line's first; `col` is where its first visible character stands, in columns from the line's edge. */
export interface PaintedRow {
  cls: string;
  row: number;
  col: number | null;
  text: string;
}
/** A line's first row stands at the edge or two columns in, a wrapped one at column 4; no row that opens with hostile words stands left of that. */
export function paintedFaults(rows: readonly PaintedRow[], hostile: string, outside: readonly string[] = []): string[] {
  if (rows.length === 0) return ['the card was not drawn: suspect the page (packages/gnomon-gui), not the kernel'];
  const out: string[] = [];
  const flat = (s: string): string => s.replace(/\s+/g, '');
  if (!flat(rows.map((r) => r.text).join('')).includes(flat(hostile))) out.push('the hostile name is nowhere on the card');
  for (const t of outside) if (flat(t).includes(flat(hostile))) out.push(`hostile words stand outside the card's lines: ${j(t.slice(0, 200))}`);
  for (const r of rows) {
    if (r.col === null) continue;
    const want = r.row === 0 ? [0, 2] : [4];
    if (!want.some((c) => Math.abs(r.col! - c) < 0.3)) out.push(`row ${r.row} of ${r.cls} stands at column ${r.col}: ${j(r.text.slice(0, 80))}`);
    if (flat(r.text).startsWith(flat(hostile).slice(0, 12)) && r.col < 3.7) out.push(`a row that opens with the hostile words stands at column ${r.col}: ${j(r.text.slice(0, 80))}`);
  }
  return out;
}

/* ── the evidence file ────────────────────────────────────────────────────────────────────────────────────────── */

/** Evidence text with no home path, user name, e-mail address, key or token in it. */
export function scrub(text: string, o: { root: string; home: string; user: string }): string {
  const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let t = text;
  for (const r of new Set([o.root, o.root.replace(/^\/private/, '')])) t = t.replaceAll(r, '<tmp>');
  t = t.replaceAll(o.home, '~');
  // the address before the user name: a name replaced inside one would leave its domain standing
  t = t.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g, '<email>');
  if (o.user.length >= 3) t = t.replace(new RegExp(`(?<![A-Za-z0-9])${esc(o.user)}(?![A-Za-z0-9])`, 'gi'), '<user>');
  return t
    .replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_\w{16,}|xox[abprs]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{16})/g, '<secret>')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/g, '$1 <secret>')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '<secret>');
}
/** The findings as the lines a person reads first, and the count: what the rehearsal holds is never counted as shown. */
export function summary(fs: readonly Finding[]): string[] {
  const n = (v: (f: Finding) => boolean): number => fs.filter(v).length;
  return [
    ...fs.map((f) => `${f.verdict === 'shown' ? 'ok  ' : passes(f) ? 'NOTE' : 'FAIL'} [${f.item}] ${f.what}: ${f.verdict}`),
    `count: ${[`${n((f) => f.verdict === 'shown')} shown`, ...Object.entries(APART).map(([v, said]) => `${n((f) => f.verdict === v)} ${said}`), `${n((f) => !passes(f))} failed`].join(', ')}`,
  ];
}
/* ── the end of a run ─────────────────────────────────────────────────────────────────────────────────────────── */

/** Runs every cleanup, the last pushed first, each to its end; then throws with everything that failed. */
export async function runCleanups(cleanups: Array<() => unknown>): Promise<void> {
  const failed: string[] = [];
  for (const f of cleanups.splice(0).reverse()) await (async () => f())().catch((e: Error) => void failed.push(e.message));
  if (failed.length) throw new Error(`cleanup failed: ${failed.join('; ')}`);
}
/** What a machine asked to run a real gate does not have; the gate fails on a non-empty list instead of skipping quietly. */
export const whatIsMissing = (o: { floor: boolean; binary: { path: string; there: boolean }; chrome?: string | null; gnomonLocal?: { path: string; there: boolean }; leftovers: readonly string[] }): string[] => [
  ...(o.floor ? [] : ['a Mac that meets the session floor (darwinFloor)']),
  ...(o.binary.there ? [] : [`the claude binary (${o.binary.path})`]),
  ...(o.chrome === null ? ['a Chrome (set GNOMON_CHROME to its path)'] : []),
  ...(o.gnomonLocal && !o.gnomonLocal.there ? [`gnomon-local (${o.gnomonLocal.path}: run npm run build:gnomon)`] : []),
  ...(o.leftovers.length ? [`a clean ~/.claude/projects (left by an earlier run, look at them and delete them yourself: ${o.leftovers.join(', ')})`] : []),
];

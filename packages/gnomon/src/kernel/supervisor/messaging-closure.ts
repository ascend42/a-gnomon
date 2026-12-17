/**
 * @symbol #messaging-closure
 *
 * Claude Code's built-in cross-session messaging is closed in every session the kernel spawns (linked sessions arc,
 * phase 0, T-2026-12-15-002; probe p-cross-session, claude 2.1.340). PURE apart from the two callbacks a caller hands
 * in (the broker's `auto` and the log): no filesystem, no network, no process; the same answer on every platform.
 *
 *   policy      `ListAgents` is a bare name in policy.json `permissions.deny` (MESSAGING_DENY_TOOLS, manifest/policy.ts)
 *               and `SendMessage` is in ALWAYS_ASK_TOOLS, so every send reaches the kernel as can_use_tool.
 *   pass rule   messagingDecision(input, seen): a `SendMessage` passes only when its input has exactly the seven probed
 *               keys, `type` is `message`, `recipient_kind` is `agent`, `to` equals `recipient`, `to` is a short plain
 *               id, and `to` is an agent id the kernel itself read from THIS session's own Agent or Task results.
 *               Anything else is denied with MESSAGING_DENY_LINE: no card, no Always.
 *   seen ids    noteAgentResult(state, toolName, result): the `agentId: <id>` lines of a result whose tool_use name is
 *               `Agent` or `Task` (never an error or a rejected call), capped at MESSAGING_AGENT_ID_CAP per session. Past
 *               the cap a new id is not recorded, so its send is denied (fail closed).
 *   request     answerMessagingRequest(...): the supervisor's ONE call in the permission path, after its held denies.
 *               `ListAgents` is always denied. A `SendMessage` is also denied when the session has no kernel-sent turn
 *               outstanding (turnOutstanding: a background Agent's completion is a turn the kernel did not send, and a
 *               send passed inside it would be repeatable by the model). A pass is behind the loop clamp (loopClampAllows('subagent-message'))
 *               and writes approval.auto{modeRef:'subagent-message'} BEFORE the allow (no row ⇒ deny). A refusal by
 *               the rule writes at most one session.anomaly{why:'messaging-refused', toHash, recipientKind} per turn;
 *               the `to` text is never logged, and recipientKind is a closed value, never the input's own text.
 *   detector    ungatedDetectorCovers(tool): the ungated-tool detector's name test. It names `SendMessage` and
 *               `ListAgents` explicitly, so it holds even if `SendMessage` later moves from ask to deny (fallback mode).
 *   init        messagingOpenAtInit(tools): a system.init tool list naming `ListAgents` means the deny did not hold,
 *               and an init with no tool list proves nothing: either way the supervisor writes
 *               session.anomaly{why:'messaging-open'} and stops the session. With { fallback: true } (NOT in force,
 *               no setting reads it) a list naming `SendMessage` is open too.
 *   pin         PINNED_INIT_TOOLS: the built-in tool names a kernel launch lists (probe p-cross-session). At every
 *               init noteInitTools writes one session.anomaly{why:'init-tool-unknown', tool} per built-in name
 *               outside the pin and its reviewed alternates (unknownInitTools; at most INIT_TOOL_ANOMALY_CAP an
 *               init). ANOMALY ONLY, never a stop: a Claude Code upgrade must not halt every session.
 *
 * CONTRACTS. session.anomaly is a closed kind checked at append. gnomon-contracts lists the three reasons and their
 * fields (8.3:linked-sessions: toHash is `sha256:<64 hex>`, recipientKind is agent | name | other, tool is a plain name
 * of 1..64 characters; each field is required for its reason and refused for every other). writeMessagingAnomaly still
 * asks the contract's own validator first and writes nothing it does not admit, so a row is never refused at append.
 * The deny, the stop and the approval.auto row (modeRef is an open string) do not depend on it.
 *
 * NOT A PROOF (Aegis slice 2 review, required fix 3). The seen set is MODEL-WRITABLE: the session's model can have a
 * foreground subagent print a line shaped like `agentId: <a peer's name>`, and a peer name fits the id pattern. So the
 * set is no independent control, and `recipient_kind` is the SOLE gate. It is trusted as written by Claude Code, not by
 * the model; slice 3's forged-recipient_kind probe must show that before this merges, else fallback mode applies
 * (SendMessage moves to MESSAGING_DENY_TOOLS and subagent messaging is lost).
 */
import { createHash } from 'node:crypto';
import { validateKindPayload } from '@a-company/gnomon-contracts';
import { ALWAYS_ASK_TOOLS, MESSAGING_DENY_TOOLS } from '../manifest/policy.js';
import { loopClampAllows } from './loop-clamp.js';

export const SEND_MESSAGE_TOOL = 'SendMessage';
export const LIST_AGENTS_TOOL = 'ListAgents';

/** The one line every refused send (and every ListAgents request) is answered with. */
export const MESSAGING_DENY_LINE = 'Messages to other sessions are off in Gnomon. To message a subagent you started, use its agentId. To see other sessions, call gnomon_room.';
/** A pass with no approval surface to write its row (the wording the kernel-verb pass uses). */
export const MESSAGING_NO_SURFACE_LINE = 'Denied: no approval surface could take this request.';
/** approval.auto{modeRef} of a passed subagent message; also the name the loop clamp is asked. */
export const MESSAGING_MODE_REF = 'subagent-message';
/** session.inject{why} of every answer this module decides, and the anomaly reason of a refused send. */
export const MESSAGING_REFUSED_WHY = 'messaging-refused';
/** The anomaly reason, and the stop reason, of an init that lists ListAgents. */
export const MESSAGING_OPEN_WHY = 'messaging-open';

/** The anomaly reason of a built-in tool name outside the pin (never a stop reason). */
export const INIT_TOOL_UNKNOWN_WHY = 'init-tool-unknown';

/**
 * THE PIN (G-MSG-01, spec-linked-sessions §3 rule 6): the built-in tool names a kernel-style launch lists at
 * system.init, sorted. Source: probe p-cross-session, `evidence.answers.kernelLaunchInitTools` in
 * probes/results/p-cross-session.darwin.json (claude 2.1.340, darwin arm64; the kernel's own argv and generated policy,
 * inside the session profile). RE-RUN p-cross-session AT EVERY CLAUDE REPIN and copy the list here;
 * test/messaging-closure.test.ts fails while the two differ. `mcp__*` names are never part of it (they vary a session).
 */
export const PINNED_INIT_TOOLS: readonly string[] = Object.freeze([
  'AskUserQuestion',
  'Bash',
  'CronCreate',
  'CronDelete',
  'CronList',
  'Edit',
  'EnterPlanMode',
  'EnterWorktree',
  'ExitPlanMode',
  'ExitWorktree',
  'Monitor',
  'NotebookEdit',
  'Read',
  'RemoteTrigger',
  'ReportFindings',
  'ScheduleWakeup',
  'SendMessage',
  'Skill',
  'Task',
  'TaskStop',
  'ToolSearch',
  'WebFetch',
  'WebSearch',
  'Workflow',
  'Write',
]);
/**
 * Built-in names OUTSIDE the probed list that are still not unknown. The kernel pins a Claude binary by sha256, not by
 * version: any Claude Code from CLAUDE_MIN_VERSION (2.1.288) up can be the pinned one, and win32 lists `PowerShell`
 * with no `Bash` (manifest/policy.ts W5). The pin was measured on ONE version and ONE platform, so the names below are
 * tolerated on every platform and version. Each is a name the kernel ALREADY handles by name (so it was reviewed when
 * that handling was written); none was measured as an init entry by p-cross-session. Never a messaging tool.
 *   PowerShell, MultiEdit            ALWAYS_ASK_TOOLS (manifest/policy.ts)
 *   Agent                            AGENT_RESULT_TOOLS (the other name of Task)
 *   Glob, Grep                       first-party-reads.ts
 *   TodoWrite, TaskCreate, TaskUpdate, TaskList   reset-checkpoint.ts, probe p-tasks-writes (2.1.333)
 */
export const INIT_TOOL_ALTERNATES: readonly string[] = Object.freeze(['Agent', 'Glob', 'Grep', 'MultiEdit', 'PowerShell', 'TaskCreate', 'TaskList', 'TaskUpdate', 'TodoWrite']);
/** The shape of session.anomaly{init-tool-unknown}'s `tool` (the contract's INIT_TOOL_NAME_PATTERN): at most 64 chars. */
export const INIT_TOOL_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
/** What an init entry that does not fit INIT_TOOL_NAME_PATTERN is reported as (its own text never reaches a row). */
export const INIT_TOOL_MALFORMED = 'malformed_name';
/** The most init-tool-unknown rows one init writes. */
export const INIT_TOOL_ANOMALY_CAP = 8;
/** A per-session tool (an MCP server's): never part of the pin. */
const MCP_TOOL_PREFIX = 'mcp__';

/** The seven input keys probe p-cross-session measured on a SendMessage can_use_tool request, sorted. */
export const SEND_MESSAGE_KEYS: readonly string[] = Object.freeze(['content', 'message', 'recipient', 'recipient_kind', 'summary', 'to', 'type']);
/** An agent id: short, plain, no spaces (so a `<id> [ref]` suffix or a path never matches). */
export const AGENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
/** The most agent ids one session's set holds. */
export const MESSAGING_AGENT_ID_CAP = 256;
/** The most `agentId:` lines read from one result. */
export const MESSAGING_IDS_PER_RESULT = 4;
/** The tool_use names whose results name a subagent this session started. */
export const AGENT_RESULT_TOOLS: readonly string[] = Object.freeze(['Agent', 'Task']);

/** One `agentId: <id>` line: anchored at both ends, the id then nothing or a space and a bracketed note. */
const AGENT_ID_LINE = /^agentId: ([A-Za-z0-9_-]{1,64})(?: \(.*)?$/;

export type MessagingRecipientKind = 'agent' | 'name' | 'other';
export type MessagingDecision = { pass: true; to: string } | { pass: false; line: string };

/** Per-session state: the agent ids the kernel read, and the turn that last wrote a refusal anomaly. */
export interface MessagingState {
  seen: Set<string>;
  anomalyTurn: number | null;
}

export function newMessagingState(): MessagingState {
  return { seen: new Set(), anomalyTurn: null };
}

export function isMessagingTool(tool: string): boolean {
  return tool === SEND_MESSAGE_TOOL || tool === LIST_AGENTS_TOOL;
}

/** The ungated-tool detector's name test: every always-asked tool, and the two messaging tools by name. */
export function ungatedDetectorCovers(tool: string): boolean {
  return (ALWAYS_ASK_TOOLS as readonly string[]).includes(tool) || tool === SEND_MESSAGE_TOOL || tool === LIST_AGENTS_TOOL || (MESSAGING_DENY_TOOLS as readonly string[]).includes(tool);
}

/**
 * Does a system.init show the messaging deny did not hold, or fail to show that it did? A tool list naming
 * `ListAgents` says it did not hold. An init with NO tool list (absent, or not an array) proves nothing, so it fails
 * closed too (Aegis slice 2 review, required fix 2): a real Claude Code init always carries `tools`.
 */
export function messagingOpenAtInit(tools: unknown, opts: { fallback?: boolean } = {}): boolean {
  // FALLBACK MODE (spec §3 "Fallback mode"; not in force: the probe showed the model cannot write recipient_kind):
  // SendMessage is in permissions.deny then, so an init that still lists it means that deny did not hold
  return !Array.isArray(tools) || tools.includes(LIST_AGENTS_TOOL) || (opts.fallback === true && tools.includes(SEND_MESSAGE_TOOL));
}

/**
 * The built-in names in one init tool list that are outside the pin and its alternates: each once, in list order, at
 * most INIT_TOOL_ANOMALY_CAP. `mcp__*` names are skipped. An entry that is not a plain tool name (not text, too long,
 * other characters) counts once as INIT_TOOL_MALFORMED. Not a list ⇒ none (messagingOpenAtInit stops that session).
 */
export function unknownInitTools(tools: unknown): string[] {
  if (!Array.isArray(tools)) return [];
  const out: string[] = [];
  for (const t of tools as unknown[]) {
    if (out.length >= INIT_TOOL_ANOMALY_CAP) break;
    if (typeof t === 'string' && t.startsWith(MCP_TOOL_PREFIX)) continue;
    const name = typeof t === 'string' && INIT_TOOL_NAME_PATTERN.test(t) ? t : INIT_TOOL_MALFORMED;
    if (name !== INIT_TOOL_MALFORMED && (PINNED_INIT_TOOLS.includes(name) || INIT_TOOL_ALTERNATES.includes(name))) continue;
    // a denied messaging tool in the list is messagingOpenAtInit's finding (one messaging-open row and a stop), not an unknown
    if ((MESSAGING_DENY_TOOLS as readonly string[]).includes(name)) continue;
    if (!out.includes(name)) out.push(name);
  }
  return out;
}

/** The agent ids one result text names: whole lines only (CRLF-safe), at most MESSAGING_IDS_PER_RESULT. */
export function agentIdsOf(text: unknown): string[] {
  if (typeof text !== 'string' || text.length === 0) return [];
  const out: string[] = [];
  for (const raw of text.split('\n')) {
    const m = AGENT_ID_LINE.exec(raw.endsWith('\r') ? raw.slice(0, -1) : raw);
    if (!m) continue;
    if (!out.includes(m[1]!)) out.push(m[1]!);
    if (out.length >= MESSAGING_IDS_PER_RESULT) break;
  }
  return out;
}

/**
 * The supervisor's ONE call per tool result: records the agent ids of an Agent or Task result. A result of any other
 * tool, an error result and a rejected call record nothing. Returns how many ids were added.
 */
export function noteAgentResult(state: MessagingState, toolName: string | undefined, result: { isError: boolean; decision: string | null; text?: string }): number {
  if (toolName === undefined || !AGENT_RESULT_TOOLS.includes(toolName) || result.isError || result.decision === 'reject') return 0;
  let added = 0;
  for (const id of agentIdsOf(result.text)) {
    if (state.seen.has(id) || state.seen.size >= MESSAGING_AGENT_ID_CAP) continue;
    state.seen.add(id);
    added++;
  }
  return added;
}

/** The pass rule for one SendMessage input (G-MSG-02). */
export function messagingDecision(input: unknown, seen: ReadonlySet<string>): MessagingDecision {
  const deny: MessagingDecision = { pass: false, line: MESSAGING_DENY_LINE };
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return deny;
  const o = input as Record<string, unknown>;
  const keys = Object.keys(o).sort();
  if (keys.length !== SEND_MESSAGE_KEYS.length || keys.some((k, i) => k !== SEND_MESSAGE_KEYS[i])) return deny;
  if (o.type !== 'message' || o.recipient_kind !== 'agent') return deny;
  const to = o.to;
  if (typeof to !== 'string' || to !== o.recipient || !AGENT_ID_PATTERN.test(to) || !seen.has(to)) return deny;
  return { pass: true, to };
}

/** recipient_kind as a CLOSED value (the input's own text never reaches a row). */
export function recipientKindOf(input: unknown): MessagingRecipientKind {
  const k = input !== null && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>).recipient_kind : undefined;
  return k === 'agent' ? 'agent' : k === 'name' ? 'name' : 'other';
}

/**
 * The tagged sha256 (`sha256:<64 hex>`, the contract's shape) of the `to` text, of '' when it is not text. The contract
 * requires toHash on every messaging-refused row, so a request with no `to` (every ListAgents request, whose input
 * names no recipient) carries this constant hash of '' rather than no field.
 */
export function toHashOf(input: unknown): string {
  const to = input !== null && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>).to : undefined;
  return `sha256:${createHash('sha256').update(typeof to === 'string' ? to : '', 'utf8').digest('hex')}`;
}

export type MessagingAnomaly = { why: typeof MESSAGING_OPEN_WHY } | { why: typeof MESSAGING_REFUSED_WHY; input: unknown } | { why: typeof INIT_TOOL_UNKNOWN_WHY; tool: string };

/** The session.anomaly payload (the 8.3:linked-sessions contract): never the `to` text, never any other input text. */
export function messagingAnomalyPayload(hsid: string, a: MessagingAnomaly): Record<string, unknown> {
  if (a.why === MESSAGING_OPEN_WHY) return { hsid, why: MESSAGING_OPEN_WHY };
  if (a.why === INIT_TOOL_UNKNOWN_WHY) return { hsid, why: INIT_TOOL_UNKNOWN_WHY, tool: INIT_TOOL_NAME_PATTERN.test(a.tool) ? a.tool : INIT_TOOL_MALFORMED };
  return { hsid, why: MESSAGING_REFUSED_WHY, toHash: toHashOf(a.input), recipientKind: recipientKindOf(a.input) };
}

type Log = (kind: string, payload: Record<string, unknown>, ids: { session: string }) => Promise<unknown>;

/**
 * The ONE place a messaging anomaly row is written. It writes only a payload the contract admits (see CONTRACTS
 * above), and never throws. Returns whether a row was written.
 */
export async function writeMessagingAnomaly(log: Log, hsid: string, a: MessagingAnomaly, admits: (payload: Record<string, unknown>) => boolean = contractAdmits): Promise<boolean> {
  const payload = messagingAnomalyPayload(hsid, a);
  if (!admits(payload)) return false;
  try {
    await log('session.anomaly', payload, { session: hsid });
    return true;
  } catch {
    return false;
  }
}

/**
 * The supervisor's ONE call per system.init for the pin: one session.anomaly{why:'init-tool-unknown', tool} per name
 * unknownInitTools reports. It never stops the session and never throws. Returns how many rows were written (none
 * when the contract check refuses a payload, see CONTRACTS above).
 */
export async function noteInitTools(log: Log, hsid: string, tools: unknown, admits?: (payload: Record<string, unknown>) => boolean): Promise<number> {
  let written = 0;
  for (const tool of unknownInitTools(tools)) if (await writeMessagingAnomaly(log, hsid, { why: INIT_TOOL_UNKNOWN_WHY, tool }, admits)) written++;
  return written;
}

function contractAdmits(payload: Record<string, unknown>): boolean {
  try {
    return validateKindPayload('session.anomaly', payload).length === 0;
  } catch {
    return false;
  }
}

export interface MessagingRequest {
  hsid: string;
  toolName: string;
  input: unknown;
  inputHash: string;
  /** the session's turn counter (one refusal anomaly per value) */
  turn: number;
  /**
   * Does the session have a kernel-sent turn outstanding right now (the supervisor's turn permits)? A SendMessage
   * outside one is denied: a background Agent's completion gives Claude Code a turn the kernel did not send, and a
   * passed send inside it would let the model keep such turns going with no human turn behind them.
   */
  turnOutstanding: boolean;
  state: MessagingState;
  /** the session's loop origin, when it is a loop session (^loop-origin-clamp) */
  loop: { trustCard?: string } | null;
  /** the broker's approval.auto writer; null when there is no approval surface */
  auto: ((row: { hsid: string; tool: string; inputHash: string; modeRef: string }) => Promise<void>) | null;
  log: Log;
  /** test seam: the contract check writeMessagingAnomaly asks */
  admits?: (payload: Record<string, unknown>) => boolean;
}

export type MessagingAnswer = { answer: 'allow'; why: typeof MESSAGING_MODE_REF } | { answer: 'deny'; why: typeof MESSAGING_REFUSED_WHY; line: string };

/**
 * The supervisor's ONE call for a SendMessage or ListAgents can_use_tool request, after its held denies. The caller
 * writes the allow or the deny line; it raises no card and offers no Always.
 */
export async function answerMessagingRequest(r: MessagingRequest): Promise<MessagingAnswer> {
  // the turn rule: a subagent is messaged only inside a turn the human (or the kernel on the human's behalf) started
  const d: MessagingDecision = r.toolName === SEND_MESSAGE_TOOL && r.turnOutstanding ? messagingDecision(r.input, r.state.seen) : { pass: false, line: MESSAGING_DENY_LINE };
  if (!d.pass) {
    if (r.state.anomalyTurn !== r.turn) {
      r.state.anomalyTurn = r.turn;
      await writeMessagingAnomaly(r.log, r.hsid, { why: MESSAGING_REFUSED_WHY, input: r.input }, r.admits);
    }
    return { answer: 'deny', why: MESSAGING_REFUSED_WHY, line: d.line };
  }
  // ^loop-origin-clamp: a loop session's pass is asked like every other auto-pass (default deny)
  if (r.loop !== null && !loopClampAllows(MESSAGING_MODE_REF, r.loop.trustCard)) return { answer: 'deny', why: MESSAGING_REFUSED_WHY, line: MESSAGING_DENY_LINE };
  if (r.auto === null) return { answer: 'deny', why: MESSAGING_REFUSED_WHY, line: MESSAGING_NO_SURFACE_LINE };
  try {
    await r.auto({ hsid: r.hsid, tool: r.toolName, inputHash: r.inputHash, modeRef: MESSAGING_MODE_REF }); // log before effect
  } catch {
    return { answer: 'deny', why: MESSAGING_REFUSED_WHY, line: MESSAGING_NO_SURFACE_LINE };
  }
  return { answer: 'allow', why: MESSAGING_MODE_REF };
}

/**
 * @symbol #session-taint
 * @symbol ^session-taint-clamp
 * #session-taint (8.2.4, T-2026-11-29-011, TD-2026-11-30-560 F5-F7): a session that took in outside text is TAINTED for
 * the rest of its life. The kernel observes it in the supervisor's stream-json reader (never hooks: they are
 * repo-configurable and can be missing) and in its own send paths.
 *
 * Causes (contracts TAINT_CAUSES):
 *   web-fetch / web-search   a WebFetch or WebSearch tool_result, a subagent's included (probe p-taint-stream: the
 *                            subagent's results carry tool_use_id), unless Claude reports the call rejected. An error
 *                            result counts: its body can carry page text. F5: only these two tools (MCP web tools are a
 *                            residual).
 *   loop-origin              a session a loop opened
 *   peer-handoff             text from a peer. No path sets it today: send() refuses a peer (T-2026-12-23-022)
 *   inherited                a resume of a conversation uuid that already has a session.tainted row
 *   local-tool-result / skill-template   the local lane's existing injection pause (local-session.ts)
 *
 * Rules: the in-memory flag is set FIRST and synchronously, then the row is awaited (a failed row keeps the flag); one
 * row per cause per session, at its first occurrence; no clear (F7); taint never ends the cached unlock (Aegis §7).
 * A row carries the tool name and tool_use id only, never page text.
 *
 * What taint changes (^session-taint-clamp): the first-party Paradigm MCP read and outside-read passes are skipped, every
 * Always offer is fresh (alwaysFresh, so no click and no standing grant), and verbSession.tainted is set. Read-only Bash,
 * one-off cards, auto-edits and learned-rule matches are unchanged (F6).
 */
import { taintConsequence, type RunMode, type TaintCause } from '@a-company/gnomon-contracts';
import { isCleanCardText, isPlainCardText } from '../broker/card-text.js';
import type { KernelLog } from '../log/kernel-log.js';
import { wrappedBlock } from '../manifest/install.js';

/** F5: the built-in tools whose results taint a Claude Code session. */
export const TAINT_TOOLS = Object.freeze(['WebFetch', 'WebSearch'] as const);

/** The taint cause a tool_result of `toolName` brings, or null (the name is matched exactly, never by prefix). */
export function taintCauseOf(toolName: string | null | undefined): Extract<TaintCause, 'web-fetch' | 'web-search'> | null {
  if (toolName === 'WebFetch') return 'web-fetch';
  if (toolName === 'WebSearch') return 'web-search';
  return null;
}

/** Does a tool_result with Claude's own permission decision taint? A rejected call carries no content. */
export function resultTaints(toolName: string | null | undefined, decision: string | null): boolean {
  return taintCauseOf(toolName) !== null && decision !== 'reject';
}

/** The session's taint: the FIRST cause and when it was set (ISO). Null: clean. */
export interface SessionTaint {
  cause: TaintCause;
  at: string;
}

export interface TaintHolder {
  taint: SessionTaint | null;
  /** the causes that already have a session.tainted row (one row per cause per session) */
  taintRows?: Set<TaintCause>;
}

/**
 * Taint `h` NOW (synchronously). The first cause is kept as the session's taint; a later cause never replaces it.
 * Returns true when this cause has no row yet (the caller writes exactly one), false otherwise.
 */
export function markTaint(h: TaintHolder, cause: TaintCause, at: string = new Date().toISOString()): boolean {
  if (h.taint === null) h.taint = { cause, at };
  const rows = (h.taintRows ??= new Set());
  if (rows.has(cause)) return false;
  rows.add(cause);
  return true;
}

/**
 * Inheritance (cause `inherited`): the conversation uuids that already carry a session.tainted row. A forged row could
 * only taint more, never less, so the fold reads every full view.
 */
export function taintedUuidsOf(log: Pick<KernelLog, 'read'>): Set<string> {
  const out = new Set<string>();
  for (const v of log.read({ reader: { class: 'human' }, kinds: ['session.tainted'] })) {
    if (v.view !== 'full') continue;
    const p = v.event.payload;
    if (p !== null && typeof p === 'object' && typeof (p as { uuid?: unknown }).uuid === 'string') out.add((p as { uuid: string }).uuid);
  }
  return out;
}

/* ── Luna 8.2.4 wording (#session-taint card line, 1b) ─────────────────────────────────────────────────────────── */

/** The kernel's local `HH:MM` of an ISO instant (the GUI shows the same local clock), or null when unreadable. */
export function localHmOf(iso: string): string | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * The latest source a card line names (Aegis requirement 2). A SessionTaint alone names only its cause; #intake's
 * latestView adds the source (host, server, net class, plugin and skill, peer), the subagent, the intake count and the
 * first intake's time (Luna A6).
 */
export interface TaintLineSource extends SessionTaint {
  host?: string;
  server?: string;
  /** bash-network: the net class (contracts NET_CLASSES) */
  netClass?: string;
  /** plugin-skill: the plugin and its skill */
  plugin?: string;
  skill?: string;
  /** peer-handoff: who sent it */
  from?: string;
  /** inherited-file (Luna D9 §9, A4): the file's path, or the Paradigm entry's id, and how it was read */
  path?: string;
  id?: string;
  via?: string;
  subagentType?: string;
  count?: number;
  /** the first intake's time (the N-form says "since" it) */
  firstAt?: string;
}

/**
 * Every name in these sentences (a host, a server, a file's path …) shares a line with the kernel's words, and the taint
 * line is ONE line: a name that is not clean single-line text (#card-text) is left out and the words for "no name" stand.
 */
const named = (t: string | undefined): string | null => (t && isCleanCardText(t) ? t : null);
/** Luna §0: a host the contract reserves for "no host" reads as none. */
const realHost = (h: string | undefined): string | null => (h !== 'unknown.invalid' ? named(h) : null);

/**
 * Luna §0 (the one source table, shared with the GUI's TAINT_CAUSE_WORDS): the PHRASE for what came in, used in the
 * cause sentence, the card line's "most recently" clause, the up-front line and the outside-text card. Null for the
 * causes that keep a whole sentence (peer-handoff, loop-origin, inherited).
 */
export function intakePhrase(t: TaintLineSource): string | null {
  const host = realHost(t.host);
  const from = host ? ` from ${host}` : '';
  switch (t.cause) {
    case 'web-fetch': return `a web page${from}`;
    case 'web-search': return 'web search results';
    case 'bash-network':
      switch (t.netClass) {
        case 'gh-read': return 'text from GitHub through gh';
        case 'http-client': return `a download${from}`;
        case 'git-remote': return `a repo fetched${from}`;
        case 'pkg-registry': return `package details${from}`;
        default: return `a download${from}`;
      }
    case 'mcp-outside': return named(t.server) ? `output from the ${t.server} MCP server` : 'output from an MCP server';
    case 'plugin-skill': return named(t.skill) && named(t.plugin) ? `the ${t.skill} skill from the ${t.plugin} plugin` : 'a skill from a plugin';
    case 'inherited-file':
      if (named(t.id)) return `an entry written after outside text (${t.id})`;
      return named(t.path) ? `a file written after outside text (${t.path})` : t.path ? `a file written after outside text (its name holds ${isPlainCardText(t.path) ? 'repeated or unusual spaces' : 'control or hidden characters'})` : 'a file written after outside text';
    case 'local-tool-result': return "a tool's output";
    case 'skill-template': return "a skill's text";
    case 'peer-handoff':
    case 'loop-origin':
    case 'inherited':
      return null;
    default: return 'outside text';
  }
}

/** The sentences Luna §0 keeps whole (no phrase): peer, loop, inherited. */
function keptSentence(t: TaintLineSource): string | null {
  if (t.cause === 'loop-origin') return 'A loop started this session';
  if (t.cause === 'inherited') return 'This session continues one that read outside text';
  if (t.cause === 'peer-handoff') return `This session took a message from ${named(t.from) ?? 'another agent'}`;
  // Luna D9 §9: a marked file in the starting context (via context) was never read by a tool
  if (t.cause === 'inherited-file' && t.via === 'context') return `This session started with ${intakePhrase(t) ?? 'a file written after outside text'}`;
  return null;
}

/**
 * Luna §0 / §2 k-line / §4c one-intake rows: the cause sentence of ONE intake, no full stop:
 * `This session read <phrase> at <hh:mm>`, or `This session's <type> subagent read <phrase> at <hh:mm>`.
 */
export function taintCauseSentence(t: TaintLineSource): string {
  const kept = keptSentence(t);
  if (kept) return kept;
  const at = localHmOf(t.at);
  const when = at ? ` at ${at}` : '';
  const who = named(t.subagentType) ? `This session's ${t.subagentType} subagent` : 'This session';
  return `${who} read ${intakePhrase(t) ?? 'outside text'}${when}`;
}

/**
 * Luna §4c: the card line's lead for the LATEST source. One intake (or a kept sentence): the cause sentence. N intakes:
 * `This session has read outside text N times since <first hh:mm>, most recently <phrase> at <hh:mm>[ through its <type>
 * subagent]`.
 */
export function taintLineLead(t: TaintLineSource): string {
  const kept = keptSentence(t);
  if (kept || t.count === undefined || t.count <= 1) return taintCauseSentence(t);
  const first = localHmOf(t.firstAt ?? t.at);
  const at = localHmOf(t.at);
  const since = first ? ` since ${first}` : '';
  const when = at ? ` at ${at}` : '';
  const via = named(t.subagentType) ? ` through its ${t.subagentType} subagent` : '';
  return `This session has read outside text ${t.count} times${since}, most recently ${intakePhrase(t) ?? 'outside text'}${when}${via}`;
}

/** What taint changed on one card (Luna 1b). */
export type TaintCardChange = 'always' | 'read' | 'check' | 'tool' | 'edit';
// 'edit' (Aegis 3g; Luna directions, steering-file writes): the clause names the file and why it asks, so it goes last
const CHANGE_WORDS: Readonly<Record<Exclude<TaintCardChange, 'edit'>, string>> = Object.freeze({ read: 'this read asks first', check: 'this check asks first', tool: 'this tool asks first', always: 'Always takes Touch ID or your password' });

/** Aegis 3g: the steering edit's clause (`this edit asks first: <file> is read by later sessions in this repo`). */
export function steeringEditWords(file: string | null | undefined): string {
  return named(file ?? undefined) ? `this edit asks first: ${file} is read by later sessions in this repo` : 'this edit asks first: the file is read by later sessions in this repo';
}

/**
 * The kernel's taint line (Luna §4c). Aegis requirement 2 (8.2.4 taint arc): EVERY card in a tainted session carries
 * it, naming the latest source: `<lead>.` on a card taint did not change, and `<lead>, so <what changed>.` (8.2.4's
 * words and order, joined by " and "; the steering edit's clause, which names its file, last) on one it did. Null only
 * for a clean session.
 */
export function taintCardLine(t: TaintLineSource | null, changes: readonly TaintCardChange[], opts: { editFile?: string | null } = {}): string | null {
  if (!t) return null;
  const lead = taintLineLead(t);
  if (!changes.length) return `${lead}.`;
  const order: Array<Exclude<TaintCardChange, 'edit'>> = ['read', 'check', 'tool', 'always'];
  const words = order.filter((c) => changes.includes(c)).map((c) => CHANGE_WORDS[c]);
  if (changes.includes('edit')) words.push(steeringEditWords(opts.editFile));
  return `${lead}, so ${words.join(' and ')}.`;
}

/**
 * Luna 8.2.5 S6: the stricter rules outside text brings, worded for the run mode, is the ONE shared function in
 * gnomon-contracts (taintConsequence(mode): manual S6a, ask/auto-edits S6b, auto-work and paused auto-work S6c), so the
 * kernel's card body and up-front line and the GUI's key, chip, sheet and transcript note cannot drift. Re-exported here
 * for the kernel's callers. The kernel passes the mode NOW (#modeTransition); the GUI's first-intake transcript note keeps
 * the mode the outside text came in under (a record).
 */
export { taintConsequence };

/**
 * Luna §1: the up-front line on an intake card (the session is attended, not a loop, has no outside text yet and no
 * choice was made). MCP adds why its output counts. Allow on the card is Continue; the line never says so.
 */
export function upfrontIntakeLine(t: TaintLineSource, mode: RunMode): string {
  const lead = `Allowing this brings ${intakePhrase(t) ?? 'outside text'} into this session.`;
  const why = t.cause === 'mcp-outside' && named(t.server) ? ` ${t.server} isn't marked as only reading your machine, so its output counts as outside text.` : '';
  return `${lead}${why} After that, for the rest of the session, ${taintConsequence(mode)}.`;
}

/** The card's display block with one kernel line about the session as the node right after its title (Luna 1b: under the title). */
export function withTaintLine<B extends Record<string, unknown>>(block: B, line: string | TaintNode): B {
  const kids = Array.isArray(block.children) ? (block.children as unknown[]) : [];
  return { ...block, children: [...kids.slice(0, 1), typeof line === 'string' ? { type: 'Text', text: line } : line, ...kids.slice(1)] };
}

/**
 * The taint line's own node. `taint` is what tells it from any other line (never its words: it can hold a file's name):
 * 'always' when the line says an Always takes presence, else 'line'.
 */
export type TaintNode = { type: 'Text'; text: string; taint: 'line' | 'always' };
export function taintNode(line: string, changes: readonly TaintCardChange[]): TaintNode {
  return { type: 'Text', text: line, taint: changes.includes('always') ? 'always' : 'line' };
}
/** A wrapped card block whose taint line, the last logical line that is it, is its own marked node. */
export function blockWithTaint(lines: readonly string[], line: string | null, changes: readonly TaintCardChange[]): Record<string, unknown> {
  const at = line === null ? -1 : lines.lastIndexOf(line);
  if (at < 0) return wrappedBlock(lines).block;
  const kids = (part: readonly string[]): unknown[] => (part.length ? (wrappedBlock(part).block.children as unknown[]) : []);
  return { ...wrappedBlock([]).block, children: [...kids(lines.slice(0, at)), taintNode(line!, changes), ...kids(lines.slice(at + 1))] };
}

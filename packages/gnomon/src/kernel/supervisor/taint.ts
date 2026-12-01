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
 *   peer-handoff             a send from a peer principal (no such path exists yet; the seam is in send())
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
import type { TaintCause } from '@a-company/gnomon-contracts';
import type { KernelLog } from '../log/kernel-log.js';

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
 * latestView adds the host or server, the subagent and the intake count.
 */
export interface TaintLineSource extends SessionTaint {
  host?: string;
  server?: string;
  subagentType?: string;
  count?: number;
}

/** Luna 1 (the one cause table, shared with the GUI chip, note and sheet row): the cause sentence, no full stop. */
export function taintCauseSentence(t: TaintLineSource): string {
  const at = localHmOf(t.at);
  const when = at ? ` at ${at}` : '';
  const from = t.host ? ` from ${t.host}` : '';
  const where = t.subagentType ? ` in subagent ${t.subagentType}` : '';
  const of = t.count !== undefined && t.count > 1 ? `, the latest of ${t.count}` : '';
  const tail = `${when}${where}${of}`;
  switch (t.cause) {
    case 'web-fetch': return `This session read a web page${from}${tail}`;
    case 'web-search': return `This session read web search results${tail}`;
    case 'peer-handoff': return `This session took a message from another agent${tail}`;
    case 'loop-origin': return 'A loop started this session';
    case 'inherited': return 'This session continues one that read outside text';
    case 'local-tool-result': return `This session read a tool's output${tail}`;
    case 'skill-template': return `This session read a skill's text${tail}`;
    case 'bash-network': return `This session read a command's network output${from}${tail}`;
    case 'mcp-outside': return `This session read ${t.server ? `the ${t.server} server's` : "an MCP server's"} output${tail}`;
    case 'plugin-skill': return `This session read a plugin skill's text${tail}`;
    default: return `This session read outside text${tail}`;
  }
}

/** What taint changed on one card (Luna 1b). */
export type TaintCardChange = 'always' | 'read' | 'check' | 'tool' | 'edit';
// 'edit' (Aegis 3g): a steering file auto-edits would have passed. Words pending Luna's review.
const CHANGE_WORDS: Readonly<Record<TaintCardChange, string>> = Object.freeze({ edit: 'this edit asks first', read: 'this read asks first', check: 'this check asks first', tool: 'this tool asks first', always: 'Always takes Touch ID or your password' });

/**
 * The kernel's taint line. Aegis requirement 2 (8.2.4 taint arc): EVERY card in a tainted session carries it, naming
 * the latest source: `<cause sentence>.` on a card taint did not change, and Luna 1b's `<cause sentence>, so <what
 * changed>.` (one or two changes joined by " and ") on one it did. Null only for a clean session.
 */
export function taintCardLine(t: TaintLineSource | null, changes: readonly TaintCardChange[]): string | null {
  if (!t) return null;
  if (!changes.length) return `${taintCauseSentence(t)}.`;
  const order: TaintCardChange[] = ['edit', 'read', 'check', 'tool', 'always'];
  const words = order.filter((c) => changes.includes(c)).map((c) => CHANGE_WORDS[c]);
  return `${taintCauseSentence(t)}, so ${words.join(' and ')}.`;
}

/** The card's display block with the taint line as the node right after its title (Luna 1b: under the title). */
export function withTaintLine<B extends Record<string, unknown>>(block: B, line: string): B {
  const kids = Array.isArray(block.children) ? (block.children as unknown[]) : [];
  return { ...block, children: [...kids.slice(0, 1), { type: 'Text', text: line }, ...kids.slice(1)] };
}

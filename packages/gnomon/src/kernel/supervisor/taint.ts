/**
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

/**
 * @symbol #gui-outside-ledger
 *
 * #gui-outside-ledger, MCP desk (8.2.4 taint arc C8; Luna luna-824-taint-wording.md §8; Mika N11). PURE, no DOM.
 * The local-only mark on a server row (`Only reads my machine… · Touch ID` / `Clear the mark`) and the re-pin card's
 * `data · written by <name>` box. The mark is request.mcp.outside{id, op:'mark'|'clear'}: marking raises a card at
 * fresh presence; clearing tightens, so it takes no card. http and sse servers can never be marked; Paradigm is
 * first-party. "local-only" stays raw-only: the GUI says "only reads my machine".
 */
import { localHm } from './clock.js';

export const MCP_OUTSIDE = Object.freeze({
  counts: 'its output counts as outside text',
  marked: (when: string) => `only reads this machine · marked by you${when ? ` ${when}` : ''}`,
  ended: 'the mark ended when its command, settings, plugin version or words changed · mark it again if it still only reads this machine',
  remote: 'remote: it reads from the network, so its output always counts as outside text',
  firstParty: 'first-party: its output never counts as outside text',
  waiting: 'marking waits for your card',
  unlisted: 'Gnomon hasn’t listed its tools since it started, so there’s nothing to bind a mark to yet. Open a session that uses it, then mark it.',
  markKey: 'Only reads my machine… · Touch ID',
  clearKey: 'Clear the mark',
  stackKey: 'Decide in the stack',
  cleared: 'cleared · its output counts as outside text from the next result',
  platform: 'marking a server is not on Windows yet',
});

export interface McpOutsideFacts {
  transport: string;
  firstParty: boolean;
  /** the kernel's mark: yes = counts as outside text (default for third-party), no = marked local-only */
  mark: 'yes' | 'no' | 'unknown';
  markedAt: string | null;
  /** why the mark is what it is (MCP_OUTSIDE_WHYS: human, launch-changed, text-changed, plugin-changed), or null */
  why: string | null;
  /** the kernel has listed its tools since it started (a mark binds to the listing) */
  listed: boolean;
  cardWaiting: boolean;
}

/** Luna §8a: the row's how-line addition and its key (null: none). The kernel's `no` is the local-only mark. */
export function mcpOutsideRow(f: McpOutsideFacts): { how: string; key: { text: string; op: 'mark' | 'clear' | 'stack'; disabled: boolean; quiet?: boolean } | null } {
  if (f.firstParty) return { how: MCP_OUTSIDE.firstParty, key: null };
  if (f.transport !== 'stdio') return { how: MCP_OUTSIDE.remote, key: null };
  if (f.cardWaiting) return { how: MCP_OUTSIDE.waiting, key: { text: MCP_OUTSIDE.stackKey, op: 'stack', disabled: false, quiet: true } };
  if (f.mark === 'no') {
    const when = f.markedAt ? `${new Date(f.markedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ${localHm(f.markedAt)}` : '';
    return { how: MCP_OUTSIDE.marked(when), key: { text: MCP_OUTSIDE.clearKey, op: 'clear', disabled: false, quiet: true } };
  }
  if (!f.listed) return { how: MCP_OUTSIDE.unlisted, key: { text: MCP_OUTSIDE.markKey, op: 'mark', disabled: true } };
  const ended = f.why === 'launch-changed' || f.why === 'text-changed' || f.why === 'plugin-changed';
  return { how: ended ? MCP_OUTSIDE.ended : MCP_OUTSIDE.counts, key: { text: MCP_OUTSIDE.markKey, op: 'mark', disabled: false } };
}

/** The mark or clear request. */
export function mcpOutsideRequest(id: string, op: 'mark' | 'clear'): { kind: string; payload: { id: string; op: 'mark' | 'clear' } } {
  return { kind: 'request.mcp.outside', payload: { id, op } };
}

/** A status row's outside facts (`outside{mark, at?, why?, listed?}`), or null when the kernel does not report them. */
export function mcpOutsideOf(v: unknown): Pick<McpOutsideFacts, 'mark' | 'markedAt' | 'why' | 'listed'> | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const mark = o.mark === 'yes' || o.mark === 'no' ? o.mark : 'unknown';
  return { mark, markedAt: typeof o.at === 'string' ? o.at : null, why: typeof o.why === 'string' ? o.why.slice(0, 32) : null, listed: o.listed !== false };
}

/**
 * Luna §8b: the re-pin card's server words go in a `data · written by <name>` box (outside text in a kernel region
 * never looks like the card's own words); the "no longer held" line stays outside the box, as built.
 */
export function repinBox(name: string, lines: readonly string[]): { label: string; inside: string[]; outside: string[] } {
  const held = (l: string): boolean => l.startsWith('tool descriptions: no longer held by Gnomon');
  return { label: `data · written by ${name}`, inside: lines.filter((l) => !held(l)), outside: lines.filter(held) };
}

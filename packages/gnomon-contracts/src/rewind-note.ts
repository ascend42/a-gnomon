/**
 * The since list after a rewind (#session-rewind, spec §3.4.4): how much of each list is shown, and the words its
 * Paradigm writes are counted in. The kernel's note to Claude and the page both read them here, so Claude is never sent
 * an item the page does not show: a tainted session chose that text, and the new session starts untainted.
 *
 * NOT an input to clientApiId: limits of a view and words, not schemas.
 */

/** Items shown of each list; the rest is `and N more`. */
export const REWIND_SINCE_SHOWN = Object.freeze({ files: 3, commits: 3, commands: 2 });

const BY_FAMILY: ReadonlyMap<string, string> = new Map([['lore', 'lore entry'], ['decision', 'decision'], ['task', 'task']]);
const byId = (id: string): string => (/^L-/.test(id) ? 'lore entry' : /^TD-/.test(id) ? 'decision' : /^T-/.test(id) ? 'task' : 'Paradigm entry');

/**
 * Paradigm writes as counts: `2 lore entries`, `1 task`, `1 Paradigm entry`. The family says what a write is; the id's
 * form does where no known family is given (the ledger's steers, and since rows from before the families).
 */
export function paradigmCounts(writes: ReadonlyArray<{ op?: string; id?: string }>): string[] {
  const n = new Map<string, number>();
  for (const w of writes) {
    const k = BY_FAMILY.get(w.op ?? '') ?? byId(w.id ?? '');
    n.set(k, (n.get(k) ?? 0) + 1);
  }
  return [...n].map(([k, c]) => (c === 1 ? `1 ${k}` : `${c} ${k.endsWith('entry') ? k.replace(/entry$/, 'entries') : `${k}s`}`));
}

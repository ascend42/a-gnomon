/**
 * @symbol #gui-session-hide
 *
 * #gui-session-hide (8.2:session-hide, TD-2026-11-28-518 and -897): the human removes a session from the
 * sidebar with ONE press and no confirm dialog. PURE: the request, the plan for a press, the in-place undo window, the
 * "Stop and remove" follow-through, the search filter and the key rule; ui/app.ts mounts them.
 *
 *   - The request: log.append{kind:'request.session.hide', payload:{hsid, hidden}} on a trusted gesture (the kernel
 *     refuses anyone but the session's owner, NOT_FOUND, and a live session, why 'live').
 *   - A press on an ended, failed or orphaned row hides at once; on a LIVE row it is "Stop and remove": session.stop,
 *     then the hide once the store sees the session end (StopThenHide). The GUI never hides a live session itself.
 *   - The row collapses in place to "Removed · Undo" for UNDO_MS (RemovedLines, an injected clock); Undo sends
 *     hidden:false. "Show removed (N)" lists removed rows dimmed, each with Restore.
 *   - Search and the palette leave hidden sessions out unless "Show removed" is on (matchesSearch).
 *   - Delete or Backspace removes the FOCUSED row, never while a text field (the rename input, search) has focus.
 *   A hidden flag is display state, never a capability: cards and attention counts are never filtered by it.
 */

export const HIDE_REQUEST = 'request.session.hide' as const;
/** How long "Removed · Undo" stands in place of the row (founder: about 8 s). */
export const UNDO_MS = 8000;

export function hideRequest(hsid: string, hidden: boolean): { kind: typeof HIDE_REQUEST; payload: { hsid: string; hidden: boolean } } {
  return { kind: HIDE_REQUEST, payload: { hsid, hidden } };
}

/** What one press on a row's remove control does: hide now, stop first (a live session), or nothing (already hidden). */
export type RemovePlan = { kind: 'hide' } | { kind: 'stop-then-hide' } | { kind: 'none' };
export function planRemove(row: { state: string; hidden?: boolean }, isLive: (state: string) => boolean): RemovePlan {
  if (row.hidden) return { kind: 'none' };
  return isLive(row.state) ? { kind: 'stop-then-hide' } : { kind: 'hide' };
}

/** The words of the remove control on a row (a live session says what the press does first). Sentence case. */
export function removeLabel(live: boolean): { text: string; aria: (title: string) => string; title: (title: string) => string } {
  return live
    ? { text: 'Stop and remove', aria: (t) => `Stop ${t} and remove it from the sidebar`, title: (t) => `Stop ${t} and remove it from the sidebar (Delete)` }
    : { text: 'Remove', aria: (t) => `Remove ${t} from the sidebar`, title: (t) => `Remove ${t} from the sidebar (Delete)` };
}
/** The key's words while "Stop and remove" waits for the session to end. */
export const STOPPING_WORD = 'Stopping…';

/** The in-place line's words: a plain remove, or one that stopped the session first (Mika B3). */
export function removedLineWords(kind: 'removed' | 'stopped'): { lead: string; key: string } {
  return kind === 'stopped' ? { lead: 'Stopped and removed', key: 'Show again' } : { lead: 'Removed', key: 'Undo' };
}

/**
 * The in-place "Removed · Undo" lines: one per session removed in this tab, standing UNDO_MS from the press. The
 * clock is injected (tests); `due()` is the delay until the next line goes (for one repaint timer), or null.
 */
export class RemovedLines {
  readonly #now: () => number;
  /** hsid → its end time (running) or its time left (paused, Mika B4: while the pointer or focus is on the line) */
  readonly #at = new Map<string, { kind: 'removed' | 'stopped'; end: number; left: number | null }>();
  constructor(now: () => number) {
    this.#now = now;
  }
  mark(hsid: string, kind: 'removed' | 'stopped' = 'removed'): void {
    this.#at.delete(hsid);
    this.#at.set(hsid, { kind, end: this.#now() + UNDO_MS, left: null });
  }
  clear(hsid: string): void {
    this.#at.delete(hsid);
  }
  kindOf(hsid: string): 'removed' | 'stopped' | null {
    return this.showing(hsid) ? this.#at.get(hsid)!.kind : null;
  }
  /** hold the line while it is hovered or focused; resume() starts its time again from what was left */
  pause(hsid: string): void {
    const e = this.#at.get(hsid);
    if (e && e.left === null && this.showing(hsid)) e.left = e.end - this.#now();
  }
  resume(hsid: string): void {
    const e = this.#at.get(hsid);
    if (e && e.left !== null) {
      e.end = this.#now() + e.left;
      e.left = null;
    }
  }
  /** true while the row shows its undo line */
  showing(hsid: string): boolean {
    const e = this.#at.get(hsid);
    if (!e) return false;
    if (e.left === null && this.#now() >= e.end) {
      this.#at.delete(hsid);
      return false;
    }
    return true;
  }
  /** ms until the next running line goes, or null when none runs */
  due(): number | null {
    let next: number | null = null;
    for (const [h, e] of [...this.#at]) {
      if (e.left !== null) continue;
      const left = e.end - this.#now();
      if (left <= 0) this.#at.delete(h);
      else next = next === null ? left : Math.min(next, left);
    }
    return next;
  }
}

/**
 * "Stop and remove": the sessions stopped from their remove control, waiting to end. `ended(states)` returns the ones
 * whose state is now gone (to hide) and forgets them; a session the store no longer knows is forgotten too.
 */
export class StopThenHide {
  /** hsid → the seq of the session.open it was stopped in (Aegis N-4: a NEW open drops the entry) */
  readonly #waiting = new Map<string, number | null>();
  add(hsid: string, openSeq: number | null = null): void {
    this.#waiting.set(hsid, openSeq);
  }
  cancel(hsid: string): void {
    this.#waiting.delete(hsid);
  }
  has(hsid: string): boolean {
    return this.#waiting.has(hsid);
  }
  ended(stateOf: (hsid: string) => string | undefined, isLive: (state: string) => boolean, openSeqOf: (hsid: string) => number | null = () => null): string[] {
    const out: string[] = [];
    for (const [h, seq] of [...this.#waiting]) {
      const st = stateOf(h);
      if (st === undefined || openSeqOf(h) !== seq) this.#waiting.delete(h); // gone, or opened again (a resume): never hide it
      else if (!isLive(st)) {
        this.#waiting.delete(h);
        out.push(h);
      }
    }
    return out;
  }
}

/** Sidebar search and the palette: a hidden session is left out unless "Show removed" is on. */
export function matchesSearch(s: { hsid: string; hidden?: boolean }, repo: string, title: string, q: string, showRemoved: boolean): boolean {
  if (s.hidden && !showRemoved) return false;
  if (!q) return true;
  return s.hsid.toLowerCase().includes(q) || repo.toLowerCase().includes(q) || title.toLowerCase().includes(q);
}

/**
 * Delete or Backspace on a focused row (or on its remove key); never with a modifier, a held key, or while typing in a
 * field. What it does is removeKeyPlan's.
 */
export function isRemoveKey(e: { key: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; repeat?: boolean; isComposing?: boolean }, target: { tagName?: string; isContentEditable?: boolean; dataset?: Record<string, string | undefined> } | null): boolean {
  if (e.key !== 'Delete' && e.key !== 'Backspace') return false;
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.repeat || e.isComposing) return false;
  if (!target || target.isContentEditable) return false;
  // a row button only: an input (the rename field, search), a textarea or anything else is never a row
  const tag = (target.tagName ?? '').toUpperCase();
  return tag === 'BUTTON' && ((typeof target.dataset?.hsid === 'string' && target.dataset.hsid !== '') || (typeof target.dataset?.remove === 'string' && target.dataset.remove !== ''));
}

/**
 * Mika B1 (Aegis N-3): the key on a LIVE row never stops it from the row: it moves focus to the row's "Stop and remove"
 * key, which says its name; a second Delete (or Enter) there stops it. An ended row is removed at once.
 */
export function removeKeyPlan(on: 'row' | 'key', live: boolean): 'remove' | 'focus-key' {
  return on === 'row' && live ? 'focus-key' : 'remove';
}

/** Aegis P-1 / U1: only a single press acts on a remove, Undo or Restore key (a double click never removes then undoes). */
export function singlePress(detail: number): boolean {
  return detail <= 1;
}

/** The removed row's note: a hidden orphan the kernel could not stop may still be running (Aegis condition 6). */
export function removedNote(s: { state: string; orphanMaybeRunning?: boolean }): string {
  // (the store sets orphanMaybeRunning for probe stale-boot, unattributable or unsupported with action none: Aegis N-1)
  if (s.state === 'orphaned' && s.orphanMaybeRunning) return 'may still be running';
  return '';
}

/** Mika B7: the toggle reads like Past: "▸ Removed" / "▾ Removed", the count on the right. */
export function removedToggleWords(open: boolean, n: number): { label: string; count: string } {
  return { label: `${open ? '▾' : '▸'} Removed`, count: String(n) };
}

/** The one polite announcement when an undo line goes (Mika B4), through the page's existing #toast-say. */
export function removedSay(title: string, kind: 'removed' | 'stopped'): string {
  return `${kind === 'stopped' ? 'Stopped and removed' : 'Removed'} ${title} from the sidebar · it is under Removed`;
}

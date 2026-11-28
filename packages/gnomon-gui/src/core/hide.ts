/**
 * @symbol #gui-session-hide
 *
 * #gui-session-hide (8.2:session-hide, TD-2026-11-28-518 seamless and -897): the human removes a session from the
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

/** The words of the remove control on a row (a live session says what the press does first). */
export function removeLabel(live: boolean): { text: string; aria: (title: string) => string } {
  return live
    ? { text: 'stop and remove', aria: (t) => `Stop ${t} and remove it from the sidebar` }
    : { text: 'remove', aria: (t) => `Remove ${t} from the sidebar` };
}

/**
 * The in-place "Removed · Undo" lines: one per session removed in this tab, standing UNDO_MS from the press. The
 * clock is injected (tests); `due()` is the delay until the next line goes (for one repaint timer), or null.
 */
export class RemovedLines {
  readonly #now: () => number;
  readonly #at = new Map<string, number>();
  constructor(now: () => number) {
    this.#now = now;
  }
  mark(hsid: string): void {
    this.#at.delete(hsid);
    this.#at.set(hsid, this.#now());
  }
  clear(hsid: string): void {
    this.#at.delete(hsid);
  }
  /** true while the row shows "Removed · Undo" */
  showing(hsid: string): boolean {
    const t = this.#at.get(hsid);
    if (t === undefined) return false;
    if (this.#now() - t >= UNDO_MS) {
      this.#at.delete(hsid);
      return false;
    }
    return true;
  }
  /** ms until the next line goes, or null when none stands */
  due(): number | null {
    let next: number | null = null;
    for (const [h, t] of [...this.#at]) {
      const left = t + UNDO_MS - this.#now();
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
  readonly #waiting = new Set<string>();
  add(hsid: string): void {
    this.#waiting.add(hsid);
  }
  cancel(hsid: string): void {
    this.#waiting.delete(hsid);
  }
  has(hsid: string): boolean {
    return this.#waiting.has(hsid);
  }
  ended(stateOf: (hsid: string) => string | undefined, isLive: (state: string) => boolean): string[] {
    const out: string[] = [];
    for (const h of [...this.#waiting]) {
      const st = stateOf(h);
      if (st === undefined) this.#waiting.delete(h);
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

/** Delete or Backspace on a focused row removes it; never with a modifier, a held key, or while typing in a field. */
export function isRemoveKey(e: { key: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; repeat?: boolean; isComposing?: boolean }, target: { tagName?: string; isContentEditable?: boolean; dataset?: Record<string, string | undefined> } | null): boolean {
  if (e.key !== 'Delete' && e.key !== 'Backspace') return false;
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.repeat || e.isComposing) return false;
  if (!target || target.isContentEditable) return false;
  // a row button only: an input (the rename field, search), a textarea or anything else is never a row
  const tag = (target.tagName ?? '').toUpperCase();
  return tag === 'BUTTON' && typeof target.dataset?.hsid === 'string' && target.dataset.hsid !== '';
}

/** The removed row's note: a hidden orphan the kernel could not stop may still be running (Aegis condition 6). */
export function removedNote(s: { state: string; orphanMaybeRunning?: boolean }): string {
  if (s.state === 'orphaned' && s.orphanMaybeRunning) return 'may still be running';
  return '';
}

/** "Show removed (N)" / "Hide removed (N)". */
export function showRemovedLabel(open: boolean, n: number): string {
  return `${open ? 'Hide' : 'Show'} removed (${n})`;
}

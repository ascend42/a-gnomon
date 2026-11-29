/**
 * #gui-up-menu: the board leaf's ONE upward menu (design components.menu.upward; T-2026-11-27-004). The notices'
 * '+<k> ▾' (ui/board-turn.ts) and the hands foot's '+<k> ▾' (ui/board-leaf.ts) were two copies of the same menu and
 * had drifted (↑ ↓ between rows, two placement codes). Both place and key it here; a third upward menu does too.
 *
 *  - upMenu(key, menu, room): the menu in the DOM right after its key, upward, its right edge on the key while its
 *    rows fit left of it (else out to the room's right edge), its height capped to the room (the rows scroll inside).
 *  - upMenuKey(e, …): ↓ from the key to the first row's first key, ↑ ↓ between the rows' first keys, ↑ from the first
 *    row back to the key (or closing, when the open menu covers the key), Esc closes and returns focus to the key.
 *    Tab is the browser's own: every row key is a Tab stop.
 * Closing when focus leaves the strip or foot (or on a press outside) stays with the caller, which knows its own
 * repaints (a rebuilt row is not focus leaving).
 */

/** Where the menu may lie, in viewport px. `frame` is the box its `right` and `bottom` are measured from (its offset parent). */
export interface UpMenuRoom {
  frame: { right: number; bottom: number };
  /** the highest the menu's top may go */
  top: number;
  /** the menu's bottom edge */
  bottom: number;
  /** the left and right limits of the menu */
  left: number;
  right: number;
  /** the stylesheet's own `bottom` already puts the menu's bottom at `bottom` (only the height is capped here) */
  cssBottom?: boolean;
}

/** Place `menu` upward from `key` inside `room`. Answers whether it went out to the room's right edge (its rows did not fit left of the key). */
export function upMenu(key: HTMLElement, menu: HTMLElement, room: UpMenuRoom): { wide: boolean } {
  if (menu.previousElementSibling !== key) key.after(menu);
  const k = key.getBoundingClientRect();
  menu.style.bottom = room.cssBottom ? '' : `${room.frame.bottom - room.bottom}px`;
  menu.style.maxHeight = `${Math.max(0, room.bottom - room.top)}px`;
  menu.style.maxWidth = '';
  menu.style.right = `${Math.max(0, room.frame.right - k.right)}px`;
  const wide = menu.scrollWidth > k.right - room.left;
  if (wide) menu.style.right = `${Math.max(0, room.frame.right - room.right)}px`;
  menu.style.maxWidth = `${Math.max(0, (wide ? room.right : k.right) - room.left)}px`;
  return { wide };
}

/**
 * The menu's keys (design components.menu.upward.keyboard). `first` selects a row's first key. Answers true when the
 * key was the menu's (it is then prevented and stopped); false leaves it to the caller.
 */
export function upMenuKey(e: KeyboardEvent, o: { key: HTMLElement | null; menu: HTMLElement; first: string; close: (back: boolean) => void; keyCovered?: () => boolean }): boolean {
  const at = (o.menu.ownerDocument ?? document).activeElement;
  if (!o.key || !(at instanceof HTMLElement) || (at !== o.key && !o.menu.contains(at))) return false;
  const stop = (): true => (e.preventDefault(), e.stopPropagation(), true);
  if (e.key === 'Escape') return (o.close(true), stop());
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return false;
  const down = e.key === 'ArrowDown';
  const rows = [...o.menu.querySelectorAll<HTMLElement>('.bd-menu-row')];
  const firsts = rows.map((r) => r.querySelector<HTMLElement>(o.first));
  const i = at === o.key ? -1 : rows.findIndex((r) => r.contains(at));
  if (i === -1 && at !== o.key) return false;
  // ↑ from the first row: back to the key, unless the open menu covers it (then ↑ closes, as Esc)
  if (i === 0 && !down && o.keyCovered?.()) return (o.close(true), stop());
  const next = i === -1 ? (down ? firsts[0] : null) : down ? firsts[i + 1] : i === 0 ? o.key : firsts[i - 1];
  next?.focus();
  return stop();
}

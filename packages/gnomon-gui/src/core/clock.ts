/**
 * @symbol #gui-session-options
 *
 * The session sheet's clock (T-2026-11-30-002, Mika C). A LEAF module so render.ts and store.ts can use the
 * sheet's local-time form without importing session-options.ts (which imports store.ts). PURE.
 * GUI times are LOCAL: never `iso.slice(11, 16)`, which is the UTC clock.
 */

const two = (v: number): string => String(v).padStart(2, '0');

/** `hh:mm` of an ISO instant in LOCAL time ('' when absent or bad). */
export function localHm(iso: string | null | undefined): string {
  if (!iso) return '';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}

/**
 * Mika C: a time in LOCAL time, in the dimension list's form (board-open listTime): `hh:mm` today, otherwise
 * `Mon D hh:mm` (and the year when it is not this year). The chat head's "started" and a card's "raised" use it too.
 */
export function sheetClock(iso: string, now: number): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  const n = new Date(now);
  const hm = `${two(d.getHours())}:${two(d.getMinutes())}`;
  if (d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate()) return hm;
  const md = `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]} ${d.getDate()}`;
  return `${md}${d.getFullYear() === n.getFullYear() ? '' : ` ${d.getFullYear()}`} ${hm}`;
}

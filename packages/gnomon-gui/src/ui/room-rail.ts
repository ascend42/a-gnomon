/**
 * @symbol #gui-room
 *
 * #gui-room (design luna-room-ui.md 2a to 2c): the DOM of one location group of the session rail, from the view
 * model core/room.ts builds. PURE builders over a MiniDoc, so they are unit-tested without a browser.
 *
 * The rules of this file (the security review's conditions):
 *   - every name (a room's label, a folder, a branch, a worktree name) is a TEXT NODE. None is written to an
 *     attribute, a class name or a selector. A key's accessible name is its own text (an sr-only span), and a title
 *     holds only fixed words and kernel counts.
 *   - a branch and a worktree name sit in the lane's heading line, dash-underlined, never in or beside a key.
 *   - the `data-` keys are location hashes (sha256), never a path.
 * The header is a plain disclosure button with aria-expanded; the pin key and `+` sit beside it, never inside it.
 */
import { h, type MiniDoc, type MiniEl } from '../core/render.js';
import type { RailGroupView, RailRowView } from '../core/room.js';

/** The outside-text mark, as the rail's other rows draw it. */
const TAINT_MARK = '◌';
export const TAINT_WORDS = 'tainted: it has read outside text';
export const NAME_NOTE = 'a name a session can write';
export const PIN_TITLE = Object.freeze({ on: 'Pinned: stays here with no live session · press to unpin', off: 'Pin: keep this location here when nothing is live' });

export interface GroupElOptions {
  /** the project hue of the group (0..5) */
  hue: number;
  /** the row of one session (the rail's own row builder), or null when the rail does not list it */
  row: (r: RailRowView) => MiniEl | null;
  /** the launch sheet is open from this group's `+` */
  launching: boolean;
  /** draw the room key (false until the room leaf exists) */
  roomKey: boolean;
}

/** The marks of a grouped row: ◌ for the kernel's taint fact (unless the row already draws its own), and the staple. Each has its words. */
export function rowMarksEl(doc: MiniDoc, r: RailRowView, drawTaint: boolean): MiniEl {
  return h(
    doc,
    'span',
    { class: 'marks' },
    r.tainted && drawTaint ? h(doc, 'span', { class: 'rail-mark', 'aria-hidden': 'true' }, TAINT_MARK) : null,
    r.tainted && drawTaint ? h(doc, 'span', { class: 'sr-only' }, TAINT_WORDS) : null,
    r.staple ? h(doc, 'span', { class: `staple ${r.staple}`, 'aria-hidden': 'true' }) : null,
    r.staple ? h(doc, 'span', { class: 'sr-only' }, r.stapleWords ?? '') : null,
  );
}

/**
 * A grouped row's name. The cut name shows on one line, at rest, pointed at and focused alike (rule rail-holds-still);
 * when the whole name is longer, it follows as text a screen reader gets and is never drawn in the row (it is read in
 * the session sheet's head). Both are text nodes: a session's name is never written to an attribute.
 */
export function rowNameEl(doc: MiniDoc, shown: string, full: string): MiniEl {
  if (full === shown) return h(doc, 'span', { class: 'sname' }, shown);
  return h(doc, 'span', { class: 'sname' }, h(doc, 'span', { class: 'sn-cut', 'aria-hidden': 'true' }, shown), h(doc, 'span', { class: 'sn-full' }, full));
}

export function groupEl(doc: MiniDoc, g: RailGroupView, o: GroupElOptions): MiniEl {
  const el = (tag: string, attrs: Record<string, string> | null, ...kids: Array<MiniEl | string | null | false>): MiniEl => h(doc, tag, attrs, ...kids);
  const say = (text: string): MiniEl => el('span', { class: 'sr-only' }, text);
  if (g.kind === 'undo') {
    return el('div', { class: 'grp' }, el('div', { class: 'undo-line' }, el('span', null, `Unpinned ${g.name}`), el('button', { class: 'key quiet', type: 'button', 'data-gundo': g.key }, 'Undo')));
  }
  const swatch = el('span', { class: g.kind === 'repo' ? `swatch h${o.hue}` : 'swatch folder', 'aria-hidden': 'true' });
  // a path is drawn as head and tail (the middle is cut by the stylesheet) and read as one unbroken string
  const name = g.path ? el('span', { class: 'gname mid' }, el('span', { class: 'hd', 'aria-hidden': 'true' }, g.path.head), el('span', { class: 'tl', 'aria-hidden': 'true' }, el('span', null, g.path.tail)), say(`${g.path.head}${g.path.tail}`)) : el('span', { class: 'gname' }, g.name);
  const count = el('span', { class: 'gcount', 'aria-hidden': 'true', ...(g.empty ? {} : { title: g.searching ? `${g.summary} · clear the search to fold` : g.summary }) }, el('span', { class: 'gtext' }, g.countText, g.attention ? ' · ' : null, g.attention ? el('span', { class: 'att' }, g.attention) : null), g.enforced ? el('span', { class: 'staple enf' }) : null);
  const open = !g.collapsed;
  const tog = g.empty
    ? el('div', { class: 'grp-tog none-live' }, el('span', { class: 'car' }), swatch, name, count, say(' · no live session'))
    : el('button', { class: 'grp-tog', type: 'button', 'data-grp': g.key, 'aria-expanded': String(open), ...(g.searching ? { 'aria-disabled': 'true' } : {}) }, el('span', { class: 'car', 'aria-hidden': 'true' }, open ? '▾' : '▸'), swatch, name, count, say(` · ${g.summary}`));
  const head = el(
    'div',
    { class: `grp-head${g.pinned ? ' is-pinned' : ''}` },
    tog,
    g.canPin ? el('button', { class: `key quiet grp-pin${g.pinned ? ' pressed' : ''}`, type: 'button', 'data-gpin': g.key, 'aria-pressed': String(g.pinned), title: g.pinned ? PIN_TITLE.on : PIN_TITLE.off }, el('span', { class: `pinmark${g.pinned ? ' on' : ''}`, 'aria-hidden': 'true' }), say(g.pinLabel)) : null,
    g.folder ? el('button', { class: `key quiet grp-add${o.launching ? ' pressed' : ''}`, type: 'button', 'data-gadd': g.key, 'aria-haspopup': 'dialog', 'aria-expanded': String(o.launching), title: 'New session here' }, el('span', { 'aria-hidden': 'true' }, '+'), say(g.addLabel)) : null,
  );
  const grp = el('div', { class: 'grp' }, head);
  if (g.empty || !open) return grp;
  const body = el('div', { class: 'grp-body' });
  const put = (to: MiniEl, r: RailRowView): void => {
    const x = o.row(r);
    if (x) to.appendChild(x);
  };
  for (const l of g.lanes) {
    const lane = el('div', { class: l.kind === 'flat' ? 'lane flat' : 'lane' });
    if (l.kind === 'main') lane.appendChild(el('div', { class: 'lane-head' }, el('span', { class: 'ln' }, 'main checkout'), l.branch ? ' · on ' : null, l.branch ? el('span', { class: 'un', title: NAME_NOTE }, l.branch) : null));
    if (l.kind === 'wt') lane.appendChild(el('div', { class: 'lane-head' }, el('span', { class: 'ln' }, 'worktree'), ' ', el('span', { class: 'un', title: NAME_NOTE }, l.name ?? '')));
    for (const r of l.rows) put(lane, r);
    if (l.folded.length) {
      lane.appendChild(el('button', { class: 'key quiet more', type: 'button', 'data-gfold': l.foldKey, 'aria-expanded': String(l.foldOpen) }, `${l.foldOpen ? '▾' : '▸'} ${l.folded.length} idle`));
      if (l.foldOpen) for (const r of l.folded) put(lane, r);
    }
    if (l.hidden) lane.appendChild(el('div', { class: 'hid' }, l.hidden.staple ? el('span', { class: `staple ${l.hidden.staple}`, 'aria-hidden': 'true' }) : null, el('span', null, l.hidden.words)));
    body.appendChild(lane);
  }
  grp.appendChild(body);
  // the room key opens the room leaf (ui/room-leaf.ts)
  if (g.roomKey && o.roomKey) grp.appendChild(el('button', { class: 'key quiet roomkey', type: 'button', 'data-groom': g.roomKey.repoId, 'aria-haspopup': 'dialog' }, el('strong', null, 'room'), el('span', { class: 'rk' }, g.roomKey.words), el('span', { class: 'go', 'aria-hidden': 'true' }, '▸'), say(` of ${g.name}`)));
  return grp;
}

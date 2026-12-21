/**
 * @symbol #gui-room
 *
 * #gui-room, the room leaf (design luna-room-ui.md revision 3, sections 2d to 2j, 3 and 5; 8.3:linked-sessions slice
 * 15). A leaf over the centre column, as Loops is, opened from a group's room key. Left (372px): Sessions by lane, then
 * Leases. Right: Notices. Under 600px of leaf width one column, and a segment key switches the three. Esc folds it and
 * focus returns to the room key that opened it. Everything it shows is built by core/room-panel.ts.
 *
 * The rules of this file (the security review's conditions):
 *   1. every string reaches the DOM as a text node (render.ts h(), or textContent). Nothing here parses a string as
 *      markup.
 *   2. agent-written text (a status, a lease note, a path, an unknown resource name, a branch) is drawn only inside a
 *      quoted region (`.say`: a dashed rule and a kernel lead) or quoted and dash-underlined in a notice (`.aq`). No
 *      key sits in or beside a quoted region, and nothing in one can be pressed or focused.
 *   3. a press on `release` or `enforce` reads the lease from the CURRENT status (deps.rooms()) at the moment of the
 *      press; the row's data attribute only says which row was pressed. A lease no longer in status sends nothing.
 *   4. `changed:false` and NOT_FOUND re-read status, refresh the leaf, then say why and what next.
 *   5. only the human's own press on a kernel-drawn key sends anything (Event.isTrusted); no request comes from text.
 */
import { h, type MiniDoc, type MiniEl } from '../core/render.js';
import type { RoomNotice, RoomState } from '../core/room.js';
import { singlePress } from '../core/hide.js';
import { clock, ENFORCE_ARM_MS, ENFORCE_DOES, enforceView, leafHead, leaseForPress, leaseGroups, leaseListChanged, leaseOutcome, leaseRequest, leaseRow, leasesEnding, noticeGlyph, noticeLines, RELEASE_HOLD_MS, releasedLine, rosterLanes, SHEET_DOWN, TAINT_LINE, type EnforceView, type LeafInput, type LeaseRowView, type NoticeLine, type Part, type RosterLaneView, type RosterRowView, type SessionFacts } from '../core/room-panel.js';

type Kid = MiniEl | string | null | false;
const mk = (doc: MiniDoc) => (tag: string, attrs: Record<string, string> | null, ...kids: Kid[]): MiniEl => h(doc, tag, attrs, ...kids);

/** One composed line: kernel words as text, bold and warning words as spans, agent text quoted and dash-underlined. */
export function partsEl(doc: MiniDoc, parts: readonly Part[], quoteTitle = true): Kid[] {
  const el = mk(doc);
  return parts.map((p) => {
    if (typeof p === 'string') return p;
    if ('b' in p) return el('strong', null, p.b);
    if ('w' in p) return el('span', { class: 'w' }, p.w);
    if ('u' in p) return el('span', { class: 'un', title: 'a name a session can write' }, p.u);
    return el('span', { class: 'aq', ...(quoteTitle ? { title: 'text a session wrote' } : {}) }, `“${p.q}”`);
  });
}

/** A quoted region: a dashed rule, then each kernel lead and the text it quotes. No key is ever put in one. */
export function sayEl(doc: MiniDoc, pieces: ReadonlyArray<{ lead: string; text: string }>): MiniEl {
  const el = mk(doc);
  const kids: Kid[] = [];
  pieces.forEach((x, i) => {
    kids.push(el('span', { class: 'who' }, `${i ? ' · ' : ''}${x.lead}`), ' ', el('span', { class: 'q' }, `“${x.text}”`), ' ');
  });
  return el('p', { class: 'say' }, ...kids);
}

export function rosterRowEl(doc: MiniDoc, r: RosterRowView, keysOff: boolean): MiniEl {
  const el = mk(doc);
  const talk = el('button', { class: `key quiet rp-talk${r.talking ? ' pressed' : ''}`, type: 'button', 'data-rp-talk': r.hsid, 'aria-pressed': String(r.talking), ...(keysOff ? { 'aria-disabled': 'true' } : {}) }, el('span', { class: `dot${r.talking ? ' on' : ''}`, 'aria-hidden': 'true' }), el('span', { 'aria-hidden': 'true' }, r.talking ? 'talking' : 'talk'), el('span', { class: 'sr-only' }, r.talkLabel));
  const open = el('button', { class: 'key quiet', type: 'button', 'data-rp-open': r.hsid }, el('span', { 'aria-hidden': 'true' }, 'open'), el('span', { class: 'sr-only' }, r.openLabel));
  return el(
    'div',
    { class: 'ros', role: 'listitem' },
    el('span', { class: 'seal', 'aria-hidden': 'true' }, r.seal),
    el(
      'div',
      { class: 'ros-b' },
      el('div', { class: 'l1' }, el('strong', { title: r.name }, r.name), el('span', { class: `st ${r.stateKind}` }, r.state)),
      r.rail ? sayEl(doc, [r.rail]) : null,
      r.tainted ? el('p', { class: 'taint' }, TAINT_LINE) : null,
      r.status ? sayEl(doc, [{ lead: r.status.lead, text: r.status.text }]) : null,
      r.none ? el('p', { class: 'none' }, r.none) : null,
      el('div', { class: 'l3' }, el('span', { class: 't' }, r.facts), talk, open),
    ),
  );
}

export function rosterEl(doc: MiniDoc, lanes: readonly RosterLaneView[], keysOff: boolean): MiniEl {
  const el = mk(doc);
  const out = el('div', { class: 'rp-sect rp-roster' }, el('h3', { class: 'rp-h' }, 'Sessions', el('span', { class: 'n' }, 'by lane')));
  for (const l of lanes) {
    out.appendChild(el('p', { class: 'rlane' }, ...partsEl(doc, l.head)));
    const list = el('div', { role: 'list' });
    for (const r of l.rows) list.appendChild(rosterRowEl(doc, r, keysOff));
    if (l.hidden) list.appendChild(el('div', { class: 'ros', role: 'listitem' }, el('span', { class: 'seal hidden', 'aria-hidden': 'true' }), el('div', { class: 'ros-b' }, el('div', { class: 'l3' }, el('span', { class: 't' }, l.hidden.staple ? el('span', { class: `staple ${l.hidden.staple}`, 'aria-hidden': 'true' }) : null, l.hidden.staple ? ' ' : null, l.hidden.words)), el('p', { class: 'why' }, l.hidden.why))));
    out.appendChild(list);
  }
  return out;
}

export function leaseRowEl(doc: MiniDoc, r: LeaseRowView, keysOff: boolean): MiniEl {
  const el = mk(doc);
  const off: Record<string, string> = keysOff ? { 'aria-disabled': 'true' } : {};
  const key = (what: 'enforce' | 'release', label: string): MiniEl => el('button', { class: 'key quiet', type: 'button', [`data-rp-${what}`]: r.leaseId, ...(what === 'enforce' ? { 'aria-haspopup': 'dialog' } : {}), ...off }, el('span', { 'aria-hidden': 'true' }, what), el('span', { class: 'sr-only' }, label));
  const quote = r.quote ? sayEl(doc, [...(r.quote.asked !== null ? [{ lead: 'it asked for', text: r.quote.asked }] : []), ...(r.quote.note ? [{ lead: r.quote.noteLead, text: r.quote.note }] : [])]) : null;
  return el(
    'div',
    { class: 'lease', role: 'listitem', 'data-rp-lease': r.leaseId },
    el('span', { class: `staple ${r.staple}`, 'aria-hidden': 'true' }),
    el('span', { class: 'k1' }, el('strong', null, r.kind), ` · ${r.holderName}`, el('span', { class: 'sr-only' }, ` · ${r.stapleWords}`)),
    el('span', { class: 'ks' }, r.enforce ? key('enforce', r.enforce.label) : null, key('release', r.release.label)),
    el('span', { class: 'state' }, ...partsEl(doc, r.state)),
    quote,
  );
}

export function leasesEl(doc: MiniDoc, groups: ReturnType<typeof leaseGroups>, keysOff: boolean, said: { why: string; next: string } | null): MiniEl {
  const el = mk(doc);
  const n = groups.reduce((a, g) => a + g.rows.length, 0);
  const out = el('div', { class: 'rp-sect rp-leases' }, el('h3', { class: 'rp-h rp-h-leases', tabindex: '-1' }, 'Leases', el('span', { class: 'n' }, n ? `${n} · release is always one press` : '')));
  // a refused release or enforce says why, then next (design 3)
  out.appendChild(el('p', { class: 'rp-said' }, ...(said ? [el('strong', null, said.why), ` ${said.next}`] : [])));
  if (!n) out.appendChild(el('p', { class: 'rp-empty' }, 'No leases'));
  for (const g of groups) {
    if (g.head) out.appendChild(el('p', { class: 'rlane' }, g.head));
    const list = el('div', { role: 'list' });
    for (const r of g.rows) list.appendChild(leaseRowEl(doc, r, keysOff));
    out.appendChild(list);
  }
  return out;
}

export function noticeEl(doc: MiniDoc, n: NoticeLine): MiniEl {
  const el = mk(doc);
  const mark = n.mark === 'you' ? el('span', { class: 'pin', 'aria-hidden': 'true' }) : el('span', { class: 'kmark', 'aria-hidden': 'true' }, noticeGlyph(n.mark));
  const say = { fact: 'Gnomon: ', you: '', warn: 'Collision: ' }[n.mark]; // a 'you' line already starts "You …"
  return el('div', { class: `lg${n.mark === 'warn' ? ' warn' : ''}`, role: 'listitem' }, el('span', { class: 'tm' }, n.time), mark, el('div', { class: 'hd' }, el('span', { class: 'sr-only' }, say), ...partsEl(doc, n.parts)));
}

export function noticesEl(doc: MiniDoc, lines: readonly NoticeLine[]): MiniEl {
  const el = mk(doc);
  const list = el('div', { class: 'log', role: 'list', 'aria-label': 'notices, oldest first' });
  for (const n of lines) list.appendChild(noticeEl(doc, n));
  if (!lines.length) list.appendChild(el('p', { class: 'rp-empty' }, 'No notices yet. Gnomon writes one when a session joins, takes a lease or collides with another.'));
  return el('div', { class: 'rcol' }, el('div', { class: 'log-head' }, el('h3', { class: 'rp-h' }, 'Notices', el('span', { class: 'n' }, lines.length ? `${lines.length} · written by the kernel` : 'written by the kernel'))), list);
}

/** The readout of the enforce sheet: every value from the current status, agent text only in its quoted region. */
export function readoutEl(doc: MiniDoc, v: EnforceView): MiniEl {
  const el = mk(doc);
  return el(
    'dl',
    { class: 'read' },
    el('dt', null, 'path'),
    el('dd', null, sayEl(doc, [{ lead: 'it asked for', text: v.asked }])),
    el('dt', null, 'covers'),
    el('dd', null, v.coversBold ? el('strong', null, v.covers) : v.covers),
    el('dt', null, 'lane'),
    el('dd', null, ...partsEl(doc, v.lane)),
    el('dt', null, 'holder'),
    el('dd', null, ...partsEl(doc, v.holder)),
    el('dt', null, 'ends'),
    el('dd', null, v.ends),
    el('dt', null, 'blocks'),
    el('dd', { class: v.blocks.full === v.blocks.short ? 'blk' : 'blk cut' }, el('span', { class: 'b-short', 'aria-hidden': v.blocks.full === v.blocks.short ? 'false' : 'true' }, v.blocks.short), v.blocks.full === v.blocks.short ? null : el('span', { class: 'b-full' }, v.blocks.full)),
  );
}

/* ── the mount ───────────────────────────────────────────────────────────────────────────────────────────────── */

export interface RoomPanelDeps {
  doc: Document;
  /** the centre column the leaf covers */
  host: HTMLElement;
  rooms: () => RoomState;
  facts: (hsid: string) => SessionFacts;
  talking: () => string | null;
  restartAt: () => string | null;
  linkUp: () => boolean;
  statusAt: () => number | null;
  hue: (repoId: string) => number;
  now?: () => number;
  /** re-read status (the leaf repaints from it) */
  refresh: () => Promise<void>;
  /** send one lease request; the kernel's answer, or its refusal */
  send: (req: ReturnType<typeof leaseRequest>) => Promise<{ ok: true; result: Record<string, unknown> } | { ok: false; code: string; reason: string | null }>;
  /** the existing voice attach (voice.session.start{hsid}); a second press on the attached session detaches */
  talk: (hsid: string, trusted: boolean) => void;
  /** the page holds this session as removed from the sidebar (store.isHidden) */
  removed: (hsid: string) => boolean;
  /** show a session in the centre (the leaf folds first) */
  open: (hsid: string) => void;
  say: (text: string) => void;
  /** the human looked at the room (RoomState.markSeen, then the rail repaints) */
  seen: (repoId: string) => void;
}
export interface RoomPanel {
  open(repoId: string, opener: HTMLElement | null): void;
  fold(): void;
  isOpen(): boolean;
  /** Esc: the enforce sheet first, then the leaf; false when neither is showing */
  escape(): boolean;
  repaint(): void;
}

type Pane = 'roster' | 'leases' | 'log';
type Sheet = { leaseId: string; step: 0 | 1 | 2; phase: 'reading' | 'ready' | 'sending' | 'ended'; endedAt: string; armedAt: number; last: EnforceView | null; shown: boolean };

export function mountRoomPanel(d: RoomPanelDeps): RoomPanel {
  const doc = d.doc;
  const mdoc = doc as unknown as MiniDoc;
  const el = (tag: string, attrs: Record<string, string> | null, ...kids: Kid[]): HTMLElement => h(mdoc, tag, attrs, ...kids) as unknown as HTMLElement;
  const now = d.now ?? Date.now;
  let repoId: string | null = null;
  let returnTo: HTMLElement | null = null;
  let pane: Pane = 'roster';
  let said: { why: string; next: string } | null = null;
  let sheet: Sheet | null = null;
  let busy = false;
  // D6: the lease ids the last paint drew, in order, and when a paint last drew another list (the release keys' hold)
  let drawn: string[] | null = null;
  let heldAt = -Infinity;
  // the lease-ending notice: the leases already said in the live region, and the one timer to the next due moment
  const endingSaid = new Set<string>();
  let endingTimer: ReturnType<typeof setTimeout> | null = null;
  /** the paint that opens the leaf */
  let opening = false;

  const leaf = el('section', { class: 'rp-leaf', role: 'region', 'aria-label': 'room' });
  leaf.hidden = true;
  // B8: ONE polite live region, made once and never rebuilt, so a screen reader hears what is written into it
  const live = el('p', { class: 'sr-only rp-live', role: 'status', 'aria-live': 'polite' });
  // what paint() rebuilds; the live region stays outside it
  const view = el('div', { class: 'rp-view' });
  leaf.append(live, view);
  d.host.appendChild(leaf);
  let wasDown = false;
  const tell = (text: string): void => {
    live.textContent = '';
    // a fresh write after the clear, so the same sentence twice is still announced
    setTimeout(() => {
      live.textContent = text;
    }, 50);
  };

  const input = (): LeafInput => {
    const rs = d.rooms();
    const room = repoId ? (rs.rooms.get(repoId) ?? null) : null;
    const notices: readonly RoomNotice[] = repoId ? rs.notices(repoId) : [];
    return { room, ready: rs.negotiated, notices, leaseSeen: (id) => rs.leaseSeen(id), facts: d.facts, removed: d.removed, talking: d.talking(), restartAt: d.restartAt(), linkUp: d.linkUp(), statusAt: d.statusAt(), now: now() };
  };

  function paint(): void {
    if (!repoId) return;
    const x = input();
    const head = leafHead(x);
    const r = x.room;
    const focusSel = focusKey();
    // B1: a repaint keeps where each column was scrolled (the notices stay at their end when they were there)
    const lcol0 = view.querySelector<HTMLElement>('.lcol');
    const log0 = view.querySelector<HTMLElement>('.log');
    const keep = { l: lcol0?.scrollTop ?? 0, n: log0?.scrollTop ?? 0, nEnd: !log0 || log0.scrollTop + log0.clientHeight >= log0.scrollHeight - 4 };
    view.textContent = '';
    leaf.dataset.pane = pane;
    if (head.down !== wasDown) {
      wasDown = head.down;
      if (head.down) tell(head.sub);
    }
    leaf.setAttribute('aria-label', `room: ${r?.label || 'this repo'}`);
    const seg = el('span', { class: 'seg rp-seg', role: 'group', 'aria-label': 'show' }, ...(['roster', 'leases', 'log'] as const).map((p) => el('button', { class: 'key', type: 'button', 'data-rp-pane': p, 'aria-pressed': String(pane === p) }, `${{ roster: 'sessions', leases: 'leases', log: 'notices' }[p]} ${{ roster: head.counts.sessions, leases: head.counts.leases, log: head.counts.notices }[p]}`)));
    view.append(
      el('div', { class: 'leaf-head' }, el('span', { class: `swatch h${d.hue(repoId)}`, 'aria-hidden': 'true' }), el('h2', { class: 'title' }, r?.label || 'room', el('span', { class: 'crumb' }, ' › room')), el('span', { class: 'keys' }, el('button', { class: 'key quiet', type: 'button', 'data-rp': 'fold', title: 'Fold the room (Esc)' }, el('span', { 'aria-hidden': 'true' }, 'esc'), el('span', { class: 'sr-only' }, 'Fold the room')))),
      // D5: both lines are written and the 600px container query shows one (the other is display: none, so it is read
      // once). Wide: the facts, then the join and the alone sentence. Narrow: one wrapping paragraph of what the segment
      // key does not say, then the alone sentence; the join is written only after a fact; with neither, no text line.
      el(
        'div',
        { class: `leaf-sub${head.down ? ' down' : ''}` },
        el('span', { class: 'facts' }, el('span', { class: 'txt' }, head.sub), head.alone ? el('span', { class: 'join' }, ' · ') : null, head.alone ? el('span', { class: 'txt alone' }, head.alone) : null),
        head.subNarrow || head.alone ? el('span', { class: 'txt narrow' }, head.subNarrow, head.subNarrow && head.alone ? ' · ' : null, head.alone ? el('span', { class: 'alone' }, head.alone) : null) : null,
        seg,
      ),
    );
    const lines = r && x.ready ? noticeLines(x) : [];
    if (r && x.ready) {
      const groups = leaseGroups(r, x);
      // D3: the foot key to the leases sits between the roster and the leases (Tab reaches it after the last roster
      // key) and is pinned to the column's foot; footKey() shows it only while the Leases heading is below that foot
      const toLeases = head.toLeases ? el('button', { class: 'rp-toleases', type: 'button', 'data-rp': 'leases' }, el('span', { 'aria-hidden': 'true' }, `${head.toLeases} ▾`), el('span', { class: 'sr-only' }, 'Go to the leases')) : null;
      if (toLeases) toLeases.hidden = true;
      const lcol = el('div', { class: 'lcol' }, rosterEl(mdoc, rosterLanes(r, x), head.keysOff) as unknown as HTMLElement, toLeases, leasesEl(mdoc, groups, head.keysOff, said) as unknown as HTMLElement);
      view.append(el('div', { class: 'leaf-split' }, lcol, noticesEl(mdoc, lines) as unknown as HTMLElement));
      lcol.scrollTop = keep.l;
      lcol.addEventListener('scroll', footKey, { passive: true });
      const ids = groups.flatMap((g) => g.rows.map((row) => row.leaseId));
      if (leaseListChanged(drawn, ids)) {
        heldAt = now();
        setTimeout(releaseHold, RELEASE_HOLD_MS + 20);
      }
      drawn = ids;
      const log = view.querySelector<HTMLElement>('.log');
      if (log) log.scrollTop = keep.nEnd ? log.scrollHeight : keep.n;
    } else view.append(el('p', { class: 'loading' }, head.down ? 'The room shows again when the link is back.' : 'opening the room…'));
    for (const b of view.querySelectorAll<HTMLButtonElement>('[aria-disabled="true"]')) b.disabled = true;
    releaseHold();
    footKey();
    // the lease-ending notice: said once per lease when its line first appears with the leaf open (a line already
    // there when the leaf opens is only read); then one timer to the next moment a line comes due or leaves
    const fresh = lines.filter((n) => n.ending && !endingSaid.has(n.ending.leaseId)).map((n) => n.ending!);
    for (const e of fresh) endingSaid.add(e.leaseId);
    if (fresh.length && !opening) tell(fresh.map((e) => e.say).join(' '));
    if (endingTimer !== null) clearTimeout(endingTimer);
    const next = r && x.ready ? leasesEnding(x).next : null;
    endingTimer = next === null ? null : setTimeout(() => paint(), Math.min(Math.max(next - x.now, 0) + 50, 0x7fffffff));
    // B4: toasts hang under the leaf's sub-line while the room is open (styles.css #pane-transcript.rp-on)
    const sub = view.querySelector<HTMLElement>('.leaf-sub');
    const feed = d.host.querySelector<HTMLElement>('.feed');
    if (sub && feed) d.host.style.setProperty('--rp-toast-top', `${Math.round(sub.getBoundingClientRect().bottom - feed.getBoundingClientRect().top + 8)}px`);
    paintSheet(x);
    if (focusSel) (leaf.querySelector(focusSel) as HTMLElement | null)?.focus();
  }

  /**
   * D6: after a paint that drew another list or order of leases, every `release` key takes no press for the hold and
   * shows it (aria-disabled, the quiet ink), as the step-2 Enforce key does; the key keeps its focus. Called by every
   * paint and by the timer the change set: it marks the keys inside the hold and clears them after it.
   */
  function releaseHold(): void {
    const held = now() - heldAt < RELEASE_HOLD_MS;
    for (const b of view.querySelectorAll<HTMLButtonElement>('[data-rp-release]:not([disabled])')) {
      if (held) b.setAttribute('aria-disabled', 'true');
      else b.removeAttribute('aria-disabled');
    }
  }

  /** D3: the foot key shows only at two columns (styles.css hides it under 600px) while the Leases heading is below the column's foot */
  function footKey(): void {
    const key = view.querySelector<HTMLElement>('.rp-toleases');
    const lcol = view.querySelector<HTMLElement>('.lcol');
    const head = view.querySelector<HTMLElement>('.rp-h-leases');
    if (!key || !lcol || !head) return;
    const below = head.getBoundingClientRect().bottom > lcol.getBoundingClientRect().bottom;
    if (key.hidden !== below) return;
    if (!below && doc.activeElement === key) head.focus({ preventScroll: true });
    key.hidden = !below;
  }

  /** the focused key, to find again after a repaint (by its own data attribute: a lease id or an hsid, never text) */
  function focusKey(): string | null {
    const a = doc.activeElement as HTMLElement | null;
    if (!a || !leaf.contains(a)) return null;
    for (const k of ['rp-talk', 'rp-open', 'rp-enforce', 'rp-release', 'rp-pane', 'rp', 'rp-sheet']) {
      const v = a.getAttribute(`data-${k}`);
      if (v !== null) return `[data-${k}="${CSS.escape(v)}"]`;
    }
    return null;
  }

  /* ── the enforce sheet ── */
  function paintSheet(x: LeafInput): void {
    if (!sheet || !x.room) return;
    const v = enforceView(x.room, sheet.leaseId, d.facts);
    if (v) sheet.last = v;
    else if (sheet.phase !== 'reading') sheet.phase = 'ended';
    const shown = v ?? sheet.last;
    const s = el('div', { class: 'sheet rp-confirm', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'rp-sheet-title', 'aria-describedby': 'rp-sheet-read' });
    s.append(el('div', { class: 'sheet-head' }, el('h3', { class: 'title' }, 'Enforce this lease?')));
    const read = shown ? (readoutEl(mdoc, shown) as unknown as HTMLElement) : el('p', { class: 'read-wait' }, 'reading the lease…');
    read.id = 'rp-sheet-read';
    s.querySelector('h3')!.id = 'rp-sheet-title';
    s.append(read);
    const off = sheet.phase !== 'ready' || !x.linkUp;
    const foot = (...kids: Kid[]): HTMLElement => el('div', { class: 'sheet-foot' }, ...kids);
    const key = (what: string, label: string, cls = 'key quiet'): HTMLButtonElement => el('button', { class: cls, type: 'button', 'data-rp-sheet': what }, label) as HTMLButtonElement;
    if (sheet.phase === 'ended') {
      s.append(el('p', { class: 'does ended', role: 'alert' }, `This lease ended at ${sheet.endedAt || clock(now())}. Nothing was enforced.`), foot(key('cancel', 'close')));
    } else {
      s.append(el('p', { class: x.linkUp ? 'does' : 'does ended' }, !x.linkUp ? SHEET_DOWN : sheet.phase === 'reading' ? 'reading the lease…' : ENFORCE_DOES));
      const until = shown?.until ?? '';
      if (!shown || shown.reasons.length === 0) {
        const go = key('enforce', `Enforce until ${until}`, 'key pri');
        go.disabled = off;
        s.append(foot(key('cancel', 'cancel'), go));
      } else if (sheet.step <= 1) {
        const cont = key('continue', 'Continue…');
        cont.disabled = off;
        s.append(el('div', { class: 'step' }, el('p', null, el('strong', { class: 'sn' }, 'Two steps,'), shown.step1.slice('Two steps,'.length)), el('div', { class: 'ks' }, key('cancel', 'cancel'), cont)));
      } else {
        const go = key('enforce', `Enforce until ${until}`, 'key');
        go.disabled = off;
        // the step-2 key takes no press in its first half second, and shows it (cleared by the timer Continue set)
        if (!off && now() - sheet.armedAt < ENFORCE_ARM_MS) go.setAttribute('aria-disabled', 'true');
        s.append(el('div', { class: 'step done' }, 'Step 1 of 2 done · you pressed Continue'), el('div', { class: 'step' }, el('p', null, el('strong', { class: 'sn' }, 'Step 2 of 2.'), shown.step2.slice('Step 2 of 2.'.length)), el('div', { class: 'ks two' }, key('back', 'back'), go)));
      }
    }
    // the sheet hangs from its lease row
    view.append(s);
    const row = view.querySelector<HTMLElement>(`[data-rp-lease="${CSS.escape(sheet.leaseId)}"]`);
    if (row) {
      row.classList.add('hung');
      const lcol = view.querySelector<HTMLElement>('.lcol');
      // B1: when the sheet first shows, its row is brought into view (in one column, above the sheet at the foot)
      // B1: the hung row is kept in view inside its column (never by scrolling the leaf itself); in one column the
      // sheet sits at the leaf's foot, so the row is kept above it, its first line at least
      if (lcol) {
        const narrow = leaf.clientWidth < 600;
        if (narrow) lcol.style.paddingBottom = `${s.offsetHeight + 24}px`;
        const lr = lcol.getBoundingClientRect();
        const rr = row.getBoundingClientRect();
        const floor = narrow ? Math.min(lr.bottom, s.getBoundingClientRect().top - 8) : lr.bottom;
        if (!sheet.shown || narrow) {
          if (rr.top < lr.top) lcol.scrollTop -= Math.ceil(lr.top - rr.top);
          else if (rr.bottom > floor) lcol.scrollTop += Math.ceil(Math.min(rr.bottom - floor, rr.top - lr.top));
        }
        sheet.shown = true;
        leaf.scrollTop = 0;
      }
      // level with its row, and never past the leaf's foot; B2: the tab on the sheet's edge sits level with the row
      const leafTop = leaf.getBoundingClientRect().top;
      const rowRect = row.getBoundingClientRect();
      const rowTop = rowRect.top - leafTop;
      s.style.setProperty('--rp-row-top', `${Math.max(8, Math.min(Math.round(rowTop), leaf.clientHeight - s.offsetHeight - 12))}px`);
      const sheetTop = s.getBoundingClientRect().top - leafTop;
      const tabTop = Math.max(0, Math.min(Math.round(rowTop - sheetTop), s.offsetHeight - 8));
      s.style.setProperty('--rp-tab-top', `${tabTop}px`);
      s.style.setProperty('--rp-tab-h', `${Math.max(8, Math.min(Math.round(rowRect.height), s.offsetHeight - tabTop))}px`);
    }
  }

  async function openSheet(leaseId: string): Promise<void> {
    sheet = { leaseId, step: 1, phase: 'reading', endedAt: '', armedAt: 0, last: null, shown: false };
    said = null;
    paint();
    focusSheet('cancel');
    await d.refresh(); // the readout is the kernel's as of now: "reading the lease…" until this read returns
    if (!sheet || sheet.leaseId !== leaseId) return;
    const lease = repoId ? leaseForPress(d.rooms(), repoId, leaseId) : null;
    if (!lease) {
      sheet.phase = 'ended';
      sheet.endedAt = clock(now());
    } else sheet.phase = 'ready';
    paint();
    focusSheet('cancel');
  }
  function closeSheet(): void {
    if (!sheet) return;
    const id = sheet.leaseId;
    sheet = null;
    paint();
    ((leaf.querySelector(`[data-rp-enforce="${CSS.escape(id)}"]`) ?? leaf.querySelector('[data-rp="fold"]')) as HTMLElement | null)?.focus();
  }
  function focusSheet(what: string): void {
    (leaf.querySelector(`.rp-confirm [data-rp-sheet="${what}"]`) as HTMLElement | null)?.focus();
  }

  async function press(kind: 'release' | 'enforce', leaseId: string): Promise<void> {
    if (!repoId || busy || !d.linkUp()) return;
    // condition 3: the lease is read from the CURRENT status now; the DOM attribute only named the row
    const lease = leaseForPress(d.rooms(), repoId, leaseId);
    if (!lease) {
      if (kind === 'enforce' && sheet) {
        sheet.phase = 'ended';
        sheet.endedAt = clock(now());
      } else {
        said = { why: 'That lease has ended, so nothing was released.', next: 'The leases here are as the kernel has them now.' };
        tell(`${said.why} ${said.next}`);
      }
      return paint();
    }
    busy = true;
    const until = clock(lease.expiresAt);
    const room = d.rooms().rooms.get(repoId);
    const words = room ? leaseRow(room, lease, input()).words : '';
    // B3: where focus goes when the row leaves: the next row, else the one before
    const ids = [...view.querySelectorAll<HTMLElement>('[data-rp-lease]')].map((x) => x.dataset.rpLease!);
    const at = ids.indexOf(lease.leaseId);
    const near = [ids[at + 1], ids[at - 1]].filter((x): x is string => !!x);
    if (sheet) sheet.phase = 'sending';
    try {
      const answer = await d.send(leaseRequest(kind, lease));
      const out = leaseOutcome(kind, answer, until);
      if (out.kind === 'done') {
        said = null;
        if (kind === 'enforce') sheet = null;
        if (out.toast) d.say(out.toast);
        await d.refresh();
        if (kind === 'enforce') ((view.querySelector(`[data-rp-release="${CSS.escape(lease.leaseId)}"]`) ?? view.querySelector('[data-rp="fold"]')) as HTMLElement | null)?.focus();
        else {
          if (words) tell(releasedLine({ words }));
          const next = near.map((id) => view.querySelector<HTMLElement>(`[data-rp-lease="${CSS.escape(id)}"] button:not([disabled])`)).find((b) => !!b);
          (next ?? view.querySelector<HTMLElement>('.rp-h-leases'))?.focus();
        }
        return;
      }
      // condition 4: re-read status and refresh the leaf, then say why and what next
      if (out.reread) await d.refresh();
      if (kind === 'enforce' && sheet && answer.ok === false && answer.code === 'NOT_FOUND') {
        sheet.phase = 'ended';
        sheet.endedAt = clock(now());
      } else {
        sheet = null;
        said = { why: out.why, next: out.next };
        tell(`${out.why} ${out.next}`);
      }
      paint();
      (view.querySelector(sheet ? '.rp-confirm [data-rp-sheet="cancel"]' : '.rp-h-leases') as HTMLElement | null)?.focus?.();
    } finally {
      busy = false;
    }
  }

  leaf.addEventListener('click', (e) => {
    if (!e.isTrusted) return; // condition 5: only the human's own press
    const t = (e.target as HTMLElement).closest<HTMLElement>('button');
    if (!t || !leaf.contains(t) || (t as HTMLButtonElement).disabled) return;
    if (t.dataset.rp === 'fold') return fold();
    if (t.dataset.rp === 'leases') {
      // D3: the Leases heading to the top of its column, and focus on it
      const lcol = view.querySelector<HTMLElement>('.lcol');
      const head = view.querySelector<HTMLElement>('.rp-h-leases');
      if (!lcol || !head) return;
      lcol.scrollTop += Math.round(head.getBoundingClientRect().top - lcol.getBoundingClientRect().top);
      head.focus({ preventScroll: true });
      return footKey();
    }
    if (t.dataset.rpPane) {
      pane = t.dataset.rpPane as Pane;
      return paint();
    }
    if (t.dataset.rpOpen) {
      const hsid = t.dataset.rpOpen;
      fold();
      return d.open(hsid);
    }
    if (t.dataset.rpTalk) return d.linkUp() ? d.talk(t.dataset.rpTalk, true) : undefined;
    if (t.dataset.rpRelease) {
      // D6: one press only (the second press of a double click is ignored), and none inside the hold after the rows moved
      if (!singlePress(e.detail) || now() - heldAt < RELEASE_HOLD_MS) return;
      return void press('release', t.dataset.rpRelease);
    }
    if (t.dataset.rpEnforce) return void openSheet(t.dataset.rpEnforce);
    const s = t.dataset.rpSheet;
    if (!s || !sheet) return;
    if (s === 'cancel') return closeSheet();
    if (s === 'continue' && sheet.phase === 'ready') {
      sheet.step = 2;
      sheet.armedAt = now();
      paint();
      setTimeout(() => leaf.querySelector('.rp-confirm [data-rp-sheet="enforce"]')?.removeAttribute('aria-disabled'), ENFORCE_ARM_MS);
      return focusSheet('back');
    }
    if (s === 'back') {
      sheet.step = 1;
      paint();
      return focusSheet('cancel');
    }
    if (s === 'enforce' && sheet.phase === 'ready') {
      // the step-2 key takes no press in its first half second
      if (sheet.step === 2 && now() - sheet.armedAt < ENFORCE_ARM_MS) return;
      return void press('enforce', sheet.leaseId);
    }
  });
  leaf.addEventListener('keydown', (e) => {
    // R4-1: a HELD Enter or Space never presses a lease key: after a release focus lands on the next row's key while
    // the key still repeats, and the repeat outlasts the hold. Only a fresh key-down presses (release has no undo)
    if (e.repeat && (e.key === 'Enter' || e.key === ' ') && (e.target as HTMLElement).closest('[data-rp-release], [data-rp-enforce]')) return e.preventDefault();
    const s = (e.target as HTMLElement).closest('.rp-confirm');
    if (!s) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      return closeSheet();
    }
    // Enter never enforces in the two-step form (Space still presses the key)
    if (e.key === 'Enter' && sheet && sheet.step === 2 && (e.target as HTMLElement).dataset.rpSheet === 'enforce') return e.preventDefault();
    if (e.key === 'Tab') {
      const keys = [...s.querySelectorAll<HTMLButtonElement>('button')].filter((b) => !b.disabled);
      if (!keys.length) return e.preventDefault();
      const i = keys.indexOf(e.target as HTMLButtonElement);
      const next = e.shiftKey ? (i <= 0 ? keys[keys.length - 1] : keys[i - 1]) : i === keys.length - 1 || i < 0 ? keys[0] : keys[i + 1];
      e.preventDefault();
      next!.focus();
    }
  });
  // modal focus with no scrim: focus that leaves the open sheet is brought back to it
  doc.addEventListener('focusin', (e) => {
    if (!sheet || leaf.hidden) return;
    const s = leaf.querySelector('.rp-confirm');
    if (s && e.target instanceof Node && !s.contains(e.target)) (s.querySelector('button:not([disabled])') as HTMLElement | null)?.focus();
  });

  function open(id: string, opener: HTMLElement | null): void {
    if (repoId !== id) {
      drawn = null;
      sheet = null;
      said = null;
      pane = 'roster';
    }
    if (leaf.hidden) returnTo = opener ?? (doc.activeElement as HTMLElement | null);
    repoId = id;
    leaf.hidden = false;
    d.host.classList.add('rp-on');
    d.seen(id);
    opening = true;
    paint();
    opening = false;
    (leaf.querySelector('[data-rp="fold"]') as HTMLElement | null)?.focus();
  }
  function fold(): void {
    if (leaf.hidden) return;
    leaf.hidden = true;
    view.textContent = '';
    live.textContent = '';
    sheet = null;
    said = null;
    drawn = null;
    if (endingTimer !== null) clearTimeout(endingTimer);
    endingTimer = null;
    d.host.classList.remove('rp-on');
    d.host.style.removeProperty('--rp-toast-top');
    const id = repoId;
    repoId = null;
    // focus returns to the room key that opened it (the rail may have repainted it: found again by its repo id)
    const back = returnTo && returnTo.isConnected ? returnTo : id ? doc.querySelector<HTMLElement>(`[data-groom="${CSS.escape(id)}"]`) : null;
    (back ?? doc.body).focus();
  }
  return {
    open,
    fold,
    isOpen: () => !leaf.hidden,
    escape: () => {
      if (leaf.hidden) return false;
      if (sheet) closeSheet();
      else fold();
      return true;
    },
    repaint: () => {
      if (!leaf.hidden) paint();
    },
  };
}

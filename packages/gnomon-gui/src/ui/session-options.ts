/**
 * @symbol #gui-session-options
 *
 * #gui-session-options (T-2026-11-29-005): the session sheet, mounted. One sheet (#session-options, role=dialog
 * aria-modal, no scrim) hung from its rail row over the centre column; core/session-options.ts holds the words, the
 * actions and the placement, ui/app.ts the verbs (`act`) and what the sheet knows (`model`).
 *
 *   - Tab stays inside (the shared trapTab); Esc, close or a press outside closes it and focus goes back to its opener,
 *     looked up again by hsid (the rail is rebuilt on every paint; Mika fix 4), else the next row, else the one before.
 *   - A press outside closes it and does NOTHING else: the pointerdown is taken in the capture phase and the click
 *     after it is swallowed (Mika fix 3).
 *   - A rail repaint keeps it open: `repaint()` re-renders it, keeps focus on the same action (or the one that took
 *     its slot), re-places it and its tab and tether, and paints the open row's ⋯ pressed (aria-expanded).
 *   - Stop and Stop and remove take no press in the first STOP_GUARD_MS (Mika Q6).
 */
import { describedBy, h, type MiniDoc } from '../core/render.js';
import { LEDGER_LABEL, SHOW_ALL, WRITTEN_REVIEW } from '../core/outside.js';
import { actionsFor, CLOSE_KEY, COPIED_MS, COPY_WORDS, focusAfter, headState, ORPHAN_NEXT, ORPHAN_SENTENCE, placeSheet, readout, removeActionOf, returnTarget, shortHsid, STOP_GUARD_MS, type ActionId, type SheetOutside, type SheetSession } from '../core/session-options.js';
import { trapTab } from './tier-picker.js';

export interface SessionSheetDeps {
  doc: Document;
  desk: HTMLElement;
  rail: HTMLElement;
  centre: HTMLElement;
  composer: HTMLElement;
  model: (hsid: string) => SheetSession | null;
  /** run a verb (the event is the person's own press or key) */
  act: (id: ActionId, hsid: string, event: Event) => void;
  /** #gui-outside-ledger: an intake row (open its step), Show all / Show fewer, or a reset link (open that session) */
  outside?: (op: 'intake' | 'all' | 'link' | 'review', hsid: string, event: Event, arg: string) => void;
  say: (text: string) => void;
  now: () => number;
}
export interface SessionSheet {
  /** open on `hsid`; `focusOn` 'first' (⋯, ⇧F10, ContextMenu, right-click) or 'remove' (Delete on a live row) */
  open(hsid: string, opener: 'opt' | 'row', focusOn: 'first' | 'remove'): void;
  /** close; `refocus` sends focus back to the opener (Esc, close, a press outside, a verb that leaves) */
  close(refocus: boolean): void;
  isOpen(): boolean;
  hsid(): string | null;
  /** after every rail paint and rail scroll */
  repaint(): void;
}

/** the render allowlist takes no `id` (ids are GUI constants here, set after) */
const withId = <T>(el: T, id: string): T => {
  (el as unknown as HTMLElement).id = id;
  return el;
};
/** a second press this soon on the ⋯ that opened the sheet is a double click's, not a close */
const DOUBLE_MS = 400;
const optSel = (hsid: string): string => `.srow-opt[data-opt="${CSS.escape(hsid)}"]`;
const rowSel = (hsid: string): string => `button.session-row[data-hsid="${CSS.escape(hsid)}"]`;

export function mountSessionSheet(d: SessionSheetDeps): SessionSheet {
  const doc = d.doc as unknown as MiniDoc;
  const sheet = d.doc.createElement('div');
  sheet.id = 'session-options';
  sheet.className = 'sopt';
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-modal', 'true');
  sheet.setAttribute('aria-labelledby', 'sopt-title');
  sheet.setAttribute('aria-describedby', 'sopt-state');
  sheet.hidden = true;
  const tether = d.doc.createElement('div');
  tether.className = 'sopt-tether';
  tether.setAttribute('aria-hidden', 'true');
  tether.hidden = true;
  d.desk.append(sheet, tether);

  let cur: { hsid: string; opener: 'opt' | 'row'; at: number; focus: ActionId | null } | null = null;
  let order: string[] = [];
  let copiedUntil = 0;
  let copiedTimer: ReturnType<typeof setTimeout> | null = null;
  let swallowClick = false;

  const actionEl = (id: ActionId): HTMLElement | null => sheet.querySelector<HTMLElement>(`[data-act="${id}"]`);
  const focusedAction = (): ActionId | null => ((d.doc.activeElement as HTMLElement | null)?.closest?.('[data-act]') as HTMLElement | null)?.dataset.act as ActionId | undefined ?? null;

  function render(m: SheetSession): void {
    const keepFocus = sheet.contains(d.doc.activeElement) ? (focusedAction() ?? ((d.doc.activeElement as HTMLElement).dataset.sheetKey ?? null)) : null;
    const st = headState(m);
    const acts = actionsFor(m);
    sheet.replaceChildren();
    const head = h(doc, 'div', { class: 'sopt-head' },
      h(doc, 'div', { class: 'sopt-hl' },
        withId(h(doc, 'h2', { class: 'title sopt-title', title: m.fullTitle }, m.fullTitle), 'sopt-title'),
        withId(h(doc, 'p', { class: 'sopt-state' },
          h(doc, 'span', { class: `pink h${m.hue}`, 'aria-hidden': 'true' }, '■ '),
          `${m.project} · `,
          h(doc, 'span', { class: `st${st.tone === 'plain' ? '' : ` ${st.tone}`}` }, h(doc, 'span', { 'aria-hidden': 'true' }, `${st.mark} `), st.word)), 'sopt-state'),
      ),
      h(doc, 'button', { class: 'key quiet sopt-close', type: 'button', 'data-sheet-key': 'close', title: CLOSE_KEY.title }, CLOSE_KEY.text),
    );
    const groups = readout(m, d.now());
    const read = h(doc, 'dl', { class: 'sopt-read' },
      ...groups.map((g) => h(doc, 'div', { class: 'rg' }, ...g.flatMap((l) => [h(doc, 'dt', null, l.label), h(doc, 'dd', l.title ? { title: l.title } : null, l.link ? h(doc, 'button', { class: 'key quiet in-text sopt-link', type: 'button', 'data-sheet-key': 'link', 'data-link': l.link, 'aria-label': `open ${l.title ?? l.value}` }, l.value) : l.value, l.quiet ? h(doc, 'span', { class: 'q' }, l.quiet) : null)]))),
      m.outside ? ledgerEl(doc, m.outside) : null,
      m.orphanMaybeRunning && m.state === 'orphaned' ? h(doc, 'div', { class: 'rg' }, h(doc, 'dt', null, ''), h(doc, 'dd', { class: 'why' }, h(doc, 'span', { class: 'why-l' }, ORPHAN_SENTENCE), h(doc, 'span', { class: 'why-l why-next' }, ORPHAN_NEXT))) : null,
      h(doc, 'div', { class: 'rg rg-id' }, h(doc, 'dt', null, 'id'), h(doc, 'dd', { class: 'id' },
        h(doc, 'span', { class: 'idv', title: m.hsid, 'data-idv': '' }, shortHsid(m.hsid)),
        h(doc, 'button', { class: 'key quiet sopt-copy', type: 'button', 'data-sheet-key': 'copy', 'aria-label': COPY_WORDS.aria }, d.now() < copiedUntil ? COPY_WORDS.done : COPY_WORDS.key))),
    );
    const list = h(doc, 'div', { class: 'sopt-acts' });
    let ruled = false;
    for (const a of acts) {
      if (a.danger && !ruled) {
        ruled = true;
        list.appendChild(h(doc, 'div', { class: 'menu-rule', role: 'separator' }));
      }
      list.appendChild(h(doc, 'button', {
        class: `mode-item${a.id.startsWith('outside-') ? ' outside-verb' : ''}`, type: 'button', 'data-act': a.id, 'aria-label': a.name, 'aria-describedby': describedBy(`sopt-n-${a.id}`, a.long),
        ...(a.kbd ? { 'aria-keyshortcuts': a.kbd } : {}),
        ...(a.busy || a.disabled ? { 'aria-disabled': 'true' } : {}),
        ...(a.busy ? { 'aria-busy': 'true' } : {}),
      }, h(doc, 'span', { class: 'mode-name' }, a.name), a.kbd ? h(doc, 'kbd', { 'aria-hidden': 'true' }, a.kbd) : null, withId(h(doc, 'span', { class: 'mode-note', ...(a.long ? { title: a.long } : {}) }, a.note), `sopt-n-${a.id}`), a.long ? withId(h(doc, 'span', { class: 'sr-only' }, a.long), `sopt-n-${a.id}-l`) : null)); // Mika 825 S9d
      if (a.ruleAfter) list.appendChild(h(doc, 'div', { class: 'menu-rule', role: 'separator' }));
    }
    sheet.append(head as unknown as Node, h(doc, 'div', { class: 'sopt-body' }, read) as unknown as Node, list as unknown as Node, h(doc, 'div', { class: 'sopt-tab', 'aria-hidden': 'true' }) as unknown as Node);
    if (cur) {
      const want = keepFocus === 'close' || keepFocus === 'copy' ? null : focusAfter((keepFocus as ActionId | null) ?? cur.focus, acts);
      cur.focus = want;
      const target = keepFocus === 'close' || keepFocus === 'copy' ? sheet.querySelector<HTMLElement>(`[data-sheet-key="${keepFocus}"]`) : want ? actionEl(want) : null;
      if (keepFocus || !sheet.contains(d.doc.activeElement)) target?.focus({ preventScroll: true });
    }
  }

  function place(): void {
    if (!cur) return;
    const box = (e: Element): { left: number; top: number; right: number; bottom: number } => e.getBoundingClientRect();
    const key = d.rail.querySelector(optSel(cur.hsid));
    const row = key?.closest('.srow') ?? null;
    // the natural height with its borders, rounded up (a fraction of a pixel must never reach the composer)
    const out = placeSheet({ desk: box(d.desk), rail: box(d.rail.closest('.pane') ?? d.rail), centre: box(d.centre), composerTop: Math.floor(box(d.composer).top), headBottom: Math.ceil(box(d.centre.querySelector('.pane-head') ?? d.centre).bottom), row: row ? box(row) : null, railView: box(d.rail), height: Math.ceil(sheet.scrollHeight + sheet.offsetHeight - sheet.clientHeight) });
    sheet.style.left = `${out.left}px`;
    sheet.style.top = `${out.top}px`;
    sheet.style.width = `${out.width}px`;
    sheet.style.maxHeight = `${out.maxHeight}px`;
    const tab = sheet.querySelector<HTMLElement>('.sopt-tab');
    if (tab) {
      tab.hidden = !out.tab;
      if (out.tab) {
        tab.style.top = `${out.tab.top}px`;
        tab.style.height = `${out.tab.height}px`;
      }
    }
    // Mika fix 10: one hairline from the ⋯ key's right edge to the sheet, above the rail's border
    if (out.tab && key) {
      const k = box(key);
      const dk = box(d.desk);
      tether.hidden = false;
      tether.style.left = `${k.right - dk.left}px`;
      tether.style.top = `${Math.round((k.top + k.bottom) / 2 - dk.top)}px`;
      tether.style.width = `${Math.max(0, out.left - (k.right - dk.left))}px`;
    } else tether.hidden = true;
  }

  /** Mika fix 1: a row below the sheet's floor is scrolled into reach first (the list gets room to scroll that far). */
  function reach(): void {
    if (!cur) return;
    const row = d.rail.querySelector(optSel(cur.hsid))?.closest('.srow');
    if (!row) return;
    const floor = d.composer.getBoundingClientRect().top - 8;
    const r = row.getBoundingClientRect();
    if (r.bottom > floor) d.rail.scrollTop += r.bottom - floor + 8;
  }

  function paintRail(): void {
    for (const k of d.rail.querySelectorAll<HTMLElement>('.srow-opt')) {
      const on = !!cur && k.dataset.opt === cur.hsid;
      k.setAttribute('aria-expanded', String(on));
      k.closest('.srow')?.classList.toggle('opts-open', on);
    }
    order = [...d.rail.querySelectorAll<HTMLElement>('button.session-row[data-hsid]')].map((b) => b.dataset.hsid!);
  }

  function repaint(): void {
    paintRail();
    if (!cur) return;
    const m = d.model(cur.hsid);
    if (!m) return close(true);
    render(m);
    place();
  }

  function open(hsid: string, opener: 'opt' | 'row', focusOn: 'first' | 'remove'): void {
    const m = d.model(hsid);
    if (!m) return;
    const acts = actionsFor(m);
    cur = { hsid, opener, at: d.now(), focus: focusOn === 'remove' ? (removeActionOf(acts) ?? acts[0]?.id ?? null) : (acts[0]?.id ?? null) };
    sheet.hidden = false;
    d.rail.classList.add('sopt-room');
    reach();
    paintRail();
    render(m);
    place();
    (cur.focus ? actionEl(cur.focus) : null)?.focus({ preventScroll: true });
  }

  function close(refocus: boolean): void {
    if (!cur) return;
    const was = cur;
    cur = null;
    sheet.hidden = true;
    tether.hidden = true;
    sheet.replaceChildren();
    d.rail.classList.remove('sopt-room');
    paintRail();
    if (!refocus) return;
    const present = (x: string): boolean => !!d.rail.querySelector(rowSel(x));
    const t = returnTarget(was.hsid, order, present);
    if (!t) return;
    const key = t === was.hsid && was.opener === 'opt' ? d.rail.querySelector<HTMLElement>(optSel(t)) : null;
    key?.focus({ preventScroll: true });
    // the ⋯ shows only on hover or focus: when it could not take focus (the pointer is elsewhere), its row does
    if (!key || d.doc.activeElement !== key) d.rail.querySelector<HTMLElement>(rowSel(t))?.focus({ preventScroll: true });
  }

  /**
   * #gui-outside-ledger (Luna 824 §4b): the ledger group, after the permissions group, no box. Intake rows are quiet
   * pressable rows with the time in the gutter (the source in <code>, never a key); `and N more · Show all` unfolds in
   * place; what changed and where it went are plain readout lines.
   */
  function ledgerEl(doc: MiniDoc, o: SheetOutside) {
    return h(doc, 'div', { class: 'rg rg-outside', role: 'group', 'aria-label': LEDGER_LABEL },
      h(doc, 'dt', { class: 'rg-h' }, LEDGER_LABEL), h(doc, 'dd', { class: 'rg-h' }, ''),
      ...o.lines.flatMap((l) => {
        if (l.kind === 'intake') return [h(doc, 'dt', { class: 'oi-t' }, l.time), h(doc, 'dd', { class: 'oi' }, h(doc, 'button', { class: 'oi-row', type: 'button', 'data-sheet-key': 'intake', 'data-intake': String(l.index), 'aria-label': l.name }, h(doc, 'span', { class: 'oi-noun', ...(l.source ? {} : { title: l.sourceTitle }) }, l.noun), l.source ? ' ' : null, l.source ? h(doc, 'code', { class: 'oi-src', title: l.sourceTitle }, l.source) : null, l.via ? h(doc, 'span', { class: 'q' }, l.via) : null))];
        if (l.kind === 'more') return [h(doc, 'dt', null, ''), h(doc, 'dd', { class: 'oi-more' }, l.open ? '' : `and ${l.more} more · `, h(doc, 'button', { class: 'key quiet in-text', type: 'button', 'data-sheet-key': 'outside-all', ...(l.busy ? { 'aria-busy': 'true' } : {}), 'aria-expanded': String(l.open) }, l.busy ? SHOW_ALL.busy : l.open ? SHOW_ALL.open : SHOW_ALL.closed))];
        // Luna D9 §6a: the `written` line's quiet Review… opens the review view
        return [h(doc, 'dt', l.labelTitle ? { title: l.labelTitle } : null, l.label), h(doc, 'dd', l.title ? { title: l.title } : null, l.value, l.review ? ' ' : null, l.review ? h(doc, 'button', { class: 'key quiet in-text', type: 'button', 'data-sheet-key': 'review' }, WRITTEN_REVIEW) : null)];
      }),
    );
  }

  const guarded = (id: ActionId): boolean => (id === 'stop' || id === 'stop-remove') && !!cur && d.now() - cur.at < STOP_GUARD_MS;
  function run(id: ActionId, e: Event): void {
    if (!cur || id === 'stopping' || guarded(id)) return;
    if (actionEl(id)?.getAttribute('aria-disabled') === 'true') return; // #gui-outside-ledger: a verb that isn't available
    d.act(id, cur.hsid, e);
  }

  async function copy(): Promise<void> {
    if (!cur) return;
    const id = cur.hsid;
    const done = (): void => {
      copiedUntil = d.now() + COPIED_MS;
      d.say(COPY_WORDS.said);
      repaint();
      if (copiedTimer) clearTimeout(copiedTimer);
      copiedTimer = setTimeout(repaint, COPIED_MS + 20);
    };
    try {
      if (!navigator.clipboard?.writeText) throw new Error('no clipboard');
      await navigator.clipboard.writeText(id);
      done();
    } catch {
      // no clipboard (or refused): the id is selected for ⌘C, said so
      const v = sheet.querySelector<HTMLElement>('[data-idv]');
      if (v) {
        v.textContent = id;
        const r = d.doc.createRange();
        r.selectNodeContents(v);
        const sel = d.doc.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(r);
      }
      d.say(COPY_WORDS.selected);
    }
  }

  sheet.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const k = (t.closest('[data-sheet-key]') as HTMLElement | null)?.dataset.sheetKey;
    if (k === 'close') return close(true);
    if (k === 'copy') return void copy();
    if (cur && (k === 'intake' || k === 'outside-all' || k === 'link' || k === 'review')) {
      const el = t.closest('[data-sheet-key]') as HTMLElement;
      return d.outside?.(k === 'outside-all' ? 'all' : k, cur.hsid, e, el.dataset.intake ?? el.dataset.link ?? '');
    }
    const a = (t.closest('[data-act]') as HTMLElement | null)?.dataset.act as ActionId | undefined;
    if (a && (e as MouseEvent).detail <= 1) run(a, e);
  });
  sheet.addEventListener('keydown', (e) => {
    if (!cur) return;
    if (e.key === 'Tab') return trapTab(sheet, e);
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      return close(true);
    }
    const acts = [...sheet.querySelectorAll<HTMLElement>('[data-act]')];
    const at = acts.indexOf((d.doc.activeElement as HTMLElement | null)?.closest('[data-act]') as HTMLElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = acts[(at + (e.key === 'ArrowDown' ? 1 : acts.length - 1) + (at < 0 && e.key === 'ArrowUp' ? 1 : 0)) % acts.length];
      return next?.focus();
    }
    if (e.key === 'F2') {
      e.preventDefault();
      return run('rename', e);
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      const rm = removeActionOf(actionsFor(d.model(cur.hsid)!));
      if (!rm) return;
      // Mika fix 5: Delete only moves focus to the remove verb; it acts only from that verb itself
      if (acts[at]?.dataset.act === rm) return run(rm, e);
      return actionEl(rm)?.focus();
    }
  });
  // Mika fix 3: a press outside closes the sheet and does nothing else
  d.doc.addEventListener('pointerdown', (e) => {
    if (!cur || sheet.contains(e.target as Node)) return;
    e.preventDefault();
    e.stopPropagation();
    swallowClick = true;
    // the second press of a double click on the ⋯ that just opened it keeps it open (Mika fix 3: detail > 1 is ignored)
    const own = (e.target as HTMLElement | null)?.closest?.('[data-opt]') as HTMLElement | null;
    if (own?.dataset.opt === cur.hsid && d.now() - cur.at < DOUBLE_MS) return;
    close(true);
  }, true);
  d.doc.addEventListener('mousedown', (e) => {
    if (swallowClick) e.preventDefault(); // the press moves no focus and starts no text selection
  }, true);
  for (const type of ['click', 'contextmenu', 'dblclick'] as const)
    d.doc.addEventListener(type, (e) => {
      if (!swallowClick) return;
      e.preventDefault();
      e.stopPropagation();
      if (type !== 'contextmenu') swallowClick = false;
    }, true);
  d.doc.addEventListener('pointerup', () => setTimeout(() => (swallowClick = false), 0), true);
  d.rail.addEventListener('scroll', () => place(), { passive: true });
  d.doc.defaultView?.addEventListener('resize', () => place());

  return { open, close, isOpen: () => !!cur, hsid: () => cur?.hsid ?? null, repaint };
}

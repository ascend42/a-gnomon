/**
 * #gui-session-hide (8.2:session-hide): the pure core (core/hide.ts) with an injected clock, the store fold
 * (status.sessionsHidden is the authority as of status.log.seq; newer session.hidden / session.open rows go over it),
 * cards and counts never filtered by hidden, and the page wiring by source read. Real input is in
 * session-hide-browser.test.ts.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BLOCK_SAFE_COMMANDS, BLOCK_UNSAFE_COMMANDS, GUI_COMMANDS } from '../src/core/commands.js';
import { hideRequest, isRemoveKey, matchesSearch, planRemove, RemovedLines, removedNote, removeLabel, showRemovedLabel, StopThenHide, UNDO_MS } from '../src/core/hide.js';
import { GuiStore, isLiveState, type Row } from '../src/core/store.js';

const H1 = 'hsid:v1:01J00000000000000000000001';
const H2 = 'hsid:v1:01J00000000000000000000002';
const H3 = 'hsid:v1:01J00000000000000000000003';
const KERNEL = 'p:abcdefgh/kernel';
let seq = 0;
const row = (kind: string, hsid: string, payload: Record<string, unknown>, repo = 'repo:aa'): Row => ({ seq: ++seq, view: 'full', event: { kind, at: '2026-11-28T10:00:00.000Z', principal: KERNEL, session: hsid, payload: { hsid, ...payload }, scope: { repo } } }) as unknown as Row;
const opened = (hsid: string) => row('session.open', hsid, { by: 'p:abcdefgh/founder', cwd: '/x' });
const exited = (hsid: string) => row('session.exited', hsid, { reason: 'stopped', code: 0 });
const hid = (hsid: string, hidden: boolean) => row('session.hidden', hsid, { hidden });
const card = (hsid: string, id: string) => row('approval.request', hsid, { card: { cardId: id, kind: 'permission', lines: ['x'], decisions: ['allow', 'deny'], hsid } });
function store(rows: Row[]): GuiStore {
  const s = new GuiStore();
  s.apply(rows);
  return s;
}
const hsidsOf = (s: GuiStore, o = {}): string[] => s.groups(o).flatMap((g) => g.sessions.map((x) => x.hsid)).sort();

describe('core/hide.ts', () => {
  it('the request is log.append request.session.hide{hsid, hidden}', () => {
    expect(hideRequest(H1, true)).toEqual({ kind: 'request.session.hide', payload: { hsid: H1, hidden: true } });
    expect(hideRequest(H1, false)).toEqual({ kind: 'request.session.hide', payload: { hsid: H1, hidden: false } });
  });
  it('one press: an ended, failed or orphaned row hides at once; a live row is stop-then-hide; a hidden row does nothing', () => {
    for (const st of ['ended', 'failed', 'orphaned', 'refused']) expect(planRemove({ state: st }, isLiveState)).toEqual({ kind: 'hide' });
    for (const st of ['open', 'idle', 'streaming']) expect(planRemove({ state: st }, isLiveState)).toEqual({ kind: 'stop-then-hide' });
    expect(planRemove({ state: 'ended', hidden: true }, isLiveState)).toEqual({ kind: 'none' });
    expect(removeLabel(true).text).toBe('stop and remove');
    expect(removeLabel(false).aria('Fix it')).toBe('Remove Fix it from the sidebar');
  });
  it(`the undo line stands ${UNDO_MS} ms from the press (injected clock), then goes; due() names the next repaint`, () => {
    let now = 1_000;
    const l = new RemovedLines(() => now);
    l.mark(H1);
    now += 3_000;
    l.mark(H2);
    expect(l.showing(H1)).toBe(true);
    expect(l.due()).toBe(UNDO_MS - 3_000);
    now += UNDO_MS - 3_000 - 1;
    expect(l.showing(H1)).toBe(true);
    now += 1;
    expect(l.showing(H1)).toBe(false);
    expect(l.showing(H2)).toBe(true);
    expect(l.due()).toBe(3_000);
    l.clear(H2); // Undo
    expect(l.showing(H2)).toBe(false);
    expect(l.due()).toBeNull();
  });
  it('Stop and remove: a waiting session is handed back once it is no longer live, once; an unknown one is forgotten', () => {
    const w = new StopThenHide();
    const st = new Map<string, string>([[H1, 'idle'], [H2, 'streaming']]);
    w.add(H1);
    w.add(H2);
    w.add(H3);
    expect(w.ended((h) => st.get(h), isLiveState)).toEqual([]);
    expect(w.has(H3)).toBe(false);
    st.set(H1, 'ended');
    expect(w.ended((h) => st.get(h), isLiveState)).toEqual([H1]);
    expect(w.ended((h) => st.get(h), isLiveState)).toEqual([]);
    w.cancel(H2);
    st.set(H2, 'ended');
    expect(w.ended((h) => st.get(h), isLiveState)).toEqual([]);
  });
  it('search leaves a hidden session out unless "Show removed" is on', () => {
    expect(matchesSearch({ hsid: H1, hidden: true }, 'billing', 'Totals', '', false)).toBe(false);
    expect(matchesSearch({ hsid: H1, hidden: true }, 'billing', 'Totals', 'tot', false)).toBe(false);
    expect(matchesSearch({ hsid: H1, hidden: true }, 'billing', 'Totals', 'tot', true)).toBe(true);
    expect(matchesSearch({ hsid: H1 }, 'billing', 'Totals', 'bill', false)).toBe(true);
    expect(matchesSearch({ hsid: H1 }, 'billing', 'Totals', 'zzz', false)).toBe(false);
  });
  it('Delete or Backspace on a focused row button only: never in the rename input, search or any field, never with a modifier or a held key', () => {
    const rowBtn = { tagName: 'BUTTON', dataset: { hsid: H1 } };
    expect(isRemoveKey({ key: 'Delete' }, rowBtn)).toBe(true);
    expect(isRemoveKey({ key: 'Backspace' }, rowBtn)).toBe(true);
    for (const t of [{ tagName: 'INPUT', dataset: { hsid: H1 } }, { tagName: 'TEXTAREA' }, { tagName: 'BUTTON', dataset: {} }, { tagName: 'DIV', isContentEditable: true }, null]) expect(isRemoveKey({ key: 'Backspace' }, t as never)).toBe(false);
    for (const m of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }, { shiftKey: true }, { repeat: true }, { isComposing: true }]) expect(isRemoveKey({ key: 'Delete', ...m }, rowBtn)).toBe(false);
    expect(isRemoveKey({ key: 'x' }, rowBtn)).toBe(false);
  });
  it('Aegis 6: a removed orphan the kernel could not stop says "may still be running"; "Show removed (N)"', () => {
    expect(removedNote({ state: 'orphaned', orphanMaybeRunning: true })).toBe('may still be running');
    expect(removedNote({ state: 'orphaned', orphanMaybeRunning: false })).toBe('');
    expect(removedNote({ state: 'ended' })).toBe('');
    expect(showRemovedLabel(false, 3)).toBe('Show removed (3)');
    expect(showRemovedLabel(true, 3)).toBe('Hide removed (3)');
  });
});

describe('the store fold', () => {
  it('a session.hidden row leaves the session out of groups() unless includeHidden; hidden:false brings it back (Undo / Restore round trip)', () => {
    const s = store([opened(H1), exited(H1), opened(H2)]);
    expect(hsidsOf(s)).toEqual([H1, H2]);
    s.apply([hid(H1, true)]);
    expect(s.isHidden(H1)).toBe(true);
    expect(hsidsOf(s)).toEqual([H2]);
    expect(hsidsOf(s, { includeHidden: true })).toEqual([H1, H2]);
    expect(s.groups({ includeHidden: true }).flatMap((g) => g.sessions).find((x) => x.hsid === H1)!.hidden).toBe(true);
    expect(s.hiddenCount()).toBe(1);
    s.apply([hid(H1, false)]);
    expect(hsidsOf(s)).toEqual([H1, H2]);
    expect(s.hiddenCount()).toBe(0);
  });
  it('Aegis 2: a later session.open (a resume) clears hidden', () => {
    const s = store([opened(H1), exited(H1), hid(H1, true)]);
    s.apply([opened(H1)]);
    expect(s.isHidden(H1)).toBe(false);
  });
  it('Aegis 3: a hidden session\'s cards stay in the stack and the counts, and its row\'s pending still counts them', () => {
    const s = store([opened(H1), card(H1, 'card:01J0000000000000000000000A'), exited(H1), hid(H1, true)]);
    expect(s.stack().map((c) => c.cardId)).toEqual(['card:01J0000000000000000000000A']);
    expect(s.visibleCardCount()).toBe(1);
    expect(s.groups({ includeHidden: true })[0]!.sessions[0]!.pending).toBe(1);
  });
  it('Aegis 4: status.sessionsHidden is the authority as of status.log.seq; only NEWER rows go over it (an evicted entry never comes back from an old row)', () => {
    const s = store([opened(H1), exited(H1), hid(H1, true), opened(H2), exited(H2)]);
    // the kernel evicted H1's entry with its owner: its status no longer names it, as of the head
    s.setHiddenStatus([], s.head);
    expect(s.isHidden(H1)).toBe(false);
    // the authority names H2 (hidden from another tab), as of the head
    s.setHiddenStatus([H2], s.head);
    expect(s.isHidden(H2)).toBe(true);
    // a newer row goes over it
    s.apply([hid(H2, false)]);
    expect(s.isHidden(H2)).toBe(false);
    // junk in the status list is dropped
    s.setHiddenStatus(['nope', 7, H1], s.head);
    expect(s.isHidden(H1)).toBe(true);
    expect(s.hiddenCount()).toBe(1);
  });
  it('Aegis 6: the session.orphaned row says whether the orphan may still be running', () => {
    const o = (probe: string, action: string) => row('session.orphaned', H1, { probe, action, pid: 1, pgid: 1, spawnId: 'x', fidelity: 'full' });
    expect(store([opened(H1), o('stale-boot', 'none')]).sessions.get(H1)!.orphanMaybeRunning).toBe(true);
    expect(store([opened(H1), o('unattributable', 'none')]).sessions.get(H1)!.orphanMaybeRunning).toBe(true);
    expect(store([opened(H1), o('alive', 'stop')]).sessions.get(H1)!.orphanMaybeRunning).toBe(false);
    expect(store([opened(H1), o('gone', 'none')]).sessions.get(H1)!.orphanMaybeRunning).toBe(false);
  });
  it('a malformed session.hidden row is ignored', () => {
    const s = store([opened(H1), exited(H1), row('session.hidden', H1, { hidden: 'yes' })]);
    expect(s.isHidden(H1)).toBe(false);
  });
});

describe('page wiring (source read)', () => {
  const app = readFileSync(new URL('../src/ui/app.ts', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../static/index.html', import.meta.url), 'utf8');
  it('the palette has "Remove from sidebar", and no block can press it', () => {
    expect(GUI_COMMANDS.find((c) => c.id === 'session.remove')?.title).toBe('Remove from sidebar');
    expect(BLOCK_SAFE_COMMANDS).not.toContain('session.remove');
    expect(BLOCK_UNSAFE_COMMANDS).toContain('session.remove');
    expect(app).toContain("else if (id === 'session.remove') void removeSession(focused, trusted, false);");
  });
  it('every send is a trusted gesture; Delete never runs while renaming; the status authority is read after every status', () => {
    expect(app).toMatch(/async function sendHide\(hsid: string, hidden: boolean, trusted: boolean\): Promise<boolean> \{\n {2}if \(!trusted\) return false;/);
    expect(app).toContain('if (!renaming && isRemoveKey(e as KeyboardEvent, e.target as HTMLElement))');
    expect(app.match(/hiddenFromStatus\(status\);/g)?.length).toBe(2);
    expect(app).toContain("store.setHiddenStatus(st?.sessionsHidden, lg?.seq);");
  });
  it('the header line and its Restore key exist; no confirm dialog is used', () => {
    expect(html).toContain('id="chead-removed"');
    expect(html).toContain('>Removed from the sidebar<');
    expect(html).toContain('id="chead-restore"');
    const hide = app.slice(app.indexOf('/* ── #gui-session-hide: remove a session'), app.indexOf('/* ── #gui-session-rename'));
    expect(hide).not.toMatch(/confirm\(|showModal|alertdialog/);
  });
});

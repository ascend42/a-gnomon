/**
 * #gui-session-options (T-2026-11-29-005): the session sheet's words, head states, readout, actions by state, the
 * focus rules and the placement clamp (core/session-options.ts), and the store's "new" word and fields.
 */
import { describe, expect, it } from 'vitest';
import { actionsFor, focusAfter, headState, ORPHAN_NEXT, ORPHAN_SENTENCE, outsidePress, sheetClock, placeSheet, readout, removeActionOf, returnTarget, ROW_KEY, sessionUsageOf, shortHsid, STOP_GUARD_MS, type SheetSession } from '../src/core/session-options.js';
import { GuiStore, sessionNote, stateWord } from '../src/core/store.js';

const HS = 'hsid:v1:01JDX4T9ABCDEFGHJKMNA79FC0';
const base = (o: Partial<SheetSession> = {}): SheetSession => ({
  hsid: HS, title: 'Fix the build', fullTitle: 'Fix the build', project: 'a-paradigm', hue: 2, state: 'idle', live: true, backend: 'claude-code', hidden: false, orphanMaybeRunning: false, stopping: false,
  cwd: '/Users/x/a-paradigm', worktree: null, branch: null, model: 'opus', endpoint: null, tier: null, runMode: 'ask', openedAt: '2026-11-29T14:02:00.000Z', lastAt: '2026-11-29T15:11:00.000Z', turns: 4, usage: null, boardTitle: null, tools: false, ...o,
});
const ids = (s: SheetSession) => actionsFor(s).map((a) => a.id);
const NOW = Date.parse('2026-11-29T15:14:00.000Z');

describe('every state: head and actions', () => {
  it('live claude: Open chat, Open board, Rename, then Stop and Stop and remove (Delete)', () => {
    const s = base();
    expect(headState(s)).toEqual({ mark: '●', word: 'idle', tone: 'plain' });
    expect(headState(base({ state: 'streaming' })).word).toBe('streaming');
    expect(ids(s)).toEqual(['open-chat', 'open-board', 'rename', 'stop', 'stop-remove']);
    const a = actionsFor(s);
    expect(a.find((x) => x.id === 'stop')).toMatchObject({ name: 'Stop', note: 'ends the run · the chat stays, under Past', danger: true });
    // Mika fix 2: the undo it promises is the one it has
    expect(a.find((x) => x.id === 'stop-remove')).toMatchObject({ name: 'Stop and remove', note: 'ends the run, then takes it out of the sidebar · you can show it again', kbd: 'Delete' });
    expect(a.find((x) => x.id === 'rename')).toMatchObject({ name: 'Rename', note: 'give it a name of your own', kbd: 'F2' });
  });
  it('Mika fix 12: Open board names its result', () => {
    expect(actionsFor(base({ boardTitle: 'auth handoff' })).find((x) => x.id === 'open-board')!.note).toBe('opens auth handoff › board');
    expect(actionsFor(base()).find((x) => x.id === 'open-board')!.note).toBe('starts a new dimension');
  });
  it('new (opened, no turn yet): "◐ new"; Stop says it ends it before its first turn; no board', () => {
    const s = base({ state: 'open' });
    expect(headState(s)).toEqual({ mark: '◐', word: 'new', tone: 'plain' });
    expect(ids(s)).toEqual(['open-chat', 'rename', 'stop', 'stop-remove']);
    expect(actionsFor(s).find((x) => x.id === 'stop')!.note).toBe('ends it before its first turn');
    expect(actionsFor(s).find((x) => x.id === 'stop-remove')!.note).toContain('you can show it again');
  });
  it('stopping: the head says "◐ stopping" (Mika fix 9), Stopping… holds Stop’s slot (busy), Stop and remove stays', () => {
    const s = base({ stopping: true });
    expect(headState(s)).toEqual({ mark: '◐', word: 'stopping', tone: 'plain' });
    expect(ids(s)).toEqual(['open-chat', 'open-board', 'rename', 'stopping', 'stop-remove']);
    expect(actionsFor(s).find((x) => x.id === 'stopping')).toMatchObject({ name: 'Stopping…', note: 'waiting for the session to end', busy: true });
  });
  it('ended and failed: Open chat, Open board, Rename, then Remove (Delete)', () => {
    for (const st of ['ended', 'stopped', 'failed']) {
      const s = base({ state: st, live: false });
      expect(ids(s)).toEqual(['open-chat', 'open-board', 'rename', 'remove']);
      expect(actionsFor(s).find((x) => x.id === 'remove')).toMatchObject({ name: 'Remove', note: 'takes it out of the sidebar · cards stay · Undo for 8 s', kbd: 'Delete' });
    }
    expect(headState(base({ state: 'ended', live: false }))).toEqual({ mark: '○', word: 'ended', tone: 'plain' });
    expect(headState(base({ state: 'failed', live: false }))).toEqual({ mark: '✕', word: 'failed', tone: 'fail' });
  });
  it('removed: Restore first (not a danger verb), then Open chat and Rename; " · removed" in the head', () => {
    const s = base({ state: 'ended', live: false, hidden: true });
    expect(ids(s)).toEqual(['restore', 'open-chat', 'rename']);
    expect(actionsFor(s)[0]).toEqual({ id: 'restore', name: 'Restore', note: 'puts it back in the sidebar' });
    expect(headState(s).word).toBe('ended · removed');
  });
  it('orphan: "◆ orphaned" in --warn-ink; its sentence has a next step (Mika fix 11)', () => {
    expect(headState(base({ state: 'orphaned', live: false, hidden: true }))).toEqual({ mark: '◆', word: 'orphaned · removed', tone: 'warn' });
    // Mika D: two lines, the next step on its own; never a pid
    expect(ORPHAN_SENTENCE).toBe('May still be running. Gnomon lost track of it when it restarted, so it couldn’t stop it.');
    expect(ORPHAN_NEXT).toBe('next: nothing here can stop it. If it’s still working, quit its claude process in Activity Monitor.');
    expect(`${ORPHAN_SENTENCE}${ORPHAN_NEXT}`).not.toMatch(/\bpid\b|\d{3,}/);
  });
  it('live local: Tools and memory… replaces Open board; endpoint and tier in the readout', () => {
    const s = base({ backend: 'local', tools: true, model: 'qwen2.5-coder:14b', endpoint: 'ollama', tier: 2 });
    expect(ids(s)).toEqual(['open-chat', 'tools', 'rename', 'stop', 'stop-remove']);
    expect(actionsFor(s)[1]).toMatchObject({ name: 'Tools and memory…', note: 'this local session’s tools, servers, pins and memory' });
    const lines = readout(s, NOW).flat();
    expect(lines.find((l) => l.label === 'model')).toMatchObject({ value: 'qwen2.5-coder:14b', quiet: ' · local model' });
    expect(lines.find((l) => l.label === 'tools')!.value).toBe('tier 2');
    expect(lines.find((l) => l.label === 'endpoint')!.value).toBe('ollama');
  });
  it('the row key: one ⋯ named per row, its title says Control-click (Mika fix 6)', () => {
    expect(ROW_KEY).toEqual({ glyph: '⋯', aria: expect.any(Function), title: 'Session options (Control-click)' });
    expect(ROW_KEY.aria('Fix the build')).toBe('Options for Fix the build');
  });
});

describe('the readout', () => {
  it('groups by where / how / when; branch and worktree only when known; run mode only while live; tokens only from K2', () => {
    const g = readout(base({ worktree: '/w/panel', branch: 'fix/panel', usage: { tokens: 184210, input: 160950, output: 23260 } }), NOW);
    expect(g.map((x) => x.map((l) => l.label))).toEqual([['folder', 'worktree', 'branch'], ['model', 'run mode'], ['started', 'last', 'turns', 'tokens']]);
    const flat = g.flat();
    expect(flat.find((l) => l.label === 'model')).toMatchObject({ value: 'opus', quiet: ' · claude' });
    expect(flat.find((l) => l.label === 'started')).toMatchObject({ value: sheetClock('2026-11-29T14:02:00.000Z', NOW), quiet: ' · 1h 12m ago' });
    expect(flat.find((l) => l.label === 'last')).toMatchObject({ value: sheetClock('2026-11-29T15:11:00.000Z', NOW), quiet: ' · 3m ago' });
    expect(flat.find((l) => l.label === 'tokens')).toMatchObject({ value: '184,210', quiet: ' · in 160,950 + out 23,260' });
    const bare = readout(base({ live: false, state: 'ended', lastAt: '2026-11-29T14:40:00.000Z' }), NOW).flat();
    expect(bare.map((l) => l.label)).toEqual(['folder', 'model', 'started', 'last', 'turns']);
    expect(bare.find((l) => l.label === 'started')!.quiet).toBe(' · ran 38m');
  });
  it('Mika C: times are LOCAL: hh:mm today, Mon D hh:mm another day, the year only when not this one', () => {
    const local = (y: number, mo: number, d: number, h: number, mi: number): string => new Date(y, mo, d, h, mi).toISOString();
    const now = new Date(2026, 10, 29, 15, 14).getTime();
    expect(sheetClock(local(2026, 10, 29, 9, 5), now)).toBe('09:05');
    expect(sheetClock(local(2026, 10, 27, 23, 40), now)).toBe('Nov 27 23:40');
    expect(sheetClock(local(2025, 0, 3, 7, 0), now)).toBe('Jan 3 2025 07:00');
    expect(sheetClock('nope', now)).toBe('');
  });
  it('the id: first 8 and last 6 of the ULID', () => {
    expect(shortHsid(HS)).toBe('hsid:v1:01JDX4T9…A79FC0');
  });
  it('K2 usage only from the kernel’s status.sessions.list, never guessed', () => {
    expect(sessionUsageOf({ sessions: { n: 0, list: [{ hsid: HS, usage: { tokens: 3, input: 2, output: 1 } }] } }, HS)).toEqual({ tokens: 3, input: 2, output: 1 });
    expect(sessionUsageOf({ sessions: { n: 0 } }, HS)).toBeNull();
    expect(sessionUsageOf({ sessions: { list: [{ hsid: HS, usage: { tokens: -1, input: 0, output: 0 } }] } }, HS)).toBeNull();
  });
});

describe('focus and presses', () => {
  it('Delete goes to the remove verb; when it leaves, focus goes to the one that took its slot', () => {
    expect(removeActionOf(actionsFor(base()))).toBe('stop-remove');
    expect(removeActionOf(actionsFor(base({ state: 'ended', live: false })))).toBe('remove');
    expect(removeActionOf(actionsFor(base({ hidden: true, live: false, state: 'ended' })))).toBeNull();
    const ended = actionsFor(base({ state: 'ended', live: false }));
    expect(focusAfter('stop-remove', ended)).toBe('remove');
    expect(focusAfter('stopping', ended)).toBe('remove');
    expect(focusAfter('stop', actionsFor(base({ stopping: true })))).toBe('stopping');
    expect(focusAfter('rename', ended)).toBe('rename');
  });
  it('a press outside only closes; focus returns by hsid, else the next row, else the one before', () => {
    expect(outsidePress(false)).toBe('close-only');
    expect(outsidePress(true)).toBe('keep');
    const has = (xs: string[]) => (h: string) => xs.includes(h);
    expect(returnTarget('b', ['a', 'b', 'c'], has(['a', 'b', 'c']))).toBe('b');
    expect(returnTarget('b', ['a', 'b', 'c'], has(['a', 'c']))).toBe('c');
    expect(returnTarget('c', ['a', 'b', 'c'], has(['a']))).toBe('a');
    expect(returnTarget('z', ['a'], has(['a']))).toBeNull();
  });
  it('Stop is ignored for the sheet’s first 0.5 s', () => {
    expect(STOP_GUARD_MS).toBe(500);
  });
});

describe('the clamp (Mika fix 1)', () => {
  // the 1024×768 desk as rendered: rail 0–260, centre 260–684, stack 684–1024; composer top at 700, send key 600–650 × 715–743
  const desk = { left: 0, top: 40, right: 1024, bottom: 768 };
  const rail = { left: 0, top: 40, right: 260, bottom: 768 };
  const centre = { left: 260, top: 40, right: 684, bottom: 768 };
  it('a low row never puts the sheet over the composer (send key) nor over the stack', () => {
    for (const rowTop of [60, 255, 400, 690]) {
      const o = placeSheet({ desk, rail, centre, composerTop: 700, row: { left: 0, top: rowTop, right: 260, bottom: rowTop + 28 }, railView: rail, height: 520 });
      const bottom = desk.top + o.top + Math.min(520, o.maxHeight);
      expect(bottom, `row at ${rowTop}`).toBeLessThanOrEqual(700 - 8);
      expect(o.left + o.width).toBeLessThanOrEqual(centre.right - 10);
      expect(o.top).toBeGreaterThanOrEqual(8);
    }
  });
  it('Mika A: the top never rises above the chat head’s bottom + 8 (its keys end at y≈84 at 1024)', () => {
    for (const rowTop of [44, 60, 90]) {
      const o = placeSheet({ desk, rail, centre, composerTop: 700, headBottom: 84, row: { left: 0, top: rowTop, right: 260, bottom: rowTop + 28 }, railView: rail, height: 520 });
      expect(desk.top + o.top, `row at ${rowTop}`).toBeGreaterThanOrEqual(84 + 8);
      expect(desk.top + o.top + Math.min(520, o.maxHeight)).toBeLessThanOrEqual(700 - 8);
    }
  });
  it('left = rail + 10, width at most 344; the tab sits on its row, hidden when the row is out of view', () => {
    const o = placeSheet({ desk, rail, centre: { ...centre, right: 900 }, composerTop: 700, row: { left: 0, top: 100, right: 260, bottom: 128 }, railView: rail, height: 300 });
    expect(o).toMatchObject({ left: 270, width: 344, top: 48, tab: { top: 12, height: 28 } });
    expect(placeSheet({ desk, rail, centre, composerTop: 700, row: { left: 0, top: 10, right: 260, bottom: 38 }, railView: { ...rail, top: 50 }, height: 300 }).tab).toBeNull();
  });
});

describe('the store: "new" and the sheet’s fields', () => {
  it('sessionNote says "new" for an opened session with no turn yet, never the raw "open"', () => {
    expect(stateWord('open')).toBe('new');
    expect(sessionNote({ state: 'open', pending: 0 })).toEqual({ text: 'new', tone: 'plain' });
    expect(sessionNote({ state: 'idle', pending: 0 }).text).toBe('idle');
  });
  it('folds worktree and K1 branch from session.open, lastAt and turns from its rows', () => {
    const st = new GuiStore();
    st.apply([
      { seq: 1, kind: 'session.open', session: HS, at: '2026-11-29T14:02:00.000Z', payload: { hsid: HS, cwd: '/r', worktree: '/w', branch: 'fix/panel', backend: 'claude-code' } },
      { seq: 2, kind: 'turn.result', session: HS, at: '2026-11-29T14:05:00.000Z', payload: { hsid: HS } },
      { seq: 3, kind: 'turn.result', session: HS, at: '2026-11-29T14:09:00.000Z', payload: { hsid: HS } },
    ] as never);
    expect(st.sessions.get(HS)).toMatchObject({ worktree: '/w', branch: 'fix/panel', lastAt: '2026-11-29T14:09:00.000Z', turns: 2 });
    st.apply([{ seq: 4, kind: 'session.open', session: HS, at: '2026-11-29T15:00:00.000Z', payload: { hsid: HS, cwd: '/r', branch: 'bad name' } }] as never);
    expect(st.sessions.get(HS)!.branch).toBeNull();
  });
});

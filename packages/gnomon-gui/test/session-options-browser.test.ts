/**
 * #gui-session-options (T-2026-11-29-005) in a REAL Chrome over the preview kernel (skipped on CI unless
 * GNOMON_BROWSER_TESTS=1). Real (trusted) pointer and key input: ⇧F10 and the ContextMenu key open the sheet on its
 * first verb, Esc closes it and focus goes back; a press outside closes it and does nothing else; a rail repaint keeps
 * it open with its focus; the 1024×768 clamp keeps it off the send key and the stack; copy; the head of every state.
 * With GNOMON_SHOTS_DIR set it saves the sheet day and night at 1280 and 1024, for Mika.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs dev script (no types)
import { findChrome, shootLeaf } from '../scripts/board-leaf-shots.mjs';
// @ts-expect-error plain .mjs dev script (no types)
import { fixtureUrl, startPreview } from '../scripts/preview.mjs';
import { hsidOf, REMOVED_ORPHAN } from '../src/preview/fixtures.js';

const SHOTS = process.env.GNOMON_SHOTS_DIR ?? '';
const keep = (name: string, png: Buffer): void => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  writeFileSync(path.join(SHOTS, `so-${name}.png`), png);
};
const chrome = findChrome() as string | null;
const ASKED = process.env.GNOMON_BROWSER_TESTS === '1';
const PAST = hsidOf('past neurons tend');
const ATELIER = hsidOf('active atelier');
const WARPLINE = hsidOf('active warpline');
const row = (h: string): string => `#session-list button[data-hsid="${h}"]`;
const opt = (h: string): string => `#session-list [data-opt="${h}"]`;
const act = (id: string): string => `#session-options [data-act="${id}"]`;
const sheet = `(() => { const s = document.getElementById('session-options'); const a = document.activeElement; return { open: !s.hidden, head: s.querySelector('.sopt-state')?.textContent ?? null, title: s.querySelector('.sopt-title')?.textContent ?? null, acts: [...s.querySelectorAll('[data-act]')].map((b) => b.dataset.act), labels: [...s.querySelectorAll('.sopt-read dt')].map((x) => x.textContent), focus: a?.dataset?.act ?? a?.dataset?.opt ?? a?.dataset?.hsid ?? null, focusKind: a?.dataset?.act ? 'act' : a?.dataset?.opt ? 'opt' : a?.dataset?.hsid ? 'row' : 'other', expanded: [...document.querySelectorAll('#session-list .srow-opt[aria-expanded="true"]')].map((k) => k.dataset.opt) }; })()`;
const focusedSession = `document.querySelector('#session-list .session-row.active')?.dataset.hsid ?? null`;

describe.skipIf(!ASKED)('#gui-session-options in a real Chrome', () => {
  let p: { url: string; close: () => Promise<void> };
  beforeAll(async () => {
    expect(chrome, 'GNOMON_BROWSER_TESTS=1 and no Chrome on this host (set GNOMON_CHROME to its path)').not.toBeNull();
    p = await startPreview({ port: 0 });
  }, 60_000);
  afterAll(() => p.close());
  const real = async (actions: unknown[], o: { theme?: 'day' | 'night'; width?: number; height?: number; shot?: string } = {}): Promise<Record<string, any>> => {
    const r = (await shootLeaf({ chrome, url: fixtureUrl(p.url, 'sessions-removed', o.theme ?? 'day', 'off'), width: o.width ?? 1280, height: o.height ?? 800, timeoutMs: 90_000, actions })) as { png: Buffer; acted: Record<string, unknown> };
    if (o.shot) keep(o.shot, r.png);
    return r.acted;
  };

  it('⇧F10 on a row opens the sheet on its first verb; Esc closes it and focus goes back to the row; ContextMenu on ⋯ opens it, Esc returns to ⋯', async () => {
    const a = await real([
      { read: `(document.querySelector('${row(ATELIER)}').focus(), 1)`, as: 'f' },
      { key: 'F10', shift: true }, { wait: 200 }, { read: sheet, as: 'opened' },
      { key: 'Tab' }, { key: 'Tab' }, { key: 'Tab' }, { key: 'Tab' }, { key: 'Tab' }, { key: 'Tab' }, { key: 'Tab' }, { key: 'Tab' }, { read: sheet, as: 'tabbed' },
      { key: 'Escape' }, { wait: 150 }, { read: sheet, as: 'closed' },
      { move: row(ATELIER) }, { read: `(document.querySelector('${opt(ATELIER)}').focus(), 1)`, as: 'g' },
      { key: 'ContextMenu' }, { wait: 200 }, { read: sheet, as: 'menu' },
      { key: 'Escape' }, { wait: 150 }, { read: sheet, as: 'back' },
    ]);
    expect(a.opened).toMatchObject({ open: true, focus: 'open-chat', focusKind: 'act', expanded: [ATELIER] });
    expect(a.tabbed.open).toBe(true);
    expect(a.tabbed.focusKind).not.toBe('row'); // Tab stays inside (trapTab)
    expect(a.closed).toMatchObject({ open: false, focus: ATELIER, focusKind: 'row', expanded: [] });
    expect(a.menu).toMatchObject({ open: true, focus: 'open-chat' });
    expect(a.back).toMatchObject({ open: false, focus: ATELIER, focusKind: 'opt' });
  }, 120_000);

  it('a press outside closes the sheet and does nothing else: the other row is neither opened nor focused', async () => {
    const a = await real([
      { read: focusedSession, as: 'before' },
      { move: row(ATELIER) }, { press: opt(ATELIER) }, { wait: 200 },
      { press: row(WARPLINE) }, { wait: 300 },
      { read: sheet, as: 'after' }, { read: focusedSession, as: 'focused' },
      { move: row(ATELIER) }, { press: opt(ATELIER) }, { wait: 500 },
      { move: row(WARPLINE) }, { press: opt(WARPLINE) }, { wait: 300 }, { read: sheet, as: 'otherKey' },
    ]);
    expect(a.after.open).toBe(false);
    expect(a.focused).toBe(a.before); // the press on the row did not open that session
    expect(a.after.focus).toBe(ATELIER); // focus went back to the opener (its row: the ⋯ shows only on hover)
    expect(a.otherKey.open).toBe(false); // another row's ⋯ closes this one only
  }, 120_000);

  it('a rail repaint keeps the sheet open with its focus; Stop is ignored in the first 0.5 s; then Stop keeps it open, stopping, and Remove takes its slot', async () => {
    const a = await real([
      { move: row(ATELIER) }, { press: opt(ATELIER) }, { wait: 50 },
      { press: act('stop') }, { wait: 100 }, { read: sheet, as: 'early' },
      { read: `(document.querySelector('${act('rename')}').focus(), 1)`, as: 'f' },
      { read: `(() => { const i = document.getElementById('session-search'); i.dispatchEvent(new Event('input')); return document.querySelectorAll('#session-list .srow').length; })()`, as: 'repainted' },
      { wait: 100 }, { read: sheet, as: 'after' },
      { wait: 500 }, { press: act('stop') },
      { until: `!!document.querySelector('${act('remove')}')`, as: 'the session ended' }, { read: sheet, as: 'ended' },
    ]);
    // Stop keeps the sheet open; once it ends, Remove takes the slot and the focus (Mika fix 4). (The preview kernel
    // ends it at once, so the "◐ stopping" head between is checked in test/session-options.test.ts.)
    expect(a.ended).toMatchObject({ open: true, focus: 'remove' });
    expect(a.ended.head).toMatch(/· ○ ended$/);
    expect(a.early.acts).toContain('stop'); // not "stopping": the early press did nothing
    expect(a.repainted).toBeGreaterThan(0);
    expect(a.after).toMatchObject({ open: true, focus: 'rename', expanded: [ATELIER] });
  }, 120_000);

  it('the clamp at 1024×768: the sheet never covers the send key, the composer or a stack card, from any row', async () => {
    const geo = `(() => { const s = document.getElementById('session-options').getBoundingClientRect(); const send = document.getElementById('composer-send').getBoundingClientRect(); const comp = document.getElementById('composer').getBoundingClientRect(); const head = document.querySelector('#pane-transcript .pane-head').getBoundingClientRect(); const acts = document.querySelector('#session-options .sopt-acts'); const body = document.querySelector('#session-options .sopt-body'); const stack = document.getElementById('pane-stack').getBoundingClientRect(); return { top: s.top, headBottom: head.bottom, actsScroll: acts.scrollHeight > acts.clientHeight + 1, actsInBody: body.contains(acts), bottom: s.bottom, sendTop: send.top, compTop: comp.top, right: s.right, stackLeft: stack.left, h: s.height }; })()`;
    const rows = [hsidOf('active atelier'), WARPLINE, PAST];
    for (const h of rows) {
      const a = await real([
        { press: '#session-list [data-past-toggle]' }, { wait: 150 },
        { read: `(document.querySelector('${row(h)}').scrollIntoView({ block: 'end' }), document.querySelector('${row(h)}').focus(), 1)`, as: 'f' },
        { key: 'F10', shift: true }, { wait: 250 }, { read: geo, as: 'g' },
      ], { width: 1024, height: 768 });
      expect(a.g.bottom, h).toBeLessThanOrEqual(a.g.compTop - 8 + 0.5);
      expect(a.g.bottom, h).toBeLessThan(a.g.sendTop);
      expect(a.g.right, h).toBeLessThanOrEqual(a.g.stackLeft);
      expect(a.g.h, h).toBeGreaterThan(100);
      expect(a.g.top, h).toBeGreaterThanOrEqual(a.g.headBottom + 8 - 0.5); // Mika A: never over the chat head
      expect(a.g.actsInBody, h).toBe(false); // the verbs never scroll
      expect(a.g.actsScroll, h).toBe(false);
    }
  }, 180_000);

  it('copy: the full id goes to the clipboard, the key reads "copied", it is said once', async () => {
    const a = await real([
      { move: row(ATELIER) }, { press: opt(ATELIER) }, { wait: 200 },
      { read: `document.querySelector('#session-options .idv').textContent`, as: 'short' },
      { press: '#session-options .sopt-copy' }, { wait: 200 },
      { await: `navigator.clipboard.readText()`, as: 'clip' },
      { read: `document.querySelector('#session-options .sopt-copy').textContent`, as: 'word' },
      { read: `document.getElementById('toast-say').textContent`, as: 'said' },
    ]);
    expect(a.short).toMatch(/^hsid:v1:.{8}….{6}$/);
    expect(a.said, JSON.stringify(a)).toMatch(/^(Copied the session id|Selected the session id: press ⌘C to copy it)$/);
    if (typeof a.clip === 'string' && a.clip.startsWith('hsid:')) {
      expect(a.clip).toBe(ATELIER);
      expect(a.word).toBe('copied');
      expect(a.said).toBe('Copied the session id');
    } else expect(a.said).toBe('Selected the session id: press ⌘C to copy it');
  }, 120_000);

  it('the head of each state: live (branch and tokens from the kernel), ended, removed orphan (its sentence)', async () => {
    const a = await real([
      { move: row(ATELIER) }, { press: opt(ATELIER) }, { wait: 200 }, { read: sheet, as: 'live' },
      { read: `[...document.querySelectorAll('#session-options .sopt-read dd')].map((d) => d.textContent)`, as: 'values' },
      { read: `(() => { const t = getComputedStyle(document.querySelector('#session-options .sopt-title')); const h = getComputedStyle(document.getElementById('transcript-title')); const txt = (e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect(); }; const dt = txt([...document.querySelectorAll('#session-options .sopt-read dt')].find((x) => x.textContent === 'id')); const dd = txt(document.querySelector('#session-options dd.id .idv')); return { face: t.fontFamily === h.fontFamily && t.textTransform === h.textTransform, idOff: Math.abs((dt.top + dt.bottom) / 2 - (dd.top + dd.bottom) / 2) }; })()`, as: 'look' },
      { key: 'Escape' }, { wait: 100 },
      { move: '#session-list [data-past-toggle]' },
      { press: '#session-list [data-past-toggle]' }, { wait: 150 },
      { move: row(PAST) }, { press: opt(PAST) }, { wait: 200 }, { read: sheet, as: 'ended' },
      { key: 'Escape' }, { wait: 100 },
      // the Removed toggle sits below the rail's visible foot: bring it into view before the press
      { read: `(document.querySelector('#session-list [data-removed-toggle]').scrollIntoView({ block: 'end' }), 1)`, as: 'scrolled' },
      { press: '#session-list [data-removed-toggle]' }, { wait: 150 },
      { read: `(document.querySelector('${row(REMOVED_ORPHAN)}').focus(), 1)`, as: 'f' },
      { key: 'F10', shift: true }, { wait: 200 }, { read: sheet, as: 'orphan' },
      { read: `document.querySelector('#session-options dd.why')?.textContent ?? null`, as: 'why' },
    ]);
    expect(a.live, JSON.stringify(a)).toMatchObject({ open: true });
    expect(a.live.head).toMatch(/· ● (idle|streaming)$/);
    expect(a.live.acts).toEqual(['open-chat', 'open-board', 'rename', 'stop', 'stop-remove']);
    expect(a.live.labels).toEqual(expect.arrayContaining(['folder', 'branch', 'model', 'started', 'tokens', 'id']));
    expect(a.values).toEqual(expect.arrayContaining(['fix/gnomon-session-panel', '184,210 · in 160,950 + out 23,260']));
    expect(a.ended.head).toMatch(/· ○ ended$/);
    expect(a.ended.acts).toEqual(['open-chat', 'open-board', 'rename', 'remove']);
    expect(a.look.face, JSON.stringify(a.look)).toBe(true); // Mika B: the shared title face
    expect(a.look.idOff, JSON.stringify(a.look)).toBeLessThan(2); // Mika E: the id label level with its value
    expect(a.orphan.head).toMatch(/· ◆ orphaned · removed$/);
    expect(a.orphan.acts).toEqual(['restore', 'open-chat', 'rename']);
    expect(a.why).toMatch(/^May still be running\..*it\.next: nothing here can stop it\./); // two block lines (Mika D)
  }, 180_000);

  it('screenshots: the sheet day and night at 1280 and 1024', async () => {
    for (const theme of ['day', 'night'] as const) for (const width of [1280, 1024]) {
      await real([{ move: row(ATELIER) }, { press: opt(ATELIER) }, { wait: 300 }], { theme, width, height: width === 1024 ? 768 : 800, shot: `live-${theme}-${width}` });
      await real([{ press: '#session-list [data-past-toggle]' }, { wait: 150 }, { move: row(PAST) }, { press: opt(PAST) }, { wait: 300 }], { theme, width, height: width === 1024 ? 768 : 800, shot: `ended-${theme}-${width}` });
      await real([{ move: row(WARPLINE) }, { wait: 150 }], { theme, width, height: width === 1024 ? 768 : 800, shot: `rowhover-${theme}-${width}` });
      // Mika F: the orphaned + removed sheet, and a keyboard-opened sheet with its focus ring
      await real([{ press: '#session-list [data-removed-toggle]' }, { wait: 150 }, { read: `(document.querySelector('${row(REMOVED_ORPHAN)}').focus(), 1)`, as: 'f' }, { key: 'F10', shift: true }, { wait: 300 }], { theme, width, height: width === 1024 ? 768 : 800, shot: `orphan-removed-${theme}-${width}` });
      await real([{ read: `(document.querySelector('${row(ATELIER)}').focus(), 1)`, as: 'f' }, { key: 'F10', shift: true }, { wait: 200 }, { key: 'ArrowDown' }, { wait: 150 }], { theme, width, height: width === 1024 ? 768 : 800, shot: `keyboard-${theme}-${width}` });
    }
  }, 300_000);
});

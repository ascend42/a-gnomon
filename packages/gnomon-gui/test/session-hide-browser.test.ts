/**
 * #gui-session-hide (8.2:session-hide; TD-2026-11-28-518 seamless) in a REAL Chrome over the preview kernel (skipped on
 * CI unless GNOMON_BROWSER_TESTS=1; run locally, alone). Real (trusted) pointer and key input: the remove control on
 * hover, one press with no dialog, "Removed · Undo" in place, Undo, "Show removed (N)" with Restore, "Stop and remove"
 * on a live row, Delete on a focused row (never in the rename input), the header line on a removed session, and the
 * stack unchanged. With GNOMON_SHOTS_DIR set it saves the states day and night at 1280 and 1024, for Mika.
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
  writeFileSync(path.join(SHOTS, `sh-${name}.png`), png);
};
const chrome = findChrome() as string | null;
const ASKED = process.env.GNOMON_BROWSER_TESTS === '1';
const PAST = hsidOf('past neurons tend');
const ATELIER = hsidOf('active atelier');
const LEDGERETTE = hsidOf('active ledgerette');
const row = (h: string): string => `#session-list button[data-hsid="${h}"]`;
const rm = (h: string): string => `#session-list [data-remove="${h}"]`;
const rail = `(() => { const l = document.getElementById('session-list'); return { rows: [...l.querySelectorAll('button.session-row[data-hsid]')].map((b) => b.dataset.hsid), lines: [...l.querySelectorAll('.removed-line')].map((x) => ({ hsid: x.dataset.removed, text: x.textContent })), removed: [...l.querySelectorAll('.is-removed')].map((x) => ({ hsid: x.dataset.removed, note: x.querySelector('.snote').textContent, key: x.querySelector('[data-unhide]').textContent })), toggle: l.querySelector('[data-removed-toggle]') ? [...l.querySelector('[data-removed-toggle]').children].map((c) => c.textContent) : null, dialog: [...document.querySelectorAll('dialog, [role=dialog], [role=alertdialog]')].some((d) => d.getClientRects().length > 0) }; })()`;
const stackOf = `[...document.querySelectorAll('#stack .card .card-head')].map((c) => c.title)`;

describe.skipIf(ASKED ? false : !!process.env.CI || !chrome)('#gui-session-hide in a real Chrome', () => {
  let p: { url: string; close: () => Promise<void> };
  beforeAll(async () => {
    expect(chrome, 'GNOMON_BROWSER_TESTS=1 and no Chrome on this host (set GNOMON_CHROME to its path)').not.toBeNull();
    p = await startPreview({ port: 0 });
  }, 60_000);
  afterAll(() => p.close());
  const real = async (fixture: string, actions: unknown[], o: { theme?: 'day' | 'night'; width?: number; shot?: string } = {}): Promise<Record<string, any>> => {
    const r = (await shootLeaf({ chrome, url: fixtureUrl(p.url, fixture, o.theme ?? 'day', 'off'), width: o.width ?? 1280, height: 800, timeoutMs: 90_000, actions })) as { png: Buffer; acted: Record<string, unknown> };
    if (o.shot) keep(o.shot, r.png);
    return r.acted;
  };

  it('the kernel\'s sessionsHidden leaves three rows out; "Show removed (3)" lists them dimmed with Restore; the orphan "may still be running"; the removed session\'s card stays in the stack', async () => {
    const a = await real('sessions-removed', [
      { read: rail, as: 'before' }, { read: stackOf, as: 'stack' },
      { press: '#session-list [data-removed-toggle]' }, { wait: 150 },
      { read: rail, as: 'open' },
      { read: `(() => { const r = document.querySelector('#session-list [data-removed="${REMOVED_ORPHAN}"]'); const n = r.querySelector('.sname').getBoundingClientRect(); const o = r.querySelector('.snote'); const ob = o.getBoundingClientRect(); return { twoLines: ob.top >= n.bottom - 1, clipped: o.scrollWidth > o.clientWidth + 1, strike: getComputedStyle(r.querySelector('.sname')).textDecorationLine }; })()`, as: 'geo' },
    ]);
    expect(a.before.rows).not.toContain(LEDGERETTE);
    expect(a.before.rows).not.toContain(REMOVED_ORPHAN);
    expect(a.before.toggle).toEqual(['▸ Removed', '3']); // Mika B7: like Past
    expect(a.stack.some((t: string) => t.includes(LEDGERETTE))).toBe(true); // a decision is never hidden (Aegis condition 3)
    expect(a.open.toggle).toEqual(['▾ Removed', '3']);
    expect(a.open.removed.map((x: { hsid: string }) => x.hsid).sort()).toEqual([LEDGERETTE, REMOVED_ORPHAN, hsidOf('past ledgerette import')].sort());
    expect(a.open.removed.find((x: { hsid: string }) => x.hsid === REMOVED_ORPHAN).note).toBe('may still be running');
    expect(a.open.removed.every((x: { key: string }) => x.key === 'Restore')).toBe(true);
    expect(a.geo).toEqual({ twoLines: true, clipped: false, strike: 'none' }); // Mika B5, B6
    for (const theme of ['day', 'night'] as const) for (const width of [1280, 1024]) {
      await real('sessions-removed', [{ press: '#session-list [data-removed-toggle]' }, { wait: 150 }], { theme, width, shot: `show-removed-${theme}-${width}` });
    }
  }, 240_000);

  it('one press on an ended row removes it with no dialog; the row reads "Removed · Undo" in place; Undo puts it back', async () => {
    const a = await real('sessions-removed', [
      { press: '#session-list [data-past-toggle]' }, { wait: 150 },
      { move: row(PAST) }, { wait: 100 },
      { read: `getComputedStyle(document.querySelector('${rm(PAST)}')).visibility`, as: 'shown' },
      { read: `document.querySelector('${rm(PAST)}').title`, as: 'title' },
      { press: rm(PAST) }, { wait: 300 },
      { read: rail, as: 'after' },
      { press: `#session-list [data-unhide="${PAST}"]` }, { wait: 300 },
      { read: rail, as: 'back' },
    ]);
    expect(a.shown).toBe('visible');
    expect(a.after.dialog).toBe(false);
    expect(a.after.lines).toEqual([{ hsid: PAST, text: expect.stringMatching(/^Removed · .*Undo$/) }]);
    expect(a.title).toMatch(/ from the sidebar \(Delete\)$/); // Mika B8
    expect(a.after.rows).not.toContain(PAST);
    expect(a.back.lines).toEqual([]);
    expect(a.back.rows).toContain(PAST);
    for (const theme of ['day', 'night'] as const) for (const width of [1280, 1024]) {
      await real('sessions-removed', [{ press: '#session-list [data-past-toggle]' }, { wait: 150 }, { move: row(PAST) }, { wait: 100 }], { theme, width, shot: `hover-remove-${theme}-${width}` });
      await real('sessions-removed', [{ press: '#session-list [data-past-toggle]' }, { wait: 150 }, { move: row(PAST) }, { press: rm(PAST) }, { wait: 300 }, { move: '#transcript-title' }], { theme, width, shot: `removed-undo-${theme}-${width}` });
    }
  }, 300_000);

  it('a live row offers "Stop and remove": session.stop, then the hide once it ends; the line reads "Stopped and removed · … Show again" (Mika B3)', async () => {
    const a = await real('sessions-removed', [
      { move: row(ATELIER) }, { wait: 100 },
      { read: `document.querySelector('${rm(ATELIER)}').textContent`, as: 'word' },
      { read: `(() => { const k = document.querySelector('${rm(ATELIER)}').getBoundingClientRect(); const r = document.querySelector('${row(ATELIER)}').getBoundingClientRect(); return k.left > r.left + r.width / 2; })()`, as: 'clearOfCentre' },
      { press: rm(ATELIER) },
      { until: `!!document.querySelector('#session-list [data-removed="${ATELIER}"].removed-line')`, as: 'the undo line' },
      { read: rail, as: 'after' },
    ], { shot: 'stop-and-remove-day-1280' });
    expect(a.word).toBe('Stop and remove');
    expect(a.after.lines[0].text).toMatch(/^Stopped and removed · .*Show again$/);
    expect(a.clearOfCentre).toBe(true); // a press on the row's centre opens it, never stops it
    expect(a.after.lines.map((x: { hsid: string }) => x.hsid)).toEqual([ATELIER]);
    for (const theme of ['day', 'night'] as const) for (const width of [1280, 1024]) {
      const b = await real('sessions-removed', [{ move: row(ATELIER) }, { wait: 100 }, { read: `(() => { const k = document.querySelector('${rm(ATELIER)}').getBoundingClientRect(); const r = document.querySelector('${row(ATELIER)}').getBoundingClientRect(); return k.left >= r.left + r.width / 2; })()`, as: 'clear' }, { read: `(() => { const k = document.querySelector('${rm(ATELIER)}'); return k.scrollWidth > k.clientWidth; })()`, as: 'cut' }], { theme, width, shot: `live-hover-${theme}-${width}` });
      expect(b.clear, `${theme} ${width}`).toBe(true); // never past the row's centre
      expect(b.cut, `${theme} ${width}: "Stop and remove" whole (Mika F1)`).toBe(false);
    }
  }, 240_000);

  it('Delete on a focused row removes it and focuses Undo (Enter undoes)', async () => {
    const a = await real('sessions-removed', [
      { press: '#session-list [data-past-toggle]' }, { wait: 150 },
      { read: `(document.querySelector('${row(PAST)}').focus(), 1)`, as: 'f' },
      { key: 'Delete' }, { wait: 300 },
      { read: rail, as: 'after' }, { read: `document.activeElement?.dataset?.unhide ?? null`, as: 'focus' },
      { key: 'Enter', text: '\r' }, { wait: 300 },
      { read: rail, as: 'back' },
    ]);
    expect(a.after.lines.map((x: { hsid: string }) => x.hsid)).toEqual([PAST]);
    expect(a.focus).toBe(PAST);
    expect(a.back.rows).toContain(PAST);
  }, 180_000);

  it('Mika B1 (Aegis N-3): Delete on a focused LIVE row only moves focus to its "Stop and remove" key; a second Delete stops it', async () => {
    const a = await real('sessions-removed', [
      { read: `(document.querySelector('${row(ATELIER)}').focus(), 1)`, as: 'f' },
      { key: 'Delete' }, { wait: 300 },
      { read: `({ focus: document.activeElement?.dataset?.remove ?? null, name: document.activeElement?.getAttribute('aria-label') ?? null })`, as: 'first' },
      { read: rail, as: 'still' },
      { key: 'Delete' },
      { until: `!!document.querySelector('#session-list [data-removed="${ATELIER}"].removed-line')`, as: 'the undo line' },
    ]);
    expect(a.first.focus).toBe(ATELIER);
    expect(a.first.name).toMatch(/^Stop .* and remove it from the sidebar$/);
    expect(a.still.rows).toContain(ATELIER);
    expect(a.still.lines).toEqual([]);
  }, 120_000);

  it('Aegis P-1: a real double click on a row opens the rename; a double click on the remove key removes once and never undoes', async () => {
    const a = await real('sessions-removed', [
      { press: '#session-list [data-past-toggle]' }, { wait: 150 },
      { dbl: row(PAST) }, { wait: 300 },
      { read: `!!document.querySelector('#session-list .renaming input')`, as: 'renaming' },
      { key: 'Escape' }, { wait: 200 },
      { move: row(PAST) }, { wait: 100 },
      { dbl: rm(PAST) }, { wait: 400 },
      { read: rail, as: 'after' },
    ]);
    expect(a.renaming).toBe(true);
    expect(a.after.lines.map((x: { hsid: string }) => x.hsid)).toEqual([PAST]); // removed, and the second click did not undo
  }, 120_000);

  it('Mika B4: the line holds while hovered; when it runs out, focus goes to the next row and #toast-say says it once', async () => {
    const say = `document.getElementById('toast-say').textContent`;
    const a = await real('sessions-removed', [
      { press: '#session-list [data-past-toggle]' }, { wait: 150 },
      { read: `(document.querySelector('${row(PAST)}').focus(), 1)`, as: 'f' },
      { key: 'Delete' }, { wait: 300 },
      { read: `document.querySelectorAll('#session-list [role=status]').length`, as: 'statusNodes' },
      { move: `#session-list [data-removed="${PAST}"] .sname` }, { wait: 9_000 },
      { read: rail, as: 'held' },
      { move: '#transcript-title' }, { wait: 9_000 },
      { read: rail, as: 'gone' }, { read: say, as: 'said' },
      { read: `document.activeElement?.dataset?.hsid ?? document.activeElement?.className ?? null`, as: 'focus' },
    ]);
    expect(a.statusNodes).toBe(0);
    expect(a.held.lines.map((x: { hsid: string }) => x.hsid)).toEqual([PAST]);
    expect(a.gone.lines).toEqual([]);
    expect(a.said).toMatch(/^Removed .* from the sidebar · it is under Removed$/);
    expect(a.gone.rows).toContain(a.focus);
  }, 120_000);

  it('search leaves removed sessions out unless "Show removed" is on', async () => {
    const typed = `(() => { const i = document.getElementById('session-search'); i.value = 'ledgerette'; i.dispatchEvent(new Event('input')); return 1; })()`;
    const a = await real('sessions-removed', [
      { press: '#session-list [data-past-toggle]' }, { wait: 150 },
      { read: typed, as: 't' }, { wait: 150 }, { read: rail, as: 'off' },
      { press: '#session-list [data-removed-toggle]' }, { wait: 150 }, { read: rail, as: 'on' },
    ]);
    expect(a.off.rows).toEqual([]);
    expect(a.on.removed.map((x: { hsid: string }) => x.hsid).sort()).toEqual([LEDGERETTE, hsidOf('past ledgerette import')].sort());
  }, 120_000);

  it('Mika B2: a removed session opened from the rail says " · removed" in the meta (the title is never narrower for it) and its transcript line carries Restore', async () => {
    // the title is never narrower for the part: measured with it, then with it taken out of the same page (then put back)
    const head = `(() => { const m = document.querySelector('#chead-meta .chead-removed'); const t = document.getElementById('transcript-title'); const w = t.getBoundingClientRect().width; let without = w; if (m) { const p = m.parentNode, n = m.nextSibling; m.remove(); without = t.getBoundingClientRect().width; p.insertBefore(m, n); } return { part: m ? m.textContent : null, titleCut: w + 0.5 < without, group: !!document.getElementById('chead-restore') }; })()`;
    const line = `(() => { const k = document.querySelector('#viewport [data-unhide]'); return k ? k.closest('.trow').textContent : null; })()`;
    const open = [{ press: '#session-list [data-removed-toggle]' }, { wait: 150 }, { press: row(LEDGERETTE) }, { wait: 400 }, { move: '#transcript-title' }];
    const a = await real('sessions-removed', [
      ...open,
      { read: head, as: 'head' }, { read: line, as: 'line' },
      { press: '#viewport [data-unhide]' }, { wait: 400 },
      { read: head, as: 'after' }, { read: line, as: 'lineAfter' }, { read: rail, as: 'rail' },
    ]);
    expect(a.head).toEqual({ part: ' · removed', titleCut: false, group: false });
    expect(a.line).toBe('removed from the sidebar Restore');
    expect(a.after.part).toBeNull();
    expect(a.lineAfter).toBeNull();
    expect(a.rail.rows).toContain(LEDGERETTE);
    for (const theme of ['day', 'night'] as const) for (const width of [1280, 1024]) {
      const b = await real('sessions-removed', [...open, { read: head, as: 'head' }], { theme, width, shot: `head-${theme}-${width}` });
      expect(b.head.titleCut, `${theme} ${width}`).toBe(false);
    }
  }, 240_000);
});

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
const rail = `(() => { const l = document.getElementById('session-list'); return { rows: [...l.querySelectorAll('button.session-row[data-hsid]')].map((b) => b.dataset.hsid), lines: [...l.querySelectorAll('.removed-line')].map((x) => ({ hsid: x.dataset.removed, text: x.textContent })), removed: [...l.querySelectorAll('.is-removed')].map((x) => ({ hsid: x.dataset.removed, note: x.querySelector('.snote').textContent, key: x.querySelector('[data-unhide]').textContent })), toggle: l.querySelector('[data-removed-toggle]')?.textContent ?? null, dialog: [...document.querySelectorAll('dialog, [role=dialog], [role=alertdialog]')].some((d) => d.getClientRects().length > 0) }; })()`;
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
    ]);
    expect(a.before.rows).not.toContain(LEDGERETTE);
    expect(a.before.rows).not.toContain(REMOVED_ORPHAN);
    expect(a.before.toggle).toBe('Show removed (3)');
    expect(a.stack.some((t: string) => t.includes(LEDGERETTE))).toBe(true); // a decision is never hidden (Aegis condition 3)
    expect(a.open.toggle).toBe('Hide removed (3)');
    expect(a.open.removed.map((x: { hsid: string }) => x.hsid).sort()).toEqual([LEDGERETTE, REMOVED_ORPHAN, hsidOf('past ledgerette import')].sort());
    expect(a.open.removed.find((x: { hsid: string }) => x.hsid === REMOVED_ORPHAN).note).toBe('may still be running');
    expect(a.open.removed.every((x: { key: string }) => x.key === 'Restore')).toBe(true);
    for (const theme of ['day', 'night'] as const) for (const width of [1280, 1024]) {
      await real('sessions-removed', [{ press: '#session-list [data-removed-toggle]' }, { wait: 150 }], { theme, width, shot: `show-removed-${theme}-${width}` });
    }
  }, 240_000);

  it('one press on an ended row removes it with no dialog; the row reads "Removed · Undo" in place; Undo puts it back', async () => {
    const a = await real('sessions-removed', [
      { press: '#session-list [data-past-toggle]' }, { wait: 150 },
      { move: row(PAST) }, { wait: 100 },
      { read: `getComputedStyle(document.querySelector('${rm(PAST)}')).visibility`, as: 'shown' },
      { press: rm(PAST) }, { wait: 300 },
      { read: rail, as: 'after' },
      { press: `#session-list [data-unhide="${PAST}"]` }, { wait: 300 },
      { read: rail, as: 'back' },
    ]);
    expect(a.shown).toBe('visible');
    expect(a.after.dialog).toBe(false);
    expect(a.after.lines).toEqual([{ hsid: PAST, text: expect.stringMatching(/^Removed · .*Undo$/) }]);
    expect(a.after.rows).not.toContain(PAST);
    expect(a.back.lines).toEqual([]);
    expect(a.back.rows).toContain(PAST);
    for (const theme of ['day', 'night'] as const) for (const width of [1280, 1024]) {
      await real('sessions-removed', [{ press: '#session-list [data-past-toggle]' }, { wait: 150 }, { move: row(PAST) }, { wait: 100 }], { theme, width, shot: `hover-remove-${theme}-${width}` });
      await real('sessions-removed', [{ press: '#session-list [data-past-toggle]' }, { wait: 150 }, { move: row(PAST) }, { press: rm(PAST) }, { wait: 300 }, { move: '#transcript-title' }], { theme, width, shot: `removed-undo-${theme}-${width}` });
    }
  }, 300_000);

  it('a live row offers "stop and remove": session.stop, then the hide once it ends', async () => {
    const a = await real('sessions-removed', [
      { move: row(ATELIER) }, { wait: 100 },
      { read: `document.querySelector('${rm(ATELIER)}').textContent`, as: 'word' },
      { read: `(() => { const k = document.querySelector('${rm(ATELIER)}').getBoundingClientRect(); const r = document.querySelector('${row(ATELIER)}').getBoundingClientRect(); return k.left > r.left + r.width / 2; })()`, as: 'clearOfCentre' },
      { press: rm(ATELIER) },
      { until: `!!document.querySelector('#session-list [data-removed="${ATELIER}"].removed-line')`, as: 'the undo line' },
      { read: rail, as: 'after' },
    ], { shot: 'stop-and-remove-day-1280' });
    expect(a.word).toBe('stop & remove');
    expect(a.clearOfCentre).toBe(true); // a press on the row's centre opens it, never stops it
    expect(a.after.lines.map((x: { hsid: string }) => x.hsid)).toEqual([ATELIER]);
    for (const theme of ['day', 'night'] as const) for (const width of [1280, 1024]) {
      const b = await real('sessions-removed', [{ move: row(ATELIER) }, { wait: 100 }, { read: `(() => { const k = document.querySelector('${rm(ATELIER)}').getBoundingClientRect(); const r = document.querySelector('${row(ATELIER)}').getBoundingClientRect(); return k.left > r.left + r.width / 2; })()`, as: 'clear' }], { theme, width, shot: `live-hover-${theme}-${width}` });
      expect(b.clear, `${theme} ${width}`).toBe(true);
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

  it('a removed session opened from its card says "Removed from the sidebar · Restore"; Restore brings it back', async () => {
    const head = `(() => { const e = document.getElementById('chead-removed'); return e.hidden ? null : e.textContent; })()`;
    const open = [{ press: '#session-list [data-removed-toggle]' }, { wait: 150 }, { press: row(LEDGERETTE) }, { wait: 300 }, { move: '#transcript-title' }];
    const a = await real('sessions-removed', [
      ...open,
      { read: head, as: 'head' },
      { press: '#chead-restore' }, { wait: 300 },
      { read: head, as: 'after' }, { read: rail, as: 'rail' },
    ]);
    expect(a.head).toBe('Removed from the sidebar' + 'Restore');
    expect(a.after).toBeNull();
    expect(a.rail.rows).toContain(LEDGERETTE);
    for (const theme of ['day', 'night'] as const) for (const width of [1280, 1024]) await real('sessions-removed', open, { theme, width, shot: `head-${theme}-${width}` });
  }, 240_000);
});

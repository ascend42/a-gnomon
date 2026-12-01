/**
 * T-2026-11-28-007 (3): at a 1024 window the chat head cut the session title to "Totals a…" (night "TOTALS A…") beside
 * the model and run mode keys. The title has priority: on a narrow title row the project shows as its swatch alone (its
 * name kept in the swatch's title and read out), and the keys keep their whole words. Measured in a real Chrome, 1024
 * and 1280, day and night: before the fix the title had 83px at 1024; after, 127px.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs dev script (no types)
import { findChrome, shootLeaf } from '../scripts/board-leaf-shots.mjs';
// @ts-expect-error plain .mjs dev script (no types)
import { fixtureUrl, startPreview } from '../scripts/preview.mjs';

const chrome = findChrome() as string | null;
const ASKED = process.env.GNOMON_BROWSER_TESTS === '1';
const HEAD = `(() => { const q = (s) => document.querySelector(s); const t = q('#transcript-title'); const proj = q('.chead-meta .chead-proj'); const pink = q('.chead-meta .pink');
  const key = (e) => e && !e.hidden ? { text: e.textContent.trim(), whole: e.scrollWidth <= e.clientWidth + 0.5, name: e.getAttribute('aria-label') || e.textContent.trim() } : null;
  const pb = proj ? proj.getBoundingClientRect() : null;
  return { title: Math.round(t.getBoundingClientRect().width), titleText: t.textContent, model: key(q('.chead-meta .model-btn')), mode: key(q('#mode-btn')),
    proj: proj ? { text: proj.textContent, shown: pb.width > 2 && pb.height > 2, swatchTitle: pink ? pink.getAttribute('title') : null } : null,
    // what the meta draws from the swatch to the model key, as seen (hidden parts left out)
    lead: (() => { const out = []; for (const e of q('.chead-meta').children) { if (e.classList.contains('model-btn') || e.querySelector('.model-btn')) break; if (getComputedStyle(e).display === 'none') continue; const t = e.classList.contains('pink') ? (pb.width > 2 ? e.textContent : '■ ') : e.textContent; out.push(t); } return out.join('').replace(/\s+/g, ' ').trim(); })() }; })()`;
type Key = { text: string; whole: boolean; name: string } | null;
type Head = { lead: string; title: number; titleText: string; model: Key; mode: Key; proj: { text: string; shown: boolean; swatchTitle: string | null } | null };

describe.skipIf(!ASKED)('the chat head gives the session title priority', () => {
  let p: { url: string; close: () => Promise<void> };
  beforeAll(async () => void (p = await startPreview({ port: 0 })), 60_000);
  afterAll(() => p.close());
  it.each([
    { width: 1024, theme: 'day' },
    { width: 1024, theme: 'night' },
    { width: 1280, theme: 'day' },
    { width: 1280, theme: 'night' },
  ])('at $width ($theme) the title has its room, the keys are whole and the project is still named', async ({ width, theme }) => {
    const r = (await shootLeaf({ chrome, url: fixtureUrl(p.url, 'desk', theme, 'off'), width, height: 800, actions: [{ read: HEAD, as: 'head' }] })) as { acted: { head: Head } };
    const h = r.acted.head;
    // the title: at least 120px at 1024 (it had 83, "Totals a…"); at 1280 it keeps the room it had
    expect(h.title, JSON.stringify(h)).toBeGreaterThanOrEqual(width === 1024 ? 120 : 220);
    // the model and run mode keys: whole words, their names unchanged
    expect(h.model).toMatchObject({ whole: true });
    expect(h.mode).toMatchObject({ whole: true });
    expect(h.model!.name.length).toBeGreaterThan(2);
    expect(h.mode!.name.length).toBeGreaterThan(2);
    // the project: named in the DOM (read out) and in the swatch's title; drawn as words only where there is room
    expect(h.proj!.text.length).toBeGreaterThan(0);
    expect(h.proj!.swatchTitle).toBe(h.proj!.text);
    expect(h.proj!.shown).toBe(width !== 1024);
    // (Mika, PR #152) a lone swatch is not followed by a stray separator: "■ default ▾", never "■ · default ▾"
    if (width === 1024) expect(h.lead, JSON.stringify(h)).toBe('■');
    else expect(h.lead.startsWith(`■ ${h.proj!.text}`)).toBe(true);
  }, 120_000);
});

/**
 * Mika 824 M3 (chat_head_narrow_824_amended): the wrapped `outside text · no network ▾` / `· restarting ▾` key sat in
 * the run-mode grid column and widened the head's first row, so at 1024 the model key showed as "d" (63px overflow by
 * day, 46 at night). The wrapped key now takes its own row; the first row keeps the width it has without it.
 */
const LONG = (face: string) => `(async () => { const q = (s) => document.querySelector(s); const head = q('.pane-head.chead'); const k = q('#taint-chip');
  k.hidden = false; k.querySelector('.ok-face').textContent = ${JSON.stringify(face)};
  head.style.paddingRight = '21px'; // the head's ResizeObserver runs fitChatHead, as a paint does
  for (let i = 0; i < 4; i++) await new Promise((r) => requestAnimationFrame(r));
  const l = q('.chead-l'); const m = q('.chead-meta .model-btn'); const mode = q('#mode-btn');
  const hb = head.getBoundingClientRect(); const kb = k.getBoundingClientRect(); const mb = mode.getBoundingClientRect();
  return { wrap: head.classList.contains('chip-wrap'), fit: head.dataset.fit ?? null, over: l.scrollWidth - l.clientWidth, model: m ? { text: m.textContent.trim(), whole: m.scrollWidth <= m.clientWidth + 0.5, right: m.getBoundingClientRect().right } : null,
    modeWhole: mode.scrollWidth <= mode.clientWidth + 0.5, keyWhole: k.scrollWidth <= k.clientWidth + 0.5, keyInHead: kb.bottom <= hb.bottom + 0.5 && kb.top >= mb.bottom, keyRightOfMode: Math.abs(kb.right - mb.right) < 1.5, lRight: l.getBoundingClientRect().right, modeLeft: mb.left }; })()`;
describe.skipIf(!ASKED)('Mika 824 M3: the long outside text key wraps without clipping the model key', () => {
  let p: { url: string; close: () => Promise<void> };
  beforeAll(async () => void (p = await startPreview({ port: 0 })), 60_000);
  afterAll(() => p.close());
  it.each([
    { width: 1024, theme: 'day', face: 'outside text · no network ▾' },
    { width: 1024, theme: 'night', face: 'outside text · no network ▾' },
    { width: 1024, theme: 'day', face: 'outside text · restarting ▾' },
    { width: 1024, theme: 'night', face: 'outside text · restarting ▾' },
  ])('at $width ($theme) with $face', async ({ width, theme, face }) => {
    const r = (await shootLeaf({ chrome, url: fixtureUrl(p.url, 'desk', theme, 'off'), width, height: 800, actions: [{ await: LONG(face), as: 'm' }] })) as { acted: { m: Record<string, unknown> & { model: { whole: boolean; text: string } | null } } };
    const m = r.acted.m;
    expect(m.wrap, JSON.stringify(m)).toBe(true);
    expect(m.fit, JSON.stringify(m)).toBe('ok');
    expect(m.over, JSON.stringify(m)).toBeLessThanOrEqual(1);
    expect(m.model, JSON.stringify(m)).toMatchObject({ whole: true });
    expect(m.model!.text.length).toBeGreaterThan(2);
    expect(m.modeWhole).toBe(true);
    expect(m.keyWhole).toBe(true);
    expect(m.keyInHead, JSON.stringify(m)).toBe(true);
    expect(m.keyRightOfMode, JSON.stringify(m)).toBe(true);
    expect(m.lRight as number).toBeLessThanOrEqual((m.modeLeft as number) + 0.5);
  }, 120_000);
});

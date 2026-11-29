/**
 * T-2026-11-27-003: in the night theme a folded Stack pile showed the title of the card behind in the sliver a tilted
 * sheet leaves above it ("Allow Bash …" between cards, Mika in the E3 goldens). Day's fold under-shadow covered that
 * sliver; night had no shadow at all. Measured in a real Chrome on the decoded pixels: the strip at the low side of
 * each covering sheet, left of its keys, holds no bright (ink) pixel; the same strip moved onto the next card's own
 * visible lines does (the control: the measure sees text).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs dev script (no types)
import { findChrome, leafUrl, shootLeaf } from '../scripts/board-leaf-shots.mjs';
// @ts-expect-error plain .mjs dev script (no types)
import { startPreview } from '../scripts/preview.mjs';
// @ts-expect-error plain .mjs dev script (no types)
import { decodePng } from '../scripts/board-colours.mjs';
import type { Png } from './board-golden.js';

const chrome = findChrome() as string | null;
const ASKED = process.env.GNOMON_BROWSER_TESTS === '1';
type Box = { left: number; right: number; top: number; bottom: number };
const bright = (png: Png, x0: number, y0: number, x1: number, y1: number): number => {
  let n = 0;
  for (let y = Math.max(0, Math.floor(y0)); y < Math.min(png.height, Math.ceil(y1)); y++) {
    for (let x = Math.max(0, Math.floor(x0)); x < Math.min(png.width, Math.ceil(x1)); x++) {
      const i = (y * png.width + x) * png.channels;
      const lum = 0.2126 * png.data[i]! + 0.7152 * png.data[i + 1]! + 0.0722 * png.data[i + 2]!;
      if (lum > 140) n++;
    }
  }
  return n;
};

describe.skipIf(ASKED ? false : !!process.env.CI || !chrome)('the folded Stack pile at night', () => {
  let p: { url: string; close: () => Promise<void> };
  beforeAll(async () => void (p = await startPreview({ port: 0 })), 60_000);
  afterAll(() => p.close());

  it('no line of a buried card shows in the sliver under the sheet that covers it', async () => {
    const r = (await shootLeaf({
      chrome, url: leafUrl(p.url, 'live', 'night', 'sample'), width: 1700, height: 1200, timeoutMs: 90_000,
      actions: [{ read: `[...document.querySelectorAll('#stack .pile .card, #stack.pile .card, .pile .card')].filter((c, i, a) => a.indexOf(c) === i).map((c) => { const b = c.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom }; })`, as: 'cards' }, { read: `document.querySelector('.pile').matches(':hover, :focus-within, .fan, .open')`, as: 'fanned' }],
    })) as { png: Buffer; acted: { cards: Box[]; fanned: boolean } };
    const png = decodePng(r.png) as Png;
    const cards = r.acted.cards;
    expect(r.acted.fanned, 'the pile is folded').toBe(false);
    expect(cards.length).toBeGreaterThanOrEqual(3);
    const found: string[] = [];
    let control = 0;
    for (let i = 0; i + 1 < cards.length; i++) {
      const c = cards[i]!;
      // the low side of the covering sheet, from inside its own bottom padding to just under it, left of its keys
      // (past the next card's state edge)
      found.push(`${i}:${bright(png, c.left + 10, c.bottom - 9, c.left + 90, c.bottom + 1)}`);
      control += bright(png, c.left + 10, c.bottom + 6, c.left + 200, c.bottom + 30);
    }
    expect(control, 'the next cards\' own visible lines are seen by the measure').toBeGreaterThan(50);
    expect(found, 'bright pixels in the sliver under each covering sheet').toEqual(found.map((f) => `${f.split(':')[0]}:0`));
  }, 120_000);
});

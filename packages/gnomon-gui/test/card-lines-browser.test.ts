/**
 * #gui-card-lines in a REAL Chrome over the fixture preview (opt-in: GNOMON_BROWSER_TESTS=1), on the `card-paths`
 * and `card-names` fixtures: where the words of a name are PAINTED. A line's first row starts at the card's edge (or two
 * columns in, as the kernel wrote it); every wrapped row of it starts at column 4, so a name's words never stand where a
 * line of the kernel's does, whatever the name and whatever the width. A fenced line has its bar. The pinned card's keys
 * are inside the pinned zone as it stands when the card arrives (not scrolled), and a body cut short shows its cue. With GNOMON_SHOTS_DIR set it saves the cards, light and dark.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs dev script (no types)
import { findChrome, shootLeaf } from '../scripts/board-leaf-shots.mjs';
// @ts-expect-error plain .mjs dev script (no types)
import { fixtureUrl, startPreview } from '../scripts/preview.mjs';
import { cardIdOf, HOSTILE_LINE } from '../src/preview/fixtures.js';

const SHOTS = process.env.GNOMON_SHOTS_DIR ?? '';
const chrome = findChrome() as string | null;
const ASKED = process.env.GNOMON_BROWSER_TESTS === '1';
const [FENCED, RAW, PLAIN] = [0, 1, 2].map((i) => cardIdOf(`billing write ${i}`)) as [string, string, string];

/** Only these cards shown, their details open or shut; the pile scrolled to them, the pinned zone at its top, as when a card arrives. */
const only = (ids: string[], open: boolean): string => `(() => { const ids = ${JSON.stringify(ids)}; const all = [...document.querySelectorAll('section.card')]; all.forEach((c) => { c.style.display = ids.includes(c.dataset.cardId) ? '' : 'none'; }); const c = all.filter((x) => ids.includes(x.dataset.cardId)); c.forEach((x) => { const d = x.querySelector('details.card-details'); if (d) d.open = ${open}; x.scrollIntoView({ block: 'center' }); }); document.getElementById('pinned').scrollTop = 0; return c.length; })()`;
interface Row {
  /** the class of the line the row belongs to */
  cls: string;
  /** 0: the line's first row */
  row: number;
  /** where the row's first visible character is painted, in columns (ch) from the line's own edge */
  col: number;
  text: string;
}
/** The painted rows of every line of the card that can hold a name: its characters grouped by the top of their box. */
const LINES = '.card-body.kernel-owned > .blk-box > .blk-text, .k-line, .card-title.composed, .card-title.wraps, .card-raised, .card-warn, .nr-hosts, .repin-lead';
const painted = (id: string, zone: string): string => `(() => {
  const out = [];
  for (const el of document.querySelectorAll('${zone} section.card[data-card-id=${JSON.stringify(id)}]')) { el.style.transition = 'none'; el.style.transform = 'none'; for (const line of el.querySelectorAll(${JSON.stringify(LINES)})) {
    if (!line.getClientRects().length || line.closest('details:not([open])')) continue; // Chrome gives what a closed details hides a box
    const cs = getComputedStyle(line);
    const probe = document.createElement('span'); probe.style.cssText = 'position:absolute;visibility:hidden;width:100ch;text-indent:0'; line.appendChild(probe);
    const ch = probe.getBoundingClientRect().width / 100; probe.remove();
    const edge = line.getBoundingClientRect().left + parseFloat(cs.borderLeftWidth);
    const w = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    let row = null; let n = -1;
    for (let t = w.nextNode(); t; t = w.nextNode()) for (let i = 0; i < t.data.length; i++) {
      const r = document.createRange(); r.setStart(t, i); r.setEnd(t, i + 1);
      const b = r.getClientRects()[0];
      if (!b || b.height === 0 || b.width === 0) continue;
      if (!row || Math.abs(b.top - row.top) > b.height / 2) { row = { top: b.top, cls: line.className, row: ++n, col: null, text: '' }; out.push(row); }
      if (row.col === null && t.data[i].trim() !== '') row.col = Math.round((b.left - edge) / ch * 10) / 10;
      row.text += t.data[i];
    }
  } el.style.transform = ''; }
  return out.map(({ cls, row, col, text }) => ({ cls, row, col, text }));
})()`;
/** The pinned zone where it stands and its card's keys, body and cue. */
const pinnedKeys = (id: string): string => `(() => { const z = document.getElementById('pinned'); const c = z.querySelector('section.card[data-card-id=${JSON.stringify(id)}]'); const k = c.querySelector('.card-keys').getBoundingClientRect(); const b = z.getBoundingClientRect(); const t = c.querySelector('.card-title').getBoundingClientRect(); const body = [...c.querySelectorAll('.card-body')].find((x) => !x.closest('details:not([open])')); const cue = body?.nextElementSibling; return { scrollTop: z.scrollTop, cue: !!cue && cue.classList.contains('card-more') && cue.getClientRects().length > 0, zoneTop: b.top, zoneBottom: b.bottom, titleTop: t.top, keysTop: k.top, keysBottom: k.bottom, bodyScrolls: !!body && body.getClientRects().length > 0 && body.scrollHeight > body.clientHeight }; })()`;

interface Keys {
  scrollTop: number;
  cue: boolean;
  zoneTop: number;
  zoneBottom: number;
  titleTop: number;
  keysTop: number;
  keysBottom: number;
  bodyScrolls: boolean;
}

describe.skipIf(!ASKED)('#gui-card-lines in a real Chrome', () => {
  let p: { url: string; close: () => Promise<void> };
  beforeAll(async () => {
    expect(chrome, 'GNOMON_BROWSER_TESTS=1 and no Chrome on this host (set GNOMON_CHROME to its path)').not.toBeNull();
    p = await startPreview({ port: 0 });
  }, 60_000);
  afterAll(() => p.close());
  type Seen = { cards: number; stack: Row[]; pinned: Row[]; keys: Keys | null };
  const see = async (fixture: string, id: string, o: { open?: boolean; theme?: 'day' | 'night'; width?: number; height?: number; shot?: string; focus?: 'stack' | 'pinned' } = {}): Promise<Seen> => {
    const theme = o.theme ?? 'day';
    const r = (await shootLeaf({ chrome, url: fixtureUrl(p.url, fixture, theme, 'off'), width: o.width ?? 1440, height: o.height ?? 1000, timeoutMs: 90_000, actions: [
      { until: `!!document.querySelector('#stack section.card')`, as: 'the stack' },
      { read: `(() => { const m = document.querySelector('#stack .pile-more'); (m?.querySelector('button') ?? m)?.click(); return true; })()`, as: 'all' }, { until: `!!document.querySelector('section.card[data-card-id=${JSON.stringify(id)}]')`, as: 'the card' },
      { read: only([id], o.open ?? false), as: 'cards' }, { wait: 150 },
      { read: painted(id, '#stack'), as: 'stack' }, { read: painted(id, '#pinned'), as: 'pinned' },
      { read: `document.querySelector('#pinned section.card[data-card-id=${JSON.stringify(id)}]') ? ${pinnedKeys(id)} : null`, as: 'keys' },
    ] })) as { png: Buffer; acted: Seen };
    if (SHOTS && o.shot) {
      mkdirSync(SHOTS, { recursive: true });
      writeFileSync(path.join(SHOTS, `${o.shot}-${theme === 'day' ? 'light' : 'dark'}.png`), r.png);
    }
    return r.acted;
  };
  const words = HOSTILE_LINE.split(' ').slice(0, 2).join(' ');
  /** Every painted row stands where a row of its kind stands, and the card has wrapped rows to prove it on. */
  const hangs = (rows: Row[], wrapped = false): void => {
    expect(rows.length).toBeGreaterThan(0);
    // a row of spaces only has no column; a title's further command line hangs two columns in from its own start
    for (const r of rows.filter((x) => x.col !== null)) {
      const want = r.row === 0 ? [0, 2] : [4];
      expect(want.some((c) => Math.abs(r.col - c) < 0.3), `${r.cls} row ${r.row} at column ${r.col}: ${r.text}`).toBe(true);
    }
    for (const r of rows.filter((x) => x.row === 0)) expect(r.cls.split(' ').includes('card-fence'), r.text).toBe(r.text.startsWith('  │ '));
    if (wrapped) expect(rows.some((r) => r.row > 0)).toBe(true);
  };
  const SIZES = [{ width: 1024, height: 768 }, { width: 1440, height: 1000 }];
  const id = (name: string): string => cardIdOf(name);

  it('a file name with a line break: every row stands at its column, light and dark, folded and open, at both widths', async () => {
    for (const size of SIZES) for (const theme of ['day', 'night'] as const) {
      const a = await see('card-paths', FENCED, { ...size, theme, shot: `hostile-${size.width}` });
      expect(a.cards).toBeGreaterThan(0);
      for (const zone of [a.stack, a.pinned]) {
        hangs(zone, zone === a.stack);
        expect(zone.map((l) => l.text).join('').replace(/\s+/g, '')).toContain(words.replace(/\s+/g, '')); // the whole path is on the face, escaped
        // the words are inside the fence: a row that begins with them is a wrapped one, at column 4 beside the bar
        for (const l of zone.filter((x) => x.text.trimStart().startsWith(words))) expect(l).toMatchObject({ cls: expect.stringContaining('card-fence') });
      }
    }
    for (const size of SIZES) for (const card of [FENCED, RAW]) {
      const a = await see('card-paths', card, { ...size, open: true });
      for (const zone of [a.stack, a.pinned]) {
        hangs(zone, zone === a.stack);
        expect(zone.filter((l) => l.col !== null && l.col < 3.7 && l.text.trimStart().startsWith(words))).toEqual([]);
      }
    }
  }, 300_000);

  it('a long clean path and a name that is a run of spaces: no row of either starts at the card’s edge', async () => {
    for (const size of SIZES) for (const [name, shot] of [['names long', 'long-path'], ['names gap', 'spaces']] as const) {
      for (const theme of ['day', 'night'] as const) {
        const a = await see('card-names', id(name), { ...size, theme, shot: `${shot}-${size.width}` });
        hangs(a.stack, true);
        hangs(a.pinned);
      }
      const open = await see('card-names', id(name), { ...size, open: true });
      hangs(open.stack, true);
    }
    for (const theme of ['day', 'night'] as const) for (const card of ['names hostile tainted', 'names net run plain', 'names net run plain tainted', 'names net run tainted', 'names net run long']) for (const size of SIZES) {
      const a = await see('card-names', id(card), { ...size, theme, shot: `${card.slice(6).replace(/ /g, '-')}-${size.width}` });
      hangs(a.stack);
      hangs(a.pinned);
    }
    const tainted = await see('card-names', id('names long'), {});
    expect(tainted.stack.find((l) => l.cls.includes('taint-line'))!.text).toMatch(/^This session read a web page/);
  }, 300_000);

  it('Resume, a Bash card in another folder, the re-pin and Run with network hang the same way', async () => {
    for (const [name, shot] of [['names resume', 'resume'], ['names runs in', 'runs-in'], ['names runs in unclean', 'runs-in-unclean'], ['names repin', 'repin'], ['names net run', 'net-run']] as const) {
      for (const theme of ['day', 'night'] as const) {
        const a = await see('card-names', id(name), { theme, shot, open: name === 'names resume' && theme === 'night' });
        hangs(a.stack, name !== 'names runs in');
      }
      hangs((await see('card-names', id(name), { ...SIZES[0]!, open: name === 'names resume' })).stack, name !== 'names runs in');
    }
  }, 300_000);

  /** Each set of cards alone in the pinned zone in turn, on one page: the keys of each card of the set, in the order they stand. */
  const pinnedOf = async (fixture: string, sets: string[][], size: { width: number; height: number }, theme: 'day' | 'night' = 'day', shot = ''): Promise<Keys[][]> => {
    const all = sets.flat().map((x) => `!!document.querySelector('#pinned section.card[data-card-id=${JSON.stringify(x)}]')`).join(' && ');
    const r = (await shootLeaf({ chrome, url: fixtureUrl(p.url, fixture, theme, 'off'), ...size, timeoutMs: 90_000, actions: [
      { until: all, as: 'the cards' },
      ...sets.flatMap((ids, i) => [{ read: only(ids, false), as: `n${i}` }, { wait: 150 }, { read: `[${ids.map(pinnedKeys).join(', ')}]`, as: `k${i}` }]),
    ] })) as { png: Buffer; acted: Record<string, Keys[]> };
    if (SHOTS && shot) {
      mkdirSync(SHOTS, { recursive: true });
      writeFileSync(path.join(SHOTS, `${shot}-${size.width}x${size.height}-${theme === 'day' ? 'light' : 'dark'}.png`), r.png);
    }
    return sets.map((_, i) => r.acted[`k${i}`]!.sort((a, b) => a.titleTop - b.titleTop));
  };
  const WINDOWS = [{ width: 1024, height: 768 }, { width: 1024, height: 900 }, { width: 1280, height: 900 }, { width: 1440, height: 1000 }];
  const inZone = (k: Keys, what: unknown): void => {
    expect(k.scrollTop, JSON.stringify([what, k])).toBe(0);
    expect(k.keysTop, JSON.stringify([what, k])).toBeGreaterThanOrEqual(k.zoneTop);
    expect(k.keysBottom, JSON.stringify([what, k])).toBeLessThanOrEqual(k.zoneBottom + 0.5);
    expect(k.cue, JSON.stringify([what, k])).toBe(k.bodyScrolls); // a body cut short says so, and one shown whole does not
  };

  it('a pinned card’s keys are in the zone when it arrives, before anyone scrolls', async () => {
    const names = ['names hostile tainted', 'names long', 'names gap', 'names net run', 'names net run tainted', 'names net run plain', 'names net run plain tainted', 'names net run long', 'names check', 'names check paused', 'names resume', 'names runs in unclean'];
    for (const size of WINDOWS) {
      inZone((await pinnedOf('card-paths', [[FENCED], [PLAIN]], size))[0]![0]!, [size, 'hostile']);
      const seen = await pinnedOf('card-names', names.map((x) => [id(x)]), size);
      seen.forEach(([k], i) => inZone(k!, [size, names[i]]));
      // Run with network shows a short command whole, its folder's fence with it; only a long one is cut short, with the cue
      names.forEach((x, i) => x.startsWith('names net run') && expect(seen[i]![0]!.cue, JSON.stringify([size, x])).toBe(x === 'names net run long'));
    }
  }, 300_000);

  it('two cards pending at once: the first one’s keys are in the zone', async () => {
    for (const size of WINDOWS) for (const [pair, shot] of [[['names hostile tainted', 'names net run plain'], 'two-pending'], [['names net run', 'names long'], 'two-pending-net-first']] as const) for (const theme of ['day', 'night'] as const) {
      const [first] = (await pinnedOf('card-names', [pair.map(id)], size, theme, shot))[0]!;
      inZone(first!, [size, pair]);
    }
  }, 300_000);

  it('Resume, a contained check and Run with network: the fence of a name the face says is below is on the face, details closed', async () => {
    for (const name of ['names resume', 'names check', 'names check paused', 'names net run']) for (const theme of ['day', 'night'] as const) for (const size of SIZES) {
      const a = await see('card-names', id(name), { ...size, theme, shot: `${name.slice(6).replace(/ /g, '-')}-closed-${size.width}` });
      for (const zone of [a.stack, a.pinned]) {
        hangs(zone);
        const at = (re: RegExp): number => zone.findIndex((l) => re.test(l.text.trimStart()));
        const says = zone.map((l) => l.text).join('').replace(/\s+/g, '');
        expect(says).toMatch(/\((?:filename|folder),shownbelow\)/);
        // every line that says so stands above the fence it points at (the words may wrap: the row that ends them counts)
        const pointers = zone.flatMap((l, i) => (/below\)/.test(l.text) ? [i] : []));
        expect(pointers.length, JSON.stringify(zone)).toBeGreaterThan(0);
        for (const i of pointers) expect(i, JSON.stringify(zone)).toBeLessThan(at(/^│ "line/));
        expect(at(/^│ "line/), JSON.stringify(zone)).toBeGreaterThan(at(/^(?:paused|contained:|runs outside)/));
        expect(says.split('"line').length - 1).toBe(1);
      }
    }
  }, 300_000);

  it('an ordinary card draws its path in the title and on its path line, as before', async () => {
    const a = await see('card-paths', PLAIN, { open: true, shot: 'ordinary' });
    const all = a.stack.map((l) => l.text).join('').replace(/\s+/g, '');
    expect(all).toContain('AllowWrite/Users/matt/code/billing/notes.md');
    expect(all).toContain('path:/Users/matt/code/billing/notes.md');
    hangs(a.stack, true);
  }, 180_000);
});

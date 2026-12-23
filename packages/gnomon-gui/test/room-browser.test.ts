/**
 * #gui-room in a REAL Chrome over the fixture preview (opt-in: GNOMON_BROWSER_TESTS=1), with real (trusted) pointer
 * and key input on the `rooms` fixture: the rail groups a repo's sessions under one header, across lanes; the header
 * folds and unfolds its rows; `+` then Enter opens the sheet on the group and asks the kernel for a session in the
 * group's folder, with no worktree; the pin's undo line. With GNOMON_SHOTS_DIR set it saves the rail and the sheet.
 *
 * The preview kernel lives in the page, so a reload starts it again from the fixture: that a fold survives a reload
 * is checked through the prefs store in test/room.test.ts, not here.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sha256Tagged } from '@a-company/gnomon-contracts';
// @ts-expect-error plain .mjs dev script (no types)
import { findChrome, shootLeaf } from '../scripts/board-leaf-shots.mjs';
// @ts-expect-error plain .mjs dev script (no types)
import { fixtureUrl, startPreview } from '../scripts/preview.mjs';
import { folderLocationHash } from '../src/core/room.js';
import { hsidOf } from '../src/preview/fixtures.js';

const SHOTS = process.env.GNOMON_SHOTS_DIR ?? '';
const keep = (name: string, png: Buffer): void => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  writeFileSync(path.join(SHOTS, `room-${name}.png`), png);
};
const chrome = findChrome() as string | null;
const ASKED = process.env.GNOMON_BROWSER_TESTS === '1';
const BILLING = sha256Tagged('preview repo billing');
const WARP = folderLocationHash('/Users/matt/code/warpline');
const grp = (k: string): string => `#session-list [data-grp="${k}"]`;
const add = (k: string): string => `#session-list [data-gadd="${k}"]`;
const rail = `(() => [...document.querySelectorAll('#session-list .grp')].map((g) => ({ head: g.querySelector('.gname .sr-only')?.textContent ?? g.querySelector('.gname')?.textContent ?? g.querySelector('.undo-line span')?.textContent ?? null, count: g.querySelector('.gcount')?.textContent ?? null, expanded: g.querySelector('[data-grp]')?.getAttribute('aria-expanded') ?? null, rows: [...g.querySelectorAll('button[data-hsid]')].map((b) => b.dataset.hsid), lanes: [...g.querySelectorAll('.lane-head')].map((l) => l.textContent), hid: g.querySelector('.hid')?.textContent ?? null })))()`;
const sheet = `(() => { const d = document.getElementById('new-session-dialog'); const a = document.activeElement; return { open: !d.hidden, hung: d.classList.contains('ns-hung'), title: document.getElementById('ns-title').textContent, fact: document.getElementById('ns-fact').hidden ? null : document.getElementById('ns-fact').textContent, folderShown: !document.getElementById('ns-folder').hidden, focus: a ? (a.id || a.dataset.gadd || a.tagName) : null, openOff: document.getElementById('ns-open').disabled }; })()`;

describe.skipIf(!ASKED)('#gui-room in a real Chrome', () => {
  let p: { url: string; close: () => Promise<void> };
  beforeAll(async () => {
    expect(chrome, 'GNOMON_BROWSER_TESTS=1 and no Chrome on this host (set GNOMON_CHROME to its path)').not.toBeNull();
    p = await startPreview({ port: 0 });
  }, 60_000);
  afterAll(() => p.close());
  const real = async (actions: unknown[], o: { theme?: 'day' | 'night'; width?: number; height?: number; shot?: string; fixture?: string } = {}): Promise<Record<string, any>> => {
    const r = (await shootLeaf({ chrome, url: fixtureUrl(p.url, o.fixture ?? 'rooms', o.theme ?? 'day', 'off'), width: o.width ?? 1440, height: o.height ?? 900, timeoutMs: 90_000, actions })) as { png: Buffer; acted: Record<string, unknown> };
    if (o.shot) keep(o.shot, r.png);
    return r.acted;
  };

  it('the rail groups a repo’s sessions under one header, across lanes, with the hidden line; the header folds and unfolds them', async () => {
    const a = await real([
      { until: `!!document.querySelector('${grp(BILLING)}')`, as: 'the billing group' },
      { read: rail, as: 'first' },
      { press: grp(BILLING) }, { wait: 150 }, { read: rail, as: 'folded' },
      { read: `document.activeElement?.dataset.grp ?? null`, as: 'focusAfterFold' },
      { key: 'Enter', text: '\r' }, { wait: 150 }, { read: rail, as: 'unfolded' },
    ]);
    const billing = (v: Array<Record<string, any>>) => v.find((g) => g.head === 'billing')!;
    expect(a.first.map((g: Record<string, unknown>) => g.head)).toEqual(['atelier', 'billing', 'gnomon-web', 'ledgerette', 'warpline', '~/Desktop/scratch']);
    expect(billing(a.first).rows).toEqual([hsidOf('room billing-ui'), hsidOf('room billing-docs'), hsidOf('room billing-api')]);
    expect(billing(a.first).lanes).toEqual(['main checkout · on main', 'worktree fix-rounding']);
    expect(billing(a.first).hid).toBe('1 hidden · holds git');
    expect(billing(a.first).count).toBe('3 · 1 hidden');
    expect(a.first.find((g: Record<string, unknown>) => g.head === 'gnomon-web')).toMatchObject({ expanded: 'false', rows: [], count: '2 · 1 card' });
    expect(a.first.find((g: Record<string, unknown>) => g.head === 'warpline')).toMatchObject({ expanded: null, rows: [], count: 'none live' });
    expect(billing(a.folded)).toMatchObject({ expanded: 'false', rows: [] });
    expect(billing(a.folded).count).toBe('3 · 1 card');
    expect(a.focusAfterFold).toBe(BILLING); // the repaint kept focus on the header
    expect(billing(a.unfolded)).toMatchObject({ expanded: 'true' });
    expect(billing(a.unfolded).rows).toHaveLength(3);
  }, 120_000);

  it('+ then Enter: the sheet hangs from the group with its fact line and Open focused; Enter asks for a session in the group’s folder, with no worktree', async () => {
    const a = await real([
      { until: `!!document.querySelector('${add(BILLING)}')`, as: 'the billing group' },
      { read: `(globalThis.__previewOpens = [], document.querySelector('${add(BILLING)}').focus(), 1)`, as: 'f' },
      { key: 'Enter', text: '\r' },
      { until: `document.activeElement?.id === 'ns-open' && !document.getElementById('ns-open').disabled`, as: 'Open focused' },
      { read: sheet, as: 'opened' },
      { read: `document.querySelector('${add(BILLING)}').getAttribute('aria-expanded')`, as: 'pressed' },
      { key: 'Enter', text: '\r' },
      { until: `globalThis.__previewOpens.length > 0`, as: 'session.open sent' },
      { read: `globalThis.__previewOpens`, as: 'opens' },
      { wait: 300 }, { read: sheet, as: 'refused' },
      { key: 'Escape' }, { wait: 200 }, { read: sheet, as: 'closed' },
    ], { shot: SHOTS ? 'sheet' : undefined });
    expect(a.opened).toMatchObject({ open: true, hung: true, title: 'New session in billing', fact: '3 sessions here too · 1 working · 1 hidden · same checkout', folderShown: false, focus: 'ns-open', openOff: false });
    expect(a.pressed).toBe('true');
    expect(a.opens).toHaveLength(1);
    expect(Object.keys(a.opens[0]).sort()).toEqual(['attended', 'cwd', 'model']);
    expect(a.opens[0]).toMatchObject({ cwd: '/Users/matt/code/billing', attended: true });
    // the preview kernel opens nothing: the refusal shows in place, with the folder field back
    expect(a.refused).toMatchObject({ open: true, folderShown: true, title: 'New session' });
    expect(a.closed.open).toBe(false);
  }, 120_000);

  it('unpinning the empty pinned location leaves "Unpinned warpline · Undo" with focus on Undo; Undo puts it back', async () => {
    const a = await real([
      { until: `!!document.querySelector('#session-list [data-gpin="${WARP}"]')`, as: 'the pinned location' },
      { read: `(document.querySelector('#session-list [data-gpin="${WARP}"]').focus(), document.activeElement.getAttribute('aria-pressed'))`, as: 'pressedBefore' },
      { key: 'Enter', text: '\r' }, { wait: 200 },
      { read: rail, as: 'unpinned' },
      { read: `document.activeElement?.dataset.gundo ?? null`, as: 'focusUndo' },
      { key: 'Enter', text: '\r' }, { wait: 200 },
      { read: rail, as: 'back' },
      { read: `document.activeElement?.dataset.gpin ?? null`, as: 'focusPin' },
    ]);
    expect(a.pressedBefore).toBe('true');
    expect(a.unpinned.map((g: Record<string, unknown>) => g.head)).toContain('Unpinned warpline');
    expect(a.focusUndo).toBe(WARP);
    expect(a.back.find((g: Record<string, unknown>) => g.head === 'warpline')).toMatchObject({ count: 'none live' });
    expect(a.focusPin).toBe(WARP);
  }, 120_000);

  it.each([['day', 1440], ['night', 1440], ['day', 1024]] as const)('a folded group with its header focused keeps its name, its card count and its lease mark beside the pin, %s at %d', async (theme, width) => {
    const box = (sel: string): string => `(() => { const r = document.querySelector('${sel}')?.getBoundingClientRect(); return r ? { l: r.left, r: r.right, w: r.width } : null; })()`;
    const head = `#session-list .grp-head:has([data-grp="${BILLING}"])`;
    const a = await real([
      { until: `!!document.querySelector('${grp(BILLING)}')`, as: 'the billing group' },
      { press: grp(BILLING) }, { wait: 200 },
      { read: `document.activeElement?.dataset.grp ?? null`, as: 'focus' },
      { read: `(() => { const n = document.querySelector('${head} .gname'); return { text: n.textContent, cut: n.scrollWidth > n.clientWidth + 1 }; })()`, as: 'name' },
      { read: box(`${head} .gname`), as: 'nameBox' }, { read: box(`${head} .att`), as: 'att' }, { read: box(`${head} .staple`), as: 'staple' }, { read: box(`${head} .grp-pin`), as: 'pin' }, { read: box(`${head} .grp-add`), as: 'add' },
      { read: `document.querySelector('${head} .gcount').textContent`, as: 'count' },
      { read: `(() => { const n = document.querySelector('${head} .gtext'); return { cut: n.scrollWidth > n.clientWidth + 1 }; })()`, as: 'text' },
    ], { theme, width, height: width === 1440 ? 900 : 768, shot: `folded-focused-${theme}-${width}` });
    expect(a.focus).toBe(BILLING);
    expect(a.name).toEqual({ text: 'billing', cut: false });
    expect(a.count).toBe('3 · 1 card');
    expect(a.text.cut, 'the count is not cut').toBe(false);
    expect(a.pin.w).toBeGreaterThanOrEqual(20); // shown, in its own slot
    for (const k of ['nameBox', 'att', 'staple']) expect(a[k].r, k).toBeLessThanOrEqual(a.pin.l + 0.5); // nothing under the pin
    expect(a.pin.r).toBeLessThanOrEqual(a.add.l + 0.5);
  }, 120_000);

  it.each([['day', 1440], ['day', 1024]] as const)('long and unusual folders are cut in the middle with every mark in place, %s at %d', async (theme, width) => {
    const a = await real([
      { until: `document.querySelectorAll('#session-list .gname.mid').length >= 4`, as: 'the folder groups' },
      { read: `([...document.querySelectorAll('#session-list .gname.mid')].pop().scrollIntoView({ block: 'end' }), 1)`, as: 's' }, { wait: 150 },
      { read: `[...document.querySelectorAll('#session-list .gname.mid')].map((n) => { const hd = n.querySelector('.hd'); const tl = n.querySelector('.tl'); const r = n.getBoundingClientRect(); return { said: n.querySelector('.sr-only').textContent, hd: hd.textContent, tl: tl.textContent, hdCut: hd.scrollWidth > hd.clientWidth + 1, tlCut: tl.scrollWidth > tl.clientWidth + 1, hdW: hd.getBoundingClientRect().width, inside: tl.getBoundingClientRect().right <= r.right + 0.5 }; })`, as: 'names' },
    ], { theme, width, height: width === 1440 ? 900 : 768, fixture: 'rooms-many', shot: `folders-${theme}-${width}` });
    expect(a.names.map((n: Record<string, unknown>) => n.said)).toEqual(['~/Documents/clients/northwind-renewal-2027', '~/Documents/clients/Q1 notes v2.1 (final).d', '~/Desktop/scratch', '~/Documents/проекты/שלום-עולם-договор-2027']);
    for (const n of a.names as Array<Record<string, any>>) {
      expect(n.inside, n.said).toBe(true);
      expect(n.hdW, n.said).toBeGreaterThan(15); // the head keeps its start
    }
  }, 120_000);

  it('a long session name: cut on one line, at rest, pointed at and focused alike (the rail holds still); the whole name is text for a screen reader, and no attribute holds it', async () => {
    const H = hsidOf('room northwind');
    const sel = `#session-list button[data-hsid="${H}"]`;
    const read = `(() => { const b = document.querySelector('${sel}'); const f = b.querySelector('.sn-full'); const c = b.querySelector('.sn-cut'); const fr = f.getBoundingClientRect(); return { full: f.textContent, cut: c.textContent, fullShown: fr.width > 40 && fr.height > 10, cutShown: c.getBoundingClientRect().width > 0, rowH: b.getBoundingClientRect().height, attrs: [...b.querySelectorAll('*'), b].flatMap((x) => [...x.attributes].map((t) => t.value)).join(' ') }; })()`;
    const a = await real([
      { until: `!!document.querySelector('${sel} .sn-full')`, as: 'the long row' },
      { read: `(document.querySelector('${sel}').scrollIntoView({ block: 'center' }), 1)`, as: 's' },
      { read, as: 'rest' },
      { read: `(document.querySelector('${sel}').focus(), 1)`, as: 'f' }, { wait: 100 },
      { read, as: 'focused' },
      { move: sel }, { wait: 100 },
      { read, as: 'pointed' },
    ], { fixture: 'rooms-many', shot: 'row-name-focused' });
    const full = 'move invoice rounding into the shared money module and keep the old export';
    expect(a.rest).toMatchObject({ full, fullShown: false, cutShown: true });
    expect(a.rest.cut).toBe("move invoice rounding into…");
    // rule rail-holds-still: focus and the pointer change neither the row's height nor which name is drawn
    for (const st of [a.focused, a.pointed]) {
      expect(st).toMatchObject({ full, fullShown: false, cutShown: true });
      expect(st.rowH).toBe(a.rest.rowH);
    }
    expect(a.focused.attrs).not.toContain('invoice');
  }, 120_000);

  it('a folder with non-Latin letters: found by the search, drawn inside its header, its path read as one string', async () => {
    const a = await real([
      { until: `document.querySelectorAll('#session-list .gname.mid').length >= 4`, as: 'the folder groups' },
      { read: `(() => { const i = document.getElementById('session-search'); i.value = 'contract'; i.dispatchEvent(new Event('input')); return 1; })()`, as: 's' }, { wait: 150 },
      { read: `[...document.querySelectorAll('#session-list .grp')].map((g) => { const n = g.querySelector('.gname.mid'); const t = n.querySelector('.tl').getBoundingClientRect(); const r = n.getBoundingClientRect(); return { said: n.querySelector('.sr-only').textContent, inside: t.right <= r.right + 0.5 && t.left >= r.left - 0.5, disabled: g.querySelector('[data-grp]').getAttribute('aria-disabled') }; })`, as: 'groups' },
    ], { fixture: 'rooms-many', shot: 'folder-non-latin' });
    expect(a.groups).toEqual([{ said: '~/Documents/проекты/שלום-עולם-договор-2027', inside: true, disabled: 'true' }]);
  }, 120_000);

  it.each([['day', 1440, 900], ['night', 1440, 900], ['day', 1024, 768], ['night', 1024, 768]] as const)('the launch sheet beside its group, %s at %d', async (theme, width, height) => {
    const a = await real([
      { until: `!!document.querySelector('${add(BILLING)}')`, as: 'the billing group' },
      { press: add(BILLING) },
      { until: `document.activeElement?.id === 'ns-open'`, as: 'Open focused' },
      { read: `(() => { const c = document.querySelector('.ns-card').getBoundingClientRect(); const k = document.querySelector('${add(BILLING)}').getBoundingClientRect(); const s = document.getElementById('pane-stack')?.getBoundingClientRect(); return { left: c.left, right: c.right, top: c.top, bottom: c.bottom, keyRight: k.right, keyTop: k.top, w: innerWidth, h: innerHeight }; })()`, as: 'g' },
    ], { theme, width, height, shot: `sheet-${theme}-${width}` });
    expect(a.g.left).toBeGreaterThan(a.g.keyRight); // beside the key, never over the group
    expect(a.g.right).toBeLessThanOrEqual(a.g.w);
    expect(a.g.bottom).toBeLessThanOrEqual(a.g.h);
    expect(Math.abs(a.g.top - a.g.keyTop)).toBeLessThanOrEqual(1);
  }, 120_000);

  /* ── the room leaf (slice 15) ── */
  const ROOMKEY = `#session-list [data-groom="${BILLING}"]`;
  const leafOpen = `!!document.querySelector('.rp-leaf:not([hidden]) .leaf-split')`;
  const nthLease = (n: number, key: 'enforce' | 'release'): string => `.rp-leaf .rp-leases [role=list] > .lease:nth-child(${n}) [data-rp-${key}]`;
  const leafRead = `(() => { const l = document.querySelector('.rp-leaf'); const a = document.activeElement; const s = l.querySelector('.rp-confirm'); return { hidden: l.hidden, title: l.querySelector('.leaf-head .title')?.textContent ?? null, sub: l.querySelector('.leaf-sub .txt')?.textContent ?? null, names: [...l.querySelectorAll('.ros .l1 strong')].map((x) => x.textContent), leases: [...l.querySelectorAll('.lease')].map((x) => x.querySelector('.k1').textContent + ' | ' + x.querySelector('.state').textContent), said: l.querySelector('.rp-said')?.textContent ?? null, focus: a ? (a.dataset.rpSheet ?? a.dataset.rp ?? a.dataset.groom ?? a.dataset.rpEnforce ?? a.dataset.rpRelease ?? a.tagName) : null, inSheet: !!(s && s.contains(a)), sheet: s ? { text: s.textContent, enforceOff: s.querySelector('[data-rp-sheet=enforce]')?.disabled ?? null, keys: [...s.querySelectorAll('button')].map((b) => b.textContent), describedBy: s.getAttribute('aria-describedby'), readout: document.getElementById(s.getAttribute('aria-describedby'))?.textContent ?? null } : null, asks: globalThis.__previewLeaseAsks ?? null, cols: getComputedStyle(l.querySelector('.leaf-split') ?? l).gridTemplateColumns, seg: l.querySelector('.rp-seg') ? getComputedStyle(l.querySelector('.rp-seg')).display : null }; })()`;

  it('the room key opens the leaf over the centre: roster by lane, leases, notices; Esc folds it and focus returns to the key', async () => {
    const a = await real([
      { until: `!!document.querySelector('${ROOMKEY}')`, as: 'the room key' },
      { press: ROOMKEY },
      { until: leafOpen, as: 'the leaf' },
      { read: leafRead, as: 'opened' },
      { key: 'Escape' }, { wait: 150 },
      { read: leafRead, as: 'folded' },
    ], { shot: 'leaf-day-1440' });
    expect(a.opened).toMatchObject({ hidden: false, title: 'billing › room', names: ['billing-ui', 'billing-docs', 'billing-api'], focus: 'fold' });
    expect(a.opened.sub).toBe('3 sessions and 1 hidden · 1 tainted · 2 lanes · 4 leases, 2 enforced');
    expect(a.opened.cols.split(' ')[0]).toBe('372px');
    expect(a.opened.seg).toBe('none');
    expect(a.opened.leases[0]).toContain('enforced by you until');
    expect(a.folded).toMatchObject({ hidden: true, focus: BILLING });
  }, 120_000);

  it('edits and a branch the kernel could not name: the notices say so in plain words, and the lane shows no branch', async () => {
    for (const theme of ['day', 'night'] as const) {
      const a = await real([
        { until: `!!document.querySelector('${ROOMKEY}')`, as: 'the room key' },
        { press: ROOMKEY }, { until: leafOpen, as: 'the leaf' }, { until: `document.querySelector('.rp-leaf').innerText.includes('edited too')`, as: 'the last notice' },
        { read: `document.querySelector('.rp-leaf').innerText.replace(/\\s+/g, ' ')`, as: 'text' },
      ], { theme, fixture: 'rooms-unnamed', shot: `unnamed-${theme === 'day' ? 'light' : 'dark'}` });
      expect(a.text).toContain('billing-docs edited a file whose name can’t be shown, inside billing-ui’s lease on “src/totals/”. The edit went ahead: the lease was not blocking it.');
      expect(a.text).toContain('billing-ui edited a file whose name can’t be shown, inside billing-docs’s lease on “docs/”. The edit went ahead: the lease was not blocking it.');
      expect(a.text).toContain('billing-docs edited a file whose name can’t be shown, which billing-ui edited too. The edit went ahead.');
      expect(a.text).toContain('the main checkout changed branch: “main” to a branch whose name can’t be shown');
      expect(a.text).not.toMatch(/undefined|null|unnamed|was denied/);
    }
  }, 120_000);

  it('release is one press: the lease id sent is the status’s, the row leaves with the next status', async () => {
    const a = await real([
      { until: `!!document.querySelector('${ROOMKEY}')`, as: 'the room key' },
      { press: ROOMKEY }, { until: leafOpen, as: 'the leaf' },
      { read: `(globalThis.__previewLeaseAsks = [], document.querySelector('${nthLease(3, 'release')}').dataset.rpRelease)`, as: 'id' },
      { press: nthLease(3, 'release') },
      { until: `document.querySelectorAll('.rp-leaf .lease').length === 3`, as: 'the row left' },
      { read: leafRead, as: 'after' },
    ]);
    expect(a.after.asks).toEqual([{ kind: 'request.lease.release', payload: { leaseId: a.id } }]);
    expect(a.after.leases.join('\n')).not.toContain('git');
  }, 120_000);

  it('two-step enforce: focus on cancel, Continue, then a step-2 key that is never the default, deaf for 500ms, deaf to Enter; Tab stays inside', async () => {
    const a = await real([
      { until: `!!document.querySelector('${ROOMKEY}')`, as: 'the room key' },
      { press: ROOMKEY }, { until: leafOpen, as: 'the leaf' },
      { read: `(globalThis.__previewLeaseAsks = [], 1)`, as: 'x' },
      { press: nthLease(2, 'enforce') },
      { until: `document.activeElement?.dataset.rpSheet === 'cancel' && !document.querySelector('[data-rp-sheet=continue]')?.disabled`, as: 'step 1, cancel focused' },
      { read: leafRead, as: 'step1' },
      { key: 'Tab' }, { key: 'Tab' }, { key: 'Tab' },
      { read: leafRead, as: 'tabbed' },
      { press: '[data-rp-sheet=continue]' },
      { press: '[data-rp-sheet=enforce]' },
      { read: leafRead, as: 'tooSoon' },
      { wait: 600 },
      { read: `(document.querySelector('[data-rp-sheet=enforce]').focus(), 1)`, as: 'f' },
      { key: 'Enter', text: '\r' }, { wait: 200 },
      { read: leafRead, as: 'enter' },
      { press: '[data-rp-sheet=enforce]' },
      { until: `(globalThis.__previewLeaseAsks ?? []).length === 1 && !document.querySelector('.rp-confirm')`, as: 'enforced' },
      { until: `[...document.querySelectorAll('.rp-leaf .lease .state')][1]?.textContent.startsWith('enforced by you')`, as: 'the row is enforced' },
      { read: leafRead, as: 'after' },
      { read: `document.body.textContent.includes('release is one press')`, as: 'toast' },
    ], { shot: 'leaf-enforce-step2' });
    expect(a.step1.sheet.keys).toEqual(['cancel', 'Continue…']);
    expect(a.step1.sheet.text).toContain('Two steps, because the holder is tainted and the path is a top-level folder.');
    expect(a.step1.sheet.describedBy).toBe('rp-sheet-read');
    expect(a.step1.sheet.readout).toContain('it asked for “docs/”');
    expect(a.step1.sheet.readout).toContain('billing-docs · ◌ tainted: it has read outside text');
    expect(a.step1.sheet.readout).toContain('billing-ui and 1 hidden session, the other sessions in this lane');
    expect(a.tabbed.inSheet).toBe(true);
    expect(a.tooSoon.asks).toEqual([]); // the press inside the first half second did nothing
    expect(a.tooSoon.sheet.keys).toEqual(['back', 'Enforce until 14:45']);
    expect(a.enter.asks).toEqual([]); // Enter never enforces in the two-step form
    expect(a.after.asks).toEqual([{ kind: 'request.lease.enforce', payload: { leaseId: expect.stringMatching(/^lease:/) } }]);
    expect(a.after.leases[1]).toContain('enforced by you until 14:45');
    expect(a.toast).toBe(true);
  }, 120_000);

  it('the normal enforce form opens on cancel; Esc cancels it and nothing is sent', async () => {
    const a = await real([
      { until: `!!document.querySelector('${ROOMKEY}')`, as: 'the room key' },
      { press: ROOMKEY }, { until: leafOpen, as: 'the leaf' },
      { read: `(globalThis.__previewLeaseAsks = [], 1)`, as: 'x' },
      { press: nthLease(4, 'enforce') },
      { until: `document.activeElement?.dataset.rpSheet === 'cancel' && document.querySelector('[data-rp-sheet=enforce]')?.disabled === false`, as: 'ready' },
      { read: leafRead, as: 'sheet' },
      { key: 'Escape' }, { wait: 150 },
      { read: leafRead, as: 'cancelled' },
    ], { theme: 'night', shot: 'leaf-enforce-normal-night' });
    expect(a.sheet.sheet.keys).toEqual(['cancel', 'Enforce until 14:45']);
    expect(a.sheet.sheet.readout).toContain('billing-api · not tainted');
    expect(a.sheet.sheet.readout).toContain('nobody else is in this lane now');
    expect(a.cancelled).toMatchObject({ hidden: false, sheet: null, asks: [] });
  }, 120_000);

  it('at 1024 the leaf is one column and the segment key switches sessions, leases and notices', async () => {
    const a = await real([
      { until: `!!document.querySelector('${ROOMKEY}')`, as: 'the room key' },
      { press: ROOMKEY }, { until: leafOpen, as: 'the leaf' },
      { read: leafRead, as: 'narrow' },
      { press: '.rp-seg [data-rp-pane=leases]' }, { wait: 100 },
      { read: `[getComputedStyle(document.querySelector('.rp-roster')).display, getComputedStyle(document.querySelector('.rp-leases')).display]`, as: 'leases' },
    ], { width: 1024, height: 768, shot: 'leaf-day-1024' });
    expect(a.narrow.seg).not.toBe('none');
    expect(a.narrow.cols.split(' ')).toHaveLength(1);
    expect(a.leases).toEqual(['none', 'block']);
  }, 120_000);

  it.each([['day', 1440, 900, 'leaf'], ['night', 1440, 900, 'leaf'], ['day', 1440, 900, 'step2'], ['night', 1024, 768, 'step2']] as const)('the leaf as drawn, %s at %d (%s)', async (theme, width, height, what) => {
    const a = await real([
      { until: `!!document.querySelector('${ROOMKEY}')`, as: 'the room key' },
      { press: ROOMKEY }, { until: leafOpen, as: 'the leaf' },
      ...(what === 'step2' ? [{ press: width < 1200 ? '.rp-seg [data-rp-pane=leases]' : ROOMKEY }, { wait: 50 }, { press: nthLease(2, 'enforce') }, { until: `!document.querySelector('[data-rp-sheet=continue]')?.disabled && !!document.querySelector('[data-rp-sheet=continue]')`, as: 'step 1' }, { press: '[data-rp-sheet=continue]' }, { wait: 50 }] : []),
      { read: `(() => { const s = document.querySelector('.rp-confirm')?.getBoundingClientRect(); const l = document.querySelector('.rp-leaf').getBoundingClientRect(); return s ? { inside: s.left >= l.left && s.right <= l.right + 0.5 && s.bottom <= l.bottom + 0.5 && s.top >= l.top, w: Math.round(s.width) } : null; })()`, as: 'sheet' },
    ], { theme, width, height, shot: `leaf-${what}-${theme}-${width}` });
    if (what === 'step2') expect(a.sheet).toMatchObject({ inside: true });
    if (what === 'step2' && width >= 1200) expect(a.sheet.w).toBe(420);
  }, 120_000);

  it('B1: a repaint keeps the column’s scroll, and the hung row is brought into view and kept there; B2: the tab is level with its row', async () => {
    const a = await real([
      { until: `!!document.querySelector('${ROOMKEY}')`, as: 'the room key' },
      { press: ROOMKEY }, { until: leafOpen, as: 'the leaf' },
      { read: `(() => { const c = document.querySelector('.rp-leaf .lcol'); c.scrollTop = 120; return c.scrollTop; })()`, as: 'scrolled' },
      { press: nthLease(2, 'enforce') },
      { until: `!!document.querySelector('[data-rp-sheet=continue]') && !document.querySelector('[data-rp-sheet=continue]').disabled`, as: 'step 1' },
      { read: `(() => { const l = document.querySelector('.rp-leaf').getBoundingClientRect(); const c = document.querySelector('.rp-leaf .lcol'); const row = document.querySelector('.rp-leaf .lease.hung').getBoundingClientRect(); const s = document.querySelector('.rp-confirm'); const sr = s.getBoundingClientRect(); const tab = getComputedStyle(s, '::after'); return { top: c.scrollTop, rowIn: row.top >= l.top && row.bottom <= l.bottom, bar: getComputedStyle(document.querySelector('.rp-leaf .lease.hung')).boxShadow !== 'none', tabTop: Math.round(sr.top + parseFloat(tab.top)), rowTop: Math.round(row.top) }; })()`, as: 'after' },
    ], { width: 1440, height: 640, shot: 'leaf-short-sheet' });
    expect(a.scrolled).toBe(120);
    expect(a.after.rowIn).toBe(true);
    expect(a.after.bar).toBe(true);
    expect(Math.abs(a.after.tabTop - a.after.rowTop)).toBeLessThanOrEqual(1);
    expect(a.after.top).toBeGreaterThan(0); // never snapped back to the top
  }, 120_000);

  it('B3: a keyboard release moves focus to the next lease row and says what it did, politely', async () => {
    const a = await real([
      { until: `!!document.querySelector('${ROOMKEY}')`, as: 'the room key' },
      { press: ROOMKEY }, { until: leafOpen, as: 'the leaf' },
      { read: `(globalThis.__previewLeaseAsks = [], document.querySelector('${nthLease(3, 'release')}').focus(), document.querySelector('${nthLease(4, 'enforce')}').closest('[data-rp-lease]').dataset.rpLease)`, as: 'nextId' },
      { key: 'Enter', text: '\r' },
      { until: `document.querySelectorAll('.rp-leaf .lease').length === 3 && (document.querySelector('.rp-live')?.textContent ?? '') !== ''`, as: 'released and said' },
      { read: `(() => { const a = document.activeElement; return { row: a?.closest('[data-rp-lease]')?.dataset.rpLease ?? null, tag: a?.tagName ?? null, live: document.querySelector('.rp-live').textContent, role: document.querySelector('.rp-live').getAttribute('role') }; })()`, as: 'after' },
    ]);
    expect(a.after).toEqual({ row: a.nextId, tag: 'BUTTON', live: 'You released the lease on git held by a hidden session. Its holder is told.', role: 'status' });
  }, 120_000);

  it('R4-1, R5-1: Enter held on a release releases one lease only, though focus moves to the next row’s release (release has no undo); held on talk it presses once', async () => {
    // the second row (docs) is released; focus lands on the third row's only key, its release (git), while Enter still repeats
    const held = (key: 'Enter' | ' ', text: string): unknown[] => [
      { until: `!!document.querySelector('${ROOMKEY}')`, as: 'the room key' },
      { press: ROOMKEY }, { until: leafOpen, as: 'the leaf' },
      { read: `(globalThis.__previewLeaseAsks = [], document.querySelector('${nthLease(2, 'release')}').focus(), document.activeElement?.dataset.rpRelease ?? null)`, as: 'focused' },
      { key, text, held: 25 }, // 25 repeats 80ms apart: about two seconds, four times the hold
      { until: `document.querySelectorAll('.rp-leaf .lease').length < 4`, as: 'released' },
      { wait: 700 },
      { read: `({ asks: globalThis.__previewLeaseAsks.length, rows: document.querySelectorAll('.rp-leaf .lease').length, onRelease: !!document.activeElement?.dataset.rpRelease })`, as: 'after' },
    ];
    const enter = await real(held('Enter', '\r'));
    expect(enter.focused).not.toBeNull();
    expect(enter.after).toEqual({ asks: 1, rows: 3, onRelease: true });
    const space = await real(held(' ', ' '));
    expect(space.after).toEqual({ asks: 1, rows: 3, onRelease: true });
    // R5-1: the same on any key of the leaf: Enter held on a roster row's `talk` presses it once (each press attaches or detaches voice)
    const talk = await real([
      { until: `!!document.querySelector('${ROOMKEY}')`, as: 'the room key' },
      { press: ROOMKEY }, { until: leafOpen, as: 'the leaf' },
      { read: `(globalThis.__talkPresses = 0, document.querySelector('.rp-leaf').addEventListener('click', (e) => { if (e.target.closest('[data-rp-talk]')) globalThis.__talkPresses++; }, true), document.querySelector('.rp-leaf [data-rp-talk]').focus(), !!document.activeElement?.dataset.rpTalk)`, as: 'focused' },
      { key: 'Enter', text: '\r', held: 25 },
      { wait: 300 },
      { read: `globalThis.__talkPresses`, as: 'presses' },
    ]);
    expect(talk.focused).toBe(true);
    expect(talk.presses).toBe(1);
  }, 240_000);
});

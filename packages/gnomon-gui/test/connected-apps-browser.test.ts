/**
 * #gui-connected-apps in a REAL Chrome over the fixture preview (opt-in: GNOMON_BROWSER_TESTS=1): trusted presses and
 * keys walk connect, card, accept and the app's row; the traps of the screens' section 8 (no Enter accepts, the 500 ms,
 * the countdown rebuilds nothing, focus and a half-typed number survive repaints, a number left by a press is saved and
 * that press still lands).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs dev script (no types)
import { findChrome, shootLeaf } from '../scripts/board-leaf-shots.mjs';
// @ts-expect-error plain .mjs dev script (no types)
import { fixtureUrl, startPreview } from '../scripts/preview.mjs';

const chrome = findChrome() as string | null;
const ASKED = process.env.GNOMON_BROWSER_TESTS === '1';
const act = (a: string, v?: string): string => `#settings-body [data-lm-act="app:${a}"]${v ? `[data-lm-value="${v}"]` : ''}`;
const FOCUS = "(document.activeElement.dataset.lmAct || document.activeElement.id || document.activeElement.className || document.activeElement.tagName) + '|' + (document.activeElement.dataset.lmValue || document.activeElement.dataset.appField || '')";
const TEXT = "document.querySelector('[data-section=\"connected-apps\"]').textContent";
const APPS = 'globalThis.gnomonPreviewApps';
const KEEP = '#settings-body [data-app-field="all|endedKeep"]';
const ACCEPT = '#settings-body [data-lm-act="app:accept"]';

describe.runIf(ASKED)('Connected apps in Chrome', () => {
  let p: { url: string; close: () => Promise<void> };
  beforeAll(async () => {
    expect(chrome, 'Chrome is installed').not.toBeNull();
    p = await startPreview({ port: 0 });
  }, 60_000);
  afterAll(() => p?.close());
  const run = async (fixture: string, actions: unknown[]): Promise<Record<string, unknown>> => ((await shootLeaf({ chrome, url: fixtureUrl(p.url, fixture, 'day'), width: 1440, height: 900, actions })) as { acted: Record<string, unknown> }).acted;

  it('three presses connect an app; focus goes wait, card, the app’s name; Enter never accepts', async () => {
    const r = await run('apps-none', [
      { press: act('connect') },
      { until: "document.querySelector('#ca-wait-lead')" },
      { wait: 200 },
      { read: FOCUS, as: 'wait' },
      { read: `(${APPS}.raise(), 1)`, as: 'raised' },
      { until: `document.querySelector('${ACCEPT}')` },
      { read: `document.querySelector('${ACCEPT}').getAttribute('aria-disabled')`, as: 'armed' },
      { until: `document.querySelector('${ACCEPT}').getAttribute('aria-disabled') === null` },
      { read: FOCUS, as: 'card' },
      { key: 'Enter', text: '\r' },
      { key: 'Tab' },
      { read: FOCUS, as: 'first' },
      { key: 'Tab' },
      { read: FOCUS, as: 'second' },
      { key: 'Enter', text: '\r' },
      { wait: 1200 },
      { read: `${APPS}.apps.length`, as: 'afterEnter' },
      { read: "document.title + [...document.querySelectorAll('[title]')].map((e) => e.title).join(' ') + [...document.querySelectorAll('.toast')].map((e) => e.textContent).join(' ')", as: 'titles' },
      { press: act('accept') },
      { read: `document.querySelector('${ACCEPT}').textContent`, as: 'busy' },
      { until: "document.querySelector('#settings-body .ca-pair .stamp.on')" },
      { read: "document.querySelector('#settings-body .ca-pair .stamp').textContent", as: 'stamp' },
      { until: `${TEXT}.includes('It sees 6 sessions now')` },
      { read: TEXT, as: 'text' },
      { read: "document.activeElement.dataset.caName ? 'name' : document.activeElement.outerHTML.slice(0, 200)", as: 'after' },
    ]);
    expect(r.wait).toBe('ca-wait-lead|');
    expect(r.armed).toBe('true');
    expect(String(r.card)).toContain('ca-pair');
    expect(String(r.first)).toContain('app:not-now');
    expect(String(r.second)).toContain('app:accept');
    expect(r.afterEnter).toBe(0);
    expect(String(r.titles)).not.toMatch(/481902|481 902|4 8 1/);
    expect(r.busy).toBe('Waiting for your password…');
    expect(r.stamp).toBe('CONNECTED');
    expect(String(r.text)).toContain('Connected. This is what com.example.tideboard sees now.');
    expect(r.after).toBe('name');
  }, 90_000);

  it('the countdown replaces no node: only the time and the edge change', async () => {
    const r = await run('apps-none', [
      { press: act('connect') },
      { until: "document.querySelector('#settings-body [data-ca-edge]')" },
      { wait: 600 },
      { read: "(globalThis.__m = [], new MutationObserver((l) => l.forEach((m) => globalThis.__m.push(m.type + ':' + (m.target.nodeType === 3 ? m.target.parentElement.className : m.target.className)))).observe(document.querySelector('[data-section=\"connected-apps\"]'), { subtree: true, childList: true, characterData: true, attributes: true }), 1)", as: 'on' },
      { wait: 1900 },
      { read: '[...new Set(globalThis.__m)]', as: 'changed' },
    ]);
    expect((r.changed as string[]).sort()).toEqual(['attributes:ca-wait-r', 'characterData:ca-time']);
  }, 60_000);

  it('a half-typed number keeps its text, caret and focus over a status read; Esc puts the old one back', async () => {
    const r = await run('apps-limits', [
      { press: act('limits') },
      { press: act('group', 'sent') },
      { press: KEEP },
      { read: `(document.querySelector('${KEEP}').select(), 1)`, as: 'sel' },
      { key: '9' },
      { read: `(globalThis.__node = document.querySelector('${KEEP}'), 1)`, as: 'held' },
      { until: `document.querySelector('${KEEP}') !== globalThis.__node`, as: 'the sheet repainted', timeoutMs: 25_000 },
      { read: `document.querySelector('${KEEP}').value + '|' + document.querySelector('${KEEP}').selectionStart`, as: 'typed' },
      { read: FOCUS, as: 'focus' },
      { key: 'Escape' },
      { wait: 150 },
      { read: `document.querySelector('${KEEP}').value`, as: 'back' },
      { read: "document.getElementById('settings').hidden", as: 'closed' },
    ]);
    expect(r.typed).toBe('9|1');
    expect(String(r.focus)).toContain('all|endedKeep');
    expect([r.back, r.closed]).toEqual(['60', false]);
  }, 60_000);

  it('a number left by pressing another key is saved, and that press still lands', async () => {
    const r = await run('apps-limits', [
      { press: act('limits') },
      { press: act('group', 'sent') },
      { press: KEEP },
      { read: `(document.querySelector('${KEEP}').select(), 1)`, as: 'sel' },
      { key: '9' },
      { press: act('set', 'all|loopSessions|on') },
      { wait: 900 },
      { read: `[${APPS}.setting({ kind: 'all' }, 'endedKeep'), ${APPS}.setting({ kind: 'all' }, 'loopSessions'), ${TEXT}.includes('Not saved')]`, as: 'saved' },
    ]);
    expect(r.saved).toEqual([9, 'on', false]);
  }, 60_000);

  it('arrows move inside an On/Off pair and choose nothing; Space chooses', async () => {
    const r = await run('apps-limits', [
      { press: act('set', 'all|connect|on') },
      { wait: 200 },
      { key: 'ArrowRight' },
      { read: FOCUS, as: 'moved' },
      { read: `${APPS}.asked.filter((a) => a.kind === 'request.app.settings').length`, as: 'sent' },
      { key: ' ', text: ' ' },
      { wait: 500 },
      { read: `${APPS}.setting({ kind: 'all' }, 'connect')`, as: 'chosen' },
      { read: FOCUS, as: 'kept' },
    ]);
    expect(String(r.moved)).toContain('all|connect|off');
    expect(r.sent).toBe(0);
    expect(r.chosen).toBe('off');
    expect(String(r.kept)).toContain('all|connect|off');
  }, 60_000);

  it('a second button, a lost release or a closed sheet never holds the code back; a real press does until it ends', async () => {
    const CARD = "!!document.querySelector('#settings-body .ca-pair')";
    const seen = (ms: number, as: string, first = ''): unknown => ({ read: `(${first}setTimeout(() => { globalThis.__${as} = ${CARD}; }, ${ms}), 1)`, as: `set-${as}` });
    const open = [{ press: act('connect') }, { until: "document.querySelector('#ca-wait-lead')" }, { wait: 200 }];
    const HEAD = '#settings-h-connected-apps';
    const right = await run('apps-none', [...open, { rightPress: HEAD }, { read: `(${APPS}.raise(), 1)`, as: 'r' }, { until: CARD, timeoutMs: 6000 }, { read: CARD, as: 'card' }]);
    expect(right.card).toBe(true);
    const held = await run('apps-none', [...open, seen(3600, 'down', `setTimeout(() => ${APPS}.raise(), 700), `), { holdPress: HEAD, ms: 4000 }, { wait: 200 }, { read: `[globalThis.__down, ${CARD}]`, as: 'v' }]);
    expect(held.v).toEqual([false, true]);
    const blurred = await run('apps-none', [...open, seen(3600, 'down', `setTimeout(() => { ${APPS}.raise(); window.dispatchEvent(new Event('blur')); }, 700), `), { holdPress: HEAD, ms: 4000 }, { read: 'globalThis.__down', as: 'v' }]);
    expect(blurred.v).toBe(true);
    const again = `setTimeout(() => ${APPS}.raise(), 700), setTimeout(() => document.getElementById('settings-close').click(), 800), setTimeout(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: ',', metaKey: true })), 1000), `;
    const closed = await run('apps-none', [...open, seen(3900, 'down', again), { holdPress: HEAD, ms: 4300 }, { read: 'globalThis.__down', as: 'v' }]);
    expect(closed.v).toBe(true);
  }, 120_000);

  it('Enter on “The codes match” says what does accept, in Settings and in the stack; a held Enter says it once', async () => {
    const said = (root: string): string => `[document.querySelectorAll('${root} .ca-pair .sf-result').length, document.querySelector('${root} .ca-pair .sf-result')?.textContent, document.activeElement.dataset.lmAct, ${APPS}.apps.length]`;
    const WHY = 'Not accepted. Enter doesn’t accept this card. Press Space or click the key.';
    const ready = (root: string): string => `document.querySelector('${root} [data-lm-act="app:accept"]')?.getAttribute('aria-disabled') === null`;
    const inSheet = await run('apps-card', [{ until: ready('#settings-body') }, { read: `(document.querySelector('${ACCEPT}').focus(), 1)`, as: 'f' }, { key: 'Enter', text: '\r', held: 3 }, { wait: 900 }, { read: said('#settings-body'), as: 'v' }, { key: ' ', text: ' ' }, { until: `${APPS}.apps.length === 1` }, { read: `${APPS}.apps.length`, as: 'space' }]);
    expect(inSheet.v).toEqual([1, WHY, 'app:accept', 0]);
    expect(inSheet.space).toBe(1);
    const inStack = await run('apps-card-stack', [{ until: ready('#stack') }, { read: "(document.querySelector('#stack [data-lm-act=\"app:accept\"]').focus(), 1)", as: 'f' }, { key: 'Enter', text: '\r' }, { wait: 900 }, { read: said('#stack'), as: 'v' }]);
    expect(inStack.v).toEqual([1, WHY, 'app:accept', 0]);
  }, 90_000);

  describe('the card comes first in the stack', () => {
    const TOP = "document.querySelector('#stack .card')?.classList.contains('ca-pair') === true";
    const DENY = '#stack .kind-knot [data-decision="deny"], #stack .card[data-card-id]:not(.ca-pair) [data-decision="deny"]';
    const COUNT = "document.querySelectorAll('#stack .card[data-card-id]:not(.ca-pair):not(.leaving)').length";
    const ready = [{ press: '#settings-close' }, { until: "document.getElementById('settings').hidden" }, { wait: 700 }, { read: COUNT, as: 'before' }];
    // when the first press after the card went down, against when the card landed
    const watch = { read: "(new MutationObserver((l, o) => { if (document.querySelector('#stack .ca-pair')) { globalThis.__in = performance.now(); o.disconnect(); } }).observe(document.getElementById('stack'), { childList: true }), addEventListener('pointerdown', () => { if (globalThis.__in && !globalThis.__late) globalThis.__late = performance.now() - globalThis.__in; }, true), 1)", as: 'w' };

    it('a press under way keeps its key: the card waits for it, then lands on top', async () => {
      const r = await run('apps-wait', [...ready, { read: `(setTimeout(() => ${APPS}.raise(), 600), setTimeout(() => { globalThis.__mid = !!document.querySelector('#stack .ca-pair'); }, 1200), 1)`, as: 's' }, { holdPress: DENY, ms: 1700 }, { until: TOP }, { wait: 2200 }, { read: `[globalThis.__mid, ${COUNT}, ${TOP}, ${APPS}.apps.length, !!${APPS}.status().pairing]`, as: 'v' }]);
      expect(r.v).toEqual([false, (r.before as number) - 1, true, 0, true]);
    }, 60_000);

    it('a press that lands as the card does counts for no card, new or moved, however long it is held; the next one does', async () => {
      const NOT_NOW = '#stack .ca-pair [data-lm-act="app:not-now"]';
      const PAIRING = `!!${APPS}.status().pairing`;
      const moved = await run('apps-wait', [...ready, watch, { read: `(${APPS}.raise(), 1)`, as: 's' }, { until: TOP }, { holdPress: DENY, ms: 900 }, { wait: 1800 }, { read: `[${COUNT}, globalThis.__late]`, as: 'v' }, { press: DENY }, { wait: 2200 }, { read: COUNT, as: 'then' }]);
      const [n, late] = moved.v as [number, number];
      expect(late, 'the press began inside the wait').toBeLessThan(500);
      expect([n, moved.then]).toEqual([moved.before, (moved.before as number) - 1]);
      const fresh = await run('apps-wait', [...ready, watch, { read: `(${APPS}.raise(), 1)`, as: 's' }, { until: TOP }, { holdPress: NOT_NOW, ms: 900 }, { wait: 300 }, { read: `[${PAIRING}, globalThis.__late]`, as: 'v' }, { press: NOT_NOW }, { until: `!(${PAIRING})` }, { read: PAIRING, as: 'then' }]);
      const [open, at] = fresh.v as [boolean, number];
      expect(at, 'the press began inside the wait').toBeLessThan(500);
      expect([open, fresh.then]).toEqual([true, false]);
    }, 90_000);

    it('when it goes, the cards that move back up take no press until they are still', async () => {
      const r = await run('apps-card-stack', [{ until: TOP }, { wait: 700 }, { read: COUNT, as: 'before' }, { read: `(${APPS}.withdraw(), 1)`, as: 's' }, { until: `!(${TOP})` }, { holdPress: DENY, ms: 900 }, { wait: 1800 }, { read: COUNT, as: 'v' }]);
      expect(r.v).toBe(r.before);
    }, 60_000);
  });

  it('at 1024 and 1440 nothing in the section runs past the sheet, with the longest names', async () => {
    const OVER = "(() => { const s = document.querySelector('#settings-body'); const r = s.getBoundingClientRect().right; return [s.scrollWidth - s.clientWidth, [...s.querySelectorAll('[data-section=\"connected-apps\"] *')].filter((e) => !e.closest('.sr-only') && !e.closest('details:not([open])') && e.getBoundingClientRect().right > r + 1).map((e) => e.className)]; })()";
    for (const width of [1024, 1440])
      for (const fixture of ['apps-card-dev', 'apps-connected', 'apps-states', 'apps-limits']) {
        const { acted } = (await shootLeaf({ chrome, url: fixtureUrl(p.url, fixture, 'night'), width, height: 768, actions: [{ wait: 600 }, { read: OVER, as: 'over' }] })) as { acted: Record<string, unknown> };
        expect(acted.over, `${fixture} ${width}`).toEqual([0, []]);
      }
  }, 120_000);
});

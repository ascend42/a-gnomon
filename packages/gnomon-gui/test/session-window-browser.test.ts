/**
 * #gui-session-window in a REAL Chrome over the fixture preview (opt-in: GNOMON_BROWSER_TESTS=1). The page is the main app
 * in session mode (`?window=session`, the launch fragment the kernel builds for a small window): trusted mouse and key
 * events walk the press rules (the first press wakes, the wait, a held press, a double click, Enter, the shortcuts), a
 * gui.show swaps, answers in-use or approves on, the session ends, the connection drops and comes back, the tab reloads
 * into session mode, and the main window's R3 wait holds presses only after an app raised it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs dev script (no types)
import { findChrome, shootLeaf } from '../scripts/board-leaf-shots.mjs';
// @ts-expect-error plain .mjs dev script (no types)
import { fixtureUrl, startPreview } from '../scripts/preview.mjs';
import { BILLING, cardIdOf, cardOf } from '../src/preview/fixtures.js';

const chrome = findChrome() as string | null;
const ASKED = process.env.GNOMON_BROWSER_TESTS === '1';
const OTHER = 'hsid:v1:01ARZ3NDEKTSV4RRFFQ69G5FAW';
const THIRD = 'hsid:v1:01ARZ3NDEKTSV4RRFFQ69G5FAX';

/** A valid gui.show for `over` (validateGuiShow: every field, closed keys, showWait in 200 to 3000 ms). */
const show = (over: Record<string, unknown> = {}): string =>
  `gnomonPreviewSW.show(${JSON.stringify({
    showId: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
    hsid: BILLING,
    window: 'small',
    // the preview's day (2026-10-20, EDT): the session started at 09:58 there, so the window opened after it
    openedAt: '2026-10-20T14:06:00.000Z',
    keyboard: false,
    showWait: 500,
    appWindowApprove: false,
    app: { appId: 'app:01BX5ZZKBKACTAV9WEVGEMMVRY', identifier: 'com.example.tideboard' },
    ...over,
  })})`;

/** The page's state, read after each step: the shell, the strip, Stop, the composer, the cards and the spoken line. */
const FACTS = `(() => {
  const g = document.getElementById('gnomon');
  const s = document.getElementById('sw-strip');
  const a = document.activeElement;
  return {
    cls: g.className,
    live: g.dataset.swLive,
    state: s.dataset.state,
    title: document.getElementById('sw-strip-title').textContent,
    meta: document.getElementById('sw-strip-meta').textContent,
    comp: document.getElementById('composer-text').readOnly,
    placeholder: document.getElementById('composer-text').placeholder,
    stop: document.getElementById('sw-stop').getAttribute('aria-disabled'),
    focus: a ? (a.id || a.tagName) : '',
    cards: document.querySelectorAll('#pinned .card').length,
    openMain: document.querySelectorAll('#pinned [data-open-main]').length,
    allow: document.querySelectorAll('#pinned [data-decision="allow"]').length,
    deny: document.querySelectorAll('#pinned [data-decision="deny"]').length,
    note: [...document.querySelectorAll('#pinned .lt-presence')].map((e) => e.textContent).join('|'),
    reconnect: !document.getElementById('reconnect').hidden,
    sessions: getComputedStyle(document.getElementById('pane-sessions')).display,
    chrome: getComputedStyle(document.querySelector('.chrome')).display,
    say: document.getElementById('toast-say').textContent,
    palette: !document.getElementById('palette').hidden,
    newSession: !document.getElementById('new-session-dialog').hidden,
    title2: document.getElementById('transcript-title').textContent,
  };
})()`;

/** The requests the page sent to the fake kernel, in order (method, and its op, decision or showId). */
// a small window's answer travels as log.append of kind request.app.window (the kernel has no such method): read as that request
const SENT = `gnomonPreviewSW.kernel().sent.map((m) => { const w = m.method === 'log.append' && m.params.kind === 'request.app.window'; const p = w ? m.params.payload : m.params; return (w ? 'request.app.window' : m.method) + (p.op ? ':' + p.op : '') + (p.decision ? ':' + p.decision : '') + (p.showId ? ':' + p.showId : ''); })`;

describe.runIf(ASKED)('the small session window in Chrome', () => {
  let p: { url: string; close: () => Promise<void> };
  beforeAll(async () => {
    expect(chrome, 'Chrome is installed').not.toBeNull();
    p = await startPreview({ port: 0 });
  }, 60_000);
  afterAll(() => p?.close());

  const run = async (
    actions: unknown[],
    query = '&window=session',
    width = 480,
    height = 760,
  ): Promise<Record<string, any>> =>
    ((await shootLeaf({ chrome, url: `${fixtureUrl(p.url, 'stack-heavy', 'day', 'off')}${query}`, width, height, actions })) as { acted: Record<string, any> }).acted;

  it('launch: session mode with no sessions pane, no chrome, held; the head, cards, strip and composer are there', async () => {
    const r = await run([{ read: FACTS, as: 'launch' }, { read: SENT, as: 'sent' }]);
    expect(r.launch.cls).toContain('session-mode');
    expect(r.launch.sessions).toBe('none');
    expect(r.launch.chrome).toBe('none');
    expect(r.launch.state).toBe('held');
    expect(r.launch.title).toBe('Click to use this window');
    expect(r.launch.meta).toBe(`An app opened it at ${r.launch.meta.slice(-5)}`);
    expect(r.launch.comp).toBe(true);
    expect(r.launch.stop).toBe('true');
    expect(r.launch.cards).toBe(3);
    expect(r.launch.openMain).toBe(3);
    expect(r.launch.allow).toBe(0);
    expect(r.launch.deny).toBe(3);
    expect(r.launch.note).toContain('Approve it in Gnomon’s own window: another app opened this one.');
    expect(r.launch.title2.length).toBeGreaterThan(0);
    expect(r.sent.filter((x: string) => x.startsWith('request.app.window'))).toEqual([]);
  });

  it('the first press is swallowed and takes no caret; nothing counts for the wait, then the window is live with no press', async () => {
    const r = await run([
      { press: '#composer-text' },
      { read: FACTS, as: 'afterWake' },
      { wait: 700 },
      { read: FACTS, as: 'live' },
    ]);
    expect(r.afterWake.state).toBe('held');
    expect(r.afterWake.comp).toBe(true);
    expect(r.afterWake.focus).not.toBe('composer-text');
    expect(r.live.state).toBe('live');
    expect(r.live.live).toBe('true');
    expect(r.live.comp).toBe(false);
  });

  it('a held press past the wait does not act: its pointerdown was the wake, so Deny is not sent; a press after the wait sends it once', async () => {
    const r = await run([
      { holdPress: '#pinned [data-decision="deny"]', ms: 900 },
      { read: SENT, as: 'afterHold' },
      { wait: 300 },
      { press: '#pinned [data-decision="deny"]' },
      { wait: 300 },
      { read: SENT, as: 'afterPress' },
    ]);
    expect(r.afterHold.filter((x: string) => x.startsWith('approve'))).toEqual([]);
    expect(r.afterPress.filter((x: string) => x.startsWith('approve'))).toEqual(['approve:deny']);
  });

  it('Enter never wakes a held window, and a double click of Open in Gnomon sends one request on the first press', async () => {
    const r = await run([
      { key: 'Enter', text: '\r' },
      { read: FACTS, as: 'enter' },
      { dbl: '#pinned [data-open-main]' },
      { wait: 200 },
      { read: SENT, as: 'sent' },
    ]);
    expect(r.enter.state).toBe('held');
    expect(r.sent.filter((x: string) => x === 'request.app.window:open-main')).toEqual(['request.app.window:open-main']);
  });

  it('a double click on a live window acts once: the second click of a double click never counts', async () => {
    const r = await run([
      { press: '#composer-text' },
      { wait: 700 },
      { dbl: '#pinned [data-decision="deny"]' },
      { wait: 300 },
      { read: SENT, as: 'sent' },
    ]);
    expect(r.sent.filter((x: string) => x === 'approve:deny')).toHaveLength(1);
  });

  it('the shortcuts do nothing in the small window, held or live: ⌘K, ⌘N and ⇧Tab open nothing', async () => {
    const r = await run([
      { key: 'k', meta: true },
      { key: 'n', meta: true },
      { press: '#composer-text' },
      { wait: 700 },
      { key: 'k', meta: true },
      { key: 'n', meta: true },
      { key: 'Tab', shift: true },
      { read: FACTS, as: 'after' },
    ]);
    expect(r.after.palette).toBe(false);
    expect(r.after.newSession).toBe(false);
  });

  it('gui.show for another session swaps an idle window, names the app, says the opening line, and answers shown', async () => {
    const r = await run([
      { read: `(${show({ hsid: OTHER })}, 1)`, as: 'show' },
      { wait: 300 },
      { read: FACTS, as: 'swapped' },
      { read: SENT, as: 'sent' },
    ]);
    expect(r.swapped.meta).toContain('com.example.tideboard opened it at');
    expect(r.swapped.say).toBe('This session, opened by com.example.tideboard. Not in use yet.');
    expect(r.swapped.state).toBe('held');
    expect(r.sent).toContain('request.app.window:shown:01ARZ3NDEKTSV4RRFFQ69G5FAV');
  });

  it('a window in use (a draft in its composer) is never swapped: the answer is in-use and the strip keeps its session', async () => {
    const r = await run([
      { read: `(${show({ hsid: OTHER })}, 1)`, as: 'first' },
      { wait: 300 },
      { press: '#composer-text' },
      { wait: 700 },
      { press: '#composer-text' },
      { key: 'd', text: 'd' },
      { read: `(${show({ hsid: THIRD, showId: '01BX5ZZKBKACTAV9WEVGEMMVRY' })}, 1)`, as: 'show' },
      { wait: 300 },
      { read: FACTS, as: 'inUse' },
      { read: SENT, as: 'sent' },
    ]);
    expect(r.inUse.meta).toContain('com.example.tideboard opened it at');
    expect(r.sent).toContain('request.app.window:in-use:01BX5ZZKBKACTAV9WEVGEMMVRY');
  });

  it('approving on (appWindowApprove, from a show): Allow and Always come back behind the gate, the note goes, Open in Gnomon stays', async () => {
    const r = await run([
      { read: `(${show({ appWindowApprove: true, showId: '01BX5ZZKBKACTAV9WEVGEMMVRY' })}, 1)`, as: 'show' },
      { wait: 300 },
      { read: `({ ...${FACTS}, keys: [...document.querySelectorAll('#pinned .card')].map((c) => [...c.querySelectorAll('[data-decision],[data-open-main]')].map((b) => b.dataset.decision || 'open-main').join(',')) })`, as: 'approving' },
    ]);
    expect(r.approving.allow).toBeGreaterThan(0);
    expect(r.approving.openMain).toBe(3);
    expect(r.approving.note).toBe('');
    // every card keeps Open in Gnomon and Deny; a card with an Allow key has an Always as well, when its kind offers one
    expect(r.approving.keys).toHaveLength(3);
    for (const k of r.approving.keys as string[]) expect(k).toContain('open-main');
  });

  it('the session ends: the strip and the composer say so, and Stop is off', async () => {
    const r = await run([
      { read: `(gnomonPreviewSW.kernel().append('session.exited', { hsid: '${BILLING}', reason: 'stopped', code: 0 }, '${BILLING}'), 1)`, as: 'end' },
      { wait: 400 },
      { read: FACTS, as: 'ended' },
    ]);
    expect(r.ended.title).toBe('This session has ended');
    expect(r.ended.placeholder).toBe('This session has ended');
    expect(r.ended.stop).toBe('true');
  });

  it('Stop, once live, asks the kernel once', async () => {
    const r = await run([
      { press: '#composer-text' },
      { wait: 700 },
      { press: '#sw-stop' },
      { wait: 400 },
      { read: SENT, as: 'sent' },
    ]);
    expect(r.sent.filter((x: string) => x === 'session.stop')).toHaveLength(1);
  });

  it('a dropped connection shows the Reconnect overlay; coming back holds the window again, in session mode', async () => {
    const r = await run([
      { press: '#composer-text' },
      { wait: 700 },
      { read: '(gnomonPreviewSW.down(), 1)', as: 'down' },
      { wait: 300 },
      { read: FACTS, as: 'down' },
      { press: '#reconnect-btn' },
      { until: "document.getElementById('reconnect').hidden === true", timeoutMs: 10_000 },
      { wait: 200 },
      { read: FACTS, as: 'back' },
    ]);
    expect(r.down.reconnect).toBe(true);
    expect(r.back.cls).toContain('session-mode');
    expect(r.back.state).toBe('held');
    expect(r.back.sessions).toBe('none');
  });

  it('a reload of the small window stays in session mode and never shows the full app', async () => {
    const r = await run([
      { read: "(location.replace(location.href.replace('window=session', 'reload=1')), 1)", as: 'reload' },
      { wait: 2500 },
      { read: FACTS, as: 'reloaded' },
    ]);
    expect(r.reloaded.cls).toContain('session-mode');
    expect(r.reloaded.sessions).toBe('none');
    expect(r.reloaded.chrome).toBe('none');
    expect(r.reloaded.reconnect).toBe(true);
  });

  it('M3: held keys look held (aria-disabled with data-sw-held) and Open in Gnomon does not; live, the held marks are removed', async () => {
    const r = await run([
      { read: "(() => { const d = document.querySelector('#pinned [data-decision=\"deny\"]'); const o = document.querySelector('#pinned [data-open-main]'); return { deny: d.getAttribute('aria-disabled'), denyHeld: d.hasAttribute('data-sw-held'), open: o.getAttribute('aria-disabled'), openHeld: o.hasAttribute('data-sw-held') }; })()", as: 'held' },
      { press: '#composer-text' },
      { wait: 700 },
      { read: "(() => { const d = document.querySelector('#pinned [data-decision=\"deny\"]'); return { deny: d.getAttribute('aria-disabled'), denyHeld: d.hasAttribute('data-sw-held') }; })()", as: 'live' },
    ]);
    expect(r.held).toEqual({ deny: 'true', denyHeld: true, open: null, openHeld: false });
    expect(r.live).toEqual({ deny: null, denyHeld: false });
  });

  it('M5: a Tab from the page takes the strip while held, and ⇧Tab does not cycle the run mode once live', async () => {
    const r = await run([
      { read: "document.activeElement.tagName", as: 'before' },
      { key: 'Tab' },
      { read: FACTS, as: 'afterTab' },
      { press: '#composer-text' },
      { wait: 700 },
      { read: SENT, as: 'sentBefore' },
      { key: 'Tab', shift: true },
      { read: SENT, as: 'sentAfter' },
    ]);
    expect(r.afterTab.focus).toBe('sw-strip');
    expect(r.sentAfter).toEqual(r.sentBefore);
  });

  it('M1: /rules and /settings open nothing in the small window; /boards keeps its text and says where boards open', async () => {
    const r = await run([
      { press: '#composer-text' },
      { wait: 700 },
      { press: '#composer-text' }, // the counted press focuses the composer (the first only woke it)
      { key: '/', text: '/' },
      { key: 'r', text: 'r' },
      { key: 'u', text: 'u' },
      { key: 'l', text: 'l' },
      { key: 'e', text: 'e' },
      { key: 's', text: 's' },
      { key: 'Enter', text: '\r' },
      { wait: 300 },
      { read: "({ settings: !document.getElementById('settings').hidden, text: document.getElementById('composer-text').value })", as: 'rules' },
      { read: "(() => { const t = document.getElementById('composer-text'); t.value = ''; return 1; })()", as: 'clear' },
      { read: "(() => { const t = document.getElementById('composer-text'); t.value = '/boards'; t.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()", as: 'typed' },
      { key: 'Enter', text: '\r' },
      { wait: 300 },
      { press: '#composer-send' },
      { wait: 300 },
      { read: "({ text: document.getElementById('composer-text').value, shown: document.body.textContent.includes('Boards open in Gnomon’s own window.') })", as: 'boards' },
    ]);
    expect(r.rules.settings).toBe(false);
    expect(r.boards.text).toBe('/boards');
    expect(r.boards.shown).toBe(true);
  });

  it('M2: a show for the session the person is typing in keeps the composer live and the draft; a raise does not make it read-only', async () => {
    const r = await run([
      { press: '#composer-text' },
      { wait: 700 },
      { read: `(${show({ showId: '01BX5ZZKBKACTAV9WEVGEMMVRY' })}, 1)`, as: 'name' }, // the first show names the app (its own exception)
      { wait: 200 },
      { press: '#composer-text' },
      { key: 'd', text: 'd' },
      { key: 'r', text: 'r' },
      { read: `(${show({})}, 1)`, as: 'show' },
      { wait: 200 },
      { read: "(gnomonRaised({ window: 'small', keyboard: false, showId: null }), 1)", as: 'raise' },
      { wait: 200 },
      { read: FACTS, as: 'after' },
      { read: SENT, as: 'sent' },
    ]);
    expect(r.after.comp).toBe(false);
    expect(r.after.live).toBe('true');
    expect(r.sent).toContain('request.app.window:in-use:01ARZ3NDEKTSV4RRFFQ69G5FAV');
  });

  it('M7 M10: the transcript says decide it below; the pending label counts the cards once there are several', async () => {
    const r = await run([{ read: "({ below: document.getElementById('transcript-title') && document.body.textContent.includes('(decide it below)'), label: [...document.querySelectorAll('#pinned .lbl')].map((e) => e.textContent).join('|'), pinnedMax: getComputedStyle(document.getElementById('pinned')).maxHeight })", as: 'm7' }]);
    expect(r.m7.below).toBe(true);
    expect(r.m7.label).toBe('Pending in this session · 3');
  });

  it('a: an app-raised main window holds its approving keys until the wait ends, then they are live', async () => {
    const r = await run(
      [
        { read: "(gnomonRaised({ window: 'main' }), 1)", as: 'raise' },
        { read: "document.querySelectorAll('#pinned [data-decision][data-sw-held]').length", as: 'inWait' },
        { wait: 600 },
        { read: "document.querySelectorAll('#pinned [data-decision][data-sw-held]').length", as: 'afterWait' },
      ],
      '',
      1280,
      800,
    );
    expect(r.inWait).toBeGreaterThan(0);
    expect(r.afterWait).toBe(0);
  });

  it('the main window: no raise means no wait, and after an app raise the first press is refused for the wait', async () => {
    const plain = await run([{ press: '#palette-btn' }, { wait: 100 }, { read: FACTS, as: 'palette' }], '', 1280, 800);
    expect(plain.palette.palette).toBe(true);
    const raised = await run(
      [
        { read: "(gnomonRaised({ window: 'main' }), 1)", as: 'raise' },
        { press: '#palette-btn' },
        { read: FACTS, as: 'inWait' },
        { wait: 600 },
        { press: '#palette-btn' },
        { read: FACTS, as: 'afterWait' },
      ],
      '',
      1280,
      800,
    );
    expect(raised.inWait.palette).toBe(false);
    expect(raised.afterWait.palette).toBe(true);
  }, 30_000);
  /** the same run over any fixture (the special cards, the apps scenarios) */
  const runIn = async (fixture: string, actions: unknown[], query = '', width = 480, height = 600): Promise<Record<string, any>> =>
    ((await shootLeaf({ chrome, url: `${fixtureUrl(p.url, fixture, 'day', 'off')}${query}`, width, height, actions })) as { acted: Record<string, any> }).acted;
  const showMain = (over: Record<string, unknown> = {}): string => show({ window: 'main', ...over });

  it('the main window strip (screen F, "Show opens the main window"): after a main show the strip sits above the composer until a press', async () => {
    const r = await runIn('stack-heavy', [
      { read: `(${showMain()}, 1)`, as: 'show' },
      { wait: 300 },
      { read: "({ hidden: document.getElementById('sw-strip').hidden, title: document.getElementById('sw-strip-title').textContent, meta: document.getElementById('sw-strip-meta').textContent, say: document.getElementById('toast-say').textContent, comp: document.getElementById('composer-text').readOnly })", as: 'shown' },
      { press: '#sw-strip' },
      { wait: 700 },
      { read: "({ state: document.getElementById('sw-strip').dataset.state })", as: 'live' },
      { press: '#sw-strip' },
      { wait: 200 },
      { read: "({ hidden: document.getElementById('sw-strip').hidden })", as: 'gone' },
    ], '');
    expect(r.shown.hidden).toBe(false);
    expect(r.shown.title).toBe('Click to use this window');
    expect(r.shown.meta).toContain('com.example.tideboard opened it at');
    expect(r.shown.say).toMatch(/, opened by com\.example\.tideboard\. Not in use yet\.$/);
    expect(r.shown.comp).toBe(true);
    expect(r.live.state).toBe('live');
    expect(r.gone.hidden).toBe(true);
  });

  it('the main window in use: a draft in its composer answers in-use for a show, and no strip appears', async () => {
    const r = await runIn('stack-heavy', [
      { press: '#composer-text' },
      { key: 'd', text: 'd' },
      { read: `(${showMain({ showId: '01BX5ZZKBKACTAV9WEVGEMMVRY' })}, 1)`, as: 'show' },
      { wait: 300 },
      { read: "({ hidden: document.getElementById('sw-strip').hidden, comp: document.getElementById('composer-text').value })", as: 'after' },
      { read: SENT, as: 'sent' },
    ], '');
    expect(r.after.hidden).toBe(true);
    expect(r.after.comp).toBe('d');
    expect(r.sent).toContain('request.app.window:in-use:01BX5ZZKBKACTAV9WEVGEMMVRY');
  });

  it('gui.open lands the main window on the session and the card itself (never its Allow), arms the wait and holds the keys', async () => {
    const r = await runIn('stack-heavy', [
      { read: "(globalThis.__cid = document.querySelector('#pinned section.card').dataset.cardId, gnomonPreviewSW.open({ hsid: '" + BILLING + "', cardId: globalThis.__cid }), 1)", as: 'open' },
      { until: "document.activeElement && document.activeElement.tagName === 'SECTION' && !!document.activeElement.dataset.cardId", timeoutMs: 5000 }, // read inside the wait
      { read: "({ id: document.activeElement.dataset.cardId ?? null, tag: document.activeElement.tagName, held: document.querySelectorAll('#pinned [data-decision][data-sw-held]').length })", as: 'landed' },
    ], '');
    expect(r.landed.id).not.toBeNull();
    expect(r.landed.tag).toBe('SECTION');
    expect(r.landed.held).toBeGreaterThan(0);
  });

  it('gui.open for an unknown card lands on the session only', async () => {
    const r = await runIn('stack-heavy', [
      { read: "(gnomonPreviewSW.open({ hsid: '" + BILLING + "', cardId: 'card:01ZZZZZZZZZZZZZZZZZZZZZZZZ' }), 1)", as: 'open' },
      { wait: 400 },
      { read: "({ tag: document.activeElement.tagName, title: document.getElementById('transcript-title').textContent })", as: 'landed' },
    ], '');
    expect(r.landed.tag).not.toBe('SECTION');
    expect(r.landed.title.length).toBeGreaterThan(0);
  });

  it('N1: Space on a focused Open in Gnomon sends it while held; Enter and a held Space do nothing', async () => {
    const r = await runIn('stack-heavy', [
      { read: "(document.querySelector('#pinned [data-open-main]').focus(), 1)", as: 'focus' },
      { key: 'Enter', text: '\r' },
      { read: SENT, as: 'afterEnter' },
      { key: ' ', text: ' ', held: 2 },
      { read: SENT, as: 'afterHeldSpace' },
      { key: ' ', text: ' ' },
      { wait: 300 },
      { read: SENT, as: 'afterSpace' },
    ], '&window=session');
    const opens = (x: string[]) => x.filter((m) => m.startsWith('request.app.window:open-main')).length;
    expect(opens(r.afterEnter)).toBe(0);
    expect(opens(r.afterHeldSpace)).toBe(0);
    expect(opens(r.afterSpace)).toBe(1);
  });

  it('b: a show wait from status.apps.settings is the wait a raise holds for (900 ms here, not the 500 ms default)', async () => {
    const r = await runIn('apps-slow-wait', [
      { read: "(gnomonRaised({ window: 'main' }), 1)", as: 'raise' },
      { wait: 600 },
      { press: '#palette-btn' },
      { read: "({ pal: !document.getElementById('palette').hidden })", as: 'at600' },
      { wait: 800 }, // the second press is 1.4 s after the first: not a double click
      { press: '#palette-btn' },
      { read: "({ pal: !document.getElementById('palette').hidden })", as: 'at1100' },
    ], '', 1280, 800);
    expect(r.at600.pal).toBe(false);
    expect(r.at1100.pal).toBe(true);
  });

  it('the busy line: an amber ◆ line under Connect an app while status.apps.busy is attempts; nothing for an absent or refused value', async () => {
    const q = "JSON.stringify([...document.querySelectorAll('.ca-warn')].map((e) => ({ t: e.textContent, role: e.getAttribute('role'), live: e.getAttribute('aria-live') })).filter((x) => x.t.includes('Too many connection attempts')))";
    const busy = await runIn('apps-busy', [{ read: q, as: 'l' }, { read: "[...document.querySelectorAll('[data-live]')].map((e) => e.textContent).join('|')", as: 'say' }], '', 900, 700);
    const bad = await runIn('apps-busy-bad', [{ read: q, as: 'l' }], '', 900, 700);
    const none = await runIn('apps-none', [{ read: q, as: 'l' }], '', 900, 700);
    // F6: the line is drawn with no live region of its own; the one spoken line is said by the page (toast-say), once
    expect(JSON.parse(busy.l)).toEqual([{ t: '◆ Too many connection attempts right now. An app may not be able to connect until they stop.', role: null, live: null }]);
    expect(busy.say).toContain('Too many connection attempts right now');
    expect(JSON.parse(bad.l)).toEqual([]);
    expect(JSON.parse(none.l)).toEqual([]);
  });

  it('M6: the three special cards say the same words in the small window and in the main window', async () => {
    const words = "JSON.stringify([...document.querySelectorAll('#pinned section.card')].filter((s) => /kind-(outside-text|netguard-resume|session-reset)/.test(s.className)).map((s) => [s.className.match(/kind-[a-z-]+/)[0], s.querySelector('.card-title')?.textContent, s.querySelector('.card-body')?.textContent ?? '', s.querySelector('.k-line')?.textContent ?? '', s.querySelector('.card-raised')?.textContent ?? '']))";
    for (const fx of ['sw-outside', 'sw-restart', 'sw-reset']) {
      const small = await runIn(fx, [{ read: words, as: 'w' }], '&window=session', 480, 600);
      const main = await runIn(fx, [{ read: words, as: 'w' }], '', 480, 600);
      expect(JSON.parse(small.w).length, fx).toBe(1);
      expect(JSON.parse(small.w), fx).toEqual(JSON.parse(main.w));
    }
  }, 30_000);

  // ── the review's F1 to F8, the clock, the busy line and the notice (Mika's final review) ──────────────────────────
  const MAIN_KEYS = "({ live: document.querySelectorAll('#stack [data-decision]:not([data-sw-held]), #pinned [data-decision]:not([data-sw-held]), #stack [data-always-fold]:not([data-sw-held]), #pinned [data-always-fold]:not([data-sw-held])').length, held: document.querySelectorAll('#stack [data-decision][data-sw-held], #pinned [data-decision][data-sw-held]').length })";
  const SHOT_FOCUS = "({ tag: document.activeElement.tagName, card: document.activeElement.dataset.cardId ?? null, outline: getComputedStyle(document.activeElement).outlineStyle })";

  it('F1: the main window after a show holds every stack and pinned approving key for the whole strip, 850 ms with no press', async () => {
    const r = await runIn('stack-heavy', [
      { read: `(${showMain()}, 1)`, as: 'show' },
      { wait: 850 },
      { read: MAIN_KEYS, as: 'held' },
      { read: "({ state: document.getElementById('sw-strip').dataset.state })", as: 'strip' },
    ], '', 1280, 800);
    expect(r.strip.state).toBe('held');
    expect(r.held.held).toBeGreaterThan(0);
    expect(r.held.live).toBe(0);
  });

  it('F2: the first counted press on a pinned Deny in the main window sends it once; the strip never moves it away', async () => {
    const r = await runIn('stack-heavy', [
      { read: `(${showMain()}, 1)`, as: 'show' },
      { wait: 300 },
      { press: '#sw-strip' },
      { wait: 700 },
      { press: '#pinned [data-decision="deny"]' },
      { wait: 400 },
      { read: SENT, as: 'sent' },
      { read: "({ hidden: document.getElementById('sw-strip').hidden, comp: document.getElementById('composer-text').readOnly })", as: 'after' },
    ], '', 1280, 800);
    expect(r.sent.filter((x: string) => x === 'approve:deny')).toHaveLength(1);
    expect(r.after).toEqual({ hidden: true, comp: false });
  });

  it('F2: Space wakes the main window strip, and ⌘K then opens the palette (the strip is passed, the shortcut counts)', async () => {
    const r = await runIn('stack-heavy', [
      { read: `(${showMain({ keyboard: true })}, 1)`, as: 'show' },
      { wait: 300 },
      { key: ' ', text: ' ' },
      { wait: 700 },
      { read: "({ state: document.getElementById('sw-strip').dataset.state })", as: 'live' },
      { key: 'k', meta: true },
      { wait: 300 },
      { read: FACTS, as: 'after' },
    ], '', 1280, 800);
    expect(r.live.state).toBe('live');
    expect(r.after.palette).toBe(true);
  });

  it('F4: after a main show, Open in Gnomon lands: the strip goes, the composer is editable, and the card (never its Allow) has focus', async () => {
    const r = await runIn('stack-heavy', [
      { read: "(globalThis.__cid = document.querySelector('#pinned section.card').dataset.cardId, 1)", as: 'cid' },
      { read: `(${showMain()}, 1)`, as: 'show' },
      { wait: 300 },
      { read: "({ hidden: document.getElementById('sw-strip').hidden, comp: document.getElementById('composer-text').readOnly })", as: 'shown' },
      { read: "(gnomonPreviewSW.open({ hsid: '" + BILLING + "', cardId: globalThis.__cid }), 1)", as: 'open' },
      { until: "document.activeElement && document.activeElement.tagName === 'SECTION' && !!document.activeElement.dataset.cardId", timeoutMs: 5000 },
      { read: "({ hidden: document.getElementById('sw-strip').hidden, comp: document.getElementById('composer-text').readOnly, ...(" + SHOT_FOCUS + ") })", as: 'landed' },
    ], '', 1280, 800);
    expect(r.shown).toEqual({ hidden: false, comp: true });
    expect(r.landed.hidden).toBe(true);
    expect(r.landed.comp).toBe(false);
    expect(r.landed.tag).toBe('SECTION');
    expect(r.landed.card).not.toBeNull();
    expect(r.landed.outline).toBe('solid'); // F8: the landed card has the design's ring, not the browser's
  });

  it('F4: Open in Gnomon with Settings open closes the sheet first, then lands on the card', async () => {
    const r = await runIn('stack-heavy', [
      { read: "(globalThis.__cid = document.querySelector('#pinned section.card').dataset.cardId, 1)", as: 'cid' },
      { key: ',', meta: true },
      { wait: 200 },
      { read: "({ settings: !document.getElementById('settings').hidden })", as: 'opened' },
      { read: "(gnomonPreviewSW.open({ hsid: '" + BILLING + "', cardId: globalThis.__cid }), 1)", as: 'open' },
      { until: "document.activeElement && document.activeElement.tagName === 'SECTION' && !!document.activeElement.dataset.cardId", timeoutMs: 5000 },
      { read: "({ settings: !document.getElementById('settings').hidden, ...(" + SHOT_FOCUS + ") })", as: 'landed' },
    ], '', 1280, 800);
    expect(r.opened.settings).toBe(true);
    expect(r.landed.settings).toBe(false);
    expect(r.landed.tag).toBe('SECTION');
  });

  it('F3: a main show while the person has clicked the title (focus outside the work area) answers in-use and keeps the session', async () => {
    const r = await runIn('stack-heavy', [
      { press: '#transcript-title' },
      { wait: 100 },
      { read: "document.getElementById('transcript-title').textContent", as: 'title' },
      { read: `(${showMain({ hsid: OTHER, showId: '01BX5ZZKBKACTAV9WEVGEMMVRY' })}, 1)`, as: 'show' },
      { wait: 300 },
      { read: "document.getElementById('transcript-title').textContent", as: 'after' },
      { read: SENT, as: 'sent' },
    ], '', 1280, 800);
    expect(r.after).toBe(r.title);
    expect(r.sent).toContain('request.app.window:in-use:01BX5ZZKBKACTAV9WEVGEMMVRY');
  });

  it('F3: a main show with Settings open answers in-use: the sheet is in use, the session does not change', async () => {
    const r = await runIn('stack-heavy', [
      { key: ',', meta: true },
      { wait: 200 },
      { read: `(${showMain({ hsid: OTHER, showId: '01BX5ZZKBKACTAV9WEVGEMMVRY' })}, 1)`, as: 'show' },
      { wait: 300 },
      { read: "({ settings: !document.getElementById('settings').hidden, title: document.getElementById('transcript-title').textContent })", as: 'after' },
      { read: SENT, as: 'sent' },
    ], '', 1280, 800);
    expect(r.after.settings).toBe(true);
    expect(r.sent).toContain('request.app.window:in-use:01BX5ZZKBKACTAV9WEVGEMMVRY');
  });

  it('F7: every held key in the small window looks the same (one background, one text colour), Stop included', async () => {
    const r = await runIn('stack-heavy', [
      { read: `(${show({ appWindowApprove: true, showId: '01BX5ZZKBKACTAV9WEVGEMMVRY' })}, 1)`, as: 'show' },
      { wait: 300 },
      { read: "JSON.stringify([...document.querySelectorAll('[data-sw-held], #sw-stop[aria-disabled=true]')].map((e) => { const c = getComputedStyle(e); return [e.id || e.dataset.decision || e.dataset.lmAct || e.className, c.backgroundColor, c.color]; }))", as: 'held' },
    ], '&window=session');
    const held: Array<[string, string, string]> = JSON.parse(r.held);
    expect(held.length).toBeGreaterThan(2);
    expect(new Set(held.map((h) => h[1])).size, JSON.stringify(held)).toBe(1);
    expect(new Set(held.map((h) => h[2])).size, JSON.stringify(held)).toBe(1);
  });

  // ── the gaps Mika's follow-up named: the / menu, the landed card's focus, and the clock mix ─────────────────────────
  const SLASH_LIST = "JSON.stringify([...document.querySelectorAll('#slash-menu [role=option]')].map((o) => o.textContent))";
  // an option reads "/rulesopens a screen…": the name is followed by its description, so the match is anchored to that
  const BLOCKED_HERE = /^\/(rules|settings|mcp|new|board|boards?|tools)(opens|$)/;
  it('F5: the / menu in session mode lists no command the small window does not run; the main window lists them', async () => {
    const small = await runIn('slash-owned', [
      { press: '#composer-text' },
      { wait: 700 },
      { press: '#composer-text' },
      { key: '/', text: '/' },
      { wait: 500 },
      { read: `JSON.stringify({ open: !document.getElementById('slash-menu').hidden, list: JSON.parse(${SLASH_LIST}) })`, as: 'list' },
    ], '&window=session');
    const main = await runIn('slash-owned', [
      { press: '#composer-text' },
      { key: '/', text: '/' },
      { wait: 800 },
      { read: SLASH_LIST, as: 'list' },
    ], '', 1280, 800);
    const menu = JSON.parse(small.list);
    expect(menu.open, 'the menu is open in the small window').toBe(true);
    expect(menu.list.filter((t: string) => BLOCKED_HERE.test(t))).toEqual([]);
    expect(JSON.parse(main.list).some((t: string) => /^\/rules/.test(t))).toBe(true);
  }, 30_000);

  it.each(['/settings', '/Settings'])('F5: Enter on a command the small window does not run (%s) keeps its text, sends nothing to the session, and says where it runs', async (typed) => {
    const r = await runIn('slash-owned', [
      { press: '#composer-text' },
      { wait: 700 },
      { press: '#composer-text' },
      ...[...typed].map((ch) => ({ key: ch, text: ch })),
      { wait: 300 },
      { key: 'Enter', text: '\r' },
      { wait: 500 },
      { read: "JSON.stringify({ val: document.getElementById('composer-text').value, settings: !document.getElementById('settings').hidden, says: document.body.textContent.includes('This command opens in Gnomon’s own window.') })", as: 'after' },
      { read: SENT, as: 'sent' },
    ], '&window=session');
    const after = JSON.parse(r.after);
    expect(after.settings).toBe(false);
    expect(after.val).toBe(typed);
    expect(after.says).toBe(true);
    expect(r.sent.filter((x: string) => x.startsWith('session.send'))).toEqual([]);
  }, 30_000);

  it('F4: the card Open in Gnomon landed on keeps the focus when another card arrives; answered, focus never goes to an Allow', async () => {
    const landed = cardOf({ name: 'landed approval', kind: 'permission', hsid: BILLING, lines: ['Run npm test in billing'], detail: { tool: 'Bash', command: 'npm test' }, decisions: ['allow', 'deny', 'always'] });
    const arriving = cardOf({ name: 'arriving approval', kind: 'permission', hsid: BILLING, lines: ['Run npm run build in billing'], detail: { tool: 'Bash', command: 'npm run build' }, decisions: ['allow', 'deny', 'always'] });
    const LANDED = cardIdOf('landed approval');
    const ARRIVING = cardIdOf('arriving approval');
    const r = await runIn('stack-heavy', [
      { read: `(gnomonPreviewSW.kernel().raise(${JSON.stringify(landed)}, '${BILLING}', { repo: 'billing' }), 1)`, as: 'raise1' },
      { until: `!!document.querySelector('#pinned [data-card-id="${LANDED}"]')`, timeoutMs: 5000 },
      { read: `(gnomonPreviewSW.open({ hsid: '${BILLING}', cardId: '${LANDED}' }), 1)`, as: 'open' },
      { until: `!!document.activeElement && document.activeElement.dataset.cardId === '${LANDED}'`, timeoutMs: 5000 },
      { read: `(gnomonPreviewSW.kernel().raise(${JSON.stringify(arriving)}, '${BILLING}', { repo: 'billing' }), 1)`, as: 'raise2' },
      { until: `!!document.querySelector('#pinned [data-card-id="${ARRIVING}"]')`, timeoutMs: 5000 },
      { wait: 300 },
      { read: `({ arrived: !!document.querySelector('#pinned [data-card-id="${ARRIVING}"]'), card: document.activeElement.dataset.cardId ?? null, tag: document.activeElement.tagName })`, as: 'afterArrival' },
      { wait: 600 },
      { read: `(document.querySelector('#pinned [data-card-id="${LANDED}"] [data-decision="deny"]').scrollIntoView({ block: 'center' }), 1)`, as: 'scroll' },
      { wait: 150 },
      { press: `#pinned [data-card-id="${LANDED}"] [data-decision="deny"]` },
      { wait: 500 },
      { read: `({ card: document.activeElement.dataset.cardId ?? null, decision: document.activeElement.dataset.decision ?? null, landedGone: !document.querySelector('#pinned [data-card-id="${LANDED}"]') })`, as: 'answered' },
      { read: SENT, as: 'sent' },
    ], '', 1280, 800);
    expect(r.afterArrival.arrived).toBe(true);
    expect(r.afterArrival.card).toBe(LANDED);
    expect(r.afterArrival.tag).toBe('SECTION');
    expect(r.answered.landedGone).toBe(true);
    expect(r.answered.decision).not.toBe('allow');
    expect(r.answered.card).not.toBe(LANDED);
    expect(r.sent.filter((x: string) => x === 'approve:deny')).toHaveLength(1);
  }, 30_000);

  it('paintArmed on the real clocks: a pairing card lands during a raise wait, and the approving keys stay held until the later of the two', async () => {
    const HELD = "({ held: document.querySelectorAll('#stack [data-decision][data-sw-held], #pinned [data-decision][data-sw-held]').length, live: document.querySelectorAll('#stack [data-decision]:not([data-sw-held]), #pinned [data-decision]:not([data-sw-held])').length, at: Date.now() - globalThis.__R })";
    const r = await runIn('apps-wait', [
      { read: "(globalThis.__R = Date.now(), gnomonRaised({ window: 'main' }), 1)", as: 'raise' },
      { wait: 300 },
      { read: "(gnomonPreviewApps.raise(), 1)", as: 'pair' },
      { until: "!!document.querySelector('#stack .ca-pair')", timeoutMs: 5000 },
      { until: 'Date.now() >= globalThis.__R + 600', timeoutMs: 3000 },
      { read: HELD, as: 'mid' },
      { until: 'Date.now() >= globalThis.__R + 1000', timeoutMs: 3000 },
      { read: HELD, as: 'late' },
    ], '', 1280, 800);
    // the raise's own wait is 500 ms; the pairing card moved the stack ~300 ms in, so its settling runs to ~800 ms
    expect(r.mid.at).toBeGreaterThanOrEqual(600);
    expect(r.mid.held, JSON.stringify(r.mid)).toBeGreaterThan(0);
    expect(r.late.held, JSON.stringify(r.late)).toBe(0);
    expect(r.late.live).toBeGreaterThan(0);
  }, 30_000);

  // ── R1: what counts as in use in the main window (Mika's rule: the person has used this window since the last show) ──
  const IN_USE_ID = '01BX5ZZKBKACTAV9WEVGEMMVRY';
  it('R1: a wheel alone makes the main window in use: a show after it is answered in-use and the session stays', async () => {
    const r = await runIn('stack-heavy', [
      { wheel: '#pane-transcript' },
      { wait: 200 },
      { read: "document.getElementById('transcript-title').textContent", as: 'title' },
      { read: `(${showMain({ hsid: OTHER, showId: IN_USE_ID })}, 1)`, as: 'show' },
      { wait: 300 },
      { read: "document.getElementById('transcript-title').textContent", as: 'after' },
      { read: SENT, as: 'sent' },
    ], '', 1280, 800);
    expect(r.after).toBe(r.title);
    expect(r.sent).toContain(`request.app.window:in-use:${IN_USE_ID}`);
  }, 30_000);

  it('R1: Open in Gnomon lands, then a main raise, then a show: in use (the person’s own press counts, a raise does not undo it)', async () => {
    const r = await runIn('stack-heavy', [
      { read: "(globalThis.__cid = document.querySelector('#pinned section.card').dataset.cardId, 1)", as: 'cid' },
      { read: "(gnomonPreviewSW.open({ hsid: '" + BILLING + "', cardId: globalThis.__cid }), 1)", as: 'open' },
      { until: "!!document.activeElement && document.activeElement.tagName === 'SECTION'", timeoutMs: 5000 },
      { wait: 600 },
      { read: "(gnomonRaised({ window: 'main' }), 1)", as: 'raise' },
      { wait: 200 },
      { read: `(${showMain({ hsid: OTHER, showId: IN_USE_ID })}, 1)`, as: 'show' },
      { wait: 300 },
      { read: SENT, as: 'sent' },
    ], '', 1280, 800);
    expect(r.sent).toContain(`request.app.window:in-use:${IN_USE_ID}`);
  }, 30_000);

  it('R1: a press in the main window, then a raise, then a show: in use', async () => {
    const r = await runIn('stack-heavy', [
      { press: '#composer-text' },
      { wait: 200 },
      { read: "(gnomonRaised({ window: 'main' }), 1)", as: 'raise' },
      { wait: 600 },
      { read: `(${showMain({ hsid: OTHER, showId: IN_USE_ID })}, 1)`, as: 'show' },
      { wait: 300 },
      { read: SENT, as: 'sent' },
    ], '', 1280, 800);
    expect(r.sent).toContain(`request.app.window:in-use:${IN_USE_ID}`);
  }, 30_000);

  it('R1: no input since launch: a show is answered shown and the strip comes up', async () => {
    const r = await runIn('stack-heavy', [
      { read: `(${showMain({ hsid: OTHER, showId: IN_USE_ID })}, 1)`, as: 'show' },
      { wait: 300 },
      { read: "({ hidden: document.getElementById('sw-strip').hidden })", as: 'strip' },
      { read: SENT, as: 'sent' },
    ], '', 1280, 800);
    expect(r.strip.hidden).toBe(false);
    expect(r.sent).toContain(`request.app.window:shown:${IN_USE_ID}`);
  }, 30_000);

  it('R1: a wheel while the strip is held does not make it in use: another show is answered shown', async () => {
    const r = await runIn('stack-heavy', [
      { read: `(${showMain({ showId: '01ARZ3NDEKTSV4RRFFQ69G5FAV' })}, 1)`, as: 'first' },
      { wait: 300 },
      { wheel: '#pane-transcript' },
      { wait: 200 },
      { read: `(${showMain({ hsid: OTHER, showId: IN_USE_ID })}, 1)`, as: 'second' },
      { wait: 300 },
      { read: SENT, as: 'sent' },
    ], '', 1280, 800);
    expect(r.sent).toContain(`request.app.window:shown:${IN_USE_ID}`);
  }, 30_000);

  it('R1, small window: a wheel on a held window is not a use (it is not awake), so a show swaps it and answers shown', async () => {
    const r = await run([
      { wheel: '#pane-transcript' },
      { wait: 200 },
      { read: `(${show({ hsid: OTHER, showId: IN_USE_ID })}, 1)`, as: 'show' },
      { wait: 300 },
      { read: SENT, as: 'sent' },
    ]);
    expect(r.sent).toContain(`request.app.window:shown:${IN_USE_ID}`);
  }, 30_000);

  it('N1: the main window’s held composer has the softened edge the small window has; live, the strong one', async () => {
    const EDGE = "JSON.stringify({ edge: getComputedStyle(document.querySelector('.composer')).borderTopColor, live: document.getElementById('gnomon').dataset.swLive ?? null })";
    const r = await runIn('stack-heavy', [
      { read: `(${showMain()}, 1)`, as: 'show' },
      { wait: 300 },
      { read: EDGE, as: 'held' },
      { press: '#sw-strip' },
      { wait: 700 },
      { read: EDGE, as: 'live' },
    ], '', 1280, 800);
    const held = JSON.parse(r.held);
    const live = JSON.parse(r.live);
    expect(held.live).toBe('false');
    expect(live.live).toBe('true');
    expect(held.edge, 'held composer edge').not.toBe(live.edge);
  }, 30_000);

  it('I checked: a real press sends request.app.notice once, the line goes, focus goes to the section heading, and it is said once', async () => {
    const r = await runIn('apps-notice', [
      { press: '[data-lm-act="app:notice-seen"]' },
      { wait: 500 },
      { read: "JSON.stringify({ asked: gnomonPreviewSW.kernel().apps.asked.map((a) => a.kind), notice: document.querySelectorAll('.ca-notice').length, focus: document.activeElement.tagName, say: [...document.querySelectorAll('[data-live]')].map((e) => e.textContent).join('|') })", as: 'done' },
    ], '', 900, 700);
    const done = JSON.parse(r.done);
    expect(done.asked.filter((k: string) => k === 'request.app.notice')).toHaveLength(1);
    expect(done.notice).toBe(0);
    expect(done.focus).toBe('H3');
    expect(done.say).toContain('Checked. The notice is cleared.');
  });

  it('F8 and the notice: the one amber line at the top of Connected apps, outside the live region, and said once', async () => {
    const r = await runIn('apps-notice', [
      { read: "JSON.stringify({ first: document.querySelector('.ca-root')?.firstElementChild?.textContent ?? null, warn: [...document.querySelectorAll('.ca-warn')].map((e) => [e.textContent, e.getAttribute('role'), e.getAttribute('aria-live')]), say: [...document.querySelectorAll('[data-live]')].map((e) => e.textContent).join('|') })", as: 'n' },
    ], '', 900, 700);
    const n = JSON.parse(r.n);
    const line = '◆ Gnomon couldn’t read its list of unfinished disconnects, so an app you disconnected may still be connected. Check the apps below and disconnect any you don’t want.';
    expect(n.warn).toContainEqual([line, null, null]);
    expect(n.first.startsWith(line), 'the notice leads the section (its key follows the line)').toBe(true);
    expect(n.say).toContain(line.slice(2)); // the spoken line has the words, the ◆ is the drawn mark
  });
});

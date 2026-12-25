// @gnomon-platform: darwin
/**
 * The app link's pages in REAL headless Chrome, over the REAL daemon (app-daemon-fixtures.ts DaemonRig): the page the
 * kernel serves (the embedded GUI bundle), hosted the way the wrapper hosts it (app-page-chrome.ts), driven with trusted
 * input. The app is the rig's paired app client on the home's own app.sock; the wrapper is the rig's fake on the real
 * channel. Only asked for (GNOMON_BROWSER_TESTS=1 or CI, `npm run test:browser`); a missing Chrome then FAILS.
 *
 * Covered: a show with no small window open (1), the same with the small window open on another session and in use (2),
 * a main-window show and Open in Gnomon with a card, with the main window open and launched by the press (3), pairing,
 * what an app sees, a settings change and disconnect in Connected apps (4), and the "I checked" key and what an
 * app-opened page does not get (5).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { darwinFloor } from '../src/kernel/sandbox/session.js';
import { App, DaemonRig, eventually, type AppConn, type Json } from './app-daemon-fixtures.js';
import { CHROME_PATH, Chrome, type Tab } from './app-page-chrome.js';

const ASKED = process.env.GNOMON_BROWSER_TESTS === '1' || !!process.env.CI;
const SANDBOX_OK = darwinFloor().ok;
const RUN = ASKED && SANDBOX_OK;
/** the Command modifier, as Input.dispatchKeyEvent counts it */
const CMD = 4;
/** the press a Connected apps card waits for before its keys count (the card's own wait, shown to the person) */
const CARD_WAIT_MS = 700;

let chrome: Chrome | null = null;
let rig: DaemonRig | null = null;
const tabs: Tab[] = [];

beforeAll(async () => {
  if (!RUN) return;
  expect(fs.existsSync(CHROME_PATH), `GNOMON_BROWSER_TESTS=1 and no Chrome at ${CHROME_PATH} (set GNOMON_TEST_CHROME)`).toBe(true);
  chrome = await Chrome.start();
});
afterEach(async () => {
  for (const t of tabs.splice(0)) await t.close().catch(() => undefined);
  await rig?.cleanup();
  rig = null;
});
afterAll(async () => {
  await chrome?.close();
});

/** The scope of an app's settings (the rig's own shape: kind, teamId, identifier). */
const scopeOf = (app: App): Json => ({ kind: 'app', teamId: app.peer.teamId, identifier: app.peer.identifier });

/**
 * A fresh daemon with one app paired through the wrapper's own window, and one session holding a card. The raw window
 * is closed at the end, so a Chrome window launched afterwards is the only landing page (the one a show or Open in Gnomon
 * reaches). `showWindow` is set while the raw window can still change the setting.
 */
interface Scene {
  r: DaemonRig;
  app: App;
  conn: AppConn;
  hsid: string;
  alias: string;
  /** a second session of the same person, not holding a card */
  beta: string;
  /** a second app (com.example.two), when the scene asks for one: its shows go to the small window */
  two?: { app: App; conn: AppConn };
}
async function scene(o: { showWindow?: 'main' | 'small'; second?: boolean } = {}): Promise<Scene> {
  rig = await DaemonRig.create();
  const r = rig;
  const raw = await r.mainWindow();
  const { app, conn } = await r.pairedApp(raw, 'com.example.one', { show: true });
  // approving in the small window is on, so its card shows the decision keys this test holds and releases
  expect((await r.settings(raw, scopeOf(app), { appWindowApprove: 'on', ...(o.showWindow ? { showWindow: o.showWindow } : {}) })).error).toBeNull();
  const hsid = await r.openSession(raw, r.repo('alpha'));
  await r.raiseCard(raw, hsid, 'plan-1');
  const beta = await r.openSession(raw, r.repo('beta'));
  const two = o.second ? await r.pairedApp(raw, 'com.example.two', { show: true }) : undefined;
  raw.close();
  await eventually('the raw window to be gone', () => r.handle.web()!.access.sessions().length === 0);
  return { r, app, conn, hsid, alias: await r.aliasOf(conn, hsid), beta, ...(two ? { two } : {}) };
}

/** The launch URL of a show line: the page the wrapper would load for it (window=session&hsid=…). */
function smallUrl(line: Json): string {
  return `http://127.0.0.1:${String(line.port)}/#launch=${String(line.launchToken)}&k=${String(line.kernelPublicKey)}&window=session&hsid=${String(line.hsid)}`;
}

/** Opens a small window for a show: the wrapper loads the launch URL in a tab and reports the window open. */
async function openSmall(r: DaemonRig, from: number): Promise<Tab> {
  const line = await eventually('a show line', () => r.lines.slice(from).find((x) => x.t === 'show'));
  const tab = await chrome!.tab();
  tabs.push(tab);
  await tab.navigate(smallUrl(line));
  r.say({ t: 'window', window: 'small', open: true });
  return tab;
}

/** Gnomon's own window, launched by the wrapper: the page loads its launch line and is connected. */
async function openMain(r: DaemonRig): Promise<Tab> {
  const line = await r.mainLaunch();
  const tab = await chrome!.tab(1200, 820);
  tabs.push(tab);
  await tab.navigate(`http://127.0.0.1:${String(line.port)}/#launch=${String(line.launchToken)}&k=${String(line.kernelPublicKey)}`);
  await tab.waitFor('the main window connected', `document.getElementById('conn')?.textContent === 'connected'`);
  return tab;
}

/** Settings, then its Connected apps section, opened from the command palette (Connected apps…) as the person would. */
async function openConnectedApps(main: Tab): Promise<void> {
  await main.click('#palette-btn');
  await main.waitFor('the palette input', `!!document.getElementById('palette-input')`);
  await main.click('#palette-input');
  await main.type('Connected apps');
  await main.key('Enter', 'Enter', { text: '\r', vk: 13 });
}

/** The small window's state as the page draws it. */
async function smallState(tab: Tab): Promise<{ live: string | null; keysHeld: boolean; strip: string | null }> {
  return tab.eval(`(() => {
    const k = [...document.querySelectorAll('#pinned [data-decision]')];
    return {
      live: document.getElementById('gnomon')?.dataset.swLive ?? null,
      keysHeld: k.length > 0 && k.every((e) => e.getAttribute('aria-disabled') === 'true'),
      strip: document.getElementById('sw-strip')?.dataset.state ?? null,
    };
  })()`);
}

/** The session the small window shows, as its record keeps it. */
const smallHsid = (tab: Tab): Promise<string | null> => tab.eval<string | null>(`(JSON.parse(sessionStorage.getItem('gnomon.sessionWindow.v1') || 'null') || {}).hsid ?? null`);

/** Wakes the small window with one press on its strip, and waits until its keys count. */
async function wakeSmall(tab: Tab): Promise<void> {
  await tab.click('#sw-strip');
  await tab.waitFor('the small window live after the wait', `document.getElementById('gnomon')?.dataset.swLive === 'true'`);
}

describe.skipIf(!RUN)('the app page in real Chrome, over the real daemon', () => {
  it('1. an app shows a session with no small window open: the page takes the show, the kernel raises it, the app is told shown; the keys are held, then live after a press and the wait', async () => {
    const s = await scene();
    const from = s.r.lines.length;
    const shown = s.conn.show(s.alias);
    const tab = await openSmall(s.r, from);
    expect(await shown, 'the app is told shown').toBe('shown');
    expect(s.r.lines.slice(from).filter((x) => x.t === 'raise')).toHaveLength(1);
    await eventually('the app.shown row', () => s.r.rows('app.shown').length === 1);
    await tab.waitFor('the session shown in the small window', `document.getElementById('gnomon')?.classList.contains('session-mode') && document.querySelectorAll('#pinned [data-decision]').length > 0`);

    // held: a card's keys do nothing before a press
    expect(await smallState(tab)).toMatchObject({ live: 'false', keysHeld: true, strip: 'held' });

    // the stack redraws the cards after the show; a press in the 300 ms after a redraw is refused by the page for that
    // reason alone, so the held press below waits that out (otherwise it would pass without the hold being tested)
    await new Promise((x) => setTimeout(x, 400));
    // F3 in the page: a press on Deny (the card's reject key) refused for the wake, a key down, then the release: no click acts
    const deny = await tab.centre('#pinned [data-decision="reject"]');
    expect(deny, 'a reject key in the held window').not.toBeNull();
    const at = { x: deny!.x, y: deny!.y };
    await tab.chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at }, tab.sessionId);
    await tab.chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at, button: 'left', clickCount: 1 }, tab.sessionId);
    await tab.key('Shift', 'ShiftLeft', { vk: 16, modifiers: 8 });
    await tab.chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at, button: 'left', clickCount: 1 }, tab.sessionId);
    await new Promise((x) => setTimeout(x, 100));
    expect(s.r.rows('approval.decide').filter((x) => x.payload.decision === 'reject'), 'a held reject did not act').toEqual([]);

    // a press wakes the window; the keys turn live after the show wait
    await wakeSmall(tab);
    expect(await smallState(tab)).toMatchObject({ live: 'true', keysHeld: false, strip: 'live' });
    // and the live key counts: one press sends the card's reject, for that card
    const cardId = await tab.eval<string>(`document.querySelector('#pinned [data-decision="reject"]').closest('[data-card-id]').dataset.cardId`);
    await tab.click('#pinned [data-decision="reject"]');
    await eventually('the reject row for the card', () => s.r.rows('approval.decide').some((x) => x.payload.decision === 'reject' && x.payload.cardId === cardId));
  });

  it('2. the small window already open on another session: an idle window swaps and the app is told shown; in use, the app is told in-use and nothing changes', async () => {
    const s = await scene();
    const other = s.beta;
    const from = s.r.lines.length;
    const first = s.conn.show(s.alias);
    const tab = await openSmall(s.r, from);
    expect(await first).toBe('shown');
    expect(await smallHsid(tab)).toBe(s.hsid);

    // another session, the window idle (held, not woken): the show swaps it and is shown
    const swapped = s.conn.show(await s.r.aliasOf(s.conn, other));
    expect(await swapped, 'an idle window shows the other session').toBe('shown');
    await tab.waitFor('the window now on the other session', `(JSON.parse(sessionStorage.getItem('gnomon.sessionWindow.v1') || 'null') || {}).hsid === ${JSON.stringify(other)}`);

    // the person types in the window: it is in use, and a show for the first session is answered in-use
    await wakeSmall(tab);
    await tab.click('#composer-text');
    await tab.type('a draft');
    await tab.waitFor('the draft in the composer', `document.getElementById('composer-text')?.value === 'a draft'`);
    const raises = s.r.lines.filter((x) => x.t === 'raise').length;
    expect(await s.conn.show(s.alias), 'the in-use window is not moved').toBe('in-use');
    expect(s.r.lines.filter((x) => x.t === 'raise')).toHaveLength(raises);
    expect(await smallHsid(tab), 'the window keeps its session').toBe(other);
    expect(await tab.eval(`document.getElementById('composer-text').value`)).toBe('a draft');
  });

  it('3a. a main-window show with the main window open lands the session; Open in Gnomon from the small window lands its card on the main window', async () => {
    // the first app's shows go to the main window; the second app's shows go to the small window
    const s = await scene({ showWindow: 'main', second: true });
    const main = await openMain(s.r);
    const from = s.r.lines.length;
    expect(await s.conn.show(s.alias), 'the main window is told shown').toBe('shown');
    expect(s.r.lines.slice(from).filter((x) => x.t === 'show').map((x) => x.window)).toEqual(['main']);
    await main.waitFor('the main window on the session', `(document.getElementById('transcript-title')?.textContent ?? '').includes('plan-1')`);
    // the person wakes the main window's strip, is in the composer with a draft (its usual state): the press still lands,
    // and the draft stays
    await main.click('#sw-strip');
    await main.waitFor('the main window live after its wait', `document.getElementById('gnomon')?.dataset.swLive === 'true'`);
    await main.click('#composer-text');
    await main.type('a draft in Gnomon');
    await main.waitFor('the draft in the main composer', `document.getElementById('composer-text')?.value === 'a draft in Gnomon'`);

    // Open in Gnomon: the second app's small window shows the session with its card, and the press lands the card in Gnomon
    const from2 = s.r.lines.length;
    const shownSmall = s.two!.conn.show(await s.r.aliasOf(s.two!.conn, s.hsid));
    const tab = await openSmall(s.r, from2);
    expect(await shownSmall).toBe('shown');
    await wakeSmall(tab);
    const card = await tab.eval<string>(`document.querySelector('#pinned [data-open-main]').closest('[data-card-id]').dataset.cardId`);
    await tab.click('#pinned [data-open-main]');
    await main.waitFor('the main window lands on the card', `document.activeElement?.dataset?.cardId === ${JSON.stringify(card)}`);
    expect(await main.eval(`document.getElementById('composer-text')?.value`), 'the draft is still in the composer').toBe('a draft in Gnomon');
    // A4: after a click elsewhere the browser does not call this focus visible, so the ring is the page's own (the wrapper
    // raises Gnomon's window; a page behind another has no :focus at all)
    await main.front();
    expect(await main.eval(`document.activeElement.matches(':focus') && !document.activeElement.matches(':focus-visible')`), 'focused, and not by the browser\'s own ring').toBe(true);
    expect(await main.eval(`(({ outlineStyle, outlineWidth }) => outlineWidth + ' ' + outlineStyle)(getComputedStyle(document.activeElement))`), 'the ring on the landed card').toBe('2px solid');
  });

  it('3c. text the page itself dispatches into the main composer is not typing: a show is shown, not in-use', async () => {
    const s = await scene({ showWindow: 'main' });
    const main = await openMain(s.r);
    await main.waitFor('the composer', `!!document.getElementById('composer-text')`);
    // an input event the page makes itself (not the person), while nothing is focused in the window
    await main.eval(`document.getElementById('composer-text').dispatchEvent(new Event('input', { bubbles: true }))`);
    expect(await s.conn.show(s.alias), 'a show is not in use because of page-made input').toBe('shown');
  });

  it('3b. with the main window launched by the press: Open in Gnomon is held, and the window launched within the hold lands on the card', async () => {
    const s = await scene();
    const from = s.r.lines.length;
    const shown = s.conn.show(s.alias);
    const tab = await openSmall(s.r, from);
    expect(await shown).toBe('shown');
    await wakeSmall(tab);
    const card = await tab.eval<string>(`document.querySelector('#pinned [data-open-main]').closest('[data-card-id]').dataset.cardId`);
    // no main window yet: the press is held, and the wrapper launches Gnomon's window
    await tab.click('#pinned [data-open-main]');
    const main = await openMain(s.r);
    await main.waitFor('the launched main window lands on the card', `document.activeElement?.dataset?.cardId === ${JSON.stringify(card)}`);
  });

  it('4. Connected apps: pair from the button to connected (the code on the card, accepted on the card in Gnomon’s window), what the app sees, a settings change, and disconnect', async () => {
    rig = await DaemonRig.create();
    const r = rig;
    const human = await r.browserPage();
    await r.openSession(human, r.repo('alpha'));
    const main = await openMain(r);

    // Settings and its Connected apps section, opened from the palette; the Connect key starts the wait
    await openConnectedApps(main);
    await main.waitFor('the Connect key', `!!document.querySelector('[data-lm-act="app:connect"]')`);
    await main.click('[data-lm-act="app:connect"]');
    await main.waitFor('the wait for the other app', `!!document.getElementById('ca-wait-lead')`);

    // the other app asks to pair: its code is on the card, which lands in the stack under Settings
    const app = new App('com.example.one');
    const c = await r.askToPair(app);
    const code = c.client.pairingCode!;
    await main.waitFor('the pairing code on the card', `document.body.textContent.includes(${JSON.stringify(code)})`);
    // the design's three presses: the card is drawn in Settings, where the wait was, and is accepted there with the sheet open
    const accept = '.ca-pair-at [data-lm-act="app:accept"]';
    await main.waitFor('the Accept key inside Settings', `!!document.querySelector('${accept}') && !document.querySelector('${accept}').disabled`);
    await new Promise((x) => setTimeout(x, CARD_WAIT_MS));
    await main.click(accept);
    const paired = await eventually('paired', () => c.note('paired'));
    app.appId = String(paired.appId);
    app.pin = c.client.pin!;
    c.close();
    const conn = await r.connect(app);
    await conn.readView();
    await main.waitFor('connected: the app is in the list', `document.body.textContent.includes('com.example.one')`);

    expect(await main.eval(`!!document.querySelector('.ca-pair-at, [data-section="connected-apps"]')`), 'Settings stayed open').toBe(true);
    // what it sees: once connected, the app's row opens by itself (a press on it here would close it again)
    await main.waitFor('the row of the app, open', `document.querySelector('[data-lm-act="app:open"][data-lm-value="${app.appId}"]')?.getAttribute('aria-expanded') === 'true'`);
    // the app's own row lists the session it may see
    await main.waitFor('the view of the app, in its row', `(document.querySelector('[data-ca-app="${app.appId}"]')?.textContent ?? '').includes('alpha')`);

    // a settings change: "Let it ask Gnomon to show a session" is turned off for the app, and the kernel keeps it
    const before = r.rows('app.settings').length;
    const key = `[data-lm-act="app:set"][data-lm-value="${app.appId}|appShow|off"]`;
    await main.waitFor('the appShow key of the app', `!!document.querySelector('${key}')`);
    await main.click(key);
    await eventually('the settings row', () => r.rows('app.settings').length > before);
    const changed = r.rows('app.settings').at(-1)!.payload as { values: Record<string, unknown> };
    expect(changed.values.appShow, 'the kernel stored appShow off for the app').toBe('off');

    // disconnect: the kernel writes app.revoked, and the app's row is gone from the page
    await main.waitFor('the Disconnect key of the app', `!!document.querySelector('[data-lm-act="app:revoke"][data-lm-value="${app.appId}"]')`);
    await main.click(`[data-lm-act="app:revoke"][data-lm-value="${app.appId}"]`);
    await eventually('the revoke row', () => r.rows('app.revoked').length === 1);
    expect(r.rows('app.revoked')[0]!.payload).toMatchObject({ appId: app.appId });
    await main.waitFor('the app is gone from the page', `!document.querySelector('[data-lm-act="app:revoke"][data-lm-value="${app.appId}"]')`);
  });

  it('4c. after the change, the page shows appShow off as the value in force', async () => {
    rig = await DaemonRig.create();
    const r = rig;
    const human = await r.browserPage();
    await r.openSession(human, r.repo('alpha'));
    const raw = await r.mainWindow();
    const { app } = await r.pairedApp(raw, 'com.example.one', { show: true });
    const main = await openMain(r);
    await openConnectedApps(main);
    // paired before the page opened, so its row starts closed (it opens by itself only after a pairing made here)
    await main.click(`[data-lm-act="app:open"][data-lm-value="${app.appId}"]`);
    await main.waitFor('the row of the app, open', `document.querySelector('[data-lm-act="app:open"][data-lm-value="${app.appId}"]')?.getAttribute('aria-expanded') === 'true'`);
    const key = `[data-lm-act="app:set"][data-lm-value="${app.appId}|appShow|off"]`;
    await main.waitFor('the appShow key of the app', `!!document.querySelector('${key}')`);
    await main.click(key);
    await main.waitFor('the page shows appShow off as the value in force', `document.querySelector('${key}')?.getAttribute('aria-checked') === 'true'`, 5_000);
  });

  it('5. the "I checked" key clears the damaged-list line; an app-opened small window draws no Allow and says approving is in Gnomon’s own window', async () => {
    const s = await scene();
    // the pending-revoke list is damaged and an app is connected: the kernel carries the notice from its next start
    fs.writeFileSync(path.join(s.r.home, 'app-pending-revokes.json'), '{ not json');
    await s.r.restart();
    const main = await openMain(s.r);
    await openConnectedApps(main);
    await main.waitFor('the damaged-list line', `document.body.textContent.includes('Gnomon couldn’t read its list of unfinished disconnects')`);
    await main.click('[data-lm-act="app:notice-seen"]');
    await main.waitFor('the line gone once the kernel stops carrying the notice', `!document.body.textContent.includes('Gnomon couldn’t read its list of unfinished disconnects')`);

    // the app-opened window: its card keeps Open in Gnomon and no Allow, and says why (the app connects again after the restart)
    const human = await s.r.browserPage();
    // approving in an app-opened window is turned off (narrowing: no password, any page of the person)
    expect((await s.r.settings(human, scopeOf(s.app), { appWindowApprove: 'off' })).error).toBeNull();
    const hsid = await s.r.openSession(human, s.r.repo('gamma'));
    await s.r.raiseCard(human, hsid, 'plan-5');
    const conn = await s.r.connect(s.app);
    await conn.readView();
    const from = s.r.lines.length;
    const shown = conn.show(await s.r.aliasOf(conn, hsid));
    const tab = await openSmall(s.r, from);
    expect(await shown).toBe('shown');
    await tab.waitFor('the approve-here line', `document.body.textContent.includes('Approve it in Gnomon’s own window: another app opened this one.')`);
    // the card's keys: Reject (a decision that does not approve) and no approving key of the plan card or of permission
    const keys = await tab.eval<string[]>(`[...document.querySelectorAll('#pinned [data-decision]')].map((e) => e.dataset.decision)`);
    expect(keys, 'Reject stays in an app-opened window').toContain('reject');
    expect(keys, 'no approving key in an app-opened window').not.toContain('approve-plan');
    expect(keys).not.toContain('allow');
  });
});

// @gnomon-platform: darwin
/**
 * The app link on the real daemon, part 3: an app asks Gnomon to show a session, and Open in Gnomon. The wrapper is a fake
 * on the real channel (serveWrapperChannel); the small window's page connects with the launch in the real `show` line.
 * See test/app-daemon-fixtures.ts for what is real.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { darwinFloor } from '../src/kernel/sandbox/session.js';
import { DaemonRig, eventually, gate, type App, type AppConn, type Json, Page } from './app-daemon-fixtures.js';

const SANDBOX_OK = darwinFloor().ok;
/**
 * A page's surface reaches the show router through onAuthed (daemon.ts passes client.surface into appWindowFacts, which now
 * requires it). Before that, no page was Gnomon's main window: a main-window show answered no-window.
 */
const REACH_MS = 1_500;
let r: DaemonRig;
afterEach(async () => {
  await r?.cleanup();
});

interface Scene {
  main: Page;
  app: App;
  conn: AppConn;
  hsid: string;
  alias: string;
}

async function scene(): Promise<Scene> {
  r = await DaemonRig.create();
  const main = await r.mainWindow();
  const { app, conn } = await r.pairedApp(main, 'com.example.one', { show: true });
  const hsid = await r.openSession(main, r.repo('alpha'));
  return { main, app, conn, hsid, alias: await r.aliasOf(conn, hsid) };
}
const linesOf = (t: string, from = 0): Json[] => r.lines.slice(from).filter((l) => l.t === t);
const APP_OF = (app: App): Json => ({ kind: 'app', teamId: app.peer.teamId, identifier: app.peer.identifier });

describe.skipIf(!SANDBOX_OK)('app link on the real daemon: show', () => {
  it('small window: closed (a page is launched for it), then open (its page is told), then in use', async () => {
    const s = await scene();
    const small = await r.showInNewSmallWindow(s.conn, s.hsid);
    const [show] = linesOf('show');
    expect(show).toMatchObject({ v: 1, window: 'small', hsid: s.hsid, keyboard: false, launchToken: expect.any(String), port: expect.any(Number) });
    expect(small.note('gui.show')).toMatchObject({ showId: show!.showId, hsid: s.hsid, window: 'small', keyboard: false, appWindowApprove: false, app: { appId: s.app.appId, identifier: 'com.example.one' } });
    expect(linesOf('raise')).toEqual([{ v: 1, t: 'raise', window: 'small', keyboard: false, showId: show!.showId }]);
    await eventually('the app.shown row', () => r.rows('app.shown').length === 1);
    expect(r.rows('app.shown')[0]!.payload).toEqual({ appId: s.app.appId, hsid: s.hsid });

    // open: another session, the same page, and no new launch
    const other = await r.openSession(s.main, r.repo('beta'));
    const alias = await r.aliasOf(s.conn, other);
    const seen = small.notes.length;
    const second = s.conn.show(alias);
    expect((await r.answerShow(small, 'shown', seen)).note).toMatchObject({ hsid: other });
    expect(await second).toBe('shown');
    expect(linesOf('show')).toHaveLength(2);
    expect(linesOf('show')[1]).not.toHaveProperty('launchToken');

    // in use: the person is typing there; the window keeps its session and is not raised
    const before = small.notes.length;
    const third = s.conn.show(s.alias);
    await r.answerShow(small, 'in-use', before);
    expect(await third).toBe('in-use');
    expect(linesOf('raise')).toHaveLength(2);
    expect((await r.send(small, other, 'still mine')).error).toBeNull();
    expect(await r.send(small, s.hsid, 'not shown')).toMatchObject({ ok: false, reason: 'app-window' });
    expect(r.rows('app.shown')).toHaveLength(2);
  });

  it('a small window the person closed is launched again; its launch works once', async () => {
    const s = await scene();
    const first = await r.showInNewSmallWindow(s.conn, s.hsid);
    first.close();
    r.say({ t: 'window', window: 'small', open: false });
    const again = await r.showInNewSmallWindow(s.conn, s.hsid);
    expect(again.connId).not.toBe(first.connId);
    expect(linesOf('show').every((l) => typeof l.launchToken === 'string')).toBe(true);
    const [one, two] = linesOf('show');
    expect(one!.launchToken).not.toBe(two!.launchToken);
    for (const l of [one!, two!]) await expect(Page.open(l.port as number, { launchToken: l.launchToken }, 'wrapper')).rejects.toThrow('auth refused');
  });

  it('while one show waits for its page, a second is answered in-use at once, and a made-up alias is not-found', async () => {
    const s = await scene();
    const other = await r.pairedApp(s.main, 'com.example.two', { show: true });
    const theirs = await r.aliasOf(other.conn, s.hsid);
    expect(await s.conn.show(theirs)).toBe('not-found');
    expect(await s.conn.show(`s_${'0'.repeat(26)}`)).toBe('not-found');
    const first = s.conn.show(s.alias);
    const line = await eventually('the show line', () => linesOf('show')[0]);
    expect(await other.conn.show(theirs)).toBe('in-use');
    const page = await r.smallWindow(line);
    await r.answerShow(page, 'shown');
    expect(await first).toBe('shown');
    expect(linesOf('show')).toHaveLength(1);
  });

  it('main window: gui.show goes to the main page and no page is launched', async () => {
    const s = await scene();
    expect((await r.settings(s.main, APP_OF(s.app), { showWindow: 'main' })).error).toBeNull();
    const shown = s.conn.show(s.alias);
    const { note } = await r.answerShow(s.main, 'shown', 0, REACH_MS);
    expect(note).toMatchObject({ window: 'main', hsid: s.hsid });
    expect(await shown).toBe('shown');
    expect(linesOf('show')).toEqual([{ v: 1, t: 'show', window: 'main', showId: note.showId, hsid: s.hsid, keyboard: false }]);
    expect(linesOf('raise')).toEqual([{ v: 1, t: 'raise', window: 'main', keyboard: false, showId: note.showId }]);
  });

  it('with no main window a main-window show is no-window', async () => {
    const s = await scene();
    await r.settings(s.main, APP_OF(s.app), { showWindow: 'main' });
    s.main.close();
    await eventually('the page to be gone', () => r.handle.web()!.access.sessions().length === 0);
    expect(await s.conn.show(s.alias)).toBe('no-window');
    expect(linesOf('show')).toEqual([]);
  });

  it('a password prompt: a show is refused password-open before it starts, and again just before the window comes forward', async () => {
    const s = await scene();
    const card = await r.raiseCard(s.main, s.hsid, 'plan-1');
    // the show starts first; the password dialog opens while its page loads
    const during = s.conn.show(s.alias);
    const line = await eventually('the show line', () => linesOf('show')[0]);
    const g = gate();
    r.promptGate = g.wait;
    const asked = r.promptsAsked;
    const pressing = s.main.call('approve', { cardId: card.cardId, decision: 'approve-plan' });
    await eventually('the password dialog', () => r.promptsAsked > asked);
    const page = await r.smallWindow(line);
    await r.answerShow(page, 'shown');
    expect(await during).toBe('password-open');
    expect(linesOf('raise')).toEqual([]);
    // and one asked for now: nothing reaches the wrapper
    expect(await s.conn.show(s.alias)).toBe('password-open');
    expect(await s.conn.show(`s_${'0'.repeat(26)}`)).toBe('password-open');
    expect(linesOf('show')).toHaveLength(1);
    g.open();
    expect((await pressing).error).toBeNull();
    expect(r.rows('app.shown')).toEqual([]);
    // after it, the open window is told
    const seen = page.notes.length;
    const after = s.conn.show(s.alias);
    await r.answerShow(page, 'shown', seen);
    expect(await after).toBe('shown');
  });

  it('the wrapper says it did not raise the window: no-window, and no app.shown row', async () => {
    const s = await scene();
    r.raiseAnswer = false;
    const shown = s.conn.show(s.alias);
    const page = await r.smallWindow(await eventually('the show line', () => linesOf('show')[0]));
    await r.answerShow(page, 'shown');
    expect(await shown).toBe('no-window');
    expect(r.rows('app.shown')).toEqual([]);
  });

  it('the wrapper goes away during a show: its kernel stops, and the app is told so', async () => {
    const s = await scene();
    const shown = s.conn.show(s.alias).catch(() => 'no answer');
    await eventually('the show line', () => linesOf('show')[0]);
    r.wrapperGone();
    expect(await eventually('bye', () => s.conn.note('bye'))).toEqual({ why: 'stopping' });
    await eventually('the end of the connection', () => s.conn.ended);
    void shown;
  });

  it('a kernel with no wrapper channel answers no-window (gnomon up in a terminal)', async () => {
    const s = await scene();
    // the router's own detach: what serveWrapperChannel does when the channel ends
    r.handle.wrapperWindows.attach({ send: () => undefined, launch: () => Promise.reject(new Error('none')) })();
    expect(await s.conn.show(s.alias)).toBe('no-window');
  });

  it('an app paired without show, or with it turned off, is not-allowed and no line reaches the wrapper', async () => {
    const s = await scene();
    const viewer = await r.pairedApp(s.main, 'com.example.viewer');
    expect(await viewer.conn.show(await r.aliasOf(viewer.conn, s.hsid))).toBe('not-allowed');
    expect((await r.settings(s.main, APP_OF(s.app), { appShow: 'off' })).error).toBeNull();
    expect(await s.conn.show(s.alias)).toBe('not-allowed');
    expect(linesOf('show')).toEqual([]);
  });

  it('Open in Gnomon: the main page gets the session and its card; a card of another session is left out', async () => {
    const s = await scene();
    const other = await r.openSession(s.main, r.repo('beta'));
    const mine = await r.raiseCard(s.main, s.hsid, 'plan-1');
    const theirs = await r.raiseCard(s.main, other, 'plan-2');
    const small = await r.showInNewSmallWindow(s.conn, s.hsid);
    const from = r.lines.length;
    expect((await small.request('request.app.window', { op: 'open-main', hsid: s.hsid, cardId: mine.cardId })).error).toBeNull();
    expect(await eventually('gui.open', () => s.main.note('gui.open'), REACH_MS)).toEqual({ hsid: s.hsid, cardId: mine.cardId });
    expect(await eventually('the main window comes forward', () => linesOf('raise', from)[0])).toEqual({ v: 1, t: 'raise', window: 'main', keyboard: true });

    s.main.notes.length = 0;
    expect((await small.request('request.app.window', { op: 'open-main', hsid: s.hsid, cardId: theirs.cardId })).error).toBeNull();
    expect(await eventually('gui.open', () => s.main.note('gui.open'), REACH_MS)).toEqual({ hsid: s.hsid });
    // only the session this window shows
    expect(await small.request('request.app.window', { op: 'open-main', hsid: other })).toMatchObject({ ok: false, reason: 'app-window' });
    // and the person's own page is not such a window
    expect(await s.main.request('request.app.window', { op: 'open-main', hsid: s.hsid })).toMatchObject({ ok: false, reason: 'app-window' });
  });

  it('Open in Gnomon with no main window: the press is held for the next one', async () => {
    const s = await scene();
    const small = await r.showInNewSmallWindow(s.conn, s.hsid);
    s.main.close();
    await eventually('the page to be gone', () => r.handle.web()!.access.sessions().length === 1);
    expect((await small.request('request.app.window', { op: 'open-main', hsid: s.hsid })).error).toBeNull();
    const main = await r.mainWindow();
    expect(await eventually('gui.open', () => main.note('gui.open'), REACH_MS)).toEqual({ hsid: s.hsid });
  });
});

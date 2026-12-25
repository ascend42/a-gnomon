/**
 * #app-show (design 2.8, 4b; Aegis rules 1 and 10): the show router, with a fake wrapper channel and fake pages. Every
 * line the wrapper receives and every notification a page receives is recorded, so each case names the messages exactly.
 * The socket-level path (the app's own answer and app.shown) is in app-window-e2e.test.ts.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppGrant } from '../src/kernel/apps/grants.js';
import { LifecycleRefusal } from '../src/kernel/lifecycle/refusal.js';
import { ShowRouter, OPEN_MAIN_HOLD_MS, SHOW_OPEN_WINDOW_MS, SHOW_PAGE_ANSWER_MS, SHOW_RAISE_ANSWER_MS, type ShowLaunch, type ShowSettings } from '../src/kernel/apps/show.js';

const APP = 'app:01ARZ3NDEKTSV4RRFFQ69G5FAW';
const HSID = 'hsid:v1:01ARZ3NDEKTSV4RRFFQ69G5FAV';
const OTHER_HSID = 'hsid:v1:01ARZ3NDEKTSV4RRFFQ69G5FAX';
const SHOW_ID = '01ARZ3NDEKTSV4RRFFQ69G5FAZ';
const PAGE = 'conn:page-small';
const MAIN = 'conn:page-main';
const LAUNCH: ShowLaunch = { port: 4321, launchToken: 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE', kernelPublicKey: 'KEYKEYKEY', bundleHash: `sha256:${'a'.repeat(64)}` };

const APP2 = 'app:01ARZ3NDEKTSV4RRFFQ69G5FAY';
const GRANT2 = { appId: APP2, scopes: ['show', 'view'], names: [], binding: { kind: 'code-signature', teamId: 'ABCDE12345', identifier: 'com.example.other', profile: 'developer-id' } } as unknown as AppGrant;
const GRANT = { appId: APP, scopes: ['show', 'view'], names: [], binding: { kind: 'code-signature', teamId: 'ABCDE12345', identifier: 'com.example.app', profile: 'developer-id' } } as unknown as AppGrant;
const SMALL_PAGE = { ownWindow: false, openedByApp: true, known: false, landing: false };
const MAIN_PAGE = { ownWindow: true, openedByApp: false, known: true, landing: true };
const DEFAULTS: ShowSettings = { appShow: 'on', showWindow: 'small', showKeyboard: 'off', appWindowApprove: 'off', showWait: 500 };

interface Rig {
  readonly router: ShowRouter;
  readonly wrapper: Array<Record<string, unknown>>;
  readonly notes: Array<{ connId: string; method: string; params: Record<string, unknown> }>;
  readonly st: { live: AppGrant | null; pw: boolean; visible: boolean; notifyOk: boolean; refuse: Set<string>; eff: Partial<ShowSettings>; cards: Set<string>; launches: number; launchFails: boolean; launchError: Error | null; withdrawn: string[] };
  detach(): void;
  chan: { send(l: Record<string, unknown>): void; launch(): Promise<ShowLaunch>; withdraw(t: string): boolean };
}

function rig(): Rig {
  const wrapper: Array<Record<string, unknown>> = [];
  const notes: Array<{ connId: string; method: string; params: Record<string, unknown> }> = [];
  const st = { live: GRANT as AppGrant | null, pw: false, visible: true, notifyOk: true, refuse: new Set<string>(), eff: {} as Partial<ShowSettings>, cards: new Set<string>(), launches: 0, launchFails: false, launchError: null as Error | null, withdrawn: [] as string[] };
  const router = new ShowRouter({
    now: () => Date.UTC(2026, 11, 25, 12),
    newId: () => SHOW_ID,
    live: (id: string) => (id === APP2 ? GRANT2 : st.live),
    effective: () => ({ ...DEFAULTS, ...st.eff }),
    passwordOpen: () => st.pw,
    visible: () => st.visible,
    notify: (connId, method, params) => {
      notes.push({ connId, method, params });
      return st.notifyOk && !st.refuse.has(connId);
    },
    cardInSession: (cardId) => st.cards.has(cardId),
  });
  const chan = {
    send: (l: Record<string, unknown>) => void wrapper.push(l),
    launch: async (): Promise<ShowLaunch> => {
      st.launches += 1;
      if (st.launchError !== null) throw st.launchError;
      if (st.launchFails) throw new Error('no launch');
      return LAUNCH;
    },
    withdraw: (t: string): boolean => {
      st.withdrawn.push(t);
      return true;
    },
  };
  const detach = router.attach(chan);
  return { router, wrapper, notes, st, detach, chan };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};
const page = (connId: string, facts: { ownWindow: boolean; openedByApp: boolean; landing?: boolean }) => ({ connId, credential: 'gui', surface: facts.ownWindow || facts.landing ? 'wrapper' : 'browser', openedByApp: facts.openedByApp, appBound: facts.ownWindow });

describe('#app-show: a show to a small window that is not open', () => {
  afterEach(() => vi.useRealTimers());

  it('the wrapper gets the launch with the show; the page gets gui.show; shown raises the window; raised ok ends it with shown', async () => {
    const r = rig();
    const p = r.router.show(GRANT, HSID);
    await flush();
    expect(r.st.launches).toBe(1);
    expect(r.wrapper).toEqual([{ t: 'show', window: 'small', showId: SHOW_ID, hsid: HSID, keyboard: false, ...LAUNCH }]);
    expect(r.notes).toEqual([]); // no page yet: it connects with the launch and is told then
    r.router.pageAuthed(PAGE, SMALL_PAGE);
    expect(r.notes).toHaveLength(1);
    expect(r.notes[0]).toMatchObject({ connId: PAGE, method: 'gui.show', params: { showId: SHOW_ID, hsid: HSID, window: 'small', keyboard: false, showWait: 500, appWindowApprove: false, app: { appId: APP, identifier: 'com.example.app' } } });
    expect(r.router.request(page(PAGE, SMALL_PAGE), { op: 'shown', hsid: HSID, showId: SHOW_ID })).toEqual({ ok: true });
    expect(r.wrapper[1]).toEqual({ t: 'raise', window: 'small', keyboard: false, showId: SHOW_ID });
    r.router.receive({ v: 1, t: 'raised', window: 'small', showId: SHOW_ID, ok: true });
    expect(await p).toEqual({ ok: true });
  });

  it('a raise the wrapper does not answer ends in no-window after the raise limit', async () => {
    vi.useFakeTimers();
    const r = rig();
    const p = r.router.show(GRANT, HSID);
    await vi.advanceTimersByTimeAsync(1);
    r.router.pageAuthed(PAGE, SMALL_PAGE);
    r.router.request(page(PAGE, SMALL_PAGE), { op: 'shown', hsid: HSID, showId: SHOW_ID });
    await vi.advanceTimersByTimeAsync(SHOW_RAISE_ANSWER_MS + 1);
    expect(await p).toEqual({ ok: false, why: 'no-window' });
  });

  it('a page that never answers within the fresh-window limit ends in no-window', async () => {
    vi.useFakeTimers();
    const r = rig();
    const p = r.router.show(GRANT, HSID);
    await vi.advanceTimersByTimeAsync(SHOW_OPEN_WINDOW_MS + 1);
    expect(await p).toEqual({ ok: false, why: 'no-window' });
    expect(r.wrapper.some((l) => l.t === 'raise')).toBe(false);
  });

  it('a launch the wrapper channel cannot mint is no-window and no show line is sent', async () => {
    const r = rig();
    r.st.launchFails = true;
    expect(await r.router.show(GRANT, HSID)).toEqual({ ok: false, why: 'no-window' });
    expect(r.wrapper).toEqual([]);
  });

  it('a launch refused by the show share is rate-limited (the person may send the request again), not no-window (review 11)', async () => {
    const r = rig();
    r.st.launchError = new LifecycleRefusal('web-launch-capped', 'more than 2 app show launch requests in a minute', { cap: 'rate', perMinute: 2, asker: 'show' });
    expect(await r.router.show(GRANT, HSID)).toEqual({ ok: false, why: 'rate-limited' });
    expect(r.wrapper).toEqual([]);
  });

  it('a launch refused because the mint is busy stays no-window', async () => {
    const r = rig();
    r.st.launchError = new LifecycleRefusal('web-launch-capped', 'busy', { cap: 'busy' });
    expect(await r.router.show(GRANT, HSID)).toEqual({ ok: false, why: 'no-window' });
  });
});

describe('#app-show: a show to a small window that is open', () => {
  it('the show line carries no launch; the open page gets gui.show; in-use answers the show and raises nothing', async () => {
    const r = rig();
    r.router.receive({ v: 1, t: 'window', window: 'small', open: true });
    r.router.pageAuthed(PAGE, SMALL_PAGE);
    const p = r.router.show(GRANT, HSID);
    await flush();
    expect(r.st.launches).toBe(0);
    expect(r.wrapper).toEqual([{ t: 'show', window: 'small', showId: SHOW_ID, hsid: HSID, keyboard: false }]);
    expect(r.notes).toHaveLength(1);
    expect(r.notes[0]).toMatchObject({ connId: PAGE, method: 'gui.show', params: { window: 'small', showId: SHOW_ID } });
    expect(r.router.request(page(PAGE, SMALL_PAGE), { op: 'in-use', hsid: HSID, showId: SHOW_ID })).toEqual({ ok: true });
    expect(await p).toEqual({ ok: false, why: 'in-use' });
    expect(r.wrapper.some((l) => l.t === 'raise')).toBe(false);
  });

  it('the open window raised with keyboard when the person allowed the keyboard', async () => {
    const r = rig();
    r.st.eff = { showKeyboard: 'on' };
    r.router.receive({ v: 1, t: 'window', window: 'small', open: true });
    r.router.pageAuthed(PAGE, SMALL_PAGE);
    const p = r.router.show(GRANT, HSID);
    await flush();
    r.router.request(page(PAGE, SMALL_PAGE), { op: 'shown', hsid: HSID, showId: SHOW_ID });
    expect(r.wrapper.at(-1)).toEqual({ t: 'raise', window: 'small', keyboard: true, showId: SHOW_ID });
    r.router.receive({ v: 1, t: 'raised', window: 'small', showId: SHOW_ID, ok: false });
    expect(await p).toEqual({ ok: false, why: 'no-window' });
  });

  it('a page that is gone (its notification is not delivered) is no-window at once', async () => {
    const r = rig();
    r.router.receive({ v: 1, t: 'window', window: 'small', open: true });
    r.router.pageAuthed(PAGE, SMALL_PAGE);
    r.st.notifyOk = false;
    expect(await r.router.show(GRANT, HSID)).toEqual({ ok: false, why: 'no-window' });
  });

  it('a second show while one waits for the small window is answered in-use', async () => {
    const r = rig();
    r.router.receive({ v: 1, t: 'window', window: 'small', open: true });
    r.router.pageAuthed(PAGE, SMALL_PAGE);
    const first = r.router.show(GRANT, HSID);
    expect(await r.router.show(GRANT, OTHER_HSID)).toEqual({ ok: false, why: 'in-use' });
    r.router.request(page(PAGE, SMALL_PAGE), { op: 'in-use', hsid: HSID, showId: SHOW_ID });
    expect(await first).toEqual({ ok: false, why: 'in-use' });
  });
});

describe('#app-show: a show that ends during its launch mint (Aegis wiring finding 6)', () => {
  it('the minted token is withdrawn when the wrapper goes away during the mint', async () => {
    const r = rig();
    let finish!: (l: ShowLaunch) => void;
    r.chan.launch = () => new Promise<ShowLaunch>((res) => (finish = res));
    const p = r.router.show(GRANT, HSID);
    await flush();
    r.detach();
    finish(LAUNCH);
    expect(await p).toEqual({ ok: false, why: 'no-window' });
    await flush();
    expect(r.st.withdrawn).toEqual([LAUNCH.launchToken]);
    expect(r.wrapper).toEqual([]);
  });
});

describe('#app-show: a small window that is open with no live page', () => {
  it('the show carries a fresh launch, and the page that connects with it is told gui.show and binds', async () => {
    const r = rig();
    r.router.receive({ v: 1, t: 'window', window: 'small', open: true });
    const p = r.router.show(GRANT, HSID);
    await flush();
    expect(r.st.launches).toBe(1);
    expect(r.wrapper).toEqual([{ t: 'show', window: 'small', showId: SHOW_ID, hsid: HSID, keyboard: false, ...LAUNCH }]);
    expect(r.notes).toEqual([]);
    r.router.pageAuthed(PAGE, SMALL_PAGE);
    expect(r.notes).toHaveLength(1);
    expect(r.notes[0]).toMatchObject({ connId: PAGE, method: 'gui.show', params: { showId: SHOW_ID, window: 'small' } });
    expect(r.router.request(page(PAGE, SMALL_PAGE), { op: 'shown', hsid: HSID, showId: SHOW_ID })).toEqual({ ok: true });
    r.router.receive({ v: 1, t: 'raised', window: 'small', showId: SHOW_ID, ok: true });
    expect(await p).toEqual({ ok: true });
    expect(r.router.sessionOf(PAGE)).toBe(HSID);
  });

  it('after its page closed and no page came back in time, the next show launches the open window again', async () => {
    const r = rig();
    r.router.receive({ v: 1, t: 'window', window: 'small', open: true });
    r.router.pageAuthed(PAGE, SMALL_PAGE);
    r.router.pageClosed(PAGE);
    const p = r.router.show(GRANT, HSID);
    await flush(); // a dropped page is not waited for: the launch is at once
    expect(r.st.launches).toBe(1);
    expect(r.wrapper[0]).toMatchObject({ t: 'show', window: 'small', launchToken: LAUNCH.launchToken });
    r.router.pageAuthed(PAGE, SMALL_PAGE);
    r.router.request(page(PAGE, SMALL_PAGE), { op: 'shown', hsid: HSID, showId: SHOW_ID });
    r.router.receive({ v: 1, t: 'raised', window: 'small', showId: SHOW_ID, ok: true });
    expect(await p).toEqual({ ok: true });
  });

  it('a page that just dropped is not waited for: a dropped page cannot sign in again in this kernel run, so the show launches at once (review kit/Kernel 4)', async () => {
    const r = rig();
    r.router.receive({ v: 1, t: 'window', window: 'small', open: true });
    r.router.pageAuthed(PAGE, SMALL_PAGE);
    r.router.pageClosed(PAGE);
    void r.router.show(GRANT, HSID);
    await flush();
    expect(r.st.launches).toBe(1);
    expect(r.wrapper[0]).toMatchObject({ t: 'show', window: 'small', showId: SHOW_ID, hsid: HSID });
    expect(r.wrapper[0]).toHaveProperty('launchToken');
  });

  it('the wrapper says the replacement window did not build (open false): a show waiting on it ends no-window at once (review S2)', async () => {
    const r = rig();
    r.router.receive({ v: 1, t: 'window', window: 'small', open: true });
    r.router.pageAuthed(PAGE, SMALL_PAGE);
    r.router.pageClosed(PAGE);
    const p = r.router.show(GRANT, HSID);
    await new Promise((res) => setTimeout(res, 10)); // the launch is minted and the show line sent
    expect(r.wrapper.at(-1)).toMatchObject({ t: 'show', window: 'small', launchToken: LAUNCH.launchToken });
    r.router.receive({ v: 1, t: 'window', window: 'small', open: false });
    // the show ends now, not at the eight-second wait for a page
    const first = await Promise.race([p, new Promise<'late'>((res) => setTimeout(() => res('late'), 500))]);
    expect(first).toEqual({ ok: false, why: 'no-window' });
  });

  it('a window whose page is connected is never given a launch, and the show goes to that page', async () => {
    const r = rig();
    r.router.receive({ v: 1, t: 'window', window: 'small', open: true });
    r.router.pageAuthed(PAGE, SMALL_PAGE);
    void r.router.show(GRANT, HSID);
    await flush();
    expect(r.st.launches).toBe(0);
    expect(r.wrapper[0]).not.toHaveProperty('launchToken');
  });

  it('a launch the wrapper cannot mint for the open window is no-window, and no show line is sent', async () => {
    const r = rig();
    r.router.receive({ v: 1, t: 'window', window: 'small', open: true });
    r.st.launchFails = true;
    expect(await r.router.show(GRANT, HSID)).toEqual({ ok: false, why: 'no-window' });
    expect(r.wrapper).toEqual([]);
  });

  it('a second show while the replacing page loads is in-use before any launch', async () => {
    const r = rig();
    r.router.receive({ v: 1, t: 'window', window: 'small', open: true });
    void r.router.show(GRANT, HSID);
    await flush();
    expect(await r.router.show(GRANT, OTHER_HSID)).toEqual({ ok: false, why: 'in-use' });
    expect(r.st.launches).toBe(1);
  });
});

describe('#app-show: the main window', () => {
  it('the main page gets gui.show; shown raises main with the show id; raised ok ends it with shown', async () => {
    const r = rig();
    r.st.eff = { showWindow: 'main', showKeyboard: 'on' };
    r.router.pageAuthed(MAIN, MAIN_PAGE);
    const p = r.router.show(GRANT, HSID);
    await flush();
    expect(r.wrapper).toEqual([{ t: 'show', window: 'main', showId: SHOW_ID, hsid: HSID, keyboard: true }]);
    expect(r.notes[0]).toMatchObject({ connId: MAIN, method: 'gui.show', params: { window: 'main', keyboard: true } });
    r.router.request(page(MAIN, MAIN_PAGE), { op: 'shown', hsid: HSID, showId: SHOW_ID });
    expect(r.wrapper.at(-1)).toEqual({ t: 'raise', window: 'main', keyboard: true, showId: SHOW_ID });
    r.router.receive({ v: 1, t: 'raised', window: 'main', showId: SHOW_ID, ok: true });
    expect(await p).toEqual({ ok: true });
  });

  it('no main page connected is no-window, and nothing is sent', async () => {
    const r = rig();
    r.st.eff = { showWindow: 'main' };
    expect(await r.router.show(GRANT, HSID)).toEqual({ ok: false, why: 'no-window' });
    expect(r.wrapper).toEqual([]);
  });
});

describe('#app-show: Open in Gnomon tries the next landing page (review L5)', () => {
  it('the first landing page does not take the notice: the next connected one gets it at once, and the window comes forward', () => {
    const r = rig();
    r.router.receive({ v: 1, t: 'window', window: 'small', open: true });
    r.router.pageAuthed(PAGE, SMALL_PAGE);
    void r.router.show(GRANT, HSID);
    r.router.request(page(PAGE, SMALL_PAGE), { op: 'shown', hsid: HSID, showId: SHOW_ID });
    r.st.refuse.add(MAIN);
    r.router.pageAuthed(MAIN, MAIN_PAGE);
    r.router.pageAuthed('conn:other-landing', { ownWindow: false, openedByApp: false, known: false, landing: true } as never);
    expect(r.router.request(page(PAGE, SMALL_PAGE), { op: 'open-main', hsid: HSID })).toEqual({ ok: true });
    expect(r.notes.at(-1)).toEqual({ connId: 'conn:other-landing', method: 'gui.open', params: { hsid: HSID } });
    expect(r.wrapper.at(-1)).toEqual({ t: 'raise', window: 'main', keyboard: true });
  });
});

describe('#app-show: wrapper landing pages, the app-bound one preferred (Aegis wiring finding 8)', () => {
  it('a second landing page that closes never loses the real main window', async () => {
    const r = rig();
    r.st.eff = { showWindow: 'main' };
    r.router.pageAuthed(MAIN, MAIN_PAGE);
    r.router.pageAuthed('conn:other-landing', { ownWindow: false, openedByApp: false, known: false, landing: true } as never);
    r.router.pageClosed('conn:other-landing');
    void r.router.show(GRANT, HSID);
    await flush();
    expect(r.notes.at(-1)).toMatchObject({ connId: MAIN, method: 'gui.show' });
  });
  it('the app-bound landing page is the main window even when another landing page connected after it', async () => {
    const r = rig();
    r.st.eff = { showWindow: 'main' };
    r.router.pageAuthed('conn:other-landing', { ownWindow: false, openedByApp: false, known: false, landing: true } as never);
    r.router.pageAuthed(MAIN, MAIN_PAGE);
    void r.router.show(GRANT, HSID);
    await flush();
    expect(r.notes.at(-1)).toMatchObject({ connId: MAIN });
  });
  it('when the only landing page closes, the main window is gone (no-window)', async () => {
    const r = rig();
    r.st.eff = { showWindow: 'main' };
    r.router.pageAuthed(MAIN, MAIN_PAGE);
    r.router.pageClosed(MAIN);
    expect(await r.router.show(GRANT, HSID)).toEqual({ ok: false, why: 'no-window' });
  });
});

describe('#app-show: the checks, read again just before the window opens', () => {
  it('a password prompt that opens during a show refuses it and raises nothing', async () => {
    const r = rig();
    r.router.receive({ v: 1, t: 'window', window: 'small', open: true });
    r.router.pageAuthed(PAGE, SMALL_PAGE);
    const p = r.router.show(GRANT, HSID);
    await flush();
    r.st.pw = true;
    expect(r.router.request(page(PAGE, SMALL_PAGE), { op: 'shown', hsid: HSID, showId: SHOW_ID })).toEqual({ ok: true });
    expect(await p).toEqual({ ok: false, why: 'password-open' });
    expect(r.wrapper.some((l) => l.t === 'raise')).toBe(false);
  });

  it('a password prompt already open refuses the show before any line is sent', async () => {
    const r = rig();
    r.st.pw = true;
    expect(await r.router.show(GRANT, HSID)).toEqual({ ok: false, why: 'password-open' });
    expect(r.wrapper).toEqual([]);
    expect(r.st.launches).toBe(0);
  });

  it('a revoke during a show refuses it at the raise: the window is not raised', async () => {
    const r = rig();
    r.router.receive({ v: 1, t: 'window', window: 'small', open: true });
    r.router.pageAuthed(PAGE, SMALL_PAGE);
    const p = r.router.show(GRANT, HSID);
    await flush();
    r.st.live = null;
    r.router.request(page(PAGE, SMALL_PAGE), { op: 'shown', hsid: HSID, showId: SHOW_ID });
    expect(await p).toEqual({ ok: false, why: 'not-allowed' });
    expect(r.wrapper.some((l) => l.t === 'raise')).toBe(false);
  });

  it('a session that left the app view is not-found, and appShow off is not-allowed', async () => {
    const r = rig();
    r.st.visible = false;
    expect(await r.router.show(GRANT, HSID)).toEqual({ ok: false, why: 'not-found' });
    r.st.visible = true;
    r.st.eff = { appShow: 'off' };
    expect(await r.router.show(GRANT, HSID)).toEqual({ ok: false, why: 'not-allowed' });
    expect(r.wrapper).toEqual([]);
  });

  it('no wrapper channel at all is no-window', async () => {
    const r = rig();
    r.detach();
    expect(await r.router.show(GRANT, HSID)).toEqual({ ok: false, why: 'no-window' });
  });
});

describe('#app-show: the wrapper going away and the page answers', () => {
  it('the wrapper gone during a show ends it with no-window', async () => {
    const r = rig();
    r.router.receive({ v: 1, t: 'window', window: 'small', open: true });
    r.router.pageAuthed(PAGE, SMALL_PAGE);
    const p = r.router.show(GRANT, HSID);
    await flush();
    r.detach();
    expect(await p).toEqual({ ok: false, why: 'no-window' });
  });

  it('only the page the show went to may answer, and an answer counts once', async () => {
    const r = rig();
    r.router.receive({ v: 1, t: 'window', window: 'small', open: true });
    r.router.pageAuthed(PAGE, SMALL_PAGE);
    const p = r.router.show(GRANT, HSID);
    await flush();
    expect(r.router.request(page('conn:other', SMALL_PAGE), { op: 'shown', hsid: HSID, showId: SHOW_ID })).toEqual({ ok: false, code: 'FORBIDDEN', why: 'app-window' });
    expect(r.router.request(page(PAGE, SMALL_PAGE), { op: 'shown', hsid: OTHER_HSID, showId: SHOW_ID })).toEqual({ ok: false, code: 'FORBIDDEN', why: 'app-window' });
    expect(r.router.request(page(PAGE, SMALL_PAGE), { op: 'in-use', hsid: HSID, showId: SHOW_ID })).toEqual({ ok: true });
    expect(r.router.request(page(PAGE, SMALL_PAGE), { op: 'in-use', hsid: HSID, showId: SHOW_ID })).toEqual({ ok: false, code: 'NOT_FOUND', why: 'not-found' });
    expect(await p).toEqual({ ok: false, why: 'in-use' });
  });

  it('a request with a bad op, hsid or showId is BAD_REQUEST', async () => {
    const r = rig();
    for (const bad of [{ op: 'approve', hsid: HSID, showId: SHOW_ID }, { op: 'shown', hsid: 'nope', showId: SHOW_ID }, { op: 'shown', hsid: HSID, showId: 'x' }, null]) {
      expect(r.router.request(page(PAGE, SMALL_PAGE), bad)).toMatchObject({ ok: false, code: 'BAD_REQUEST' });
    }
  });
});

describe('#app-show: Open in Gnomon', () => {
  function withSmallShown(r: Rig): void {
    r.router.receive({ v: 1, t: 'window', window: 'small', open: true });
    r.router.pageAuthed(PAGE, SMALL_PAGE);
    void r.router.show(GRANT, HSID);
    const showId = r.wrapper.at(-1)!.showId as string;
    r.router.request(page(PAGE, SMALL_PAGE), { op: 'shown', hsid: HSID, showId });
  }

  it('with the main window connected: gui.open goes to it, then the raise for main (keyboard true)', () => {
    const r = rig();
    withSmallShown(r);
    r.router.pageAuthed(MAIN, MAIN_PAGE);
    r.st.cards.add('card:01ARZ3NDEKTSV4RRFFQ69G5FAY');
    expect(r.router.request(page(PAGE, SMALL_PAGE), { op: 'open-main', hsid: HSID, cardId: 'card:01ARZ3NDEKTSV4RRFFQ69G5FAY' })).toEqual({ ok: true });
    expect(r.notes.at(-1)).toEqual({ connId: MAIN, method: 'gui.open', params: { hsid: HSID, cardId: 'card:01ARZ3NDEKTSV4RRFFQ69G5FAY' } });
    expect(r.wrapper.at(-1)).toEqual({ t: 'raise', window: 'main', keyboard: true });
  });

  it('the cardId is dropped unless that card is pending in the session', () => {
    const r = rig();
    withSmallShown(r);
    r.router.pageAuthed(MAIN, MAIN_PAGE);
    expect(r.router.request(page(PAGE, SMALL_PAGE), { op: 'open-main', hsid: HSID, cardId: 'card:01ARZ3NDEKTSV4RRFFQ69G5FAY' })).toEqual({ ok: true });
    expect(r.notes.at(-1)).toEqual({ connId: MAIN, method: 'gui.open', params: { hsid: HSID } });
  });

  it('with no main window connected the press is held, and sent when the window connects', () => {
    vi.useFakeTimers();
    try {
      const r = rig();
      withSmallShown(r);
      expect(r.router.request(page(PAGE, SMALL_PAGE), { op: 'open-main', hsid: HSID })).toEqual({ ok: true });
      expect(r.notes.some((n) => n.method === 'gui.open')).toBe(false);
      expect(r.wrapper.some((l) => l.t === 'raise' && l.window === 'main')).toBe(false);
      r.router.pageAuthed(MAIN, MAIN_PAGE);
      expect(r.notes.at(-1)).toEqual({ connId: MAIN, method: 'gui.open', params: { hsid: HSID } });
      expect(r.wrapper.at(-1)).toEqual({ t: 'raise', window: 'main', keyboard: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it('a held press expires after the hold limit: a main window that connects later gets nothing', async () => {
    vi.useFakeTimers();
    try {
      const r = rig();
      withSmallShown(r);
      r.router.request(page(PAGE, SMALL_PAGE), { op: 'open-main', hsid: HSID });
      await vi.advanceTimersByTimeAsync(OPEN_MAIN_HOLD_MS + 1);
      r.router.pageAuthed(MAIN, MAIN_PAGE);
      expect(r.notes.some((n) => n.method === 'gui.open')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('only the app-opened small window, on the session it shows, may open the main window', () => {
    const r = rig();
    withSmallShown(r);
    r.router.pageAuthed(MAIN, MAIN_PAGE);
    expect(r.router.request(page(MAIN, MAIN_PAGE), { op: 'open-main', hsid: HSID })).toMatchObject({ ok: false, code: 'FORBIDDEN', why: 'app-window' });
    expect(r.router.request(page(PAGE, SMALL_PAGE), { op: 'open-main', hsid: OTHER_HSID })).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(r.router.request(page('conn:stranger', SMALL_PAGE), { op: 'open-main', hsid: HSID })).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(r.notes.some((n) => n.method === 'gui.open')).toBe(false);
  });

  it('appWindowApproveFor is true only for the app-opened window, while the app allows it now', () => {
    const r = rig();
    withSmallShown(r);
    expect(r.router.appWindowApproveFor(PAGE)).toBe(false);
    r.st.eff = { appWindowApprove: 'on' };
    expect(r.router.appWindowApproveFor(PAGE)).toBe(true);
    expect(r.router.appWindowApproveFor(MAIN)).toBe(false);
    r.st.live = null;
    expect(r.router.appWindowApproveFor(PAGE)).toBe(false);
  });

  it('wrapper lines that are not the closed forms are ignored', () => {
    const r = rig();
    r.router.receive(null);
    r.router.receive({ v: 2, t: 'window', window: 'small', open: true });
    r.router.receive({ v: 1, t: 'window', window: 'small', open: 'yes' });
    r.router.receive({ v: 1, t: 'raised', window: 'small', showId: SHOW_ID, ok: 'true' });
    r.router.receive({ v: 1, t: 'surprise' });
    expect(r.wrapper).toEqual([]);
  });
});

describe('#app-show: ownership, the one-slot reservation and the withdrawn launch', () => {
  it('two apps shown at once: the second is in-use before any wait, and only one window is launched', async () => {
    const r = rig();
    const first = r.router.show(GRANT, HSID);
    const second = r.router.show(GRANT2, OTHER_HSID);
    expect(await second).toEqual({ ok: false, why: 'in-use' });
    await flush();
    expect(r.st.launches).toBe(1);
    expect(r.wrapper.filter((l) => l.t === 'show')).toHaveLength(1);
    expect(r.wrapper[0]).toMatchObject({ t: 'show', hsid: HSID });
    r.router.pageAuthed(PAGE, SMALL_PAGE);
    expect(r.notes.filter((n) => n.method === 'gui.show')).toHaveLength(1);
    expect(r.notes[0]!.params.app).toEqual({ appId: APP, identifier: 'com.example.app' });
    r.router.request(page(PAGE, SMALL_PAGE), { op: 'in-use', hsid: HSID, showId: SHOW_ID });
    expect(await first).toEqual({ ok: false, why: 'in-use' });
  });

  it('a launch that no page used is withdrawn when its show ends', async () => {
    vi.useFakeTimers();
    try {
      const r = rig();
      const p = r.router.show(GRANT, HSID);
      await vi.advanceTimersByTimeAsync(1);
      const token = (r.wrapper[0] as { launchToken: string }).launchToken;
      await vi.advanceTimersByTimeAsync(SHOW_OPEN_WINDOW_MS + 1);
      expect(await p).toEqual({ ok: false, why: 'no-window' });
      expect(r.st.withdrawn).toEqual([token]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('an in-use answer binds nothing: the window is still unbound and shows no session', async () => {
    const r = rig();
    r.router.receive({ v: 1, t: 'window', window: 'small', open: true });
    r.router.pageAuthed(PAGE, SMALL_PAGE);
    const p = r.router.show(GRANT, HSID);
    await flush();
    r.router.request(page(PAGE, SMALL_PAGE), { op: 'in-use', hsid: HSID, showId: SHOW_ID });
    await p;
    expect(r.router.sessionOf(PAGE)).toBeNull();
    r.st.eff = { appWindowApprove: 'on' };
    expect(r.router.appWindowApproveFor(PAGE)).toBe(false);
  });

  it('a shown answer binds the window to that app and session; approval is then read for that app only', async () => {
    const r = rig();
    r.router.receive({ v: 1, t: 'window', window: 'small', open: true });
    r.router.pageAuthed(PAGE, SMALL_PAGE);
    const p = r.router.show(GRANT, HSID);
    await flush();
    r.st.eff = { appWindowApprove: 'on' };
    expect(r.router.appWindowApproveFor(PAGE)).toBe(false); // not bound yet: the line was sent, nothing answered
    r.router.request(page(PAGE, SMALL_PAGE), { op: 'shown', hsid: HSID, showId: SHOW_ID });
    expect(r.router.sessionOf(PAGE)).toBe(HSID);
    expect(r.router.appWindowApproveFor(PAGE)).toBe(true);
    r.st.eff = { appWindowApprove: 'off' };
    expect(r.router.appWindowApproveFor(PAGE)).toBe(false);
    r.router.receive({ v: 1, t: 'raised', window: 'small', showId: SHOW_ID, ok: true });
    expect(await p).toEqual({ ok: true });
  });

  it('a page that closes takes its binding with it: no session, no approval; a resumed page keeps the last session but no app', async () => {
    const r = rig();
    r.router.receive({ v: 1, t: 'window', window: 'small', open: true });
    r.router.pageAuthed(PAGE, SMALL_PAGE);
    const p = r.router.show(GRANT, HSID);
    await flush();
    r.router.request(page(PAGE, SMALL_PAGE), { op: 'shown', hsid: HSID, showId: SHOW_ID });
    r.router.receive({ v: 1, t: 'raised', window: 'small', showId: SHOW_ID, ok: true });
    await p;
    r.st.eff = { appWindowApprove: 'on' };
    r.router.pageClosed(PAGE);
    expect(r.router.sessionOf(PAGE)).toBeNull();
    expect(r.router.appWindowApproveFor(PAGE)).toBe(false);
    // a resume: a new connection with the same window, unbound to any app, showing its last committed session
    r.router.pageAuthed('conn:resumed', SMALL_PAGE);
    expect(r.router.sessionOf('conn:resumed')).toBe(HSID);
    expect(r.router.appWindowApproveFor('conn:resumed')).toBe(false);
    expect(r.router.request({ connId: 'conn:resumed', credential: 'gui', surface: 'browser', openedByApp: true }, { op: 'open-main', hsid: HSID })).toEqual({ ok: true });
  });

  it('closing the small window clears its binding', async () => {
    const r = rig();
    r.router.receive({ v: 1, t: 'window', window: 'small', open: true });
    r.router.pageAuthed(PAGE, SMALL_PAGE);
    const p = r.router.show(GRANT, HSID);
    await flush();
    r.router.request(page(PAGE, SMALL_PAGE), { op: 'shown', hsid: HSID, showId: SHOW_ID });
    r.router.receive({ v: 1, t: 'raised', window: 'small', showId: SHOW_ID, ok: true });
    await p;
    r.router.receive({ v: 1, t: 'window', window: 'small', open: false });
    expect(r.router.sessionOf(PAGE)).toBeNull();
    expect(r.router.request(page(PAGE, SMALL_PAGE), { op: 'open-main', hsid: HSID })).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  });

  it('the landing page is Gnomon\'s main window even without the app-bound token: gui.open lands there', async () => {
    const r = rig();
    r.router.pageAuthed(MAIN, { ownWindow: false, openedByApp: false, known: true, landing: true });
    r.router.receive({ v: 1, t: 'window', window: 'small', open: true });
    r.router.pageAuthed(PAGE, SMALL_PAGE);
    void r.router.show(GRANT, HSID);
    await flush();
    r.router.request(page(PAGE, SMALL_PAGE), { op: 'shown', hsid: HSID, showId: SHOW_ID });
    expect(r.router.request(page(PAGE, SMALL_PAGE), { op: 'open-main', hsid: HSID })).toEqual({ ok: true });
    expect(r.notes.at(-1)).toEqual({ connId: MAIN, method: 'gui.open', params: { hsid: HSID } });
    expect(r.wrapper.at(-1)).toEqual({ t: 'raise', window: 'main', keyboard: true });
  });

  it('a held press that runs out still brings the main window forward when the wrapper has one', async () => {
    vi.useFakeTimers();
    try {
      const r = rig();
      r.router.receive({ v: 1, t: 'window', window: 'small', open: true });
      r.router.pageAuthed(PAGE, SMALL_PAGE);
      const p = r.router.show(GRANT, HSID);
      await vi.advanceTimersByTimeAsync(1);
      r.router.request(page(PAGE, SMALL_PAGE), { op: 'shown', hsid: HSID, showId: SHOW_ID });
      r.router.receive({ v: 1, t: 'raised', window: 'small', showId: SHOW_ID, ok: true });
      await p;
      expect(r.router.request(page(PAGE, SMALL_PAGE), { op: 'open-main', hsid: HSID })).toEqual({ ok: true });
      expect(r.wrapper.filter((l) => l.t === 'raise' && l.window === 'main')).toEqual([]);
      await vi.advanceTimersByTimeAsync(OPEN_MAIN_HOLD_MS + 1);
      expect(r.notes.some((n) => n.method === 'gui.open')).toBe(false);
      expect(r.wrapper.filter((l) => l.t === 'raise' && l.window === 'main')).toEqual([{ t: 'raise', window: 'main', keyboard: true }]);
    } finally {
      vi.useRealTimers();
    }
  });
});

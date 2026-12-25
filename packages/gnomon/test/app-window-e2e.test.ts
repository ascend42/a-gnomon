/**
 * #app-show and #app-window end to end: the real app socket (AppSocket, the real AppClient) with a show router in front of
 * it, a fake wrapper channel and fake pages. Each case names the messages the app, the page and the wrapper receive.
 *
 * The wrapper receives the `show` and `raise` lines (the channel adds v:1); the page receives `gui.show` and `gui.open`.
 * The page answers with request.app.window, and the wrapper answers `raised`. No real window, helper or app is started.
 */
// @gnomon-platform: darwin, linux
import { afterEach, describe, expect, it } from 'vitest';
import { mintId } from '@a-company/gnomon-contracts';
import { AppClient } from '../src/kernel/apps/channel.js';
import { encodeRequest, parseFromGnomon, type AppFromGnomon } from '../src/kernel/apps/protocol.js';
import { ShowRouter, type ShowLaunch, type ShowSettings } from '../src/kernel/apps/show.js';
import type { AppGrant } from '../src/kernel/apps/grants.js';
import { HUMAN, closeHarness, foldGrant, listen, makeAppKey, makeHarness, until, viewRow, Wire, type AppKey, type Harness } from './app-socket-fixtures.js';

const PAGE = 'conn:page-small';
const MAIN = 'conn:page-main';
const LAUNCH: ShowLaunch = { port: 4321, launchToken: 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE', kernelPublicKey: 'KEYKEYKEY', bundleHash: `sha256:${'a'.repeat(64)}` };
const SMALL = { ownWindow: false, openedByApp: true, known: false, landing: false };
const MAIN_PAGE = { ownWindow: true, openedByApp: false, known: true, landing: true };

interface Rig {
  readonly h: Harness;
  readonly router: ShowRouter;
  readonly wrapper: Array<Record<string, unknown>>;
  readonly pages: Array<{ connId: string; method: string; params: Record<string, unknown> }>;
  readonly mainOpen: { v: boolean };
  readonly appId: string;
  readonly key: AppKey;
  detach(): void;
}

async function rig(opts: { scopes?: ('show' | 'view')[] } = {}): Promise<Rig> {
  const h = await makeHarness();
  const key = makeAppKey();
  const appId = mintId('app');
  foldGrant(h, appId, key.pk, { scopes: opts.scopes ?? ['show', 'view'] });
  h.viewRows = [viewRow(1, { typedName: 'Build the thing' })];
  const wrapper: Array<Record<string, unknown>> = [];
  const pages: Array<{ connId: string; method: string; params: Record<string, unknown> }> = [];
  const mainOpen = { v: false };
  const router = new ShowRouter({
    now: () => Date.now(),
    live: (id) => h.grants.get(id, Date.now()),
    effective: (g: AppGrant) => h.settings.effective({ identity: { teamId: g.binding.teamId, identifier: g.binding.identifier }, ceiling: { scopes: g.scopes, names: g.names } }) as unknown as ShowSettings,
    passwordOpen: () => h.passwordOpen,
    visible: (_g, hsid) => h.viewRows.some((r) => r.hsid === hsid),
    notify: (connId, method, params) => {
      pages.push({ connId, method, params });
      return connId !== MAIN || mainOpen.v;
    },
    cardInSession: () => false,
  });
  const detach = router.attach({
    send: (l) => void wrapper.push(l),
    launch: async () => LAUNCH,
    withdraw: () => true,
  });
  h.options.show = (g, hsid) => router.show(g, hsid);
  await listen(h);
  return { h, router, wrapper, pages, mainOpen, appId, key, detach };
}

interface Run {
  readonly wire: Wire;
  readonly client: AppClient;
  step?: ReturnType<AppClient['respond']>;
}

async function connect(r: Rig): Promise<Run> {
  const wire = new Wire(r.h.socketPath);
  await wire.connected();
  const client = new AppClient({ mode: 'auth', appId: r.appId, sign: r.key.sign, expectedPin: r.h.kernel.pin });
  wire.write(encodeRequest(1, 'hello', { ...client.hello() }));
  const run: Run = { wire, client };
  const hello = await read(run);
  if (hello === null || hello.kind !== 'result') throw new Error('no step 2');
  run.step = client.respond(hello.result);
  wire.write(encodeRequest(2, 'auth', { ...run.step } as Record<string, unknown>));
  const authed = await read(run);
  if (authed === null || authed.kind !== 'result') throw new Error('not authed');
  return run;
}

async function read(run: Run, ms = 3_000): Promise<AppFromGnomon | null> {
  const line = await run.wire.next(ms);
  if (line === null) return null;
  if (line.startsWith('{')) return parseFromGnomon(line);
  return parseFromGnomon(run.client.channel!.open(line));
}

function sealed(run: Run, id: number, method: string, params: Record<string, unknown> = {}): void {
  run.wire.write(run.client.channel!.seal(encodeRequest(id, method, params)));
}

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 30));

describe('#app-show end to end: the app, the page and the wrapper', () => {
  let r: Rig | undefined;
  afterEach(async () => {
    if (r) {
      r.detach();
      await closeHarness(r.h);
    }
    r = undefined;
  });

  it('a show to a closed small window: the wrapper gets the launch, the page gets gui.show, shown raises, raised ok answers the app shown and records app.shown', async () => {
    r = await rig();
    const run = await connect(r);
    sealed(run, 3, 'view');
    const snap = await read(run);
    const alias = (snap as unknown as { result: { sessions: Array<{ alias: string }> } }).result.sessions[0]!.alias;
    sealed(run, 4, 'show', { alias });
    await until(() => r!.wrapper.length === 1);
    expect(r.wrapper).toEqual([expect.objectContaining({ t: 'show', window: 'small', keyboard: false, port: 4321, launchToken: LAUNCH.launchToken })]);
    r.router.pageAuthed(PAGE, SMALL);
    await flush();
    expect(r.pages).toHaveLength(1);
    expect(r.pages[0]).toMatchObject({ connId: PAGE, method: 'gui.show', params: { window: 'small', hsid: r.h.viewRows[0]!.hsid } });
    const showId = r.pages[0]!.params.showId as string;
    expect(r.router.request({ connId: PAGE, credential: 'gui', surface: 'browser', openedByApp: true }, { op: 'shown', hsid: r.h.viewRows[0]!.hsid, showId })).toEqual({ ok: true });
    await until(() => r!.wrapper.length === 2);
    expect(r.wrapper[1]).toEqual({ t: 'raise', window: 'small', keyboard: false, showId });
    r.router.receive({ v: 1, t: 'raised', window: 'small', showId, ok: true });
    expect(await read(run)).toMatchObject({ kind: 'result', id: 4, result: { shown: true } });
    expect(r.h.events).toContainEqual({ kind: 'app.shown', payload: { appId: r.appId, hsid: r.h.viewRows[0]!.hsid } });
  });

  it('an open small window in use: the page answers in-use, nothing is raised, and the app is told in-use', async () => {
    r = await rig();
    r.router.receive({ v: 1, t: 'window', window: 'small', open: true });
    const run = await connect(r);
    r.router.pageAuthed(PAGE, SMALL);
    sealed(run, 3, 'view');
    const alias = (await read(run) as unknown as { result: { sessions: Array<{ alias: string }> } }).result.sessions[0]!.alias;
    sealed(run, 4, 'show', { alias });
    await until(() => r!.pages.length === 1);
    expect(r.wrapper).toEqual([{ t: 'show', window: 'small', showId: r.pages[0]!.params.showId, hsid: r.h.viewRows[0]!.hsid, keyboard: false }]);
    expect(r.pages[0]!.method).toBe('gui.show');
    const showId = r.pages[0]!.params.showId as string;
    r.router.request({ connId: PAGE, credential: 'gui', surface: 'browser', openedByApp: true }, { op: 'in-use', hsid: r.h.viewRows[0]!.hsid, showId });
    expect(await read(run)).toMatchObject({ kind: 'error', id: 4, error: { code: 'UNAVAILABLE', reason: 'in-use' } });
    expect(r.wrapper).toHaveLength(1);
    expect(r.h.events.some((e) => e.kind === 'app.shown')).toBe(false);
  });

  it('a password prompt opened during the show: the window is not raised and the app is told password-open', async () => {
    r = await rig();
    r.router.receive({ v: 1, t: 'window', window: 'small', open: true });
    const run = await connect(r);
    r.router.pageAuthed(PAGE, SMALL);
    sealed(run, 3, 'view');
    const alias = (await read(run) as unknown as { result: { sessions: Array<{ alias: string }> } }).result.sessions[0]!.alias;
    sealed(run, 4, 'show', { alias });
    await until(() => r!.pages.length === 1);
    r.h.passwordOpen = true;
    const showId = r.pages[0]!.params.showId as string;
    r.router.request({ connId: PAGE, credential: 'gui', surface: 'browser', openedByApp: true }, { op: 'shown', hsid: r.h.viewRows[0]!.hsid, showId });
    expect(await read(run)).toMatchObject({ kind: 'error', id: 4, error: { code: 'UNAVAILABLE', reason: 'password-open' } });
    expect(r.wrapper.some((l) => l.t === 'raise')).toBe(false);
  });

  it('a revoke during the show: the window is not raised, the connection ends, and no app.shown is written', async () => {
    r = await rig();
    r.router.receive({ v: 1, t: 'window', window: 'small', open: true });
    const run = await connect(r);
    r.router.pageAuthed(PAGE, SMALL);
    sealed(run, 3, 'view');
    const alias = (await read(run) as unknown as { result: { sessions: Array<{ alias: string }> } }).result.sessions[0]!.alias;
    sealed(run, 4, 'show', { alias });
    await until(() => r!.pages.length === 1);
    await r.h.grants.revoke(r.appId, { reason: 'human', by: HUMAN });
    const showId = r.pages[0]!.params.showId as string;
    r.router.request({ connId: PAGE, credential: 'gui', surface: 'browser', openedByApp: true }, { op: 'shown', hsid: r.h.viewRows[0]!.hsid, showId });
    await flush();
    expect(r.wrapper.some((l) => l.t === 'raise')).toBe(false);
    expect(r.h.events.some((e) => e.kind === 'app.shown')).toBe(false);
  });

  it('the wrapper gone during the show: the app is told no-window', async () => {
    r = await rig();
    r.router.receive({ v: 1, t: 'window', window: 'small', open: true });
    const run = await connect(r);
    r.router.pageAuthed(PAGE, SMALL);
    sealed(run, 3, 'view');
    const alias = (await read(run) as unknown as { result: { sessions: Array<{ alias: string }> } }).result.sessions[0]!.alias;
    sealed(run, 4, 'show', { alias });
    await until(() => r!.pages.length === 1);
    r.detach();
    expect(await read(run)).toMatchObject({ kind: 'error', id: 4, error: { code: 'UNAVAILABLE', reason: 'no-window' } });
  });
});

/** The small window shows the session: its show is accepted (the window is open, so the page is told gui.show). */
function startSmallShow(r: Rig): void {
  r.router.receive({ v: 1, t: 'window', window: 'small', open: true });
  // the window is open with its page connected: the show goes to that page, with no launch
  r.router.pageAuthed(PAGE, SMALL);
  void r.router.show(r.h.grants.get(r.appId, Date.now())!, r.h.viewRows[0]!.hsid);
  // the page answers shown: the window is bound to this app and session from that answer
  const showId = r.wrapper.at(-1)!.showId as string;
  r.router.request({ connId: PAGE, credential: 'gui', surface: 'browser', openedByApp: true }, { op: 'shown', hsid: r.h.viewRows[0]!.hsid, showId });
}

describe('#app-window end to end: Open in Gnomon', () => {
  let r: Rig | undefined;
  afterEach(async () => {
    if (r) {
      r.detach();
      await closeHarness(r.h);
    }
    r = undefined;
  });

  it('with the main window connected: gui.open goes to it, then the raise for main with the keyboard', async () => {
    r = await rig();
    r.router.pageAuthed(PAGE, SMALL);
    startSmallShow(r);
    r.mainOpen.v = true;
    r.router.pageAuthed(MAIN, MAIN_PAGE);
    expect(r.router.request({ connId: PAGE, credential: 'gui', surface: 'browser', openedByApp: true }, { op: 'open-main', hsid: r.h.viewRows[0]!.hsid })).toEqual({ ok: true });
    expect(r.pages.at(-1)).toEqual({ connId: MAIN, method: 'gui.open', params: { hsid: r.h.viewRows[0]!.hsid } });
    expect(r.wrapper.at(-1)).toEqual({ t: 'raise', window: 'main', keyboard: true });
  });

  it('with no main window: the press is held, and the main window gets gui.open when it connects', async () => {
    r = await rig();
    r.router.pageAuthed(PAGE, SMALL);
    startSmallShow(r);
    expect(r.router.request({ connId: PAGE, credential: 'gui', surface: 'browser', openedByApp: true }, { op: 'open-main', hsid: r.h.viewRows[0]!.hsid })).toEqual({ ok: true });
    expect(r.pages.filter((p) => p.method === 'gui.open')).toEqual([]);
    expect(r.wrapper.some((l) => l.t === 'raise' && l.window === 'main')).toBe(false);
    r.mainOpen.v = true;
    r.router.pageAuthed(MAIN, MAIN_PAGE);
    expect(r.pages.filter((p) => p.method === 'gui.open')).toEqual([{ connId: MAIN, method: 'gui.open', params: { hsid: r.h.viewRows[0]!.hsid } }]);
    expect(r.wrapper.filter((l) => l.t === 'raise' && l.window === 'main')).toEqual([{ t: 'raise', window: 'main', keyboard: true }]);
  });

  it('a page the person opened may not open the main window through this route', async () => {
    r = await rig();
    startSmallShow(r);
    r.router.pageAuthed(PAGE, { ownWindow: false, openedByApp: false });
    expect(r.router.request({ connId: PAGE, credential: 'gui', surface: 'browser', openedByApp: false }, { op: 'open-main', hsid: r.h.viewRows[0]!.hsid })).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(r.pages.filter((p) => p.method === 'gui.open')).toEqual([]);
  });
});


// @gnomon-platform: darwin
/**
 * The app kit against the REAL daemon. The app is the built entry of packages/gnomon-app (what an installed app loads):
 * GnomonApp.pair, GnomonApp.signIn, the list, the shows, keepSignedIn. Real: the daemon, its log, its app socket, the
 * encrypted handshake, pairing, the list, shows, pause, revoke and restart. Fake: the check child. The kit's connections
 * are answered by FakeCheck, which says "ok" at once (the daemon's appStartCheck test seam). So this file does NOT show
 * that a real signed app is recognised, that the real check fits inside the sign-in time, that the socket survives being
 * handed to the real check helper, or the identity refusals (identity-changed, a changed program, development-off, the
 * retry during an app update). Those need a manual run with a signed app and the real helper before the kit is relied on.
 * The signed helper, the claude binary and the wrapper's end of its channel are fake too (test/app-daemon-fixtures.ts).
 *
 * The rig gives its own connections their identity from a queue; the kit's connections are not the rig's, so their identity
 * comes from `kit.peer` through a wrapper around the rig's start seam. The rig is not edited.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppPeer } from '../src/kernel/identity/app-identity.js';
import { darwinFloor } from '../src/kernel/sandbox/session.js';
import { App, DaemonRig, eventually, type Json } from './app-daemon-fixtures.js';
import { GnomonApp, keepSignedIn, type GnomonAppEnd } from '../../gnomon-app/dist/index.js';

/** The identity the check child reports for the kit's connections: set by each test to its app's peer. */
const kit = vi.hoisted(() => ({ peer: undefined as AppPeer | undefined }));

vi.mock('../src/kernel/testing.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/kernel/testing.js')>();
  const fixtures = await import('./app-socket-fixtures.js');
  return {
    ...real,
    startDaemonForTest: (opts: Parameters<typeof real.startDaemonForTest>[0], seams: Parameters<typeof real.startDaemonForTest>[1]) =>
      real.startDaemonForTest(opts, {
        ...seams,
        appStartCheck: async (socket, signal) => {
          const peer = kit.peer;
          if (peer === undefined) return seams.appStartCheck ? seams.appStartCheck(socket, signal) : { ok: false };
          return { ok: true, check: new fixtures.FakeCheck(socket, { ok: true, peer }, { ok: true, pid: peer.pid, pidVersion: peer.pidVersion }) };
        },
      }),
  };
});

const SANDBOX_OK = darwinFloor().ok;
let r: DaemonRig;
afterEach(async () => {
  kit.peer = undefined;
  await r?.cleanup();
});

/** The settings scope of one app, as the person's own page names it. */
const APP_OF = (app: App): Json => ({ kind: 'app', teamId: app.peer.teamId, identifier: app.peer.identifier });

/** The aliases the app holds, sorted: what the list comparison is made on. */
const held = (list: Array<{ alias: string }>): string[] => list.map((s) => s.alias).sort();

/** Waits until the kit's list is exactly the list request.app.view gives for the app: the same sessions, the same states. */
async function listEqualsView(app: GnomonApp, a: App): Promise<void> {
  await eventually('the list equals request.app.view', async () => {
    const view = await r.view(a);
    const want = view.view.sessions.map((s) => `${s.alias}/${s.state}`).sort();
    const got = app.sessions().map((s) => `${s.alias}/${s.state}`).sort();
    return JSON.stringify(got) === JSON.stringify(want) ? true : undefined;
  }, 15_000);
}

/** Pairs an app through the kit: the window opens, the kit shows its code, the person accepts. Stores id and pin on the App. */
async function pairWithKit(app: App, page: Awaited<ReturnType<DaemonRig['mainWindow']>>): Promise<void> {
  const opened = await page.request('request.app.pair', { op: 'open', show: true });
  expect(opened.ok).toBe(true);
  kit.peer = app.peer;
  const codes: string[] = [];
  const pending = GnomonApp.pair({ socketPath: r.appSocket, publicKey: app.key.pk, sign: app.key.sign, onCode: (c) => codes.push(c) });
  const card = await eventually('the pairing card for the code the kit shows', () => (codes[0] === undefined ? undefined : r.pairCards().find((x) => x.detail.code === codes[0])), 15_000);
  // the card shows the code the app shows
  expect(card.detail.code).toBe(codes[0]);
  const ok = await page.call('approve', { cardId: card.cardId, decision: 'accept' });
  expect(ok.ok).toBe(true);
  const paired = await pending;
  expect(paired.appId).toMatch(/^app:/);
  expect(paired.pin).toMatch(/^cert:sha256:[0-9a-f]{64}$/);
  app.appId = paired.appId;
  app.pin = paired.pin;
}

/** A show the kit asked, answered by the page of its small window (the wrapper's show line leads to it). */
/** `from`: the index of r.lines taken BEFORE the show was asked, so its own show line is the one found. */
async function answerKitShow(shown: Promise<unknown>, answer: 'shown' | 'in-use', from: number): Promise<void> {
  const line = await Promise.race([
    eventually('the show line of the kit\'s show', () => r.lines.slice(from).find((x) => x.t === 'show'), 15_000),
    shown.then((x) => Promise.reject(new Error(`the show ended first: ${JSON.stringify(x)}`))),
  ]);
  const page = await r.smallWindow(line);
  await r.answerShow(page, answer);
}

describe.skipIf(!SANDBOX_OK)('the app kit on the real daemon', () => {
  it('pairs: the code the kit shows is the code of the card; the person accepts; the kit gets the id and the pin', async () => {
    r = await DaemonRig.create();
    const main = await r.mainWindow();
    const app = new App('com.example.kit');
    await pairWithKit(app, main);
    expect(app.appId).toBeTruthy();
  });

  it('signs in: the list the kit holds equals request.app.view, with sessions that are open', async () => {
    r = await DaemonRig.create();
    const main = await r.mainWindow();
    const app = new App('com.example.kit');
    await pairWithKit(app, main);
    const hsidA = await r.openSession(main, r.repo('alpha', 'main'));
    const hsidB = await r.openSession(main, r.repo('beta', 'feature'));
    expect(hsidA).not.toBe(hsidB);
    kit.peer = app.peer;
    const signed = await GnomonApp.signIn({ socketPath: r.appSocket, appId: app.appId, pin: app.pin, sign: app.key.sign });
    await listEqualsView(signed, app);
    expect(held(signed.sessions())).toHaveLength(2);
    expect(signed.grant.appId).toBe(app.appId);
    signed.close();
  });

  it('a session starts, changes and ends, and the kit\'s list follows request.app.view at each step', async () => {
    r = await DaemonRig.create();
    const main = await r.mainWindow();
    const app = new App('com.example.kit');
    await pairWithKit(app, main);
    kit.peer = app.peer;
    const signed = await GnomonApp.signIn({ socketPath: r.appSocket, appId: app.appId, pin: app.pin, sign: app.key.sign });
    await listEqualsView(signed, app);
    const hsid = await r.openSession(main, r.repo('gamma', 'main'));
    await listEqualsView(signed, app);
    // a turn that works until its file is written: the session is working, then idle
    r.claudeWorks('turn-one');
    expect((await r.send(main, hsid, 'work')).ok).toBe(true);
    await eventually('the session working in the kit\'s list', () => signed.sessions().some((s) => s.state === 'working') || undefined, 15_000);
    await listEqualsView(signed, app);
    r.finish('turn-one');
    await listEqualsView(signed, app);
    // the session ends: it leaves the list, or shows as ended, the same way for the kit and for request.app.view
    expect((await main.call('session.stop', { hsid })).error).toBeNull();
    await listEqualsView(signed, app);
    signed.close();
  });

  it('many changes at once: ten sessions opened together reach the kit\'s list, in the same state request.app.view gives', async () => {
    r = await DaemonRig.create();
    const main = await r.mainWindow();
    const app = new App('com.example.kit');
    await pairWithKit(app, main);
    kit.peer = app.peer;
    const signed = await GnomonApp.signIn({ socketPath: r.appSocket, appId: app.appId, pin: app.pin, sign: app.key.sign });
    const opened = await Promise.all(Array.from({ length: 10 }, (_, i) => r.openSession(main, r.repo(`burst-${i}`, 'main'))));
    expect(new Set(opened).size).toBe(10);
    await listEqualsView(signed, app);
    expect(signed.sessions()).toHaveLength(10);
    signed.close();
  });

  it('a show is answered shown; a second show while one waits is in-use at once, and the first is still answered', async () => {
    r = await DaemonRig.create();
    const main = await r.mainWindow();
    const app = new App('com.example.kit');
    await pairWithKit(app, main);
    await r.openSession(main, r.repo('delta', 'main'));
    kit.peer = app.peer;
    const signed = await GnomonApp.signIn({ socketPath: r.appSocket, appId: app.appId, pin: app.pin, sign: app.key.sign });
    await listEqualsView(signed, app);
    const alias = signed.sessions()[0]!.alias;
    const before = r.lines.length;
    const first = signed.show(alias);
    expect(await signed.show(alias)).toEqual({ error: { code: 'UNAVAILABLE', reason: 'in-use', next: 'retry' } });
    await answerKitShow(first, 'shown', before);
    expect(await first).toEqual({ shown: true });
    signed.close();
  });

  it('an aborted show: the link stays open, a late answer is dropped, and the next show is answered', async () => {
    r = await DaemonRig.create();
    const main = await r.mainWindow();
    const app = new App('com.example.kit');
    await pairWithKit(app, main);
    await r.openSession(main, r.repo('zeta', 'main'));
    kit.peer = app.peer;
    const signed = await GnomonApp.signIn({ socketPath: r.appSocket, appId: app.appId, pin: app.pin, sign: app.key.sign });
    await listEqualsView(signed, app);
    const ends: GnomonAppEnd[] = [];
    signed.onEnd((e) => ends.push(e));
    const alias = signed.sessions()[0]!.alias;
    const ac = new AbortController();
    // the index first: the show line this show makes must come after it
    const from = r.lines.length;
    const first = signed.show(alias, { signal: ac.signal }).then(
      () => 'answered',
      (e: unknown) => (e as { reason: string }).reason,
    );
    // the page of the window opens, but the app has gone: the caller aborts before the answer
    await eventually('the show line of the aborted show', () => r.lines.slice(from).find((x) => x.t === 'show'), 15_000);
    ac.abort();
    expect(await first).toBe('cancelled');
    expect(ends).toEqual([]);
    // the late answer: the page answers the show the daemon still holds; the kit drops it
    const late = await r.smallWindow(r.lines.slice(from).find((x) => x.t === 'show')!);
    await r.answerShow(late, 'shown');
    // the slot is free: the next show gets its own window and its own answer
    // the window is still open and bound to the app: this show needs no launch; its page is the one that answered
    const notesBefore = late.notes.length;
    const next = signed.show(alias);
    await r.answerShow(late, 'shown', notesBefore);
    expect(await next).toEqual({ shown: true });
    expect(ends).toEqual([]);
    signed.close();
  });

  it('a plain not-paired (an id the daemon has no record of) ends sign-in unauthenticated, and the stored key is left alone', async () => {
    r = await DaemonRig.create();
    // the app socket exists while something is paired: pair one app first, so the stranger reaches the handshake
    const main = await r.mainWindow();
    const paired = new App('com.example.kit');
    await pairWithKit(paired, main);
    const stranger = new App('com.example.stranger');
    // a stranger has no grant, but it can present the Gnomon's own pin: the handshake checks that first
    stranger.appId = 'app:01HZZZZZZZZZZZZZZZZZZZZZZZ';
    stranger.pin = paired.pin;
    kit.peer = stranger.peer;
    const key = stranger.key.pk;
    const err = (await GnomonApp.signIn({ socketPath: r.appSocket, appId: stranger.appId, pin: stranger.pin, sign: stranger.key.sign }).catch((e: unknown) => e)) as { end?: unknown; reason: string };
    expect(err.reason).toBe('not-paired');
    expect(err.end).toMatchObject({ kind: 'error', authenticated: false, error: { reason: 'not-paired', next: 'pair' } });
    expect(stranger.key.pk).toBe(key);
  });

  it('an encrypted not-paired (the app was paired, and its grant was disconnected): sign-in ends not-paired', async () => {
    r = await DaemonRig.create();
    const main = await r.mainWindow();
    const app = new App('com.example.kit');
    await pairWithKit(app, main);
    expect((await main.request('request.app.revoke', { appId: app.appId })).error).toBeNull();
    kit.peer = app.peer;
    const err = (await GnomonApp.signIn({ socketPath: r.appSocket, appId: app.appId, pin: app.pin, sign: app.key.sign }).catch((e: unknown) => e)) as { end?: unknown };
    expect(err.end).toEqual({ kind: 'not-paired' });
  });

  it('a show the person has switched off is answered not-allowed, and the link stays open', async () => {
    r = await DaemonRig.create();
    const main = await r.mainWindow();
    const app = new App('com.example.kit');
    await pairWithKit(app, main);
    await r.openSession(main, r.repo('epsilon', 'main'));
    kit.peer = app.peer;
    const signed = await GnomonApp.signIn({ socketPath: r.appSocket, appId: app.appId, pin: app.pin, sign: app.key.sign });
    await listEqualsView(signed, app);
    expect((await r.settings(main, APP_OF(app), { appShow: 'off' })).error).toBeNull();
    const ends: GnomonAppEnd[] = [];
    signed.onEnd((e) => ends.push(e));
    const out = await signed.show(signed.sessions()[0]!.alias);
    expect(out).toMatchObject({ error: { reason: 'not-allowed', next: 'none' } });
    expect(ends).toEqual([]);
    signed.close();
  });

  it('paused and resumed through keepSignedIn: turned off gives bye paused and a minute; turned on connects the same app again', async () => {
    r = await DaemonRig.create();
    const main = await r.mainWindow();
    const app = new App('com.example.kit');
    await pairWithKit(app, main);
    kit.peer = app.peer;
    const signedIn: GnomonApp[] = [];
    const retries: Array<{ ms: number; end: GnomonAppEnd }> = [];
    const ac = new AbortController();
    const first = keepSignedIn({
      socketPath: r.appSocket,
      appId: app.appId,
      pin: app.pin,
      sign: app.key.sign,
      signal: ac.signal,
      onSignedIn: (a) => void signedIn.push(a),
      onRetry: (ms, end) => {
        retries.push({ ms, end });
        ac.abort();
      },
    });
    await eventually('signed in', () => signedIn.length === 1 || undefined, 15_000);
    await listEqualsView(signedIn[0]!, app);
    expect((await r.settings(main, APP_OF(app), { connect: 'off' })).error).toBeNull();
    expect(await first).toEqual({ kind: 'cancelled' });
    expect(retries).toEqual([{ ms: 60_000, end: { kind: 'bye', why: 'paused' } }]);

    // the person turns it on again: the same app and pin connect, and keepSignedIn hands the new connection over
    expect((await r.settings(main, APP_OF(app), { connect: 'on' })).error).toBeNull();
    const again = new AbortController();
    const resumed: GnomonApp[] = [];
    const second = keepSignedIn({
      socketPath: r.appSocket,
      appId: app.appId,
      pin: app.pin,
      sign: app.key.sign,
      signal: again.signal,
      onSignedIn: (a) => {
        resumed.push(a);
        again.abort();
      },
    });
    expect(await second).toEqual({ kind: 'cancelled' });
    expect(resumed).toHaveLength(1);
    await listEqualsView(resumed[0]!, app);
    resumed[0]!.close();
  });

  it('a disconnect by the person stops keepSignedIn at once with revoked, and it never retries', async () => {
    r = await DaemonRig.create();
    const main = await r.mainWindow();
    const app = new App('com.example.kit');
    await pairWithKit(app, main);
    kit.peer = app.peer;
    const signedIn: GnomonApp[] = [];
    const retries: number[] = [];
    const run = keepSignedIn({
      socketPath: r.appSocket,
      appId: app.appId,
      pin: app.pin,
      sign: app.key.sign,
      onSignedIn: (a) => void signedIn.push(a),
      onRetry: (ms) => void retries.push(ms),
    });
    await eventually('signed in', () => signedIn.length === 1 || undefined, 15_000);
    expect((await main.request('request.app.revoke', { appId: app.appId })).error).toBeNull();
    expect(await run).toEqual({ kind: 'bye', why: 'revoked' });
    expect(retries).toEqual([]);
  });

  it('a kernel restart: keepSignedIn reconnects on the ladder, with the same pin', async () => {
    r = await DaemonRig.create();
    const main = await r.mainWindow();
    const app = new App('com.example.kit');
    await pairWithKit(app, main);
    kit.peer = app.peer;
    const signedIn: GnomonApp[] = [];
    const retries: Array<{ ms: number; end: GnomonAppEnd }> = [];
    const ac = new AbortController();
    const run = keepSignedIn({
      socketPath: r.appSocket,
      appId: app.appId,
      pin: app.pin,
      sign: app.key.sign,
      signal: ac.signal,
      onSignedIn: (a) => void signedIn.push(a),
      onRetry: (ms, end) => void retries.push({ ms, end }),
    });
    await eventually('signed in', () => signedIn.length === 1 || undefined, 15_000);
    await r.restart();
    await eventually('signed in again after the restart', () => signedIn.length === 2 || undefined, 30_000);
    // the kernel said it was restarting (or stopping): one wait on the ladder, and the same app id and pin
    expect(retries).toHaveLength(1);
    expect(retries[0]!.ms).toBe(1000);
    expect(retries[0]!.end).toMatchObject({ kind: 'bye' });
    ac.abort();
    expect(await run).toEqual({ kind: 'cancelled' });
    expect(app.pin).toMatch(/^cert:sha256:/);
    signedIn[1]!.close();
  }, 90_000);

  it('cancel: aborting keepSignedIn ends the connection, and the daemon lists the app as not connected', async () => {
    r = await DaemonRig.create();
    const main = await r.mainWindow();
    const app = new App('com.example.kit');
    await pairWithKit(app, main);
    kit.peer = app.peer;
    const signedIn: GnomonApp[] = [];
    const ac = new AbortController();
    const run = keepSignedIn({ socketPath: r.appSocket, appId: app.appId, pin: app.pin, sign: app.key.sign, signal: ac.signal, onSignedIn: (a) => void signedIn.push(a) });
    await eventually('signed in', () => signedIn.length === 1 || undefined, 15_000);
    expect((await main.apps()).apps).toMatchObject([{ appId: app.appId, connected: true }]);
    ac.abort();
    expect(await run).toEqual({ kind: 'cancelled' });
    await eventually('the daemon lists the app as not connected', async () => {
      const apps = (await main.apps()).apps as Array<{ connected: boolean }>;
      return apps.every((x) => !x.connected) ? true : undefined;
    }, 15_000);
  });
});

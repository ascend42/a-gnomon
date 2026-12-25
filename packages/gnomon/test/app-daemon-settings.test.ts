// @gnomon-platform: darwin
/**
 * The app link on the real daemon, part 2: the settings (request.app.settings) from the person's pages: who may narrow
 * and who may widen, pausing connections, and two changes at once. See test/app-daemon-fixtures.ts for what is real.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { darwinFloor } from '../src/kernel/sandbox/session.js';
import { DaemonRig, eventually, type Json } from './app-daemon-fixtures.js';

const SANDBOX_OK = darwinFloor().ok;
const ALL = { kind: 'all' };
let r: DaemonRig;
afterEach(async () => {
  await r?.cleanup();
});

describe.skipIf(!SANDBOX_OK)('app link on the real daemon: settings', () => {
  it('any page of the person narrows; only the app-bound page widens; no password is asked', async () => {
    r = await DaemonRig.create();
    const main = await r.mainWindow();
    const browser = await r.browserPage();
    const { app, conn } = await r.pairedApp(main, 'com.example.one');
    const APP = { kind: 'app', teamId: app.peer.teamId, identifier: app.peer.identifier };
    await r.openSession(main, r.repo('alpha'));
    await eventually('the project name', () => conn.list()[0]?.project.label === 'alpha');
    const asked = r.promptsAsked;

    // narrowing: the browser page, for all apps, and the CLI's device connection, for this app
    expect((await r.settings(browser, ALL, { names: ['branch', 'title'] })).error).toBeNull();
    await eventually('no project name', () => conn.list().length === 1 && !('label' in conn.list()[0]!.project));
    await r.kernel!.client.call('log.append', { kind: 'request.app.settings', payload: { scope: APP, base: 0, set: { names: ['title'] } } });
    await eventually('no branch', () => conn.list().length === 1 && !('branch' in conn.list()[0]!));

    // widening: refused from both, for every kind of scope, and nothing is written
    const rows = r.rows('app.settings').length;
    for (const [scope, set] of [
      [ALL, { names: null }],
      [ALL, { loopSessions: 'on' }],
      [ALL, { devBuilds: 'on' }],
      [APP, { names: ['branch', 'title'] }],
      [{ kind: 'repo', repoKey: `sha256:${'a'.repeat(64)}` }, { loopSessions: 'on' }],
    ] as Array<[Json, Json]>) {
      expect(await r.settings(browser, scope, set), JSON.stringify(set)).toMatchObject({ ok: false, code: 'FORBIDDEN', reason: 'app-window' });
      await expect(r.kernel!.client.call('log.append', { kind: 'request.app.settings', payload: { scope, base: await r.baseOf(main, scope), set } })).rejects.toThrow('app-window');
    }
    expect(r.rows('app.settings')).toHaveLength(rows);

    // the app-bound page widens, and the app gets the names back
    expect((await r.settings(main, APP, { names: null })).error).toBeNull();
    expect((await r.settings(main, ALL, { names: null })).error).toBeNull();
    await eventually('the names again', () => conn.list()[0]?.project.label === 'alpha' && conn.list()[0]?.branch === 'main');
    expect(r.promptsAsked).toBe(asked);
    expect(conn.gaps).toBe(0);
  });

  it('pausing: a connected app is told paused and dropped, and refused as paused until the person resumes; its pairing stands', async () => {
    r = await DaemonRig.create();
    const main = await r.mainWindow();
    const browser = await r.browserPage();
    const { app, conn } = await r.pairedApp(main, 'com.example.one');
    expect((await r.settings(browser, ALL, { connect: 'off' })).error).toBeNull();
    expect(await eventually('bye', () => conn.note('bye'))).toEqual({ why: 'paused' });
    await eventually('the end of the connection', () => conn.ended);
    expect((await main.apps()).apps).toMatchObject([{ appId: app.appId, connected: false, revokePending: false }]);
    expect(await r.refusedConnect(app)).toBe('bye paused');

    expect(await r.settings(browser, ALL, { connect: 'on' })).toMatchObject({ ok: false, reason: 'app-window' });
    expect(await r.refusedConnect(app)).toBe('bye paused');
    expect((await r.settings(main, ALL, { connect: 'on' })).error).toBeNull();
    const again = await r.connect(app);
    expect(await again.readView()).toMatchObject({ sessions: [] });
    expect(r.rows('app.revoked')).toEqual([]);
  });

  it('pausing one app leaves the other connected', async () => {
    r = await DaemonRig.create();
    const main = await r.mainWindow();
    const one = await r.pairedApp(main, 'com.example.one');
    const two = await r.pairedApp(main, 'com.example.two');
    expect((await r.settings(main, { kind: 'app', teamId: one.app.peer.teamId, identifier: 'com.example.one' }, { connect: 'off' })).error).toBeNull();
    expect(await eventually('bye', () => one.conn.note('bye'))).toEqual({ why: 'paused' });
    await r.openSession(main, r.repo('alpha'));
    await eventually('the other app goes on', () => two.conn.list().length === 1);
    expect(two.conn.notes.some((n) => n.method === 'bye')).toBe(false);
  });

  it('two changes at once on the same base: one is written, the other is refused stale-base and changes nothing', async () => {
    r = await DaemonRig.create();
    const main = await r.mainWindow();
    const browser = await r.browserPage();
    const change = (set: Json): Json => ({ scope: ALL, base: 0, set });
    const [a, b] = await Promise.all([main.request('request.app.settings', change({ names: [] })), browser.request('request.app.settings', change({ sessionsMax: 16 }))]);
    const [won, lost] = a.ok ? [a, b] : [b, a];
    expect(won.ok).toBe(true);
    expect(lost).toMatchObject({ ok: false, code: 'BAD_REQUEST', reason: 'stale-base' });
    const rows = r.rows('app.settings');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.payload).toMatchObject({ scope: ALL, rev: 1, values: a.ok ? { names: [] } : { sessionsMax: 16 } });
    // the one that lost reads the rev again and lands on top: both values stand
    expect((await r.settings(a.ok ? browser : main, ALL, a.ok ? { sessionsMax: 16 } : { names: [] })).error).toBeNull();
    expect(r.rows('app.settings').at(-1)!.payload).toMatchObject({ rev: 2, values: { names: [], sessionsMax: 16 } });
    expect((await main.apps()).settings).toMatchObject([{ scope: ALL, rev: 2, values: { names: [], sessionsMax: 16 } }]);
  });

  it('the settings are kept over a restart', async () => {
    r = await DaemonRig.create();
    let main = await r.mainWindow();
    const { app } = await r.pairedApp(main, 'com.example.one');
    expect((await r.settings(main, ALL, { connect: 'off' })).error).toBeNull();
    await r.restart();
    main = await r.mainWindow();
    expect((await main.apps()).settings).toEqual([{ scope: ALL, rev: 1, values: { connect: 'off' } }]);
    expect(await r.refusedConnect(app)).toBe('bye paused');
  });
});

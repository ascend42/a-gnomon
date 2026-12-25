// @gnomon-platform: darwin
/**
 * The app link on the real daemon, part 1: pairing, the app's live view of real sessions, and what the person reads about
 * it (request.app.view). See test/app-daemon-fixtures.ts for what is real and what is fake.
 */
import * as fs from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { darwinFloor } from '../src/kernel/sandbox/session.js';
import { App, DaemonRig, eventually, gate, type AppConn } from './app-daemon-fixtures.js';

const SANDBOX_OK = darwinFloor().ok;
let r: DaemonRig;
afterEach(async () => {
  await r?.cleanup();
});

/** The app holds exactly what request.app.view says it is sent, in the same order, and nothing is missing in between. */
async function expectSameView(conn: AppConn): Promise<void> {
  let last: unknown;
  for (let i = 0; i < 400; i++) {
    const a = await r.view(conn.app);
    const held = new Map(conn.view?.sessions ?? []);
    const same = conn.view !== null && conn.view.truncated === a.view.truncated && held.size === a.view.sessions.length && a.view.sessions.every((s) => JSON.stringify(sorted(s)) === JSON.stringify(sorted(held.get(s.alias) ?? {})));
    if (same) return;
    last = { sent: a.view.sessions, held: [...held.values()] };
    await new Promise((x) => setTimeout(x, 10));
  }
  throw new Error(`the app's view and request.app.view differ: ${JSON.stringify(last)}`);
}
const sorted = (o: object): unknown => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));

describe.skipIf(!SANDBOX_OK)('app link on the real daemon: pairing', () => {
  it('nothing is paired: status says so and there is no app socket; only the app-bound page may open pairing', async () => {
    r = await DaemonRig.create();
    const main = await r.mainWindow();
    const browser = await r.browserPage();
    expect(await main.apps()).toEqual({ available: { available: true }, pairing: null, apps: [], settings: [] });
    expect(fs.existsSync(r.appSocket)).toBe(false);

    expect(await browser.request('request.app.pair', { op: 'open' })).toMatchObject({ ok: false, code: 'FORBIDDEN', reason: 'app-window' });
    await expect(r.kernel!.client.call('log.append', { kind: 'request.app.pair', payload: { op: 'open' } })).rejects.toThrow('app-window');
    expect(fs.existsSync(r.appSocket)).toBe(false);

    expect((await main.request('request.app.pair', { op: 'open' })).ok).toBe(true);
    await eventually('the app socket', () => fs.existsSync(r.appSocket));
    expect(fs.statSync(r.appSocket).mode & 0o777).toBe(0o600);
    expect(((await main.apps()).pairing as { triesLeft: number }).triesLeft).toBeGreaterThan(0);
    // one window at a time, and closing it needs nothing from the person: any of their pages may
    expect(await main.request('request.app.pair', { op: 'open' })).toMatchObject({ ok: false, reason: 'app-pairing-busy' });
    expect((await browser.request('request.app.pair', { op: 'close' })).ok).toBe(true);
    expect((await main.apps()).pairing).toBeNull();
    await eventually('the app socket to go', () => !fs.existsSync(r.appSocket));
  });

  it('the card shows the code of the app; a cancelled password grants nothing and the card can be allowed again', async () => {
    r = await DaemonRig.create();
    const main = await r.mainWindow();
    const app = new App('com.example.one');
    await main.request('request.app.pair', { op: 'open', show: true });
    const waiting = await r.askToPair(app);
    const card = await eventually('the card', () => r.pairCards()[0]);
    expect(card.detail).toMatchObject({ code: waiting.client.pairingCode, appIdentifier: 'com.example.one', teamId: app.peer.teamId, sameTeam: false, profile: 'developer-id', scopes: ['show', 'view'], until: null });
    expect((await main.apps()).pairing).toMatchObject({ cardId: card.cardId });

    // the person cancels the password
    r.fake.opts = { ...r.fake.opts, touch: false };
    const cancelled = await main.call('approve', { cardId: card.cardId, decision: 'accept' });
    expect(cancelled).toMatchObject({ ok: false, code: 'FORBIDDEN', reason: 'presence' });
    expect(r.rows('grant.app')).toEqual([]);
    expect(waiting.notes).toEqual([]);
    expect(waiting.ended).toBe(false);
    expect((await main.apps()).pairing).toMatchObject({ cardId: card.cardId });

    // and allows it: once the kernel takes a new prompt from this page (its cooldown after an unproved one)
    r.fake.opts = { ...r.fake.opts, touch: true };
    let allowed = await main.call('approve', { cardId: card.cardId, decision: 'accept' });
    for (let i = 0; i < 100 && JSON.stringify(allowed.error).includes('prompt-cooldown'); i++) {
      await new Promise((x) => setTimeout(x, 100));
      allowed = await main.call('approve', { cardId: card.cardId, decision: 'accept' });
    }
    expect(allowed.error).toBeNull();
    const paired = await eventually('paired', () => waiting.note('paired'));
    app.appId = String(paired.appId);
    app.pin = waiting.client.pin!;

    const status = await main.apps();
    expect(status.pairing).toBeNull();
    expect(status.lastPairing).toMatchObject({ why: 'connected', appId: app.appId });
    expect(status.apps).toMatchObject([{ appId: app.appId, connected: false, revokePending: false, binding: { identifier: 'com.example.one' } }]);
    expect(r.rows('grant.app')).toHaveLength(1);
    // the code is on the card and in no other row
    const others = [...r.handle.log.read({ reader: { class: 'human' } })].filter((v) => v.view === 'full' && v.event.kind !== 'approval.request');
    expect(others.filter((v) => JSON.stringify(v.view === 'full' ? v.event.payload : {}).includes(`"${String(card.detail.code)}"`))).toEqual([]);

    const conn = await r.connect(app);
    expect(await conn.readView()).toMatchObject({ truncated: false, sessions: [] });
    expect((await main.apps()).apps).toMatchObject([{ appId: app.appId, connected: true }]);
    await eventually('the app.connected row', () => r.rows('app.connected').length === 1);
  });

  it('Not now on the card: the app is told declined, nothing is granted, and the socket goes', async () => {
    r = await DaemonRig.create();
    const main = await r.mainWindow();
    await main.request('request.app.pair', { op: 'open' });
    const waiting = await r.askToPair(new App('com.example.one'));
    const card = await eventually('the card', () => r.pairCards()[0]);
    expect((await main.call('approve', { cardId: card.cardId, decision: 'reject' })).error).toBeNull();
    expect(await eventually('pair.ended', () => waiting.note('pair.ended'))).toEqual({ why: 'declined' });
    expect(r.rows('grant.app')).toEqual([]);
    expect((await main.apps()).lastPairing).toMatchObject({ why: 'declined' });
    await eventually('the app socket to go', () => !fs.existsSync(r.appSocket));
  });

  it('the pairing is closed while the password is on screen: the password then grants nothing', async () => {
    r = await DaemonRig.create();
    const main = await r.mainWindow();
    const browser = await r.browserPage();
    await main.request('request.app.pair', { op: 'open' });
    const waiting = await r.askToPair(new App('com.example.one'));
    const card = await eventually('the card', () => r.pairCards()[0]);
    const g = gate();
    r.promptGate = g.wait;
    const pressing = main.call('approve', { cardId: card.cardId, decision: 'accept' });
    await eventually('the password dialog', () => r.promptsAsked > 0);
    // from another page: one page's calls are answered in order, so its own next call waits for the password
    expect((await browser.request('request.app.pair', { op: 'close' })).ok).toBe(true);
    expect(await eventually('pair.ended', () => waiting.note('pair.ended'))).toEqual({ why: 'declined' });
    g.open();
    expect((await pressing).ok).toBe(false);
    await eventually('the record that nothing was granted', () => r.rows('approval.effect.failed').length === 1);
    expect(r.rows('grant.app')).toEqual([]);
    expect((await main.apps()).apps).toEqual([]);
  });
});

describe.skipIf(!SANDBOX_OK)('app link on the real daemon: the view of real sessions', () => {
  it('a real session appears, works, waits for the person, is idle and ends, live; its owner is the owner of the grant', async () => {
    r = await DaemonRig.create();
    const main = await r.mainWindow();
    const { app, conn } = await r.pairedApp(main, 'com.example.one');
    const only = (state: string): boolean => conn.list().length === 1 && conn.list()[0]!.state === state;

    const hsid = await r.openSession(main, r.repo('alpha', 'topic/one'));
    // the owner recorded on the grant is the principal that owns the session: a difference would leave the list empty
    expect(r.rows('grant.app')[0]!.payload.by).toBe(main.principal);
    expect(r.rows('session.open').find((x) => x.payload.hsid === hsid)!.payload.owner ?? main.principal).toBe(main.principal);
    await eventually('the session, idle', () => only('idle'));
    expect(conn.list()[0]).toMatchObject({ agent: 'claude', branch: 'topic/one', project: { label: 'alpha' } });
    expect(conn.list()[0]).not.toHaveProperty('title');
    const alias = conn.list()[0]!.alias;

    r.claudeWorks('done-1');
    await r.send(main, hsid, 'work');
    await eventually('working', () => only('working'));
    r.finish('done-1');
    await eventually('idle again', () => only('idle'));

    const card = await r.raiseCard(main, hsid, 'plan-1');
    await eventually('waiting', () => only('waiting'));
    expect((await main.call('approve', { cardId: card.cardId, decision: 'approve-plan' })).error).toBeNull();
    await eventually('idle after the decision', () => only('idle'));

    expect((await main.call('session.stop', { hsid })).error).toBeNull();
    await eventually('ended', () => only('ended'));
    expect(conn.list()[0]!.alias).toBe(alias);
    expect(conn.gaps).toBe(0);
    await expectSameView(conn);
    // nothing that identifies the machine or the session leaves in the view
    const text = JSON.stringify(conn.list());
    for (const secret of [hsid, r.world.root, card.cardId, app.appId]) expect(text).not.toContain(secret);
  });

  it('request.app.view is what the app holds: titles, names off, a hidden repo, a new repo', async () => {
    r = await DaemonRig.create();
    const main = await r.mainWindow();
    const { app, conn } = await r.pairedApp(main, 'com.example.one');
    const a = await r.openSession(main, r.repo('alpha'));
    const b = await r.openSession(main, r.repo('beta', 'dev'));
    await eventually('both sessions', () => conn.list().length === 2);
    expect((await main.request('request.session.rename', { hsid: a, name: 'The first one' })).error).toBeNull();
    await eventually('the typed title', () => conn.list().some((s) => s.title === 'The first one'));
    await expectSameView(conn);

    // names off, for every app: no title, no branch, no project name
    expect((await r.settings(main, { kind: 'all' }, { names: [] })).error).toBeNull();
    await eventually('no names', () => conn.list().length === 2 && conn.list().every((s) => !('title' in s) && !('branch' in s) && !('label' in s.project)));
    await expectSameView(conn);

    // hide one repo: its session leaves, and the person sees why
    const before = await r.view(app);
    const beta = before.projects.find((p) => p.label === 'beta')!;
    expect((await r.settings(main, { kind: 'repo', repoKey: beta.repoKey }, { repoShown: 'off' })).error).toBeNull();
    await eventually('one session', () => conn.list().length === 1);
    const hidden = await r.view(app);
    expect(hidden.sessions.find((s) => s.hsid === b)).toMatchObject({ sent: false, why: 'repo-hidden' });
    expect(hidden.projects.find((p) => p.repoKey === beta.repoKey)).toMatchObject({ shown: false });
    await expectSameView(conn);
    // the hidden session changes state: the app hears nothing of it
    const rev = conn.view!.rev;
    await main.call('session.stop', { hsid: b });
    await eventually('the hidden session ended', async () => (await r.view(app)).sessions.find((s) => s.hsid === b)?.state === 'ended');
    await expectSameView(conn);
    expect(conn.view!.rev).toBe(rev);

    // a new repo is shown by default, under the settings that hold for all
    await r.openSession(main, r.repo('gamma'));
    await eventually('the new repo', () => conn.list().length === 2);
    expect(JSON.stringify(conn.list())).not.toContain('gamma');
    await expectSameView(conn);
    expect(conn.gaps).toBe(0);
  });

  it('two apps have their own aliases for the same session, and request.app.view refuses an id that is not paired', async () => {
    r = await DaemonRig.create();
    const main = await r.mainWindow();
    const one = await r.pairedApp(main, 'com.example.one');
    const two = await r.pairedApp(main, 'com.example.two');
    await r.openSession(main, r.repo('alpha'));
    await eventually('both see it', () => one.conn.list().length === 1 && two.conn.list().length === 1);
    expect(one.conn.list()[0]!.alias).not.toBe(two.conn.list()[0]!.alias);
    expect(one.conn.list()[0]!.project.alias).not.toBe(two.conn.list()[0]!.project.alias);
    expect(await main.request('request.app.view', { appId: `app:${'0'.repeat(26)}` })).toMatchObject({ ok: false, code: 'NOT_FOUND', reason: 'not-found' });
    // a read leaves no row
    const head = r.rows('request.app.view').length;
    expect((await main.request('request.app.view', { appId: one.app.appId })).ok).toBe(true);
    expect(r.rows('request.app.view')).toHaveLength(head);
  });
});

// @gnomon-platform: darwin
/**
 * The app link on the real daemon, part 4: what a page an app opened may do (the window gate), over its own real
 * WebSocket: every verb and every request kind the contracts register, its own session, denying, approving only when the
 * person allows it, and the same after a resume. The person's own page is the control. See test/app-daemon-fixtures.ts.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as contracts from '@a-company/gnomon-contracts';
import { WINDOW_KIND_RULES } from '../src/kernel/apps/window-gate.js';
import { darwinFloor } from '../src/kernel/sandbox/session.js';
import { mintResumeToken, resumeRecordOf } from '../src/kernel/web/resume.js';
import { DaemonRig, Page, eventually, gate, App, type AppConn, type Reply } from './app-daemon-fixtures.js';

const SANDBOX_OK = darwinFloor().ok;
let r: DaemonRig;
afterEach(async () => {
  await r?.cleanup();
});

const VERBS = [
  ...(contracts.VERBS as ReadonlyArray<{ verb: string }>).map((v) => v.verb),
  ...(contracts.HUMAN_DEVICE_VERBS as ReadonlyArray<{ verb: string }>).map((v) => v.verb),
  ...(contracts.CLIENT_RELAYS as ReadonlyArray<{ relay: string }>).map((v) => v.relay),
];
const KINDS = Object.keys(contracts.EVENT_KINDS).filter((k) => k.startsWith('request.'));
/** Verbs the page has: the reads, and those the gate judges by session, card or kind (each has its own case below). */
const JUDGED = ['status', 'log.read', 'ref.resolve', 'session.send', 'session.stop', 'approve', 'log.append'];

interface Scene {
  main: Page;
  small: Page;
  app: App;
  conn: AppConn;
  mine: string;
  other: string;
}
async function scene(): Promise<Scene> {
  r = await DaemonRig.create();
  const main = await r.mainWindow();
  const { app, conn } = await r.pairedApp(main, 'com.example.one', { show: true });
  const mine = await r.openSession(main, r.repo('alpha'));
  const other = await r.openSession(main, r.repo('beta'));
  return { main, app, conn, mine, other, small: await r.showInNewSmallWindow(conn, mine) };
}
const APP_WINDOW = { ok: false, code: 'FORBIDDEN', reason: 'app-window' };

/** Every verb but the judged ones, then every request kind the gate does not let through: each is app-window. */
async function expectGated(page: Page): Promise<void> {
  const wrong: string[] = [];
  const note = (what: string, a: Reply): void => {
    if (a.ok || a.code !== 'FORBIDDEN' || a.reason !== 'app-window') wrong.push(`${what}: ${a.ok ? 'answered' : `${String(a.code)} ${String(a.reason)}`}`);
  };
  const verbs = VERBS.filter((v) => !JUDGED.includes(v));
  for (const v of verbs) note(v, await page.call(v, {}));
  const kinds = KINDS.filter((k) => !(k in WINDOW_KIND_RULES));
  for (const k of kinds) note(k, await page.request(k, {}));
  note('request.app.view', await page.request('request.app.view', { appId: `app:${'0'.repeat(26)}` }));
  note('request.app.settings (narrowing)', await page.request('request.app.settings', { scope: { kind: 'all' }, base: 0, set: { names: [] } }));
  note('request.app.pair open', await page.request('request.app.pair', { op: 'open' }));
  note('a kind nobody registered', await page.request('request.never.registered', {}));
  expect(wrong).toEqual([]);
  expect(verbs.length).toBeGreaterThanOrEqual(8);
  expect(kinds.length).toBeGreaterThanOrEqual(10);
}

describe.skipIf(!SANDBOX_OK)('app link on the real daemon: a page an app opened', () => {
  it('gets app-window for every other verb and request kind, and none of them leaves a row or an effect', async () => {
    const s = await scene();
    const kindsBefore = r.rows(...KINDS).length;
    const opens = r.rows('session.open').length;
    await expectGated(s.small);
    expect(r.rows(...KINDS)).toHaveLength(kindsBefore);
    expect(r.rows('session.open')).toHaveLength(opens);
    expect(r.rows('app.settings')).toEqual([]);
    expect((await s.main.apps()).pairing).toBeNull();
  });

  it('reads, and sends to and stops only the session it shows', async () => {
    const s = await scene();
    expect((await s.small.call('status')).ok).toBe(true);
    expect((await s.small.call('log.read', {})).error).toBeNull();
    expect(await r.send(s.small, s.other, 'no')).toMatchObject(APP_WINDOW);
    expect(await s.small.call('session.stop', { hsid: s.other })).toMatchObject(APP_WINDOW);
    expect((await r.send(s.small, s.mine, 'yes')).error).toBeNull();
    await eventually('the turn', () => r.rows('turn.sent').filter((x) => x.payload.hsid === s.mine).length === 1);
    expect(r.rows('turn.sent').filter((x) => x.payload.hsid === s.other)).toEqual([]);
    expect((await s.small.call('session.stop', { hsid: s.mine })).error).toBeNull();
    await eventually('its session ended', () => r.rows('session.exited').some((x) => x.payload.hsid === s.mine));
    expect(r.rows('session.exited').some((x) => x.payload.hsid === s.other)).toBe(false);
  });

  it('denies a card, and approves none until the person lets it; then only the cards of its session', async () => {
    const s = await scene();
    const first = await r.raiseCard(s.main, s.mine, 'plan-1');
    const theirs = await r.raiseCard(s.main, s.other, 'plan-2');
    const asked = r.promptsAsked;
    expect(await s.small.call('approve', { cardId: first.cardId, decision: 'approve-plan' })).toMatchObject(APP_WINDOW);
    expect(await s.small.call('approve', { cardId: theirs.cardId, decision: 'approve-plan' })).toMatchObject(APP_WINDOW);
    expect(r.promptsAsked).toBe(asked);
    expect((await s.small.call('approve', { cardId: first.cardId, decision: 'reject' })).error).toBeNull();
    expect(r.rows('approval.decide').map((x) => [x.payload.cardId, x.payload.decision])).toContainEqual([first.cardId, 'reject']);

    const second = await r.raiseCard(s.main, s.mine, 'plan-3');
    const scope = { kind: 'app', teamId: s.app.peer.teamId, identifier: s.app.peer.identifier };
    expect((await r.settings(s.main, scope, { appWindowApprove: 'on' })).error).toBeNull();
    expect(await s.small.call('approve', { cardId: theirs.cardId, decision: 'approve-plan' })).toMatchObject(APP_WINDOW);
    expect((await s.small.call('approve', { cardId: second.cardId, decision: 'approve-plan' })).error).toBeNull();

    // turned off again: the page's unlock from a moment ago does not help
    const third = await r.raiseCard(s.main, s.mine, 'plan-4');
    expect((await r.settings(s.main, scope, { appWindowApprove: 'off' })).error).toBeNull();
    expect(await s.small.call('approve', { cardId: third.cardId, decision: 'approve-plan' })).toMatchObject(APP_WINDOW);
  });

  it('approving is turned off while the password is on screen: the press no longer counts', async () => {
    const s = await scene();
    const scope = { kind: 'app', teamId: s.app.peer.teamId, identifier: s.app.peer.identifier };
    expect((await r.settings(s.main, scope, { appWindowApprove: 'on' })).error).toBeNull();
    const card = await r.raiseCard(s.main, s.mine, 'plan-1');
    // the first approval on this page: a fresh password, held on screen
    const g = gate();
    r.promptGate = g.wait;
    const asked = r.promptsAsked;
    const pressing = s.small.call('approve', { cardId: card.cardId, decision: 'approve-plan' });
    await eventually('the password dialog', () => r.promptsAsked > asked);
    expect((await r.settings(s.main, scope, { appWindowApprove: 'off' })).error).toBeNull();
    g.open();
    // refused at the commit, where the broker re-reads whether this page may still decide (its reason today is `gone`)
    expect((await pressing).ok).toBe(false);
    expect(r.rows('approval.decide').some((x) => x.payload.cardId === card.cardId)).toBe(false);
  });

  it('never decides a pairing card, even when it may approve; and it may close pairing and disconnect the app', async () => {
    const s = await scene();
    await r.settings(s.main, { kind: 'app', teamId: s.app.peer.teamId, identifier: s.app.peer.identifier }, { appWindowApprove: 'on' });
    await s.main.request('request.app.pair', { op: 'open' });
    const waiting = await r.askToPair(new App('com.example.two'));
    const card = await eventually('the card', () => r.pairCards().find((c) => c.detail.code === waiting.client.pairingCode));
    expect(await s.small.call('approve', { cardId: card.cardId, decision: 'accept' })).toMatchObject(APP_WINDOW);
    expect((await s.small.request('request.app.pair', { op: 'close' })).error).toBeNull();
    expect(await eventually('pair.ended', () => waiting.note('pair.ended'))).toEqual({ why: 'declined' });
    expect((await s.small.request('request.app.revoke', { appId: s.app.appId })).error).toBeNull();
    expect(await eventually('bye', () => s.conn.note('bye'))).toEqual({ why: 'revoked' });
    // with its app gone, the window approves nothing any more
    const left = await r.raiseCard(s.main, s.mine, 'plan-1');
    expect(await s.small.call('approve', { cardId: left.cardId, decision: 'approve-plan' })).toMatchObject(APP_WINDOW);
  });

  it('the same after a resume: the mark is kept, nothing widens, and it has no session until the next show', async () => {
    const s = await scene();
    await r.settings(s.main, { kind: 'app', teamId: s.app.peer.teamId, identifier: s.app.peer.identifier }, { appWindowApprove: 'on' });
    const id = r.kernel!.identity.record;
    const port = (r.handle.web()!.status() as { port: number }).port;
    // what an upgrade hands to its successor for a page an app opened (daemon.ts, at the accept)
    const token = mintResumeToken();
    const record = resumeRecordOf(token, { principal: id.principalId, deviceId: id.deviceId, ns: id.ns, openedByApp: true }, Date.now());
    await r.restart({ resumeHandoff: record, web: { preferPort: port } });
    await eventually('the page server on the old port', () => (r.handle.web()?.status() as { listening?: boolean } | undefined)?.listening === true);
    expect((r.handle.web()!.status() as { port: number }).port).toBe(port);
    const small = r.keep(await Page.open(port, { resumeToken: token }, 'wrapper'));
    await expectGated(small);
    const main = await r.mainWindow();
    const hsid = await r.openSession(main, r.repo('gamma'));
    const card = await r.raiseCard(main, hsid, 'plan-1');
    expect((await small.call('status')).ok).toBe(true);
    expect(await r.send(small, hsid, 'no')).toMatchObject(APP_WINDOW);
    expect(await small.call('session.stop', { hsid })).toMatchObject(APP_WINDOW);
    expect(await small.call('approve', { cardId: card.cardId, decision: 'approve-plan' })).toMatchObject(APP_WINDOW);
    expect(await small.request('request.app.window', { op: 'open-main', hsid })).toMatchObject(APP_WINDOW);
    expect((await small.call('approve', { cardId: card.cardId, decision: 'reject' })).error).toBeNull();
  });

  it("the person's own page is not gated: none of those calls is app-window, and it decides, sends and stops everywhere", async () => {
    const s = await scene();
    const browser = await r.browserPage();
    const gated: string[] = [];
    // daemon.stop, session.open and the like are left out: their effect is real here; an empty payload is refused by its own rule
    for (const k of KINDS.filter((x) => x !== 'request.app.pair')) {
      const a = await s.main.request(k, {});
      if (a.reason === 'app-window') gated.push(k);
    }
    for (const v of ['permit.reserve', 'contract.register', 'contract.claim', 'oracle.run', 'mod.view', 'mod.command']) {
      const a = await s.main.call(v, {});
      if (a.reason === 'app-window') gated.push(v);
    }
    expect(gated).toEqual([]);
    const one = await r.raiseCard(s.main, s.mine, 'plan-1');
    const two = await r.raiseCard(s.main, s.other, 'plan-2');
    expect((await s.main.call('approve', { cardId: one.cardId, decision: 'approve-plan' })).error).toBeNull();
    expect((await browser.call('approve', { cardId: two.cardId, decision: 'approve-plan' })).error).toBeNull();
    for (const page of [s.main, browser]) for (const hsid of [s.mine, s.other]) expect((await r.send(page, hsid, 'hello')).error).toBeNull();
    expect((await browser.call('session.stop', { hsid: s.mine })).error).toBeNull();
    expect((await s.main.call('session.stop', { hsid: s.other })).error).toBeNull();
  });
});

/**
 * #app-link (2d): SessionSupervisor.viewRows, the read-only list the app view builds on, with a REAL supervisor and the
 * FAKE claude. A live session is listed with its owner and no path leaks into the row's keys; after it ends it stays
 * listed as ended for this run; `gen` moves when it leaves the live set.
 */
// @gnomon-platform: darwin
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BudgetFuse } from '../src/kernel/budget/fuse.js';
import { SoftwareEd25519Signer } from '../src/kernel/log/signer.js';
import { DaemonChildren } from '../src/kernel/lifecycle/children.js';
import { processControlFor } from '../src/kernel/lifecycle/process-control.js';
import { SessionSupervisor } from '../src/kernel/supervisor/supervisor.js';
import { darwinFloor } from '../src/kernel/sandbox/session.js';
import { sessionWorld, setMode, waitFor, type SessionWorld } from './session-helpers.js';

const SANDBOX_OK = darwinFloor().ok;
const HUMAN = 'p:abcdefgh/founder';
const KERNEL = 'p:abcdefgh/kernel';
let w: SessionWorld;
const live: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const f of live.splice(0)) await f().catch(() => undefined);
  w?.cleanup();
});

function rig(broker?: unknown) {
  w = sessionWorld();
  setMode(w, {});
  const log = async (): Promise<void> => undefined;
  const fuse = new BudgetFuse({ kernel: SoftwareEd25519Signer.generate('kernel'), logId: 'log:01HZZZZZZZZZZZZZZZZZZZZZZZ', log, billing: { env: () => ({}), layers: () => [] } });
  const children = new DaemonChildren({ append: log, control: processControlFor('darwin'), boot: 'boot-test', graceMs: 500 });
  const sup = new SessionSupervisor({ log, children, fuse, home: w.home, userHome: w.userHome, kernelPrincipal: KERNEL, sock: path.join(w.home, 'gnomon.sock'), claudePath: w.claude, env: () => ({ PATH: '/usr/bin:/bin' }), platform: 'darwin', watchMs: 200, allowScripts: true, ...(broker ? { broker } : {}) });
  live.push(() => children.stopAll('test-end'));
  return sup;
}

const CROCK = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** a card id whose ULID time is `ms` (the first ten characters), as the broker's own ids are */
function cardIdAt(ms: number): string {
  let t = '';
  let rest = ms;
  for (let i = 9; i >= 0; i -= 1) {
    const d = Math.floor(rest / 32 ** i) % 32;
    rest -= d * 32 ** i;
    t += CROCK[d];
  }
  return `card:${t}${'0'.repeat(16)}`;
}

describe.skipIf(!SANDBOX_OK)('#app-link 2d: SessionSupervisor.viewRows', () => {
  it('idle since the open, even when first listed well after it; working since the send; idle since the turn ended', async () => {
    const sup = rig();
    setMode(w, { endTurn: { resultDelayMs: 1_500 } });
    const before = Date.now();
    const o = await sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: w.cwd });
    const opened = Date.now();
    await new Promise((r) => setTimeout(r, 400));
    const idle = sup.viewRows(Date.now()).rows.find((r) => r.hsid === o.hsid)!;
    expect(idle.viewState).toBe('idle');
    expect(idle.viewStateAt).toBeGreaterThanOrEqual(before);
    expect(idle.viewStateAt).toBeLessThanOrEqual(opened);
    const sendStart = Date.now();
    await sup.send(HUMAN, { hsid: o.hsid, text: 'hello' });
    const sent = Date.now();
    const working = sup.viewRows(Date.now()).rows.find((r) => r.hsid === o.hsid)!;
    expect(working.viewState).toBe('working');
    expect(working.viewStateAt).toBeGreaterThanOrEqual(sendStart);
    expect(working.viewStateAt).toBeLessThanOrEqual(sent);
    expect(await waitFor(() => sup.viewRows(Date.now()).rows.find((r) => r.hsid === o.hsid)?.viewState === 'idle', 10_000)).toBe(true);
    const done = sup.viewRows(Date.now()).rows.find((r) => r.hsid === o.hsid)!;
    expect(done.viewStateAt).toBeGreaterThanOrEqual(sent);
    expect(done.viewStateAt).toBeLessThanOrEqual(Date.now());
    await sup.stop(HUMAN, { hsid: o.hsid });
  }, 60_000);

  it('waiting since the oldest pending card was raised, read from its id', async () => {
    const raised = Date.now() - 120_000;
    const cards: Array<{ cardId: string; hsid: string; state: string }> = [];
    const sup = rig({ raise: async () => ({}) as never, cards: () => cards as never });
    const o = await sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: w.cwd });
    cards.push({ cardId: cardIdAt(raised), hsid: o.hsid, state: 'pending' }, { cardId: cardIdAt(raised + 60_000), hsid: o.hsid, state: 'pending' });
    const waiting = sup.viewRows(Date.now()).rows.find((r) => r.hsid === o.hsid)!;
    expect(waiting.viewState).toBe('waiting');
    expect(waiting.viewStateAt).toBe(raised);
    await sup.stop(HUMAN, { hsid: o.hsid });
  }, 60_000);

  it('lists a live session with its owner, then keeps it as ended for this run, and moves gen when it leaves the live set', async () => {
    const sup = rig();
    const before = sup.viewRows(Date.now());
    expect(before.rows).toEqual([]);
    const o = await sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: w.cwd });
    const live1 = sup.viewRows(Date.now());
    const row = live1.rows.find((r) => r.hsid === o.hsid);
    expect(row).toBeDefined();
    expect(row).toMatchObject({ backend: 'claude', owner: HUMAN, state: 'running', loop: false, turnInFlight: false, pendingCards: 0 });
    expect(row!.cwd).toBe(w.cwd);
    expect(row!.repoKey.length).toBeGreaterThan(0);
    expect(live1.gen).toBeGreaterThan(before.gen);
    // the row carries no first message, model or card text: only the closed keys
    expect(Object.keys(row!).sort()).toEqual(['backend', 'cwd', 'folder', 'gitRoot', 'hsid', 'loop', 'owner', 'pendingCards', 'repoKey', 'state', 'turnInFlight', 'viewState', 'viewStateAt'].sort());
    expect(row!.viewState).toBe('idle');
    expect(row!.folder).toBe(path.basename(w.cwd));

    await sup.stop(HUMAN, { hsid: o.hsid });
    expect(await waitFor(() => sup.stateOf(o.hsid) === 'exited', 10_000)).toBe(true);
    const ended = sup.viewRows(Date.now());
    const endedRow = ended.rows.find((r) => r.hsid === o.hsid);
    expect(endedRow).toMatchObject({ state: 'exited', backend: 'claude', owner: HUMAN });
    expect(ended.gen).toBeGreaterThan(live1.gen);
  }, 60_000);

  it('a session that ends with nobody listing it is listed by the first call after, with its real end time', async () => {
    const sup = rig();
    const o = await sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: w.cwd });
    const startedAt = Date.now();
    await sup.stop(HUMAN, { hsid: o.hsid });
    expect(await waitFor(() => sup.stateOf(o.hsid) === 'exited', 10_000)).toBe(true);
    const endedAt = Date.now();
    // no viewRows call has happened since the session opened: the first call lists it, ended, at its end time
    const first = sup.viewRows(Date.now()).rows.find((r) => r.hsid === o.hsid);
    expect(first).toMatchObject({ state: 'exited', viewState: 'ended' });
    expect(first!.viewStateAt).toBeGreaterThanOrEqual(startedAt);
    expect(first!.viewStateAt).toBeLessThanOrEqual(endedAt);
  }, 60_000);
});

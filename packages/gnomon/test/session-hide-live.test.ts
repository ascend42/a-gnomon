/**
 * 8.2:session-hide, Aegis condition 1 with a REAL SessionSupervisor and the FAKE claude (test/fixtures/fake-claude.mjs):
 * the liveness the kernel checks is the supervisor's own state (sessionLive(stateOf)), never the GUI's. A running
 * session is refused; "Stop and remove" is session.stop, then the hide, which then succeeds.
 */
// @gnomon-platform: darwin
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BudgetFuse } from '../src/kernel/budget/fuse.js';
import { SoftwareEd25519Signer } from '../src/kernel/log/signer.js';
import { DaemonChildren } from '../src/kernel/lifecycle/children.js';
import { processControlFor } from '../src/kernel/lifecycle/process-control.js';
import { SessionSupervisor } from '../src/kernel/supervisor/supervisor.js';
import { SessionNames, sessionLive } from '../src/kernel/supervisor/session-names.js';
import { RpcRefusal } from '../src/kernel/socket/rpc.js';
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

describe.skipIf(!SANDBOX_OK)('8.2:session-hide: the live check is the supervisor\'s', () => {
  it('a running session is refused why live; after session.stop it hides', async () => {
    w = sessionWorld();
    setMode(w, {});
    const rows: Array<{ kind: string; payload: Record<string, unknown> }> = [];
    let names: SessionNames | null = null;
    const log = async (kind: string, payload: Record<string, unknown>): Promise<void> => {
      rows.push({ kind, payload });
      names?.observe({ kind, principal: KERNEL, payload });
    };
    const fuse = new BudgetFuse({ kernel: SoftwareEd25519Signer.generate('kernel'), logId: 'log:01HZZZZZZZZZZZZZZZZZZZZZZZ', log, billing: { env: () => ({}), layers: () => [] } });
    const children = new DaemonChildren({ append: log, control: processControlFor('darwin'), boot: 'boot-test', graceMs: 500 });
    const sup = new SessionSupervisor({ log, children, fuse, home: w.home, userHome: w.userHome, kernelPrincipal: KERNEL, sock: path.join(w.home, 'gnomon.sock'), claudePath: w.claude, env: () => ({ PATH: '/usr/bin:/bin' }), platform: 'darwin', watchMs: 200, allowScripts: true });
    live.push(() => children.stopAll('test-end'));
    names = new SessionNames({ kernelPrincipal: KERNEL, append: async () => undefined, isLive: (h) => sessionLive(sup.stateOf(h)) });
    const o = await sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: w.cwd });
    expect(rows.some((r) => r.kind === 'session.open' && r.payload.hsid === o.hsid)).toBe(true);
    const asker = { connId: 'conn:01J00000000000000000000000', principal: HUMAN, principalClass: 'human', credential: 'gui' };
    const e = await names.hide(asker, { hsid: o.hsid, hidden: true }).then(() => null, (x: unknown) => x);
    expect(e).toBeInstanceOf(RpcRefusal);
    expect((e as RpcRefusal).refusal.data).toMatchObject({ why: 'live' });
    await sup.stop(HUMAN, { hsid: o.hsid });
    expect(await waitFor(() => sup.stateOf(o.hsid) === 'exited', 10_000)).toBe(true);
    expect(await names.hide(asker, { hsid: o.hsid, hidden: true })).toEqual({ hsid: o.hsid, hidden: true, changed: true });
  }, 60_000);
});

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

type Hook = (kind: string, payload: Record<string, unknown>) => Promise<void> | void;
function rig(hook: Hook = () => undefined) {
  w = sessionWorld();
  setMode(w, {});
  const rows: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  let names: SessionNames | null = null;
  const log = async (kind: string, payload: Record<string, unknown>): Promise<void> => {
    rows.push({ kind, payload });
    names?.observe({ kind, principal: KERNEL, payload });
    await hook(kind, payload); // the kernel commits the row, then a hide can arrive at once
  };
  const fuse = new BudgetFuse({ kernel: SoftwareEd25519Signer.generate('kernel'), logId: 'log:01HZZZZZZZZZZZZZZZZZZZZZZZ', log, billing: { env: () => ({}), layers: () => [] } });
  const children = new DaemonChildren({ append: log, control: processControlFor('darwin'), boot: 'boot-test', graceMs: 500 });
  const sup = new SessionSupervisor({ log, children, fuse, home: w.home, userHome: w.userHome, kernelPrincipal: KERNEL, sock: path.join(w.home, 'gnomon.sock'), claudePath: w.claude, env: () => ({ PATH: '/usr/bin:/bin' }), platform: 'darwin', watchMs: 200, allowScripts: true });
  live.push(() => children.stopAll('test-end'));
  names = new SessionNames({ kernelPrincipal: KERNEL, append: async () => undefined, isLive: (h) => sessionLive(sup.liveStateOf(h)) });
  return { sup, rows, names: () => names! };
}
const ASKER = { connId: 'conn:01J00000000000000000000000', principal: HUMAN, principalClass: 'human', credential: 'gui' };
const tryHide = (n: SessionNames, hsid: string): Promise<unknown> => n.hide(ASKER, { hsid, hidden: true }).then((r) => r, (e: unknown) => (e instanceof RpcRefusal ? { refused: e.refusal.data } : { threw: String(e) }));

describe.skipIf(!SANDBOX_OK)('8.2:session-hide: the live check is the supervisor\'s', () => {
  it('a running session is refused why live; after session.stop it hides', async () => {
    const r = rig();
    const o = await r.sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: w.cwd });
    expect(r.rows.some((x) => x.kind === 'session.open' && x.payload.hsid === o.hsid)).toBe(true);
    expect(await tryHide(r.names(), o.hsid)).toEqual({ refused: expect.objectContaining({ why: 'live' }) });
    await r.sup.stop(HUMAN, { hsid: o.hsid });
    expect(await waitFor(() => r.sup.stateOf(o.hsid) === 'exited', 10_000)).toBe(true);
    expect(await r.names().hide(ASKER, { hsid: o.hsid, hidden: true })).toEqual({ hsid: o.hsid, hidden: true, changed: true });
  }, 60_000);

  it('Aegis I-1: a NEW session in preflight (session.open logged, not yet registered) is starting, so a hide is refused live', async () => {
    let atOpen: unknown = null;
    let state: string | null = null;
    const r = rig(async (kind, p) => {
      if (kind === 'session.open') {
        state = r.sup.liveStateOf(p.hsid as string);
        atOpen = await tryHide(r.names(), p.hsid as string);
      }
    });
    await r.sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: w.cwd });
    expect(state).toBe('starting');
    expect(atOpen).toEqual({ refused: expect.objectContaining({ why: 'live' }) });
  }, 60_000);

  it('T-2026-11-29-002: a starting session\'s roots are recorded with its hsid claim, so liveRoots counts them; they leave when it settles', async () => {
    let atOpen: string[] = [];
    const r = rig(async (kind) => {
      if (kind === 'session.open') atOpen = r.sup.liveRoots(['/own']);
    });
    const o = await r.sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: w.cwd });
    expect(atOpen).toEqual(['/own', w.cwd]);
    expect(r.sup.liveRoots()).toEqual([w.cwd]); // registered now: counted through #sessions
    await r.sup.stop(HUMAN, { hsid: o.hsid });
    // stateOf reads 'exited' as soon as the child exits, but the session leaves #sessions only at the END of its
    // settle (after the proxy, bridge and relay close): wait for the settle itself, never a timing guess
    const own = path.join(w.home, 'own');
    expect(await waitFor(() => r.sup.stateOf(o.hsid) === 'exited' && r.sup.liveRoots([own]).length === 1, 10_000)).toBe(true);
    expect(r.sup.liveRoots([own])).toEqual([own]); // settled and exited: no roots left behind
  }, 60_000);

  it('Aegis I-1: a RESUME in preflight is starting too; once it is refused it is not live any more', async () => {
    const hsid = 'hsid:v1:01J000000000000000000000R1';
    let atOpen: unknown = null;
    const r = rig(async (kind, p) => {
      if (kind === 'session.open' && p.hsid === hsid) atOpen = await tryHide(r.names(), hsid);
    });
    r.names().seed([{ kind: 'session.open', principal: KERNEL, payload: { hsid, by: HUMAN, cwd: w.cwd } }]);
    // a resume with no carried permit: session.open is logged, then the re-attribution refuses it
    const out = await r.sup.resume({ hsid, uuid: '0b6c1c5e-8f3a-4d2e-9a77-2f1d3c4b5a69', drainedEventId: 'ev:01J00000000000000000000000', drainedAt: new Date().toISOString(), outcome: 'clean', principal: HUMAN, principalClass: 'human', cwd: w.cwd, layersHash: 'sha256:00', gitHash: null, permit: null } as never).then(() => 'opened', () => 'refused');
    expect(r.rows.some((x) => x.kind === 'session.open' && x.payload.hsid === hsid)).toBe(true);
    expect(atOpen).toEqual({ refused: expect.objectContaining({ why: 'live' }) });
    expect(out).toBe('refused');
    expect(r.sup.liveStateOf(hsid)).not.toBe('starting');
    expect(await r.names().hide(ASKER, { hsid, hidden: true })).toMatchObject({ changed: true });
  }, 60_000);

  it('T-2026-11-28-007: a second resume of the same hsid while the first is in preflight is refused, and the hsid stays starting', async () => {
    const hsid = 'hsid:v1:01J000000000000000000000R2';
    const input = { hsid, uuid: '0b6c1c5e-8f3a-4d2e-9a77-2f1d3c4b5a69', drainedEventId: 'ev:01J00000000000000000000000', drainedAt: new Date().toISOString(), outcome: 'clean', principal: HUMAN, principalClass: 'human', layersHash: 'sha256:00', gitHash: null, permit: null };
    let second: Promise<string> | null = null;
    let stateAfterSecond: string | null = null;
    const r = rig(async (kind, p) => {
      if (kind === 'session.open' && p.hsid === hsid && !second) {
        // the first resume is in preflight (its session.open row is being committed): a second one arrives
        second = r.sup.resume({ ...input, cwd: w.cwd } as never).then(() => 'opened', (e: unknown) => `refused:${(e as Error).message}`);
        await second;
        stateAfterSecond = r.sup.liveStateOf(hsid);
      }
    });
    const first = await r.sup.resume({ ...input, cwd: w.cwd } as never).then(() => 'opened', () => 'refused');
    expect(await second).toMatch(/^refused:.*already resumed/);
    expect(stateAfterSecond).toBe('starting'); // the second's settling never cleared the first's claim
    expect(r.rows.filter((x) => x.kind === 'session.open' && x.payload.hsid === hsid)).toHaveLength(1);
    expect(first).toBe('refused'); // no carried permit: the re-attribution refuses it
    expect(r.sup.liveStateOf(hsid)).not.toBe('starting');
    // the claim is released: a later resume runs its own preflight again (and is refused there, not as claimed)
    expect(await r.sup.resume({ ...input, cwd: w.cwd } as never).then(() => 'opened', (e: unknown) => (/already resumed/.test((e as Error).message) ? 'claimed' : 'refused'))).toBe('refused');
  }, 60_000);

  it('Aegis I-2: a hide arriving at the session.exited commit, while the supervisor\'s exit path is still queued, is accepted', async () => {
    let atExit: unknown = null;
    let stateAtExit: string | null = null;
    let stateOfAtExit: string | null = null;
    let opened = '';
    let release: () => void = () => undefined;
    const held = new Promise<void>((res) => (release = res));
    let holding = false;
    const r = rig(async (kind, p) => {
      // the supervisor's line queue is held on its first turn.event row, so its exit path (#onExit) queues behind it
      if (kind === 'turn.event' && opened && !holding) {
        holding = true;
        await Promise.race([held, new Promise((res) => setTimeout(res, 8_000))]);
      }
      if (kind === 'session.exited' && p.hsid === opened) {
        stateAtExit = r.sup.liveStateOf(opened);
        stateOfAtExit = r.sup.stateOf(opened);
        atExit = await tryHide(r.names(), opened);
        release();
      }
    });
    opened = (await r.sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: w.cwd })).hsid;
    expect(await waitFor(() => holding, 10_000)).toBe(true);
    await r.sup.stop(HUMAN, { hsid: opened });
    expect(await waitFor(() => atExit !== null, 10_000)).toBe(true);
    expect(stateAtExit).toBe('exited');
    expect(stateOfAtExit).not.toBe('exited'); // stateOf keeps its meaning: exited = the exit path is done
    expect(atExit).toEqual({ hsid: opened, hidden: true, changed: true });
  }, 60_000);
});

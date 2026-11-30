// @gnomon-platform: darwin
/**
 * 8.2:session-panel (K1, T-2026-11-29-005): session.open{branch} is written at spawn, with the FAKE claude under the
 * real session profile (the drain test's rig). The branch is read from the folder's own git HEAD; a detached HEAD
 * leaves the field out (never a guess). Never the real claude.
 */
import { generateKeyPairSync } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RefusedError, validateKindPayload } from '@a-company/gnomon-contracts';
import { ApprovalBroker, approvalsKeyFrom, type PresenceProvider } from '../src/kernel/broker/index.js';
import { BudgetFuse } from '../src/kernel/budget/fuse.js';
import { DaemonChildren } from '../src/kernel/lifecycle/children.js';
import { processControlFor } from '../src/kernel/lifecycle/process-control.js';
import { KeyRing, SoftwareEd25519Signer } from '../src/kernel/log/signer.js';
import { darwinFloor } from '../src/kernel/sandbox/session.js';
import { DRAIN_EXIT_REASONS, SessionSupervisor } from '../src/kernel/supervisor/supervisor.js';
import { mintTestPresence } from '../src/kernel/testing.js';
import { sessionWorld, setMode, trace, waitFor, type SessionWorld } from './session-helpers.js';

const SANDBOX_OK = darwinFloor().ok;
const HUMAN = 'p:abcdefgh/founder';

let w: SessionWorld;
const live: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const f of live.splice(0)) await f().catch(() => undefined);
  w?.cleanup();
});

function rig(o: { failDrainInject?: boolean } = {}) {
  w = sessionWorld();
  const rows: Array<{ kind: string; payload: Record<string, unknown>; session?: string }> = [];
  const log = async (kind: string, payload: Record<string, unknown>, ids: { session?: string } = {}): Promise<void> => {
    if (o.failDrainInject && kind === 'session.inject' && payload.channel === 'drain' && payload.failed !== true) throw new Error('write failed');
    rows.push({ kind, payload, ...(ids.session ? { session: ids.session } : {}) });
  };
  const kernel = SoftwareEd25519Signer.generate('kernel');
  const fuse = new BudgetFuse({ kernel, logId: 'log:01HZZZZZZZZZZZZZZZZZZZZZZZ', log, billing: { env: () => ({}), layers: () => [] } });
  const children = new DaemonChildren({ append: log, control: processControlFor('darwin'), boot: 'boot-test', graceMs: 500 });
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const ring = new KeyRing();
  const keyId = ring.addP256(publicKey);
  const presence: PresenceProvider = { prove: async (req) => mintTestPresence(req.purpose, { bind: req.binding }) };
  const broker = new ApprovalBroker({ kernel, kernelPrincipal: 'p:abcdefgh/kernel', log, approvals: approvalsKeyFrom(ring, (p) => (p === HUMAN ? keyId : undefined)), presence, guiSessions: () => 1 });
  const sup = new SessionSupervisor({ log, children, fuse, broker, home: w.home, userHome: w.userHome, kernelPrincipal: 'p:abcdefgh/kernel', sock: path.join(w.home, 'gnomon.sock'), claudePath: w.claude, env: () => ({ HOME: w.userHome, PATH: '/usr/bin:/bin' }), platform: 'darwin', watchMs: 10_000, allowScripts: true });
  live.push(() => children.stopAll('test-end'));
  const open = async (mode: Record<string, unknown>) => {
    setMode(w, mode);
    return sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd: w.cwd });
  };
  const rowsOf = (kind: string, hsid?: string) => rows.filter((r) => r.kind === kind && (hsid === undefined || r.session === hsid || r.payload.hsid === hsid));
  const idxOf = (kind: string, hsid: string) => rows.findIndex((r) => r.kind === kind && (r.session === hsid || r.payload.hsid === hsid));
  return { rows, broker, sup, open, rowsOf, idxOf };
}


describe.skipIf(!SANDBOX_OK)('8.2:session-panel K1: session.open{branch} at spawn', () => {
  it('a folder on a branch: the open row names it; a detached HEAD leaves it out', async () => {
    const r = rig();
    fs.writeFileSync(path.join(w.cwd, '.git', 'HEAD'), 'ref: refs/heads/fix/session-panel\n');
    const a = await r.open({});
    const row = r.rowsOf('session.open', a.hsid)[0]!.payload;
    expect(row.branch).toBe('fix/session-panel');
    fs.writeFileSync(path.join(w.cwd, '.git', 'HEAD'), `${'c'.repeat(40)}\n`);
    const b = await r.open({});
    expect('branch' in r.rowsOf('session.open', b.hsid)[0]!.payload).toBe(false);
  }, 60_000);
  it('Aegis I-1: an unreadable HEAD, or a FIFO HEAD, never fails or stalls the open: it opens with no branch', async () => {
    const r = rig();
    const head = path.join(w.cwd, '.git', 'HEAD');
    fs.writeFileSync(head, 'ref: refs/heads/main\n');
    fs.chmodSync(head, 0o000);
    const a = await r.open({});
    expect(a.hsid).toMatch(/^hsid:/);
    expect('branch' in r.rowsOf('session.open', a.hsid)[0]!.payload).toBe(false);
    fs.rmSync(head, { force: true });
    execFileSync('mkfifo', [head]);
    const t0 = Date.now();
    const b = await r.open({});
    expect(Date.now() - t0).toBeLessThan(20_000);
    expect('branch' in r.rowsOf('session.open', b.hsid)[0]!.payload).toBe(false);
  }, 60_000);
});

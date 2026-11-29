/**
 * T-2026-11-28-007 item 1, on every platform (no sandbox, no spawn): a resume claims its hsid at the already-resumed
 * check, in the same tick, and holds it until it settles. Before, #sessions / #resumed were set only at spawn, so a
 * second resume of the same hsid passed the check and ran its own preflight beside the first. The darwin sibling with
 * the fake claude is in session-hide-live.test.ts (the hsid stays `starting`).
 */
// @gnomon-platform: darwin, linux, win32
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BudgetFuse } from '../src/kernel/budget/fuse.js';
import { SoftwareEd25519Signer } from '../src/kernel/log/signer.js';
import { DaemonChildren } from '../src/kernel/lifecycle/children.js';
import { processControlFor } from '../src/kernel/lifecycle/process-control.js';
import { SessionSupervisor } from '../src/kernel/supervisor/supervisor.js';

const HUMAN = 'p:abcdefgh/founder';
const KERNEL = 'p:abcdefgh/kernel';
const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true });
});

function rig(hook: (kind: string, payload: Record<string, unknown>) => Promise<void> | void) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-claim-')));
  roots.push(root);
  const home = path.join(root, 'home');
  const userHome = path.join(root, 'user');
  for (const d of [home, userHome]) fs.mkdirSync(d, { recursive: true });
  const rows: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const log = async (kind: string, payload: Record<string, unknown>): Promise<void> => {
    rows.push({ kind, payload });
    await hook(kind, payload);
  };
  const fuse = new BudgetFuse({ kernel: SoftwareEd25519Signer.generate('kernel'), logId: 'log:01HZZZZZZZZZZZZZZZZZZZZZZZ', log, billing: { env: () => ({}), layers: () => [] } });
  const children = new DaemonChildren({ append: log, control: processControlFor(process.platform), boot: 'boot-test', graceMs: 500 });
  const sup = new SessionSupervisor({ log, children, fuse, home, userHome, kernelPrincipal: KERNEL, sock: path.join(home, 'gnomon.sock'), claudePath: path.join(root, 'no-claude'), env: () => ({}), platform: process.platform, watchMs: 200 });
  return { sup, rows, gone: path.join(root, 'gone') };
}

const resumeOf = (hsid: string, cwd: string) => ({ hsid, uuid: '0b6c1c5e-8f3a-4d2e-9a77-2f1d3c4b5a69', drainedEventId: 'ev:01J00000000000000000000000', drainedAt: new Date().toISOString(), outcome: 'clean', principal: HUMAN, principalClass: 'human', cwd, layersHash: 'sha256:00', gitHash: null, permit: null }) as never;
const settle = (p: Promise<unknown>): Promise<string> => p.then(() => 'opened', (e: unknown) => (/already resumed/.test((e as Error).message) ? 'claimed' : 'refused'));

describe('T-2026-11-28-007: one resume per hsid at a time', () => {
  it('a second resume while the first is still settling is refused already-resumed; the claim is released after', async () => {
    const hsid = 'hsid:v1:01J000000000000000000000R3';
    let second: Promise<string> | null = null;
    const r = rig(async (kind, p) => {
      // the first resume is committing its refusal row (it has not settled): a second resume of the hsid arrives
      if (kind === 'session.refused' && p.hsid === hsid && !second) second = settle(r.sup.resume(resumeOf(hsid, r.gone)));
    });
    expect(await settle(r.sup.resume(resumeOf(hsid, r.gone)))).toBe('refused');
    expect(await second).toBe('claimed');
    expect(r.rows.filter((x) => x.kind === 'session.refused' && x.payload.hsid === hsid)).toHaveLength(1);
    // settled: the next resume runs its own checks again (refused cwd-gone, not claimed)
    expect(await settle(r.sup.resume(resumeOf(hsid, r.gone)))).toBe('refused');
    expect(r.rows.filter((x) => x.kind === 'session.refused' && x.payload.hsid === hsid)).toHaveLength(2);
  });
});

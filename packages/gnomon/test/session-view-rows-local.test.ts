/**
 * #app-link (2d): LocalLane.viewRows, the read-only list the app view builds on, with the REAL gnomon-local child
 * against a FAKE endpoint, the same rig as local-lane-spawn.test.ts (the unsandboxed test seam). A live attended local
 * session is listed with its owner and backend; after it stops it stays listed as ended for this run, with the real
 * end time, and a session that starts and ends before anyone lists is listed by the first call after it.
 */
// @gnomon-platform: darwin, linux
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeOpenAI, type FakeServer } from '../../gnomon-local/test/fake-openai.js';
import { LocalLane } from '../src/kernel/supervisor/local-session.js';
import { pinOf } from '../src/kernel/local/runner-pin.js';
import { BudgetFuse } from '../src/kernel/budget/fuse.js';
import { SoftwareEd25519Signer } from '../src/kernel/log/signer.js';
import { DaemonChildren } from '../src/kernel/lifecycle/children.js';
import { processControlFor } from '../src/kernel/lifecycle/process-control.js';
import { PKG_ROOT } from './helpers.js';
import { waitFor } from './session-helpers.js';

const HUMAN = 'p:abcdefgh/founder';
const CLI = path.join(PKG_ROOT, '..', 'gnomon-local', 'dist', 'cli.js');
let srv: FakeServer | null = null;
let root: string | null = null;
afterEach(async () => {
  await srv?.close();
  srv = null;
  if (root) fs.rmSync(root, { recursive: true, force: true });
  root = null;
});

function rig(cwd: string, home: string, broker?: unknown) {
  const log = async (): Promise<void> => undefined;
  const fuse = new BudgetFuse({ kernel: SoftwareEd25519Signer.generate('kernel'), logId: 'log:01HZZZZZZZZZZZZZZZZZZZZZZZ', log, billing: { env: () => ({}), layers: () => [] } });
  const children = new DaemonChildren({ append: log, control: processControlFor(process.platform), boot: 'boot-test', graceMs: 500 });
  const lane = new LocalLane({
    sessionPath: null,
    pathDenies: [],
    log,
    children,
    fuse,
    home,
    userHome: root!,
    kernelPrincipal: 'p:abcdefgh/kernel',
    sock: path.join(root!, 'k.sock'),
    config: { endpoints: [{ id: 'fake', base: srv!.base, model: 'fake-qwen-7b-q4', compat: 'llama.cpp' }], runner: pinOf(path.dirname(CLI), 'cli.js') },
    launchPlan: (i) => ({ command: i.binaryReal, args: i.argv, sandbox: 'partial', profile: 'test-unsandboxed', profileHash: 'sha256:test' }),
    ...(broker ? { broker } : {}),
  } as never);
  void cwd;
  return lane;
}

const CROCK = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** a card id whose ULID time is `ms`, as the broker's own ids are */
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

describe.skipIf(!fs.existsSync(CLI))('#app-link 2d: LocalLane.viewRows (fake endpoint, unsandboxed test seam)', () => {
  it('idle since the open when first listed later; waiting since the oldest card; working since the send; idle since the turn ended', async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-lview-')));
    const cwd = path.join(root, 'repo');
    const home = path.join(root, 'gnomon-home');
    fs.mkdirSync(cwd, { recursive: true });
    fs.mkdirSync(home);
    srv = await fakeOpenAI({ tools: true, script: [{ content: 'Slow.', delayMs: 1500 }] });
    const raised = Date.now() - 120_000;
    const cards: Array<{ cardId: string; hsid: string; state: string }> = [];
    const lane = rig(cwd, home, { raise: async () => ({}) as never, cards: () => cards as never });
    const before = Date.now();
    const s = (await lane.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd, model: 'local' }, async () => null))!;
    const opened = Date.now();
    await new Promise((r) => setTimeout(r, 400));
    const idle = lane.viewRows(Date.now()).rows.find((r) => r.hsid === s.hsid)!;
    expect(idle.viewState).toBe('idle');
    expect(idle.viewStateAt).toBeGreaterThanOrEqual(before);
    expect(idle.viewStateAt).toBeLessThanOrEqual(opened);

    cards.push({ cardId: cardIdAt(raised), hsid: s.hsid, state: 'pending' }, { cardId: cardIdAt(raised + 60_000), hsid: s.hsid, state: 'pending' });
    const waiting = lane.viewRows(Date.now()).rows.find((r) => r.hsid === s.hsid)!;
    expect(waiting.viewState).toBe('waiting');
    expect(waiting.viewStateAt).toBe(raised);
    cards.length = 0;

    const sendStart = Date.now();
    await lane.send(HUMAN, { hsid: s.hsid, text: 'hello' });
    const sent = Date.now();
    const working = lane.viewRows(Date.now()).rows.find((r) => r.hsid === s.hsid)!;
    expect(working.viewState).toBe('working');
    expect(working.viewStateAt).toBeGreaterThanOrEqual(sendStart);
    expect(working.viewStateAt).toBeLessThanOrEqual(sent);
    expect(await waitFor(() => lane.viewRows(Date.now()).rows.find((r) => r.hsid === s.hsid)?.viewState === 'idle', 15_000)).toBe(true);
    const done = lane.viewRows(Date.now()).rows.find((r) => r.hsid === s.hsid)!;
    expect(done.viewStateAt).toBeGreaterThanOrEqual(sent);
    expect(done.viewStateAt).toBeLessThanOrEqual(Date.now());
    await lane.stop(HUMAN, { hsid: s.hsid });
  }, 60_000);

  it('lists a live local session with its owner, keeps it as ended with its real end time, and lists one that ended before any call', async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-lview-')));
    const cwd = path.join(root, 'repo');
    const home = path.join(root, 'gnomon-home');
    fs.mkdirSync(cwd, { recursive: true });
    fs.mkdirSync(home);
    srv = await fakeOpenAI({ tools: true, script: [{ content: 'Hi.' }] });
    const lane = rig(cwd, home);
    expect(lane.viewRows(Date.now()).rows).toEqual([]);

    const s = (await lane.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd, model: 'local' }, async () => null))!;
    const live = lane.viewRows(Date.now()).rows.find((r) => r.hsid === s.hsid);
    expect(live).toMatchObject({ backend: 'local', owner: HUMAN, state: 'running', loop: false, turnInFlight: false, viewState: 'idle' });
    expect(live!.cwd).toBe(cwd);
    expect(live!.repoKey).toMatch(/^sha256:/);

    const before = Date.now();
    await lane.stop(HUMAN, { hsid: s.hsid });
    expect(await waitFor(() => lane.stateOf(s.hsid) === 'exited', 10_000)).toBe(true);
    const after = Date.now();
    const ended = lane.viewRows(Date.now()).rows.find((r) => r.hsid === s.hsid);
    expect(ended).toMatchObject({ state: 'exited', viewState: 'ended', backend: 'local' });
    expect(ended!.viewStateAt).toBeGreaterThanOrEqual(before);
    expect(ended!.viewStateAt).toBeLessThanOrEqual(after);
  }, 60_000);
});

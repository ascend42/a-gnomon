/**
 * 8.2:session-panel (T-2026-11-29-005), the kernel's two fields for the GUI's session sheet. Platform-independent:
 * temp dirs and an in-process fuse only (the spawn-time row is covered by the darwin session-panel-open test).
 *
 *   K1 gitBranch: the branch a session's folder is on, from its own git dir's HEAD (a worktree's `.git` file followed);
 *      null when detached, missing, or not a plain ref name. session.open{branch} carries it at spawn.
 *   K2 the fuse's per-session totals: every trusted budget.usage row of the session's permits, any day, with the
 *      backend's input/output split; rebuilt from the chain at boot (counted once); one user's sessions only.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BudgetFuse, type FuseRow, type ReserveRequest } from '../src/kernel/budget/index.js';
import { SoftwareEd25519Signer } from '../src/kernel/log/signer.js';
import { gitBranch } from '../src/kernel/manifest/layers.js';

const tmps: string[] = [];
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-panel-'));
  tmps.push(d);
  return d;
};
afterEach(() => {
  while (tmps.length) fs.rmSync(tmps.pop()!, { recursive: true, force: true });
});
const repoOn = (head: string): string => {
  const r = tmp();
  fs.mkdirSync(path.join(r, '.git'), { recursive: true });
  fs.writeFileSync(path.join(r, '.git', 'HEAD'), head);
  return r;
};

describe('K1: gitBranch (session.open{branch} at spawn)', () => {
  it('a branch HEAD names its branch, slashes kept', () => {
    expect(gitBranch(repoOn('ref: refs/heads/main\n'))).toBe('main');
    expect(gitBranch(repoOn('ref: refs/heads/fix/gnomon-session-panel\n'))).toBe('fix/gnomon-session-panel');
  });
  it('a linked worktree: the `.git` file is followed to the worktree’s own HEAD, never the main checkout’s', () => {
    const main = repoOn('ref: refs/heads/main\n');
    const wtGit = path.join(main, '.git', 'worktrees', 'panel');
    fs.mkdirSync(wtGit, { recursive: true });
    fs.writeFileSync(path.join(wtGit, 'HEAD'), 'ref: refs/heads/feat/panel\n');
    fs.writeFileSync(path.join(wtGit, 'commondir'), '../..\n');
    const wt = tmp();
    fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${wtGit}\n`);
    expect(gitBranch(wt)).toBe('feat/panel');
  });
  it('null when detached, not a branch ref, not a plain name, or no repo', () => {
    expect(gitBranch(repoOn(`${'a'.repeat(40)}\n`))).toBeNull();
    expect(gitBranch(repoOn('ref: refs/tags/v1\n'))).toBeNull();
    for (const bad of ['a..b', 'x y', 'x\u0007y', '/lead', 'trail/', `${'b'.repeat(201)}`]) expect(gitBranch(repoOn(`ref: refs/heads/${bad}\n`)), bad).toBeNull();
    expect(gitBranch(tmp())).toBeNull();
  });
});

describe('K2: the fuse’s per-session token totals (status.sessions.list[].usage)', () => {
  const HUMAN = 'p:abcdefgh/matt';
  const OTHER = 'p:abcdefgh/sam';
  const HS = 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZZ';
  const HS2 = 'hsid:v1:01HYYYYYYYYYYYYYYYYYYYYYYY';
  const KP = 'p:abcdefgh/kernel';
  const KEY = 'ed25519:kernelkey';
  const TRUST = { principals: [KP], isKernelKey: (k: string) => k === KEY };
  const t = { now: Date.UTC(2026, 10, 28, 10) };
  function fuseRig() {
    const rows: FuseRow[] = [];
    const fuse = new BudgetFuse({
      kernel: SoftwareEd25519Signer.generate('kernel'),
      logId: 'log:01HZZZZZZZZZZZZZZZZZZZZZZZ',
      log: async (kind, payload) => {
        const at = new Date(t.now).toISOString();
        rows.push({ kind, at, principal: KP, keyId: KEY, payload: JSON.parse(JSON.stringify(payload)) as Record<string, unknown> });
        return { at };
      },
      billing: { env: () => ({}), layers: () => [] },
      clock: () => t.now,
      lastEventTime: () => t.now,
    });
    return { fuse, rows };
  }
  const spawn = (user: string, session: string, backend: 'claude-code' | 'local' = 'claude-code'): ReserveRequest => ({ principal: user, principalClass: 'human', attended: true, kind: 'session.spawn', scope: { user, repo: 'repo:a', session }, backend, model: backend === 'local' ? 'qwen' : 'opus' });

  it('message charges and the result remainder add to tokens; the result’s split adds input and output; one user only', async () => {
    const r = fuseRig();
    const p = await r.fuse.reserve(spawn(HUMAN, HS));
    await r.fuse.recordStreamUsage({ source: 'turn.usage', permitId: p.permitId, hsid: HS, tokens: 900 });
    await r.fuse.recordStreamUsage({ source: 'turn.result', permitId: p.permitId, hsid: HS, tokens: 100, input: 940, output: 60 });
    const q = await r.fuse.reserve(spawn(OTHER, HS2, 'local'));
    await r.fuse.recordStreamUsage({ source: 'turn.result', permitId: q.permitId, hsid: HS2, tokens: 7, input: 5, output: 2 });
    expect(r.fuse.sessionUsage(HUMAN)).toEqual([{ hsid: HS, usage: { tokens: 1000, input: 940, output: 60 } }]);
    expect(r.fuse.sessionUsage(OTHER)).toEqual([{ hsid: HS2, usage: { tokens: 7, input: 5, output: 2 } }]);
    // the row carries the split (what restore reads)
    expect(r.rows.filter((x) => x.kind === 'budget.usage').map((x) => [x.payload.input, x.payload.output])).toEqual([[undefined, undefined], [940, 60], [5, 2]]);
  });

  it('a malformed split is refused whole (logged malformed, nothing counted)', async () => {
    const r = fuseRig();
    const p = await r.fuse.reserve(spawn(HUMAN, HS));
    for (const bad of [-1, 1.5, Number.NaN]) await r.fuse.recordStreamUsage({ source: 'turn.result', permitId: p.permitId, tokens: 10, input: bad, output: 0 });
    expect(r.fuse.sessionUsage(HUMAN)).toEqual([]);
    expect(r.rows.filter((x) => x.kind === 'budget.usage' && x.payload.malformed === true)).toHaveLength(3);
  });

  it('a restart rebuilds the totals from the chain, every day’s rows, counted once; an older row without a split adds tokens only', async () => {
    const a = fuseRig();
    t.now = Date.UTC(2026, 10, 26, 23); // two days ago
    const p = await a.fuse.reserve(spawn(HUMAN, HS));
    await a.fuse.recordStreamUsage({ source: 'turn.result', permitId: p.permitId, tokens: 500, input: 450, output: 50 });
    t.now = Date.UTC(2026, 10, 28, 10);
    await a.fuse.recordStreamUsage({ source: 'turn.usage', permitId: p.permitId, tokens: 40 });
    const b = fuseRig();
    b.fuse.restore(a.rows, TRUST);
    expect(b.fuse.sessionUsage(HUMAN)).toEqual(a.fuse.sessionUsage(HUMAN));
    expect(b.fuse.sessionUsage(HUMAN)).toEqual([{ hsid: HS, usage: { tokens: 540, input: 450, output: 50 } }]);
    // a forged row (not the kernel's key) is not counted
    const c = fuseRig();
    c.fuse.restore([...a.rows, { ...a.rows.find((x) => x.kind === 'budget.usage')!, keyId: 'ed25519:someone' }], TRUST);
    expect(c.fuse.sessionUsage(HUMAN)[0]!.usage.tokens).toBe(540);
  });
});

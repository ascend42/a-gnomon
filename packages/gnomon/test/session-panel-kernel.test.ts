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
import { execFileSync } from 'node:child_process';
import { BudgetFuse, SESSION_USAGE_LISTED, SESSION_USAGE_MAX, type FuseRow, type ReserveRequest } from '../src/kernel/budget/index.js';
import { SoftwareEd25519Signer } from '../src/kernel/log/signer.js';
import { branchFolder, gitBranch, gitHash, GIT_POINTER_MAX, readGitPointer } from '../src/kernel/manifest/layers.js';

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
    for (const bad of ['a..b', 'x y', 'x\u0007y', '/lead', 'trail/', '-rf', 'main.lock', `${'b'.repeat(201)}`]) expect(gitBranch(repoOn(`ref: refs/heads/${bad}\n`)), bad).toBeNull();
    expect(gitBranch(tmp())).toBeNull();
  });
});

// FIFOs, symlinks and modes are POSIX facts; on win32 those cases do not apply (the bound and the null still do)
const POSIX = path.sep === '/';
const ROOT = typeof process.getuid === 'function' && process.getuid() === 0;
describe('K1 Aegis I-1: the pointer reads are bounded and can never fail or stall an open', () => {
  it.skipIf(!POSIX)('a FIFO HEAD returns null at once (never blocks the kernel)', () => {
    const r = repoOn('');
    fs.rmSync(path.join(r, '.git', 'HEAD'));
    execFileSync('mkfifo', [path.join(r, '.git', 'HEAD')]);
    const t0 = Date.now();
    expect(gitBranch(r)).toBeNull();
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(() => readGitPointer(path.join(r, '.git', 'HEAD'))).toThrow(/not a regular file/);
  }, 5_000);
  it('a HEAD over the bound is refused, never read to its end (padding that would still match)', () => {
    expect(gitBranch(repoOn(`ref: refs/heads/main${' '.repeat(GIT_POINTER_MAX)}\n`))).toBeNull();
    expect(gitBranch(repoOn(`ref: refs/heads/main${' '.repeat(GIT_POINTER_MAX - 40)}\n`))).toBe('main');
  });
  it.skipIf(!POSIX)('a HEAD that is a symlink (to /dev/zero, or to a good file) is refused', () => {
    for (const target of ['/dev/zero', path.join(repoOn('ref: refs/heads/main\n'), '.git', 'HEAD')]) {
      const r = repoOn('');
      fs.rmSync(path.join(r, '.git', 'HEAD'));
      fs.symlinkSync(target, path.join(r, '.git', 'HEAD'));
      expect(gitBranch(r), target).toBeNull();
    }
  });
  it.skipIf(!POSIX || ROOT)('an unreadable .git file or HEAD is null, never a throw', () => {
    const wt = tmp();
    fs.writeFileSync(path.join(wt, '.git'), 'gitdir: /nowhere\n');
    fs.chmodSync(path.join(wt, '.git'), 0o000);
    expect(gitBranch(wt)).toBeNull();
    const r = repoOn('ref: refs/heads/main\n');
    fs.chmodSync(path.join(r, '.git', 'HEAD'), 0o000);
    expect(gitBranch(r)).toBeNull();
  });
  it.skipIf(!POSIX)('Aegis P-1: a FIFO commondir never blocks gitHash (it falls back to the git dir)', () => {
    const r = repoOn('ref: refs/heads/main\n');
    execFileSync('mkfifo', [path.join(r, '.git', 'commondir')]);
    const t0 = Date.now();
    expect(gitHash(r)).toMatch(/^sha256:/);
    expect(Date.now() - t0).toBeLessThan(1000);
  }, 5_000);
  it('branchFolder: a worktree only when it is an existing absolute directory; never falls back to cwd for a bad one', () => {
    const cwd = tmp();
    const wt = tmp();
    expect(branchFolder({ cwd })).toBe(cwd);
    expect(branchFolder({ cwd, worktree: wt })).toBe(wt);
    expect(branchFolder({ cwd, worktree: 'relative/wt' })).toBeNull();
    expect(branchFolder({ cwd, worktree: path.join(wt, 'gone') })).toBeNull();
    expect(branchFolder({ cwd: 'rel' })).toBeNull();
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

  it('Aegis N-2: the map is bounded (oldest go first) and a status read lists at most SESSION_USAGE_LISTED, newest last', () => {
    const hs = (i: number): string => `hsid:v1:01H${String(i).padStart(23, '0')}`;
    const at = new Date(t.now).toISOString();
    // the other user's one session is the oldest: the bound evicts it
    const rows: FuseRow[] = [
      { kind: 'permit.grant', at, principal: KP, keyId: KEY, payload: { permit: { permitId: 'permit:o', hsid: HS2, scope: { user: OTHER, repo: null, loop: null, session: HS2 }, backend: 'claude-code', model: 'opus' } } },
      { kind: 'budget.usage', at, principal: KP, keyId: KEY, payload: { permitId: 'permit:o', hsid: HS2, source: 'turn.result', tokens: 3, usd: 0, user: OTHER } },
    ];
    for (let i = 0; i < SESSION_USAGE_MAX + 5; i++) {
      const id = `permit:${i}`;
      rows.push({ kind: 'permit.grant', at: new Date(t.now).toISOString(), principal: KP, keyId: KEY, payload: { permit: { permitId: id, hsid: hs(i), scope: { user: HUMAN, repo: null, loop: null, session: hs(i) }, backend: 'claude-code', model: 'opus' } } });
      rows.push({ kind: 'budget.usage', at: new Date(t.now).toISOString(), principal: KP, keyId: KEY, payload: { permitId: id, hsid: hs(i), source: 'turn.result', tokens: 2, usd: 0, user: HUMAN } });
    }
    const b = fuseRig();
    b.fuse.restore(rows, TRUST);
    const listed = b.fuse.sessionUsage(HUMAN);
    expect(listed).toHaveLength(SESSION_USAGE_LISTED);
    expect(listed[listed.length - 1]!.hsid).toBe(hs(SESSION_USAGE_MAX + 4));
    expect(listed.some((x) => x.hsid === hs(0))).toBe(false);
    expect(b.fuse.sessionUsage(OTHER)).toEqual([]); // evicted by the bound
  });
});

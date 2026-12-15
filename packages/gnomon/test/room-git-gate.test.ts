// @gnomon-platform: darwin, linux
/**
 * #repo-room G-ROOM-08, the loop land half (spec §3.10 "Where the kernel acts on another participant's lease";
 * 8.3:linked-sessions slice 11): the REAL land mechanics (git/land.ts `landCommit`, through loops/land.ts
 * `LoopLander`) on a real repository with a commit parked by the real scratch, asked through the real RoomService.
 *   - a land into a lane under a foreign enforced `git` lease waits with `loop.land.waiting{reason:'leased'}` and
 *     lands nothing; the holder is then held back; when the lease ends, the land goes through;
 *   - a landed path inside a path lease the HUMAN enforced waits the same way; an advisory path lease does not;
 *   - the wait's detail names the holder by its hsid tail or human-set name and never a path.
 * The git verb half and the hold-back rules are in test/room-gate.test.ts (platform-neutral).
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createScratch, parkScratch, removeScratch } from '../src/kernel/git/scratch.js';
import { LoopLander, type LandJob } from '../src/kernel/loops/land.js';
import { effectiveAutonomy } from '../src/kernel/loops/strictness-cap.js';
import { removeTree } from '../src/kernel/manifest/index.js';
import { hsidTail } from '../src/kernel/room/index.js';
import { HAVE_GIT, MIN, serviceRig, type ServiceRig } from './room-service-rig.js';

const tmps: string[] = [];
const rigs: ServiceRig[] = [];
afterEach(async () => {
  for (const r of rigs.splice(0)) await r.cleanup();
  while (tmps.length) removeTree(tmps.pop()!);
});
const tmp = (prefix: string): string => {
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tmps.push(d);
  return d;
};
const GENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=Matt', '-c', 'user.email=matt@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', env: GENV });
const CONN = 'conn:01JZ0000000000000000000001';
const HASH = `sha256:${'c'.repeat(64)}`;
type Json = Record<string, unknown>;
const granted = (c: { fence: { json: Json } | null }): Array<{ leaseId: string; state: string }> => (c.fence!.json.granted ?? []) as never;

function repo(): string {
  const root = tmp('gnomon-roomland-');
  git(root, 'init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(root, 'README.md'), 'readme\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'init');
  return root;
}
/** Park a loop commit that rewrites src/a.ts, and the job that lands it. */
function parked(home: string, root: string, runId: string): LandJob {
  const s = createScratch({ home, repo: root, loopId: 'fixer', runId });
  try {
    fs.writeFileSync(path.join(s.tree, 'src', 'a.ts'), `export const a = '${runId}';\n`);
    const p = parkScratch(s, { home, message: 'fix(#gnomon): green', loopTrailer: 'fixer@cccccccc' })!;
    return { key: 'repo/rk/fixer', loopId: 'fixer', scope: 'repo', repoKey: 'rk', repo: root, runId, parkRepo: p.parkRepo, ref: `refs/gnomon/loops/fixer/${runId}`, parkedSha: p.sha, baseSha: s.headSha, headRef: s.headRef!, contentHash: HASH, message: 'fix: a', maxWaitMin: 60, how: 'auto', notifyLanded: false } as LandJob;
  } finally {
    removeScratch(s);
  }
}
function lander(home: string, r: ServiceRig): { lander: LoopLander; rows: Array<{ kind: string; payload: Json }> } {
  const rows: Array<{ kind: string; payload: Json }> = [];
  const l = new LoopLander({
    home, kernelPrincipal: 'p:abcdefgh/kernel',
    append: async (kind, payload) => void rows.push({ kind, payload }),
    registry: {
      entry: () => ({ key: 'repo/rk/fixer', repoKey: 'rk', compiled: { autonomy: 'act' } }) as never,
      entries: () => [],
      canRun: () => ({ ok: true }) as never,
      trustOf: () => ({ contentHash: HASH, by: 'p:abcdefgh/matt', cardId: 'card:01HZZZZZZZZZZZZZZZZZZZZZZZ' }) as never,
      authoredBy: () => 'file' as never,
    },
    effective: (e) => effectiveAutonomy({ autonomy: (e.compiled as { autonomy?: never })?.autonomy }, { level: 'L0', mode: 'auto-edits' }),
    isHeld: () => false,
    // the room, as lifecycle/daemon.ts wires it through loops/wire.ts and the runner
    leased: (repoTop, paths) => r.service.landGate(repoTop, paths),
    timer: () => () => undefined,
  } as never);
  return { lander: l, rows };
}
const waits = (rows: Array<{ kind: string; payload: Json }>): Json[] => rows.filter((x) => x.kind === 'loop.land.waiting').map((x) => x.payload);

describe.skipIf(!HAVE_GIT)('G-ROOM-08: loop land under another session\'s lease (real git)', () => {
  it('a foreign enforced git lease makes the land wait leased; the holder is held back; the land goes through when the lease ends', async () => {
    const root = repo();
    const home = tmp('gnomon-roomland-home-');
    const r = serviceRig();
    rigs.push(r);
    const a = await r.session(root);
    const job = parked(home, root, 'lr-git');
    const tip = git(root, 'rev-parse', 'HEAD').trim();
    expect(granted(await r.call(a, 'gnomon_lease', { targets: [{ resource: 'git' }], ttlMin: 2 }))[0]!.state).toBe('enforced');
    const { lander: l, rows } = lander(home, r);
    const out = await l.request(job);
    expect(out).toMatchObject({ landed: false, state: 'waiting', reason: 'leased' });
    expect(waits(rows)).toEqual([{ loopId: 'fixer', runId: 'lr-git', reason: 'leased', detail: expect.stringMatching(new RegExp(`^session ${hsidTail(a)} holds the git lease on the main checkout until \\d\\d:\\d\\d UTC$`)) }]);
    // nothing landed: the ref, the file and the index lock are as they were
    expect(git(root, 'rev-parse', 'HEAD').trim()).toBe(tip);
    expect(fs.readFileSync(path.join(root, 'src', 'a.ts'), 'utf8')).toBe('export const a = 1;\n');
    expect(fs.existsSync(path.join(root, '.git', 'index.lock'))).toBe(false);
    expect(git(root, 'status', '--porcelain')).toBe('');
    // the wait held the holder back: it cannot renew past expiresAt
    expect((await r.call(a, 'gnomon_lease', { targets: [{ resource: 'git' }], ttlMin: 10 })).fence!.json).toMatchObject({ ok: false, refused: 'lease-cooldown' });
    // the lease ends: the next attempt lands
    r.advance(2 * MIN + 1000);
    await r.service.tick();
    await l.nudge();
    expect(rows.filter((x) => x.kind === 'loop.landed').map((x) => x.payload.phase)).toEqual(['intent', 'done']);
    expect(fs.readFileSync(path.join(root, 'src', 'a.ts'), 'utf8')).toBe("export const a = 'lr-git';\n");
    expect(waits(rows)).toHaveLength(1);
  });

  it('a landed path inside a path lease the human enforced waits; an advisory lease on it does not', async () => {
    const root = repo();
    const home = tmp('gnomon-roomland-home-');
    const r = serviceRig();
    rigs.push(r);
    const a = await r.session(root);
    r.names.set(a, 'Payments rework');
    const lease = granted(await r.call(a, 'gnomon_lease', { targets: [{ path: 'src/' }], ttlMin: 30 }))[0]!;
    // advisory: the land is not held back by it
    expect(r.service.landGate(root, ['src/a.ts'])).toBeNull();
    for (const row of r.service.engine.enforce(lease.leaseId, CONN).rows) await r.kernelRow(row.kind, row.payload, row.session);
    // a land that touches nothing under the lease is not held back either
    expect(r.service.landGate(root, ['README.md'])).toBeNull();
    const { lander: l, rows } = lander(home, r);
    const out = await l.request(parked(home, root, 'lr-path'));
    expect(out).toMatchObject({ landed: false, state: 'waiting', reason: 'leased' });
    const detail = String(waits(rows)[0]!.detail);
    expect(detail).toBe('1 landed path is inside a lease of Payments rework that the human enforced on the main checkout');
    expect(detail).not.toContain('a.ts');
    expect(fs.readFileSync(path.join(root, 'src', 'a.ts'), 'utf8')).toBe('export const a = 1;\n');
    expect(fs.existsSync(path.join(root, '.git', 'index.lock'))).toBe(false);
    // the human's lease ends with its holder: the land goes through
    await r.service.left(a, 'exited');
    await l.nudge();
    expect(fs.readFileSync(path.join(root, 'src', 'a.ts'), 'utf8')).toBe("export const a = 'lr-path';\n");
  });
});

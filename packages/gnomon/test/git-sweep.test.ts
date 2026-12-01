/**
 * #git-sweep (8.2.4 D4 §4a sweep): status -z parsing, prefix mapping and the baseline diff (pure), plus one run of the
 * impure helper against a throwaway repo under os.tmpdir() (skipped when git is missing).
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { gitSweepPaths, hashPaths, parseNameOnlyZ, parseStatusZ, statusPaths, sweepDiff, sweepGitEnv, underPrefix } from '../src/kernel/supervisor/git-sweep.js';

const H1 = `sha256:${'1'.repeat(64)}`;
const H2 = `sha256:${'2'.repeat(64)}`;

describe('#git-sweep: pure', () => {
  it('parses porcelain v1 -z: modified, untracked, renames (target then source), deletions; drops ignored', () => {
    const out = [' M src/a.ts', '?? new file.txt', 'R  b2.ts', 'b.ts', ' D gone.ts', '!! ignored.log', 'A  odd\nname.ts', ''].join('\0');
    expect(parseStatusZ(out)).toEqual([
      { xy: ' M', path: 'src/a.ts' },
      { xy: '??', path: 'new file.txt' },
      { xy: 'R ', path: 'b2.ts', from: 'b.ts' },
      { xy: ' D', path: 'gone.ts' },
      { xy: 'A ', path: 'odd\nname.ts' },
    ]);
    expect(statusPaths(parseStatusZ(out))).toEqual(['src/a.ts', 'new file.txt', 'b2.ts', 'odd\nname.ts']);
    expect(parseStatusZ('')).toEqual([]);
    expect(parseNameOnlyZ('a.ts\0dir/b.ts\0')).toEqual(['a.ts', 'dir/b.ts']);
  });

  it('maps repo-top paths under the root prefix', () => {
    expect(underPrefix(['pkg/a.ts', 'pkg/sub/b.ts', 'other/c.ts'], 'pkg/')).toEqual(['a.ts', 'sub/b.ts']);
    expect(underPrefix(['a.ts'], '')).toEqual(['a.ts']);
  });

  it('sweepDiff: a new or changed hash is a write; a pre-taint dirty file unchanged is not; gone files are not', () => {
    const base = new Map<string, string | null>([['dirty-before.ts', H1], ['edited.ts', H1]]);
    const cur = new Map<string, string | null>([['dirty-before.ts', H1], ['edited.ts', H2], ['new.ts', H1], ['gone.ts', null]]);
    const { changed, next } = sweepDiff(base, cur);
    expect(changed).toEqual([{ path: 'edited.ts', postHash: H2 }, { path: 'new.ts', postHash: H1 }]);
    expect(sweepDiff(next, cur).changed).toEqual([]);
    // a file that went clean keeps its hash in the baseline: dirty again with the same bytes is no new write
    const again = sweepDiff(sweepDiff(next, new Map()).next, new Map([['edited.ts', H2]]));
    expect(again.changed).toEqual([]);
  });

  it('git runs with the anchored config and no optional locks', () => {
    const env = sweepGitEnv({});
    expect(env.GIT_OPTIONAL_LOCKS).toBe('0');
    const keys = Object.entries(env).filter(([k]) => k.startsWith('GIT_CONFIG_KEY_')).map(([, v]) => v);
    expect(keys).toEqual(expect.arrayContaining(['core.fsmonitor', 'core.hooksPath', 'credential.helper']));
    expect(Number(env.GIT_CONFIG_COUNT)).toBe(keys.length);
  });
});

const hasGit = (() => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!hasGit)('#git-sweep: the git helper (a throwaway repo)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-sweep-'));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...a: string[]): string => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' });

  it('lists tracked changes and untracked files under the root, not ignored ones, and commits since the anchor', async () => {
    git('init', '-q');
    fs.mkdirSync(path.join(dir, 'pkg'));
    fs.writeFileSync(path.join(dir, '.gitignore'), '*.log\n');
    fs.writeFileSync(path.join(dir, 'pkg', 'a.ts'), 'a\n');
    fs.writeFileSync(path.join(dir, 'top.ts'), 't\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'init');
    const anchor = git('rev-parse', 'HEAD').trim();
    fs.writeFileSync(path.join(dir, 'pkg', 'a.ts'), 'changed\n');
    fs.writeFileSync(path.join(dir, 'pkg', 'new.ts'), 'n\n');
    fs.writeFileSync(path.join(dir, 'pkg', 'x.log'), 'ignored\n');
    fs.writeFileSync(path.join(dir, 'top.ts'), 'committed\n');
    git('commit', '-q', '-am', 'by the session');
    expect(await gitSweepPaths(dir)).toEqual(['pkg/new.ts']);
    expect(await gitSweepPaths(dir, { anchorHead: anchor })).toEqual(['pkg/a.ts', 'pkg/new.ts', 'top.ts']);
    expect(await gitSweepPaths(path.join(dir, 'pkg'), { anchorHead: anchor })).toEqual(['a.ts', 'new.ts']);
    const h = await hashPaths(dir, ['pkg/new.ts', 'missing.ts']);
    expect(h.get('pkg/new.ts')).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(h.get('missing.ts')).toBeNull();
    expect(await gitSweepPaths(path.join(os.tmpdir(), 'gn-sweep-no-such-dir'))).toBeNull();
  });
});

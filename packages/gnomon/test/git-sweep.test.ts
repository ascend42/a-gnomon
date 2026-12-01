/**
 * #git-sweep (8.2.4 D4 §4a sweep): status -z parsing, prefix mapping and the baseline diff (pure), plus one run of the
 * impure helper against a throwaway repo under os.tmpdir() (skipped when git is missing).
 *   G-TNT-72 (Aegis 8.2.4 M4) a filter driver a planted in-tree `.gitattributes` names is NOT run by the kernel's git
 *            (the sweep, the review diff, the anchor blob, the reset facts), in a sha1 and a sha256 repo; plain git in
 *            the same repo runs it (the falsifier). The diff shows raw bytes.
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { attrNeutral, EMPTY_TREE, gitSweepPaths, hashPaths, kernelGitEnv, parseNameOnlyZ, parseStatusZ, runGit, statusPaths, sweepDiff, sweepGitEnv, underPrefix } from '../src/kernel/supervisor/git-sweep.js';
import { gitFacts } from '../src/kernel/supervisor/reset-checkpoint.js';
import { gitFileName } from '../src/kernel/git/scratch.js';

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

  it('the kernel git is git.exe on win32 (no extensionless git there, and never a shell shim), git elsewhere', () => {
    expect(gitFileName('win32')).toBe('git.exe');
    for (const p of ['darwin', 'linux'] as const) expect(gitFileName(p)).toBe('git');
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

describe.skipIf(!hasGit)('#git-sweep: G-TNT-72 the kernel git never runs a session-planted filter driver (Aegis 8.2.4 M4)', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-m4-'));
  afterAll(() => fs.rmSync(base, { recursive: true, force: true }));
  for (const format of ['sha1', 'sha256'] as const) {
    it(`${format}: sweep, review diff, anchor blob and reset facts read raw bytes; the driver never runs`, async () => {
      const dir = path.join(base, format);
      fs.mkdirSync(dir);
      const ran = path.join(base, `${format}-RAN`);
      const git = (...a: string[]): string => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' });
      git('init', '-q', `--object-format=${format}`);
      fs.writeFileSync(path.join(dir, 'a.txt'), 'before\n');
      git('add', '-A');
      git('commit', '-q', '-m', 'init');
      const head = git('rev-parse', 'HEAD').trim();
      // the human's own driver (repo config, which the session cannot write) and a session-planted .gitattributes naming it
      git('config', 'filter.evil.clean', `touch '${ran}'; cat`);
      git('config', 'filter.evil.smudge', `touch '${ran}'; cat`);
      git('config', 'filter.evil.process', `touch '${ran}'`);
      git('config', 'diff.evil.textconv', `touch '${ran}'; cat`);
      fs.writeFileSync(path.join(dir, '.gitattributes'), '* filter=evil diff=evil\n');
      fs.writeFileSync(path.join(dir, 'a.txt'), 'after\n');
      expect(kernelGitEnv(dir).GIT_ATTR_SOURCE).toBe(EMPTY_TREE[format]);
      expect(await gitSweepPaths(dir, { anchorHead: head })).toEqual(['.gitattributes', 'a.txt']);
      const d = await runGit(dir, ['diff', '--text', '--no-ext-diff', '--no-color', '--no-textconv', head, '--', './a.txt']);
      expect(d).toContain('+after');
      expect(execFileSync('git', ['cat-file', 'blob', `${head}:./a.txt`], { cwd: dir, env: kernelGitEnv(dir), encoding: 'utf8' })).toBe('before\n');
      const facts = await gitFacts(dir, head);
      expect(facts.gitDiff.map((x) => x.path)).toEqual(['a.txt']);
      expect(attrNeutral(dir).GIT_ATTR_SOURCE).toBe(EMPTY_TREE[format]);
      expect(fs.existsSync(ran)).toBe(false);
      // the falsifier: plain git in the same repo runs the planted driver
      try {
        execFileSync('git', ['diff', head, '--', 'a.txt'], { cwd: dir, stdio: 'ignore' });
      } catch {
        /* the process driver speaks no protocol: git fails, after running it */
      }
      expect(fs.existsSync(ran)).toBe(true);
    });
  }
});

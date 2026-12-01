/**
 * #read-detect (8.2.4 D4 §4b, decision F7): Grep output parsing, Bash reader operands and git content commands.
 * Pure; paths the code joins are built with path.join so the test holds on every platform.
 */
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { bashReaderOperands, gitContentScope, grepContentPaths } from '../src/kernel/supervisor/read-detect.js';

const HOME = path.join(os.tmpdir(), 'gn-home');
const ABS = path.join(os.tmpdir(), 'gn-rd', 'abs.txt');

describe('#read-detect: Grep', () => {
  it('files_with_matches, count and an empty result carry no file text', () => {
    expect(grepContentPaths('src/a.ts\nsrc/b.ts', { pattern: 'x' })).toEqual({ kind: 'none' });
    expect(grepContentPaths('src/a.ts:3', { pattern: 'x', output_mode: 'count' })).toEqual({ kind: 'none' });
    expect(grepContentPaths('  \n', { pattern: 'x', output_mode: 'content' })).toEqual({ kind: 'none' });
  });

  it('content lines give every possible path prefix, numbered context lines included', () => {
    const out = ['src/a-1-b.ts:3:const x = 1;', 'src/c.ts-4-// context', '--', 'src/c.ts:5:y: 2'].join('\n');
    const r = grepContentPaths(out, { pattern: 'x', output_mode: 'content', '-C': 1 });
    if (r.kind !== 'content') throw new Error('kind');
    expect(r.candidates).toEqual(expect.arrayContaining(['src/a-1-b.ts', 'src/c.ts']));
    expect(r.scope).toBeNull();
  });

  it('absolute paths (a drive letter too) are candidates', () => {
    const r = grepContentPaths(`${ABS}:12:secret`, { pattern: 's', output_mode: 'content' });
    if (r.kind !== 'content') throw new Error('kind');
    expect(r.candidates).toContain(ABS);
    const w = grepContentPaths('C:\\repo\\a.ts:1:x', { pattern: 'x', output_mode: 'content' });
    expect(w.kind === 'content' && w.candidates.includes('C:\\repo\\a.ts')).toBe(true);
  });

  it('a single searched file prints no prefix: input.path is the candidate; unparseable output falls back to the scope', () => {
    const one = grepContentPaths('plain line\nanother', { pattern: 'l', output_mode: 'content', path: 'docs/a.md', '-n': false });
    expect(one).toEqual({ kind: 'content', candidates: ['docs/a.md'], scope: 'docs/a.md' });
    const none = grepContentPaths('plain line', { pattern: 'l', output_mode: 'content', '-n': false });
    expect(none).toEqual({ kind: 'content', candidates: [], scope: '' });
  });

  it('unnumbered context lines split on every dash only when context was asked for', () => {
    const r = grepContentPaths('my-file.ts-ctx line', { pattern: 'x', output_mode: 'content', '-n': false, '-A': 2 });
    expect(r.kind === 'content' && r.candidates.includes('my-file.ts')).toBe(true);
  });
});

describe('#read-detect: Bash readers', () => {
  it('the listed readers give their file operands; options are skipped', () => {
    for (const c of ['cat a.txt', 'head -n 5 a.txt', 'tail -f a.txt', 'less a.txt', 'more a.txt', 'bat a.txt', 'nl a.txt', 'xxd a.txt', 'od -c a.txt', 'strings a.txt', 'sort a.txt', 'uniq a.txt', 'cut -d, -f1 a.txt', 'column -t a.txt', 'jq . a.txt', 'yq .x a.txt', "sed -n '1,5p' a.txt", "awk '{print}' a.txt", '/bin/cat a.txt', 'CAT a.txt']) {
      const r = bashReaderOperands(c);
      expect(r.paths, c).toContain('a.txt');
      expect(r.opaque, c).toBe(false);
    }
    expect(bashReaderOperands('diff a.txt b.txt').paths).toEqual(expect.arrayContaining(['a.txt', 'b.txt']));
    expect(bashReaderOperands('cat -- -odd.txt').paths).toContain('-odd.txt');
  });

  it('grep and rg: the pattern is not a path; rg (and grep -r) with no path read the cwd; -l and -c carry no text', () => {
    expect(bashReaderOperands('grep foo a.txt').paths).toEqual(['a.txt']);
    expect(bashReaderOperands('grep -e foo a.txt b.txt').paths).toEqual(['a.txt', 'b.txt']);
    expect(bashReaderOperands('rg -A 3 foo').paths).toEqual(['.']);
    expect(bashReaderOperands('grep -rn foo').paths).toEqual(['.']);
    expect(bashReaderOperands('grep foo').paths).toEqual([]);
    expect(bashReaderOperands('rg -l foo src').paths).toEqual([]);
    expect(bashReaderOperands('grep -c foo a.txt').paths).toEqual([]);
  });

  it('non-readers, pipes, lists, subshells and substitutions', () => {
    expect(bashReaderOperands('npm test && echo done').paths).toEqual([]);
    expect(bashReaderOperands('ls src | grep foo').paths).toEqual([]);
    expect(bashReaderOperands('(cat a.txt); echo "$(head b.txt)"').paths).toEqual(['a.txt', 'b.txt']);
    expect(bashReaderOperands('echo "$(< c.txt)"').paths).toEqual(['c.txt']);
    expect(bashReaderOperands('sort < d.txt').paths).toEqual(['d.txt']);
  });

  it('cd, wrappers, sh -c and eval are followed', () => {
    expect(bashReaderOperands('cd src && cat a.ts').paths).toEqual([path.join('src', 'a.ts')]);
    expect(bashReaderOperands(`cd ${JSON.stringify(path.dirname(ABS))} && cat abs.txt`).paths).toEqual([ABS]);
    expect(bashReaderOperands('env FOO=1 nice -n 5 cat a.txt').paths).toEqual(['a.txt']);
    expect(bashReaderOperands("bash -c 'cat a.txt'").paths).toEqual(['a.txt']);
    expect(bashReaderOperands("eval cat a.txt").paths).toEqual(['a.txt']);
    expect(bashReaderOperands('(cd src && cat a.ts); cat b.ts').paths).toEqual([path.join('src', 'a.ts'), 'b.ts']);
  });

  it('a glob gives its literal directory; a brace expands; ~ needs home', () => {
    expect(bashReaderOperands('cat src/*.ts').paths).toEqual(['src']);
    expect(bashReaderOperands('cat *.md').paths).toEqual(['.']);
    expect(bashReaderOperands('cat {a,b}.txt').paths).toEqual(['a.txt', 'b.txt']);
    expect(bashReaderOperands('cat ~/notes.md', { home: HOME }).paths).toEqual([`${HOME}/notes.md`]);
    expect(bashReaderOperands('cat ~/notes.md').opaque).toBe(true);
  });

  it('opaque: a variable or substitution operand, xargs or find -exec into a reader, an unknown cd', () => {
    expect(bashReaderOperands('cat "$F"').opaque).toBe(true);
    expect(bashReaderOperands('cat $(ls)').opaque).toBe(true);
    expect(bashReaderOperands('find . -name x | xargs cat').opaque).toBe(true);
    expect(bashReaderOperands('find . -exec cat {} \\;').opaque).toBe(true);
    expect(bashReaderOperands('find . -exec cat {} ;').opaque).toBe(true);
    expect(bashReaderOperands('cd "$D" && cat a.txt').opaque).toBe(true);
    expect(bashReaderOperands('echo "$HOME"').opaque).toBe(false);
  });

  it('a command the parser refuses is token-scanned', () => {
    const r = bashReaderOperands('if true; then cat a.txt; fi');
    expect(r.paths).toContain('a.txt');
  });
});

describe('#read-detect: git content commands', () => {
  const exists = new Set(['src', 'src/a.ts', 'a.ts']);
  const isPath = (_cwd: string | null, arg: string): boolean => exists.has(arg);

  it('diff: the whole repo, or the pathspec; stat-only flags carry no text', () => {
    expect(gitContentScope('git diff').hits).toEqual([{ sub: 'diff', cwd: '', repoWide: true, paths: [], topPaths: [] }]);
    expect(gitContentScope('git diff -- src/a.ts').hits[0]).toMatchObject({ repoWide: false, paths: ['src/a.ts'] });
    expect(gitContentScope('git diff HEAD~1 src', { isPath }).hits[0]).toMatchObject({ repoWide: false, paths: ['src'] });
    expect(gitContentScope('git diff HEAD~1', { isPath }).hits[0]).toMatchObject({ repoWide: true });
    // no isPath: a positional could be a revision, so the whole repo
    expect(gitContentScope('git diff src').hits[0]).toMatchObject({ repoWide: true });
    expect(gitContentScope('git diff --stat').hits).toEqual([]);
    expect(gitContentScope('git diff --stat -p').hits).toHaveLength(1);
    expect(gitContentScope("git diff -- 'src/*.ts'").hits[0]).toMatchObject({ paths: ['src'] });
    expect(gitContentScope("git diff -- ':!docs'").hits[0]).toMatchObject({ repoWide: true });
  });

  it('log only with -p / --patch / -L; plain log and status carry no file text', () => {
    expect(gitContentScope('git log --oneline').hits).toEqual([]);
    expect(gitContentScope('git status').hits).toEqual([]);
    expect(gitContentScope('git log -p').hits[0]).toMatchObject({ sub: 'log', repoWide: true });
    expect(gitContentScope('git log --patch -n 3 -- a.ts').hits[0]).toMatchObject({ repoWide: false, paths: ['a.ts'] });
    expect(gitContentScope('git log -L 1,5:src/a.ts').hits[0]).toMatchObject({ repoWide: false, paths: ['src/a.ts'] });
  });

  it('show: a commit is the whole repo; rev:path is a top path; -s carries no text', () => {
    expect(gitContentScope('git show').hits[0]).toMatchObject({ repoWide: true });
    expect(gitContentScope('git show HEAD:src/a.ts').hits[0]).toMatchObject({ repoWide: false, topPaths: ['src/a.ts'] });
    expect(gitContentScope('git show HEAD:./a.ts').hits[0]).toMatchObject({ paths: ['./a.ts'] });
    expect(gitContentScope('git show :0:src/a.ts').hits[0]).toMatchObject({ topPaths: ['src/a.ts'] });
    expect(gitContentScope('git show HEAD -- a.ts').hits[0]).toMatchObject({ repoWide: false, paths: ['a.ts'] });
    expect(gitContentScope('git show -s HEAD').hits).toEqual([]);
    expect(gitContentScope('git cat-file -p HEAD:a.ts').hits[0]).toMatchObject({ topPaths: ['a.ts'] });
  });

  it('blame names its file; stash show is the whole repo; grep reads the cwd subtree or its pathspec', () => {
    expect(gitContentScope('git blame -L 1,3 src/a.ts').hits[0]).toMatchObject({ sub: 'blame', paths: ['src/a.ts'] });
    expect(gitContentScope('git stash show -p').hits[0]).toMatchObject({ sub: 'stash show', repoWide: true });
    expect(gitContentScope('git stash show --stat').hits).toEqual([]);
    expect(gitContentScope('git stash list').hits).toEqual([]);
    expect(gitContentScope('git grep foo').hits[0]).toMatchObject({ sub: 'grep', paths: ['.'] });
    expect(gitContentScope('git grep -e foo -- src').hits[0]).toMatchObject({ paths: ['src'] });
    expect(gitContentScope('git grep -l foo').hits).toEqual([]);
  });

  it('-C and cd set the hit cwd; --git-dir makes it unknown; wrappers and sh -c are followed', () => {
    expect(gitContentScope('git -C sub diff').hits[0]!.cwd).toBe('sub');
    expect(gitContentScope('cd pkg && git -C sub diff').hits[0]!.cwd).toBe(path.join('pkg', 'sub'));
    expect(gitContentScope('git --git-dir=x/.git diff').hits[0]!.cwd).toBeNull();
    expect(gitContentScope('git --no-pager -c core.pager=cat log -p').hits[0]).toMatchObject({ sub: 'log' });
    expect(gitContentScope("sh -c 'git diff'").hits).toHaveLength(1);
    expect(gitContentScope('ls | xargs git diff').opaque).toBe(true);
  });
});

/** Aegis S1 (#command-words): what a shell command's words settle, and what they do not. The forms run through the real supervisor in net-run-session.test.ts. */
import { describe, expect, it } from 'vitest';
import { climbsOut, commandWords, shellPieces } from '../src/kernel/supervisor/command-words.js';

describe('#command-words', () => {
  it('names: quotes dropped, operators split, and the values attached to a flag, a variable or a prefix', () => {
    const has = (command: string, name: string): void => expect(commandWords(command).names, command).toContain(name);
    for (const c of ['sh "x.sh"', "sh 'x.sh'", 'sh x.sh;', '(sh x.sh)', 'sh<x.sh', 'sh 2>x.sh', 'a|x.sh', 'sh "x".sh', "sh x''.sh", 'F=x.sh a', 'F="x.sh" a', '--f=x.sh', 'O=--r=x.sh a', '-fx.sh', '@x.sh', 'a:x.sh', 'a,x.sh']) has(c, 'x.sh');
    has('sh "a;b.sh"', 'a;b.sh');
    has('sh a="b.sh"', 'a=b.sh');
    has('--f=a:b.sh', 'a:b.sh');
    expect(commandWords('npm install -v --save').names).toEqual(['npm', 'install', '-v', '--save']);
    for (const c of ['sh -- -x.sh', 'sh<-x.sh', 'F=-x.sh a']) has(c, '-x.sh'); // a file named like a flag
    expect(shellPieces('sed -i s/a/b/ "x y";(z)')).toEqual(['sed', '-i', 's/a/b/', 'x', 'y', 'z']);
  });

  it('unsettled: whatever the shell would expand, unquote around a blank, or read from another folder', () => {
    for (const c of ['a "b c"', "a 'b;c'", 'a "b', `a "it's"`, 'a *', 'a b?', 'a [b]', 'a {b,c}', 'a {1..3}', 'a $b', 'a `b`', 'a\\ b', 'a ~/b', 'A=~/b c', 'a b:~/c', 'cd a', 'a;cd b', 'pushd a', 'popd', 'git -C a b', 'git -Ca b', 'env --chdir=a b', 'npm --prefix a b', 'a <<X', 'a <<<b', 'sh -c b', 'bash -lc b', '/bin/zsh -ec b', 'eval b', 'a | xargs b', 'a b(c|d)', 'a (b|c)d', 'a b<1-2>', 'a =b', 'a\u00a0b', 'a\rb', 'a\u2028b', 'a b/../c', 'a ./b/../c', 'a /b/..', 'a --f=b/../c', 'a ../b/../c']) expect(commandWords(c).unsettled, JSON.stringify(c)).toBe(true);
    for (const c of ['npm install', 'git push', 'node build.js', 'FOO=1 npm test', 'FOO="a" npm test', 'git commit -m "fix"', 'git rebase HEAD~1', 'curl -sS https://a.io/x', 'a && b || c; d | e > f 2>&1', '(a)', 'a\n\tb', 'npm ci', 'go test -race', 'find . -name a -exec b {} +', 'pip install a==1.0', 'git push origin a:b', 'git diff a..b', 'git diff a/b..c/d', 'go test ./...', 'a ../b', 'a ../../b', 'a ./../b', 'a ..']) expect(commandWords(c).unsettled, c).toBe(false);
  });

  it('climbsOut: a path that starts by leaving the folder it is read from', () => {
    for (const w of ['..', '../a', './../a', '../../a']) expect(climbsOut(w), w).toBe(true);
    for (const w of ['a', './a', 'a/../b', '/../a', 'a..b', '...', './...', '..a/b', '']) expect(climbsOut(w), w).toBe(false);
  });

  it('is linear: a command of the largest size, made of any one of these, is split at once', () => {
    for (const unit of ['a', '{', '{a', '<1', '(', ')', "'", '"a"', '=', ':', '~', '-c ', 'a=b:', '@,', '../', 'a/', '-']) {
      const time = (n: number): number => {
        const c = unit.repeat(Math.ceil(n / unit.length));
        const t = process.hrtime.bigint();
        commandWords(c);
        return Number(process.hrtime.bigint() - t) / 1e6;
      };
      time(16_000);
      expect(time(320_000), JSON.stringify(unit)).toBeLessThan(1_500);
    }
  });
});

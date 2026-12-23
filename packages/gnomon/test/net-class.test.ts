/**
 * #net-class (taint arc §1a, Aegis 3a): which Bash commands bring outside text in. PURE and Windows-safe: strings
 * only, no filesystem, no process, no platform branch.
 */
import { describe, expect, it } from 'vitest';
import { hostOf, netClassOf, normGitUrl, tokenScan, type NetClassContext } from '../src/kernel/supervisor/net-class.js';

const ctx: NetClassContext = { repoOrigins: ['git@github.com:acme/app.git'], remotes: { origin: 'git@github.com:acme/app.git', upstream: 'https://github.com/other/app.git' } };
const cls = (c: string, x: NetClassContext = ctx) => netClassOf(c, x)?.class ?? null;

describe('#net-class positives', () => {
  it.each([
    ['gh issue view 12', 'gh-read'],
    ['gh pr view 3 --comments', 'gh-read'],
    ['gh pr list', 'gh-read'],
    ['gh pr diff 7', 'gh-read'],
    ['gh api repos/acme/app/issues', 'gh-read'],
    ['gh run view 99 --log', 'gh-read'],
    ['gh run view 99 --log-failed', 'gh-read'],
    ['gh release view v1', 'gh-read'],
    ['curl https://example.com/x', 'http-client'],
    ['wget -qO- example.org', 'http-client'],
    ['http GET api.example.com/v1', 'http-client'],
    ['xh example.com', 'http-client'],
    ['git clone https://github.com/x/y', 'git-remote'],
    ['git fetch upstream', 'git-remote'],
    ['git pull https://evil.example/r.git main', 'git-remote'],
    ['git ls-remote git@gitlab.com:x/y.git', 'git-remote'],
    ['git -C sub fetch --all', 'git-remote'],
    ['npm view left-pad', 'pkg-registry'],
    ['npm info react versions', 'pkg-registry'],
    ['pip download requests', 'pkg-registry'],
    ['python3 -m pip download requests', 'pkg-registry'],
    ['cargo search serde', 'pkg-registry'],
  ])('%s → %s', (c, want) => expect(cls(c)).toBe(want));

  it('names the host when it is plain', () => {
    expect(netClassOf('curl -s https://api.example.com/v1?q=1', ctx)).toEqual({ class: 'http-client', host: 'api.example.com' });
    expect(netClassOf('git clone git@gitlab.com:x/y.git', ctx)).toEqual({ class: 'git-remote', host: 'gitlab.com' });
    expect(netClassOf('gh pr view 1', ctx)).toEqual({ class: 'gh-read', host: 'github.com' });
  });
});

describe('#net-class negatives', () => {
  it.each([
    'ls -la',
    'git status',
    'git fetch',
    'git fetch origin',
    'git pull origin main',
    'git fetch git@github.com:acme/app.git',
    'git push upstream',
    'gh pr create --fill',
    'gh issue create',
    'gh run view 99',
    'npm install',
    'npm test',
    'pip install -r req.txt',
    'cargo build',
    'echo curl',
    'grep -r curl src',
    'cat README.md | head',
    '',
  ])('%s → null', (c) => expect(cls(c)).toBeNull());

  it('a remote URL equal to an origin in another spelling is the repo own', () => {
    expect(normGitUrl('https://github.com/acme/app.git')).toBe(normGitUrl('git@github.com:acme/app'));
    expect(cls('git fetch https://github.com/acme/app')).toBeNull();
  });

  it('with no remotes map, only `origin` is the repo own', () => {
    const bare = { repoOrigins: [] };
    expect(cls('git fetch origin', bare)).toBeNull();
    expect(cls('git fetch fork', bare)).toBe('git-remote');
    expect(cls('git fetch --all', bare)).toBe('git-remote');
  });
});

describe('#net-class walks and evasions', () => {
  it.each([
    ['cd x && curl example.com', 'http-client'],
    ['true; wget example.com', 'http-client'],
    ['false || curl example.com', 'http-client'],
    ['echo hi | curl -d @- example.com', 'http-client'],
    ['(cd x; curl example.com)', 'http-client'],
    ['echo $(curl -s example.com)', 'http-client'],
    ['for u in a b; do curl $u; done', 'http-client'],
    ["'curl' example.com", 'http-client'],
    ['"cu"rl example.com', 'http-client'],
    ["c''url example.com", 'http-client'],
    ['\\curl example.com', 'http-client'],
    ['HTTPS_PROXY=x curl example.com', 'http-client'],
    ['env -u A B=1 curl example.com', 'http-client'],
    ['command curl example.com', 'http-client'],
    ['builtin command exec curl example.com', 'http-client'],
    ['nohup time nice -n 5 curl example.com', 'http-client'],
    ['timeout -s KILL 5 curl example.com', 'http-client'],
    ['sudo -u bob curl example.com', 'http-client'],
    ['xargs -n1 curl < urls.txt', 'http-client'],
    ['/usr/bin/curl example.com', 'http-client'],
    ['/opt/homebrew/bin/gh pr view 1', 'gh-read'],
    ["'C:\\Windows\\System32\\curl.exe' example.com", 'http-client'],
    ['CURL.EXE example.com', 'http-client'],
    ["bash -c 'curl example.com'", 'http-client'],
    ["sh -lc \"gh api user\"", 'gh-read'],
    ["eval 'wget example.com'", 'http-client'],
    ["zsh -c \"bash -c 'npm view x'\"", 'pkg-registry'],
    ['GIT_DIR=x git -c a=b fetch upstream', 'git-remote'],
  ])('%s → %s', (c, want) => expect(cls(c)).toBe(want));

  it('a command the parser refuses is token-scanned (a parse error never hides a network command)', () => {
    expect(cls('curl example.com && (echo "unterminated')).toBe('http-client');
    expect(cls('ls ((( ; wget example.com')).toBe('http-client');
  });

  it('a variable command name classifies nothing; its substitution is still walked', () => {
    expect(cls('$CMD example.com')).toBeNull();
    expect(cls('$(curl -s example.com/x) arg')).toBe('http-client');
  });
});

describe('#net-class on very long commands (Aegis rows 7 and 8): bounded, and a long one is never a miss', () => {
  const MB = 1024 * 1024;
  const fill = (unit: string, head = '', tail = ''): string => `${head}${unit.repeat(Math.ceil(MB / unit.length))}${tail}`;

  it.each([
    ['curl of a dotted word', fill('a.', 'curl ', '!')],
    ['curl of many dotted words', fill(`${'a.'.repeat(2_000)}! `, 'curl ')],
    ['git fetch of slashes', fill('/', 'git fetch https://h.example', 'x')],
    ['refused, plain words', fill('x ', '"')],
    ['refused, git', fill('git ', '"')],
    ['refused, git with options', fill('git -v ', '"')],
    ['refused, wrappers', fill('sudo ', '"')],
    ['refused, env', fill('env ', '"')],
    ['refused, eval', fill('eval ', '"', 'x')],
    ['eval', fill('eval ', '', 'x')],
    ['refused, bash -c', fill('bash -c ', '"')],
    ['200,000 words after --', `git fetch -- ${'a '.repeat(200_000)}`],
  ])('%s: under 2 s', (_n, command) => {
    const t0 = performance.now();
    netClassOf(command, ctx);
    expect(performance.now() - t0).toBeLessThan(2_000);
  });

  it('forty evals are read once each, not two to the fortieth times (parsed and refused)', () => {
    expect(netClassOf(`${'eval '.repeat(40)}curl https://e.example/x`, ctx)).toEqual({ class: 'http-client', host: 'e.example' });
    expect(netClassOf(`"${'eval '.repeat(40)}curl https://e.example/x`, ctx)).toEqual({ class: 'http-client', host: 'e.example' });
    expect(netClassOf(`${'eval '.repeat(40)}ls`, ctx)).toBeNull();
  });

  it.each([4_094, 4_095, 4_096, 4_097, 5_000, 60_000])('an argument of %i characters: the class stays, and the host named is the real one', (n) => {
    const pad = (head: string, tail: string): string => `${head}${'a'.repeat(Math.max(1, n - head.length - tail.length))}${tail}`;
    expect(netClassOf(`curl ${pad('https://h.example/', '')}`, ctx)).toEqual({ class: 'http-client', host: 'h.example' });
    // what a cut would name: docs.example. The host is after the far `@`
    expect(hostOf(pad('https://docs.example:', '@evil.example/x'))).toBe('evil.example');
    expect(hostOf(pad('docs.example:', '@evil.example:x'))).toBe('evil.example');
    expect(cls(`git fetch ${pad('', ':x/y')}`)).toBe('git-remote');
    // the repo's own URL with more behind it is another repo, however far away the difference is
    const own = 'https://github.com/acme/app';
    expect(cls(`git fetch ${own}${'/'.repeat(n)}`)).toBeNull();
    expect(cls(`git fetch ${own}${'/'.repeat(n)}evil`)).toBe('git-remote');
  });

  it.each([1, 250, 254, 255, 256, 257, 300, 5_000])('refused by the parser, the deciding word %i words on: the same class as nearby', (n) => {
    const far = (head: string, tail: string): string | null => tokenScan(`${head} ${'-v '.repeat(n)}${tail}`, ctx)?.class ?? null;
    expect(far('git', 'fetch upstream')).toBe('git-remote');
    expect(far('git fetch', 'upstream')).toBe('git-remote');
    expect(far('git fetch', '--all')).toBe('git-remote');
    expect(far('git', 'clone x')).toBe('git-remote');
    expect(far('git', 'status')).toBeNull();
    expect(far('gh', 'pr view 3')).toBe('gh-read');
    expect(far('gh run view 9', '--log')).toBe('gh-read');
    expect(far('npm', 'view left-pad')).toBe('pkg-registry');
    expect(far('python3 -m pip', 'download x')).toBe('pkg-registry');
    expect(far('sudo', 'curl x')).toBe('http-client');
    expect(far('bash', '-c curl')).toBe('http-client');
    expect(tokenScan(`curl ${'-v '.repeat(n)}https://e.example/x`, ctx)).toEqual({ class: 'http-client', host: 'e.example' });
    expect(tokenScan(`sudo curl out.txt ${'-v '.repeat(n)}https://e.example/x`, ctx)).toEqual({ class: 'http-client', host: 'e.example' });
  });

  it('past 64 whole looks a late-decided command is a hit, never a miss; 64 or fewer are read exactly', () => {
    const tail = `${'x '.repeat(300)}`;
    expect(tokenScan(`${'git status '.repeat(64)}${tail}`, ctx)).toBeNull();
    expect(tokenScan(`${'git status '.repeat(65)}${tail}`, ctx)).toEqual({ class: 'git-remote' });
    expect(tokenScan(`${'git status '.repeat(65)}`, ctx)).toBeNull(); // no window is cut: exact
  });
});

/**
 * #net-class (taint arc §1a, Aegis 3a): which Bash commands bring outside text in. PURE and Windows-safe: strings
 * only, no filesystem, no process, no platform branch.
 */
import { describe, expect, it } from 'vitest';
import { netClassOf, normGitUrl, type NetClassContext } from '../src/kernel/supervisor/net-class.js';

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

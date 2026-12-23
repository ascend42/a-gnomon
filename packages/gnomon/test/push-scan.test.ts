// @gnomon-platform: darwin, linux
/**
 * #git-verbs (T-2026-12-22-003): the secret scan before a push, through the real gnomon_git_push with a real local repo
 * and a real bare remote. Only the transport is swapped: `push` and `ls-remote` run real git against a bare repo on disk
 * instead of the https URL it stands for (the kernel's own flags allow https and ssh only). gh is a stub.
 *
 * Every case has a standing Always rule for the push. A key in the pushed commits must stop that rule and be named on
 * the card; whatever the scan could not read must stop the rule and be said on the card. Fake keys are built from parts,
 * so no scanner trips on this file.
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GitVerbs, type VerbSession } from '../src/kernel/git/kernel-verbs.js';
import { SECRET_RULES } from '@a-company/gnomon-contracts';
import { findSecrets, OVERLAP, PIECE, redactSecrets, streamGit, type PushScanLimits, type PushSecret, type StreamGit } from '../src/kernel/git/push-scan.js';
import { execTool, type Exec } from '../src/kernel/git/verb-exec.js';
import { parseRemote, pushCard } from '../src/kernel/git/verbs.js';

const KEY = ['gh', 'p_', 'Zq7'.repeat(12)].join('');
const OTHER = ['gh', 'p_', 'Wm4'.repeat(12)].join('');
const KIND = 'github-token';
const URL = 'https://github.com/o/r.git';
const RULE = 'card:01JAAAAAAAAAAAAAAAAAAAAAAA';
const ENV = { PATH: '/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin', HOME: '/nonexistent', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' };

const tmps: string[] = [];
afterEach(() => {
  for (const d of tmps.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
/** The kernel treats the shared temp dirs as session-writable: keep the fake user home out of them (as git-verbs.test.ts). */
function base(): string {
  const t = fs.realpathSync(os.tmpdir());
  if (!['/tmp', '/private/tmp', '/var/tmp', '/private/var/tmp'].some((d) => t === d || t.startsWith(`${d}/`))) return t;
  const b = path.join(os.homedir(), '.gnomon-test-tmp');
  fs.mkdirSync(b, { recursive: true });
  return fs.realpathSync(b);
}

interface World { repo: string; bare: string; userHome: string; gnomonHome: string; git: (...a: string[]) => string; put: (file: string, body: string | Buffer) => void; commit: (msg?: string) => string }
/** A repo with one pushed commit (`pushed: false`: nothing pushed, no commit yet) and its bare remote. */
function world(pushed = true): World {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(base(), 'gnomon-ps-')));
  tmps.push(root);
  const [repo, bare, userHome, gnomonHome] = ['proj', 'remote.git', 'home', 'gnomon'].map((d) => path.join(root, d)) as [string, string, string, string];
  for (const d of [repo, userHome, gnomonHome]) fs.mkdirSync(d);
  const git = (...a: string[]): string => {
    const r = spawnSync('git', a, { cwd: repo, env: ENV, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  git('init', '-q', '-b', 'main');
  git('init', '-q', '--bare', bare);
  const put = (file: string, body: string | Buffer): void => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), body);
  };
  const commit = (msg = 'c'): string => {
    git('add', '-A');
    git('commit', '-qm', msg);
    return git('rev-parse', 'HEAD');
  };
  if (pushed) {
    put('base.txt', 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n');
    commit('base');
    git('push', '-q', bare, 'main');
  }
  git('remote', 'add', 'origin', URL);
  return { repo, bare, userHome, gnomonHome, git, put, commit };
}

interface Card { lines: string[]; decisions: string[]; detail: { secrets?: PushSecret[]; scanIncomplete?: string; sha?: string } }
interface Pushed { why?: string; ok: boolean; autos: number; card: Card | null; remoteHead: string | null; seen: string }
interface PushOptions {
  tool?: string;
  args?: Record<string, unknown>;
  decision?: string;
  /** runs when the card is up */
  onCard?: () => void;
  /** URL → bare repo; default the one bare remote */
  remotes?: Record<string, string>;
  stream?: StreamGit;
  limits?: Partial<PushScanLimits>;
  gh?: string[][];
}
const headOf = (bare: string, branch = 'main'): string | null => spawnSync('git', ['--git-dir', bare, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { env: ENV, encoding: 'utf8' }).stdout.trim() || null;
const SESSION = { hsid: 'hsid:v1:01JAAAAAAAAAAAAAAAAAAAAAAA', principalId: 'p:abcdefgh/s-x', repoKey: 'sha256:00', mode: 'ask', planApproved: false };
/** One kernel on `w`: each call is one gnomon_git_push (or repo.create) with a standing rule; a card is denied unless told. */
function kernel(w: World): (o?: PushOptions) => Promise<Pushed> {
  let o: PushOptions = {};
  let raised: Card[] = [];
  let rows: unknown[] = [];
  let autos = 0;
  const exec: Exec = async (bin, args, x) => {
    if (bin === '/fake/gh') return (o.gh?.push([...args]), { code: 0, stdout: args[0] === 'api' ? 'o\n' : '', stderr: '', timedOut: false });
    const net = args.includes('push') || args.includes('ls-remote');
    if (!net) return execTool(bin, args, x);
    const remotes = o.remotes ?? { [URL]: w.bare };
    // a push names the remote: git's own answer for its push URL picks the bare repo; ls-remote names the URL itself
    const at = args.indexOf('--') + 1;
    const url = args[at]!.includes('://') ? args[at]! : (await execTool(bin, [...args.slice(0, args.indexOf('push')), 'remote', 'get-url', '--push', args[at]!], x)).stdout.trim();
    if (!remotes[url]) return { code: 128, stdout: '', stderr: 'no such remote', timedOut: false };
    return execTool(bin, ['-c', 'protocol.file.allow=always', ...args.map((a, i) => (i === at ? remotes[url]! : a))], { ...x, env: { ...x.env, GIT_ALLOW_PROTOCOL: 'file' } });
  };
  const verbs = new GitVerbs({
    log: async (kind, payload) => void rows.push({ kind, ...payload }),
    broker: { raise: async (c: Card) => { raised.push(c); o.onCard?.(); return { cardId: RULE }; }, decisionOf: async () => o.decision ?? 'deny', auto: async () => void autos++, expire: async () => true } as never,
    alwaysRule: (_k, tool, hash) => (tool === 'gnomon_git_push' && hash ? { ruleId: RULE } : null),
    gnomonHome: w.gnomonHome,
    userHome: () => w.userHome,
    exec,
    gh: () => '/fake/gh',
    stream: (bin, args, x) => (o.stream ?? streamGit)(bin, args, x),
    get scanLimits() { return o.limits ?? {}; },
    env: () => ({ PATH: ENV.PATH, USER: 'u' }),
  });
  return async (opts = {}) => {
    [o, raised, rows, autos] = [opts, [], [], 0];
    const r = await verbs.call(o.tool ?? 'gnomon_git_push', o.args ?? {}, { ...SESSION, cwd: w.repo } as unknown as VerbSession);
    return { ok: r.ok, ...(r.why ? { why: r.why } : {}), autos, card: raised[0] ?? null, remoteHead: headOf(w.bare), seen: JSON.stringify([raised, rows, r]) };
  };
}
const push = (w: World, o?: PushOptions): Promise<Pushed> => kernel(w)(o);

/** The rule did not pass the push, nothing reached the remote, and the card offers no Always. */
function stopped(r: Pushed, before: string | null): void {
  expect(r.autos, 'the standing rule passed the push').toBe(0);
  expect(r.card, 'no card').not.toBeNull();
  expect(r.card!.decisions).toEqual(['allow', 'deny']);
  expect(r.remoteHead).toBe(before);
  expect(r.card!.lines.some((l) => l.startsWith('always:'))).toBe(false);
  noKey(r);
}
/** No matched text in the card, the rows or the result. */
function noKey(r: Pushed): void {
  for (const k of [KEY, OTHER]) for (const part of [k, k.slice(4), k.slice(0, 20)]) expect(r.seen).not.toContain(part);
}
/** The card names exactly these places, each as the card-text rules show the true name. */
function names(r: Pushed, secrets: PushSecret[]): void {
  expect(r.card!.detail.secrets).toEqual(secrets);
  const want = pushCard({ root: '/r', branch: 'main', remote: 'origin', remoteInfo: parseRemote(URL) as never, force: false, warning: null, scan: { secrets } }).lines;
  const from = want.findIndex((l) => l.startsWith('Warning: the pushed commits add text'));
  const block = want.slice(from, want.findIndex((l) => l.startsWith('Runs with your own')));
  expect(block.length).toBeGreaterThan(Math.min(secrets.length, 12));
  const at = r.card!.lines.indexOf(block[0]!);
  expect(r.card!.lines.slice(at, at + block.length)).toEqual(block);
}
const file = (f: string): PushSecret => ({ file: f, kinds: [KIND] });
/** The card says what was not read, in these words, and its detail (so its hash) holds the reason. */
function unread(r: Pushed, reason: string): void {
  expect(r.card!.lines).toContain(`Warning: Gnomon could not check all of this push for secrets (${reason}). Something secret may be in the part it did not read.`);
  expect(r.card!.detail.scanIncomplete).toBe(reason);
}
const remoteHead = (w: World): string => w.git('ls-remote', w.bare, 'refs/heads/main').split('\t')[0]!;

describe('the rig', () => {
  it('a clean push passes on the standing rule and reaches the bare remote', async () => {
    const w = world();
    w.put('a.txt', 'clean\n');
    const sha = w.commit();
    const r = await push(w);
    expect(r).toMatchObject({ ok: true, autos: 1, card: null, remoteHead: sha });
  });
});

/** Each case commits a key; the card must name `file`. */
const NAMED: Array<{ name: string; files: string[]; root?: true; make: (w: World) => void }> = [
  { name: 'a plain added line', files: ['k.txt'], make: (w) => { w.put('k.txt', `t = ${KEY}\n`); w.commit(); } },
  { name: 'after a committed line "++ /dev/null"', files: ['k.txt'], make: (w) => { w.put('k.txt', `++ /dev/null\nt = ${KEY}\n`); w.commit(); } },
  { name: 'after a committed line "++ b/other.txt" (the right file is named)', files: ['k.txt'], make: (w) => { w.put('k.txt', `++ b/other.txt\nt = ${KEY}\n`); w.commit(); } },
  { name: 'on a line that itself starts with "++ "', files: ['k.txt'], make: (w) => { w.put('k.txt', `++ ${KEY}\n`); w.commit(); } },
  { name: 'after committed lines that look like a new file header', files: ['k.txt'], make: (w) => { w.put('k.txt', `diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -0,0 +1 @@\nt = ${KEY}\n`); w.commit(); } },
  {
    name: 'added by a merge commit', files: ['k.txt'], make: (w) => {
      w.git('checkout', '-qb', 'side'); w.put('s.txt', 's\n'); w.commit();
      w.git('checkout', '-q', 'main'); w.put('m.txt', 'm\n'); w.commit();
      w.git('merge', '-q', '--no-commit', '--no-ff', 'side'); w.put('k.txt', `t = ${KEY}\n`); w.commit('merge');
    },
  },
  {
    name: 'added by an octopus merge', files: ['k.txt'], make: (w) => {
      for (const b of ['s1', 's2']) { w.git('checkout', '-qb', b, 'main'); w.put(`${b}.txt`, 's\n'); w.commit(); }
      w.git('checkout', '-q', 'main'); w.put('m.txt', 'm\n'); w.commit();
      w.git('merge', '-q', '--no-commit', '--no-ff', 's1', 's2'); w.put('k.txt', `t = ${KEY}\n`); w.commit('octopus');
      expect(w.git('show', '-s', '--format=%P', 'HEAD').split(' ')).toHaveLength(3);
    },
  },
  { name: 'in a file with -diff in .gitattributes', files: ['k.txt'], make: (w) => { w.put('.gitattributes', '*.txt -diff\n'); w.put('k.txt', `t = ${KEY}\n`); w.commit(); } },
  { name: 'in a file marked -diff only by an uncommitted .gitattributes', files: ['k.txt'], make: (w) => { w.put('k.txt', `t = ${KEY}\n`); w.commit(); w.put('.gitattributes', '*.txt -diff\n'); } },
  { name: 'in a file with a NUL byte', files: ['k.bin'], make: (w) => { w.put('k.bin', `a\0b\nt = ${KEY}\n`); w.commit(); } },
  { name: 'in a CRLF file', files: ['k.txt'], make: (w) => { w.put('k.txt', `a\r\nt = ${KEY}\r\nb\r\n`); w.commit(); } },
  { name: 'at the end of a 200,000 character line', files: ['k.txt'], make: (w) => { w.put('k.txt', `${'x '.repeat(100_000)}${KEY}\n`); w.commit(); } },
  { name: 'in a renamed file, in the changed line', files: ['moved.txt'], make: (w) => { w.git('mv', 'base.txt', 'moved.txt'); w.put('moved.txt', `one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nt = ${KEY}\n`); w.commit(); } },
  { name: 'added, then removed by a later commit', files: ['k.txt'], make: (w) => { w.put('k.txt', `t = ${KEY}\n`); w.commit(); w.put('k.txt', 'gone\n'); w.commit(); } },
  { name: 'in the root commit of a first push', files: ['k.txt'], root: true, make: (w) => { w.put('k.txt', `t = ${KEY}\n`); w.commit(); } },
  { name: 'in a file whose name is not ASCII', files: ['caf\u00e9.txt'], make: (w) => { w.put('caf\u00e9.txt', `t = ${KEY}\n`); w.commit(); } },
  { name: 'in a file whose name git quotes (a double quote and a backslash)', files: ['a"b\\c.txt'], make: (w) => { w.put('a"b\\c.txt', `t = ${KEY}\n`); w.commit(); } },
  { name: 'in a file whose name has a line break', files: ['a\nremote: origin.txt'], make: (w) => { w.put('a\nremote: origin.txt', `t = ${KEY}\n`); w.commit(); } },
];
describe('a key in the pushed commits stops the standing rule, and the card names its file', () => {
  for (const c of NAMED) {
    it(c.name, async () => {
      const w = world(!c.root);
      c.make(w);
      const before = c.root ? null : remoteHead(w);
      const r = await push(w);
      stopped(r, before);
      names(r, c.files.map(file));
      expect(r.why).toBe('secret-in-push');
    });
  }
});

describe('a key outside plain file text', () => {
  const one = async (make: (w: World) => string | void, secret: (id: string) => PushSecret): Promise<void> => {
    const w = world();
    const id = make(w) ?? '';
    const r = await push(w);
    stopped(r, remoteHead(w));
    names(r, [secret(id)]);
  };
  it('in a commit message', () => one((w) => { w.put('a.txt', 'a\n'); return w.commit(`fix\n\ntoken is ${KEY}`); }, (id) => ({ file: id.slice(0, 12), kinds: [KIND], in: 'commit' })));
  it('in the author name', () => one((w) => { w.put('a.txt', 'a\n'); w.git('add', '-A'); w.git('commit', '-qm', 'c', `--author=${KEY} <a@x>`); return w.git('rev-parse', 'HEAD'); }, (id) => ({ file: id.slice(0, 12), kinds: [KIND], in: 'commit' })));
  it('in a file name: the name is shown with the key replaced', () => one((w) => { w.put(`d/${KEY}.txt`, 'a\n'); w.commit(); }, () => ({ file: `d/[REDACTED:${KIND}].txt`, kinds: [KIND], in: 'name' })));
  it('in a folder name', () => one((w) => { w.put(`d/${KEY}/a.txt`, 'a\n'); w.commit(); }, () => ({ file: `d/[REDACTED:${KIND}]`, kinds: [KIND], in: 'name' })));
  it('in the branch name: neither the card, the rows nor the result show it; the remote already having the branch is not news', async () => {
    const w = world();
    w.git('checkout', '-qb', `x/${KEY}`);
    w.put('a.txt', 'a\n');
    w.commit();
    const k = kernel(w);
    const r = await k();
    stopped(r, remoteHead(w));
    names(r, [{ file: `x/[REDACTED:${KIND}]`, kinds: [KIND], in: 'branch' }]);
    const sent = await k({ decision: 'allow' });
    expect(sent.ok).toBe(true);
    noKey(sent);
    w.put('a.txt', 'b\n');
    w.commit();
    expect(await kernel(w)()).toMatchObject({ ok: true, autos: 1, card: null });
  });
  for (const enc of ['LE', 'BE']) {
    it(`in a UTF-16 ${enc} file`, () => one((w) => {
      const b = Buffer.from(`\ufeffname\r\nt = ${KEY}\r\n`, 'utf16le');
      w.put('k.txt', enc === 'LE' ? b : b.swap16());
      w.commit();
    }, () => file('k.txt')));
  }
  it('in CR-only text', () => one((w) => { w.put('k.txt', `a\rt = ${KEY}\rb\r`); w.commit(); }, () => file('k.txt')));
  it('in a line over 1 MB', () => one((w) => { w.put('k.txt', `${'x '.repeat(700_000)}${KEY} ${'y '.repeat(1000)}\n`); w.commit(); }, () => file('k.txt')));
  it('at every offset around the ends of two pieces, one-byte and two-byte text before it', async () => {
    const w = world();
    const want: string[] = [];
    for (const end of [PIECE, 2 * PIECE - OVERLAP]) for (const d of [0, 1, 20, KEY.length - 1, KEY.length, KEY.length + 1]) for (const c of ['x', '\u00e9']) {
      const f = `${c === 'x' ? 'a' : 'b'}${end - d}.txt`;
      const unit = `${c} `;
      const n = Math.floor((end - d) / Buffer.byteLength(unit));
      w.put(f, `${unit.repeat(n)}${' '.repeat(end - d - n * Buffer.byteLength(unit))}${KEY} after`);
      want.push(f);
    }
    w.commit();
    const r = await push(w);
    stopped(r, remoteHead(w));
    names(r, want.sort().map(file));
  });
  it('over 12 hits: twelve are shown, then how many more', async () => {
    const w = world();
    for (let i = 10; i < 25; i++) w.put(`k${i}.txt`, `t = ${KEY}\n`);
    w.commit();
    const r = await push(w);
    stopped(r, remoteHead(w));
    names(r, Array.from({ length: 15 }, (_, i) => file(`k${i + 10}.txt`)));
    expect(r.card!.lines.filter((l) => l.startsWith('  secret: '))).toHaveLength(12);
    expect(r.card!.lines).toContain('  and 3 more');
  });
});

describe('what the scan could not read stops the standing rule, and the card says why', () => {
  const run = async (w: World, reason: string, o?: PushOptions): Promise<Pushed> => {
    const before = remoteHead(w);
    const r = await push(w, o);
    stopped(r, before);
    unread(r, reason);
    return r;
  };
  const clean = (): World => {
    const w = world();
    w.put('a.txt', 'clean\n');
    w.commit();
    return w;
  };
  it('an object over the size limit: named, with the hits of the rest', async () => {
    const w = clean();
    w.put('d/big.txt', `${'plain words here\n'.repeat(5000)}t = ${KEY}\n`);
    w.put('k.txt', `t = ${KEY}\n`);
    w.commit();
    const r = await run(w, '1 file is too large to read', { limits: { objectBytes: 60_000 } });
    expect(r.card!.lines).toContain('  not read: d/big.txt');
    names(r, [file('k.txt')]);
  });
  it('more than the total limit', async () => { await run(clean(), 'it is larger than Gnomon reads', { limits: { totalBytes: 200 } }); });
  it('more objects than the limit', async () => { await run(clean(), 'it is larger than Gnomon reads', { limits: { objects: 1 } }); });
  it('the deadline', async () => {
    const t = performance.now();
    const hang: StreamGit = (_b, args, o) => (args.includes('rev-list') ? new Promise((r) => o.signal.addEventListener('abort', () => r({ code: -1 }))) : streamGit(_b, args, o));
    await run(clean(), 'it took too long', { stream: hang, limits: { deadlineMs: 200 } });
    expect(performance.now() - t).toBeLessThan(10_000);
  });
  it('a real git child is killed at the deadline', async () => {
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 100);
    // cat-file --batch waits for input that never ends
    const r = await streamGit('/bin/sh', ['-c', 'exec sleep 30'], { cwd: '/', env: { PATH: '/bin:/usr/bin' }, input: '', signal: abort.signal, onData: () => undefined });
    expect(r.code).toBe(-1);
  });
  /** Real git, with one call's answer changed. */
  const bent = (cmd: string, how: 'fails' | 'fails after its output' | 'is cut in a line' | 'loses its last line'): StreamGit => async (bin, args, o) => {
    if (!args.includes(cmd) || !args.includes('--stdin') === (cmd === 'rev-list')) return streamGit(bin, args, o);
    if (how === 'fails') return { code: 128 };
    const got: Buffer[] = [];
    const r = await streamGit(bin, args, { ...o, onData: (c) => void got.push(c) });
    let all = Buffer.concat(got);
    if (how === 'is cut in a line') all = all.subarray(0, all.length - 5);
    if (how === 'loses its last line') all = all.subarray(0, all.lastIndexOf(10, all.length - 2) + 1);
    await o.onData(all);
    return how === 'fails after its output' ? { code: 1 } : r;
  };
  for (const cmd of ['rev-list', '--batch-check', '--batch'] as const) {
    for (const how of ['fails', 'fails after its output', 'is cut in a line', ...(cmd === 'rev-list' ? [] : ['loses its last line' as const])] as const) {
      it(`git ${cmd} ${how}`, async () => { await run(clean(), 'git failed', { stream: bent(cmd, how) }); });
    }
  }
  const loose = (w: World, id: string): string => path.join(w.repo, '.git', 'objects', id.slice(0, 2), id.slice(2));
  it('a pushed object that is gone from the repo', async () => {
    const w = world();
    w.put('k.txt', `t = ${KEY}\n`);
    w.commit();
    const blob = w.git('rev-parse', 'HEAD:k.txt');
    w.put('k.txt', 'gone\n');
    w.commit();
    fs.rmSync(loose(w, blob));
    await run(w, 'git failed');
  });
  it('an object whose bytes are not its id (a clean file put in its place)', async () => {
    const w = world();
    w.put('k.txt', `t = ${KEY}\n`);
    w.commit();
    fs.writeFileSync(path.join(w.repo, 'same.txt'), `t = ${'n'.repeat(KEY.length)}\n`);
    const other = w.git('hash-object', '-w', 'same.txt');
    const at = loose(w, w.git('rev-parse', 'HEAD:k.txt'));
    fs.rmSync(at);
    fs.copyFileSync(loose(w, other), at);
    await run(w, 'git failed');
  });
  it('a shallow file that hides a commit; a real shallow clone of what the remote has is read in full', async () => {
    const w = world();
    w.put('k.txt', `t = ${KEY}\n`);
    w.commit();
    w.put('k.txt', 'gone\n');
    fs.writeFileSync(path.join(w.repo, '.git', 'shallow'), `${w.commit()}\n`);
    await run(w, 'part of its history is not in this repo');

    const v = world();
    v.put('b.txt', 'b\n');
    v.commit();
    v.git('push', '-q', v.bare, 'main');
    fs.rmSync(v.repo, { recursive: true });
    spawnSync('git', ['clone', '-q', '-b', 'main', '--depth', '1', `file://${v.bare}`, v.repo], { env: ENV });
    v.git('remote', 'set-url', 'origin', URL);
    v.put('c.txt', 'c\n');
    v.commit();
    expect(v.git('rev-parse', '--is-shallow-repository')).toBe('true');
    expect(await push(v)).toMatchObject({ ok: true, autos: 1, card: null });
  });
});

describe('answers that leave something out', () => {
  it('no new object at all while the remote has nothing: git failed', async () => {
    const w = world(false);
    w.put('k.txt', 'clean\n');
    w.commit();
    const silent: StreamGit = (bin, args, o) => (args.includes('rev-list') ? Promise.resolve({ code: 0 }) : streamGit(bin, args, o));
    const r = await push(w, { stream: silent });
    stopped(r, null);
    unread(r, 'git failed');
  });
  it('a commit with no blank line still has its parents checked', async () => {
    const w = world();
    w.put('k.txt', `t = ${KEY}\n`);
    const key = w.commit();
    const raw = `tree ${w.git('rev-parse', 'HEAD~1^{tree}')}\nparent ${key}\nauthor t <t@x> 1700000000 +0000\ncommitter t <t@x> 1700000000 +0000\n`;
    fs.writeFileSync(path.join(w.repo, '.git', 'raw'), raw);
    const tip = w.git('hash-object', '-t', 'commit', '-w', '--literally', path.join(w.repo, '.git', 'raw'));
    w.git('update-ref', 'refs/heads/main', tip);
    fs.writeFileSync(path.join(w.repo, '.git', 'shallow'), `${tip}\n`);
    const r = await push(w);
    stopped(r, remoteHead(w));
    unread(r, 'part of its history is not in this repo');
  });
});

describe('a path longer than any disk takes (T-2026-12-23-013)', () => {
  /** A commit whose tree holds base.txt at `name`, inside `dirs` folders of 200 letters. */
  const named = (w: World, name: string, dirs = 0): void => {
    const file = path.join(w.repo, '.git', 'raw');
    const tree = (mode: string, n: string, id: string): string => {
      fs.writeFileSync(file, Buffer.concat([Buffer.from(`${mode} ${n}\0`), Buffer.from(id, 'hex')]));
      return w.git('hash-object', '-t', 'tree', '-w', '--literally', file);
    };
    w.put('new.txt', 'clean, and new\n');
    let id = tree('100644', name, w.git('hash-object', '-w', 'new.txt'));
    for (let i = 0; i < dirs; i++) id = tree('40000', 'd'.repeat(200), id);
    w.git('update-ref', 'refs/heads/main', w.git('commit-tree', id, '-p', 'HEAD', '-m', 'c'));
  };
  it('a name of 1 MB, and folders that add up to more than 4,096 bytes: said on the card, in no time', async () => {
    for (const [name, dirs] of [[`${KEY}/`.replace('/', '-').repeat(26_000), 0], ['n'.repeat(77), 20]] as const) {
      const w = world();
      const before = remoteHead(w);
      named(w, name, dirs);
      const t0 = performance.now();
      const r = await push(w);
      expect(performance.now() - t0).toBeLessThan(2000);
      stopped(r, before);
      unread(r, 'it has a path too long to read');
    }
  });
  it('4,096 bytes are read: a key at the end of the path is named', async () => {
    const w = world();
    const before = remoteHead(w);
    named(w, `${'n'.repeat(76 - KEY.length - 1)}-${KEY}`, 20);
    const r = await push(w);
    stopped(r, before);
    expect(r.card!.detail.scanIncomplete).toBeUndefined();
    expect(r.card!.detail.secrets).toEqual([expect.objectContaining({ kinds: [KIND], in: 'name' })]);
  });
});

describe('history is what the objects say', () => {
  const hidden = (): { w: World; base: string; key: string; tip: string } => {
    const w = world();
    const base = w.git('rev-parse', 'HEAD');
    w.put('k.txt', `t = ${KEY}\n`);
    const key = w.commit();
    w.put('k.txt', 'gone\n');
    return { w, base, key, tip: w.commit() };
  };
  it('a graft cannot hide the commit with the key', async () => {
    const { w, base, tip } = hidden();
    fs.mkdirSync(path.join(w.repo, '.git', 'info'), { recursive: true });
    fs.writeFileSync(path.join(w.repo, '.git', 'info', 'grafts'), `${tip} ${base}\n`);
    expect(w.git('rev-list', '--count', `${base}..${tip}`)).toBe('1');
    const r = await push(w);
    stopped(r, remoteHead(w));
    names(r, [file('k.txt')]);
  });
  it('a replace ref cannot either', async () => {
    const { w, base, key, tip } = hidden();
    w.git('replace', key, w.git('commit-tree', '-m', 'x', '-p', base, `${tip}^{tree}`));
    const r = await push(w);
    stopped(r, remoteHead(w));
    names(r, [file('k.txt')]);
  });
});

describe('only what is new to the remote', () => {
  /** `k.txt` with a key is on the remote. */
  const known = (): World => {
    const w = world();
    w.put('k.txt', `one\ntwo\nt = ${KEY}\nfour\n`);
    w.commit(`says ${KEY}`);
    w.git('push', '-q', w.bare, 'main');
    return w;
  };
  const passes = async (w: World): Promise<void> => {
    const r = await push(w);
    expect(r).toMatchObject({ ok: true, autos: 1, card: null });
    expect(headOf(w.bare, w.git('branch', '--show-current'))).toBe(w.git('rev-parse', 'HEAD'));
  };
  it('an edit to a file whose match the remote has passes with no card', async () => {
    const w = known();
    w.put('k.txt', `one changed\ntwo\nt = ${KEY}\nfour\nfive\n`);
    w.commit();
    await passes(w);
  });
  it('an edit next to a private key block the remote has passes; a new block is reported', async () => {
    const w = world();
    const pem = (x: string): string => ['-----BEGIN', 'PRIVATE KEY-----'].join(' ') + `\n${x.repeat(300)}\n` + ['-----END', 'PRIVATE KEY-----'].join(' ') + '\n';
    w.put('t.pem.txt', `head\n${pem('MIIa')}tail\n`);
    w.commit();
    w.git('push', '-q', w.bare, 'main');
    w.put('t.pem.txt', `head 2\n${pem('MIIa')}tail 2\n`);
    w.commit();
    await passes(w);
    w.put('t.pem.txt', `head 2\n${pem('MIIb')}tail 2\n`);
    w.commit();
    const r = await push(w);
    stopped(r, remoteHead(w));
    names(r, [{ file: 't.pem.txt', kinds: ['private-key'] }]);
  });
  it('a merge of a main the remote has passes with no card', async () => {
    const w = world();
    w.git('checkout', '-qb', 'feature');
    w.put('f.txt', 'f\n');
    w.commit();
    w.git('checkout', '-q', 'main');
    w.put('k.txt', `t = ${KEY}\n`);
    w.commit(`says ${KEY}`);
    w.git('push', '-q', w.bare, 'main');
    w.git('checkout', '-q', 'feature');
    w.git('merge', '-q', '--no-edit', 'main');
    await passes(w);
  });
  it('that key replaced by another of the same kind raises a card, and so does the known key in a new or renamed file', async () => {
    for (const [f, change] of [['k.txt', (w: World) => w.put('k.txt', `one\ntwo\nt = ${OTHER}\nfour\n`)], ['new.txt', (w: World) => w.put('new.txt', `t = ${KEY}\n`)], ['moved.txt', (w: World) => { w.git('mv', 'k.txt', 'moved.txt'); w.put('moved.txt', `one\ntwo\nt = ${KEY}\nfour!\n`); }]] as const) {
      const w = known();
      change(w);
      w.commit();
      const r = await push(w);
      stopped(r, remoteHead(w));
      names(r, [file(f)]);
    }
  });
  it('more remote heads than 256: the one that has the history still counts', async () => {
    const w = known();
    const packed = Array.from({ length: 300 }, (_, i) => `${w.git('rev-parse', 'HEAD~1')} refs/heads/a${String(i).padStart(3, '0')}\n`).join('');
    fs.writeFileSync(path.join(w.bare, 'packed-refs'), `# pack-refs with: peeled fully-peeled sorted \n${packed}`);
    w.put('a.txt', 'a\n');
    w.commit();
    await passes(w);
  });
});

describe('the remote that is asked is the one that is pushed to', () => {
  const PUSH_URL = 'https://github.com/o/public.git';
  const second = (w: World): string => {
    const bare = path.join(path.dirname(w.bare), 'second.git');
    w.git('init', '-q', '--bare', bare);
    return bare;
  };
  it('pushurl differs from url: the fetch remote having the key does not hide it', async () => {
    const w = world();
    const bare2 = second(w);
    w.put('k.txt', `t = ${KEY}\n`);
    w.commit();
    w.git('push', '-q', w.bare, 'main');
    w.git('config', 'remote.origin.pushurl', PUSH_URL);
    const r = await push(w, { remotes: { [URL]: w.bare, [PUSH_URL]: bare2 } });
    stopped(r, remoteHead(w));
    names(r, [file('k.txt')]);
    expect(headOf(bare2)).toBeNull();
  });
  it('the remote URL changes after a push: the record of the old URL excludes nothing', async () => {
    const w = world();
    const bare2 = second(w);
    const remotes = { [URL]: w.bare, [PUSH_URL]: bare2 };
    const k = kernel(w);
    w.put('k.txt', `t = ${KEY}\n`);
    w.commit();
    expect((await k({ decision: 'allow', remotes })).ok).toBe(true);
    w.put('a.txt', 'a\n');
    w.commit();
    expect(await k({ remotes })).toMatchObject({ ok: true, autos: 1, card: null });
    w.git('remote', 'set-url', 'origin', PUSH_URL);
    const r = await k({ remotes });
    stopped(r, remoteHead(w));
    names(r, [file('k.txt')]);
  });
});

describe('gnomon_repo_create', () => {
  const NEW = 'https://github.com/o/fresh.git';
  const old = (): World => {
    const w = world(false);
    w.put('k.txt', `t = ${KEY}\n`);
    w.commit();
    w.put('k.txt', 'gone\n');
    w.commit();
    w.git('remote', 'remove', 'origin');
    return w;
  };
  for (const visibility of ['private', 'public']) {
    it(`${visibility}: a key in an old commit is on the card, with the commit, before gh runs`, async () => {
      const w = old();
      const gh: string[][] = [];
      let atCard = -1;
      const r = await push(w, { tool: 'gnomon_repo_create', args: { name: 'fresh', owner: 'o', visibility }, gh, onCard: () => void (atCard = gh.length) });
      expect(r).toMatchObject({ ok: false, why: 'denied', autos: 0 });
      expect([atCard, gh.length]).toEqual([0, 0]);
      names(r, [file('k.txt')]);
      noKey(r);
      const sha = w.git('rev-parse', 'HEAD');
      expect(r.card!.detail.sha).toBe(sha);
      expect(r.card!.lines).toContain(`branch: main at ${sha.slice(0, 12)} (this exact commit and its whole history are pushed; refs/heads/main → refs/heads/main, tracked)`);
    });
  }
  it('allowed: that commit is pushed; the branch moved after the card: nothing is created', async () => {
    const w = old();
    const sha = w.git('rev-parse', 'HEAD');
    const gh: string[][] = [];
    const o = { tool: 'gnomon_repo_create', args: { name: 'fresh', owner: 'o' }, decision: 'allow', gh, remotes: { [NEW]: w.bare } };
    const moved = await push(w, { ...o, onCard: () => { w.put('late.txt', 'late\n'); w.commit(); } });
    expect(moved).toMatchObject({ ok: false, why: 'remote-changed', remoteHead: null });
    expect(gh).toEqual([]);
    w.git('reset', '-q', '--hard', sha);
    expect(await push(w, o)).toMatchObject({ ok: true, remoteHead: sha });
    expect(gh).toHaveLength(1);
  });
  it('an incomplete scan is on its card too', async () => {
    const r = await push(old(), { tool: 'gnomon_repo_create', args: { name: 'fresh', owner: 'o' }, limits: { objectBytes: 10 } });
    expect(r.card!.detail.scanIncomplete).toMatch(/files are too large to read$/);
  });
});

describe('the daemon keeps answering', () => {
  it('several MB of text that makes the table rules backtrack: the event loop answers and the scan ends', async () => {
    const w = world();
    w.put('a.txt', 'a.'.repeat(1_500_000));
    w.put('b.txt', 'token.'.repeat(500_000));
    w.put('c.txt', 'a.a.token.a://b:'.repeat(200_000));
    w.commit();
    let gap = 0;
    let last = performance.now();
    let on = true;
    const tick = (): void => {
      gap = Math.max(gap, performance.now() - last);
      last = performance.now();
      if (on) setImmediate(tick);
    };
    tick();
    const t = performance.now();
    const r = await push(w, { limits: { deadlineMs: 20_000 } });
    on = false;
    expect(r.card?.detail.scanIncomplete).toBeUndefined();
    expect(performance.now() - t).toBeLessThan(20_000);
    expect(gap).toBeLessThan(500); // measured about 10 ms; the regex of the table takes 56 s for ONE piece of b.txt
  }, 60_000);
});

describe('findSecrets', () => {
  it('the private-key rules are the ones the matcher of this file was written from (the others: gnomon-contracts secret-rules.test.ts)', () => {
    expect(SECRET_RULES.filter((r) => r.kind === 'private-key').map((r) => `${r.source} ${r.flags} ${r.group ?? ''}`)).toMatchInlineSnapshot(`
      [
        "-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\\s\\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$) g ",
        "^[\\s\\S]*?-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?----- g ",
      ]
    `);
  });
  it('finds exactly what the table finds (generic-secret, url-password, jwt) in 20,000 random texts', () => {
    const parts = ['token', 'secret', 'api_key', 'API-key', 'apikey', 'passwd', 'password', 'credential', 'pass', 'a', 'Z', '9', '_', '-', '.', ':', '=', ' ', '\n', '"', "'", ',', ';', '/', '://', 'http://', 'u:p@', '@', '+', '\u00e9', 'abcdefgh', 'x1y2z3w4v5', 'eyJ', 'eyJabcdefgh', '.eyJabcdefgh.', 'eyJabcdefgh.eyJabcdefgh.abcdefgh'];
    let seed = 7;
    const rnd = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
    let found = 0;
    for (let i = 0; i < 20_000; i++) {
      const t = Array.from({ length: 2 + rnd(14) }, () => parts[rnd(parts.length)]!).join('');
      for (const kind of ['generic-secret', 'url-password', 'jwt']) {
        const rule = SECRET_RULES.find((r) => r.kind === kind)!;
        const want = [...t.matchAll(new RegExp(rule.source, rule.flags))].map((m) => [m.index, m.index + m[0].length]);
        found += want.length;
        expect(findSecrets(t).filter((x) => x.kind === kind).map((x) => [x.start, x.end]), JSON.stringify(t)).toEqual(want);
      }
    }
    expect(found).toBeGreaterThan(1000);
  });
  it('redactSecrets replaces every match and keeps the rest', () => {
    expect(redactSecrets(`a/${KEY}/b-${OTHER}.txt`)).toBe(`a/[REDACTED:${KIND}]/b-[REDACTED:${KIND}].txt`);
    expect(redactSecrets('plain/name.txt')).toBe('plain/name.txt');
  });
});

describe('a repo config key that changes diff output never reaches the scan', () => {
  for (const [key, value] of [['diff.orderFile', '/nonexistent/order'], ['diff.noprefix', 'true'], ['diff.mnemonicPrefix', 'true']] as const) {
    it(`${key} refuses unsafe-config`, async () => {
      const w = world();
      w.put('k.txt', `t = ${KEY}\n`);
      w.commit();
      w.git('config', key, value);
      const r = await push(w);
      expect(r).toMatchObject({ ok: false, why: 'unsafe-config', autos: 0, card: null, remoteHead: remoteHead(w) });
    });
  }
});

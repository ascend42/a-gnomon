// @gnomon-platform: darwin, linux
/**
 * #gnomon-wrapper launch contract (spec §11.1, §11.2 rule 2; M1.13, G-GUI-12
 * oracle "the token appears on any argv"): `gnomon up --wrapper` and
 * `gnomon dev up --wrapper` hand the launch grant to the parent (Gnomon.app)
 * ONLY on the stdout pipe it holds, as `gnomon-wrapper-channel:v1` lines.
 *
 * Falsifiers:
 *   - in-process: the grant is on the channel; stderr (the app's log) never
 *     carries the token; `quit` and EOF stop the kernel; a refusal (an
 *     unprovisioned home) arrives on the channel with the `gnomon identity
 *     init` step the app shows;
 *   - a stdout that is a regular file or stdin that is a terminal is refused
 *     `wrapper-channel` before any kernel starts, and the file holds no token;
 *   - real process, P07 style: the CLI is spawned with a clean env exactly as
 *     the app spawns it; while the token is live a `ps` sampler reads every
 *     process's argv AND env (`ps -E` on macOS, `ps e` on Linux) and never sees
 *     it. Positive control first: a process holding a control token on argv
 *     and another in env MUST be seen, or the run proves nothing.
 *   - #wrapper-identity (8.2.4 C, spec §11.1): Gnomon.app's channel is ONE
 *     socketpair end on fd 0 AND fd 1 (gnomon-wrapper src/kernel.rs
 *     spawn_on_channel). Spawned that way the kernel reads its commands and
 *     writes its lines over the one socket: up → (launch) → quit → down, exit
 *     0; a write-half shutdown from the app (its EOF) stops it, and its `down`
 *     still arrives on the same socket.
 * POSIX only: fd kinds, `ps`, the unix-socket kernel (G-WIN-05 row).
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { channelKind, serveWrapperChannel, WRAPPER_LAUNCH_CAP, WRAPPER_UNSAFE_ENV_NEXT, wrapperChannelProblem, type InProcessKernel } from '../src/cli/launch-tty.js';
import { runDevCommand } from '../src/cli/dev-cli.js';
import { runUpCommand } from '../src/cli/up-cli.js';
import { removeTree } from '../src/kernel/manifest/index.js';
import { privateTmpRoot } from './daemon-helpers.js';
import { PKG_ROOT } from './helpers.js';

const CLEAN = { env: {}, execArgv: ['--disable-sigusr1'] as string[] };
const TOKEN_RE = /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/;
// a launch grant needs the web endpoint, which needs the darwin `transport` sandbox profile: linux refuses web-launch (§15.5)
const NO_TRANSPORT = process.platform !== 'darwin';
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function world(): { userHome: string; devHome: string } {
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(privateTmpRoot(), 'gw-'))); // never world-writable /tmp
  cleanups.push(() => removeTree(d));
  return { userHome: d, devHome: path.join(d, 'devhome') };
}
const quiet = () => ({ stdin: new PassThrough(), stdout: { write: () => true }, stderr: { write: () => true } });

/** An in-memory channel: stdin the test writes, stdout lines parsed as they come. */
function channel() {
  const lines: Record<string, unknown>[] = [];
  const raw: string[] = [];
  const err: string[] = [];
  let buf = '';
  const stdin = new PassThrough();
  return {
    stdin,
    stdout: {
      write: (s: string) => {
        raw.push(s);
        buf += s;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          lines.push(JSON.parse(buf.slice(0, i)) as Record<string, unknown>);
          buf = buf.slice(i + 1);
        }
        return true;
      },
    },
    stderr: { write: (s: string) => (err.push(s), true) },
    lines,
    raw,
    err,
    async next(t: string, ms = 15_000): Promise<Record<string, unknown>> {
      const end = Date.now() + ms;
      for (;;) {
        const hit = lines.find((l) => l.t === t);
        if (hit) return hit;
        if (Date.now() > end) throw new Error(`no ${t} line; got ${JSON.stringify(lines.map((l) => l.t))} / ${err.join('')}`);
        await new Promise((r) => setTimeout(r, 20));
      }
    },
  };
}

describe('#gnomon-wrapper channel (in-process)', () => {
  it.skipIf(NO_TRANSPORT)('the grant is on the channel only: up → launch → quit → down; stderr never carries the token', async () => {
    const w = world();
    expect(await runDevCommand(['init', '--home', w.devHome], quiet(), { userHome: w.userHome, host: 'mac-1' })).toBe(0);
    const c = channel();
    const run = runDevCommand(['up', '--home', w.devHome, '--wrapper'], c, { userHome: w.userHome, runtime: CLEAN });
    await c.next('up');
    c.stdin.write('launch\n');
    const g = await c.next('launch');
    // a device with no stored day or night theme (this fresh home): no `look` on the line
    expect(Object.keys(g).sort()).toEqual(['bundleHash', 'expiresAt', 'kernelPublicKey', 'launchToken', 'port', 't', 'v']);
    expect(g.launchToken).toMatch(TOKEN_RE);
    expect(g.bundleHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(c.err.join('')).not.toContain(g.launchToken as string);
    expect(c.err.join('')).not.toMatch(/#launch=/);
    expect(c.err.join('')).toContain('DEV ONLY'); // the banner goes to stderr: stdout is the channel
    c.stdin.write('launch\n');
    const end = Date.now() + 10_000;
    while (c.lines.filter((l) => l.t === 'launch').length < 2 && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    const two = c.lines.filter((l) => l.t === 'launch');
    expect(two).toHaveLength(2);
    expect(two[1]!.launchToken).not.toBe(two[0]!.launchToken); // a fresh single-use token per request
    c.stdin.write('quit\n');
    expect(await run).toBe(0);
    expect((await c.next('down')).reason).toBe('signal');
  });

  it.skipIf(NO_TRANSPORT)('FALSIFIER: repeated launch commands are capped (one in flight, WRAPPER_LAUNCH_CAP a minute); quit mid-mint hands out no grant', async () => {
    const w = world();
    expect(await runDevCommand(['init', '--home', w.devHome], quiet(), { userHome: w.userHome, host: 'mac-1' })).toBe(0);
    const c = channel();
    const run = runDevCommand(['up', '--home', w.devHome, '--wrapper'], c, { userHome: w.userHome, runtime: CLEAN });
    await c.next('up');
    c.stdin.write('launch\nlaunch\n'); // the second arrives while the first is in flight
    await c.next('launch');
    expect(c.lines.filter((l) => l.t === 'launch-failed').map((l) => l.message)).toContain('a launch is already being minted');
    for (let i = 0; i < WRAPPER_LAUNCH_CAP + 3; i++) {
      const want = c.lines.length + 1; // counted BEFORE the write: a capped refusal is written synchronously
      c.stdin.write('launch\n');
      const end = Date.now() + 10_000;
      while (c.lines.length < want && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
    }
    const grants = c.lines.filter((l) => l.t === 'launch').length;
    expect(grants).toBe(WRAPPER_LAUNCH_CAP);
    expect(c.lines.some((l) => l.t === 'launch-failed' && String(l.message).includes('in a minute'))).toBe(true);
    // a launch then an immediate quit: the grant minted after stopping began is never written
    const before = c.lines.filter((l) => l.t === 'launch').length;
    c.stdin.write('quit\n');
    expect(await run).toBe(0);
    expect(c.lines.filter((l) => l.t === 'launch').length).toBe(before);
  });

  it('G-PRF-05: a grant with a look hint adds exactly `look` (day | night) to the launch line; no hint, or anything else, adds nothing; the url is never on the line', async () => {
    const lineFor = async (look: unknown): Promise<Record<string, unknown>> => {
      const c = channel();
      let exit!: (r: string) => void;
      const grant = { port: 4321, launchToken: 'T'.repeat(43), kernelPublicKey: 'KEY', bundleHash: `sha256:${'a'.repeat(64)}`, expiresAt: 7, url: 'http://127.0.0.1:4321/#launch=SHOULD-NOT-APPEAR', ...(look === undefined ? {} : { look }) };
      const k = { handle: { exited: new Promise<string>((res) => (exit = res)) }, client: {}, launch: async () => grant, launchAppBound: async () => grant, stop: async () => exit('quit') } as unknown as InProcessKernel;
      const done = serveWrapperChannel(k, c as never, { noun: 'gnomon', code: 'x', rows: [] } as never);
      c.stdin.write('launch\n');
      const g = await c.next('launch');
      c.stdin.write('quit\n');
      await done;
      expect(c.raw.join('') + c.err.join('')).not.toContain('SHOULD-NOT-APPEAR');
      return g;
    };
    const BASE = ['bundleHash', 'expiresAt', 'kernelPublicKey', 'launchToken', 'port', 't', 'v'];
    expect(Object.keys(await lineFor(undefined)).sort()).toEqual(BASE);
    for (const look of ['day', 'night']) {
      const g = await lineFor(look);
      expect(Object.keys(g).sort()).toEqual([...BASE, 'look'].sort());
      expect(g.look).toBe(look);
    }
    // the line is built from the two literals: a grant holding anything else puts no `look` on it
    for (const odd of ['auto', 'dusk', 'day&cwd=x', '', 1, null, { v: 'day' }]) expect(Object.keys(await lineFor(odd)).sort(), JSON.stringify(odd)).toEqual(BASE);
  });

  it('EOF on stdin (the app went away) stops the kernel', async () => {
    const w = world();
    expect(await runDevCommand(['init', '--home', w.devHome], quiet(), { userHome: w.userHome, host: 'mac-1' })).toBe(0);
    const c = channel();
    const run = runDevCommand(['up', '--home', w.devHome, '--wrapper'], c, { userHome: w.userHome, runtime: CLEAN });
    await c.next('up');
    c.stdin.end();
    expect(await run).toBe(0);
    await c.next('down');
  });

  it.skipIf(NO_TRANSPORT)('#setup-endpoint: an unprovisioned home gets a {t:setup} grant on the channel (not a refusal); quit aborts it; the token is on no stderr', async () => {
    const w = world();
    const c = channel();
    const opened: string[] = []; // spec §2.4 rule 10: the wrapper channel NEVER opens a browser, even with auto-open on
    const run = runUpCommand(['--wrapper'], c, { userHome: w.userHome, runtime: CLEAN, openEnv: {}, open: async (u) => (opened.push(u), { ok: true }) });
    const s = await c.next('setup');
    expect(Object.keys(s)).toEqual(expect.arrayContaining(['bundleHash', 'expiresAt', 'port', 'setupPublicKey', 'setupToken', 't']));
    expect(String(s.setupToken)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    c.stdin.write('quit\n');
    expect(await run).toBe(1);
    expect(c.err.join('')).not.toContain(String(s.setupToken));
    expect((await c.next('refused')).reason).toBe('stopped');
    expect(c.lines.some((l) => l.t === 'up')).toBe(false);
    expect(opened).toEqual([]);
  });

  it('FALSIFIER: an unsafe runtime is refused on the channel too (the app shows why it did not start)', async () => {
    const w = world();
    const c = channel();
    expect(await runUpCommand(['--wrapper'], c, { userHome: w.userHome, runtime: { env: { NODE_OPTIONS: '--require x' }, execArgv: ['--disable-sigusr1'] } })).toBe(1);
    const r = await c.next('refused');
    expect(r).toMatchObject({ reason: 'unsafe-env', next: [WRAPPER_UNSAFE_ENV_NEXT] }); // the fix is the app's, not a command line
  });
});

describe('#gnomon-wrapper channel kinds', () => {
  it('a regular file and a terminal are not a channel; a pipe or socketpair (libuv stdio) is', () => {
    const d = world().userHome;
    const fd = fs.openSync(path.join(d, 'out'), 'w', 0o600);
    cleanups.push(() => fs.closeSync(fd));
    expect(channelKind({ fd })).toBe('file');
    expect(channelKind({ isTTY: true })).toBe('tty');
    expect(channelKind({})).toBe('in-memory');
    // channelKind's own test (win32 too: there isFIFO() is false for a pipe, the S_IFIFO mode bit is not)
    const p = spawnSync(process.execPath, ['-e', `const fs=require('fs');const s=fs.fstatSync(1);process.stdout.write(s.isFIFO()||s.isSocket()||(s.mode&0o170000)===0o010000?'pipe':'no')`], { encoding: 'utf8' });
    expect(p.stdout).toBe('pipe');
    expect(wrapperChannelProblem({ stdin: new PassThrough(), stdout: { write: () => true, fd } as never, stderr: { write: () => true } })).toMatch(/stdout is a file/);
    expect(wrapperChannelProblem({ stdin: Object.assign(new PassThrough(), { isTTY: true }), stdout: { write: () => true }, stderr: { write: () => true } })).toMatch(/stdin is a tty/);
  });
});

/* ── real process (P07 style) ─────────────────────────────────────────── */

const CLI = path.join(PKG_ROOT, 'dist', 'cli', 'gnomon.js');
/** The env the app gives its kernel child (gnomon-wrapper src/kernel.rs child_env): an allowlist, no NODE_OPTIONS. */
const APP_ENV = (home: string): Record<string, string> => ({ HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8' });
/** The node flags the app passes (gnomon-wrapper src/kernel.rs NODE_FLAGS): `--disable-sigusr1`, first and only. */
const APP_NODE_FLAGS = ['--disable-sigusr1'];

/** Every process's argv + env, as one string (ps -E on macOS, ps e on Linux; own-user processes show env). */
function psAll(): string {
  const args = process.platform === 'darwin' ? ['-axww', '-E', '-o', 'pid=,command='] : ['axwwe', '-o', 'pid=,args='];
  const r = spawnSync('/bin/ps', args, { encoding: 'utf8', maxBuffer: 64 << 20 });
  return r.stdout ?? '';
}

function readLines(child: ChildProcess): { lines: Record<string, unknown>[]; bad: string[]; next(t: string, ms?: number): Promise<Record<string, unknown>> } {
  const lines: Record<string, unknown>[] = [];
  const bad: string[] = []; // re-review L-5: a non-JSON stdout line is recorded, never thrown inside the data handler
  let buf = '';
  child.stdout!.setEncoding('utf8');
  child.stdout!.on('data', (s: string) => {
    buf += s;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const l = buf.slice(0, i);
      buf = buf.slice(i + 1);
      try {
        lines.push(JSON.parse(l) as Record<string, unknown>);
      } catch {
        bad.push(l.slice(0, 200));
      }
    }
  });
  return {
    lines,
    bad,
    async next(t, ms = 20_000) {
      const end = Date.now() + ms;
      for (;;) {
        const hit = lines.find((l) => l.t === t);
        if (hit) return hit;
        if (Date.now() > end) throw new Error(`no ${t} line (got ${JSON.stringify(lines.map((l) => l.t))}; non-JSON ${JSON.stringify(bad)})`);
        await new Promise((r) => setTimeout(r, 25));
      }
    },
  };
}

describe('#gnomon-wrapper channel (real process, no token on any argv or env)', () => {
  it.skipIf(NO_TRANSPORT)('FALSIFIER (G-GUI-12): spawned as the app spawns it, the live token is on no process argv or env; the control is seen', async () => {
    expect(fs.existsSync(CLI), 'dist/cli/gnomon.js (run npm run build:gnomon)').toBe(true);
    const w = world();
    expect(await runDevCommand(['init', '--home', w.devHome], quiet(), { userHome: w.userHome, host: 'mac-1' })).toBe(0);

    // positive control: the sampler must see a token on argv and one in env
    // T-2026-11-30-003: base64url starts with '-' 1 time in 64, and node then read the control as an option ("bad
    // option") and exited before the sampler saw it. The control now ALWAYS starts with '-' (so every run proves the
    // case) and is passed after '--', where node hands it to the script as a plain argument.
    const ctlArgv = '-' + randomBytes(32).toString('base64url');
    const ctlEnv = randomBytes(32).toString('base64url');
    const ctl = spawn(process.execPath, ['-e', 'setTimeout(()=>{},20000)', '--', ctlArgv], { env: { ...APP_ENV(w.userHome), GNOMON_CTL: ctlEnv }, stdio: 'ignore' });
    cleanups.push(() => ctl.kill('SIGKILL'));
    // T-2026-10-19-012: under full-suite load the control may not be in the process table yet — re-snapshot until
    // it is (bounded ~5 s). Only the control's VISIBILITY is retried; the live-token samples below are not.
    const wantEnv = process.platform === 'darwin' || process.platform === 'linux';
    let seen = '';
    for (const end = Date.now() + 5_000; ; ) {
      seen = psAll();
      if (seen.includes(ctlArgv) && (!wantEnv || seen.includes(ctlEnv))) break;
      if (Date.now() > end) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(seen, 'control on argv').toContain(ctlArgv);
    if (wantEnv) expect(seen, 'control in env').toContain(ctlEnv);

    const child = spawn(process.execPath, [...APP_NODE_FLAGS, CLI, 'dev', 'up', '--home', w.devHome, '--wrapper'], { env: APP_ENV(w.userHome), stdio: ['pipe', 'pipe', 'pipe'] });
    // re-review L-5: the exit promise is captured at spawn, so an exit before the await is not missed
    const exited = new Promise<number | null>((r) => child.on('exit', (c) => r(c)));
    cleanups.push(() => child.kill('SIGKILL'));
    let err = '';
    child.stderr!.setEncoding('utf8').on('data', (s: string) => (err += s));
    const ch = readLines(child);
    await ch.next('up', 45_000); // re-review L-5: a cold kernel start under full-suite load
    child.stdin!.write('launch\n');
    const g = await ch.next('launch');
    const token = g.launchToken as string;
    expect(token).toMatch(TOKEN_RE);
    // sample while the token is live (60 s TTL): argv + env of every process, including the kernel's own children
    for (let i = 0; i < 10; i++) {
      expect(psAll().includes(token), `sample ${i}`).toBe(false);
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(err).not.toContain(token);
    child.stdin!.write('quit\n');
    expect(await exited).toBe(0);
    expect(ch.bad).toEqual([]);
  }, 90_000);

  it('FALSIFIER (T-2026-10-18-030): spawned WITHOUT --disable-sigusr1 the child refuses unsafe-env on the channel, naming the app rebuild', async () => {
    expect(fs.existsSync(CLI)).toBe(true);
    const w = world();
    expect(await runDevCommand(['init', '--home', w.devHome], quiet(), { userHome: w.userHome, host: 'mac-1' })).toBe(0);
    const r = spawnSync(process.execPath, [CLI, 'dev', 'up', '--home', w.devHome, '--wrapper'], { env: APP_ENV(w.userHome), stdio: ['pipe', 'pipe', 'pipe'], input: '', encoding: 'utf8', timeout: 20_000 });
    expect(r.status).toBe(1);
    const lines = r.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines).toEqual([{ v: 1, t: 'refused', code: 'dev', reason: 'unsafe-env', message: expect.stringContaining('--disable-sigusr1'), next: [WRAPPER_UNSAFE_ENV_NEXT] }]);
  }, 30_000);

  it('FALSIFIER: stdout redirected to a file is refused wrapper-channel; no kernel starts and the file holds no token', async () => {
    expect(fs.existsSync(CLI)).toBe(true);
    const w = world();
    expect(await runDevCommand(['init', '--home', w.devHome], quiet(), { userHome: w.userHome, host: 'mac-1' })).toBe(0);
    const file = path.join(w.userHome, 'leak.txt');
    const fd = fs.openSync(file, 'w', 0o600);
    const r = spawnSync(process.execPath, [...APP_NODE_FLAGS, CLI, 'dev', 'up', '--home', w.devHome, '--wrapper'], { env: APP_ENV(w.userHome), stdio: ['pipe', fd, 'pipe'], input: 'launch\n', encoding: 'utf8', timeout: 20_000 });
    fs.closeSync(fd);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('wrapper-channel');
    const out = fs.readFileSync(file, 'utf8');
    expect(out).not.toMatch(TOKEN_RE);
    expect(out).not.toContain('launchToken');
    expect(fs.existsSync(path.join(w.devHome, 'gnomond.pid'))).toBe(false);
  }, 30_000);
});

/** The app's channel (gnomon-wrapper spawn_on_channel): one connected unix stream socket, the child's end on fd 0 AND
 *  fd 1, the test holding the peer. Node cannot make a socketpair, so a private listener accepts one connection and
 *  the accepted end is handed to the child as both stdin and stdout (the same socket, as dup2 of one socketpair end). */
async function socketChannel(dir: string): Promise<{ app: net.Socket; childEnd: net.Socket }> {
  const sockPath = path.join(dir, 'ch.sock');
  const srv = net.createServer({ allowHalfOpen: true });
  await new Promise<void>((res) => srv.listen(sockPath, res));
  const accepted = new Promise<net.Socket>((res) => srv.once('connection', res));
  const app = net.connect({ path: sockPath, allowHalfOpen: true });
  await new Promise<void>((res) => app.once('connect', () => res()));
  const childEnd = await accepted;
  srv.close();
  cleanups.push(() => (app.destroy(), childEnd.destroy()));
  return { app, childEnd };
}

/** readLines over the app's end of the socket channel. */
function socketLines(app: net.Socket): { lines: Record<string, unknown>[]; next(t: string, ms?: number): Promise<Record<string, unknown>> } {
  const lines: Record<string, unknown>[] = [];
  let buf = '';
  app.setEncoding('utf8').on('data', (s: string) => {
    buf += s;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      lines.push(JSON.parse(buf.slice(0, i)) as Record<string, unknown>);
      buf = buf.slice(i + 1);
    }
  });
  return {
    lines,
    async next(t, ms = 20_000) {
      const end = Date.now() + ms;
      for (;;) {
        const hit = lines.find((l) => l.t === t);
        if (hit) return hit;
        if (Date.now() > end) throw new Error(`no ${t} line (got ${JSON.stringify(lines.map((l) => l.t))})`);
        await new Promise((r) => setTimeout(r, 25));
      }
    },
  };
}

describe('#wrapper-identity: the wrapper channel over ONE socket on fd 0 and fd 1 (spec §11.1)', () => {
  it('the child sees one unix stream socket on fd 0 and fd 1, and channelKind calls it a socket', async () => {
    const { app, childEnd } = await socketChannel(world().userHome);
    const probe = `const fs=require('fs');const a=fs.fstatSync(0),b=fs.fstatSync(1);process.stdout.write(JSON.stringify({s0:a.isSocket(),s1:b.isSocket(),same:a.ino===b.ino&&a.dev===b.dev})+'\\n')`;
    const child = spawn(process.execPath, ['-e', probe], { stdio: [childEnd, childEnd, 'pipe'] });
    childEnd.destroy(); // the parent keeps no copy of the child's end (spawn_on_channel drops its Command)
    const ch = socketLines(app);
    await new Promise((r) => child.on('exit', r));
    for (let i = 0; i < 40 && ch.lines.length === 0; i++) await new Promise((r) => setTimeout(r, 25));
    expect(ch.lines[0]).toEqual({ s0: true, s1: true, same: true });
    expect(channelKind({ fd: (app as unknown as { _handle: { fd: number } })._handle.fd })).toBe('socket');
  });

  it.skipIf(NO_TRANSPORT)('spawned as the app spawns it: up → launch → quit → down over the socket, exit 0', async () => {
    expect(fs.existsSync(CLI)).toBe(true);
    const w = world();
    expect(await runDevCommand(['init', '--home', w.devHome], quiet(), { userHome: w.userHome, host: 'mac-1' })).toBe(0);
    const { app, childEnd } = await socketChannel(w.userHome);
    const child = spawn(process.execPath, [...APP_NODE_FLAGS, CLI, 'dev', 'up', '--home', w.devHome, '--wrapper'], { env: APP_ENV(w.userHome), stdio: [childEnd, childEnd, 'pipe'] });
    childEnd.destroy();
    const exited = new Promise<number | null>((r) => child.on('exit', (c) => r(c)));
    cleanups.push(() => child.kill('SIGKILL'));
    let err = '';
    child.stderr!.setEncoding('utf8').on('data', (s: string) => (err += s));
    const ch = socketLines(app);
    await ch.next('up', 45_000);
    app.write('launch\n');
    const g = await ch.next('launch');
    expect(String(g.launchToken)).toMatch(TOKEN_RE);
    expect(err).not.toContain(String(g.launchToken));
    app.write('quit\n');
    await ch.next('down');
    expect(await exited).toBe(0);
  }, 90_000);

  it("the app's EOF (a write-half shutdown, the socket stays open) stops the kernel; its down line still arrives", async () => {
    expect(fs.existsSync(CLI)).toBe(true);
    const w = world();
    expect(await runDevCommand(['init', '--home', w.devHome], quiet(), { userHome: w.userHome, host: 'mac-1' })).toBe(0);
    const { app, childEnd } = await socketChannel(w.userHome);
    const child = spawn(process.execPath, [...APP_NODE_FLAGS, CLI, 'dev', 'up', '--home', w.devHome, '--wrapper'], { env: APP_ENV(w.userHome), stdio: [childEnd, childEnd, 'pipe'] });
    childEnd.destroy();
    const exited = new Promise<number | null>((r) => child.on('exit', (c) => r(c)));
    cleanups.push(() => child.kill('SIGKILL'));
    child.stderr!.resume();
    const ch = socketLines(app);
    await ch.next('up', 45_000);
    app.end(); // shutdown(SHUT_WR): gnomon-wrapper close_channel
    expect(await exited).toBe(0);
    await ch.next('down');
  }, 90_000);
});

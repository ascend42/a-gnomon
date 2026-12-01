/**
 * #net-guard / #session-egress ENFORCED (8.2.4 D4 chunk D2; arky-d4-plan §2d, §2e and the Addendum; spec §3.4.6).
 * The generated GUARDED session profile under the real sandbox-exec, with the real SessionEgressProxy and the real lsof
 * peer attribution. A stand-in "claude" (a node script this test spawns, as the p-guard-sbpl probe did) and its child.
 *   G-TNT-42 (the plan's G-TNT-26): under the guarded profile a child's direct connect, its DNS, its loopback connect
 *     to a non-proxy port and every IP bind fail; the proxy port and the kernel socket work.
 *   G-TNT-43 (the plan's G-TNT-27): through the proxy an API-host CONNECT from the child pid is refused with the body,
 *     from the stand-in claude pid allowed; another host from claude is refused.
 *   G-TNT-74: the KERNEL's render path (sessionLaunchPlan with `guard`) refuses a Bash-like grandchild's raw TCP connect
 *     (sh -> nc) to a listener on a non-loopback interface address; the un-guarded plan reaches it (the control).
 *   The sweep attribution (for D3) on real processes: the spawned tree (marker-denied, control-allowed) is returned;
 *     a setsid orphan is counted, not returned; nothing the test did not spawn is ever returned. NOTHING IS SIGNALLED
 *     on a sweep result: the test kills only the group it spawned and the orphan whose pid it wrote itself.
 * Never the internet: the proxy's dialler is a local server.
 */
// @gnomon-platform: darwin
import { spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { darwinFloor, sessionLaunchPlan } from '../src/kernel/sandbox/session.js';
import { sessionProfileSbpl } from '../src/platform/darwin/session-sbpl.js';
import { SessionEgressProxy, NET_GUARD_DENY_BODY, type NetRefusedRow } from '../src/kernel/sandbox/session-egress.js';
import { peerPids } from '../src/platform/darwin/peer-pid.js';
import { nativeProcSource, sweepCandidates } from '../src/platform/darwin/spawn-sweep.js';
import { sessionWorld, worldPolicy, type SessionWorld } from './session-helpers.js';

const SANDBOX_OK = darwinFloor().ok;
const CLANG_OK = SANDBOX_OK && spawnSync('/usr/bin/xcrun', ['--find', 'clang'], { encoding: 'utf8' }).status === 0;

const STAND_IN = `import net from 'node:net';
import dns from 'node:dns';
import { spawn } from 'node:child_process';
const PX = Number(process.env.PX);
const connect = (host) => new Promise((res) => {
  const s = net.connect(PX, '127.0.0.1', () => s.write('CONNECT ' + host + ':443 HTTP/1.1\\r\\nHost: ' + host + ':443\\r\\nProxy-Authorization: ' + process.env.AUTH + '\\r\\n\\r\\n'));
  let b = '';
  const t = setTimeout(() => res('timeout'), 10000);
  s.on('data', (d) => { b += d; if (b.includes('\\r\\n\\r\\n')) { setTimeout(() => { clearTimeout(t); s.destroy(); res(b.split('\\r\\n')[0] + (b.includes('has no network') ? ' +body' : '')); }, 50); } });
  s.on('error', (e) => { clearTimeout(t); res('error ' + e.code); });
});
const tcp = (host, port) => new Promise((res) => {
  const s = net.connect(port, host, () => { s.destroy(); res('connected'); });
  s.on('error', (e) => res(e.code));
  setTimeout(() => { s.destroy(); res('timeout'); }, 5000);
});
const bind = (host) => new Promise((res) => {
  const srv = net.createServer();
  srv.on('error', (e) => res(e.code));
  srv.listen(0, host, () => { srv.close(); res('bound'); });
});
const out = { pid: process.pid };
if (process.argv[2] === 'claude') {
  out.api = await connect('api.anthropic.com');
  out.other = await connect('example.com');
  out.ksock = await new Promise((res) => { const s = net.connect(process.env.KSOCK, () => s.write('ping\\n')); s.on('data', (d) => { s.destroy(); res(String(d).trim()); }); s.on('error', (e) => res('error ' + e.code)); });
  out.child = await new Promise((res) => {
    const c = spawn(process.execPath, [process.argv[1], 'child'], { stdio: ['ignore', 'pipe', 'inherit'] });
    let o = '';
    c.stdout.on('data', (d) => { o += d; });
    c.on('exit', () => { try { res(JSON.parse(o.trim().split('\\n').pop())); } catch { res({ raw: o }); } });
  });
} else {
  out.api = await connect('api.anthropic.com');
  out.direct = await tcp('1.1.1.1', 443);
  out.loopback = await tcp('127.0.0.1', Number(process.env.LISTEN));
  out.dns = await new Promise((res) => dns.lookup('example.com', (e, a) => res(e ? 'error ' + e.code : a)));
  out.bindAny = await bind('0.0.0.0');
  out.bindLo = await bind('127.0.0.1');
}
process.stdout.write(JSON.stringify(out) + '\\n');
`;

let w: SessionWorld;
let proxy: SessionEgressProxy;
let target: net.Server;
let listener: http.Server;
let ksrv: net.Server;
let listenPort = 0;
let ksock = '';
let marker = '';
let control = '';
const rows: NetRefusedRow[] = [];

beforeAll(async () => {
  if (!SANDBOX_OK) return;
  w = sessionWorld();
  target = net.createServer((s) => s.on('data', () => s.end()));
  await new Promise<void>((r) => target.listen(0, '127.0.0.1', () => r()));
  const tport = (target.address() as net.AddressInfo).port;
  listener = http.createServer((_q, s) => s.end('listener-ok'));
  await new Promise<void>((r) => listener.listen(0, '127.0.0.1', () => r()));
  listenPort = (listener.address() as net.AddressInfo).port;
  ksock = path.join(w.root, 'k.sock');
  ksrv = net.createServer((s) => s.on('data', () => s.end('pong\n')));
  await new Promise<void>((r) => ksrv.listen(ksock, () => r()));
  proxy = new SessionEgressProxy({ hsid: 'h-guard', append: (_k, r) => void rows.push(r), peer: peerPids, dial: { resolve: async () => '93.184.216.34', connect: () => net.connect({ host: '127.0.0.1', port: tport }) } });
  await proxy.listen();
  const nonce = randomBytes(6).toString('hex');
  // a READABLE, kernel-owned dir: the control must be allowed by the session profile (the Gnomon home is read-denied,
  // so a control there would be denied too and nothing would be attributed — fail closed, never a false hit)
  marker = path.join(w.root, `spawn-${nonce}`);
  control = path.join(w.root, `control-${nonce}`);
  fs.writeFileSync(marker, '');
  fs.writeFileSync(control, '');
});

afterAll(async () => {
  if (!SANDBOX_OK) return;
  await proxy.close();
  target.close();
  listener.close();
  ksrv.close();
  w.cleanup();
});

const profile = (): string => sessionProfileSbpl(worldPolicy(w), { uid: process.getuid!(), tmpdir: os.tmpdir(), home: w.userHome, roots: [w.cwd] }, { proxyPort: proxy.port, kernelSock: ksock, markerPath: marker });

describe.runIf(SANDBOX_OK)('#net-guard the guarded profile and the session proxy, enforced', () => {
  it('G-TNT-42 + G-TNT-43: the stand-in claude reaches the API host and the kernel socket; its child reaches nothing', async () => {
    const script = path.join(w.cwd, 'stand-in.mjs');
    fs.writeFileSync(script, STAND_IN);
    const auth = `Basic ${Buffer.from(`gnomon:${proxy.nonce}`).toString('base64')}`;
    const env = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: w.userHome, TMPDIR: os.tmpdir(), PX: String(proxy.port), AUTH: auth, KSOCK: ksock, LISTEN: String(listenPort) };
    const sp = spawn('/usr/bin/sandbox-exec', ['-p', profile(), process.execPath, script, 'claude'], { cwd: w.cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    proxy.setClaudePid(sp.pid!);
    let o = '';
    let e = '';
    sp.stdout.on('data', (d) => (o += d));
    sp.stderr.on('data', (d) => (e += d));
    await new Promise<void>((r) => sp.on('exit', () => r()));
    const out = JSON.parse(o.trim().split('\n').pop() ?? '{}') as Record<string, unknown> & { child: Record<string, string> };
    expect(out.pid, e).toBe(sp.pid); // sandbox-exec execs node: the stand-in pid is the spawned pid
    // G-TNT-43: the claude pid to an API host is a tunnel; to another host, refused; its child to the API host, refused with the body
    expect(out.api).toMatch(/^HTTP\/1\.1 200/);
    expect(out.other).toMatch(/^HTTP\/1\.1 403 .*\+body$/);
    expect(out.child.api).toMatch(/^HTTP\/1\.1 403 .*\+body$/);
    expect(proxy.claudeConnectSeen).toBe(true);
    expect(rows.map((r) => [r.host, r.by, r.why])).toEqual(expect.arrayContaining([
      ['example.com', 'claude', 'no-network'],
      ['api.anthropic.com', 'child', 'peer-not-claude'],
    ]));
    // G-TNT-42: the kernel socket works; direct, loopback (non-proxy port), DNS and every IP bind fail
    expect(out.ksock).toBe('pong');
    expect(out.child.direct).toBe('EPERM');
    expect(out.child.loopback).toBe('EPERM');
    expect(out.child.dns).toMatch(/^error /);
    expect(out.child.bindAny).toBe('EPERM');
    expect(out.child.bindLo).toBe('EPERM');
    expect(NET_GUARD_DENY_BODY).toContain('has no network');
  });

  // G-TNT-74 (8.2.4 netguard-leak triage: p-netguard C's `nc 1.1.1.1 443` connected because the probe's stream runs
  // dropped `guard`, not because the profile allowed it). The KERNEL's render path (sessionLaunchPlan with `guard`),
  // a Bash-like grandchild (sh -> /usr/bin/nc), a raw TCP connect to a listener on a NON-loopback interface address:
  // refused under the guarded plan, connected under the un-guarded plan (the control). No interface: 1.1.1.1, refused
  // only (no internet control). `nc -z -w 2` exits 0 on a connect.
  it('G-TNT-74: under the kernel-rendered guarded plan a raw TCP connect to a non-proxy, non-loopback address fails', async () => {
    const ifAddr = Object.values(os.networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal)?.address;
    let srv: net.Server | null = null;
    let port = 443;
    if (ifAddr) {
      srv = net.createServer((s) => s.end());
      await new Promise<void>((r) => srv!.listen(0, ifAddr, () => r()));
      port = (srv.address() as net.AddressInfo).port;
    }
    const host = ifAddr ?? '1.1.1.1';
    const extras = { uid: process.getuid!(), tmpdir: os.tmpdir(), home: w.userHome, roots: [w.cwd] };
    const run = (guarded: boolean): Promise<number | null> => {
      const p = sessionLaunchPlan({ policy: worldPolicy(w), binaryReal: '/bin/sh', argv: ['-c', `/usr/bin/nc -z -w 2 ${host} ${port}`], extras, ...(guarded ? { guard: { proxyPort: proxy.port, kernelSock: ksock, markerPath: marker } } : {}) }, 'darwin');
      expect(p.network).toBe(guarded ? 'full' : 'partial');
      return new Promise((r) => {
        const c = spawn(p.command, p.args, { cwd: w.cwd, env: { PATH: '/usr/bin:/bin', HOME: w.userHome }, stdio: 'ignore' });
        c.on('exit', (code) => r(code));
      });
    };
    try {
      expect(await run(true)).not.toBe(0);
      if (srv) expect(await run(false)).toBe(0); // the control: the listener is reachable, so the refusal is the profile's
    } finally {
      srv?.close();
    }
  }, 30_000);

  it.runIf(CLANG_OK)('the sweep names the spawned tree (marker-denied, control-allowed), counts a setsid orphan, returns nothing else', async () => {
    const token = `gnomon-sweep-test-${randomBytes(4).toString('hex')}`;
    const orphanPidFile = path.join(w.cwd, 'orphan.pid');
    // the root sh (its own group: detached), a plain child, and an orphan that leaves both the tree and the group
    const sh = `sleep 60 & (/usr/bin/perl -MPOSIX -e 'POSIX::setsid(); open(my $f, ">", $ARGV[1]); print $f $$; close $f; sleep 60' ${token} '${orphanPidFile}' &) ; sleep 60`;
    const startedAtMs = Date.now();
    const sp = spawn('/usr/bin/sandbox-exec', ['-p', profile(), '/bin/sh', '-c', sh], { cwd: w.cwd, env: { PATH: '/usr/bin:/bin', HOME: w.userHome }, stdio: 'ignore', detached: true });
    const root = sp.pid!;
    let orphan = 0;
    try {
      const until = Date.now() + 5_000;
      while (Date.now() < until && !fs.existsSync(orphanPidFile)) await new Promise((r) => setTimeout(r, 50));
      await new Promise((r) => setTimeout(r, 200));
      orphan = Number(fs.readFileSync(orphanPidFile, 'utf8').trim());
      const r = await sweepCandidates({ claudePid: root, pgid: root, startedAtMs, markerPath: marker, controlPath: control }, { helperDir: path.join(w.home, 'bin') });
      expect(r.ok, JSON.stringify(r)).toBe(true);
      if (!r.ok) return;
      expect(r.candidates).toContain(root);
      expect(r.candidates.length).toBeGreaterThanOrEqual(2); // the root sh and its sleep (the subshell may have exited)
      expect(r.candidates).not.toContain(orphan);
      expect(r.unattributed).toBeGreaterThanOrEqual(1);
      // every candidate is in the group the test spawned (checked independently with ps)
      for (const pid of r.candidates) {
        const pg = Number(spawnSync('/bin/ps', ['-o', 'pgid=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim());
        expect(pg, `pid ${pid}`).toBe(root);
      }
      // Aegis 824 M5: the helper's kill op re-checks right before kill(2): a wrong start time is skipped, the exact
      // (pid, start) of the spawned root is killed; the orphan is never asked for
      const src = nativeProcSource(path.join(w.home, 'bin'));
      const rootRow = r.targets.find((t) => t.pid === root)!;
      const [wrong] = await src.kill!(marker, control, [{ pid: root, startUs: rootRow.startUs + 1 }]);
      expect(wrong).toMatchObject({ pid: root, killed: false, why: 'start' });
      const [right] = await src.kill!(fs.realpathSync.native(marker), fs.realpathSync.native(control), [rootRow]);
      expect(right).toMatchObject({ pid: root, startUs: rootRow.startUs, killed: true });
    } finally {
      // only what this test spawned: its own group, and the orphan whose pid IT wrote (checked by its unique token)
      try {
        process.kill(-root, 'SIGKILL');
      } catch {
        /* gone */
      }
      if (orphan > 1) {
        const args = spawnSync('/bin/ps', ['-o', 'args=', '-p', String(orphan)], { encoding: 'utf8' }).stdout;
        if (args.includes(token)) process.kill(orphan, 'SIGKILL');
      }
    }
  }, 60_000);
});

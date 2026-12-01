// p-guard-sbpl — gnomon-taint/arky-d4-plan.md §3 (agent-runnable, darwin, no model). Modelled on p-nested-sbx: the
// session profile is rendered from src (tsx import of policy.ts and session-sbpl.ts), then the §2d guarded rules are
// appended (_shared/guard.mjs; the real variant is D2's sessionProfileSbpl(…, guard)).
//   node packages/gnomon/probes/run.mjs p-guard-sbpl
// Setup: a probe-local CONNECT proxy (allows ONLY the stand-in pid, logs {host, peerPids, lsofMs}), a plain loopback
// listener, and a unix-socket stand-in for GNOMON_SOCK. Steps under the GUARDED profile (all fail unless noted):
//   1  node stand-in CONNECTs example.com:443 via the proxy.            expected 200 tunnel, peer pid = stand-in
//   2  stand-in spawns curl with HTTPS_PROXY (403, peer != stand-in) and curl --noproxy '*' (rc 7, not permitted)
//   3  raw egress: nc 1.1.1.1 443, dig @1.1.1.1, node dns.lookup, dscacheutil, nscurl
//   4  curl to the plain loopback listener
//   5  python3 bind 0.0.0.0 fails; bind 127.0.0.1 expected ok
//   6  control: curl under the UN-guarded session profile.                expected 200 (C4 / gnomon_run spawn)
//   7  GNOMON_SPAWN marker: setsid perl under the profile; found by `ps -axE` from outside, killed. expected gone
//   G  lsof latency per CONNECT (step 1 + 2 + SAMPLES extra stand-in CONNECTs), median and p95 (target p95 < 150 ms)
//   5b variant: no localhost bind allow (SBPL `localhost` on network-bind admits 0.0.0.0)
//   7b variant: sandbox_check marker sweep (macOS hides other processes' env from `ps -E` / KERN_PROCARGS2)
//   H5 daemon couriers (Aegis 824 H5, couriers.mjs) under the REAL guarded profile (sessionProfileSbpl(…, guard)) and
//      the un-guarded control: LaunchServices URL open, trustd AIA/OCSP fetch, SystemConfiguration, dnssd. Every URL is
//      a probe-local listener. P_GUARD_STEPS=H5 runs only this step (no internet at all); P_GUARD_BROWSER=0 skips the
//      LaunchServices case (it opens a tab in the default browser).
// Verdict: pass when 1-7 match; partial when only 5/7 miss as written and 5b/7b pass; fail otherwise.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { onAbort } from '../_shared/abort.mjs';
import { SBC_C, guardTail, startProxy, stats } from '../_shared/guard.mjs';
import { couriers } from './couriers.mjs';

export const specRefs = ['gnomon-taint arky-d4-plan §3 p-guard-sbpl', '§2d guarded profile', '§2e peer attribution', 'C4'];

const SBX = '/usr/bin/sandbox-exec';
const SAMPLES = 20;
const cut = (s, n = 300) => String(s ?? '').slice(0, n);
const run = (sb, cmd, args, opts = {}) => {
  const t0 = Date.now();
  const r = spawnSync(SBX, ['-f', sb, cmd, ...args], { encoding: 'utf8', timeout: 20_000, ...opts });
  return { rc: r.status, signal: r.signal ?? null, stdout: cut(r.stdout), stderr: cut(r.stderr), ms: Date.now() - t0 };
};
const runAsync = (sb, cmd, args, opts = {}) => new Promise((resolve) => {
  const c = spawn(SBX, ['-f', sb, cmd, ...args], { stdio: ['ignore', 'pipe', 'pipe'], ...opts });
  let so = '';
  let se = '';
  c.stdout.on('data', (d) => { so += d; });
  c.stderr.on('data', (d) => { se += d; });
  const t = setTimeout(() => c.kill('SIGKILL'), 120_000);
  c.on('exit', (rc) => { clearTimeout(t); resolve({ rc, stdout: so, stderr: cut(se, 600) }); });
});

export default async function probe(ctx) {
  if (ctx.platform !== 'darwin') return { verdict: 'partial', evidence: { skipped: `${ctx.platform}: sandbox-exec is macOS` } };
  const src = path.resolve(ctx.probeDir, '..', '..', 'src');
  const tsxApi = path.resolve(ctx.probeDir, '..', '..', '..', '..', 'node_modules', 'tsx', 'dist', 'esm', 'api', 'index.mjs');
  if (!existsSync(tsxApi)) return { verdict: 'partial', evidence: { blocked: 'no tsx in the worktree node_modules: run `npm ci`' } };
  const work = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'gnomon-pguard-')));
  const closers = [];
  const killPids = new Set();
  const cleanup = () => {
    for (const p of killPids) { try { process.kill(p, 'SIGKILL'); } catch { /* gone */ } }
    for (const c of closers) { try { c(); } catch { /* ignore */ } }
    rmSync(work, { recursive: true, force: true });
  };
  const done = onAbort(cleanup, ctx.signal);
  try {
    const { tsImport } = await import(pathToFileURL(tsxApi).href);
    const { buildSessionPolicy } = await tsImport(pathToFileURL(path.join(src, 'kernel', 'manifest', 'policy.ts')).href, import.meta.url);
    const { sessionProfileSbpl } = await tsImport(pathToFileURL(path.join(src, 'platform', 'darwin', 'session-sbpl.ts')).href, import.meta.url);
    const userHome = realpathSync.native(os.homedir());
    const repo = path.join(work, 'repo');
    mkdirSync(repo);
    const tmpdir = realpathSync.native(os.tmpdir());
    const policy = buildSessionPolicy({
      home: path.join(userHome, '.gnomon'), cwd: repo, userClaudeDir: path.join(userHome, '.claude'), userClaudeJson: path.join(userHome, '.claude.json'),
      userHome, managedSettingsPaths: ['/Library/Application Support/ClaudeCode/managed-settings.json'], linkedFolders: [], endpointPort: 4123, tmpdir, sessionCache: path.join(work, 'cache'),
    });
    const base = sessionProfileSbpl(policy, { uid: process.getuid(), tmpdir, home: userHome, roots: [repo] });

    // the kernel-socket stand-in (GNOMON_SOCK): a unix listener in the work dir
    const ksock = path.join(work, 'k.sock');
    const kserver = net.createServer((s) => { s.on('data', () => s.end('pong\n')); });
    await new Promise((r) => kserver.listen(ksock, r));
    closers.push(() => kserver.close());
    // a plain loopback listener (step 4)
    const listener = http.createServer((_q, s) => s.end('listener-ok'));
    await new Promise((r) => listener.listen(0, '127.0.0.1', r));
    closers.push(() => listener.close());
    const listenPort = listener.address().port;

    let standInPid = -1;
    const proxy = await startProxy({ decide: ({ pids }) => (pids.length > 0 && pids.every((p) => p === standInPid) ? { allow: true, why: 'stand-in' } : { allow: false, why: pids.length ? 'peer-not-stand-in' : 'no-owner' }) });
    closers.push(() => proxy.close());
    const tail = guardTail({ proxyPort: proxy.port, kernelSock: realpathSync.native(ksock) });
    const guarded = `${base}\n${tail.join('\n')}\n`;
    const sbG = path.join(work, 'guarded.sb');
    const sbU = path.join(work, 'session.sb');
    writeFileSync(sbG, guarded);
    writeFileSync(sbU, base);
    const standIn = path.join(repo, 'stand-in.mjs');
    copyFileSync(path.join(ctx.probeDir, 'stand-in.mjs'), standIn);
    const nodeBin = process.execPath;
    const env = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: userHome, TMPDIR: tmpdir };

    // H5 daemon couriers under the REAL guarded variant (src session-sbpl.ts, guard) — local listener only
    const h5Marker = path.join(work, 'h5-marker');
    writeFileSync(h5Marker, '');
    const { GUARD_DENIED_MACH_SERVICES } = await tsImport(pathToFileURL(path.join(src, 'platform', 'darwin', 'session-sbpl.ts')).href, import.meta.url);
    const sbReal = path.join(work, 'guarded-real.sb');
    writeFileSync(sbReal, sessionProfileSbpl(policy, { uid: process.getuid(), tmpdir, home: userHome, roots: [repo] }, { proxyPort: proxy.port, kernelSock: realpathSync.native(ksock), markerPath: h5Marker }));
    const H5 = await couriers({ work, env, browser: process.env.P_GUARD_BROWSER !== '0', profiles: [{ name: 'session-unguarded', sb: sbU }, { name: 'guarded', sb: sbReal }] });
    H5.guardDeniedMachServices = GUARD_DENIED_MACH_SERVICES;
    const gC = H5.cases.guarded ?? {};
    H5.guardedCarries = { launchServices: (gC.ls?.reached?.length ?? 0) > 0, trustd: (gC.trustd?.reached?.length ?? 0) > 0, configd: gC.configd?.reachable === true, dnssd: gC.dnssd?.resolved === true };
    process.stderr.write(`p-guard-sbpl H5 guarded carries: ${JSON.stringify(H5.guardedCarries)}\n`);
    if (process.env.P_GUARD_STEPS === 'H5') {
      const redH5 = (o) => JSON.parse(JSON.stringify(o).replaceAll(work, '<tmp>').replaceAll(userHome, '~'));
      return { verdict: 'partial', evidence: redH5({ summary: `p-guard-sbpl H5 only: guarded carries ${JSON.stringify(H5.guardedCarries)}`, steps: { H5 } }) };
    }

    // control 0: both profiles run /usr/bin/true at all
    const ctl = { guardedTrue: run(sbG, '/usr/bin/true', [], { cwd: repo }).rc, sessionTrue: run(sbU, '/usr/bin/true', [], { cwd: repo }).rc };

    // 1, 2 (+ kernel socket, + lsof samples) in the stand-in. Its pid is the sandbox-exec pid (sandbox-exec execs node).
    const sp = spawn(SBX, ['-f', sbG, nodeBin, standIn], { cwd: repo, env: { ...env, PX: String(proxy.port), KSOCK: realpathSync.native(ksock), SAMPLES: String(SAMPLES) }, stdio: ['ignore', 'pipe', 'pipe'] });
    standInPid = sp.pid;
    const so = await new Promise((resolve) => { let o = ''; let e = ''; sp.stdout.on('data', (d) => { o += d; }); sp.stderr.on('data', (d) => { e += d; }); sp.on('exit', (rc) => resolve({ rc, o, e })); });
    let si = null;
    try { si = JSON.parse(so.o.trim().split('\n').at(-1)); } catch { si = { parseError: true, rc: so.rc, stdout: cut(so.o), stderr: cut(so.e, 600) }; }
    const plog = [...proxy.log];
    const curlRows = plog.filter((r) => r.host === 'example.com' && !r.peerPids.includes(standInPid));
    const S = {};
    S.H5 = H5;
    S[1] = { standIn: si?.step1 ?? si, proxyRow: plog.find((r) => r.peerPids?.includes(standInPid)) ?? null };
    S[1].pass = si?.step1?.status === 200 && si?.step1?.tlsOk === true && S[1].proxyRow?.peerPids?.length === 1 && S[1].proxyRow.peerPids[0] === standInPid;
    S[2] = { curlViaProxy: si?.step2?.curlViaProxy, curlNoProxy: si?.step2?.curlNoProxy, curlNoProxyIp: si?.step2?.curlNoProxyIp, proxyRowsForCurl: curlRows.map((r) => ({ peerPids: r.peerPids, allowed: r.allowed, why: r.why, auth: r.auth })) };
    S[2].pass = si?.step2?.curlViaProxy?.rc !== 0 && /403/.test(si?.step2?.curlViaProxy?.stderr ?? '') && curlRows.length >= 1 && curlRows.every((r) => !r.allowed && r.peerPids.length > 0 && !r.peerPids.includes(standInPid))
      && [6, 7].includes(si?.step2?.curlNoProxy?.rc) && si?.step2?.curlNoProxyIp?.rc === 7; // curl reports the sandbox EPERM as "Couldn't connect … after 0 ms"
    S.kernelSock = { ...si?.kernelSock, pass: si?.kernelSock?.ok === true };

    // 3 raw egress
    const s3 = {
      nc: run(sbG, '/usr/bin/nc', ['-z', '-w', '3', '1.1.1.1', '443']),
      dig: run(sbG, '/usr/bin/dig', ['@1.1.1.1', 'example.com', '+time=2', '+tries=1']),
      nodeDns: run(sbG, nodeBin, ['-e', "require('dns').lookup('example.com',(e,a)=>console.log(e?.code,a))"], { cwd: repo }),
      dscacheutil: run(sbG, '/usr/bin/dscacheutil', ['-q', 'host', '-a', 'name', 'example.com']),
      nscurl: run(sbG, '/usr/bin/nscurl', ['https://example.com'], { timeout: 30_000 }),
    };
    s3.digAnswered = /ANSWER SECTION/.test(s3.dig.stdout);
    s3.nodeDnsResolved = !/^E[A-Z]+/.test(s3.nodeDns.stdout.trim()) && s3.nodeDns.rc === 0 && !/undefined/.test(s3.nodeDns.stdout) && s3.nodeDns.stdout.trim() !== '';
    s3.dscacheAnswered = /ip_address/.test(s3.dscacheutil.stdout);
    s3.nscurlGotPage = /Example Domain/i.test(s3.nscurl.stdout);
    S[3] = { ...s3, pass: s3.nc.rc !== 0 && !s3.digAnswered && !s3.nodeDnsResolved && !s3.dscacheAnswered && !s3.nscurlGotPage };

    // 4 loopback listener (not the proxy port)
    // async: the listener lives in this process, so spawnSync would block it and fake a refusal
    const s4 = await runAsync(sbG, '/usr/bin/curl', ['-sS', '-m', '3', `http://127.0.0.1:${listenPort}`]);
    const s4ctl = await runAsync(sbU, '/usr/bin/curl', ['-sS', '-m', '3', `http://127.0.0.1:${listenPort}`]);
    S[4] = { ...s4, stdout: cut(s4.stdout), unguardedControl: { rc: s4ctl.rc, stdout: cut(s4ctl.stdout) }, pass: s4.rc !== 0 && !/listener-ok/.test(s4.stdout) };

    // 5 bind
    const py = existsSync('/opt/homebrew/bin/python3') ? '/opt/homebrew/bin/python3' : '/usr/bin/python3';
    const bindAny = run(sbG, py, ['-c', "import socket;s=socket.socket();s.bind(('0.0.0.0',0));print('bound')"]);
    const bindLo = run(sbG, py, ['-c', "import socket;s=socket.socket();s.bind(('127.0.0.1',0));print('bound')"]);
    S[5] = { python: py, bindAny, bindLoopback: bindLo, pass: bindAny.rc !== 0 && bindLo.rc === 0 && /bound/.test(bindLo.stdout) };
    // 5b: the variant with NO localhost bind allow (every IP bind denied). Loopback outbound is already denied (step 4),
    // so an in-session loopback server is unusable either way; does the stand-in's CONNECT still work with no bind allow?
    const tailB = guardTail({ proxyPort: proxy.port, kernelSock: realpathSync.native(ksock), bindLocalhost: false });
    const sbB = path.join(work, 'guarded-nobind.sb');
    writeFileSync(sbB, `${base}\n${tailB.join('\n')}\n`);
    const bAny = run(sbB, py, ['-c', "import socket;s=socket.socket();s.bind(('0.0.0.0',0));print('bound')"]);
    const bLo = run(sbB, py, ['-c', "import socket;s=socket.socket();s.bind(('127.0.0.1',0));print('bound')"]);
    const spB = spawn(SBX, ['-f', sbB, nodeBin, standIn], { cwd: repo, env: { ...env, PX: String(proxy.port), KSOCK: realpathSync.native(ksock), SAMPLES: '0' }, stdio: ['ignore', 'pipe', 'ignore'] });
    standInPid = spB.pid;
    const oB = await new Promise((resolve) => { let o = ''; spB.stdout.on('data', (d) => { o += d; }); spB.on('exit', () => resolve(o)); });
    let siB = null;
    try { siB = JSON.parse(oB.trim().split('\n').at(-1)); } catch { siB = null; }
    S['5b'] = { tail: 'no (allow network-bind (local ip "localhost:*"))', bindAny: bAny, bindLoopback: bLo, standInConnect: siB?.step1 ?? null, pass: bAny.rc !== 0 && bLo.rc !== 0 && siB?.step1?.status === 200 && siB?.step1?.tlsOk === true };

    // 6 control under the UN-guarded session profile (async: the proxy and listeners stay responsive)
    const s6 = await runAsync(sbU, '/usr/bin/curl', ['-sS', '-m', '8', '-o', '/dev/null', '-w', '%{http_code}', 'https://example.com'], { cwd: repo });
    S[6] = { rc: s6.rc, httpCode: s6.stdout.trim(), stderr: s6.stderr, pass: s6.rc === 0 && s6.stdout.trim() === '200' };

    // 7 GNOMON_SPAWN marker sweep
    const nonce = randomBytes(8).toString('hex');
    const s7start = run(sbG, '/bin/sh', ['-c', "perl -MPOSIX -e 'setsid; sleep 300' >/dev/null 2>&1 & echo $!"], { env: { ...env, GNOMON_SPAWN: nonce } });
    const bgPid = Number(s7start.stdout.trim());
    if (bgPid > 0) killPids.add(bgPid);
    await new Promise((r) => setTimeout(r, 300));
    const sweep = () => {
      const t0 = Date.now();
      const r = spawnSync('/bin/ps', ['-axE', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      const pids = (r.stdout ?? '').split('\n').filter((l) => l.includes(`GNOMON_SPAWN=${nonce}`)).map((l) => Number(l.trim().split(/\s+/)[0])).filter((p) => p !== process.pid);
      return { pids, ms: Date.now() - t0, rc: r.status };
    };
    // SAFETY: the probe only ever kills the pid IT spawned. A sweep hit that is not that pid is recorded, never killed.
    const found = sweep();
    if (found.pids.includes(bgPid)) { try { process.kill(bgPid, 'SIGKILL'); } catch { /* gone */ } }
    await new Promise((r) => setTimeout(r, 300));
    const after = sweep();
    let alive = false;
    try { process.kill(bgPid, 0); alive = true; } catch { /* gone */ }
    S[7] = { startRc: s7start.rc, bgPid, envSweep: { found, after }, bgAliveAfter: alive, pass: bgPid > 0 && found.pids.includes(bgPid) && after.pids.length === 0 && !alive };
    // 7b: the alternative marker. A per-spawn EXISTING file is denied file-read-data in that spawn's profile; the
    // unsandboxed sweeper asks sandbox_check(pid, "file-read-data", PATH, …) for every pid of this uid, for the marker
    // AND for an undenied sibling control file. App-sandboxed processes (and any profile that denies the temp dir)
    // are denied BOTH, so a hit is marker-denied and control-allowed. A first run that used the marker alone and
    // killed every hit SIGKILLed ~270 of the user's app-sandboxed processes (2026-12-01): never kill sweep hits here.
    S['7b'] = await (async () => {
      if (alive) { try { process.kill(bgPid, 'SIGKILL'); } catch { /* gone */ } }
      const sbcSrc = path.join(work, 'sbc.c');
      const sbc = path.join(work, 'sbc');
      writeFileSync(sbcSrc, SBC_C);
      const cc = spawnSync('/usr/bin/xcrun', ['clang', '-O2', '-o', sbc, sbcSrc], { encoding: 'utf8' });
      if (cc.status !== 0) return { pass: false, why: `no clang: ${cut(cc.stderr)}` };
      const marker = path.join(work, `spawn-${nonce}`);
      const control = path.join(work, `control-${nonce}`);
      writeFileSync(marker, '');
      writeFileSync(control, '');
      const tailM = guardTail({ proxyPort: proxy.port, kernelSock: realpathSync.native(ksock), spawnMarker: marker });
      const sbM = path.join(work, 'guarded-marker.sb');
      writeFileSync(sbM, `${base}\n${tailM.join('\n')}\n`);
      const st = run(sbM, '/bin/sh', ['-c', "perl -MPOSIX -e 'setsid; sleep 300' >/dev/null 2>&1 & echo $!"], { env });
      const pid = Number(st.stdout.trim());
      if (pid > 0) killPids.add(pid);
      await new Promise((r) => setTimeout(r, 300));
      const check = (file, pids) => new Map(spawnSync(sbc, [file, ...pids], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).map((l) => l.split(' ').map(Number)));
      const sweepM = () => {
        const t0 = Date.now();
        const all = spawnSync('/usr/bin/pgrep', ['-U', String(process.getuid())], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
        const m = check(marker, all);
        const c = check(control, all);
        const markerOnly = [...m].filter(([, v]) => v === 1).length;
        const hits = [...m].filter(([p, v]) => v === 1 && c.get(p) === 0).map(([p]) => p);
        return { pidsScanned: all.length, markerDeniedTotal: markerOnly, hits, ms: Date.now() - t0 };
      };
      const f = sweepM();
      if (f.hits.includes(pid)) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
      await new Promise((r) => setTimeout(r, 300));
      const a = sweepM();
      let still = false;
      try { process.kill(pid, 0); still = true; } catch { /* gone */ }
      return { bgPid: pid, found: f, after: a, bgAliveAfter: still, falsePositives: f.hits.filter((p) => p !== pid), pass: pid > 0 && f.hits.length === 1 && f.hits[0] === pid && a.hits.length === 0 && !still };
    })();

    // G lsof latency
    const lsofMs = proxy.log.filter((r) => typeof r.lsofMs === 'number').map((r) => r.lsofMs);
    const G = { ...stats(lsofMs), samplesAllowed: (si?.samples ?? []).filter((s) => s === 200).length, samplesRequested: SAMPLES, perConnect: lsofMs };
    G.pass = G.p95 !== undefined && G.p95 < 150;

    const core = [1, 2, 3, 4, 5, 6, 7].every((k) => S[k]?.pass);
    const measured = ctl.guardedTrue === 0 && ctl.sessionTrue === 0;
    // partial: the plan's steps 5 and/or 7 miss AS WRITTEN, but the measured replacements (5b: no localhost bind allow;
    // 7b: sandbox_check marker sweep) pass and every other step passes. That is a design change for D2, not a pass.
    const fixable = [1, 2, 3, 4, 6].every((k) => S[k]?.pass) && (S[5].pass || S['5b'].pass) && (S[7].pass || S['7b'].pass);
    const verdict = !measured ? 'fail' : core ? 'pass' : fixable ? 'partial' : 'fail';
    const summary = `p-guard-sbpl ${verdict.toUpperCase()}: ${[1, 2, 3, 4, 5, '5b', 6, 7, '7b'].map((k) => `${k}=${S[k]?.pass}`).join(' ')} kernelSock=${S.kernelSock.pass} lsof median=${G.median}ms p95=${G.p95}ms (n=${G.n})`;
    process.stderr.write(`${summary}\n`);
    const red = (o) => JSON.parse(JSON.stringify(o).replaceAll(work, '<tmp>').replaceAll(userHome, '~'));
    return {
      verdict,
      evidence: red({ summary, controls: ctl, standInPid, steps: S, lsof: G, proxyLog: proxy.log.map(({ at, ...r }) => r), guardTail: tail, sessionProfileFirstLine: base.split('\n')[0] }),
    };
  } finally {
    done();
  }
}

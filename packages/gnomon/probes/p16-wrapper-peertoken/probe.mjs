// p16-wrapper-peertoken — P-C1 (blocks C1-C3, wrapper code identity; arky-8.2.4-plan.md §C). Modelled on
// p15-sea-peertoken. FOUNDER-RUN for the signed half:
//   node packages/gnomon/probes/run.mjs p16-wrapper-peertoken --timeout 900000
// Parts, all built into a private mkdtemp dir and removed after:
//   - the probe APP: wrapper-probe.rs (std-only rustc), signed `gnomon.wrapper.probe` with hardened runtime (the
//     Gnomon.app wrapper stand-in; never `gnomon.wrapper`, Aegis H1). It makes the kernel channel with
//     UnixStream::pair() and hands one end to the SEA as stdin AND stdout;
//   - the probe SEA: scripts/build-sea.mjs's pipeline (identifier gnomon.kernel.probe), main = probe-main.cjs;
//   - the probe TOOL: WrapperProbe.swift (helper 1.12.0's WrapperIdentity stand-in), spawned by the SEA with fd 3 = 0.
// Claims:
//   a. the SEA sees a unix stream socket on fd 0 and fd 1, and readline and stdout work over it;
//   b. the tool's LOCAL_PEERTOKEN pid on fd 3 equals the SEA's e_ppid, which is the app (the socketpair's creator);
//   c. the probe requirement (identifier gnomon.wrapper.probe, Apple anchor, team SW4BMQ8PNL) passes, strict; the
//      production identifier gnomon.wrapper fails for the probe app;
//   d. negatives fail: a python3 parent that makes its own socketpair, and an ad-hoc copy of the app;
//   e. after the app exits, the SEA's ppid is 1 and the check refuses.
// No identity, or GNOMON_PROBE_ADHOC=1: everything ad-hoc, the requirement is the identifier only → `partial` (a, b, e
// and the mechanism of c/d measured; the anchor/team half of c and the ad-hoc-copy half of d pending the signed run).
import { copyFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { onAbort } from '../_shared/abort.mjs';
import { buildProbeSea, signBare, signingAvailable, workDir } from '../_shared/kernel-probe.mjs';
import { run, TEAM } from '../_shared/signing.mjs';

export const specRefs = ['arky-8.2.4-plan P-C1', 'T-2026-11-30-001', 'gnomon.md §11.1', 'G-HLP-05', 'G-HLP-06'];

export const APP_IDENTIFIER = 'gnomon.wrapper.probe';
const RUSTC_CANDIDATES = [process.env.RUSTC, path.join(process.env.HOME ?? '', '.cargo', 'bin', 'rustc'), '/opt/homebrew/bin/rustc', '/usr/local/bin/rustc'].filter(Boolean);

const lastJson = (s) => {
  try {
    return JSON.parse(String(s).trim().split('\n').pop());
  } catch {
    return null;
  }
};

export default async function probe(ctx) {
  if (ctx.platform !== 'darwin') return { verdict: 'partial', evidence: { skipped: `${ctx.platform}: LOCAL_PEERTOKEN and SecCode are macOS` } };
  const rustc = RUSTC_CANDIDATES.find((p) => existsSync(p));
  if (!rustc) return { verdict: 'partial', evidence: { blocked: 'no rustc (set RUSTC, or install rustup)' } };
  const s = signingAvailable();
  const dir = workDir('p16w');
  const done = onAbort(() => rmSync(dir, { recursive: true, force: true }), ctx.signal);
  try {
    // the tool (linker ad-hoc signature only: it is the checker, not the checked)
    const tool = path.join(dir, 'wrapper-tool');
    const sw = run('/usr/bin/xcrun', ['swiftc', '-O', path.join(ctx.probeDir, 'WrapperProbe.swift'), '-o', tool], { timeout: 300_000 });
    if (sw.status !== 0) throw new Error(`swiftc: ${sw.stderr.slice(0, 600)}`);
    // the app
    const app = path.join(dir, 'GnomonWrapperProbe');
    const rs = run(rustc, ['-O', '--edition', '2021', path.join(ctx.probeDir, 'wrapper-probe.rs'), '-o', app], { timeout: 300_000 });
    if (rs.status !== 0) throw new Error(`rustc: ${rs.stderr.slice(0, 600)}`);
    signBare(app, APP_IDENTIFIER, s.signed);
    const adhocCopy = path.join(dir, 'GnomonWrapperProbe-adhoc');
    copyFileSync(app, adhocCopy);
    signBare(adhocCopy, APP_IDENTIFIER, false);
    // the SEA
    const { sea, built } = await buildProbeSea(dir, path.join(ctx.probeDir, 'probe-main.cjs'), s.signed);

    const want = s.signed ? `identifier "${APP_IDENTIFIER}" and anchor apple generic and certificate leaf[subject.OU] = ${TEAM}` : `identifier "${APP_IDENTIFIER}"`;
    const prodReq = `identifier "gnomon.wrapper" and anchor apple generic and certificate leaf[subject.OU] = ${TEAM}`;
    const viaApp = (bin, req) => {
      const r = run(bin, [sea, tool, req], { timeout: 60_000 });
      return { status: r.status, ...(lastJson(r.stdout) ?? { raw: r.stdout.slice(0, 300), stderr: r.stderr?.slice(0, 300) }) };
    };
    const positive = viaApp(app, want);
    const notProduction = viaApp(app, prodReq);
    const adhocApp = viaApp(adhocCopy, want);
    // a python3 parent with its own socketpair (unsigned / not ours)
    const py = run('/usr/bin/env', ['python3', '-c', [
      'import socket,subprocess,sys,json,os',
      'a,b=socket.socketpair()',
      'p=subprocess.Popen([sys.argv[1]],stdin=b.fileno(),stdout=b.fileno())',
      'b.close()',
      'a.sendall((json.dumps({"tool":sys.argv[2],"requirement":sys.argv[3]})+"\\n").encode())',
      'f=a.makefile("r");l=f.readline();p.wait()',
      'print(json.dumps({"appPid":os.getpid(),"seaPid":p.pid,"reply":json.loads(l) if l.strip() else None}))',
    ].join('\n'), sea, tool, want], { timeout: 60_000 });
    const python = { status: py.status, ...(lastJson(py.stdout) ?? { raw: py.stdout.slice(0, 300), stderr: py.stderr?.slice(0, 300) }) };
    // e. the app exits at once; the SEA waits to be reparented, then runs the check and writes the reply to a file
    const orphanOut = path.join(dir, 'orphan.json');
    const orphanLaunch = lastJson(run(app, [sea, tool, want, '--orphan', orphanOut], { timeout: 30_000 }).stdout);
    for (let i = 0; i < 100 && !existsSync(orphanOut); i++) await new Promise((r) => setTimeout(r, 100));
    const orphan = existsSync(orphanOut) ? { launch: orphanLaunch, reply: lastJson(readFileSync(orphanOut, 'utf8')) } : { launch: orphanLaunch, reply: null };

    const P = positive.reply;
    const claims = {
      a_seaChannelIsUnixSocket: P?.sea?.fd0 === 'socket' && P?.sea?.fd1 === 'socket' && P?.readlineOverSocket === true,
      b_tokenPidIsSeaPpidIsApp: P?.tool?.fd3IsSocket === true && P?.tool?.family === 'unix' && P?.tool?.soType === 'stream' && P?.tool?.tokenPid === P?.sea?.ppid && P?.sea?.ppid === positive.appPid && P?.tool?.fd3ClosedAfterToken === true && P?.tool?.ppidStable === true,
      c_probeRequirementPasses: P?.tool?.valid === true,
      c_productionIdentifierFails: notProduction.reply?.tool?.valid === false,
      d_pythonParentRefused: python.reply?.tool?.accept === false && python.reply?.tool?.valid === false,
      // ad-hoc copy: in the signed run the anchor fails (valid false); in an ad-hoc run only the adhoc flag refuses it
      d_adhocCopyRefused: adhocApp.reply?.tool?.accept === false && (s.signed ? adhocApp.reply?.tool?.valid === false : adhocApp.reply?.tool?.adhoc === true),
      // measured: once the app (the channel's other end) is gone, LOCAL_PEERTOKEN itself fails (ENOTCONN), before the
      // ppid check; either refusal counts, and the reply records which one fired
      e_orphanRefused: orphan.reply?.sea?.ppid === 1 && orphan.reply?.tool?.accept === false && ((orphan.reply?.tool?.why ?? []).includes('orphaned') || orphan.reply?.tool?.stage === 'LOCAL_PEERTOKEN'),
    };
    // the signed run must also ACCEPT the positive (hardened runtime, not ad-hoc, no bad entitlements)
    if (s.signed) claims.c_positiveAccepted = P?.tool?.accept === true;
    const all = Object.values(claims).every(Boolean);
    const line = `P-C1 ${all ? (s.signed ? 'PASS' : 'PARTIAL (ad-hoc: mechanism ok, anchor/team pending the signed run)') : 'FAIL'}: ${Object.entries(claims).map(([k, v]) => `${k}=${v}`).join(' ')}`;
    process.stderr.write(`${line}\n`);
    return {
      verdict: !all ? 'fail' : s.signed ? 'pass' : 'partial',
      toolVersions: { rustc: run(rustc, ['--version']).stdout.trim() },
      evidence: { summary: line, signed: s.signed, signingNote: s.why ?? null, seaSignature: built.signature, requirement: want, claims, positive, notProduction, adhocApp, python, orphan },
    };
  } finally {
    done();
  }
}

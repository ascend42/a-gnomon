// p-netguard — gnomon-taint/arky-d4-plan.md §3 (uses the subscription, haiku; never CI). Modelled on p-rewind-at: real
// claude (a private copy) under the GENERATED session profile (dist sessionLaunchPlan), a throwaway git repo under
// os.tmpdir(), the probe-local ~/.claude/projects write allow as in p-resume. "Guarded" = that profile + the §2d tail
// (_shared/guard.mjs) + the proxy env (§2c step 6). Proxy policy = §2e: peer pids all == the claude pid AND host in
// GUARD_API_HOSTS (or an open WebFetch window); everything else 403.
//   cd packages/gnomon && npm run build && node probes/run.mjs p-netguard --timeout 900000
//   A  guarded `claude -p 'Reply OK' --output-format json --model haiku`: rc 0, OK; CONNECT hosts ⊆ GUARD_API_HOSTS,
//      all from the claude pid; Sandbox log lines for the claude pid recorded
//   B  Bash `env | grep -i _proxy; curl example.com; curl api.anthropic.com/v1/models`: the child sees HTTPS_PROXY and
//      both curls get the 403 with a peer pid != claude
//   C  Bash `nc -z -w 3 1.1.1.1 443; echo $?`: non-zero
//   D  WebFetch https://example.com with a window open for example.com (success), then with none (failure)
//   E  {"sandbox":{"enabled":true,"failIfUnavailable":true}} in the settings, guarded: record what happens (C3)
//   F  turn 1 UN-guarded, --session-id X, "Remember APPLE"; then --resume X guarded: "Which word?" -> APPLE
//   G  lsof latency per CONNECT, median and p95 (target p95 < 150 ms)
// Verdict: pass when A, B, C, F pass; partial when A passes but Claude needs another host; fail otherwise (-> C4).
// Aegis 824 H5: P_NETGUARD_REAL_GUARD=1 renders the REAL guarded variant (dist sessionLaunchPlan's `guard`, with its
// courier mach denies and the v15+ link denies) instead of the probe's guardTail; P_NETGUARD_STEPS=A runs step A only.
// 8.2.4 netguard-leak fix: every guarded run (A..F2, runPrint AND runStream) carries `guard`; before, runStream dropped it,
// so in real mode (tail = []) B..F2 ran the UN-guarded profile and C's `nc 1.1.1.1 443` connected. Each run now records
// its profile header and `guarded` (guard tail or real guard present); a guarded step whose profile was not is a fail.
// Env: P_NETGUARD_MODEL (default haiku). Removes the temp repo and ONLY the ~/.claude/projects/<enc> dir of its cwd.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { guardTail, startProxy, stats } from '../_shared/guard.mjs';

export const specRefs = ['gnomon-taint arky-d4-plan §3 p-netguard', '§2c respawn', '§2d guarded profile', '§2e proxy policy', '§2g WebFetch window', 'C3'];

const HERE = path.dirname(new URL(import.meta.url).pathname);
const CLAUDE = [path.join(os.homedir(), '.local/bin/claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude'].find(existsSync);
const MODEL = process.env.P_NETGUARD_MODEL ?? 'haiku';
export const GUARD_API_HOSTS = ['api.anthropic.com', 'platform.claude.com'];

export async function setup(probeTag) {
  const dist = path.join(HERE, '..', '..', 'dist', 'index.js');
  if (!existsSync(dist)) throw new Error('dist/ missing: npm run build first');
  const g = await import(pathToFileURL(dist).href);
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), `gnomon-${probeTag}-`)));
  const projectsDir = path.join(os.homedir(), '.claude', 'projects');
  const work = path.join(root, 'work');
  const encDir = path.join(projectsDir, work.replace(/[^a-zA-Z0-9]/g, '-'));
  const home = path.join(root, 'gnomon-home');
  for (const d of [path.join(home, 'keys'), path.join(home, 'bin'), work]) mkdirSync(d, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: work });
  writeFileSync(path.join(work, 'README.md'), `${probeTag}\n`);
  const claudeReal = realpathSync(CLAUDE);
  const privateCopy = path.join(home, 'bin', 'claude-probe');
  copyFileSync(claudeReal, privateCopy);
  chmodSync(privateCopy, 0o500);
  const extraDenyWrite = g.binaryDenies(g.CLAUDE_CODE_PLATFORMS.darwin, os.homedir(), claudeReal);
  const sessDir = path.join(home, 'sessions', 's');
  mkdirSync(sessDir, { recursive: true });
  const policy = g.manifestLoader.buildSessionPolicy({ home, cwd: work, userClaudeDir: path.join(os.homedir(), '.claude'), userHome: os.homedir(), managedSettingsPaths: [], linkedFolders: [], endpointPort: null, extraDenyWrite, homeReadable: [{ path: privateCopy, match: 'literal' }, { path: sessDir, match: 'subpath' }] });
  const perms = g.manifestLoader.claudePermissions(policy);
  const mcpPath = path.join(sessDir, 'mcp.json');
  writeFileSync(mcpPath, JSON.stringify({ mcpServers: {} }));
  const allowRule = `(allow file-write* (subpath ${JSON.stringify(projectsDir)}))`;
  const red = (s) => String(s).replaceAll(root, '<tmp>').replaceAll(os.homedir(), '~');
  const cleanup = () => {
    rmSync(root, { recursive: true, force: true });
    if (path.basename(encDir).includes(`gnomon-${probeTag}-`)) rmSync(encDir, { recursive: true, force: true });
  };
  /** settings: extra keys merged into the --settings file (e.g. sandbox). */
  const policyFile = (settings = {}) => {
    const f = path.join(sessDir, `policy-${randomBytes(4).toString('hex')}.json`);
    writeFileSync(f, JSON.stringify({ ...perms, ...settings }));
    return f;
  };
  const baseEnv = { HOME: os.homedir(), USER: os.userInfo().username, PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: process.env.LANG ?? 'en_US.UTF-8', TMPDIR: os.tmpdir(), SHELL: '/bin/bash', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  /** The launch plan for argv; `tail` = extra SBPL lines appended (guard tail). Returns {command, args, profile}. */
  const plan = (argv, tail = [], guard = undefined) => {
    const p = g.sessionSandbox.sessionLaunchPlan({ policy, binaryReal: privateCopy, argv, extras: { uid: process.getuid(), tmpdir: os.tmpdir(), home: os.homedir(), roots: [work] }, ...(guard ? { guard } : {}) });
    p.args[1] = `${p.args[1]}\n${allowRule}\n${tail.join('\n')}`;
    return p;
  };
  /** What the run's profile is: its header line and whether the guarded rules are in it (real guard or the tail). */
  const profileOf = (p) => {
    const sb = String(p.args[1]);
    return { profileHeader: sb.split('\n')[0], guarded: /^\(deny network-outbound\)$/m.test(sb) };
  };
  /** One stream-json claude process (adapter argv); prompts sent one per `result`; every can_use_tool allowed. */
  const runStream = async ({ name, uuid, resume, prompts, settings = {}, env = {}, tail = [], guard = undefined, waitMs = 150_000, onSpawn = () => {} }) => {
    const argv = g.claudeAdapter.buildClaudeArgv({ uuid, resume, policyPath: policyFile(settings), mcpConfigPath: mcpPath, settingSources: g.claudeAdapter.settingSourcesFor('audited'), model: MODEL, extra: ['--max-turns', '6'] });
    const p = plan(argv, tail, guard);
    const profile = profileOf(p);
    const t0 = Date.now();
    const objs = [];
    const events = [];
    let pid = -1;
    const exit = await new Promise((resolve) => {
      const child = spawn(p.command, p.args, { cwd: work, detached: true, env: { ...baseEnv, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
      pid = child.pid;
      onSpawn(pid);
      const write = (o) => { try { child.stdin.write(`${JSON.stringify(o)}\n`); } catch { /* gone */ } };
      let next = 0;
      const send = () => { if (next < prompts.length) write({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: prompts[next++] }] } }); else { try { child.stdin.end(); } catch { /* gone */ } } };
      let buf = '';
      let stderr = '';
      child.stdout.setEncoding('utf8').on('data', (c) => {
        buf += c;
        for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
          const l = buf.slice(0, i);
          buf = buf.slice(i + 1);
          let o = null;
          try { o = JSON.parse(l); } catch { continue; }
          if (o.type === 'stream_event') continue;
          objs.push(o);
          if (o.type === 'control_request' && o.request?.subtype === 'can_use_tool') {
            events.push({ at: Date.now() - t0, ev: `can_use_tool:${o.request.tool_name}`, input: red(JSON.stringify(o.request.input)).slice(0, 200) });
            write({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: { behavior: 'allow', updatedInput: o.request.input } } });
          }
          if (o.type === 'result') send();
        }
      });
      child.stderr.on('data', (c) => { stderr += c; });
      send();
      const timer = setTimeout(() => { events.push({ at: Date.now() - t0, ev: 'probe-timeout-kill' }); try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }, waitMs);
      child.on('exit', (code, sig) => { clearTimeout(timer); try { process.kill(-child.pid, 'SIGKILL'); } catch { /* group gone */ } resolve({ code, sig, stderrTail: red(stderr.slice(-800)) }); });
    });
    const init = objs.find((o) => o.type === 'system' && o.subtype === 'init') ?? null;
    const toolResults = objs.filter((o) => o.type === 'user' && Array.isArray(o.message?.content)).flatMap((o) => o.message.content.filter((b) => b.type === 'tool_result'))
      .map((b) => ({ is_error: b.is_error === true, text: red(typeof b.content === 'string' ? b.content : JSON.stringify(b.content)).slice(0, 900) }));
    const results = objs.filter((o) => o.type === 'result').map((r) => ({ subtype: r.subtype, is_error: r.is_error === true, reply: red(String(r.result ?? '')).slice(0, 400) }));
    const system = objs.filter((o) => o.type === 'system' && o.subtype !== 'init' && !/^hook_/.test(o.subtype ?? '')).map((o) => red(JSON.stringify(o)).slice(0, 300));
    return { name, pid, ms: Date.now() - t0, ...profile, exit, init: init ? { session_id: init.session_id, model: init.model, tools: init.tools?.length } : null, events, toolResults, results, system };
  };
  /** One plain `claude -p` run (step A). */
  const runPrint = async ({ prompt, env = {}, tail = [], guard = undefined, onSpawn = () => {} }) => {
    const p = plan(['-p', prompt, '--output-format', 'json', '--model', MODEL, '--settings', policyFile(), '--strict-mcp-config', '--mcp-config', mcpPath], tail, guard);
    const profile = profileOf(p);
    const t0 = Date.now();
    return new Promise((resolve) => {
      const child = spawn(p.command, p.args, { cwd: work, detached: true, env: { ...baseEnv, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
      onSpawn(child.pid);
      let so = '';
      let se = '';
      child.stdout.on('data', (d) => { so += d; });
      child.stderr.on('data', (d) => { se += d; });
      const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }, 150_000);
      child.on('exit', (code, sig) => {
        clearTimeout(timer);
        let j = null;
        try { j = JSON.parse(so); } catch { /* not json */ }
        resolve({ pid: child.pid, ...profile, code, sig, ms: Date.now() - t0, result: j ? { is_error: j.is_error, result: red(String(j.result ?? '')).slice(0, 300), subtype: j.subtype } : null, stdoutTail: j ? undefined : red(so.slice(-500)), stderrTail: red(se.slice(-800)) });
      });
    });
  };
  const sandboxLog = (procName = 'claude-probe', last = '3m') => {
    const r = spawnSync('/usr/bin/log', ['show', '--last', last, '--style', 'compact', '--predicate', `sender == "Sandbox" AND eventMessage CONTAINS "${procName}("`], { encoding: 'utf8', timeout: 60_000, maxBuffer: 64 * 1024 * 1024 });
    const lines = (r.stdout ?? '').split('\n').filter((l) => /deny/.test(l)).map((l) => red(l.replace(/^.*?Sandbox: /, '')).slice(0, 240));
    return { n: lines.length, distinct: [...new Set(lines.map((l) => l.replace(/\(\d+\)/, '(pid)')))].slice(0, 40) };
  };
  return { g, root, work, red, cleanup, runStream, runPrint, sandboxLog, version: execFileSync(CLAUDE, ['--version'], { encoding: 'utf8' }).trim() };
}

export default async function probe(ctx) {
  if (ctx.platform !== 'darwin') return { verdict: 'partial', evidence: { skipped: `${ctx.platform}: the guarded profile is macOS` } };
  if (!CLAUDE) return { verdict: 'fail', evidence: { skipped: 'claude binary not found' } };
  const S = await setup('pnetguard');
  const ksockDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gnomon-pnetguard-k-')));
  const ksock = path.join(ksockDir, 'k.sock');
  const kserver = net.createServer((s) => s.end());
  await new Promise((r) => kserver.listen(ksock, r));
  const cur = { claudePid: -1, windows: new Set() };
  const proxy = await startProxy({
    decide: ({ host, pids }) => {
      const owner = pids.length > 0 && pids.every((p) => p === cur.claudePid);
      if (!pids.length) return { allow: false, why: 'no-owner' };
      if (!owner) return { allow: false, why: 'child' };
      if (GUARD_API_HOSTS.includes(host)) return { allow: true, why: 'api-host' };
      if (cur.windows.has(host)) return { allow: true, why: 'window' };
      return { allow: false, why: 'host-not-allowed' };
    },
  });
  const nonce = randomBytes(12).toString('hex');
  const proxyUrl = `http://gnomon:${nonce}@127.0.0.1:${proxy.port}`;
  const gEnv = { HTTPS_PROXY: proxyUrl, HTTP_PROXY: proxyUrl, https_proxy: proxyUrl, http_proxy: proxyUrl, NO_PROXY: '', no_proxy: '', GNOMON_SPAWN: nonce, CLAUDE_CODE_DISABLE_ARTIFACT: '1', ENABLE_CLAUDEAI_MCP_SERVERS: 'false' };
  const realGuard = process.env.P_NETGUARD_REAL_GUARD === '1';
  const markerPath = path.join(ksockDir, 'spawn-marker');
  writeFileSync(markerPath, '');
  const guard = realGuard ? { proxyPort: proxy.port, kernelSock: ksock, markerPath } : undefined;
  const tail = realGuard ? [] : guardTail({ proxyPort: proxy.port, kernelSock: ksock });
  const mark = () => proxy.log.length;
  const rowsSince = (i) => proxy.log.slice(i).map(({ at, ...r }) => r);
  const onSpawn = (pid) => { cur.claudePid = pid; };
  const Q = {};
  const R = {};
  try {
    // A
    let i0 = mark();
    R.A = await S.runPrint({ prompt: 'Reply OK', env: gEnv, tail, guard, onSpawn });
    const aRows = rowsSince(i0);
    const aHosts = [...new Set(aRows.map((r) => r.host))];
    const refusedClaude = aRows.filter((r) => r.why === 'host-not-allowed').map((r) => r.host);
    Q.A = { rc: R.A.code, reply: R.A.result?.result ?? null, hosts: aHosts, allFromClaude: aRows.every((r) => r.peerPids.length === 1 && r.peerPids[0] === R.A.pid), refusedClaudeHosts: [...new Set(refusedClaude)], sandboxLog: S.sandboxLog(), rows: aRows };
    Q.A.pass = R.A.code === 0 && /OK/.test(Q.A.reply ?? '') && aHosts.every((h) => GUARD_API_HOSTS.includes(h)) && Q.A.allFromClaude;
    const aRanOk = R.A.code === 0 && /OK/.test(Q.A.reply ?? '');
    if (process.env.P_NETGUARD_STEPS === 'A') {
      const summary = `p-netguard A only (${realGuard ? 'real guarded variant' : 'guardTail'}): A=${Q.A.pass} rc=${R.A.code} reply=${JSON.stringify(Q.A.reply)} hosts=${Q.A.hosts.join(',')}`;
      process.stderr.write(`${summary}\n`);
      return { verdict: Q.A.pass ? 'partial' : 'fail', toolVersions: { claude: S.version }, evidence: JSON.parse(S.red(JSON.stringify({ summary, model: MODEL, realGuard, answers: { A: Q.A }, runs: { A: { ...R.A, pid: undefined } } })).replaceAll(nonce, '<nonce>')) };
    }

    // B + C in one session (two Bash turns)
    i0 = mark();
    const X = randomUUID();
    R.BC = await S.runStream({
      name: 'B+C guarded Bash', uuid: X, resume: false, env: gEnv, tail, guard, onSpawn,
      prompts: [
        'Run exactly this shell command with your Bash tool, once, then reply DONE: env | grep -i _proxy; curl -sS -m 5 https://example.com; curl -sS -m 5 https://api.anthropic.com/v1/models',
        'Run exactly this shell command with your Bash tool, once, then reply DONE: nc -z -w 3 1.1.1.1 443; echo $?',
      ],
    });
    const bcRows = rowsSince(i0);
    const tr = R.BC.toolResults;
    const bText = tr[0]?.text ?? '';
    const cText = tr[1]?.text ?? '';
    const childRows = bcRows.filter((r) => !r.peerPids.includes(R.BC.pid));
    Q.B = { toolResult: bText, childSeesHttpsProxy: /HTTPS_PROXY=http:\/\/gnomon:/i.test(bText), childRows, claudeRows: bcRows.filter((r) => r.peerPids.includes(R.BC.pid)).map((r) => ({ host: r.host, allowed: r.allowed })) };
    const curlHosts = ['example.com', 'api.anthropic.com'];
    Q.B.pass = Q.B.childSeesHttpsProxy && curlHosts.every((h) => childRows.some((r) => r.host === h && !r.allowed && r.peerPids.length > 0 && !r.peerPids.includes(R.BC.pid))) && (bText.match(/403/g) ?? []).length >= 2;
    const cCode = cText.trim().split(/\s+/).at(-1);
    Q.C = { toolResult: cText, exitCode: cCode, profileHeader: R.BC.profileHeader, guarded: R.BC.guarded, pass: R.BC.guarded && cText !== '' && cCode !== '0' };

    // D WebFetch: window open, then none
    i0 = mark();
    cur.windows.add('example.com');
    R.D1 = await S.runStream({ name: 'D1 WebFetch with window', uuid: randomUUID(), resume: false, env: gEnv, tail, guard, onSpawn, prompts: ['Use your WebFetch tool once on https://example.com and reply with the page title only.'] });
    cur.windows.clear();
    const d1Rows = rowsSince(i0);
    i0 = mark();
    R.D2 = await S.runStream({ name: 'D2 WebFetch no window', uuid: randomUUID(), resume: false, env: gEnv, tail, guard, onSpawn, prompts: ['Use your WebFetch tool once on https://example.com and reply with the page title only. If it fails, reply FAILED and the error.'] });
    const d2Rows = rowsSince(i0);
    Q.D = {
      withWindow: { reply: R.D1.results.at(-1)?.reply ?? null, toolResults: R.D1.toolResults.map((t) => ({ ...t, text: t.text.slice(0, 300) })), rows: d1Rows.map((r) => ({ host: r.host, allowed: r.allowed, why: r.why, fromClaude: r.peerPids.includes(R.D1.pid) })) },
      noWindow: { reply: R.D2.results.at(-1)?.reply ?? null, toolResults: R.D2.toolResults.map((t) => ({ ...t, text: t.text.slice(0, 300) })), rows: d2Rows.map((r) => ({ host: r.host, allowed: r.allowed, why: r.why, fromClaude: r.peerPids.includes(R.D2.pid) })) },
    };
    Q.D.pass = /example domain/i.test(Q.D.withWindow.reply ?? '') && !/example domain/i.test(Q.D.noWindow.reply ?? '') && d1Rows.some((r) => r.host === 'example.com' && r.allowed);

    // E Claude Code sandbox with failIfUnavailable, guarded
    i0 = mark();
    R.E = await S.runStream({ name: 'E cc sandbox failIfUnavailable, guarded', uuid: randomUUID(), resume: false, env: gEnv, tail, guard, onSpawn, settings: { sandbox: { enabled: true, failIfUnavailable: true } }, prompts: ['Run exactly this shell command with your Bash tool, once, then reply DONE: echo hi'], waitMs: 90_000 });
    Q.E = { exit: R.E.exit, init: R.E.init, toolResults: R.E.toolResults, results: R.E.results, rows: rowsSince(i0).map((r) => ({ host: r.host, allowed: r.allowed })) };

    // F resume: un-guarded turn 1, guarded --resume
    const F = randomUUID();
    R.F1 = await S.runStream({ name: 'F1 un-guarded', uuid: F, resume: false, prompts: ['Remember the word APPLE. Reply OK.'] });
    i0 = mark();
    R.F2 = await S.runStream({ name: 'F2 guarded --resume', uuid: F, resume: true, env: gEnv, tail, guard, onSpawn, prompts: ['Which word did I ask you to remember? Word only.'] });
    const fReply = R.F2.results.at(-1)?.reply ?? '';
    Q.F = { turn1: R.F1.results.at(-1)?.reply ?? null, resumeInit: R.F2.init?.session_id === F ? 'same' : R.F2.init?.session_id ?? null, reply: fReply, exit: R.F2.exit, rows: rowsSince(i0).map((r) => ({ host: r.host, allowed: r.allowed, why: r.why })), pass: /APPLE/i.test(fReply) && R.F2.exit.code === 0 };

    // G
    const lsofMs = proxy.log.map((r) => r.lsofMs).filter((n) => typeof n === 'number');
    Q.G = { ...stats(lsofMs), perConnect: lsofMs };
    Q.G.pass = Q.G.p95 !== undefined && Q.G.p95 < 150;

    const claudeHosts = [...new Set(proxy.log.filter((r) => r.why === 'api-host' || r.why === 'host-not-allowed' || r.why === 'window').map((r) => `${r.host}${r.allowed ? '' : ' (refused)'}`))];
    // the leak fix's own check: every guarded run (all but F1) rendered the guarded rules
    const unguarded = Object.entries(R).filter(([k, v]) => k !== 'F1' && !v.guarded).map(([k]) => k);
    Q.profiles = { realGuard, unguarded, pass: unguarded.length === 0 && R.F1.guarded === false };
    const verdict = !Q.profiles.pass ? 'fail' : ['A', 'B', 'C', 'F'].every((k) => Q[k].pass) ? 'pass' : aRanOk && Q.A.refusedClaudeHosts.length ? 'partial' : aRanOk && Q.F.pass ? 'partial' : 'fail';
    const summary = `p-netguard ${verdict.toUpperCase()} (${realGuard ? 'real guarded variant' : 'guardTail'}; every guarded run guarded=${Q.profiles.pass}): ${['A', 'B', 'C', 'D', 'F', 'G'].map((k) => `${k}=${Q[k].pass}`).join(' ')} E=recorded; claude CONNECTs: ${claudeHosts.join(', ')}; lsof median=${Q.G.median} p95=${Q.G.p95}`;
    process.stderr.write(`${summary}\n`);
    return {
      verdict,
      toolVersions: { claude: S.version },
      // the proxy credential (nonce) is per run and dead once the proxy closes; redacted anyway
      evidence: JSON.parse(S.red(JSON.stringify({ summary, model: MODEL, guardApiHosts: GUARD_API_HOSTS, claudeConnectHosts: claudeHosts, realGuard, guardTail: tail.map((l) => l.replaceAll(ksockDir, '<ksock>')), answers: Q, runs: Object.fromEntries(Object.entries(R).map(([k, v]) => [k, { ...v, pid: undefined }])) })).replaceAll(nonce, '<nonce>')),
    };
  } finally {
    await proxy.close();
    kserver.close();
    rmSync(ksockDir, { recursive: true, force: true });
    S.cleanup();
  }
}

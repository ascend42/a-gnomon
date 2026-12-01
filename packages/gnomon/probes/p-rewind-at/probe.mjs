// p-rewind-at — phase-0 probe for "Rewind to before it came in" (gnomon-taint/arky-plan.md §3e). Modelled on p-resume:
// real claude under the GENERATED `session` profile with the adapter argv (buildClaudeArgv), haiku, a throwaway git
// repo under os.tmpdir(). Like p-resume runs A/B, every run appends the probe-local candidate allow for
// ~/.claude/projects (the stock profile denies writes under ~/.claude, so no transcript would exist to rewind).
//   1  A = --session-id A: "APPLE" / "BANANA" / one Bash `echo hi` (stdio channel, allowed). Every stdout line's type,
//      uuid, parent_tool_use_id, session_id.                                   Q-a main-chain lines carry uuid?
//   2  read A.jsonl.                                     Q-b stream uuids == transcript uuids, same message.content?
//   3  --resume A --fork-session --session-id B --resume-session-at <assistant OK after APPLE>, "Which words do you
//      remember? Words only."          Q-c init session_id == B?  Q-d APPLE and not BANANA?  Q-e A.jsonl unchanged?
//   4  as 3, anchored at the turn-3 Bash tool_result user line (session C). Q-f works, no orphan tool_use error?
//   5  only if 3 fails with an unknown option: --resume A --fork-session --session-id B2.  Q-g the kernel picks the id?
//   6  in a scratch dir OUTSIDE the repo: npm i @anthropic-ai/claude-agent-sdk@SDK_VERSION (--ignore-scripts),
//      `npm audit`, forkSession(A, {dir, upToMessageId: anchor}), then --resume <fork>.  Q-h APPLE only?
// VERDICT: pass when Q-a..Q-e pass (Q-f decides the anchor default); partial when only Q-g or Q-h pass; fail otherwise.
// FOUNDER-RUN (uses the subscription; never CI):
//   cd packages/gnomon && npm run build && node probes/run.mjs p-rewind-at --timeout 900000
// Env: P_REWIND_MODEL (default haiku); P_REWIND_SDK_DIR (scratch dir for step 6, default a mkdtemp under os.tmpdir();
// it is DELETED at the end either way); P_REWIND_SKIP_SDK=1 skips step 6.
// Removes the temp repo and ONLY the ~/.claude/projects/<enc> dir of its own temp cwd.
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const specRefs = ['gnomon-taint arky-plan §3e p-rewind-at', '§3c rewind spawn', '§3f F1/F2 fallbacks', '§3.3 argv'];

const HERE = path.dirname(new URL(import.meta.url).pathname);
const CLAUDE = [path.join(os.homedir(), '.local/bin/claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude'].find(existsSync);
const MODEL = process.env.P_REWIND_MODEL ?? 'haiku';
const SDK_VERSION = '0.3.333';
const ASK = 'Which words do you remember? Words only.';
const sha = (b) => createHash('sha256').update(b).digest('hex');

export default async function probe() {
  if (!CLAUDE) return { verdict: 'fail', evidence: { skipped: 'claude binary not found' } };
  const dist = path.join(HERE, '..', '..', 'dist', 'index.js');
  if (!existsSync(dist)) return { verdict: 'fail', evidence: { error: 'dist/ missing: npm run build first' } };
  const g = await import(pathToFileURL(dist).href);
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gnomon-prewind-')));
  const projectsDir = path.join(os.homedir(), '.claude', 'projects');
  const red = (s) => String(s).replaceAll(root, '<tmp>').replaceAll(os.homedir(), '~');
  const work = path.join(root, 'work');
  const encDir = path.join(projectsDir, work.replace(/[^a-zA-Z0-9]/g, '-'));
  const sdkDir = process.env.P_REWIND_SDK_DIR ? path.resolve(process.env.P_REWIND_SDK_DIR) : path.join(os.tmpdir(), `gnomon-prewind-sdk-${process.pid}`);
  let invocations = 0;
  try {
    const home = path.join(root, 'gnomon-home');
    for (const d of [path.join(home, 'keys'), path.join(home, 'bin'), work]) mkdirSync(d, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: work });
    writeFileSync(path.join(work, 'README.md'), 'p-rewind-at\n');
    const claudeReal = realpathSync(CLAUDE);
    const privateCopy = path.join(home, 'bin', 'claude-probe');
    copyFileSync(claudeReal, privateCopy);
    chmodSync(privateCopy, 0o500);
    const extraDenyWrite = g.binaryDenies(g.CLAUDE_CODE_PLATFORMS.darwin, os.homedir(), claudeReal);
    const sessDir = path.join(home, 'sessions', 'rewind');
    mkdirSync(sessDir, { recursive: true });
    const policy = g.manifestLoader.buildSessionPolicy({ home, cwd: work, userClaudeDir: path.join(os.homedir(), '.claude'), userHome: os.homedir(), managedSettingsPaths: [], linkedFolders: [], endpointPort: null, extraDenyWrite, homeReadable: [{ path: privateCopy, match: 'literal' }, { path: sessDir, match: 'subpath' }] });
    const policyPath = path.join(sessDir, 'policy.json');
    const mcpPath = path.join(sessDir, 'mcp.json');
    writeFileSync(policyPath, JSON.stringify(g.manifestLoader.claudePermissions(policy)));
    writeFileSync(mcpPath, JSON.stringify({ mcpServers: {} }));
    const allowRule = `(allow file-write* (subpath ${JSON.stringify(projectsDir)}))`;

    /** One claude process; `prompts` are sent one per `result`; `post` = extra argv appended AFTER the adapter argv. */
    const run = async ({ name, uuid, resume, prompts, post = [], waitMs = 150_000 }) => {
      invocations++;
      const argv = [...g.claudeAdapter.buildClaudeArgv({ uuid, resume, policyPath, mcpConfigPath: mcpPath, settingSources: g.claudeAdapter.settingSourcesFor('audited'), model: MODEL, extra: ['--max-turns', '4'] }), ...post];
      const plan = g.sessionSandbox.sessionLaunchPlan({ policy, binaryReal: privateCopy, argv, extras: { uid: process.getuid(), tmpdir: os.tmpdir(), home: os.homedir(), roots: [work] } });
      plan.args[1] = `${plan.args[1]}\n${allowRule}`; // probe-local candidate allow, as in p-resume A/B
      const t0 = Date.now();
      const objs = [];
      const events = [];
      const exit = await new Promise((resolve) => {
        const child = spawn(plan.command, plan.args, { cwd: work, detached: true, env: { HOME: os.homedir(), USER: os.userInfo().username, PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: process.env.LANG ?? 'en_US.UTF-8', TMPDIR: os.tmpdir(), SHELL: '/bin/bash' }, stdio: ['pipe', 'pipe', 'pipe'] });
        const write = (o) => { try { child.stdin.write(`${JSON.stringify(o)}\n`); } catch { /* gone */ } };
        let next = 0;
        const send = () => { if (next < prompts.length) write({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: prompts[next++] }] } }); else { events.push({ at: Date.now() - t0, ev: 'stdin-closed' }); try { child.stdin.end(); } catch { /* gone */ } } };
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
              events.push({ at: Date.now() - t0, ev: `can_use_tool:${o.request.tool_name}` });
              write({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: { behavior: 'allow', updatedInput: o.request.input } } });
            }
            if (o.type === 'result') send();
          }
        });
        child.stderr.on('data', (c) => { stderr += c; });
        send();
        const timer = setTimeout(() => { events.push({ at: Date.now() - t0, ev: 'probe-timeout-kill' }); try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }, waitMs);
        child.on('exit', (code, sig) => { clearTimeout(timer); resolve({ code, sig, stderrTail: red(stderr.slice(-800)) }); });
      });
      const init = objs.find((o) => o.type === 'system' && o.subtype === 'init') ?? null;
      const results = objs.filter((o) => o.type === 'result');
      return {
        name, ms: Date.now() - t0, exit, argvTail: post.map((a) => red(a)), objs,
        lines: objs.filter((o) => o.type !== 'control_request').map((o) => ({ type: o.type, subtype: o.subtype ?? null, uuid: o.uuid ?? null, parent_tool_use_id: o.parent_tool_use_id ?? null, session_id: o.session_id ?? null, isReplay: o.isReplay ?? null, blocks: Array.isArray(o.message?.content) ? o.message.content.map((b) => b.type) : undefined })),
        init: init ? { session_id: init.session_id } : null,
        events,
        results: results.map((r) => ({ subtype: r.subtype, is_error: r.is_error === true, session_id: r.session_id, reply: red(String(r.result ?? '')).slice(0, 200) })),
      };
    };
    const readT = (uuid, dir = encDir) => {
      const f = path.join(dir, `${uuid}.jsonl`);
      if (!existsSync(f)) return null;
      const bytes = readFileSync(f);
      return { f, sha: sha(bytes), rows: bytes.toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) };
    };
    const strip = (r) => { const { objs, ...rest } = r; return rest; };
    const words = (r) => { const t = (r.results.at(-1)?.reply ?? '').toUpperCase(); return { apple: t.includes('APPLE'), banana: t.includes('BANANA'), reply: r.results.at(-1)?.reply ?? null }; };
    const orphanErr = (r) => /tool_use.{0,40}without.{0,20}tool_result|tool_use_id|orphan/i.test(`${r.exit.stderrTail} ${r.results.map((x) => x.reply).join(' ')}`);

    const A = randomUUID();
    const R = {};
    const Q = {};
    // 1
    R.A = await run({ name: 'A new: APPLE / BANANA / Bash echo hi', uuid: A, resume: false, prompts: ['Remember the word APPLE. Reply OK.', 'Remember the word BANANA. Reply OK.', 'Run the shell command `echo hi` with your Bash tool once, then reply OK.'] });
    const mainA = R.A.objs.filter((o) => (o.type === 'assistant' || o.type === 'user') && !o.parent_tool_use_id);
    Q.a = { mainChainLines: mainA.length, withUuid: mainA.filter((o) => o.uuid).length, pass: mainA.length > 0 && mainA.every((o) => o.uuid) };
    // 2
    const tA0 = readT(A);
    if (!tA0) {
      Q.b = { pass: false, why: 'no A.jsonl (transcript not written)' };
    } else {
      const byUuid = new Map(tA0.rows.filter((o) => o.uuid).map((o) => [o.uuid, o]));
      const cmp = mainA.filter((o) => o.uuid).map((o) => {
        const t = byUuid.get(o.uuid);
        return { type: o.type, inTranscript: !!t, sameContent: !!t && JSON.stringify(t.message?.content) === JSON.stringify(o.message?.content) };
      });
      Q.b = { compared: cmp.length, inTranscript: cmp.filter((c) => c.inTranscript).length, sameContent: cmp.filter((c) => c.sameContent).length, mismatches: cmp.filter((c) => !c.sameContent).slice(0, 6), transcriptLines: tA0.rows.length, pass: cmp.length > 0 && cmp.every((c) => c.sameContent) };
    }
    // anchors from the transcript: last assistant line before the BANANA prompt; the Bash tool_result user line
    const rows = tA0?.rows ?? [];
    const iBanana = rows.findIndex((o) => o.type === 'user' && JSON.stringify(o.message?.content ?? '').includes('BANANA'));
    const appleAnchor = iBanana > 0 ? [...rows.slice(0, iBanana)].reverse().find((o) => o.type === 'assistant')?.uuid ?? null : null;
    const toolResAnchor = rows.find((o) => o.type === 'user' && Array.isArray(o.message?.content) && o.message.content.some((b) => b.type === 'tool_result'))?.uuid ?? null;
    const anchors = { appleAnchor, toolResAnchor, appleAnchorText: appleAnchor ? red(JSON.stringify(rows.find((o) => o.uuid === appleAnchor)?.message?.content)).slice(0, 120) : null };
    // 3
    if (appleAnchor) {
      const B = randomUUID();
      R.B = await run({ name: 'B fork at APPLE OK (CLI --resume-session-at)', uuid: A, resume: true, prompts: [ASK], post: ['--fork-session', '--session-id', B, '--resume-session-at', appleAnchor] });
      const tA1 = readT(A);
      const tB = readT(B);
      Q.c = { requested: B, init: R.B.init?.session_id ?? null, resultIds: R.B.results.map((r) => r.session_id), pass: R.B.init?.session_id === B };
      Q.d = { ...words(R.B), pass: words(R.B).apple && !words(R.B).banana };
      Q.e = { before: tA0.sha.slice(0, 16), after: tA1?.sha.slice(0, 16) ?? null, forkTranscript: tB ? { lines: tB.rows.length, types: [...new Set(tB.rows.map((o) => o.type))], hasBanana: JSON.stringify(tB.rows).includes('BANANA'), hasEchoHi: JSON.stringify(tB.rows).includes('echo hi'), sessionIds: [...new Set(tB.rows.map((o) => o.sessionId).filter(Boolean))].map((s) => (s === A ? 'A' : s === B ? 'B' : s)) } : null, pass: tA1?.sha === tA0.sha };
      const unknownOpt = /unknown option|unrecognized/i.test(R.B.exit.stderrTail);
      // 5 (only on an unknown option)
      if (unknownOpt) {
        const B2 = randomUUID();
        R.B2 = await run({ name: 'B2 fork, no --resume-session-at', uuid: A, resume: true, prompts: [ASK], post: ['--fork-session', '--session-id', B2] });
        Q.g = { ran: true, requested: B2, init: R.B2.init?.session_id ?? null, pass: R.B2.init?.session_id === B2 };
      } else {
        Q.g = { ran: false, why: 'step 3 did not fail with an unknown option; Q-c answers whether the kernel picks the fork id', pass: Q.c.pass };
      }
    } else {
      Q.c = Q.d = Q.e = { pass: false, why: 'no APPLE anchor in A.jsonl' };
      Q.g = { pass: false, why: 'no anchor' };
    }
    // 4
    if (toolResAnchor) {
      const C = randomUUID();
      R.C = await run({ name: 'C fork at the turn-3 Bash tool_result line', uuid: A, resume: true, prompts: [ASK], post: ['--fork-session', '--session-id', C, '--resume-session-at', toolResAnchor] });
      const ok = R.C.results.length > 0 && !R.C.results.at(-1).is_error && R.C.init?.session_id === C;
      Q.f = { ...words(R.C), init: R.C.init?.session_id === C ? 'C' : R.C.init?.session_id ?? null, resultError: R.C.results.at(-1)?.is_error ?? null, orphanError: orphanErr(R.C), exitCode: R.C.exit.code, pass: ok && !orphanErr(R.C) };
    } else Q.f = { pass: false, why: 'no Bash tool_result line in A.jsonl (the model did not call Bash?)' };
    // 6
    if (process.env.P_REWIND_SKIP_SDK === '1') Q.h = { skipped: 'P_REWIND_SKIP_SDK=1', pass: false };
    else if (!appleAnchor) Q.h = { skipped: 'no anchor', pass: false };
    else {
      try {
        mkdirSync(sdkDir, { recursive: true });
        if (!existsSync(path.join(sdkDir, 'package.json'))) writeFileSync(path.join(sdkDir, 'package.json'), JSON.stringify({ name: 'gnomon-prewind-sdk', private: true, type: 'module' }));
        execFileSync('npm', ['i', '--no-fund', '--ignore-scripts', `@anthropic-ai/claude-agent-sdk@${SDK_VERSION}`], { cwd: sdkDir, stdio: 'pipe' });
        let audit;
        try { audit = JSON.parse(execFileSync('npm', ['audit', '--json'], { cwd: sdkDir, encoding: 'utf8' })).metadata?.vulnerabilities; } catch (e) { audit = { error: String(e.stdout ?? e).slice(0, 300) }; }
        const sdk = await import(pathToFileURL(path.join(sdkDir, 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'sdk.mjs')).href);
        const tBefore = readT(A);
        const fork = await sdk.forkSession(A, { dir: work, upToMessageId: appleAnchor });
        const tFork = readT(fork.sessionId);
        R.H = await run({ name: 'H resume the SDK fork', uuid: fork.sessionId, resume: true, prompts: [ASK] });
        Q.h = { sdk: SDK_VERSION, npmAudit: audit, forkId: fork.sessionId, forkLines: tFork?.rows.length ?? null, forkHasBanana: tFork ? JSON.stringify(tFork.rows).includes('BANANA') : null, aUnchangedByFork: readT(A)?.sha === tBefore?.sha, init: R.H.init?.session_id === fork.sessionId ? 'fork' : R.H.init?.session_id ?? null, ...words(R.H), pass: words(R.H).apple && !words(R.H).banana };
      } catch (err) {
        Q.h = { error: String(err?.stack ?? err).slice(0, 600), pass: false };
      }
    }
    const core = ['a', 'b', 'c', 'd', 'e'].every((k) => Q[k]?.pass);
    const verdict = core ? 'pass' : Q.g?.pass || Q.h?.pass ? 'partial' : 'fail';
    const path_ = core ? 'cli --resume-session-at' : Q.h?.pass ? 'F1 sdk-fork' : 'F2 replay';
    const summary = `p-rewind-at ${verdict.toUpperCase()} (${path_}): ${Object.entries(Q).map(([k, v]) => `Q-${k}=${v?.pass}`).join(' ')}`;
    process.stderr.write(`${summary}\n`);
    return {
      verdict,
      toolVersions: { claude: execFileSync(CLAUDE, ['--version'], { encoding: 'utf8' }).trim() },
      evidence: { summary, rewindPath: path_, model: MODEL, claudeBinary: red(CLAUDE), claudeInvocationsThisRun: invocations, candidateAllow: red(allowRule), anchors, answers: Q, runs: Object.fromEntries(Object.entries(R).map(([k, v]) => [k, strip(v)])) },
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
    if (path.basename(encDir).includes('gnomon-prewind-')) rmSync(encDir, { recursive: true, force: true });
    rmSync(sdkDir, { recursive: true, force: true });
  }
}

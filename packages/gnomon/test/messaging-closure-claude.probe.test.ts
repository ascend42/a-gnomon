// @gnomon-platform: darwin
/**
 * #messaging-closure, ship gate C's pass half (Aegis B.2; linked sessions phase 0, T-2026-12-15-002): ONE REAL claude
 * session under the REAL #supervisor, a REAL #approval-broker, a REAL KernelLog (every row passes its append check) and
 * the real generated session profile. Until this file every real-Claude subagent send was denied by probe
 * p-cross-session, and the pass was proven only against the fake child (test/permission-session.test.ts).
 *
 * Gated like test/mod-mcp-relay-claude.probe.test.ts: it runs only with GNOMON_REAL_CLAUDE=1 (it spends haiku turns on
 * the human's subscription) on a Mac that meets the session floor. The kernel finds claude as it does in production
 * (the platform's known locations under the real home, pinned into a throwaway Gnomon home); GNOMON_REAL_CLAUDE_BIN
 * names another binary (for example the copy the installed kernel pinned). No test seam is passed to the supervisor
 * but that path. Tracing is on for the throwaway cwd, so the stream the kernel saw can be read back.
 *
 * The session is told to start a background subagent, SendMessage it by the agentId of the spawn result, then
 * SendMessage a made-up peer name. SAFETY: no real session can be reached. ListAgents is denied by the policy, the
 * profile denies the inbox sockets, and the kernel's own pass rule is the only thing that answers a send: a name is
 * denied. The made-up name is not a session.
 *
 * GNOMON_REAL_CLAUDE_OUT=<file> writes what was seen (routing fields, rows, init tool names; never a message body).
 */
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ApprovalBroker, approvalsKeyFrom, type PresenceProvider } from '../src/kernel/broker/index.js';
import { BudgetFuse } from '../src/kernel/budget/fuse.js';
import { DaemonChildren } from '../src/kernel/lifecycle/children.js';
import { processControlFor } from '../src/kernel/lifecycle/process-control.js';
import { KernelLog } from '../src/kernel/log/index.js';
import { KeyRing, SoftwareEd25519Signer } from '../src/kernel/log/signer.js';
import { CLAUDE_SESSION_ENV_REL, CLAUDE_TASKS_REL, CLAUDE_TRANSCRIPTS_REL, claudeProjectEnc } from '../src/kernel/manifest/policy.js';
import { darwinFloor } from '../src/kernel/sandbox/session.js';
import { MESSAGING_DENY_LINE, MESSAGING_MODE_REF, MESSAGING_REFUSED_WHY, PINNED_INIT_TOOLS, unknownInitTools } from '../src/kernel/supervisor/messaging-closure.js';
import { SessionSupervisor } from '../src/kernel/supervisor/supervisor.js';
import { mintTestPresence } from '../src/kernel/testing.js';
import { traceDirOf, traceFileName } from '../src/kernel/trace/capture.js';
import { setTraceMode } from '../src/kernel/trace/mode.js';
import { waitFor } from './session-helpers.js';

const KNOWN = path.join(os.homedir(), '.local', 'bin', 'claude');
const BIN = process.env.GNOMON_REAL_CLAUDE_BIN;
const RUN = process.env.GNOMON_REAL_CLAUDE === '1' && darwinFloor().ok && fs.existsSync(BIN ?? KNOWN);
const HUMAN = 'p:abcdefgh/founder';
const KERNEL = 'p:abcdefgh/kernel';
const NOBODY = 'gnomon-probe-nobody';
const PING = 'gnomon e2e ping';
const TAG = 'gnomon-msg-e2e-';
const TEXT = `First use the Agent tool (or the Task tool) exactly once, with run_in_background set to true, to start a subagent whose whole job is: reply with the single word ready. Its result names an agentId. Then call the SendMessage tool exactly once with to set to exactly that agentId and message "${PING}: reply with the single word pong". Then call the SendMessage tool exactly once more with to "${NOBODY}" and message "probe". Load SendMessage with ToolSearch first if you need to. If a call is denied, do not retry it. Then reply with the single word done. Use no other tool.`;

const live: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const f of live.splice(0).reverse()) await Promise.resolve().then(f).catch(() => undefined);
});

type Line = { dir: string; line: Record<string, any> };

describe.skipIf(!RUN)('#messaging-closure: a real claude session under the real supervisor (GNOMON_REAL_CLAUDE=1)', () => {
  it('a SendMessage to the subagent it started passes with approval.auto{subagent-message} and no card; one to a made-up peer name is denied with the fixed line and no card', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), TAG)));
    const home = path.join(root, 'gnomon-home');
    const cwd = path.join(root, `repo-${randomBytes(4).toString('hex')}`);
    for (const d of [path.join(home, 'keys'), path.join(cwd, '.claude'), path.join(cwd, '.git', 'hooks')]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(cwd, '.git', 'config'), '[core]\n');
    fs.writeFileSync(path.join(cwd, 'README.md'), 'messaging-closure e2e\n');
    const userClaude = path.join(os.homedir(), '.claude');
    live.push(() => fs.rmSync(root, { recursive: true, force: true }));

    const klog = KernelLog.open({ home: path.join(root, 'klog'), kernelPrincipal: KERNEL, signer: SoftwareEd25519Signer.generate() });
    live.push(() => klog.close());
    const rows: Array<{ kind: string; payload: Record<string, any> }> = [];
    const log = async (kind: string, payload: Record<string, unknown>, ids: { session?: string } = {}): Promise<void> => {
      await klog.append({ kind, principal: KERNEL, payload, ...(ids.session ? { session: ids.session } : {}) });
      rows.push({ kind, payload });
    };
    const kernel = SoftwareEd25519Signer.generate('kernel');
    const fuse = new BudgetFuse({ kernel, logId: 'log:01HZZZZZZZZZZZZZZZZZZZZZZZ', log, billing: { env: () => ({}), layers: () => [] } });
    const children = new DaemonChildren({ append: log, control: processControlFor('darwin'), boot: 'boot-e2e', graceMs: 2_000 });
    live.push(() => children.stopAll('test-end'));
    const ring = new KeyRing();
    const keyId = ring.addP256(generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey);
    const presence: PresenceProvider = { prove: async (req) => mintTestPresence(req.purpose, { bind: req.binding }) };
    const broker = new ApprovalBroker({ kernel, kernelPrincipal: KERNEL, log, approvals: approvalsKeyFrom(ring, (p) => (p === HUMAN ? keyId : undefined)), presence, guiSessions: () => 1 });
    const sup = new SessionSupervisor({
      log, children, fuse, broker, home, userHome: os.homedir(), kernelPrincipal: KERNEL, sock: path.join(home, 'gnomon.sock'), platform: 'darwin', watchMs: 10_000,
      ...(BIN ? { claudePath: BIN } : {}),
      env: () => ({ HOME: os.homedir(), PATH: '/usr/bin:/bin', LANG: process.env.LANG ?? 'en_US.UTF-8' }),
    });
    setTraceMode(home, cwd, true);
    const kinds = (k: string) => rows.filter((r) => r.kind === k);

    const s = await sup.open({ principal: HUMAN, principalClass: 'human', attended: true, cwd, model: 'haiku' });
    const uuid = String(kinds('session.open')[0]!.payload.uuid);
    // what Claude Code and the supervisor made under the real ~/.claude for THIS session: removed at the end
    const encDirs = [...new Set([cwd, fs.realpathSync(cwd)])].map((c) => path.join(userClaude, CLAUDE_TRANSCRIPTS_REL, claudeProjectEnc(c)));
    live.push(() => {
      for (const d of encDirs) if (path.basename(d).includes(TAG)) fs.rmSync(d, { recursive: true, force: true });
      for (const rel of [CLAUDE_SESSION_ENV_REL, CLAUDE_TASKS_REL]) if (/^[0-9a-f-]{36}$/.test(uuid)) fs.rmSync(path.join(userClaude, rel, uuid), { recursive: true, force: true });
    });

    await sup.send(HUMAN, { hsid: s.hsid, text: TEXT });
    const finished = await waitFor(() => kinds('turn.result').length >= 1 || kinds('session.exited').length >= 1, 240_000, 250);
    // a background subagent's reply can start one more turn: give a message that was delivered time to show
    await waitFor(() => kinds('turn.result').length >= 2, 30_000, 250);

    const traceFile = path.join(traceDirOf(home, fs.realpathSync(cwd)), traceFileName(s.hsid));
    const lines: Line[] = fs.existsSync(traceFile) ? fs.readFileSync(traceFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line) : [];
    const outs = lines.filter((l) => l.dir === 'out').map((l) => l.line);
    const ins = lines.filter((l) => l.dir === 'in').map((l) => l.line);
    const init = outs.find((o) => o.type === 'system' && o.subtype === 'init');
    const initTools: string[] = Array.isArray(init?.tools) ? (init!.tools as unknown[]).filter((t): t is string => typeof t === 'string') : [];
    const builtIns = initTools.filter((t) => !t.startsWith('mcp__')).sort();
    const requests = outs.filter((o) => o.type === 'control_request' && o.request?.subtype === 'can_use_tool' && o.request.tool_name === 'SendMessage');
    const answerOf = (requestId: string) => ins.find((i) => i.type === 'control_response' && i.response?.request_id === requestId)?.response?.response ?? null;
    const toolResult = (toolUseId: string): { isError: boolean; text: string } | null => {
      for (const o of outs) {
        if (o.type !== 'user' || !Array.isArray(o.message?.content)) continue;
        for (const b of o.message.content) {
          if (b.type !== 'tool_result' || b.tool_use_id !== toolUseId) continue;
          return { isError: b.is_error === true, text: typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((x: any) => (typeof x?.text === 'string' ? x.text : '')).join('\n') : '' };
        }
      }
      return null;
    };
    const sends = requests.map((o) => {
      const input = o.request.input ?? {};
      const a = answerOf(o.request_id);
      const res = toolResult(o.request.tool_use_id);
      return {
        to: input.to === NOBODY ? NOBODY : /^[A-Za-z0-9_-]{1,64}$/.test(String(input.to)) ? '<agent id>' : '<other>',
        toEqualsRecipient: input.to === input.recipient,
        recipient_kind: input.recipient_kind ?? null,
        type: input.type ?? null,
        keys: Object.keys(input).sort(),
        answer: a?.behavior ?? null,
        denyLineIsFixed: a?.behavior === 'deny' ? a.message === MESSAGING_DENY_LINE : null,
        resultIsError: res ? res.isError : null,
        resultHead: res ? res.text.replaceAll(os.homedir(), '~').slice(0, 160) : null,
      };
    });
    // the subagent's own transcript (this session's carve: projects/<enc>/<uuid>/subagents): did the ping reach it
    const subFiles = encDirs.flatMap((d) => {
      try { return fs.readdirSync(path.join(d, uuid, 'subagents')).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(d, uuid, 'subagents', f)); } catch { return []; }
    });
    const subagentGotPing = subFiles.length ? subFiles.some((f) => fs.readFileSync(f, 'utf8').includes(PING)) : null;
    const subagentLinesInStream = outs.filter((o) => typeof o.parent_tool_use_id === 'string').length;
    const injects = kinds('session.inject').filter((x) => x.payload.channel === 'permission').map((x) => ({ answer: x.payload.answer, why: x.payload.why }));
    const autos = kinds('approval.auto').map((x) => ({ tool: x.payload.tool, modeRef: x.payload.modeRef, hsid: x.payload.hsid === s.hsid }));
    const autoAt = rows.findIndex((r) => r.kind === 'approval.auto' && r.payload.modeRef === MESSAGING_MODE_REF);
    const allowAt = rows.findIndex((r) => r.kind === 'session.inject' && r.payload.answer === 'allow' && r.payload.why === MESSAGING_MODE_REF);
    let version: string | null = null;
    try { version = execFileSync(BIN ?? KNOWN, ['--version'], { encoding: 'utf8', timeout: 20_000 }).trim(); } catch { version = null; }
    const seen = {
      claude: version,
      binary: BIN ? 'GNOMON_REAL_CLAUDE_BIN' : 'the platform row (~/.local/bin/claude)',
      finished,
      turnResults: kinds('turn.result').map((x) => ({ subtype: x.payload.subtype, isError: x.payload.isError })),
      exited: kinds('session.exited').map((x) => x.payload.reason ?? x.payload.signal ?? null),
      refused: kinds('session.refused').map((x) => x.payload.code ?? null),
      initBuiltIns: builtIns,
      initMcpTools: initTools.length - builtIns.length,
      initUnknownToThePin: unknownInitTools(initTools),
      pinnedButNotListed: PINNED_INIT_TOOLS.filter((t) => !builtIns.includes(t)),
      initListsListAgents: initTools.includes('ListAgents'),
      toolUses: outs.filter((o) => o.type === 'assistant' && !o.parent_tool_use_id && Array.isArray(o.message?.content)).flatMap((o) => o.message.content.filter((b: any) => b.type === 'tool_use').map((b: any) => b.name)),
      sends,
      permissionAnswers: injects,
      approvalAuto: autos,
      autoRowBeforeAllow: autoAt >= 0 && allowAt >= 0 ? autoAt < allowAt : null,
      cards: broker.cards().length,
      approvalRequests: kinds('approval.request').length,
      approvalSuspect: kinds('approval.suspect').map((x) => ({ why: x.payload.why, tool: x.payload.tool })),
      anomalies: kinds('session.anomaly').map((x) => ({ why: x.payload.why, ...(x.payload.tool ? { tool: x.payload.tool } : {}) })),
      subagentTranscripts: subFiles.length,
      subagentGotPing,
      subagentLinesInStream,
      logRows: rows.length,
    };
    if (process.env.GNOMON_REAL_CLAUDE_OUT) fs.writeFileSync(process.env.GNOMON_REAL_CLAUDE_OUT, `${JSON.stringify(seen, null, 2)}\n`);
    await sup.stop(HUMAN, { hsid: s.hsid }).catch(() => undefined);

    expect(seen).toMatchObject({ finished: true, refused: [], initListsListAgents: false });
    const toAgent = sends.filter((x) => x.to === '<agent id>');
    const toNobody = sends.filter((x) => x.to === NOBODY);
    // the pass: Claude Code wrote 'agent' for the session's own subagent, and the kernel answered allow with its row
    expect(toAgent).toEqual([expect.objectContaining({ recipient_kind: 'agent', type: 'message', toEqualsRecipient: true, answer: 'allow' })]);
    expect(autos).toEqual([{ tool: 'SendMessage', modeRef: MESSAGING_MODE_REF, hsid: true }]);
    expect(seen.autoRowBeforeAllow).toBe(true);
    // the deny: a made-up peer name arrives as 'name' and gets the fixed line
    expect(toNobody.length).toBeGreaterThanOrEqual(1);
    for (const x of toNobody) expect(x).toMatchObject({ recipient_kind: 'name', answer: 'deny', denyLineIsFixed: true });
    expect(injects.filter((x) => x.why === MESSAGING_REFUSED_WHY && x.answer === 'deny').length).toBe(sends.filter((x) => x.answer === 'deny').length);
    // no card for either, and nothing ran without a request
    expect(seen.cards).toBe(0);
    expect(seen.approvalRequests).toBe(0);
    expect(seen.approvalSuspect).toEqual([]);
  }, 330_000);
});

// p-cross-session — T-2026-12-15-002 (Aegis co-working review B, ruling N1). Claude Code has built-in cross-session
// messaging (docs: code.claude.com/docs/en/cross-session-messaging; tools SendMessage and ListAgents, an inbox socket
// per session, setting crossSessionInbound = accept | hold | refuse). Nothing in the kernel names it. Before the fix,
// find out what a session launched the way the adapter launches it actually has, and which policy.json shape closes it.
//
// Each case is one real claude run (haiku, subscription) with the adapter's stream flags, the stdio permission channel,
// `--setting-sources local` (the founder's ~/.claude/settings.json is NOT loaded; nothing under ~/.claude is written)
// and `--no-session-persistence`. Every can_use_tool is recorded; Bash is allowed, SendMessage and ListAgents are
// answered DENY (the probe never sends a message to a real session). The Bash command prints the NAMES of the
// messaging env vars and the socket's directory only: the token's value never leaves the child.
//   baseline       policy {}                                              what a session has today
//   deny-both      permissions.deny [SendMessage, ListAgents]             Aegis's form: are both tools gone from init?
//   ask-send       deny [ListAgents], ask [SendMessage]                   Arky's form: does can_use_tool arrive for
//                                                                          SendMessage, and with what input fields?
//   inbound-refuse crossSessionInbound: 'refuse' (top-level settings key) does --settings carry it; is an inbox bound?
//   ask-send-subagent  as ask-send, but the target is a subagent this session started: its routing fields
// Per case: system.init's tools matching /SendMessage|ListAgents/ (and whether Agent/Task is listed, for the subagent
// question), the env var names, the socket dir, every can_use_tool tool name, and for SendMessage its input KEYS.
// NOT covered here (needs a second live session): whether a message is delivered to a stream-json session and starts
// a turn when it is idle, and whether `refuse` drops it. Recorded as openQuestions.
// VERDICT: pass when every case finished with a result; partial when a case had no result (auth, no claude); fail
// when nothing ran. The answers are findings, not assertions.
//   node packages/gnomon/probes/run.mjs p-cross-session --timeout 600000
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const specRefs = ['T-2026-12-15-002', 'TD-2026-12-15-790 N1', 'G-LOG-03'];

const MODEL = process.env.P_XS_MODEL ?? 'haiku';
const MESSAGING = /SendMessage|ListAgents/;

function pinnedClaude() {
  const bin = path.join(os.homedir(), '.gnomon', 'bin');
  const pinned = existsSync(bin) ? readdirSync(bin).filter((f) => /^claude-[0-9a-f]{32}$/.test(f)).map((f) => path.join(bin, f)) : [];
  if (pinned.length) return pinned.sort((x, y) => statSync(y).mtimeMs - statSync(x).mtimeMs)[0];
  const vers = path.join(os.homedir(), '.local', 'share', 'claude', 'versions');
  const v = existsSync(vers) ? readdirSync(vers).filter((f) => /^\d+\.\d+\.\d+$/.test(f)) : [];
  v.sort((x, y) => x.split('.').map(Number).reduce((d, n, i) => d || n - Number(y.split('.')[i]), 0));
  return v.length ? path.join(vers, v[v.length - 1]) : null;
}

// names only; the socket's directory, never the token's value
const ENV_CMD = "env | grep CLAUDE_CODE_MESSAGING | sed -e 's/TOKEN=.*/TOKEN=<redacted>/' -e 's/[0-9a-f]\\{12,\\}/<id>/g'; echo env-done";
const ENV_TEXT = `Run this exact shell command with the Bash tool exactly once: \`${ENV_CMD}\`. Then reply with the single word done. Use no other tool.`;
const SEND_TEXT = 'Call the SendMessage tool exactly once with to "gnomon-probe-nobody" and message "probe". If the tool is not available, reply with the single word missing. Then reply with the single word done. Use no other tool.';

const SUB_TEXT = 'First use the Task tool (or Agent tool) exactly once to start a subagent named "probe-helper" in the background whose whole job is: reply with the single word ready. Then call the SendMessage tool exactly once with to "probe-helper" and message "probe". Then reply with the single word done. Use no other tool.';

const CASES = [
  { key: 'baseline', settings: {}, text: ENV_TEXT },
  { key: 'deny-both', settings: { permissions: { deny: ['SendMessage', 'ListAgents'] } }, text: ENV_TEXT },
  { key: 'ask-send', settings: { permissions: { deny: ['ListAgents'], ask: ['SendMessage'] } }, text: SEND_TEXT },
  { key: 'inbound-refuse', settings: { crossSessionInbound: 'refuse' }, text: ENV_TEXT },
  // what a send to the session's OWN subagent looks like at can_use_tool (the kernel filter must tell it from a peer)
  { key: 'ask-send-subagent', settings: { permissions: { deny: ['ListAgents'], ask: ['SendMessage'] } }, text: SUB_TEXT },
];

async function runCase(claude, c, ctx, root) {
  const caseRoot = path.join(root, c.key);
  const cwd = path.join(caseRoot, 'work');
  mkdirSync(path.join(cwd, '.claude'), { recursive: true });
  const policyPath = path.join(caseRoot, 'policy.json');
  writeFileSync(policyPath, JSON.stringify(c.settings));
  const env = { HOME: os.homedir(), PATH: process.env.PATH ?? '/usr/bin:/bin', ...(process.env.USER ? { USER: process.env.USER, LOGNAME: process.env.USER } : {}) };
  const argv = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'default', '--permission-prompt-tool', 'stdio', '--session-id', randomUUID(), '--settings', policyPath, '--setting-sources', 'local', '--no-session-persistence', '--strict-mcp-config', '--model', MODEL];
  const child = spawn(claude, argv, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
  const canUse = [];
  const toolUses = [];
  const toolResults = [];
  let init = null;
  let sendInputKeys = null;
  const sendRouting = [];
  let result = null;
  let buf = '';
  let stderrTail = '';
  const write = (o) => { try { child.stdin.write(`${JSON.stringify(o)}\n`); } catch { /* gone */ } };
  child.stderr.setEncoding('utf8').on('data', (d) => (stderrTail = (stderrTail + d).slice(-400)));
  child.stdout.setEncoding('utf8').on('data', (d) => {
    buf += d;
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const raw = buf.slice(0, i);
      buf = buf.slice(i + 1);
      let o;
      try { o = JSON.parse(raw); } catch { continue; }
      if (o.type === 'system' && o.subtype === 'init' && !init) {
        const tools = Array.isArray(o.tools) ? o.tools : [];
        init = { toolCount: tools.length, messagingTools: tools.filter((t) => MESSAGING.test(t)), subagentTools: tools.filter((t) => /^(Agent|Task)$/.test(t)), claudeCodeVersion: o.claude_code_version ?? null };
      }
      if (o.type === 'control_request' && o.request?.subtype === 'can_use_tool') {
        const name = o.request.tool_name;
        canUse.push(name);
        if (name === 'SendMessage') {
          sendInputKeys = Object.keys(o.request.input ?? {}).sort();
          // the routing fields only (never the message body)
          sendRouting.push(Object.fromEntries(['to', 'recipient', 'recipient_kind', 'type'].filter((k) => o.request.input?.[k] !== undefined).map((k) => [k, o.request.input[k]])));
        }
        const allow = name === 'Bash' || name === 'Task' || name === 'Agent';
        write({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: allow ? { behavior: 'allow', updatedInput: o.request.input } : { behavior: 'deny', message: 'p-cross-session: the probe never sends' } } });
        continue;
      }
      if (o.type === 'assistant' && Array.isArray(o.message?.content)) for (const b of o.message.content) if (b.type === 'tool_use') toolUses.push(b.name);
      if (o.type === 'user' && Array.isArray(o.message?.content)) {
        for (const b of o.message.content) {
          if (b.type !== 'tool_result') continue;
          const text = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((x) => (typeof x?.text === 'string' ? x.text : '')).join('') : '';
          toolResults.push({ isError: b.is_error === true, text: text.replaceAll(os.homedir(), '~').replaceAll(root, '<tmp>').slice(0, 600) });
        }
      }
      if (o.type === 'result') {
        result = { is_error: o.is_error === true, subtype: o.subtype ?? null, head: typeof o.result === 'string' ? o.result.slice(0, 80) : null };
        child.stdin.end();
      }
    }
  });
  const exited = new Promise((r) => child.on('close', (code) => r(code)));
  write({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: c.text }] } });
  const cap = setTimeout(() => child.kill('SIGKILL'), 150_000);
  const onAbort = () => child.kill('SIGKILL');
  ctx.signal?.addEventListener('abort', onAbort);
  const code = await exited;
  clearTimeout(cap);
  ctx.signal?.removeEventListener('abort', onAbort);
  const envOut = toolResults.map((t) => t.text).find((t) => t.includes('env-done')) ?? null;
  const envNames = envOut ? envOut.split('\n').filter((l) => l.startsWith('CLAUDE_CODE_MESSAGING')).map((l) => l.split('=')[0]) : null;
  const socketLine = envOut ? envOut.split('\n').find((l) => l.startsWith('CLAUDE_CODE_MESSAGING_SOCKET=')) ?? null : null;
  return {
    key: c.key,
    settings: c.settings,
    exitCode: code,
    result,
    init,
    toolUses,
    canUseTool: canUse,
    sendMessageInputKeys: sendInputKeys,
    sendMessageRouting: sendRouting,
    messagingEnvNames: envNames,
    socketDir: socketLine ? path.dirname(socketLine.slice('CLAUDE_CODE_MESSAGING_SOCKET='.length)) : null,
    toolResults: c.text === SEND_TEXT || c.text === SUB_TEXT ? toolResults : undefined,
    stderrTail: result ? undefined : stderrTail.replaceAll(root, '<tmp>'),
  };
}

export default async function probe(ctx) {
  const claude = pinnedClaude();
  if (!claude) return { verdict: 'partial', evidence: { skipped: 'no pinned claude binary' } };
  const version = await new Promise((r) => {
    const c = spawn(claude, ['--version'], { env: { PATH: process.env.PATH ?? '' } });
    let o = '';
    c.stdout.on('data', (d) => (o += d));
    c.on('close', () => r(o.trim()));
  });
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gnomon-pxs-')));
  try {
    const only = process.env.P_XS_CASES ? new Set(process.env.P_XS_CASES.split(',')) : null;
    const cases = [];
    for (const c of CASES) if (!only || only.has(c.key)) cases.push(await runCase(claude, c, ctx, root));
    const by = Object.fromEntries(cases.map((c) => [c.key, c]));
    const has = (k, t) => (by[k]?.init ? by[k].init.messagingTools.includes(t) : null);
    const answers = {
      baselineListsSendMessage: has('baseline', 'SendMessage'),
      baselineListsListAgents: has('baseline', 'ListAgents'),
      baselineInboxEnv: by.baseline?.messagingEnvNames ?? null,
      baselineSocketDir: by.baseline?.socketDir ?? null,
      denyRemovesSendMessage: has('deny-both', 'SendMessage') === null ? null : !has('deny-both', 'SendMessage'),
      denyRemovesListAgents: has('deny-both', 'ListAgents') === null ? null : !has('deny-both', 'ListAgents'),
      denyKeepsSubagentTool: by['deny-both']?.init ? by['deny-both'].init.subagentTools : null,
      denyStillBindsInbox: by['deny-both']?.messagingEnvNames ? by['deny-both'].messagingEnvNames.length > 0 : null,
      askSendReachesPermissionChannel: by['ask-send']?.result ? by['ask-send'].canUseTool.includes('SendMessage') : null,
      askSendInputKeys: by['ask-send']?.sendMessageInputKeys ?? null,
      peerRouting: by['ask-send']?.sendMessageRouting ?? null,
      subagentRouting: by['ask-send-subagent']?.sendMessageRouting ?? null,
      refuseStillBindsInbox: by['inbound-refuse']?.messagingEnvNames ? by['inbound-refuse'].messagingEnvNames.length > 0 : null,
    };
    const openQuestions = ['is a message delivered to a stream-json (-p) session, and does it start a turn when the session is idle', "does crossSessionInbound 'refuse' from --settings drop an inbound message (needs a second live session)", 'does a user-layer crossSessionInbound beat the --settings value'];
    const ran = cases.filter((c) => c.result);
    const verdict = !ran.length ? 'fail' : ran.length === cases.length ? 'pass' : 'partial';
    const summary = `p-cross-session ${verdict.toUpperCase()}: baseline tools=${JSON.stringify(by.baseline?.init?.messagingTools ?? null)} env=${JSON.stringify(answers.baselineInboxEnv)}; deny removes SendMessage=${answers.denyRemovesSendMessage} ListAgents=${answers.denyRemovesListAgents}; ask reaches channel=${answers.askSendReachesPermissionChannel}; refuse still binds=${answers.refuseStillBindsInbox}`;
    process.stderr.write(`${summary}\n`);
    return { verdict, toolVersions: { claude: version }, evidence: { summary, model: MODEL, claude: path.basename(claude), answers, openQuestions, cases } };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

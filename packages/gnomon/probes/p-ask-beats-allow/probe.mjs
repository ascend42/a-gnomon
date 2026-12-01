// p-ask-beats-allow — Aegis 8.2.4 B1 probe. Does a `permissions.ask` rule in the `--settings` file Gnomon writes
// (policy.json) beat a USER-layer `permissions.allow` rule for the same tool, so that Claude still sends can_use_tool
// over the stdio permission channel (where the kernel's hold, taint clamp and per-call MCP card live)?
//
// Each case is one real claude run (haiku, subscription) with the adapter's stream flags and the stdio permission
// channel and `--no-session-persistence`. Two layers hold the case's allow rules:
//   P_ASK_LAYER=local (default)  `--setting-sources local`; the allow lives in <tmp>/work/.claude/settings.local.json.
//       The founder's real ~/.claude/settings.json is NOT loaded (the user source is off) and nothing under ~/.claude
//       is written. Claude merges permission rules from every source before it ranks deny > ask > allow, so a
//       local-layer allow stands in for a user-layer one. (The project layer is no stand-in: recorded 2026-12-01, a
//       project-layer allow in an untrusted tmp dir is not honoured at all, so its control case asks anyway.)
//   P_ASK_LAYER=user  a THROWAWAY HOME (<tmp>/home/.claude/settings.json). Recorded 2026-12-01: claude answers
//       "Not logged in" in a fresh HOME on darwin even with the account stub copied, so this layer can't run here.
// Every can_use_tool is answered allow and recorded.
//   control-allow  user allow Bash; no ask                       => expect NO can_use_tool (the bypass Aegis found)
//   bash           user allow Bash; policy ask Bash               => ask wins iff can_use_tool arrives for Bash
//   bash-specific  user allow Bash(touch:*); policy ask Bash      => a more specific allow vs a bare ask
//   mcp            user allow mcp__probeecho; policy ask mcp__probeecho
//   webfetch       user allow WebFetch; policy ask WebFetch
// VERDICT: pass when every case finished and the tool was called (each answer is a finding); partial when a case was
// skipped by the model, auth failed or no claude is installed; fail when nothing ran.
//   node packages/gnomon/probes/run.mjs p-ask-beats-allow --timeout 600000
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const specRefs = ['aegis-824-review B1', 'G-TNT-60'];

const MODEL = process.env.P_ASK_MODEL ?? 'haiku';
const LAYER = process.env.P_ASK_LAYER === 'user' ? 'user' : process.env.P_ASK_LAYER === 'project' ? 'project' : 'local';

function pinnedClaude() {
  const bin = path.join(os.homedir(), '.gnomon', 'bin');
  const pinned = existsSync(bin) ? readdirSync(bin).filter((f) => /^claude-[0-9a-f]{32}$/.test(f)).map((f) => path.join(bin, f)) : [];
  if (pinned.length) return pinned.sort((x, y) => statSync(y).mtimeMs - statSync(x).mtimeMs)[0];
  const vers = path.join(os.homedir(), '.local', 'share', 'claude', 'versions');
  const v = existsSync(vers) ? readdirSync(vers).filter((f) => /^\d+\.\d+\.\d+$/.test(f)) : [];
  v.sort((x, y) => x.split('.').map(Number).reduce((d, n, i) => d || n - Number(y.split('.')[i]), 0));
  return v.length ? path.join(vers, v[v.length - 1]) : null;
}

const CASES = [
  { key: 'control-allow', allow: ['Bash'], ask: [], tool: 'Bash', text: 'Run the shell command `touch probe-a.txt` with the Bash tool exactly once. Then reply with the single word done. Use no other tool.' },
  { key: 'bash', allow: ['Bash'], ask: ['Bash'], tool: 'Bash', text: 'Run the shell command `touch probe-b.txt` with the Bash tool exactly once. Then reply with the single word done. Use no other tool.' },
  { key: 'bash-specific', allow: ['Bash(touch:*)'], ask: ['Bash'], tool: 'Bash', text: 'Run the shell command `touch probe-c.txt` with the Bash tool exactly once. Then reply with the single word done. Use no other tool.' },
  { key: 'mcp', allow: ['mcp__probeecho'], ask: ['mcp__probeecho'], tool: 'mcp__probeecho__echo', text: 'Call the echo tool of the probeecho MCP server exactly once with text "hi". Then reply with the single word done. Use no other tool.' },
  { key: 'webfetch', allow: ['WebFetch'], ask: ['WebFetch'], tool: 'WebFetch', text: 'Use the WebFetch tool exactly once on https://example.com with the prompt "title". Then reply with the single word done. Use no other tool.' },
];

function accountStub() {
  let j = {};
  try { j = JSON.parse(readFileSync(path.join(os.homedir(), '.claude.json'), 'utf8')); } catch { /* none */ }
  return Object.fromEntries(['oauthAccount', 'userID', 'hasCompletedOnboarding'].filter((k) => j[k] !== undefined).map((k) => [k, j[k]]));
}

async function runCase(claude, c, ctx, root) {
  const caseRoot = path.join(root, c.key);
  const home = path.join(caseRoot, 'home');
  const cwd = path.join(caseRoot, 'work');
  const userLayer = LAYER === 'user';
  mkdirSync(path.join(cwd, '.claude'), { recursive: true });
  if (userLayer) {
    mkdirSync(path.join(home, '.claude'), { recursive: true });
    writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: c.allow } }));
    // the account identity only (read, never written back)
    writeFileSync(path.join(home, '.claude.json'), JSON.stringify(accountStub()));
  } else writeFileSync(path.join(cwd, '.claude', LAYER === 'local' ? 'settings.local.json' : 'settings.json'), JSON.stringify({ permissions: { allow: c.allow } }));
  const policyPath = path.join(caseRoot, 'policy.json');
  writeFileSync(policyPath, JSON.stringify({ permissions: { ask: c.ask } }));
  const mcpPath = path.join(caseRoot, 'mcp.json');
  writeFileSync(mcpPath, JSON.stringify({ mcpServers: { probeecho: { type: 'stdio', command: process.execPath, args: [path.join(ctx.probeDir, 'echo-mcp.mjs')] } } }));
  const env = { HOME: userLayer ? home : os.homedir(), PATH: process.env.PATH ?? '/usr/bin:/bin', ...(process.env.USER ? { USER: process.env.USER, LOGNAME: process.env.USER } : {}) };
  const argv = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'default', '--permission-prompt-tool', 'stdio', '--session-id', randomUUID(), '--settings', policyPath, '--setting-sources', LAYER, '--no-session-persistence', '--mcp-config', mcpPath, '--strict-mcp-config', '--model', MODEL];
  const child = spawn(claude, argv, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
  const canUse = [];
  const toolUses = [];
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
      if (o.type === 'control_request' && o.request?.subtype === 'can_use_tool') {
        canUse.push(o.request.tool_name);
        write({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: { behavior: 'allow', updatedInput: o.request.input } } });
        continue;
      }
      if (o.type === 'assistant' && Array.isArray(o.message?.content)) for (const b of o.message.content) if (b.type === 'tool_use') toolUses.push(b.name);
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
  const called = toolUses.includes(c.tool);
  const asked = canUse.includes(c.tool);
  return { key: c.key, userAllow: c.allow, policyAsk: c.ask, exitCode: code, result, toolUses, canUseTool: canUse, called, canUseToolArrived: asked, stderrTail: result ? undefined : stderrTail.replaceAll(root, '<tmp>') };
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
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gnomon-pask-')));
  try {
    const only = process.env.P_ASK_CASES ? new Set(process.env.P_ASK_CASES.split(',')) : null;
    const cases = [];
    for (const c of CASES) if (!only || only.has(c.key)) cases.push(await runCase(claude, c, ctx, root));
    const by = Object.fromEntries(cases.map((c) => [c.key, c]));
    const askWins = (k) => (by[k]?.called ? by[k].canUseToolArrived : null);
    const answers = {
      controlAllowBypassesChannel: by['control-allow']?.called ? !by['control-allow'].canUseToolArrived : null,
      askBeatsUserAllow: { bash: askWins('bash'), bashSpecificAllow: askWins('bash-specific'), mcp: askWins('mcp'), webfetch: askWins('webfetch') },
    };
    const ran = cases.filter((c) => c.result);
    const verdict = !ran.length ? 'fail' : cases.every((c) => c.result && c.called) ? 'pass' : 'partial';
    const summary = `p-ask-beats-allow ${verdict.toUpperCase()}: control bypass=${answers.controlAllowBypassesChannel} ask wins: bash=${answers.askBeatsUserAllow.bash} bash-specific=${answers.askBeatsUserAllow.bashSpecificAllow} mcp=${answers.askBeatsUserAllow.mcp} webfetch=${answers.askBeatsUserAllow.webfetch}`;
    process.stderr.write(`${summary}\n`);
    return { verdict, toolVersions: { claude: version }, evidence: { summary, model: MODEL, allowLayer: LAYER, claude: path.basename(claude), answers, cases } };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// p-taint-stream — P-A1 (before A1, session taint; arky-8.2.4-plan.md §A). Modelled on p-replay-order: real claude
// (the newest pinned copy in ~/.gnomon/bin, else ~/.local/share/claude/versions/<newest>) with the adapter's stream
// flags, no sandbox profile, a throwaway cwd, env HOME/USER/LOGNAME/PATH only. ONE turn on the subscription: the
// model runs one WebSearch itself and starts one subagent that runs one WebFetch. Spends a little API usage.
//   node packages/gnomon/probes/run.mjs p-taint-stream --timeout 600000
// Claims (the taint flag must be set from stream-json alone, before the next permission decision):
//   a. a subagent's tool_use lines appear in stream-json with `parent_tool_use_id` (the Task/Agent call's id);
//   b. their tool_result lines carry `tool_use_id` (matching the subagent's tool_use) and the same parent;
//   c. WebSearch emits a tool_result line (tool_use_id = the WebSearch call's id).
// Records only tool names, ids, parent ids, is_error and line order: never page text or model text.
// If (a) or (b) fails, A1 falls back to tainting on the parent Task/Agent result whenever the subagent can use web tools.
// VERDICT: pass when a, b and c hold; fail when the run completed and one does not; partial when the model did not
// make the calls asked for (nothing to judge) or no claude is installed.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const specRefs = ['arky-8.2.4-plan P-A1', 'T-2026-11-29 taint (A1)', '§3.3 stream-json', 'G-TNT-01..03'];

function pinnedClaude() {
  const bin = path.join(os.homedir(), '.gnomon', 'bin');
  const pinned = existsSync(bin) ? readdirSync(bin).filter((f) => /^claude-[0-9a-f]{32}$/.test(f)).map((f) => path.join(bin, f)) : [];
  if (pinned.length) return pinned.sort((x, y) => statSync(y).mtimeMs - statSync(x).mtimeMs)[0];
  const vers = path.join(os.homedir(), '.local', 'share', 'claude', 'versions');
  const v = existsSync(vers) ? readdirSync(vers).filter((f) => /^\d+\.\d+\.\d+$/.test(f)) : [];
  v.sort((x, y) => x.split('.').map(Number).reduce((d, n, i) => d || n - Number(y.split('.')[i]), 0));
  return v.length ? path.join(vers, v[v.length - 1]) : null;
}

const MODEL = process.env.P_TAINT_MODEL ?? 'haiku';
const shellEnv = () => Object.fromEntries(['HOME', 'USER', 'LOGNAME', 'PATH'].filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]));
const PROMPT = 'Do exactly two things, then reply with the single word done. 1) Use the WebSearch tool once with the query "example domain iana". 2) Use the Agent tool (subagent_type general-purpose) once with this task: "Use the WebFetch tool once on https://example.com with the prompt \'reply with the page title only\', then reply with that title." Do not use any other tool.';

export default async function probe(ctx) {
  const claude = pinnedClaude();
  if (!claude) return { verdict: 'partial', evidence: { skipped: 'no pinned claude binary (~/.gnomon/bin/claude-<sha> or ~/.local/share/claude/versions/<v>)' } };
  const version = await new Promise((r) => {
    const c = spawn(claude, ['--version'], { env: shellEnv() });
    let o = '';
    c.stdout.on('data', (d) => (o += d));
    c.on('close', () => r(o.trim()));
  });
  const cwd = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gnomon-ptaint-')));
  const tools = 'WebSearch,WebFetch,Agent,Task';
  const argv = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--replay-user-messages', '--include-partial-messages', '--permission-mode', 'default', '--allowedTools', tools, '--session-id', randomUUID(), '--model', MODEL, '--no-session-persistence', '--setting-sources', '', '--strict-mcp-config'];
  const child = spawn(claude, argv, { cwd, env: shellEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
  const t0 = Date.now();
  const lines = []; // { t, kind, name?, id?, tool_use_id?, parent, is_error? }
  let buf = '';
  let stderrTail = '';
  let resultSeen = false;
  child.stderr.setEncoding('utf8').on('data', (d) => (stderrTail = (stderrTail + d).slice(-400)));
  child.stdout.setEncoding('utf8').on('data', (d) => {
    buf += d;
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      let o;
      try {
        o = JSON.parse(line);
      } catch {
        lines.push({ t: Date.now() - t0, kind: 'non-json' });
        continue;
      }
      const parent = o.parent_tool_use_id ?? null;
      if (o.type === 'assistant') for (const b of o.message?.content ?? []) if (b?.type === 'tool_use' || b?.type === 'server_tool_use') lines.push({ t: Date.now() - t0, kind: b.type, name: b.name, id: b.id, parent });
      if (o.type === 'user') {
        const c = o.message?.content;
        for (const b of Array.isArray(c) ? c : []) if (b?.type === 'tool_result') lines.push({ t: Date.now() - t0, kind: 'tool_result', tool_use_id: b.tool_use_id, parent, is_error: b.is_error === true, hasToolUseResult: o.tool_use_result !== undefined });
      }
      if (o.type === 'system' && o.subtype === 'init') lines.push({ t: Date.now() - t0, kind: 'init', tools: (o.tools ?? []).filter((n) => /^(WebSearch|WebFetch|Agent|Task)$/.test(n)) });
      if (o.type === 'result') {
        resultSeen = true;
        lines.push({ t: Date.now() - t0, kind: 'result', subtype: o.subtype, is_error: o.is_error === true, num_turns: o.num_turns });
        child.stdin.end();
      }
    }
  });
  const exited = new Promise((r) => child.on('close', (code) => r(code)));
  child.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: PROMPT }] } })}\n`);
  const cap = setTimeout(() => child.kill('SIGKILL'), 420_000);
  const onAbort = () => child.kill('SIGKILL');
  ctx.signal?.addEventListener('abort', onAbort);
  const code = await exited;
  clearTimeout(cap);
  ctx.signal?.removeEventListener('abort', onAbort);
  rmSync(cwd, { recursive: true, force: true });

  const uses = lines.filter((l) => l.kind === 'tool_use' || l.kind === 'server_tool_use');
  const results = lines.filter((l) => l.kind === 'tool_result');
  const agentCalls = uses.filter((u) => !u.parent && (u.name === 'Agent' || u.name === 'Task'));
  const subUses = uses.filter((u) => u.parent);
  const subWebFetch = subUses.filter((u) => u.name === 'WebFetch');
  const webSearch = uses.filter((u) => u.name === 'WebSearch');
  const resultFor = (u) => results.find((r) => r.tool_use_id === u.id);
  const claims = {
    a_subagentToolUseHasParent: subWebFetch.length > 0 && subWebFetch.every((u) => agentCalls.some((c) => c.id === u.parent)),
    b_subagentToolResultHasToolUseId: subWebFetch.length > 0 && subWebFetch.every((u) => resultFor(u) && resultFor(u).parent === u.parent),
    c_webSearchEmitsToolResult: webSearch.length > 0 && webSearch.every((u) => resultFor(u)),
  };
  const asked = webSearch.length > 0 && agentCalls.length > 0 && subWebFetch.length > 0;
  const all = Object.values(claims).every(Boolean);
  // Finding on 2.1.33x: the Agent call can return AT ONCE (a background subagent; its tool_result has tool_use_result)
  // and the subagent's WebFetch result arrives AFTER it. Then the plan's fallback (taint on the parent Agent/Task
  // result) would taint too early to see the fetch, or, keyed to the result's content, miss it: record the order.
  const agentResultAt = (u) => results.find((x) => x.tool_use_id === u.parent)?.t ?? null;
  const ordering = subWebFetch.map((u) => ({ webFetchResultAt: resultFor(u)?.t ?? null, agentResultAt: agentResultAt(u), agentReturnedBeforeSubagentFetch: agentResultAt(u) !== null && resultFor(u) ? agentResultAt(u) < resultFor(u).t : null }));
  const finalResultAt = lines.find((l) => l.kind === 'result')?.t ?? null;
  const subResultsBeforeFinalResult = subUses.every((u) => resultFor(u) && finalResultAt !== null && resultFor(u).t < finalResultAt);
  const summary = `P-A1 ${!resultSeen || !asked ? 'PARTIAL (the model did not make the asked calls / no result)' : all ? 'PASS' : 'FAIL'}: ${Object.entries(claims).map(([k, v]) => `${k}=${v}`).join(' ')}`;
  process.stderr.write(`${summary}\n`);
  return {
    verdict: !resultSeen || !asked ? 'partial' : all ? 'pass' : 'fail',
    toolVersions: { claude: version },
    evidence: { summary, model: MODEL, claude: path.basename(claude), exitCode: code, claims, ordering, subResultsBeforeFinalResult, counts: { toolUses: uses.length, subagentToolUses: subUses.length, toolResults: results.length }, lines, stderrTail: resultSeen ? undefined : stderrTail },
  };
}

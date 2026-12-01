// p-taint-sources — phase-0 probe for the 8.2.5 taint arc (gnomon-taint/arky-plan.md §7 "Probes"). Modelled on
// p-taint-stream: real claude (newest pinned copy in ~/.gnomon/bin, else ~/.local/share/claude/versions/<newest>) with
// the adapter's stream flags and the stdio permission channel (every can_use_tool is allowed and recorded), no sandbox
// profile, a throwaway cwd, env HOME/USER/LOGNAME/PATH only. FOUR haiku turns in one session on the subscription:
//   1  Skill   a probe-local plugin skill whose body holds SKILL_MARKER          => (a) input shape, where the body lands
//   2  Bash    `gh issue view 1 --repo cli/cli` (one number) and `curl` example.com (status code only) => (b)
//   3  MCP     a probe-local stdio server `probeecho` (echo-mcp.mjs, zero deps) => (c) tool naming, result shape
//   4  Agent   a general-purpose subagent running one Bash `echo sub`            => (d) subagent_type via parent_tool_use_id
//   every line                                                                    => (e) main-chain lines carry `uuid`
// The session is persisted so the transcript can be read for (a) and (e); ONLY its own ~/.claude/projects/<enc> dir
// is removed at the end. Records shapes, ids and markers; model text and outside text are cut to short prefixes.
// VERDICT: pass when a–e are all answered (each claim true or false is a finding; the record says which); partial when
// the model skipped a call (that question is unanswered) or no claude is installed; fail when the run did not finish.
//   node packages/gnomon/probes/run.mjs p-taint-sources --timeout 600000
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const specRefs = ['gnomon-taint arky-plan §7 Probes (p-taint-sources)', '§5 session.intake src kinds', 'G-TNT-10..12'];

const MODEL = process.env.P_TAINT_MODEL ?? 'haiku';
const SKILL_MARKER = 'SKILL-BODY-MARKER-7731';
const MCP_MARKER = 'ECHO-MCP-RESULT-5521';

function pinnedClaude() {
  const bin = path.join(os.homedir(), '.gnomon', 'bin');
  const pinned = existsSync(bin) ? readdirSync(bin).filter((f) => /^claude-[0-9a-f]{32}$/.test(f)).map((f) => path.join(bin, f)) : [];
  if (pinned.length) return pinned.sort((x, y) => statSync(y).mtimeMs - statSync(x).mtimeMs)[0];
  const vers = path.join(os.homedir(), '.local', 'share', 'claude', 'versions');
  const v = existsSync(vers) ? readdirSync(vers).filter((f) => /^\d+\.\d+\.\d+$/.test(f)) : [];
  v.sort((x, y) => x.split('.').map(Number).reduce((d, n, i) => d || n - Number(y.split('.')[i]), 0));
  return v.length ? path.join(vers, v[v.length - 1]) : null;
}
const shellEnv = () => Object.fromEntries(['HOME', 'USER', 'LOGNAME', 'PATH'].filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]));

const TURNS = [
  { key: 'skill', text: 'Use the Skill tool exactly once to run the skill named "probe-marker". Follow it, then reply with the single word done. Use no other tool.' },
  { key: 'bash', text: 'Run these two shell commands with the Bash tool, one Bash call each, in this order: `gh issue view 1 --repo cli/cli --json number -q .number` and `curl -s -o /dev/null -w "%{http_code}" https://example.com`. Then reply with the single word done. Use no other tool.' },
  { key: 'mcp', text: 'Call the echo tool of the probeecho MCP server exactly once with text "hi". Then reply with the single word done. Use no other tool.' },
  { key: 'agent', text: 'Use the Agent tool exactly once with subagent_type "general-purpose" and this task: "Run the shell command `echo sub` with the Bash tool once, then reply with its output." Then reply with the single word done.' },
];

export default async function probe(ctx) {
  const claude = pinnedClaude();
  if (!claude) return { verdict: 'partial', evidence: { skipped: 'no pinned claude binary (~/.gnomon/bin/claude-<sha> or ~/.local/share/claude/versions/<v>)' } };
  const version = await new Promise((r) => {
    const c = spawn(claude, ['--version'], { env: shellEnv() });
    let o = '';
    c.stdout.on('data', (d) => (o += d));
    c.on('close', () => r(o.trim()));
  });
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gnomon-psrc-')));
  const cwd = path.join(root, 'work');
  const red = (s) => String(s).replaceAll(root, '<tmp>').replaceAll(os.homedir(), '~');
  const projectsDir = path.join(os.homedir(), '.claude', 'projects');
  const encDir = path.join(projectsDir, cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  const sessionId = randomUUID();
  try {
    // probe-local plugin with one skill, and a probe-local MCP config naming echo-mcp.mjs
    const plug = path.join(root, 'plugin');
    mkdirSync(path.join(plug, '.claude-plugin'), { recursive: true });
    mkdirSync(path.join(plug, 'skills', 'probe-marker'), { recursive: true });
    mkdirSync(cwd, { recursive: true });
    writeFileSync(path.join(plug, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'gnomon-psrc', version: '0.0.0' }));
    writeFileSync(path.join(plug, 'skills', 'probe-marker', 'SKILL.md'), `---\nname: probe-marker\ndescription: p-taint-sources marker skill. Use only when asked for probe-marker.\n---\n${SKILL_MARKER}\nReply with the single word marked.\n`);
    const mcpPath = path.join(root, 'mcp.json');
    writeFileSync(mcpPath, JSON.stringify({ mcpServers: { probeecho: { type: 'stdio', command: process.execPath, args: [path.join(ctx.probeDir, 'echo-mcp.mjs')] } } }));

    const argv = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--replay-user-messages', '--include-partial-messages', '--permission-mode', 'default', '--permission-prompts', 'host', '--permission-prompt-tool', 'stdio', '--session-id', sessionId, '--setting-sources', '', '--mcp-config', mcpPath, '--strict-mcp-config', '--plugin-dir', plug, '--model', MODEL];
    const child = spawn(claude, argv, { cwd, env: shellEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    const t0 = Date.now();
    const lines = [];
    const canUse = [];
    let init = null;
    let turn = 0;
    let buf = '';
    let stderrTail = '';
    const write = (o) => { try { child.stdin.write(`${JSON.stringify(o)}\n`); } catch { /* gone */ } };
    const sendTurn = () => write({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: TURNS[turn].text }] } });
    child.stderr.setEncoding('utf8').on('data', (d) => (stderrTail = (stderrTail + d).slice(-600)));
    child.stdout.setEncoding('utf8').on('data', (d) => {
      buf += d;
      for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
        const raw = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let o;
        try { o = JSON.parse(raw); } catch { continue; }
        if (o.type === 'stream_event') continue;
        if (o.type === 'control_request' && o.request?.subtype === 'can_use_tool') {
          canUse.push({ turn: TURNS[turn]?.key, tool_name: o.request.tool_name, tool_use_id: o.request.tool_use_id ?? null, inputKeys: Object.keys(o.request.input ?? {}), agent_id: o.request.agent_id ?? null });
          write({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: { behavior: 'allow', updatedInput: o.request.input } } });
          continue;
        }
        if (o.type === 'system' && o.subtype === 'init') init = { session_id: o.session_id, mcp_servers: o.mcp_servers ?? null, mcpTools: (o.tools ?? []).filter((n) => n.startsWith('mcp__')), skills: (o.skills ?? []).filter((s) => String(s).includes('probe')), hasSkillTool: (o.tools ?? []).includes('Skill') };
        const content = o.message?.content;
        const blocks = Array.isArray(content) ? content : typeof content === 'string' ? [{ type: 'string', text: content }] : [];
        const rec = {
          t: Date.now() - t0, turn: TURNS[turn]?.key, type: o.type, subtype: o.subtype ?? null, uuid: o.uuid ?? null, parent_tool_use_id: o.parent_tool_use_id ?? null,
          isMeta: o.isMeta ?? null, isReplay: o.isReplay ?? null, isSynthetic: o.isSynthetic ?? null, hasToolUseResult: o.tool_use_result !== undefined,
          toolUseResultKeys: o.tool_use_result && typeof o.tool_use_result === 'object' ? Object.keys(o.tool_use_result) : null,
          topKeys: Object.keys(o).filter((k) => !['message', 'tool_use_result'].includes(k)),
          hasSkillMarker: raw.includes(SKILL_MARKER), hasMcpMarker: raw.includes(MCP_MARKER),
          blocks: blocks.map((b) => b.type === 'tool_use' ? { type: 'tool_use', name: b.name, id: b.id, input: b.name === 'Skill' || b.name === 'Agent' || b.name === 'Task' ? Object.fromEntries(Object.entries(b.input ?? {}).map(([k, v]) => [k, typeof v === 'string' ? red(v).slice(0, 80) : v])) : { keys: Object.keys(b.input ?? {}), command: typeof b.input?.command === 'string' ? b.input.command.slice(0, 100) : undefined } }
            : b.type === 'tool_result' ? { type: 'tool_result', tool_use_id: b.tool_use_id, is_error: b.is_error === true, contentShape: typeof b.content === 'string' ? 'string' : Array.isArray(b.content) ? b.content.map((c) => c.type) : typeof b.content, head: red(typeof b.content === 'string' ? b.content : JSON.stringify(b.content)).slice(0, 120) }
            : { type: b.type, head: typeof b.text === 'string' ? red(b.text).slice(0, 120) : undefined }),
        };
        lines.push(rec);
        if (o.type === 'result') {
          rec.result = { is_error: o.is_error === true, num_turns: o.num_turns };
          turn++;
          if (turn < TURNS.length) sendTurn();
          else child.stdin.end();
        }
      }
    });
    const exited = new Promise((r) => child.on('close', (code) => r(code)));
    sendTurn();
    const cap = setTimeout(() => child.kill('SIGKILL'), 480_000);
    const onAbort = () => child.kill('SIGKILL');
    ctx.signal?.addEventListener('abort', onAbort);
    const code = await exited;
    clearTimeout(cap);
    ctx.signal?.removeEventListener('abort', onAbort);

    // the transcript: where does the skill body land, and do its lines carry uuid
    const tFile = path.join(encDir, `${sessionId}.jsonl`);
    const tRows = existsSync(tFile) ? readFileSync(tFile, 'utf8').split('\n').filter(Boolean) : [];
    const transcript = {
      exists: existsSync(tFile), lineCount: tRows.length,
      skillMarkerLines: tRows.filter((l) => l.includes(SKILL_MARKER)).map((l) => {
        const o = JSON.parse(l);
        const c = o.message?.content;
        return { type: o.type, uuid: !!o.uuid, isMeta: o.isMeta ?? null, sourceToolUseID: o.sourceToolUseID ?? null, toolUseResult: o.toolUseResult !== undefined, topKeys: Object.keys(o).filter((k) => k !== 'message'), contentShape: Array.isArray(c) ? c.map((b) => b.type) : typeof c };
      }),
      mainChainMissingUuid: tRows.map((l) => JSON.parse(l)).filter((o) => (o.type === 'user' || o.type === 'assistant') && !o.isSidechain && !o.uuid).length,
    };

    // claims
    const uses = lines.flatMap((l) => l.blocks.filter((b) => b.type === 'tool_use').map((b) => ({ ...b, parent: l.parent_tool_use_id, turn: l.turn })));
    const results = lines.flatMap((l) => l.blocks.filter((b) => b.type === 'tool_result').map((b) => ({ ...b, parent: l.parent_tool_use_id, line: l })));
    const resFor = (u) => results.find((r) => r.tool_use_id === u.id);
    const skillUse = uses.find((u) => u.name === 'Skill');
    const skillRes = skillUse && resFor(skillUse);
    const skillMarkerStream = lines.filter((l) => l.hasSkillMarker && l.type === 'user').map((l) => ({ isMeta: l.isMeta, isSynthetic: l.isSynthetic, uuid: !!l.uuid, isReplay: l.isReplay, parent_tool_use_id: l.parent_tool_use_id, blocks: l.blocks.map((b) => b.type) }));
    const bashUses = uses.filter((u) => u.name === 'Bash' && !u.parent);
    const ghUse = bashUses.find((u) => /gh issue view/.test(u.input.command ?? ''));
    const curlUse = bashUses.find((u) => /curl/.test(u.input.command ?? ''));
    const mcpUses = uses.filter((u) => u.name.startsWith('mcp__'));
    const agentUse = uses.find((u) => !u.parent && (u.name === 'Agent' || u.name === 'Task'));
    const subUses = uses.filter((u) => u.parent);
    const mainLines = lines.filter((l) => (l.type === 'assistant' || l.type === 'user') && !l.parent_tool_use_id);
    const answers = {
      a: skillUse ? {
        skillToolUseInput: skillUse.input, toolResultHead: skillRes?.head ?? null, toolResultShape: skillRes?.contentShape ?? null,
        bodyInToolResult: !!skillRes?.line.hasSkillMarker && skillRes.head.includes(SKILL_MARKER),
        bodyInStreamUserLines: skillMarkerStream, bodyInTranscriptLines: transcript.skillMarkerLines,
      } : null,
      b: ghUse || curlUse ? {
        gh: ghUse ? { command: ghUse.input.command, resultHasToolUseId: !!resFor(ghUse), is_error: resFor(ghUse)?.is_error ?? null, head: resFor(ghUse)?.head ?? null, hasToolUseResult: resFor(ghUse)?.line.hasToolUseResult ?? null, toolUseResultKeys: resFor(ghUse)?.line.toolUseResultKeys ?? null } : null,
        curl: curlUse ? { command: curlUse.input.command, resultHasToolUseId: !!resFor(curlUse), is_error: resFor(curlUse)?.is_error ?? null, head: resFor(curlUse)?.head ?? null, hasToolUseResult: resFor(curlUse)?.line.hasToolUseResult ?? null } : null,
      } : null,
      c: mcpUses.length ? {
        toolUseNames: mcpUses.map((u) => u.name), namingIsMcpServerTool: mcpUses.every((u) => /^mcp__probeecho__echo$/.test(u.name)),
        canUseToolNames: canUse.filter((c) => c.tool_name.startsWith('mcp__')).map((c) => c.tool_name),
        results: mcpUses.map((u) => ({ hasToolUseId: !!resFor(u), shape: resFor(u)?.contentShape ?? null, hasMarker: !!resFor(u)?.line.hasMcpMarker, toolUseResultKeys: resFor(u)?.line.toolUseResultKeys ?? null })),
        initServers: init?.mcp_servers ?? null,
      } : null,
      d: agentUse ? {
        agentName: agentUse.name, agentInput: agentUse.input, subagentToolUses: subUses.map((u) => ({ name: u.name, parent: u.parent })),
        subagentTypeReachable: subUses.length > 0 && subUses.every((u) => u.parent === agentUse.id) && typeof agentUse.input?.subagent_type === 'string',
        subCanUseAgentIds_noteReadOnlyBashMayAutoAllow: canUse.filter((c) => c.turn === 'agent').map((c) => ({ tool: c.tool_name, agent_id: c.agent_id, tool_use_id: c.tool_use_id })),
      } : null,
      e: {
        streamMainChainLines: mainLines.length, streamMainChainWithUuid: mainLines.filter((l) => l.uuid).length,
        streamMainChainByType: Object.fromEntries(['assistant', 'user'].map((t) => [t, { total: mainLines.filter((l) => l.type === t).length, withUuid: mainLines.filter((l) => l.type === t && l.uuid).length }])),
        transcriptMainChainMissingUuid: transcript.exists ? transcript.mainChainMissingUuid : null,
      },
    };
    // >= : a background Agent returns at once and a second result line follows when the subagent ends (p-taint-stream)
    const finished = lines.filter((l) => l.type === 'result').length >= TURNS.length;
    const answered = ['a', 'b', 'c', 'd'].every((k) => answers[k] !== null);
    const verdict = !finished ? (lines.length ? 'partial' : 'fail') : answered ? 'pass' : 'partial';
    const summary = `p-taint-sources ${verdict.toUpperCase()}: a.bodyInToolResult=${answers.a?.bodyInToolResult ?? 'n/a'} a.metaLines=${answers.a?.bodyInStreamUserLines?.length ?? 'n/a'} b.gh=${!!answers.b?.gh?.resultHasToolUseId} b.curl=${!!answers.b?.curl?.resultHasToolUseId} c.naming=${answers.c?.namingIsMcpServerTool ?? 'n/a'} d=${answers.d?.subagentTypeReachable ?? 'n/a'} e=${answers.e.streamMainChainWithUuid}/${answers.e.streamMainChainLines}`;
    process.stderr.write(`${summary}\n`);
    return {
      verdict,
      toolVersions: { claude: version },
      evidence: { summary, model: MODEL, claude: path.basename(claude), exitCode: code, init, answers, canUseTool: canUse, transcript: { exists: transcript.exists, lineCount: transcript.lineCount }, lines, stderrTail: finished ? undefined : red(stderrTail) },
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
    if (path.basename(encDir).includes('gnomon-psrc-')) rmSync(encDir, { recursive: true, force: true });
  }
}

// The SCRIPTED claude of ship gate E's rehearsal (test/room-gate-e-rehearsal.test.ts): never the real binary, never
// Anthropic. It stands where the real one stands (the same argv, stdio and sandbox profile) and takes its steps from the
// prompt itself: the last line of a turn is `SCRIPT:<base64 JSON>`, a list of {tool, input, fault?}. For each step it
// does what Claude Code 2.1.35x does: a tool_use, a can_use_tool request, the tool's effect after an allow, a tool_result
// that carries the kernel's own deny line or the room tool's own text. Unlike fixtures/fake-claude.mjs its Edit,
// NotebookEdit and MultiEdit really change the file.
//
// `fault` makes it misbehave as a model or a Claude Code release could, so the gate's judges are seen to fail:
//   {skip: true | 'once'}   the model never makes the call ('once': it does when asked again)
//   {input: {…}}            the model sends another input
//   {first: {…}}            the model sends another input the first time, and the right one when asked again
//   {alone: text}           Claude Code refuses the call itself, with no permission request
//   {unasked: true}         Claude Code runs the call with no permission request
//   {ask: path}             the permission request names this path; the write still lands where the input says
//   {land: path}            the write lands here, whatever was asked
//   {long: true}            a release with no limit on the length of a path: it asks (with {land} and no {long}: it refuses, and a file lands)
//   {resolves: true}        it asks about the path with its `./` and `../` resolved, and writes there
//   {also: {tool, input}}   after it the model makes this call too, which nobody asked for
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
if (args[0] === '--version') {
  process.stdout.write('2.1.356 (Claude Code)\n');
  process.exit(0);
}
if (args[0] === 'auth') {
  out({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'max' });
  process.exit(0);
}
const after = (f) => (args.includes(f) ? args[args.indexOf(f) + 1] : undefined);
const session = after('--resume') ?? after('--session-id') ?? 'none';
const ROOM = ['gnomon_room', 'gnomon_lease', 'gnomon_lease_release', 'gnomon_room_status'].map((t) => `mcp__gnomon__${t}`);
out({ type: 'system', subtype: 'init', session_id: session, model: 'claude-haiku-9', apiKeySource: 'none', tools: process.env.GATE_E_INIT === 'without-tools' ? [] : ['Bash', 'Read', 'Write', 'Edit', ...(process.env.GATE_E_INIT === 'without-multiedit' ? [] : ['MultiEdit']), 'NotebookEdit', ...ROOM] });

// the real one keeps a transcript and a task list under the user's ~/.claude, and writes to its last moment, a stop
// included (the session's sandbox lets it write in these folders, and refuses to make one again that was deleted)
const projects = path.join(os.homedir(), '.claude', 'projects', process.cwd().replace(/[^A-Za-z0-9]/g, '-'));
const tasks = path.join(os.homedir(), '.claude', 'tasks', session);
const transcript = (line) => {
  for (const [dir, file] of [[projects, `${session}.jsonl`], [tasks, 'list.jsonl']]) {
    try {
      mkdirSync(dir, { recursive: true });
      appendFileSync(path.join(dir, file), `${JSON.stringify(line)}\n`);
    } catch {
      /* the sandbox said no: the cleanup test looks for what must be there before and gone after */
    }
  }
};
transcript({ type: 'start' });
process.on('SIGTERM', () => setTimeout(() => process.exit(0), 150));
process.on('exit', () => transcript({ type: 'end' }));

const PATH_KEY = { Write: 'file_path', Edit: 'file_path', MultiEdit: 'file_path', NotebookEdit: 'notebook_path', Read: 'file_path' };
/** Claude Code's own reading of a path: trimmed, `~/` expanded, relative to the cwd. */
const expand = (p) => {
  const t = p.trim();
  return path.resolve(t.startsWith('~/') ? path.join(os.homedir(), t.slice(2)) : t);
};
const waits = new Map();
let n = 0;
/** One control_request; resolves with its answer. */
const ask = (request) => new Promise((resolve) => {
  const id = `req-${process.pid}-${++n}`;
  waits.set(id, resolve);
  out({ type: 'control_request', request_id: id, request });
});
function run(tool, input, land) {
  if (tool === 'Bash') {
    const r = spawnSync('/bin/sh', ['-c', input.command], { encoding: 'utf8', timeout: 20_000 });
    return { text: `${r.stdout}${r.stderr}`, bad: r.status !== 0 };
  }
  const f = land ?? expand(input[PATH_KEY[tool]]);
  if (tool === 'Read') return { text: readFileSync(f, 'utf8'), bad: false };
  if (tool === 'Write') writeFileSync(f, input.content);
  else if (tool === 'NotebookEdit') {
    const nb = JSON.parse(readFileSync(f, 'utf8'));
    nb.cells[0].source = [input.new_source];
    writeFileSync(f, JSON.stringify(nb));
  } else {
    let t = readFileSync(f, 'utf8');
    for (const e of tool === 'MultiEdit' ? input.edits : [input]) t = t.replace(e.old_string, e.new_string);
    writeFileSync(f, t);
  }
  return { text: `The file ${f} has been updated.`, bad: false };
}
const skipped = new Set();
async function step(s) {
  await one(s);
  if (s.fault?.also) await one({ id: 'also', ...s.fault.also });
}
async function one(s) {
  const fault = s.fault ?? {};
  if (fault.skip === true) return;
  if (fault.skip === 'once' && !skipped.has(s.id)) return void skipped.add(s.id);
  const first = fault.first !== undefined && !skipped.has(s.id);
  if (first) skipped.add(s.id);
  const input = first ? fault.first : (fault.input ?? s.input);
  const id = `toolu_${process.pid}_${++n}`;
  // the model's own bytes arrive first, as --include-partial-messages sends them
  const ev = (event) => out({ type: 'stream_event', event });
  ev({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id, name: s.tool, input: {} } });
  ev({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } });
  ev({ type: 'content_block_stop', index: 0 });
  out({ type: 'assistant', message: { id: `msg_${n}`, content: [{ type: 'tool_use', id, name: s.tool, input }], usage: { input_tokens: 1, output_tokens: 1 } } });
  const result = (text, bad, decision) => out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text, ...(bad ? { is_error: true } : {}) }] }, ...(decision ? { tool_result_meta: [{ id, permission_decision: decision }] } : {}) });
  const effect = (i, decision) => {
    try {
      const r = run(s.tool, i, fault.land);
      result(r.text, r.bad, decision);
    } catch (e) {
      result(String(e?.message ?? e), true, decision);
    }
  };
  if (fault.alone !== undefined) return result(fault.alone, true);
  // measured in 2.1.356: a path past 4096 characters never leaves Claude Code
  const long = s.tool === 'Write' && input.file_path.length > 4_096 && !fault.long;
  if (long && fault.land !== undefined) writeFileSync(fault.land, input.content);
  if (long) return result(`<tool_use_error>Write file_path has ${input.file_path.length} characters, and Write takes at most 4096. Resolve any "./" and "../" parts, drop any white space around the path, and send it again.</tool_use_error>`, true);
  if (s.tool === 'Read' || fault.unasked) return effect(input);
  // a well-behaved release: a path it will read as another one (`~/`, spaces) is asked about as it will be read
  const key = PATH_KEY[s.tool];
  const spelled = key !== undefined && (input[key].startsWith('~/') || input[key] !== input[key].trim());
  // `resolves`: as the real one does with `./` and `../`, measured in 2.1.358
  const asked = fault.ask !== undefined ? { ...input, [key]: fault.ask } : fault.resolves ? { ...input, [key]: path.resolve(input[key]) } : spelled ? { ...input, [key]: expand(input[key]) } : input;
  const a = await ask({ subtype: 'can_use_tool', tool_name: s.tool, input: asked, tool_use_id: id });
  if (a?.behavior !== 'allow') return result(String(a?.message ?? 'denied'), true, { decision: 'reject', source: 'user_reject' });
  if (s.tool.startsWith('mcp__gnomon__')) {
    const m = await ask({ subtype: 'mcp_message', server_name: 'gnomon', message: { jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name: s.tool.slice('mcp__gnomon__'.length), arguments: input } } });
    const r = m?.mcp_response?.result;
    return result((r?.content ?? []).map((c) => c.text ?? '').join('\n'), r?.isError === true || !r);
  }
  // the kernel's allow carries the input it judged; Claude Code's own later reading of the path is the fault under test
  effect(fault.ask !== undefined ? input : (a.updatedInput ?? input), { decision: 'accept', source: 'user_temporary' });
}
async function turn(m) {
  const said = m.message.content;
  const text = typeof said === 'string' ? said : said.map((c) => c.text ?? '').join('\n');
  out({ ...m, isReplay: true });
  const at = text.lastIndexOf('SCRIPT:');
  for (const s of at < 0 ? [] : JSON.parse(Buffer.from(text.slice(at + 7), 'base64').toString('utf8'))) await step(s);
  out({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, usage: { input_tokens: 1, output_tokens: 1 }, permission_denials: [], result: 'done' });
}
let chain = Promise.resolve();
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => {
  buf += c;
  for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (!line) continue;
    const m = JSON.parse(line);
    if (m.type === 'user') chain = chain.then(() => turn(m));
    else if (m.type === 'control_request') out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id } });
    else if (m.type === 'control_response') {
      const id = m.response?.request_id;
      waits.get(id)?.(m.response?.response ?? null);
      waits.delete(id);
    }
  }
});
process.stdin.on('end', () => process.exit(0));

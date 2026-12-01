// Probe p-projects-writes (darwin, LIVE Claude Code on haiku, 8 short `claude -p` runs on the operator's subscription).
// T-2026-10-21-013: the session profile carved back writes to the WHOLE `~/.claude/projects` (TD-2026-10-19-814), so any
// session could rewrite a sibling session's transcript. Before narrowing that carve to the session's own paths, record
// EVERY path Claude Code writes under `~/.claude/projects/` across the steps a Gnomon session takes:
//   s1 new session A (--session-id A), a plain turn
//   s2 --resume A, a subagent (Agent tool) turn
//   s3 --resume A, a TodoWrite (gone in 2.1.333) / s3b TaskCreate (its replacement) / s3c a large Bash tool result
//   s4 --resume A, auto-memory (the model is asked to save a memory; Claude Code points it at projects/<enc>/memory/)
//   s5 --resume A, a plain turn (the drain/upgrade resume shape: same uuid)
//   s6 --resume A --fork-session --session-id N --resume-session-at <anchor> (the rewind spawn: the kernel mints N)
// Each step runs under the GENERATED session profile (sessionLaunchPlan over buildSessionPolicy from src, so the profile
// is whatever the tree in hand generates), and the probe diffs the tree under `~/.claude/projects/` before and after it
// (path, kind, size, sha256 of files); every top-level `projects/*` entry is also compared (mtime + kind), so a write in
// a sibling project dir would show.
// Run (founder-run, uses the subscription; never CI):
//   npx tsx packages/gnomon/probes/p-projects-writes/probe.mts            → results/p-projects-writes.darwin.json
//   P_PW_LABEL=v13 npx tsx packages/gnomon/probes/p-projects-writes/probe.mts → results/p-projects-writes-v13.darwin.json
// Env: P_PW_MODEL (default haiku), CLAUDE_BIN (default ~/.local/bin/claude).
// Cleanup: removes its temp repo, ONLY the `projects/<enc>` dirs whose name carries its own temp tag, and the
// `session-env/<uuid>` dirs of its own uuids. Nothing else under ~/.claude is touched.
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSessionPolicy } from '../../src/kernel/manifest/policy.ts';
import { sessionLaunchPlan } from '../../src/kernel/sandbox/session.ts';
import { emptySessionEnvDir, ensureSessionEnvDir, ensureTranscriptDir } from '../../src/kernel/supervisor/supervisor.ts';
import { SESSION_PROFILE_VERSION } from '../../src/platform/darwin/session-sbpl.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const home = os.homedir();
const claudeDir = path.join(home, '.claude');
const projects = path.join(claudeDir, 'projects');
const claudeBin = fs.realpathSync(process.env.CLAUDE_BIN ?? path.join(home, '.local', 'bin', 'claude'));
const MODEL = process.env.P_PW_MODEL ?? 'haiku';
const LABEL = process.env.P_PW_LABEL ? `-${process.env.P_PW_LABEL.replace(/[^A-Za-z0-9]/g, '')}` : '';
const TAG = 'gnomon-ppw-';
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), TAG)));
const work = path.join(root, 'work');
fs.mkdirSync(work);
spawnSync('git', ['init', '-q'], { cwd: work });
fs.writeFileSync(path.join(work, 'README.md'), 'p-projects-writes\n');
const encOf = (p: string): string => p.replace(/[^A-Za-z0-9]/g, '-');
const red = (s: string): string => s.replaceAll(root, '<tmp>').replaceAll(home, '~');
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex').slice(0, 16);

type Entry = { kind: 'file' | 'dir' | 'link' | 'other'; size: number; sha?: string; mtimeMs: number };
/** the tree under `projects/<d>` for every top-level d carrying our tag; plus mtime/kind of every other top-level entry */
function snapshot(): { own: Map<string, Entry>; top: Map<string, Entry> } {
  const own = new Map<string, Entry>();
  const top = new Map<string, Entry>();
  const kindOf = (st: fs.Stats): Entry['kind'] => (st.isSymbolicLink() ? 'link' : st.isDirectory() ? 'dir' : st.isFile() ? 'file' : 'other');
  const walk = (abs: string, rel: string, depth: number): void => {
    const st = fs.lstatSync(abs);
    const e: Entry = { kind: kindOf(st), size: st.size, mtimeMs: st.mtimeMs };
    if (e.kind === 'file') e.sha = sha(fs.readFileSync(abs));
    if (e.kind === 'dir') e.size = 0;
    own.set(rel, e);
    if (e.kind === 'dir' && depth < 12) for (const n of fs.readdirSync(abs)) walk(path.join(abs, n), `${rel}/${n}`, depth + 1);
  };
  for (const n of fs.readdirSync(projects)) {
    const abs = path.join(projects, n);
    const st = fs.lstatSync(abs);
    if (n.includes(encOf(TAG))) walk(abs, n, 0);
    else top.set(n, { kind: kindOf(st), size: 0, mtimeMs: st.mtimeMs });
  }
  return { own, top };
}
/** what changed: created / modified / removed paths, with uuids replaced by their step names */
function diff(a: ReturnType<typeof snapshot>, b: ReturnType<typeof snapshot>, names: Map<string, string>): Record<string, unknown> {
  const nm = (p: string): string => {
    let s = p;
    for (const [u, n] of names) s = s.replaceAll(u, `<${n}>`);
    return s.replace(/^[^/]*gnomon-ppw-[^/]*/, '<enc>').replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<uuid?>');
  };
  const created: string[] = [];
  const modified: string[] = [];
  const removed: string[] = [];
  for (const [p, e] of b.own) {
    const o = a.own.get(p);
    if (!o) created.push(`${nm(p)}${e.kind === 'dir' ? '/' : e.kind === 'link' ? ' (link)' : ''}`);
    else if (e.kind === 'file' && (o.sha !== e.sha || o.size !== e.size)) modified.push(`${nm(p)} (${o.size}→${e.size}${e.size >= o.size ? ', grew' : ', SHRANK'})`);
  }
  for (const p of a.own.keys()) if (!b.own.has(p)) removed.push(nm(p));
  const otherTop = [...b.top].filter(([n, e]) => !a.top.has(n) || a.top.get(n)!.mtimeMs !== e.mtimeMs).map(([n]) => `projects/${n.length > 60 ? `${n.slice(0, 57)}...` : n}`);
  return { created: created.sort(), modified: modified.sort(), removed: removed.sort(), otherProjectsTopLevelChanged: otherTop };
}

const ENV = { HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TMPDIR: os.tmpdir(), USER: os.userInfo().username, LANG: 'en_US.UTF-8', SHELL: '/bin/bash' };
const mcp = path.join(root, 'mcp.json');
fs.writeFileSync(mcp, JSON.stringify({ mcpServers: {} }));
const names = new Map<string, string>();

// the v13 supervisor pre-step (T-2026-10-21-013): absent on a tree before the fix, where the policy ignores the scope too
const scopeMod = (await import('../../src/kernel/supervisor/transcript-dir.ts').catch(() => null)) as { ensureTranscriptScope?: (d: string, u: string, c: readonly string[]) => string | null } | null;

function step(label: string, uuid: string, prompt: string, extra: string[], tools: string[], policyUuid = uuid): Record<string, unknown> {
  ensureTranscriptDir(claudeDir);
  const prep = ensureSessionEnvDir(claudeDir, policyUuid);
  const scopePrep = scopeMod?.ensureTranscriptScope ? scopeMod.ensureTranscriptScope(claudeDir, policyUuid, [work]) : 'no ensureTranscriptScope in this tree';
  // the supervisor's input shape: the carve is scoped to THIS spawn's uuid (the fork's N) and the cwd Claude Code encodes
  const policy = buildSessionPolicy({ home: path.join(root, 'gnomon-home'), cwd: work, userClaudeDir: claudeDir, userHome: home, managedSettingsPaths: [], linkedFolders: [], endpointPort: null, claudeTranscripts: true, claudeSessionEnv: policyUuid, claudeTranscriptScope: { uuid: policyUuid, cwds: [work] }, tmpdir: os.tmpdir() } as never);
  const argv = ['-p', prompt, ...extra, '--model', MODEL, '--setting-sources', 'project', '--strict-mcp-config', '--mcp-config', mcp, '--allowedTools', tools.join(','), '--output-format', 'json', '--max-turns', '8'];
  const plan = sessionLaunchPlan({ policy, binaryReal: claudeBin, argv, extras: { uid: process.getuid!(), tmpdir: os.tmpdir(), home, roots: [work] } } as never, 'darwin');
  const before = snapshot();
  const t0 = Date.now();
  const r = spawnSync(plan.command, plan.args, { cwd: work, encoding: 'utf8', env: ENV, timeout: 240_000 });
  const after = snapshot();
  let result: Record<string, unknown> | null = null;
  try {
    result = JSON.parse(r.stdout) as Record<string, unknown>;
  } catch {
    result = null;
  }
  return {
    label,
    ms: Date.now() - t0,
    exit: r.status,
    signal: r.signal,
    prep,
    scopePrep,
    allowWrite: policy.allowWrite.map((a: { path: string; match: string }) => `${a.match}:${red(a.path)}`),
    refused: (policy as { allowWriteRefused?: string }).allowWriteRefused ?? null,
    sessionId: result?.session_id ?? null,
    isError: result?.is_error ?? null,
    reply: red(String(result?.result ?? '')).slice(0, 240),
    eperm: /EPERM|Operation not permitted|permission denied/i.test(`${r.stderr}${r.stdout}`),
    stderrTail: red(r.stderr.slice(-500)),
    writes: diff(before, after, names),
  };
}

const A = randomUUID();
const N = randomUUID();
names.set(A, 'A');
names.set(N, 'N');
const runs: Record<string, unknown>[] = [];
let anchor: string | null = null;
try {
  runs.push(step('s1 new session A: plain turn', A, 'Reply with exactly: OK', ['--session-id', A], ['Read']));
  runs.push(step('s2 --resume A: subagent turn', A, 'Use the Agent tool (subagent_type general-purpose) once with the prompt "Reply with exactly: SUB-OK". Then reply with exactly what it returned.', ['--resume', A], ['Agent', 'Task']));
  runs.push(step('s3 --resume A: TodoWrite', A, 'Call the TodoWrite tool once to create a todo list with two items, "alpha" and "beta". Then reply OK.', ['--resume', A], ['TodoWrite']));
  // 2.1.333 has no TodoWrite (the reply in s3 says so): its replacement is the Task* tools
  runs.push(step('s3b --resume A: TaskCreate (TodoWrite\'s replacement in 2.1.333)', A, 'Load and call the TaskCreate tool once to create a task named "alpha". Then reply OK.', ['--resume', A], ['TaskCreate', 'TaskUpdate', 'TaskList', 'ToolSearch']));
  // a large tool result: Claude Code persists it beside the transcript (`<uuid>/tool-results/`, seen in real dirs)
  runs.push(step('s3c --resume A: a large Bash tool result', A, 'Run exactly this Bash command once: seq 1 120000   Then reply with only the last line of its output.', ['--resume', A], ['Bash']));
  runs.push(step('s4 --resume A: auto-memory', A, 'Save a memory in your auto-memory directory: the user\'s favourite colour is teal. Use your Write tool on the memory file your instructions name. Then reply OK.', ['--resume', A], ['Write', 'Edit', 'Read']));
  runs.push(step('s5 --resume A: plain turn (drain/upgrade resume shape)', A, 'Reply with exactly: OK2', ['--resume', A], ['Read']));
  // the anchor: the last assistant line of A's main chain
  const enc = fs.readdirSync(projects).find((n) => n.includes(encOf(TAG)) && fs.existsSync(path.join(projects, n, `${A}.jsonl`)));
  if (enc) {
    const rows = fs.readFileSync(path.join(projects, enc, `${A}.jsonl`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { type?: string; uuid?: string; isSidechain?: boolean });
    anchor = [...rows].reverse().find((o) => o.type === 'assistant' && !o.isSidechain && o.uuid)?.uuid ?? null;
  }
  const aBefore = enc ? sha(fs.readFileSync(path.join(projects, enc, `${A}.jsonl`))) : null;
  if (anchor) runs.push({ ...step('s6 --resume A --fork-session --session-id N --resume-session-at <anchor>', A, 'Reply with exactly: FORK-OK', ['--resume', A, '--fork-session', '--session-id', N, '--resume-session-at', anchor], ['Read'], N), aUnchanged: enc ? sha(fs.readFileSync(path.join(projects, enc, `${A}.jsonl`))) === aBefore : null });
  else runs.push({ label: 's6 fork', skipped: 'no assistant anchor in A.jsonl' });
  const encDirs = fs.readdirSync(projects).filter((n) => n.includes(encOf(TAG)));
  const out = {
    probe: `p-projects-writes${LABEL}`,
    os: 'darwin',
    claudeCodeVersion: spawnSync(claudeBin, ['--version'], { encoding: 'utf8' }).stdout.trim(),
    sessionProfileVersion: SESSION_PROFILE_VERSION,
    model: MODEL,
    at: new Date().toISOString(),
    cwdEncoding: { cwd: red(work), expectedEnc: red(encOf(work)), encDirsSeen: encDirs.map((n) => (n === encOf(work) ? '<expectedEnc>' : red(n))) },
    notes: [
      'otherProjectsTopLevelChanged lists projects/* entries whose mtime moved during a step; on the founder machine other (unsandboxed) Claude Code sessions run at the same time, so an entry there is concurrent activity unless a run shows it repeatably.',
      '2.1.333 has no TodoWrite (s3); its replacement TaskCreate (s3b) writes ~/.claude/tasks/<id>, OUTSIDE projects, which the session profile write-denies: it fails there with ENOENT on lstat (a separate gap, not this carve).',
      'Claude Code mkdirs projects/<enc>/ and projects/<enc>/memory/ at session start (s1), appends <uuid>.jsonl (never rewrites or renames it), puts subagent transcripts in <uuid>/subagents/ and large tool results in <uuid>/tool-results/, and writes auto-memory in projects/<enc>/memory/ (shared by every session of that cwd). A fork writes only <N>.jsonl and leaves the old transcript byte-identical.',
    ],
    runs,
  };
  const dest = path.join(here, '..', 'results', `p-projects-writes${LABEL}.darwin.json`);
  fs.writeFileSync(dest, `${JSON.stringify(out, null, 2)}\n`);
  process.stdout.write(`${dest}\n`);
} finally {
  for (const n of fs.readdirSync(projects)) if (n.includes(encOf(TAG))) fs.rmSync(path.join(projects, n), { recursive: true, force: true });
  for (const u of [A, N]) {
    emptySessionEnvDir(claudeDir, u);
    try {
      fs.rmdirSync(path.join(claudeDir, 'session-env', u));
    } catch {
      /* absent or not empty: left */
    }
  }
  fs.rmSync(root, { recursive: true, force: true });
}

// Probe p-tasks-writes (darwin, LIVE Claude Code on haiku, 4 short `claude -p` runs on the operator's subscription).
// p-projects-writes (41da49a2) found Claude Code 2.1.333 has no TodoWrite: TaskCreate / TaskUpdate / TaskList replace
// it and keep their state under `~/.claude/tasks/`, outside every session carve, so they failed in a Gnomon session
// (ENOENT on lstat `tasks/<id>/.lock`). This records exactly what they write and read there:
//   s0 new session Z, TaskCreate, the profile WITHOUT the v14 tasks carve (the gap, as before)
//   s1 new session A, TaskCreate "alpha" under the v14 profile (the supervisor's claudeTasksInput pre-step)
//   s2 --resume A, TaskUpdate task 1 to in_progress, then TaskList (is A's list read back on a resume?)
//   s3 --resume A --fork-session --session-id N (the rewind spawn's shape), TaskList (does a fork see A's list?)
// Each step diffs the trees under `tasks/<own uuid>` (path, kind, size, sha256) and every other top-level `tasks/*`
// entry's mtime, so a write in a sibling session's list would show.
// Run (founder-run, uses the subscription; never CI):
//   npx tsx packages/gnomon/probes/p-tasks-writes/probe.mts → results/p-tasks-writes.darwin.json
// Env: P_PT_MODEL (default haiku), CLAUDE_BIN (default ~/.local/bin/claude).
// Cleanup: removes its temp repo, and ONLY its own uuids' `tasks/<uuid>`, `session-env/<uuid>` and the
// `projects/<enc>` dirs carrying its temp tag. Nothing else under ~/.claude is touched.
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSessionPolicy } from '../../src/kernel/manifest/policy.ts';
import { sessionLaunchPlan } from '../../src/kernel/sandbox/session.ts';
import { emptySessionEnvDir, ensureSessionEnvDir, ensureTranscriptDir } from '../../src/kernel/supervisor/supervisor.ts';
import { claudeTasksInput, ensureTranscriptScope } from '../../src/kernel/supervisor/transcript-dir.ts';
import { SESSION_PROFILE_VERSION } from '../../src/platform/darwin/session-sbpl.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const home = os.homedir();
const claudeDir = path.join(home, '.claude');
const tasks = path.join(claudeDir, 'tasks');
const projects = path.join(claudeDir, 'projects');
const claudeBin = fs.realpathSync(process.env.CLAUDE_BIN ?? path.join(home, '.local', 'bin', 'claude'));
const MODEL = process.env.P_PT_MODEL ?? 'haiku';
const TAG = 'gnomon-ppt-';
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), TAG)));
const work = path.join(root, 'work');
fs.mkdirSync(work);
spawnSync('git', ['init', '-q'], { cwd: work });
fs.writeFileSync(path.join(work, 'README.md'), 'p-tasks-writes\n');
const encOf = (p: string): string => p.replace(/[^A-Za-z0-9]/g, '-');
const red = (s: string): string => s.replaceAll(root, '<tmp>').replaceAll(home, '~');
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex').slice(0, 16);
const Z = randomUUID();
const A = randomUUID();
const N = randomUUID();
const names = new Map([[Z, 'Z'], [A, 'A'], [N, 'N']]);
const nm = (s: string): string => {
  let o = s;
  for (const [u, n] of names) o = o.replaceAll(u, `<${n}>`);
  return o;
};

type Entry = { kind: string; size: number; sha?: string; mode?: string; mtimeMs: number };
function snapshot(): { own: Map<string, Entry>; top: Map<string, number> } {
  const own = new Map<string, Entry>();
  const top = new Map<string, number>();
  const walk = (abs: string, rel: string): void => {
    const st = fs.lstatSync(abs);
    const kind = st.isSymbolicLink() ? 'link' : st.isDirectory() ? 'dir' : st.isFile() ? 'file' : 'other';
    own.set(rel, { kind, size: kind === 'dir' ? 0 : st.size, mode: (st.mode & 0o777).toString(8), mtimeMs: st.mtimeMs, ...(kind === 'file' ? { sha: sha(fs.readFileSync(abs)) } : {}) });
    if (kind === 'dir') for (const n of fs.readdirSync(abs)) walk(path.join(abs, n), `${rel}/${n}`);
  };
  if (fs.existsSync(tasks)) {
    for (const n of fs.readdirSync(tasks)) {
      if (names.has(n)) walk(path.join(tasks, n), n);
      else top.set(n, fs.lstatSync(path.join(tasks, n)).mtimeMs);
    }
  }
  return { own, top };
}
function diff(a: ReturnType<typeof snapshot>, b: ReturnType<typeof snapshot>): Record<string, unknown> {
  const created: string[] = [];
  const modified: string[] = [];
  for (const [p, e] of b.own) {
    const o = a.own.get(p);
    if (!o) created.push(`tasks/${nm(p)}${e.kind === 'dir' ? '/' : ''} (${e.kind} ${e.mode})`);
    else if (e.kind === 'file' && (o.sha !== e.sha || o.size !== e.size)) modified.push(`tasks/${nm(p)} (${o.size}→${e.size})`);
  }
  const removed = [...a.own.keys()].filter((p) => !b.own.has(p)).map((p) => `tasks/${nm(p)}`);
  const otherTop = [...b.top].filter(([n, m]) => a.top.get(n) !== m).map(([n]) => `tasks/${n}`);
  return { created: created.sort(), modified: modified.sort(), removed: removed.sort(), otherTasksTopLevelChanged: otherTop };
}

const ENV = { HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TMPDIR: os.tmpdir(), USER: os.userInfo().username, LANG: 'en_US.UTF-8', SHELL: '/bin/bash' };
const mcp = path.join(root, 'mcp.json');
fs.writeFileSync(mcp, JSON.stringify({ mcpServers: {} }));
const TOOLS = ['TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet', 'ToolSearch'];

function step(label: string, uuid: string, prompt: string, extra: string[], carve: boolean): Record<string, unknown> {
  ensureTranscriptDir(claudeDir);
  ensureSessionEnvDir(claudeDir, uuid);
  ensureTranscriptScope(claudeDir, uuid, [work]);
  const withheld: string[] = [];
  const tasksIn = carve ? claudeTasksInput('darwin', claudeDir, uuid, (r) => withheld.push(r)) : {};
  const policy = buildSessionPolicy({ home: path.join(root, 'gnomon-home'), cwd: work, userClaudeDir: claudeDir, userHome: home, managedSettingsPaths: [], linkedFolders: [], endpointPort: null, claudeTranscripts: true, claudeSessionEnv: uuid, claudeTranscriptScope: { uuid, cwds: [work] }, ...tasksIn, tmpdir: os.tmpdir() } as never);
  const argv = ['-p', prompt, ...extra, '--model', MODEL, '--setting-sources', 'project', '--strict-mcp-config', '--mcp-config', mcp, '--allowedTools', TOOLS.join(','), '--output-format', 'json', '--max-turns', '8'];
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
    tasksCarve: policy.allowWrite.filter((a: { class: string }) => a.class === 'tasks').map((a: { path: string; match: string }) => `${a.match}:${nm(red(a.path))}`),
    tasksRefused: (policy as { tasksRefused?: string }).tasksRefused ?? withheld[0] ?? null,
    sessionId: result?.session_id ? nm(String(result.session_id)) : null,
    reply: nm(red(String(result?.result ?? ''))).slice(0, 300),
    stderrTail: red(r.stderr.slice(-300)),
    writes: diff(before, after),
    files: Object.fromEntries([...after.own].filter(([, e]) => e.kind === 'file').map(([p]) => [`tasks/${nm(p)}`, nm(fs.readFileSync(path.join(tasks, p), 'utf8')).slice(0, 400)])),
  };
}

const runs: Record<string, unknown>[] = [];
try {
  runs.push(step('s0 new session Z: TaskCreate WITHOUT the tasks carve (v13 shape)', Z, 'Load the TaskCreate tool with ToolSearch, then call TaskCreate once to create a task with subject "alpha". Reply with the exact error text if it fails, else OK.', ['--session-id', Z], false));
  runs.push(step('s1 new session A: TaskCreate (v14)', A, 'Load the TaskCreate tool with ToolSearch, then call TaskCreate once to create a task with subject "alpha" and description "probe". Reply with the exact error text if it fails, else OK.', ['--session-id', A], true));
  runs.push(step('s2 --resume A: TaskUpdate + TaskList (v14)', A, 'Load TaskUpdate and TaskList with ToolSearch. Call TaskUpdate to set task 1 to status in_progress, then call TaskList. Reply with the TaskList output verbatim.', ['--resume', A], true));
  runs.push(step('s3 --resume A --fork-session --session-id N: TaskList (v14)', N, 'Load TaskList with ToolSearch and call it once. Reply with its output verbatim (or "EMPTY" if there are no tasks).', ['--resume', A, '--fork-session', '--session-id', N], true));
  const out = {
    probe: 'p-tasks-writes',
    os: 'darwin',
    claudeCodeVersion: spawnSync(claudeBin, ['--version'], { encoding: 'utf8' }).stdout.trim(),
    sessionProfileVersion: SESSION_PROFILE_VERSION,
    model: MODEL,
    at: new Date().toISOString(),
    env: 'CLAUDE_CODE_TASK_LIST_ID unset (the session env allowlist never passes it)',
    notes: ["The task list is per session id: tasks/<session-id>/ holds .lock (empty, the lock file) and <n>.json per task (TaskCreate creates, TaskUpdate rewrites in place, TaskList reads). Nothing else under tasks/ is written or read; no shared file.", "Without the carve (s0) TaskCreate fails with ENOENT on lstat tasks/<id>/.lock and writes nothing.", "A fork (--fork-session --session-id N) gets its own empty list at tasks/<N>/: it neither reads nor copies A's list (Claude Code's own behaviour, sandbox or not).", ".highwatermark (seen in real dirs) was not written by create/update/list here; it lives in the same per-session dir."],
    runs,
  };
  const dest = path.join(here, '..', 'results', 'p-tasks-writes.darwin.json');
  fs.writeFileSync(dest, `${JSON.stringify(out, null, 2)}\n`);
  process.stdout.write(`${dest}\n`);
} finally {
  for (const u of [Z, A, N]) {
    fs.rmSync(path.join(tasks, u), { recursive: true, force: true });
    emptySessionEnvDir(claudeDir, u);
    try {
      fs.rmdirSync(path.join(claudeDir, 'session-env', u));
    } catch {
      /* absent or not empty: left */
    }
  }
  if (fs.existsSync(projects)) for (const n of fs.readdirSync(projects)) if (n.includes(encOf(TAG))) fs.rmSync(path.join(projects, n), { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
}

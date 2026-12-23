/**
 * @symbol #reset-checkpoint
 * @symbol #session-reset
 *
 * Restart from a checkpoint, wired (8.2.4 taint arc §4, chunk C6). checkpoint.ts holds the pure builders; this module
 * holds the parts that read the world and the request:
 *
 *   - CHECKPOINT_TOOL / CHECKPOINT_TOOL_SPEC: the one-shot kernel verb `gnomon_checkpoint` (kernel-mcp). The supervisor
 *     serves it only in the reset:checkpoint state, once (^checkpoint-verb).
 *   - foldResetLog(): EVERYTHING the reset needs, folded from the log for one hsid, so an ENDED session resets exactly
 *     like a live one (TD-2026-12-01-894): session.open (cwd, worktree, uuid, owner, model), session.sandbox{headAt},
 *     turn.sent + turn.event replay lines (the human's text, verified by hash), session.inject{origin:'kernel'}
 *     (templated turns), TodoWrite inputs on assistant lines, file.written / paradigm.written (tainted ⇒ "after"),
 *     session.intake / session.tainted (the first intake), session.exited and session.reset.
 *   - gitFacts(): `git diff --numstat` and the patch against the spawn HEAD, plus untracked paths, under the hardened
 *     git flags (no hooks, no fsmonitor, no external diff, no textconv: the repo config is the session's to write).
 *   - checkpointReview(): the review model the GUI renders (Luna §6) and the seed it previews.
 *   - sessionResetRequest(): request.session.reset{hsid, via:'checkpoint', notes?, include?, shownHash?} (^session-reset-gate).
 *     Without shownHash it is a PREVIEW (no row, no card): the review model for these notes. With shownHash the kernel
 *     composes the seed itself, refuses when sha256(seed) ≠ shownHash, writes the request row, takes the human's one
 *     press on the session-reset card bound to seedHash (in place, at the cached unlock: Luna A4), writes
 *     checkpoint.reviewed, spawns the new session with the seed as its first human turn, stops the old one and writes
 *     session.reset.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { CHECKPOINT_NOTE_CAPS, CHECKPOINT_SECTIONS, HSID_PATTERN, validateKindPayload } from '@a-company/gnomon-contracts';
import { RpcRefusal } from '../socket/rpc.js';
import type { DecideContext } from '../broker/broker.js';
import { HARDENED_GIT_FLAGS } from '../git/scratch.js';
import { attrNeutral } from './git-sweep.js';
import { execTool, gitPath, localGitEnv, type Exec } from '../git/verb-exec.js';
import { buildCheckpointFacts, composeSeed, notesEdited, reviewNotes, validateCheckpointNotes, CHECKPOINT_WAIT_MS, type CheckpointFacts, type CheckpointNotes, type CheckpointSection, type DiffStatInput, type HumanTurnInput, type FileWrittenInput, type SteeringInput, type TodoInput } from './checkpoint.js';
import { paradigmFamily, paradigmSteers, steeringPath } from './intake-sources.js';
import { seedHashWithTicks } from './file-review.js';

/** The one-shot kernel verb (kernel-mcp, server `gnomon`). */
export const CHECKPOINT_TOOL = 'gnomon_checkpoint';

/** tools/list entry: the five capped note fields (§4a). */
export const CHECKPOINT_TOOL_SPEC = Object.freeze({
  name: CHECKPOINT_TOOL,
  description: 'Gnomon only: write this session\'s checkpoint notes when Gnomon asks for them. Call it once. Any other time it is refused.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: Object.fromEntries(Object.entries(CHECKPOINT_NOTE_CAPS).map(([k, cap]) => [k, { type: 'string', maxLength: cap }])),
  },
});

/** The answers gnomon_checkpoint gives (fixed kernel text). */
export const CHECKPOINT_SAVED_LINE = 'Checkpoint notes saved. Stop here: the human reads and edits them before a new session starts.';
export const CHECKPOINT_BAD_LINE = 'Gnomon could not use these notes. Stop here: the human writes the notes.';
export const CHECKPOINT_NOT_ASKED_LINE = 'Denied: Gnomon has not asked this session for a checkpoint.';

/** Per-file diff text carried in the review model (the new session gets paths and stats only). */
export const REVIEW_DIFF_FILE_CAP = 64 * 1024;
export const REVIEW_DIFF_TOTAL_CAP = 2 * 1024 * 1024;
/** A transcript file read for long human turns is read only up to this size. */
export const TRANSCRIPT_READ_CAP = 32 * 1024 * 1024;

const sha = (s: string): string => `sha256:${createHash('sha256').update(s, 'utf8').digest('hex')}`;
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

// ── the draft store ─────────────────────────────────────────────────────────────────────────────────────────────────

/** ~/.gnomon/sessions/<hsid short>/checkpoint.draft.json (the Gnomon home: unreadable by sessions). */
export function draftPath(sessionDir: string): string {
  return path.join(sessionDir, 'checkpoint.draft.json');
}

/** Store the validated notes; returns the row facts (hash of the exact bytes written, and their size). */
export function writeDraft(sessionDir: string, notes: CheckpointNotes): { hash: string; bytes: number } {
  fs.mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
  const text = `${JSON.stringify({ notes }, null, 2)}\n`;
  fs.writeFileSync(draftPath(sessionDir), text, { mode: 0o600 });
  return { hash: sha(text), bytes: Buffer.byteLength(text, 'utf8') };
}

/** Read the stored draft back (re-validated); null when absent or unusable. */
export function readDraft(sessionDir: string): CheckpointNotes | null {
  try {
    const v: unknown = JSON.parse(fs.readFileSync(draftPath(sessionDir), 'utf8'));
    if (!isObj(v)) return null;
    const r = validateCheckpointNotes(v.notes);
    return r.ok ? r.notes : null;
  } catch {
    return null;
  }
}

// ── the log fold ────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ResetLogRow {
  kind: string;
  at: string;
  payload: unknown;
  /** the row's principal: only the kernel's rows count (rows a client forged are skipped) */
  principal?: string;
  /** the row's session id (approval.decide names its session only here; #session-rewind counts cards by it) */
  session?: string;
  /** the row's log sequence number: what orders two rows of one millisecond (absent: their times decide) */
  seq?: number;
}

/** The log kinds foldResetLog reads. */
export const RESET_FOLD_KINDS: readonly string[] = Object.freeze([
  'session.open', 'session.sandbox', 'session.exited', 'session.reset', 'session.inject', 'turn.sent', 'turn.event',
  'file.written', 'paradigm.written', 'session.intake', 'session.tainted', 'rewind.anchor',
]);

export interface WrittenRow {
  path: string;
  tool: string;
  at: string;
  steers: boolean;
}

export interface SteerRow {
  kind: 'file' | 'paradigm';
  ref: string;
  at: string;
}

export interface ResetFold {
  hsid: string;
  open: { cwd: string; worktree: string | null; uuid: string | null; owner: string | null; model: string | null; at: string } | null;
  headAt: string | null;
  anchorHead: string | null;
  humanTurns: HumanTurnInput[];
  /** turn.sent rows whose text the log does not carry (a long line): looked up in the transcript by contentHash */
  missingText: number;
  fileWrittenRows: FileWrittenInput[];
  firstIntakeAt: string | null;
  firstIntakeSeq?: number;
  tainted: boolean;
  todos: TodoInput[];
  paradigmTaskIds: string[];
  steeringWrites: SteeringInput[];
  /** the ledger's lists: files and Paradigm ids written AFTER outside text, and the steering ones among them */
  written: WrittenRow[];
  steers: SteerRow[];
  ended: boolean;
  /** this session was already replaced by a reset (session.reset{fromHsid}) */
  resetTo: string | null;
}

/** The text of a replayed human message line (Claude Code's isReplay echo): its string content or first text block. */
export function replayText(line: string): string | null {
  let o: unknown;
  try {
    o = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isObj(o) || o.type !== 'user' || o.isReplay !== true) return null;
  if (o.parent_tool_use_id !== undefined && o.parent_tool_use_id !== null) return null;
  const m = isObj(o.message) ? o.message : {};
  const c = m.content;
  if (typeof c === 'string') return c;
  if (!Array.isArray(c) || c.some((b) => isObj(b) && b.type === 'tool_result')) return null;
  const t = c.find((b) => isObj(b) && b.type === 'text' && typeof b.text === 'string') as { text: string } | undefined;
  return t ? t.text : null;
}

/** The latest TodoWrite input on an assistant line (main thread only), or null. */
export function todoWriteOf(line: string): Array<{ content: string; status: string }> | null {
  let o: unknown;
  try {
    o = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isObj(o) || o.type !== 'assistant' || (o.parent_tool_use_id !== undefined && o.parent_tool_use_id !== null)) return null;
  const m = isObj(o.message) ? o.message : {};
  const content = Array.isArray(m.content) ? m.content : [];
  let out: Array<{ content: string; status: string }> | null = null;
  for (const b of content) {
    if (!isObj(b) || b.type !== 'tool_use' || b.name !== 'TodoWrite' || !isObj(b.input)) continue;
    const list = todosOfInput(b.input);
    if (list) out = list;
  }
  return out;
}

/** A TodoWrite tool_use input → its items (content + status), or null when it is not a todo list. */
export function todosOfInput(input: unknown): Array<{ content: string; status: string }> | null {
  if (!isObj(input) || !Array.isArray(input.todos)) return null;
  return input.todos.filter((t): t is Record<string, unknown> => isObj(t) && typeof t.content === 'string').map((t) => ({ content: t.content as string, status: typeof t.status === 'string' ? t.status : 'pending' }));
}

/** One Claude Code task (TaskCreate / TaskUpdate, 2.1.333): its id (Claude numbers them 1, 2, … in creation order). */
export interface TaskItem { id: string; content: string; status: string }

/**
 * Claude Code 2.1.333 has no TodoWrite: TaskCreate{subject, description?} adds a pending task (the next number) and
 * TaskUpdate{taskId, status?, subject?} changes one (`deleted` removes it). The list that results, or null when the
 * input names nothing usable. Pure.
 */
export function tasksOfToolUse(prev: readonly TaskItem[], name: string, input: unknown): TaskItem[] | null {
  if (!isObj(input)) return null;
  if (name === 'TaskCreate') {
    const subject = typeof input.subject === 'string' && input.subject ? input.subject : typeof input.description === 'string' && input.description ? input.description : null;
    if (subject === null) return null;
    const id = String(prev.reduce((n, t) => Math.max(n, Number(t.id) || 0), 0) + 1);
    return [...prev, { id, content: subject, status: 'pending' }];
  }
  if (name === 'TaskUpdate') {
    const id = typeof input.taskId === 'string' ? input.taskId : typeof input.taskId === 'number' ? String(input.taskId) : null;
    if (id === null || !prev.some((t) => t.id === id)) return null;
    if (input.status === 'deleted') return prev.filter((t) => t.id !== id);
    return prev.map((t) => (t.id === id ? { ...t, ...(typeof input.status === 'string' ? { status: input.status } : {}), ...(typeof input.subject === 'string' && input.subject ? { content: input.subject } : {}) } : t));
  }
  return null;
}

/** Carry each item's change (its time and `order`): unchanged (same content and status) keeps the earlier one, else this one. */
export function nextTodos(prev: readonly TodoInput[], list: ReadonlyArray<{ content: string; status: string }>, at: string, order: Pick<TodoInput, 'changedSeq' | 'changedAfter'> = {}): TodoInput[] {
  const was = new Map(prev.map((t) => [`${t.content}\u0000${t.status}`, t]));
  return list.map((t) => {
    const k = `${t.content}\u0000${t.status}`;
    return was.get(k) ?? { content: t.content, status: t.status, changedAt: at, ...order };
  });
}

const PARADIGM_TASK_ID = /^T-[0-9A-Za-z-]{1,64}$/;

/** Fold the rows of one hsid (rows of other sessions are skipped). Pure. */
export function foldResetLog(rows: Iterable<ResetLogRow>, hsid: string, o: { kernelPrincipal?: string } = {}): ResetFold {
  const f: ResetFold = { hsid, open: null, headAt: null, anchorHead: null, humanTurns: [], missingText: 0, fileWrittenRows: [], firstIntakeAt: null, tainted: false, todos: [], paradigmTaskIds: [], steeringWrites: [], written: [], steers: [], ended: false, resetTo: null };
  const templated = new Set<string>();
  const replays: string[] = [];
  const sent: Array<{ turn?: string; at: string; contentHash: string; origin?: string }> = [];
  const earliest = (a: string | null, b: string): string => (a === null || Date.parse(b) < Date.parse(a) ? b : a);
  /** the log has rows in sequence order: the first intake's first row is the first one seen */
  const firstSeq = (r: ResetLogRow): void => {
    if (r.seq !== undefined && f.firstIntakeSeq === undefined) f.firstIntakeSeq = r.seq;
  };
  for (const r of rows) {
    const seq = r.seq !== undefined ? { seq: r.seq } : {};
    if (o.kernelPrincipal !== undefined && r.principal !== undefined && r.principal !== o.kernelPrincipal) continue;
    const p = r.payload;
    if (!isObj(p)) continue;
    if (r.kind === 'session.reset') {
      if (p.fromHsid === hsid && typeof p.toHsid === 'string') f.resetTo = p.toHsid;
      continue;
    }
    if (p.hsid !== hsid) continue;
    const mark = { ...seq, ...(p.tainted === true ? { tainted: true } : {}) };
    switch (r.kind) {
      case 'session.open':
        if (f.open === null && typeof p.cwd === 'string') f.open = { cwd: p.cwd, worktree: typeof p.worktree === 'string' ? p.worktree : null, uuid: typeof p.uuid === 'string' ? p.uuid : null, owner: typeof p.by === 'string' ? p.by : null, model: typeof p.model === 'string' ? p.model : null, at: r.at };
        break;
      case 'session.sandbox':
        if (f.headAt === null && typeof p.headAt === 'string' && /^[0-9a-f]{40}$/.test(p.headAt)) f.headAt = p.headAt;
        break;
      case 'rewind.anchor':
        if (f.anchorHead === null && typeof p.head === 'string' && /^[0-9a-f]{40}$/.test(p.head)) f.anchorHead = p.head;
        break;
      case 'session.exited':
        f.ended = true;
        break;
      case 'session.inject':
        if (p.origin === 'kernel' && typeof p.hash === 'string') templated.add(p.hash);
        break;
      case 'turn.sent':
        if (typeof p.contentHash === 'string') sent.push({ ...(typeof p.turn === 'string' ? { turn: p.turn } : {}), at: r.at, contentHash: p.contentHash, ...(typeof p.origin === 'string' ? { origin: p.origin } : {}) });
        break;
      case 'turn.event':
        if (typeof p.line === 'string') {
          const t = replayText(p.line);
          if (t !== null) replays.push(t);
          const todos = todoWriteOf(p.line);
          if (todos) f.todos = nextTodos(f.todos, todos, r.at, r.seq !== undefined ? { changedSeq: r.seq } : {});
        }
        break;
      case 'file.written':
        if (typeof p.path === 'string') {
          f.fileWrittenRows.push({ path: p.path, at: r.at, ...mark });
          const steers = steeringPath(p.path);
          if (steers) f.steeringWrites.push({ kind: 'file', ref: p.path, at: r.at, ...mark });
          if (p.tainted === true) {
            f.written.push({ path: p.path, tool: typeof p.tool === 'string' ? p.tool : '', at: r.at, steers });
            if (steers) f.steers.push({ kind: 'file', ref: p.path, at: r.at });
          }
        }
        break;
      case 'paradigm.written':
        if (typeof p.op === 'string') {
          const id = typeof p.id === 'string' ? p.id : null;
          if (id !== null && PARADIGM_TASK_ID.test(id) && /task/.test(p.op)) f.paradigmTaskIds.push(id);
          const steers = paradigmSteers(p.op);
          if (steers) f.steeringWrites.push({ kind: paradigmFamily(p.op), ref: id ?? p.op, at: r.at, ...mark });
          if (p.tainted === true && steers) f.steers.push({ kind: 'paradigm', ref: id ?? p.op, at: r.at });
        }
        break;
      case 'session.intake':
        f.tainted = true;
        firstSeq(r);
        f.firstIntakeAt = earliest(f.firstIntakeAt, typeof p.at === 'string' ? p.at : r.at);
        break;
      case 'session.tainted':
        f.tainted = true;
        firstSeq(r);
        f.firstIntakeAt = earliest(f.firstIntakeAt, r.at);
        break;
      default:
        break;
    }
  }
  // the human's turns: each text is the replay line whose hash is its contentHash (the turn's own bytes); kernel-templated
  // turns (session.inject{origin:'kernel'} with the same hash) are left out
  const byHash = new Map<string, string>();
  for (const t of replays) byHash.set(sha(t), t);
  for (const s of sent) {
    const text = byHash.get(s.contentHash);
    if (text === undefined) f.missingText++;
    f.humanTurns.push({ ...(s.turn !== undefined ? { turn: s.turn } : {}), at: s.at, text: text ?? '', contentHash: s.contentHash, ...(s.origin !== undefined ? { origin: s.origin } : {}), ...(templated.has(s.contentHash) ? { templated: true } : {}) });
  }
  return f;
}

/**
 * Long human turns (over the event-line cap) are not in the log: their text is looked up in Claude Code's transcript
 * (~/.claude/projects/<slug>/<uuid>.jsonl), each still verified against turn.sent{contentHash} by buildCheckpointFacts.
 */
export function fillFromTranscript(f: ResetFold, claudeProjectsDir: string): void {
  if (f.missingText === 0 || !f.open?.uuid || !/^[0-9a-f-]{36}$/i.test(f.open.uuid)) return;
  let file: string | null = null;
  try {
    for (const d of fs.readdirSync(claudeProjectsDir)) {
      const c = path.join(claudeProjectsDir, d, `${f.open.uuid}.jsonl`);
      if (fs.existsSync(c)) {
        file = c;
        break;
      }
    }
    if (file === null || fs.statSync(file).size > TRANSCRIPT_READ_CAP) return;
    const byHash = new Map<string, string>();
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      let o: unknown;
      try {
        o = JSON.parse(line);
      } catch {
        continue;
      }
      if (!isObj(o) || o.type !== 'user' || !isObj(o.message)) continue;
      const c = o.message.content;
      const t = typeof c === 'string' ? c : Array.isArray(c) ? (c.find((b) => isObj(b) && b.type === 'text' && typeof b.text === 'string') as { text: string } | undefined)?.text : undefined;
      if (typeof t === 'string') byHash.set(sha(t), t);
    }
    for (const t of f.humanTurns) if (t.text === '' && byHash.has(t.contentHash)) t.text = byHash.get(t.contentHash)!;
  } catch {
    /* unreadable transcript: the turn stays dropped with its note */
  }
}

// ── git ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface GitFacts {
  base: string;
  gitDiff: DiffStatInput[];
  untracked: string[];
  /** repo-relative path → its patch text (capped) */
  diffs: Map<string, string>;
}

const GIT_SAFE = [...HARDENED_GIT_FLAGS, '-c', 'diff.external=', '-c', 'core.attributesFile=/dev/null'];

/** The diff against `base` (a sha, or HEAD) plus untracked paths. A failure is empty facts (never a thrown reset). */
export async function gitFacts(root: string, base: string | null, o: { exec?: Exec; git?: string | null } = {}): Promise<GitFacts> {
  const exec = o.exec ?? execTool;
  const git = o.git !== undefined ? o.git : gitPath();
  const at = base ?? 'HEAD';
  const out: GitFacts = { base: at, gitDiff: [], untracked: [], diffs: new Map() };
  if (!git) return out;
  const env = { ...localGitEnv(), ...attrNeutral(root) }; // Aegis 8.2.4 M4: no in-tree attributes, no filter driver
  const run = (args: string[]) => exec(git, ['-C', root, ...GIT_SAFE, ...args], { cwd: root, env, timeoutMs: 20_000 });
  const num = await run(['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--numstat', '-z', at, '--']).catch(() => null);
  if (num && num.code === 0) {
    for (const rec of num.stdout.split('\0')) {
      const m = /^(-|\d+)\t(-|\d+)\t(.+)$/s.exec(rec.replace(/^\n/, ''));
      if (m) out.gitDiff.push({ path: m[3]!, added: m[1] === '-' ? null : Number(m[1]), removed: m[2] === '-' ? null : Number(m[2]) });
    }
  }
  const un = await run(['ls-files', '--others', '--exclude-standard', '-z']).catch(() => null);
  if (un && un.code === 0) out.untracked = un.stdout.split('\0').filter(Boolean);
  const patch = await run(['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-color', at, '--']).catch(() => null);
  if (patch && patch.code === 0) {
    let total = 0;
    for (const chunk of patch.stdout.split(/^(?=diff --git )/m)) {
      const m = /^diff --git a\/(.+?) b\//.exec(chunk);
      if (!m || total >= REVIEW_DIFF_TOTAL_CAP) continue;
      const text = chunk.length > REVIEW_DIFF_FILE_CAP ? `${chunk.slice(0, REVIEW_DIFF_FILE_CAP)}\n… (cut)` : chunk;
      total += text.length;
      out.diffs.set(m[1]!, text);
    }
  }
  return out;
}

// ── the review model ────────────────────────────────────────────────────────────────────────────────────────────────

/** reset:checkpoint progress (Luna §6): writing (Claude writes), ready (notes arrived), timeout, bad-input, ended. */
export type CheckpointPhase = 'writing' | 'ready' | 'timeout' | 'bad-input' | 'ended';

export interface ReviewInput {
  fold: ResetFold;
  git: GitFacts;
  phase: CheckpointPhase;
  startedAt?: string;
  /** the draft the session wrote (null: none) */
  draft: CheckpointNotes | null;
  /** the notes to preview (the human's edits); absent ⇒ the draft */
  notes?: CheckpointNotes;
  include?: readonly CheckpointSection[];
  /** live todos (s.todos) override the fold's when present */
  liveTodos?: TodoInput[];
  repoRoot?: string;
  waitMs?: number;
}

export interface CheckpointReview {
  hsid: string;
  phase: CheckpointPhase;
  startedAt: string | null;
  waitMs: number;
  facts: CheckpointFacts;
  /** per repo-relative path: the patch the review folds open (absent: untracked or binary or over the total cap) */
  diffs: Record<string, string>;
  base: string;
  draft: CheckpointNotes | null;
  notes: CheckpointNotes;
  noteSpans: ReturnType<typeof reviewNotes>;
  include: CheckpointSection[];
  seed: string;
  seedHash: string;
  /** flagged passages: the kernel strings' spans plus the notes' spans (the human's messages are never counted) */
  flagged: number;
}

/** The default sections: all four, steering left out when it is empty (Luna §6.3). */
export function defaultInclude(facts: CheckpointFacts): CheckpointSection[] {
  return CHECKPOINT_SECTIONS.filter((s) => s !== 'steering' || facts.steering.length > 0);
}

export function checkpointReview(i: ReviewInput): { review: CheckpointReview; facts: CheckpointFacts } {
  const facts = buildCheckpointFacts({
    humanTurns: i.fold.humanTurns,
    gitDiff: i.git.gitDiff,
    untracked: i.git.untracked,
    fileWrittenRows: i.fold.fileWrittenRows,
    firstIntakeAt: i.fold.firstIntakeAt,
    ...(i.fold.firstIntakeSeq !== undefined ? { firstIntakeSeq: i.fold.firstIntakeSeq } : {}),
    todos: i.liveTodos ?? i.fold.todos,
    paradigmTaskIds: i.fold.paradigmTaskIds,
    steeringWrites: i.fold.steeringWrites,
    ...(i.repoRoot !== undefined ? { repoRoot: i.repoRoot } : {}),
  });
  const notes = i.notes ?? i.draft ?? {};
  const include = [...(i.include ?? defaultInclude(facts))];
  const { seed, seedHash } = composeSeed({ facts, notes, include });
  const noteSpans = reviewNotes(notes, i.repoRoot);
  const flagged = facts.flagged + Object.values(noteSpans).reduce((n, t) => n + (t?.spans.length ?? 0), 0);
  const diffs: Record<string, string> = {};
  for (const f of facts.files) {
    const d = i.git.diffs.get(f.path.text);
    if (d !== undefined) diffs[f.path.text] = d;
  }
  return {
    facts,
    review: { hsid: i.fold.hsid, phase: i.phase, startedAt: i.startedAt ?? null, waitMs: i.waitMs ?? CHECKPOINT_WAIT_MS, facts, diffs, base: i.git.base, draft: i.draft, notes, noteSpans, include, seed, seedHash, flagged },
  };
}

// ── request.session.reset ───────────────────────────────────────────────────────────────────────────────────────────

export interface ResetAsker {
  connId: string;
  principal: string | undefined;
  principalClass: string;
  credential: string | undefined;
  /** the connection's broker context: the one press on the session-reset card is decided with it (Luna A4) */
  decide: DecideContext;
}

/** The live reset:checkpoint state the supervisor reports for an hsid (undefined: not live here). */
export interface LiveResetState {
  choice: 'pending' | 'continue' | 'reset' | null;
  via: 'rewind' | 'checkpoint' | null;
  phase: CheckpointPhase | null;
  startedAt: string | null;
  draft: CheckpointNotes | null;
  todos: TodoInput[] | null;
}

export interface SessionResetDeps {
  ownerOf(hsid: string): string | undefined;
  /** the supervisor's live state for hsid; undefined when the session is not live here */
  live(hsid: string): LiveResetState | undefined;
  /** the rows RESET_FOLD_KINDS of the log (kernel-signed only, full views) */
  rows(): Iterable<ResetLogRow>;
  kernelPrincipal?: string;
  /** the draft store of an ended session (~/.gnomon/sessions/<hsid>/checkpoint.draft.json) */
  readDraft(hsid: string): CheckpointNotes | null;
  /** ~/.claude/projects (the long-turn transcript lookup) */
  claudeProjectsDir?: string;
  git?: (root: string, base: string | null) => Promise<GitFacts>;
  append(kind: string, payload: Record<string, unknown>, ids: { session?: string; connId: string }): Promise<void>;
  /** raise the session-reset card bound to seedHash and decide it with the asker's press (throws when refused) */
  confirm(decide: DecideContext, card: { hsid: string; seedHash: string; lines: string[]; requestedBy: string }): Promise<{ cardId: string }>;
  /** spawn the new session (seed first), stop the old one if live, write session.reset; returns the new hsid */
  spawn(principal: string, r: { fromHsid: string; fold: ResetFold; seed: string; seedHash: string }): Promise<{ hsid: string }>;
  /** carry the old session's human name to the new one (no name: nothing) */
  carryName?(asker: ResetAsker, fromHsid: string, toHsid: string): Promise<void>;
  /**
   * #file-review (§4d): the live marks under the reset session's root (the review's per-file ticks) and the writer of
   * file.reviewed for the ticked ones (under the same card). Absent ⇒ no ticks are offered or accepted.
   */
  marks?: {
    list(root: string): Array<{ repo: string; root: string; path: string; postHash: string | null }>;
    review(items: ReadonlyArray<{ repo: string; root: string; path: string; postHash: string }>, by: string, cardId: string, shownHash: string, connId: string): Promise<void>;
  };
  /** #session-rewind (C7): request.session.reset{via:'rewind'} (rewind.ts sessionRewindRequest); absent ⇒ UNSUPPORTED */
  rewind?(asker: ResetAsker, p: { hsid: string; shownHash?: string }): Promise<Record<string, unknown>>;
}

const RESET_KEYS = ['hsid', 'via', 'notes', 'include', 'shownHash', 'reviewed'];
const SEED_HASH = /^sha256:[0-9a-f]{64}$/;

type ReviewTick = { repo: string; root: string; path: string; postHash: string };

function parseResetPayload(payload: unknown): { hsid: string; via: 'rewind' | 'checkpoint'; notes?: CheckpointNotes; include?: CheckpointSection[]; shownHash?: string; reviewed?: ReviewTick[] } {
  if (!isObj(payload)) throw new RpcRefusal('BAD_REQUEST', 'bad-params', 'request.session.reset takes {hsid, via, notes?, include?, shownHash?}');
  const extra = Object.keys(payload).filter((k) => !RESET_KEYS.includes(k));
  if (extra.length) throw new RpcRefusal('BAD_REQUEST', 'bad-params', `request.session.reset takes {hsid, via, notes?, include?, shownHash?} (unknown: ${extra.slice(0, 4).join(', ')})`);
  const { hsid, via } = payload;
  if (typeof hsid !== 'string' || !HSID_PATTERN.test(hsid)) throw new RpcRefusal('BAD_REQUEST', 'bad-params', 'request.session.reset needs an hsid', { field: 'hsid' });
  if (via !== 'checkpoint' && via !== 'rewind') throw new RpcRefusal('BAD_REQUEST', 'bad-params', 'request.session.reset needs via \'checkpoint\' or \'rewind\'', { field: 'via' });
  // #session-rewind: a rewind carries no notes or include (its shownHash binds the since list shown)
  if (via === 'rewind' && (payload.notes !== undefined || payload.include !== undefined)) throw new RpcRefusal('BAD_REQUEST', 'bad-params', 'a rewind carries no notes or include', { field: 'via' });
  const out: { hsid: string; via: 'rewind' | 'checkpoint'; notes?: CheckpointNotes; include?: CheckpointSection[]; shownHash?: string; reviewed?: ReviewTick[] } = { hsid, via };
  // #file-review (§4d): the per-file `reviewed` ticks of the checkpoint review (a rewind gets no automatic reviews)
  if (payload.reviewed !== undefined) {
    const r = payload.reviewed;
    const ok = (t: unknown): t is ReviewTick => isObj(t) && Object.keys(t).length === 4 && typeof t.repo === 'string' && typeof t.root === 'string' && typeof t.path === 'string' && typeof t.postHash === 'string' && SEED_HASH.test(t.postHash);
    if (via !== 'checkpoint' || !Array.isArray(r) || r.length > 256 || !r.every(ok)) throw new RpcRefusal('BAD_REQUEST', 'bad-params', 'request.session.reset{reviewed} is a checkpoint\'s list of {repo, root, path, postHash}', { field: 'reviewed' });
    out.reviewed = r;
  }
  if (payload.notes !== undefined) {
    // empty notes are allowed here (the seed then says "(no notes)"); the row leaves them out
    const empty = isObj(payload.notes) && Object.keys(payload.notes).length === 0;
    if (!empty) {
      const v = validateCheckpointNotes(payload.notes);
      if (!v.ok) throw new RpcRefusal('BAD_REQUEST', 'bad-params', `request.session.reset: ${v.errors.slice(0, 3).join('; ')}`, { field: 'notes', why: 'too-long' });
      out.notes = v.notes;
    } else out.notes = {};
  }
  if (payload.include !== undefined) {
    const inc = payload.include;
    if (!Array.isArray(inc) || inc.some((s) => !(CHECKPOINT_SECTIONS as readonly unknown[]).includes(s)) || new Set(inc).size !== inc.length) {
      throw new RpcRefusal('BAD_REQUEST', 'bad-params', `request.session.reset{include} is a list of ${CHECKPOINT_SECTIONS.join(', ')}`, { field: 'include' });
    }
    out.include = inc as CheckpointSection[];
  }
  if (payload.shownHash !== undefined) {
    if (typeof payload.shownHash !== 'string' || !SEED_HASH.test(payload.shownHash)) throw new RpcRefusal('BAD_REQUEST', 'bad-params', 'request.session.reset{shownHash} is sha256:<64 hex>', { field: 'shownHash' });
    out.shownHash = payload.shownHash;
  }
  return out;
}

/**
 * ^session-reset-gate: request.session.reset{via:'checkpoint'}. The human's, on a gui or device connection, for a
 * session they own that is either live in reset:checkpoint or ENDED and tainted, and not reset before. Returns the
 * review model (preview) or, with shownHash, {hsid (the new one), fromHsid, seedHash}.
 */
export async function sessionResetRequest(d: SessionResetDeps, asker: ResetAsker, payload: unknown): Promise<Record<string, unknown>> {
  if (asker.principalClass !== 'human' || (asker.credential !== 'gui' && asker.credential !== 'device') || !asker.principal) {
    throw new RpcRefusal('FORBIDDEN', 'matrix', "request.session.reset is the human's, on a gui or device connection");
  }
  const p = parseResetPayload(payload);
  const owner = d.ownerOf(p.hsid);
  if (owner === undefined || owner !== asker.principal) throw new RpcRefusal('NOT_FOUND', 'not-found', 'no such session for this principal');
  if (p.via === 'rewind') {
    if (!d.rewind) throw new RpcRefusal('UNSUPPORTED', 'unavailable', 'request.session.reset{via:\'rewind\'} is not served here');
    return d.rewind(asker, { hsid: p.hsid, ...(p.shownHash ? { shownHash: p.shownHash } : {}) });
  }
  const fold = foldResetLog(d.rows(), p.hsid, d.kernelPrincipal !== undefined ? { kernelPrincipal: d.kernelPrincipal } : {});
  if (fold.resetTo !== null) throw new RpcRefusal('BAD_REQUEST', 'bad-params', 'this session was already restarted', { why: 'already-reset', toHsid: fold.resetTo });
  if (!fold.open) throw new RpcRefusal('NOT_FOUND', 'not-found', 'no such session for this principal');
  const live = d.live(p.hsid);
  let phase: CheckpointPhase;
  let draft: CheckpointNotes | null;
  if (live) {
    if (live.choice !== 'reset' || live.via !== 'checkpoint' || live.phase === null) throw new RpcRefusal('BAD_REQUEST', 'bad-params', 'this session is not restarting from a checkpoint', { why: 'not-resetting' });
    phase = live.phase;
    draft = live.draft;
  } else {
    // TD-2026-12-01-894: an ended session resets from its log folds; it has no gnomon_checkpoint turn
    if (!fold.tainted) throw new RpcRefusal('BAD_REQUEST', 'bad-params', 'this session took in no outside text', { why: 'not-tainted' });
    phase = 'ended';
    draft = d.readDraft(p.hsid);
  }
  if (d.claudeProjectsDir) fillFromTranscript(fold, d.claudeProjectsDir);
  const root = fold.open.worktree ?? fold.open.cwd;
  const git = await (d.git ?? gitFacts)(root, fold.headAt ?? fold.anchorHead);
  const { review, facts } = checkpointReview({ fold, git, phase, ...(live?.startedAt ? { startedAt: live.startedAt } : {}), draft, ...(p.notes ? { notes: p.notes } : {}), ...(p.include ? { include: p.include } : {}), ...(live?.todos ? { liveTodos: live.todos } : {}), repoRoot: root });
  // #file-review (§4d): the files the tainted session wrote, each with a `reviewed` tick; the ticked items fold into seedHash
  const fileMarks = d.marks?.list(root) ?? [];
  const ticks = p.reviewed ?? [];
  if (ticks.length && !d.marks) throw new RpcRefusal('BAD_REQUEST', 'bad-params', 'no files to mark reviewed here', { field: 'reviewed' });
  for (const t of ticks) {
    const m = fileMarks.find((x) => x.repo === t.repo && x.root === t.root && x.path === t.path);
    if (!m) throw new RpcRefusal('BAD_REQUEST', 'bad-params', `not a live mark: ${t.path}`, { why: 'not-live', path: t.path });
    if (m.postHash !== t.postHash) throw new RpcRefusal('CAS_LOST', 'changed-since-shown', `Not restarted: ${t.path} changed since it was shown`, { why: 'changed-since-shown', path: t.path });
  }
  review.seedHash = seedHashWithTicks(review.seedHash, ticks);
  const ticked = new Set(ticks.map((t) => `${t.repo}\u0000${t.root}\u0000${t.path}`));
  const markRows = fileMarks.map((m) => ({ ...m, reviewed: ticked.has(`${m.repo}\u0000${m.root}\u0000${m.path}`) }));
  if (p.shownHash === undefined) return { ...review, ...(d.marks ? { marks: markRows } : {}) };
  // the commit: Restart waits for Claude's notes (Luna §6 progress state)
  if (phase === 'writing') throw new RpcRefusal('BAD_REQUEST', 'bad-params', 'Restart waits for Claude\'s notes', { why: 'waiting-for-notes' });
  if (review.seedHash !== p.shownHash) throw new RpcRefusal('CAS_LOST', 'seed-changed', 'Not restarted: what you see changed before Gnomon sent it', { seedHash: review.seedHash });
  const row = { hsid: p.hsid, via: 'checkpoint', ...(p.notes && Object.keys(p.notes).length ? { notes: p.notes } : {}), include: review.include, shownHash: p.shownHash, ...(ticks.length ? { reviewed: ticks.map((t) => ({ repo: t.repo, root: t.root, path: t.path, postHash: t.postHash })) } : {}) };
  const errs = validateKindPayload('request.session.reset', row);
  if (errs.length) throw new RpcRefusal('BAD_REQUEST', 'bad-params', `request.session.reset: ${errs.slice(0, 3).join('; ')}`);
  await d.append('request.session.reset', row, { session: p.hsid, connId: asker.connId });
  const lines = [
    `Restart this session from a checkpoint`,
    'a new session starts from what you kept · this session stops when it starts · the outside text stays out',
    `${facts.messages.length} of your messages · ${facts.files.length + facts.filesMore} files changed · ${review.flagged} passages flagged`,
  ];
  const { cardId } = await d.confirm(asker.decide, { hsid: p.hsid, seedHash: review.seedHash, lines, requestedBy: asker.principal });
  // §4d: Restart commits file.reviewed for the ticked rows under the same presence card
  if (ticks.length && d.marks) await d.marks.review(ticks, asker.principal, cardId, review.seedHash, asker.connId);
  await d.append('checkpoint.reviewed', { hsid: p.hsid, seedHash: review.seedHash, edited: notesEdited(draft, review.notes), flagged: review.flagged, ...(ticks.length ? { reviewed: ticks.length } : {}) }, { session: p.hsid, connId: asker.connId });
  const to = await d.spawn(asker.principal, { fromHsid: p.hsid, fold, seed: review.seed, seedHash: review.seedHash });
  await d.carryName?.(asker, p.hsid, to.hsid).catch(() => undefined);
  return { hsid: to.hsid, fromHsid: p.hsid, via: 'checkpoint', seedHash: review.seedHash };
}

/** The first-party Paradigm server of a reset session runs with PARADIGM_AUTO_RECOVERY=0 (§4d). Pure. */
export function withAutoRecoveryOff(servers: Record<string, unknown>, name: string): Record<string, unknown> {
  const e = servers[name];
  if (!isObj(e)) return servers;
  const env = isObj(e.env) ? (e.env as Record<string, string>) : {};
  return { ...servers, [name]: { ...e, env: { ...env, PARADIGM_AUTO_RECOVERY: '0' } } };
}

// ── request.session.back ────────────────────────────────────────────────────────────────────────────────────────────

export interface SessionBackDeps {
  ownerOf(hsid: string): string | undefined;
  /** the supervisor's Back (sessionBack): throws a refusal when the session is not restarting from a checkpoint */
  back(principal: string, hsid: string): Promise<{ hsid: string; choice: 'pending' }>;
  append(kind: string, payload: Record<string, unknown>, ids: { session?: string; connId: string }): Promise<void>;
}

/**
 * ^session-reset-gate (Luna A1): request.session.back{hsid}. The human's, on a gui or device connection, for a session
 * they own that is live in reset:checkpoint. No presence: Back only narrows (the session stays held and the outside-text
 * card is raised again), so it never costs the human a password. The row is written before the effect.
 */
export async function sessionBackRequest(d: SessionBackDeps, asker: Omit<ResetAsker, 'decide'>, payload: unknown): Promise<Record<string, unknown>> {
  if (asker.principalClass !== 'human' || (asker.credential !== 'gui' && asker.credential !== 'device') || !asker.principal) {
    throw new RpcRefusal('FORBIDDEN', 'matrix', "request.session.back is the human's, on a gui or device connection");
  }
  if (!isObj(payload) || Object.keys(payload).some((k) => k !== 'hsid') || typeof payload.hsid !== 'string' || !HSID_PATTERN.test(payload.hsid)) {
    throw new RpcRefusal('BAD_REQUEST', 'bad-params', 'request.session.back takes {hsid}', { field: 'hsid' });
  }
  const hsid = payload.hsid;
  const owner = d.ownerOf(hsid);
  if (owner === undefined || owner !== asker.principal) throw new RpcRefusal('NOT_FOUND', 'not-found', 'no such session for this principal');
  await d.append('request.session.back', { hsid }, { session: hsid, connId: asker.connId });
  try {
    return { ...(await d.back(asker.principal, hsid)) };
  } catch (err) {
    const r = (err as { refusal?: { code: string; message?: string; data?: Record<string, unknown> } }).refusal;
    if (r && r.code === 'BAD_REQUEST') throw new RpcRefusal('BAD_REQUEST', 'bad-params', 'this session is not restarting from a checkpoint', { why: 'not-resetting' });
    if (r && r.code === 'NOT_FOUND') throw new RpcRefusal('NOT_FOUND', 'not-found', 'no such live session for this principal');
    throw err;
  }
}

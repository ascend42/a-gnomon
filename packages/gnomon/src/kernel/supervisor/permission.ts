/**
 * @symbol #supervisor
 *
 * #supervisor permission channel (spec §3.3, §3.4 "the card is the gate", §6.1; P8-D96).
 * PURE: what the kernel does with one `can_use_tool` request from a Claude
 * session (claude-code adapter `permission-request` event, probe p01b).
 *
 *   composePermission — either an AUTO answer with no card (a write under the
 *     policy's denyWrite; a malformed AskUserQuestion; a
 *     path-taking tool with no usable path; a malformed or sandbox-escaping
 *     input; a card too large to show in full) or a card: `plan` for
 *     ExitPlanMode (approve-plan | reject), `ask-user` for AskUserQuestion
 *     (answer; the questions validated and shown in a fixed line grammar the
 *     GUI picker reads, askLines; the answer checked by parseAskAnswer),
 *     `permission` for every other tool
 *     with decisions allow | deny | always (always: fresh presence, a standing exact-match rule, rules.ts). The lines
 *     are kernel-composed from the request, split on newlines, then
 *     sanitized and WRAPPED by the install card's wrappedBlock (Aegis C1):
 *     a line longer than MAX_LINE continues on `  ↳ ` lines, never cut. The
 *     card is raised with that block. EVERY input field is shown (Aegis A1):
 *       Bash         — the full command, then every other key as key=value;
 *                      `dangerouslyDisableSandbox` set ⇒ auto-deny
 *                      `sandbox-escape`; a non-text command ⇒ `bad-input`;
 *       Edit         — the path, old and new text in full, every other key;
 *       MultiEdit    — the path, then each edit's old and new in full;
 *       NotebookEdit — the path, the cell source in full, every other key;
 *       Write        — the path, the byte count, a head excerpt and the
 *                      inputHash, stating that only an excerpt is shown (the
 *                      ONLY writing tool approved on an excerpt, Aegis A2);
 *       other        — the tool name, then every key as key=value.
 *     The path, the repo and the tool name share a line with kernel words only
 *     when they are clean single-line text; otherwise they are escaped in a
 *     fence and the plan carries the flag (#card-text cardLine, nameFlags). A
 *     relative path resolves against ctx.cwd, where the tool runs; ctx.repo is
 *     display and scope. A command that runs elsewhere than ctx.repo has a
 *     `runs in:` line.
 *     A card over MAX_CARD_CHARS is denied (`too-large`), never cut. Deny
 *     paths fold on darwin/win32 (case-insensitive default filesystems) and
 *     are judged in every macOS alias form (manifest/path-spelling.ts).
 *     detail = {tool, toolUseId, requestId, inputHash, repo, path?} — so the
 *     card's contentHash covers the input through inputHash.
 *   answerFor — the card's outcome ⇒ allow | deny. Only `allow` on a
 *     permission card and `approve-plan` on a plan card allow; everything
 *     else (deny, reject, expiry, an unknown string) denies. A reject note is
 *     carried in the deny message.
 *   inputHash — sha256 over canonical JSON of the input: the same function
 *     hashes the card's input and the `updatedInput` the kernel sends back.
 *
 * A permit never means allow (P8-D92: tool.permission reserves are always
 * granted by the meter); only the human's decision on the card does.
 */
import * as path from 'node:path';
import { canonicalJson, sanitizeDisplayText, type CardFlag } from '@a-company/gnomon-contracts';
import { createHash } from 'node:crypto';
import { realpathFollow, realpathLoose, ResolveSteps, UnresolvablePath, type PathMatch, type PolicyPath } from '../manifest/policy.js';
import { gateWritePathOf, UNRESOLVED_FORM } from '../room/gate.js';
import { aliasForms, foldName, placeUnknown } from '../manifest/path-spelling.js';
import { wrappedBlock } from '../manifest/install.js';
import { agentText, cardLine, FIELD_BODY_PREFIX, fieldLines, nameFlags } from '../broker/card-text.js';
import { simpleArgv } from './shell-readonly.js';
import { prefixRefusal } from './prefix-policy.js';

export const ASK_USER_DENY = 'ask in your reply; the human answers in chat';
/** ask-user: an unanswered question card expires into deny with this message (10 min). */
export const ASK_USER_TIMEOUT_MS = 10 * 60_000;
export const ASK_USER_NO_ANSWER = 'no answer: the human did not answer the question in time (or it was withdrawn)';
export const ASK_USER_DECISIONS = Object.freeze(['answer'] as const);
/** Bounds on an AskUserQuestion input the kernel will show (over them: bad-input, never cut). */
export const ASK_MAX_QUESTIONS = 8;
export const ASK_MAX_OPTIONS = 16;
export const ASK_MAX_QUESTION_CHARS = 400;
export const ASK_MAX_LABEL_CHARS = 150;
export const ASK_MAX_TEXT_CHARS = 400;
export const ASK_MAX_ANSWER_CHARS = 1000;
/** The broker's default approve-note cap; an ask-user card raises its own (askNoteCap), never lower than this. */
export const ASK_BASE_NOTE_CHARS = 4096;
/**
 * #gui-ask-card: an option's `preview` (claude 2.1.309 sends it, probe p-ask-2.1.309: multi-line text such as a code
 * snippet, shown when the option is focused). Shown in FULL as fenced card lines and as plain text in the GUI, never
 * as markup; over this bound the request is bad-input (never cut).
 */
export const ASK_MAX_PREVIEW_CHARS = 4000;
/** The closed AskUserQuestion schema (p01b, claude 2.1.302; `preview` added from claude 2.1.309): any other key is refused (Aegis C1). */
export const ASK_INPUT_KEYS = Object.freeze(['questions']);
export const ASK_QUESTION_KEYS = Object.freeze(['question', 'header', 'options', 'multiSelect']);
export const ASK_OPTION_KEYS = Object.freeze(['label', 'description', 'preview']);
/** One option as the kernel holds it: `preview` only when the request gave one (the detail of a preview-less request is unchanged). */
export interface AskOption {
  label: string;
  description: string | null;
  preview?: string;
}
/** A question as the kernel holds it (validated, from the request input). */
export interface AskQuestion {
  question: string;
  header: string | null;
  options: AskOption[];
  multiSelect: boolean;
}
export const PERMISSION_DECISIONS = Object.freeze(['allow', 'deny', 'always'] as const);
export const PLAN_DECISIONS = Object.freeze(['approve-plan', 'reject'] as const);
/** pending can_use_tool requests per session; past it every new request is denied with no card */
export const MAX_PENDING_PERMISSIONS = 64;
export const WRITE_EXCERPT_CHARS = 1500;
/** A rendered card larger than this is denied rather than shown in part (writing tools never approve an excerpt, Aegis A2). */
export const MAX_CARD_CHARS = 512 * 1024;
/** tools whose input names a file they write (the denyWrite auto-deny) */
export const PATH_TOOLS: Readonly<Record<string, string>> = Object.freeze({ Write: 'file_path', Edit: 'file_path', MultiEdit: 'file_path', NotebookEdit: 'notebook_path' });

export interface PermissionRequestIn {
  requestId: string;
  toolName: string;
  toolUseId: string | null;
  input: Record<string, unknown>;
}

export interface PermissionContext {
  /** the folder the card names on its `repo:` line and in detail.repo (the session's worktree, else its cwd): display and scope only, no path resolves against it */
  repo: string;
  /** the folder the tool call runs in (the claude child's cwd): a relative path resolves against it, and a command runs there */
  cwd: string;
  denyWrite: readonly PolicyPath[];
  /** the request's step budget, when the caller spends from it elsewhere too (writeForms); absent: a fresh one */
  steps?: ResolveSteps;
  /**
   * ExitPlanMode with no `plan` in the request (claude 2.1.302 sends `input:{}`, p01b planMode): the plan text the
   * session's own assistant message carried — the ExitPlanMode tool_use input.plan, else the latest plan-file Write
   * (`.claude/plans/*.md`) tool_use content. Display only, labelled as not part of the request; pinned by planHash.
   */
  planText?: { text: string; source: 'tool_use' | 'plan-file' };
}

/** Plan text larger than this is not attached to a plan card (the card says so instead of growing past MAX_CARD_CHARS). */
export const MAX_ATTACHED_PLAN_CHARS = 256 * 1024;
/** A Write to Claude Code's plan file (plan mode writes the plan there, then calls ExitPlanMode with input:{}). */
export const PLAN_FILE = /(^|[\\/])\.claude[\\/]plans[\\/][^\\/]+\.md$/;

/** The longest path the kernel looks for links in: at least the OS's own limit (PATH_MAX is 1024 or 4096 bytes; win32 32767 characters). */
const RESOLVE_MAX_POSIX = 4096;
const RESOLVE_MAX_WIN32 = 32_767;
const resolveMax = (): number => (path.sep === '/' ? RESOLVE_MAX_POSIX : RESOLVE_MAX_WIN32);
/**
 * Is this RESOLVED path longer than the OS can open? No file can be written there, and the resolvers behind
 * deniedWrite make system calls per folder, so an endless path would hold the kernel up. Ask it of the resolved path,
 * never of the path as written: one padded with `./` is a plain path once resolved.
 */
export const tooLongToOpen = (abs: string): boolean => abs.length > resolveMax();
/** The whole deny line for such a path (no part of the path is in it). */
export const PATH_TOO_LONG_LINE = 'Denied: the path is longer than this system can open, so nothing can be written there. Use a shorter path.';

/** The whole deny line for a path whose links spend the request's step budget (no part of the path is in it, and it claims no lease). */
export const PATH_UNRESOLVED_LINE = 'Denied: the path goes through more links than Gnomon can follow, so it could not tell which file would be written. Nothing was written. Use a more direct path.';
/** Did the budget run out before `writeForms` had every form? Then the write is denied with PATH_UNRESOLVED_LINE, unless the room already denied it. */
export const formsUnresolved = (forms: readonly string[] | null): boolean => forms !== null && forms.includes(UNRESOLVED_FORM);

export type AutoDenyWhy = 'deny-write' | 'path-unresolved' | 'path-too-long' | 'no-path' | 'bad-input' | 'sandbox-escape' | 'too-large';

export type PermissionPlan =
  | { kind: 'auto-deny'; why: AutoDenyWhy; message: string; inputHash: string; denyClass?: string }
  | { kind: 'card'; cardKind: CardKindP; decisions: readonly string[]; detail: Record<string, unknown>; lines: string[]; block: Record<string, unknown>; inputHash: string; questions?: AskQuestion[]; /** the card's flags for a text its lines show escaped (the escaped form flags nothing by itself) */ flags: CardFlag[] };

export type CardKindP = 'permission' | 'plan' | 'ask-user';

export function inputHash(input: unknown): string {
  let c: string;
  try {
    c = canonicalJson(input);
  } catch {
    // Aegis L2 (C1 review): the fallback may throw too (a cycle, a BigInt, a very deep value): hash a fixed marker
    try {
      c = JSON.stringify(input) ?? 'null';
    } catch {
      c = '"[unserialisable input]"';
    }
  }
  return `sha256:${createHash('sha256').update(c, 'utf8').digest('hex')}`;
}

const s = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const cap = (t: string, n: number): { text: string; cut: boolean } => {
  const cps = Array.from(t);
  return cps.length > n ? { text: cps.slice(0, n).join(''), cut: true } : { text: t, cut: false };
};
export { FIELD_BODY_PREFIX, fieldLines };
/** A text field in FULL: a label line, then its lines (fenced; wrapped by the block, never cut). */
const full = fieldLines;
const valueText = (v: unknown): string => {
  if (typeof v === 'string') return v;
  try {
    return canonicalJson(v);
  } catch {
    return JSON.stringify(v) ?? String(v);
  }
};
/**
 * Aegis A1: every input key the tool-specific rendering did not already show (sanitized + wrapped by the block).
 * Aegis L4: the key is model-chosen, so it is shown JSON-quoted on a kernel-prefixed label line and its value fenced.
 */
const rest = (input: Record<string, unknown>, shown: readonly string[]): string[] =>
  Object.keys(input).sort().filter((k) => !shown.includes(k)).flatMap((k) => fieldLines(`field ${JSON.stringify(k)}`, valueText(input[k])));

/** Fold case where the default filesystem is case-insensitive (darwin APFS/HFS+, win32 NTFS): a deny must match `.CLAUDE/Settings.json` too. */
export function foldsCase(platform: string = process.platform): boolean {
  return platform === 'darwin' || platform === 'win32';
}
/** How a deny compares names: as APFS does on darwin (wider than a lower-casing), lower-cased on win32, as written elsewhere. */
const denyFold = (platform: string): ((x: string) => string) => (platform === 'darwin' ? foldName : foldsCase(platform) ? (x) => x.toLowerCase() : (x) => x);

/** P8-D97 F3: a path below a steering root that Claude may load as memory or settings (case-insensitive, like the SBPL regex; on darwin `rel` comes folded). */
function isSteering(rel: string): boolean {
  const parts = rel.split(/[\\/]/).filter(Boolean);
  return parts.slice(0, -1).some((x) => x.toLowerCase() === '.claude') || parts.at(-1)?.toLowerCase() === '.claude' || /^claude[^/\\]*\.md$/i.test(parts.at(-1) ?? '');
}

/**
 * #repo-room (spec §3.10 "The permission gate"): every absolute form of the file a file tool is about to write, for
 * the room's gate, which reads no file itself. A relative path is resolved against the session's cwd (where the
 * claude child runs). The forms: the lexical path, the realpath of its longest existing prefix with the rest appended
 * (realpathLoose), where a write lands with a dangling link followed (realpathFollow), and the landing path the
 * auto-edits pass resolved when it gave one. A path through a macOS alias (manifest/path-spelling.ts), which realpath
 * does not collapse and may not even open, is resolved with each of its prefixes taken off in turn too. Null: not a
 * file tool, or it names no path. The path AS WRITTEN has no length limit (one padded with `./` is a plain path once resolved). Never throws: a form that cannot be resolved is
 * left out. All of them spend from `steps`, one request's budget; once it is spent the list ends with UNRESOLVED_FORM,
 * and the caller denies the write (`formsUnresolved`).
 */
export function writeForms(tool: string, input: unknown, cwd: string, landing?: string | null, steps: ResolveSteps = new ResolveSteps()): string[] | null {
  const raw = gateWritePathOf(tool, input);
  if (raw === null) return null;
  const lexical = path.resolve(cwd, raw);
  // links are looked for in the part the OS can open; what is past it exists nowhere and is appended as text. The
  // resolvers make one system call per folder, so an endless path would otherwise hold the kernel up
  const max = resolveMax();
  const out = new Set<string>([lexical]);
  if (typeof landing === 'string' && landing !== '') out.add(landing);
  for (const p of aliasForms(lexical).forms) {
    out.add(p);
    const cut = tooLongToOpen(p) ? Math.max(p.lastIndexOf(path.sep, max), path.parse(p).root.length) : p.length;
    for (const f of [realpathLoose, realpathFollow]) {
      try {
        out.add(path.join(f(p.slice(0, cut), steps), p.slice(cut)));
      } catch {
        /* an unresolvable form adds nothing; the lexical form is still judged */
      }
    }
  }
  if (steps.spent) out.add(UNRESOLVED_FORM);
  return [...out];
}

/**
 * Every PathMatch has a line in deniedWrite's loop. A kind added to the type without one does not compile here: the
 * kernel gate never lets a kind through because nobody wrote its test (dep-steering is a read deny: no write test).
 */
function assertJudged(m: PathMatch): void {
  switch (m) {
    case 'literal':
    case 'entry':
    case 'subpath':
    case 'prefix':
    case 'steering':
    case 'dep-steering':
    case 'dotgit-any':
    case 'worktree-guard':
    case 'worktree-gitdir':
      return;
  }
  const unhandled: never = m;
  throw new TypeError(`#supervisor: deniedWrite has no test for match ${String(unhandled)}`);
}

/**
 * Is `p` under one of the deny entries? Returns the matching entry. Tested at the lexical path, at realpathLoose and
 * (Aegis H1) at realpathFollow — where the write LANDS, a dangling symlink followed — so `x -> .claude/settings.json`
 * with no settings file yet is denied like the file itself. A path whose symlinks cannot be followed (a loop, an
 * unreadable component) is denied outright: the first entry, else a synthetic `settings` literal. On darwin each of the
 * three is tested in every alias form, and so is each entry (`/System/Volumes/Data/…` opens the same file), and a path
 * whose place no text tells (a file by inode, too many alias prefixes) is denied outright too, before any file-system call when `p` itself says so.
 * So is one that spends `steps`, the request's budget (policy.ts ResolveSteps): links make a short path cost as much as
 * a long one. A caller with a path an agent chose bounds its length first (tooLongToOpen).
 */
export function deniedWrite(p: string, deny: readonly PolicyPath[], platform: string = process.platform, steps: ResolveSteps = new ResolveSteps()): PolicyPath | null {
  const fold = denyFold(platform);
  const outright = (): PolicyPath => deny.find((d) => d.match === 'steering') ?? deny[0] ?? { path: path.resolve(p), match: 'literal', class: 'settings' };
  const abs = path.resolve(p);
  if (placeUnknown(abs, platform)) return outright();
  const forms = new Set<string>();
  for (const f of aliasForms(abs, platform).forms) {
    let lands: string;
    let real: string;
    try {
      lands = realpathFollow(f, steps);
      real = realpathLoose(f, steps);
    } catch (e) {
      if (e instanceof UnresolvablePath) return outright();
      throw e;
    }
    for (const x of [f, real, lands]) {
      if (placeUnknown(x, platform)) return outright(); // linked to by inode
      for (const y of aliasForms(x, platform).forms) forms.add(y);
    }
  }
  const entries = deny.flatMap((d) => aliasForms(d.path, platform).forms.map((x) => ({ d, dp: fold(x) })));
  for (const raw of forms) {
    const cand = fold(raw);
    for (const { d, dp } of entries) {
      if ((d.match === 'literal' || d.match === 'entry') && cand === dp) return d; // an entry is judged as a literal (policy.ts PathMatch)
      if (d.match === 'subpath' && (cand === dp || cand.startsWith(dp.endsWith(path.sep) ? dp : dp + path.sep))) return d;
      if (d.match === 'prefix' && cand.startsWith(dp)) return d;
      // P8-D97 F3: the steering subtree (CLAUDE*.md files, anything in a .claude dir, any case) is auto-denied like the rest
      if (d.match === 'steering' && cand.startsWith(dp.endsWith(path.sep) ? dp : dp + path.sep) && isSteering(cand.slice(dp.length))) return d;
      // Aegis round 2 M5: an entry named .git at any depth below a root (any case)
      if (d.match === 'dotgit-any' && cand.startsWith(dp.endsWith(path.sep) ? dp : dp + path.sep) && path.basename(cand).toLowerCase() === '.git') return d;
      // #git-verbs: a kernel worktree's entry, .git pointer and .mcp.json; a worktree git dir's entry and config pointers
      if ((d.match === 'worktree-guard' || d.match === 'worktree-gitdir') && cand.startsWith(dp.endsWith(path.sep) ? dp : dp + path.sep)) {
        const parts = cand.slice(dp.length).split(path.sep === '/' ? '/' : /[\\/]/).filter(Boolean).map((x) => x.toLowerCase()); // a backslash is a character of a name on POSIX
        if (parts.length === 1) return d;
        if (parts.length === 2 && (d.match === 'worktree-guard' ? ['.git', '.mcp.json'] : ['commondir', 'gitdir', 'config.worktree']).includes(parts[1]!)) return d;
      }
      assertJudged(d.match);
    }
  }
  return null;
}

type Deny = Extract<PermissionPlan, { kind: 'auto-deny' }>;

export function composePermission(req: PermissionRequestIn, ctx: PermissionContext, platform: string = process.platform): PermissionPlan {
  const plan = compose(req, ctx, platform);
  if (plan.kind !== 'card') return plan;
  const abs = typeof plan.detail.path === 'string' ? plan.detail.path : '';
  return { ...plan, flags: nameFlags(abs, ctx.repo, req.toolName, ...(plan.detail.cwd !== undefined ? [ctx.cwd] : [])) };
}

function compose(req: PermissionRequestIn, ctx: PermissionContext, platform: string): PermissionPlan {
  const h = inputHash(req.input);
  const tool = req.toolName;
  const inp = req.input;
  const deny = (why: AutoDenyWhy, message: string, extra: { denyClass?: string } = {}): Deny => ({ kind: 'auto-deny', why, message, inputHash: h, ...extra });
  const detail: Record<string, unknown> = { tool, toolUseId: req.toolUseId, requestId: req.requestId, inputHash: h, repo: ctx.repo };
  const repoLine = cardLine`repo: ${agentText('repo', ctx.repo)}`;
  if (tool === 'AskUserQuestion') {
    const qs = askQuestions(inp);
    if (typeof qs === 'string') return deny('bad-input', `AskUserQuestion: ${qs}`);
    // Aegis C1: the questions are STRUCTURED card detail (inside contentHash); the GUI builds its picker from the
    // `ask-user` block node carrying this exact detail, verified against contentHash — never from display text
    detail.questions = qs;
    detail.maxAnswerChars = ASK_MAX_ANSWER_CHARS;
    const lines = [`The session asks you ${qs.length === 1 ? 'a question' : `${qs.length} questions`}`, ...repoLine, ...askLines(qs), 'answer: pick an option or type your own answer for each question.'];
    if (size(lines) > MAX_CARD_CHARS) return deny('too-large', 'the questions are too large to show in full on a card');
    const c = card('ask-user', ASK_USER_DECISIONS, detail, h, lines) as Extract<PermissionPlan, { kind: 'card' }>;
    const children = [...((c.block.children as unknown[]) ?? []), { type: 'ask-user', detail: structuredClone(detail) }];
    return { ...c, block: { ...c.block, children }, questions: qs };
  }
  if (tool === 'ExitPlanMode') {
    const plan = s(inp.plan);
    if (inp.plan !== undefined && plan === null) return deny('bad-input', 'ExitPlanMode plan must be text');
    const att = plan === null && ctx.planText && cps(ctx.planText.text) <= MAX_ATTACHED_PLAN_CHARS ? ctx.planText : null;
    if (att) detail.planHash = `sha256:${createHash('sha256').update(att.text, 'utf8').digest('hex')}`;
    const planLines =
      plan !== null
        ? full('plan', plan)
        : att
          ? [`(the plan text is not in the request; shown ${att.source === 'plan-file' ? 'from a Write the session requested (it may not have run)' : "from the session's ExitPlanMode tool use"})`, ...full('plan', att.text)]
          : ['(the plan text is not in the request)'];
    const lines = ['The session proposes a plan', ...repoLine, ...planLines, ...rest(inp, ['plan']), 'approve-plan: the session leaves plan mode. reject: it stays, with your note.'];
    if (size(lines) > MAX_CARD_CHARS) return deny('too-large', 'the plan is too large to show in full on a card');
    return card('plan', PLAN_DECISIONS, detail, h, lines);
  }
  const pathKey = PATH_TOOLS[tool];
  let pathLine: string[] = [];
  let shownPath = '';
  if (pathKey !== undefined) {
    const raw = s(inp[pathKey]);
    if (raw === null || raw === '' || raw.includes('\0')) return deny('no-path', `${tool} needs a ${pathKey}`);
    const abs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(ctx.cwd, raw);
    // before deniedWrite, which resolves the whole path; it also comes before the room's gate, so it wins over a lease line
    if (tooLongToOpen(abs)) return deny('path-too-long', PATH_TOO_LONG_LINE);
    const steps = ctx.steps ?? new ResolveSteps();
    const d = deniedWrite(abs, ctx.denyWrite, platform, steps);
    if (steps.spent) return deny('path-unresolved', PATH_UNRESOLVED_LINE);
    if (d) return deny('deny-write', `Gnomon's session policy denies writes there (${d.class})`, { denyClass: d.class });
    pathLine = cardLine`path: ${agentText('path', abs)}`;
    shownPath = pathLine.length === 1 ? abs : 'the path above';
    detail.path = abs;
  }
  let body: string[];
  // a command runs in the cwd: named (and hashed, detail.cwd) only when it is not the folder on the `repo:` line
  const elsewhere = (tool === 'Bash' || tool === 'PowerShell') && path.resolve(ctx.cwd) !== path.resolve(ctx.repo);
  const runsIn = elsewhere ? cardLine`runs in: ${agentText('folder', ctx.cwd)}` : [];
  if (elsewhere) detail.cwd = ctx.cwd;
  if (tool === 'Bash') {
    if (typeof inp.command !== 'string') return deny('bad-input', 'Bash command must be text');
    // Aegis A1: a request to run outside the session sandbox is never a card
    if (inp.dangerouslyDisableSandbox !== undefined && inp.dangerouslyDisableSandbox !== false) return deny('sandbox-escape', 'Gnomon sessions never run commands outside the sandbox');
    body = [...runsIn, ...full('command', inp.command), ...rest(inp, ['command']), 'always: the rule pins this exact command text, not what it runs (a script or binary it calls can change).'];
  } else if (tool === 'Edit') {
    if (typeof inp.old_string !== 'string' || typeof inp.new_string !== 'string') return deny('bad-input', 'Edit old_string and new_string must be text');
    body = [...pathLine, ...full('old', inp.old_string), ...full('new', inp.new_string), ...rest(inp, ['file_path', 'old_string', 'new_string'])];
  } else if (tool === 'MultiEdit') {
    const edits = inp.edits;
    if (!Array.isArray(edits) || edits.length === 0) return deny('bad-input', 'MultiEdit edits must be a non-empty list');
    body = [...pathLine, `${edits.length} edit(s)`];
    for (const [i, e] of edits.entries()) {
      const o = e !== null && typeof e === 'object' && !Array.isArray(e) ? (e as Record<string, unknown>) : null;
      if (!o || typeof o.old_string !== 'string' || typeof o.new_string !== 'string') return deny('bad-input', `MultiEdit edit ${i + 1} needs text old_string and new_string`);
      body.push(`edit ${i + 1} of ${edits.length} on ${shownPath}`, ...full('old', o.old_string), ...full('new', o.new_string), ...rest(o, ['old_string', 'new_string']));
    }
    body.push(...rest(inp, ['file_path', 'edits']));
  } else if (tool === 'NotebookEdit') {
    if (inp.new_source !== undefined && typeof inp.new_source !== 'string') return deny('bad-input', 'NotebookEdit new_source must be text');
    body = [...pathLine, ...(typeof inp.new_source === 'string' ? full('cell source', inp.new_source) : []), ...rest(inp, ['notebook_path', 'new_source'])];
  } else if (tool === 'Write') {
    if (typeof inp.content !== 'string') return deny('bad-input', 'Write content must be text');
    const content = inp.content;
    const ex = cap(content, WRITE_EXCERPT_CHARS);
    body = [
      ...pathLine,
      `${Buffer.byteLength(content, 'utf8')} bytes · inputHash ${h}`,
      ex.cut ? `Only an excerpt is shown: the first ${WRITE_EXCERPT_CHARS} characters. The full content is pinned by the inputHash.` : 'Only an excerpt is shown when the content is long; this content is shown in full, pinned by the inputHash.',
      ...fieldLines('excerpt', ex.text),
      ...rest(inp, ['file_path', 'content']),
    ];
  } else {
    body = [...pathLine, ...runsIn, ...rest(inp, pathKey ? [pathKey] : [])];
    if (!Object.keys(inp).length) body.push('(no input)');
  }
  // the title is one line; an unclean tool name is fenced under the repo line, so a line the supervisor adds under the title splits no fence
  const [title, ...toolFence] = cardLine`The session asks to run ${agentText('tool', tool)}`;
  const lines = [title!, ...repoLine, ...toolFence, ...body];
  if (size(lines) > MAX_CARD_CHARS) return deny('too-large', `the ${tool} request is too large to show in full on a card`);
  // TD-2026-10-20-294: a Bash command that is ONE literal simple command offers prefix-scoped always choices (its
  // first two argv words, and its first three (Aegis 2026-10-23, TD-2026-10-23-939 follow-up), each only when
  // #prefix-policy allows it; never one word) as STRUCTURED detail inside contentHash, plus a {type:'bash-prefix', detail} block node the
  // GUI verifies (like ask-user); the broker re-checks any prefix against the same simpleArgv rule
  const argv = tool === 'Bash' && typeof inp.command === 'string' ? simpleArgv(inp.command) : null;
  // Aegis H1: only prefixes #prefix-policy passes are offered (never one word, never an interpreter/runner, git
  // read-ish subcommands only); the broker and the rule fold re-check the same policy
  const offered = argv ? [2, 3].filter((n) => argv.length >= n).map((n) => argv.slice(0, n)).filter((p) => prefixRefusal(p) === null) : [];
  if (offered.length) {
    detail.prefixOptions = offered;
    const c = card('permission', PERMISSION_DECISIONS, detail, h, lines) as Extract<PermissionPlan, { kind: 'card' }>;
    const children = [...((c.block.children as unknown[]) ?? []), { type: 'bash-prefix', detail: structuredClone(detail) }];
    return { ...c, block: { ...c.block, children } };
  }
  return card('permission', PERMISSION_DECISIONS, detail, h, lines);
}

/** The scoped `always` choices an edit card may offer (TD-2026-10-23-939 follow-up, Aegis 2026-10-23). */
export const EDIT_SCOPE_KINDS: readonly ('file' | 'repo-edits')[] = Object.freeze(['file', 'repo-edits'] as const);

/**
 * An edit card the auto-edits pass would allow (the supervisor checked it) offers scoped `always` choices: detail.editScopes
 * and detail.editPath (the pass's resolved path) INSIDE contentHash, plus a {type:'edit-scope', detail} block node the GUI
 * verifies, like bash-prefix. The broker takes {kind:'file'|'repo-edits'} only on a card that offers it.
 */
export function withEditScopes<P extends { detail: Record<string, unknown>; block: Record<string, unknown> }>(plan: P, editPath: string, kinds: readonly ('file' | 'repo-edits')[]): P {
  const detail = { ...plan.detail, editScopes: [...kinds], editPath };
  const children = [...((plan.block.children as unknown[]) ?? []), { type: 'edit-scope', detail: structuredClone(detail) }];
  return { ...plan, detail, block: { ...plan.block, children } };
}

const size = (lines: readonly string[]): number => lines.reduce((n, l) => n + l.length, 0);

/** Aegis C1: the display block is the install card's wrap of every logical line — never cut. */
function card(cardKind: CardKindP, decisions: readonly string[], detail: Record<string, unknown>, h: string, lines: string[]): PermissionPlan {
  return { kind: 'card', cardKind, decisions, detail, inputHash: h, lines, block: wrappedBlock(lines).block, flags: [] };
}

/** The card's outcome ⇒ the answer. Fail closed: only allow (permission) / approve-plan (plan) allow. */
export function answerFor(cardKind: CardKindP, decision: string, note?: string): { behavior: 'allow' } | { behavior: 'deny'; message: string } {
  // ask-user: the allow (with the validated answers) is built by the supervisor from parseAskAnswer; here only the deny
  if (cardKind === 'ask-user') return { behavior: 'deny', message: decision === 'answer' ? 'Denied: the answer could not be used.' : ASK_USER_NO_ANSWER };
  if (cardKind === 'permission' && (decision === 'allow' || decision === 'always')) return { behavior: 'allow' };
  if (cardKind === 'plan' && decision === 'approve-plan') return { behavior: 'allow' };
  if (cardKind === 'plan' && decision === 'reject') return { behavior: 'deny', message: note ? `The human rejected the plan: ${note}` : 'The human rejected the plan.' };
  if (decision === 'deny') return { behavior: 'deny', message: note ? `The human denied this: ${note}` : 'The human denied this tool use.' };
  return { behavior: 'deny', message: 'No approval was given (the request expired or was withdrawn).' };
}

/* ── ask-user (spec §3.4 ask-user: cached class; the answer is the human's) ── */

const LINE_BREAK = new RegExp("[\\r\\n\\u2028\\u2029]");
const oneLine = (t: string): boolean => !LINE_BREAK.test(t);
const cps = (t: string): number => Array.from(t).length;

/** Validate AskUserQuestion input.questions: the questions the kernel holds, or why not (fail closed: never cut). */
export function askQuestions(input: Record<string, unknown>): AskQuestion[] | string {
  // Aegis C1: a closed schema — any other key (at any level) is refused, never rendered
  const extra = (o: Record<string, unknown>, keys: readonly string[]): string | null => Object.keys(o).find((k) => !keys.includes(k)) ?? null;
  // Aegis M1 (2026-10-24): text the ONE display sanitizer flags (bidi, hidden or tag characters, controls) is refused,
  // fail closed, as table talk does: it would show altered on the card and could ride back inside the human's answer
  const flagged = (t: unknown): boolean => typeof t === 'string' && sanitizeDisplayText(t).flags.length > 0;
  if (extra(input, ASK_INPUT_KEYS) !== null) return 'unknown input key (only questions)';
  const q = input.questions;
  if (!Array.isArray(q) || q.length === 0) return 'questions must be a non-empty list';
  if (q.length > ASK_MAX_QUESTIONS) return `at most ${ASK_MAX_QUESTIONS} questions`;
  const out: AskQuestion[] = [];
  const seen = new Set<string>();
  for (const [i, raw] of q.entries()) {
    const o = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
    if (!o || typeof o.question !== 'string' || o.question.trim() === '') return `question ${i + 1} needs text`;
    if (extra(o, ASK_QUESTION_KEYS) !== null) return `question ${i + 1} has an unknown key`;
    if (!oneLine(o.question) || cps(o.question) > ASK_MAX_QUESTION_CHARS) return `question ${i + 1} must be one line of at most ${ASK_MAX_QUESTION_CHARS} characters`;
    if (seen.has(o.question)) return `question ${i + 1} repeats an earlier question`;
    if (flagged(o.question) || flagged(o.header)) return `question ${i + 1} has hidden, bidi or control characters`;
    seen.add(o.question);
    if (o.header !== undefined && (typeof o.header !== 'string' || !oneLine(o.header) || cps(o.header) > ASK_MAX_LABEL_CHARS)) return `question ${i + 1} header must be one short line`;
    if (o.multiSelect !== undefined && typeof o.multiSelect !== 'boolean') return `question ${i + 1} multiSelect must be true or false`;
    const opts = o.options === undefined ? [] : o.options;
    if (!Array.isArray(opts) || opts.length > ASK_MAX_OPTIONS) return `question ${i + 1} options must be a list of at most ${ASK_MAX_OPTIONS}`;
    const options: AskQuestion['options'] = [];
    for (const [j, op] of opts.entries()) {
      const p = op !== null && typeof op === 'object' && !Array.isArray(op) ? (op as Record<string, unknown>) : null;
      if (p && extra(p, ASK_OPTION_KEYS) !== null) return `question ${i + 1} option ${j + 1} has an unknown key`;
      if (!p || typeof p.label !== 'string' || p.label.trim() === '' || !oneLine(p.label) || cps(p.label) > ASK_MAX_LABEL_CHARS) return `question ${i + 1} option ${j + 1} needs a one-line label of at most ${ASK_MAX_LABEL_CHARS} characters`;
      if (p.description !== undefined && (typeof p.description !== 'string' || !oneLine(p.description) || cps(p.description) > ASK_MAX_TEXT_CHARS)) return `question ${i + 1} option ${j + 1} description must be one line of at most ${ASK_MAX_TEXT_CHARS} characters`;
      if (p.preview !== undefined && (typeof p.preview !== 'string' || p.preview.trim() === '' || p.preview.includes('\0') || cps(p.preview) > ASK_MAX_PREVIEW_CHARS)) return `question ${i + 1} option ${j + 1} preview must be text of at most ${ASK_MAX_PREVIEW_CHARS} characters`;
      if (options.some((x) => x.label === p.label)) return `question ${i + 1} option ${j + 1} repeats an earlier label`;
      if (flagged(p.label) || flagged(p.description) || flagged(p.preview)) return `question ${i + 1} option ${j + 1} has hidden, bidi or control characters`;
      options.push({ label: p.label, description: typeof p.description === 'string' ? p.description : null, ...(typeof p.preview === 'string' ? { preview: p.preview } : {}) });
    }
    out.push({ question: o.question, header: typeof o.header === 'string' ? o.header : null, options, multiSelect: o.multiSelect === true });
  }
  return out;
}

/**
 * The card lines of the questions: a FIXED line grammar (`question N: …`,
 * `option N.M: …`). Every value is one line under the wrap width, so no line
 * is ever continued, except a `preview N.M` field: multi-line, every line
 * fenced (fieldLines, Aegis L4). The GUI never parses these lines (its picker
 * reads the contentHash-verified detail); the kernel validates every answer
 * against the questions it holds.
 */
export function askLines(qs: readonly AskQuestion[]): string[] {
  const out: string[] = [];
  for (const [i, q] of qs.entries()) {
    const n = i + 1;
    out.push(`question ${n}: ${q.question}`);
    if (q.header) out.push(`header ${n}: ${q.header}`);
    if (q.multiSelect) out.push(`multi-select ${n}: yes`);
    for (const [j, o] of q.options.entries()) {
      out.push(`option ${n}.${j + 1}: ${o.label}`);
      if (o.description) out.push(`about ${n}.${j + 1}: ${o.description}`);
      if (o.preview !== undefined) out.push(...fieldLines(`preview ${n}.${j + 1}`, o.preview));
    }
  }
  return out;
}

/**
 * Aegis L2 (2026-10-24): the longest answer a question can take. One pick: ASK_MAX_ANSWER_CHARS (a label is shorter).
 * Many: every label joined with ', ', then ', ' and an Other text of ASK_MAX_ANSWER_CHARS (the GUI's composition), so a
 * full multi-select answer is never refused.
 */
export function askAnswerCap(q: AskQuestion): number {
  if (!q.multiSelect) return ASK_MAX_ANSWER_CHARS;
  return q.options.reduce((n, o) => n + cps(o.label) + 2, 0) + ASK_MAX_ANSWER_CHARS;
}

/**
 * Aegis L2: the approve-note cap of an ask-user card (the broker's maxNoteChars), sized so the longest note the
 * questions admit always fits: the JSON {answers} form with every question text and its askAnswerCap, at the worst
 * JSON.stringify expansion (6 UTF-16 units per code point: a control or lone surrogate as \uXXXX), plus framing.
 * Never below ASK_BASE_NOTE_CHARS. With the schema bounds (8 questions, 16 options) it stays under 300k units, far
 * inside the transport's 4 MiB frame.
 */
export function askNoteCap(qs: readonly AskQuestion[]): number {
  const worst = qs.reduce((n, q) => n + 6 * (cps(q.question) + askAnswerCap(q)) + 8, 16);
  return Math.max(ASK_BASE_NOTE_CHARS, worst);
}

/**
 * The human's answer note ⇒ `answers` keyed by the kernel-held question text,
 * or why it is refused. One question: the plain note text (or the JSON form).
 * Several: JSON `{answers:{<question text>: <answer>}}` naming EXACTLY the
 * held questions. Each answer is non-empty text of at most ASK_MAX_ANSWER_CHARS.
 */
export function parseAskAnswer(qs: readonly AskQuestion[], note: unknown): { answers: Record<string, string> } | { error: string } {
  if (typeof note !== 'string' || note.trim() === '') return { error: 'an answer needs a note: the answer text, or JSON {answers:{question: answer}}' };
  let obj: Record<string, unknown> | null = null;
  const t = note.trim();
  if (t.startsWith('{')) {
    try {
      const v = JSON.parse(t) as unknown;
      if (v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 1 && 'answers' in v) {
        const a = (v as { answers: unknown }).answers;
        if (a === null || typeof a !== 'object' || Array.isArray(a)) return { error: 'answers must be an object {question: answer}' };
        obj = a as Record<string, unknown>;
      }
    } catch {
      /* not JSON: plain text */
    }
  }
  if (obj === null) {
    if (qs.length !== 1) return { error: `this card asks ${qs.length} questions: answer with JSON {answers:{question: answer}}` };
    obj = Object.create(null) as Record<string, unknown>;
    obj[qs[0]!.question] = note; // null prototype: a question named __proto__ is an ordinary key (Aegis L1)
  }
  const want = new Set(qs.map((q) => q.question));
  const keys = Object.keys(obj);
  const extra = keys.filter((k) => !want.has(k));
  const missing = [...want].filter((k) => !Object.hasOwn(obj!, k));
  if (extra.length || missing.length) return { error: `the answer keys must be exactly the card's questions (${extra.length} unknown, ${missing.length} missing)` };
  const answers = Object.create(null) as Record<string, string>;
  for (const q of qs) {
    const a = obj[q.question];
    const capQ = askAnswerCap(q);
    if (typeof a !== 'string' || a.trim() === '' || cps(a) > capQ) return { error: `each answer must be non-empty text of at most ${capQ} characters` };
    answers[q.question] = a;
  }
  return { answers };
}

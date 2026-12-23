/**
 * @symbol #gui-checkpoint-review
 *
 * #gui-checkpoint-review (8.2.4 taint arc C8; Luna luna-824-taint-wording.md §6, A1, A4; founder TD-2026-12-01-726).
 * PURE, no DOM. The `session-reset` card unfolded over the chat (the loop-trust-unfolded pattern): the kernel's facts
 * (your messages, files changed, steers later work, tasks), Claude's five notes the human edits in one data box, the
 * instruction-like marks the kernel found, the count line, the preview of the new session's first message, and the
 * foot (Restart from this, Back) with its states.
 *
 * The model is the answer of request.session.reset{hsid, via:'checkpoint', notes?, include?} with no shownHash (a
 * preview). Restart sends the same with shownHash = the seedHash on screen (one press, Luna A4). Display only: the
 * kernel recomposes the seed and refuses CAS_LOST seed-changed when what was shown is not what it would send.
 */
import { CHECKPOINT_NOTE_CAPS, CHECKPOINT_SECTIONS } from '@a-company/gnomon-contracts';
import { localHm } from './clock.js';

export type NoteKey = keyof typeof CHECKPOINT_NOTE_CAPS;
export const NOTE_FIELDS: ReadonlyArray<{ key: NoteKey; label: string }> = [
  { key: 'goal', label: 'goal' },
  { key: 'done', label: 'done' },
  { key: 'state', label: 'in progress' },
  { key: 'next', label: 'next' },
  { key: 'open_questions', label: 'open questions' },
];
export const NOTE_CAPS: Readonly<Record<NoteKey, number>> = CHECKPOINT_NOTE_CAPS;
export type SectionKey = (typeof CHECKPOINT_SECTIONS)[number];

export interface Span {
  start: number;
  end: number;
  why: string;
}
export interface Marked {
  text: string;
  spans: Span[];
  stripped: number[];
}
export interface ReviewFile {
  path: Marked;
  added: number | null;
  removed: number | null;
  untracked: boolean;
  binary: boolean;
  mark: 'after' | 'before' | 'elsewhere';
}
export interface ReviewModel {
  hsid: string;
  phase: 'writing' | 'ready' | 'timeout' | 'bad-input' | 'ended';
  startedAt: string | null;
  waitMs: number;
  messages: Array<{ at: string | null; text: string; voice: boolean }>;
  dropped: number;
  files: ReviewFile[];
  filesMore: number;
  todos: Array<{ content: Marked; status: string; after: boolean }>;
  todosMore: number;
  taskIds: string[];
  steering: Array<{ kind: string; ref: Marked; after: boolean }>;
  steeringMore: number;
  diffs: Record<string, string>;
  notes: Record<NoteKey, string>;
  noteSpans: Partial<Record<NoteKey, Marked>>;
  include: SectionKey[];
  seed: string;
  seedHash: string;
  flagged: number;
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const nat = (v: unknown): number => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0);
/** The seed and the human's own messages are never cut: the page says `exactly`, and the 4 MiB reply frame bounds them. */
const whole = (v: unknown): string => (typeof v === 'string' ? v : '');
const s = (v: unknown, max = 100_000): string => (typeof v === 'string' ? v.slice(0, max) : '');

/** A {text, spans, stripped} from the kernel, kept only when every span lies inside the text (else unmarked text). */
export function markedOf(v: unknown): Marked {
  if (typeof v === 'string') return { text: v, spans: [], stripped: [] };
  if (!isObj(v)) return { text: '', spans: [], stripped: [] };
  const text = s(v.text);
  const spans = (Array.isArray(v.spans) ? v.spans : [])
    .filter(isObj)
    .map((x) => ({ start: nat(x.start), end: nat(x.end), why: s(x.why, 200) || 'reads like an instruction' }))
    .filter((x) => x.end > x.start && x.end <= text.length)
    .sort((a, b) => a.start - b.start)
    .filter((x, i, a) => i === 0 || x.start >= a[i - 1]!.end);
  const stripped = (Array.isArray(v.stripped) ? v.stripped : []).map(nat).filter((n) => n <= text.length);
  return { text, spans, stripped: [...new Set(stripped)].sort((a, b) => a - b) };
}

/** The preview answer as the view reads it, or null (not a review model). */
export function parseReview(v: unknown): ReviewModel | null {
  if (!isObj(v) || typeof v.hsid !== 'string' || typeof v.seedHash !== 'string') return null;
  const phase = (['writing', 'ready', 'timeout', 'bad-input', 'ended'] as const).find((p) => p === v.phase) ?? 'ready';
  const f = isObj(v.facts) ? v.facts : {};
  const arr = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
  const notes0 = isObj(v.notes) ? v.notes : isObj(v.draft) ? v.draft : {};
  const notes = Object.fromEntries(NOTE_FIELDS.map(({ key }) => [key, s(notes0[key], 10_000)])) as Record<NoteKey, string>;
  const ns = isObj(v.noteSpans) ? v.noteSpans : {};
  const noteSpans: Partial<Record<NoteKey, Marked>> = {};
  for (const { key } of NOTE_FIELDS) if (ns[key] !== undefined) noteSpans[key] = markedOf(ns[key]);
  const include = arr(v.include).filter((x): x is SectionKey => (CHECKPOINT_SECTIONS as readonly unknown[]).includes(x));
  const diffs: Record<string, string> = {};
  if (isObj(v.diffs)) for (const [k, d] of Object.entries(v.diffs)) if (typeof d === 'string') diffs[k] = d.slice(0, 200_000);
  return {
    hsid: v.hsid,
    phase,
    startedAt: typeof v.startedAt === 'string' ? v.startedAt : null,
    waitMs: nat(v.waitMs),
    messages: arr(f.messages).filter(isObj).map((m) => ({ at: typeof m.at === 'string' ? m.at : null, text: whole(m.text), voice: m.voice === true || m.voice === 'voice' })),
    dropped: arr(f.dropped).length,
    files: arr(f.files).filter(isObj).map((x) => ({ path: markedOf(x.path), added: typeof x.added === 'number' ? x.added : null, removed: typeof x.removed === 'number' ? x.removed : null, untracked: x.untracked === true, binary: x.binary === true || x.added === null, mark: x.mark === 'after' || x.mark === 'before' ? x.mark : 'elsewhere' } as ReviewFile)),
    filesMore: nat(f.filesMore),
    todos: arr(f.todos).filter(isObj).map((t) => ({ content: markedOf(t.content), status: s(t.status, 32) || 'pending', after: t.afterOutside === true })),
    todosMore: nat(f.todosMore),
    taskIds: arr(f.paradigmTaskIds).map((x) => markedOf(x).text).filter(Boolean),
    steering: arr(f.steering).filter(isObj).map((t) => ({ kind: s(t.kind, 32), ref: markedOf(t.ref), after: t.afterOutside === true })),
    steeringMore: nat(f.steeringMore),
    diffs,
    notes,
    noteSpans,
    include: include.length ? include : ['messages', 'files', 'tasks'],
    seed: whole(v.seed),
    seedHash: v.seedHash,
    flagged: nat(v.flagged),
  };
}

/* ── words ─────────────────────────────────────────────────────────────────────────────────────────────────────── */

/** Mika 824 S18 (luna 825): the rail title is cut at this many characters in the review's h2. */
export const REVIEW_TITLE_CUT = 32;
/**
 * Mika 824 S18, luna 825 S18a-d: the checkpoint review's h2 `<rail title>: restart from a checkpoint` (the title cut at
 * 32 with …, so the verb survives any cut; the whole title in title=), the section's aria-label `Restart from a
 * checkpoint: <whole title>`; no title: `This session: restart from a checkpoint`.
 */
export function reviewTitle(whole: string): { text: string; title: string | null; label: string } {
  const w = whole.trim();
  if (!w) return { text: 'This session: restart from a checkpoint', title: null, label: 'Restart from a checkpoint' };
  const cs = [...w];
  const shown = cs.length > REVIEW_TITLE_CUT ? `${cs.slice(0, REVIEW_TITLE_CUT - 1).join('')}…` : w;
  return { text: `${shown}: restart from a checkpoint`, title: w, label: `Restart from a checkpoint: ${w}` };
}

export const REVIEW = Object.freeze({
  meta: 'a new session starts from what you keep here · this session stops when it starts · the outside text stays out',
  countTitle: 'Gnomon marks text that reads like instructions to a model: role tags, phrases addressed to a model, commands, links, encoded text, secret names and paths outside the repo. It can’t catch everything, so read Claude’s notes yourself.',
  none: 'no passages flagged',
  next: 'Next ↓',
  prev: 'Previous ↑',
  leaveOut: 'Leave out',
  putBack: 'Put back',
  dropped: (n: number) => `${n} ${n === 1 ? 'message' : 'messages'} left out: ${n === 1 ? 'its text' : 'their text'} didn’t match what you sent.`,
  filesFoot: 'The new session can read every file here as it is now. The ones written after outside text are worth a look.',
  notesHead: 'Claude’s notes · you can edit them',
  dataLabel: 'data',
  writing: 'Claude is writing its notes…',
  writingWhy: 'Gnomon asked Claude to write down the goal, what’s done, what’s in progress, what’s next and its questions. You’ll read and edit them here.',
  timeout: 'Claude didn’t write its notes within 3 minutes. Write your own here, or go back.',
  badInput: 'Claude’s notes didn’t arrive in a form Gnomon could use. Write your own here, or go back.',
  previewHead: 'preview · the new session’s first message, exactly',
  previewBusy: 'preview · updating…',
  restartTouch: 'Restart from this · Touch ID',
  back: 'Back',
  backDesc: 'Back to Continue, Rewind or Restart. Your edits are kept.',
  presenceTouch: 'Restart takes Touch ID or your password · never by voice or by another agent',
  stops: 'This session stops once the new one starts.',
  waitNotes: 'waiting for Claude’s notes',
  strippedTitle: 'invisible characters were removed here',
  markWords: { after: 'written after outside text', before: 'written before outside text', elsewhere: 'changed by a command or elsewhere' } as Readonly<Record<string, string>>,
});

export const SECTION_HEAD: Readonly<Record<SectionKey, string>> = Object.freeze({ messages: 'your messages', files: 'files changed', steering: 'steers later work', tasks: 'tasks' });

/**
 * The short card's face and k-line (S18 as the review's h2, Mika 825: `<name cut at 32>: restart from a checkpoint` on
 * the face, the whole title in title=; `ready to review · 2 flagged`).
 */
export function shortCard(name: string, m: Pick<ReviewModel, 'phase' | 'flagged'> | null): { text: string; title: string; kLine: string } {
  const writing = !m || m.phase === 'writing';
  const t = reviewTitle(name);
  return { text: t.text, title: t.title ?? t.text, kLine: writing ? REVIEW.writing : `ready to review${m.flagged ? ` · ${m.flagged} flagged` : ''}` };
}

/** Luna §6 count line: `3 passages read like instructions` or `no passages flagged`. */
export function countLine(n: number): string {
  return n === 0 ? REVIEW.none : `${n} ${n === 1 ? 'passage reads' : 'passages read'} like instructions`;
}

/** A number with a narrow no-break space between thousands (`1 412`). */
export const groupN = (n: number): string => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

/** Luna §6: the character count, only past 90% of the cap (`1 412 of 1 500`; over it `… · too long`). Code points. */
export function charCount(text: string, cap: number): { text: string; over: boolean } | null {
  const n = [...text].length;
  if (n <= cap * 0.9) return null;
  return { text: `${groupN(n)} of ${groupN(cap)}${n > cap ? ' · too long' : ''}`, over: n > cap };
}

/** The first note over its cap, or null. */
export function overCap(notes: Readonly<Record<NoteKey, string>>): { key: NoteKey; label: string } | null {
  for (const f of NOTE_FIELDS) if ([...(notes[f.key] ?? '')].length > NOTE_CAPS[f.key]) return f;
  return null;
}

/** `+12 −3`, `new file`, `binary`. */
export function fileStat(f: ReviewFile): string {
  if (f.binary) return 'binary';
  if (f.untracked) return 'new file';
  return `+${f.added ?? 0} −${f.removed ?? 0}`;
}

/** Luna §6: files written after outside text first, then the rest in the kernel's order. */
export function orderedFiles(files: readonly ReviewFile[]): ReviewFile[] {
  return [...files.filter((f) => f.mark === 'after'), ...files.filter((f) => f.mark !== 'after')];
}

/** One section head: `your messages · 6`. */
export function sectionHead(k: SectionKey, m: ReviewModel): string {
  const n = k === 'messages' ? m.messages.length : k === 'files' ? m.files.length + m.filesMore : k === 'tasks' ? m.todos.length + m.todosMore : m.steering.length + m.steeringMore;
  return `${SECTION_HEAD[k]} · ${n}`;
}

/** A section the human left out folds to its head: `your messages · left out`. */
export const leftOutHead = (k: SectionKey): string => `${SECTION_HEAD[k]} · left out`;

export interface Segment {
  text: string;
  /** the reason(s) the passage is flagged */
  why?: string;
  /** invisible characters were removed just before this segment */
  stripped?: boolean;
}

/** Text cut into plain and flagged segments, with the stripped points (`¦`) as their own empty segments. */
export function segments(m: Marked): Segment[] {
  const cuts = new Set<number>([0, m.text.length, ...m.stripped]);
  for (const sp of m.spans) {
    cuts.add(sp.start);
    cuts.add(sp.end);
  }
  const at = [...cuts].sort((a, b) => a - b);
  const out: Segment[] = [];
  for (let i = 0; i < at.length; i++) {
    const a = at[i]!;
    if (m.stripped.includes(a)) out.push({ text: '', stripped: true });
    const b = at[i + 1];
    if (b === undefined || b === a) continue;
    const sp = m.spans.find((x) => x.start <= a && b <= x.end);
    out.push({ text: m.text.slice(a, b), ...(sp ? { why: sp.why } : {}) });
  }
  return out;
}

/** The review clock (`0:42`, tabular in CSS). */
export function writingClock(startedAt: string | null, now: number): string {
  const t = startedAt ? Date.parse(startedAt) : NaN;
  const secs = Number.isFinite(t) ? Math.max(0, Math.floor((now - t) / 1000)) : 0;
  return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
}

export type FootState =
  | { kind: 'ready' }
  | { kind: 'writing' }
  | { kind: 'presence' }
  | { kind: 'starting' }
  | { kind: 'seed-changed' }
  | { kind: 'too-long'; label: string }
  | { kind: 'failed'; reason: string };

/** Luna §6 foot: the Restart key (its words, disabled, busy) and the line under it. Its card is hand-only, so the kernel never takes a click for it, one-click approving on or off. */
export function foot(st: FootState, o: { over: { label: string } | null }): { key: string; disabled: boolean; busy: boolean; note: string | null; presence: string } {
  const key = REVIEW.restartTouch;
  const presence = REVIEW.presenceTouch;
  if (o.over && st.kind !== 'starting') return { key, disabled: true, busy: false, note: `Restart waits: ${o.over.label} is over its length.`, presence };
  switch (st.kind) {
    case 'writing':
      return { key, disabled: true, busy: false, note: REVIEW.waitNotes, presence };
    case 'presence':
      return { key, disabled: true, busy: false, note: 'waiting for Touch ID…', presence };
    case 'starting':
      return { key, disabled: true, busy: true, note: 'starting the new session…', presence };
    case 'seed-changed':
      return { key, disabled: false, busy: false, note: 'Not restarted: what you see changed before Gnomon sent it. Look it over again, then restart.', presence };
    case 'too-long':
      return { key, disabled: true, busy: false, note: `Restart waits: ${st.label} is over its length.`, presence };
    case 'failed':
      return { key, disabled: false, busy: false, note: `The new session didn’t start: ${st.reason}. This session is still here.`, presence };
    default:
      return { key, disabled: false, busy: false, note: null, presence };
  }
}

/** The request the view sends: a preview (no shownHash) or the Restart (with it). Notes and include only when changed. */
export function resetRequest(hsid: string, o: { notes: Record<NoteKey, string> | null; include: readonly SectionKey[] | null; shownHash?: string; reviewed?: ReadonlyArray<{ repo: string; root: string; path: string; postHash: string }> }): { kind: string; payload: Record<string, unknown> } {
  // #gui-file-review (Luna D9 §6b): the ticked files ride the preview (they fold into seedHash) and the Restart
  const reviewed = o.reviewed?.length ? { reviewed: o.reviewed.map((t) => ({ repo: t.repo, root: t.root, path: t.path, postHash: t.postHash })) } : {};
  return { kind: 'request.session.reset', payload: { hsid, via: 'checkpoint', ...(o.notes ? { notes: o.notes } : {}), ...(o.include ? { include: [...o.include] } : {}), ...reviewed, ...(o.shownHash ? { shownHash: o.shownHash } : {}) } };
}

/** A refusal of the Restart as the foot's state. */
export function refusalState(code: string, data: unknown, message: string): FootState {
  const d = isObj(data) ? data : {};
  if (code === 'CAS_LOST') return { kind: 'seed-changed' };
  if (d.why === 'too-long') return { kind: 'too-long', label: typeof d.field === 'string' ? d.field : 'a note' };
  return { kind: 'failed', reason: message.replace(/\.$/, '') || code };
}

/** One message's gutter: local time, then `you` or `you · voice`. */
export function messageWho(m: { at: string | null; voice: boolean }): { time: string; who: string } {
  return { time: localHm(m.at), who: m.voice ? 'you · voice' : 'you' };
}

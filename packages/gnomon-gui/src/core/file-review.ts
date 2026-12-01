/**
 * @symbol #gui-file-review
 *
 * #gui-file-review (Gnomon 8.2.4 D9; Luna's luna-824-d9-wording.md §6). PURE, no DOM. The review of files (and Paradigm
 * entries) a session wrote after outside text came in:
 *
 *   - §6a the review view "Files written after outside text": request.file.marks{repo?} read as rows (each file's diff,
 *         each Paradigm entry's text, founder ruling: shown before it can be reviewed), the head, the foot and the states
 *         keyed on the refusal's `why` (never its raw text).
 *   - §6b the per-file ticks in the checkpoint review (request.session.reset{reviewed[]}).
 *   - §6c the rewind since-note's line.
 *
 * Display only: request.file.review{items, shownHash} and request.paradigm.review{items} are the kernel's, which re-hashes
 * every file and refuses what changed since it was shown. GUI copy says "reviewed", never cleared, retired or trusted.
 */
import { localHm } from './clock.js';

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, max = 4096): string | null => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : null);
const ISO = (v: unknown): string | null => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : null);

export interface MarkFile {
  repo: string;
  root: string | null;
  path: string;
  postHash: string | null;
  hsid: string;
  at: string | null;
  diff: string;
  untracked: boolean;
  added: number;
  removed: number;
  /** the kernel cut the diff (`… (cut)`) */
  cut: boolean;
  /** a file in Claude's memory dir (repo `memory:<dir>`) */
  memory: string | null;
}
export interface MarkEntry {
  repo: string;
  op: string;
  id: string;
  idKnown: boolean;
  hsid: string;
  at: string | null;
  /** the entry's text, as outside text (founder ruling), or null with textWhy */
  text: { body: string; truncated: boolean } | null;
  textWhy: string | null;
}
export interface Marks {
  files: MarkFile[];
  paradigm: MarkEntry[];
  shownHash: string | null;
}

/** +N −M of a unified diff (headers left out). */
export function diffStat(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const l of diff.split('\n')) {
    if (l.startsWith('+++') || l.startsWith('---')) continue;
    if (l.startsWith('+')) added++;
    else if (l.startsWith('-')) removed++;
  }
  return { added, removed };
}

/** request.file.marks's answer as the view reads it, or null. */
export function parseMarks(v: unknown): Marks | null {
  if (!isObj(v) || !Array.isArray(v.files)) return null;
  const files: MarkFile[] = [];
  for (const f of v.files.slice(0, 2000)) {
    if (!isObj(f)) continue;
    const repo = str(f.repo, 512);
    const path = str(f.path);
    const hsid = str(f.hsid, 128);
    if (!repo || !path || !hsid) continue;
    const diff = typeof f.diff === 'string' ? f.diff : '';
    const st = diffStat(diff);
    files.push({ repo, root: str(f.root), path, postHash: str(f.postHash, 128), hsid, at: ISO(f.lastAt) ?? ISO(f.at), diff, untracked: f.untracked === true, added: st.added, removed: st.removed, cut: /\n… \(cut\)$/.test(diff), memory: repo.startsWith('memory:') ? repo.slice(7) : null });
  }
  const paradigm: MarkEntry[] = [];
  for (const e of Array.isArray(v.paradigm) ? v.paradigm.slice(0, 2000) : []) {
    if (!isObj(e)) continue;
    const repo = str(e.repo, 512);
    const op = str(e.op, 64);
    const id = str(e.id, 256);
    const hsid = str(e.hsid, 128);
    if (!repo || !op || !id || !hsid) continue;
    const t = isObj(e.text) && e.text.frame === 'outside-text' && typeof e.text.body === 'string' ? { body: e.text.body, truncated: e.text.truncated === true } : null;
    paradigm.push({ repo, op, id, idKnown: e.idKnown === true, hsid, at: ISO(e.at), text: t, textWhy: t ? null : (str(e.textWhy, 32) ?? 'unreadable') });
  }
  return { files, paradigm, shownHash: str(v.shownHash, 128) };
}

/* ── §6a the view's words ─────────────────────────────────────────────────────────────────────────────────────── */

export const FR = Object.freeze({
  title: 'Files written after outside text',
  lead: 'A session wrote these after outside text came in. A session that reads one takes in the outside text too, and runs without network. Read each change; review it to clear it.',
  loading: 'Reading the changes…',
  reviewed: 'Reviewed',
  reviewing: 'Reviewing…',
  back: 'Back',
  close: 'Close',
  foldAt: 80,
  cutNote: 'the diff is too long to show whole',
  confirm: 'It reviews every change above exactly as you see it now.',
  presence: 'Review all is one click while one-click approving is on · never by voice or by another agent',
  presenceTouch: 'Review takes Touch ID or your password · never by voice or by another agent',
  palette: 'Review files written after outside text',
  textWhy: { 'id-unknown': 'Gnomon couldn’t name this entry, so it can’t show its text', 'not-found': 'its text isn’t there any more', unreadable: 'Gnomon couldn’t read its text' } as Readonly<Record<string, string>>,
  textHead: 'data · written after outside text',
  textCut: '… (cut)',
});

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** Luna §6a head meta: `■ <project> · 5 files · 1 Paradigm entry · not reviewed` (the project part is the caller's). */
export function headMeta(m: Marks): string {
  const parts = [...(m.files.length ? [plural(m.files.length, 'file', 'files')] : []), ...(m.paradigm.length ? [plural(m.paradigm.length, 'Paradigm entry', 'Paradigm entries')] : [])];
  return `${parts.join(' · ')} · not reviewed`;
}
export const filesHead = (n: number): string => `files · ${n}`;
export const entriesHead = (n: number): string => `Paradigm entries · ${n}`;
export const emptyLine = (project: string): string => `Nothing in ${project} is waiting for review.`;
export const doneToast = (n: number, project: string): string => `${n} reviewed in ${project}`;

/** Luna §6a: a file row's stat. */
export const fileStatWords = (f: MarkFile): string => (f.untracked ? (f.diff ? 'whole file' : 'new file') : `+${f.added} −${f.removed}`);
/** Luna §6a: `by <session name> · <time>` (time `hh:mm`, or `Mon D hh:mm` when not today). */
export function byWords(name: string, at: string | null, now = Date.now()): string {
  if (!at) return `by ${name}`;
  const d = new Date(at);
  const today = new Date(now);
  const same = d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate();
  const md = same ? '' : `${d.toLocaleString('en-US', { month: 'short' })} ${d.getDate()} `;
  return `by ${name} · ${md}${localHm(at)}`;
}
/** Luna §6a Paradigm row: `lore L-… ` or `a <op> entry Gnomon couldn't name`. */
export function entryWords(e: MarkEntry): string {
  if (!e.idKnown) return `a ${e.op} entry Gnomon couldn’t name`;
  const kind = /^L-/.test(e.id) ? 'lore' : /^TD-/.test(e.id) ? 'decision' : /^T-/.test(e.id) ? 'task' : /^nb-/.test(e.id) ? 'notebook' : e.op;
  return `${kind} ${e.id}`;
}
/** Founder ruling: an entry can be marked reviewed only once its text is shown (or Gnomon says why it can't be). */
export const entryReviewable = (e: MarkEntry): boolean => e.text !== null || e.textWhy === 'id-unknown' || e.textWhy === 'not-found';
/** Mika 824 S13: Review all reviews only what was seen: an entry Gnomon couldn't name (no text) is left out of it. */
export const entryInReviewAll = (e: MarkEntry): boolean => entryReviewable(e) && e.textWhy !== 'id-unknown';
/** Mika 824 S13: the row key of an entry with no text says so (it reviews something unseen). */
export const entryReviewedKey = (e: MarkEntry): string => (e.text === null && e.textWhy === 'id-unknown' ? 'Reviewed without its text' : FR.reviewed);
/** Mika 824 S14: a writer session this page hasn't loaded is `an earlier session`, never an id fragment. */
export const EARLIER_SESSION = 'an earlier session';

/** Luna §6a foot key: `Review all · 6` (· Touch ID when not armed). Entries without text shown don't count. */
export function reviewAllKey(m: Marks, armed: boolean): string {
  const n = m.files.length + m.paradigm.filter(entryInReviewAll).length;
  return `Review all · ${n}${armed ? '' : ' · Touch ID'}`;
}

/** Luna §6a states by the refusal's why (never the raw text). */
export function refusalLine(why: string | null, path: string | null): string {
  if (why === 'changed-since-shown' && path) return `Not reviewed: ${path} changed since it was shown. Its new change is above; read it again.`;
  if (why === 'changed-since-shown') return 'Not reviewed: the list changed before Gnomon recorded it. It’s fresh now; read it again.';
  if (why === 'not-live') return `Not reviewed: ${path ?? 'an item'} isn’t waiting for review any more.`;
  return 'Not reviewed: Gnomon refused it. The list is fresh now; read it again.';
}

/**
 * The kernel's shownHashOf (file-review.ts) for a subset of the list: sha256 of the sorted [repo, root, path, postHash,
 * diff] rows. A one-file review binds that file as shown; the kernel recomputes it and refuses a difference.
 */
export async function shownHashOf(files: readonly MarkFile[]): Promise<string> {
  const rows = files.map((i) => [i.repo, i.root, i.path, i.postHash, i.diff] as const).sort((a, b) => (`${a[0]}\u0000${a[1]}\u0000${a[2]}` < `${b[0]}\u0000${b[1]}\u0000${b[2]}` ? -1 : 1));
  const buf = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(rows)));
  return `sha256:${[...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** The review RPCs' payloads for a set of rows (files bound to the shownHash; entries by op and id). */
export function fileReviewPayload(files: readonly MarkFile[], shownHash: string): { items: Array<{ repo: string; root: string; path: string; postHash: string }>; shownHash: string } | null {
  if (files.some((f) => f.root === null || f.postHash === null)) return null;
  return { items: files.map((f) => ({ repo: f.repo, root: f.root!, path: f.path, postHash: f.postHash! })), shownHash };
}
export const paradigmReviewPayload = (entries: readonly MarkEntry[], shownHash: string): { items: Array<{ repo: string; op: string; id: string }>; shownHash: string } => ({ items: entries.map((e) => ({ repo: e.repo, op: e.op, id: e.id })), shownHash });

/**
 * Aegis 8.2.4 M3: the kernel's paradigmShownHashOf (file-review.ts) over the entries as displayed: sha256 of the
 * sorted [repo, op, id, text body or null, textWhy or null] rows. The kernel reads each text again and refuses a change.
 */
export async function paradigmShownHashOf(entries: readonly MarkEntry[]): Promise<string> {
  const rows = entries.map((e) => [e.repo, e.op, e.id, e.text?.body ?? null, e.text ? null : (e.textWhy ?? null)] as const).sort((a, b) => (`${a[0]}\u0000${a[1]}\u0000${a[2]}` < `${b[0]}\u0000${b[1]}\u0000${b[2]}` ? -1 : 1));
  const buf = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(rows)));
  return `sha256:${[...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/* ── §6b the checkpoint review's ticks ────────────────────────────────────────────────────────────────────────── */

export interface TickMark {
  repo: string;
  root: string;
  path: string;
  postHash: string;
}
/** The preview answer's `marks[]` (rows with a current hash only: the tick binds it). */
export function tickMarksOf(v: unknown): TickMark[] {
  if (!isObj(v) || !Array.isArray(v.marks)) return [];
  return v.marks.filter(isObj).flatMap((m) => {
    const repo = str(m.repo, 512);
    const root = str(m.root);
    const path = str(m.path);
    const postHash = str(m.postHash, 128);
    return repo && root && path && postHash ? [{ repo, root, path, postHash }] : [];
  });
}
export const TICK = Object.freeze({
  label: 'reviewed',
  name: (path: string) => `Reviewed: ${path}`,
  unticked: 'Not reviewed: reading it brings the outside text back.',
  ticked: 'reviewed when you restart',
  all: 'Review all',
  none: 'Untick all',
  foot: (n: number) => `Restarting also reviews ${plural(n, 'file', 'files')}.`,
});

/* ── §6c the rewind since-note ────────────────────────────────────────────────────────────────────────────────── */

export const SINCE_NOT_REVIEWED = 'Not reviewed: reading them brings the outside text back.';
export const SINCE_REVIEW_KEY = 'Review…';

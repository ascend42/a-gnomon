/**
 * @symbol #file-review
 * @symbol #file-marks
 * Gnomon taint arc D6 §4c (arky-d4-plan; decision F6, batch review): `^file-review-gate`. The human reviews the files
 * (and Paradigm entries) tainted sessions wrote, to retire their marks.
 *
 *   request.file.marks{repo?}            the live marks: path, root, writer and time, the file's current hash, and its
 *                                        diff against the writer's anchor HEAD (untracked or no anchor: the whole
 *                                        file), computed from git now (no content copy is stored); plus the live
 *                                        Paradigm writes (id'd, and id-unknown under the writer's hsid) and the
 *                                        shownHash of exactly this list
 *   request.file.review{items, shownHash} human on gui or device, cached presence (one card bound to the list, F6).
 *                                        Each file is re-hashed: one that differs from its postHash is refused
 *                                        changed-since-shown; the list's diffs are recomputed and must give shownHash.
 *                                        Then one file.reviewed{repo, root, path, postHash, by, cardId, shownHash} each.
 *   request.paradigm.review{items}       the same gate; one paradigm.reviewed{repo, op, id, by, cardId} each (an
 *                                        id-unknown write is named by its writer's hsid)
 *
 * Agents, peers, voice and loops: FORBIDDEN (Aegis requirement 6). The kernel writes the request row before the effect.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PARADIGM_TEXT_MAX, validateKindPayload } from '@a-company/gnomon-contracts';
import { RpcRefusal } from '../socket/rpc.js';
import type { LiveMark } from './file-marks.js';
import { kernelGitEnv } from './git-sweep.js';
import { rootGone, type MarkWatch } from './mark-watch.js';

/** A diff shown to the human is cut past this many code units (the cut is part of what shownHash binds). */
export const REVIEW_DIFF_CAP = 256 * 1024;
const REVIEW_GIT_TIMEOUT_MS = 30_000;

export interface ReviewAsker {
  connId: string;
  principal: string | undefined;
  principalClass: string;
  credential: string | undefined;
  /** the connection's broker context: the one press on the review card is decided with it */
  decide: unknown;
}

export interface FileReviewDeps {
  marks: MarkWatch;
  append(kind: string, payload: Record<string, unknown>, ids: { session?: string; connId: string }): Promise<void>;
  /** raise the review card bound to shownHash and decide it with the asker's press (throws when refused) */
  confirm(decide: unknown, card: { shownHash: string; lines: string[]; requestedBy: string; op: 'file-review' | 'paradigm-review' }): Promise<{ cardId: string }>;
  /** seam: the entry file of a Paradigm id under a root (tests; default paradigmEntryFile) */
  paradigmFile?(root: string, id: string): string | null;
  /** seam: the diff of one mark (tests) */
  diffOf?(m: { root: string | null; rel: string; hsid: string; repo: string }): Promise<string>;
}

export interface ShownFile {
  repo: string;
  root: string | null;
  path: string;
  /** the file's current hash (what the diff shows); the review binds it */
  postHash: string | null;
  /** the latest tainted write's hash */
  markHash: string;
  hsid: string;
  at: string;
  lastAt: string;
  diff: string;
  untracked: boolean;
  /**
   * Aegis 8.2.4 H4: `live` (the path is marked), `deleted` (the path is gone; its content's hashes are still marked
   * until reviewed) or `root-gone` (the root it was written under vanished; the mark is kept). The last two show no
   * diff and bind the mark's hash as postHash.
   */
  state: 'live' | 'deleted' | 'root-gone';
  /** Aegis 8.2.4 M2: the diff was cut at REVIEW_DIFF_CAP: the item can only be reviewed alone (opened whole) */
  truncated: boolean;
  /** Aegis 8.2.4 M2: the file holds a NUL byte (shown as text anyway, --text) */
  binary: boolean;
  /** Aegis 8.2.4 M2: the file's bytes are not valid UTF-8 (what the diff shows may not be what a reader sees) */
  nonUtf8: boolean;
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const sha = (s: string | Buffer): string => `sha256:${createHash('sha256').update(s).digest('hex')}`;

function human(asker: Omit<ReviewAsker, 'decide'>, kind: string): string {
  if (asker.principalClass !== 'human' || (asker.credential !== 'gui' && asker.credential !== 'device') || !asker.principal) {
    throw new RpcRefusal('FORBIDDEN', 'matrix', `${kind} is the human's, on a gui or device connection`);
  }
  return asker.principal;
}

function git(root: string, args: readonly string[]): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      execFile('git', [...args], { cwd: root, env: kernelGitEnv(root), timeout: REVIEW_GIT_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: 32 * 1024 * 1024, encoding: 'utf8', windowsHide: true }, (err, out) => resolve(err ? null : String(out)));
    } catch {
      resolve(null);
    }
  });
}

/** Aegis 8.2.4 M2: what a file's bytes are (a NUL byte in the first 8000 = binary, as git decides; invalid UTF-8). */
export function contentFlags(buf: Buffer | null): { binary: boolean; nonUtf8: boolean } {
  if (buf === null) return { binary: false, nonUtf8: false };
  let nonUtf8 = false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    nonUtf8 = true;
  }
  return { binary: buf.subarray(0, 8000).includes(0), nonUtf8 };
}

/**
 * The mark's diff against the writer's anchor HEAD; untracked there (or no anchor, or a memory dir): the whole file.
 * Aegis 8.2.4 M2: `--text --no-ext-diff --no-textconv`, so a `-diff` attribute, a binary guess, an external diff or a
 * textconv filter can't hide content from the human.
 */
async function defaultDiff(marks: MarkWatch, m: { root: string | null; rel: string; hsid: string; repo: string }): Promise<{ diff: string; untracked: boolean; truncated: boolean }> {
  let truncated = false;
  const cut = (s: string): string => {
    if (s.length <= REVIEW_DIFF_CAP) return s;
    truncated = true;
    return `${s.slice(0, REVIEW_DIFF_CAP)}\n… (cut)`;
  };
  if (m.root === null) return { diff: '', untracked: true, truncated };
  const abs = path.join(m.root, ...m.rel.split('/'));
  const head = m.repo.startsWith('memory:') ? null : marks.anchorOf(m.hsid);
  if (head !== null) {
    const known = await git(m.root, ['cat-file', '-e', `${head}:./${m.rel}`]);
    if (known !== null) {
      const d = await git(m.root, ['diff', '--text', '--no-ext-diff', '--no-color', '--no-textconv', head, '--', `./${m.rel}`]);
      if (d !== null) {
        const diff = cut(d);
        return { diff, untracked: false, truncated };
      }
    }
  }
  try {
    const diff = cut(fs.readFileSync(abs, 'utf8'));
    return { diff, untracked: true, truncated };
  } catch {
    return { diff: '', untracked: true, truncated: false };
  }
}

function readCapped(abs: string | null): Buffer | null {
  if (abs === null) return null;
  try {
    const st = fs.lstatSync(abs);
    if (!st.isFile()) return null;
    const fd = fs.openSync(abs, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const buf = Buffer.alloc(Math.min(st.size, 4 * 1024 * 1024));
      return buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, 0));
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

/** shownHash: sha256 of the canonical list (each item's repo, root, path, postHash and its diff as rendered). */
export function shownHashOf(items: ReadonlyArray<{ repo: string; root: string | null; path: string; postHash: string | null; diff: string }>): string {
  const rows = items.map((i) => [i.repo, i.root, i.path, i.postHash, i.diff] as const).sort((a, b) => (`${a[0]}\u0000${a[1]}\u0000${a[2]}` < `${b[0]}\u0000${b[1]}\u0000${b[2]}` ? -1 : 1));
  return sha(JSON.stringify(rows));
}

async function shownOf(d: FileReviewDeps, m: LiveMark): Promise<ShownFile> {
  const state = m.deleted ? 'deleted' : m.root !== null && rootGone(m.root) ? 'root-gone' : 'live';
  if (state !== 'live') return { repo: m.repo, root: m.root, path: m.rel, postHash: m.postHash, markHash: m.postHash, hsid: m.hsid, at: m.at, lastAt: m.lastAt, diff: '', untracked: false, state, truncated: false, binary: false, nonUtf8: false };
  const abs = m.root !== null ? path.join(m.root, ...m.rel.split('/')) : null;
  const postHash = abs ? d.marks.hashFile(abs) : null;
  const df = d.diffOf ? ((x: string) => ({ diff: x, untracked: false, truncated: x.length > REVIEW_DIFF_CAP }))(await d.diffOf({ root: m.root, rel: m.rel, hsid: m.hsid, repo: m.repo })) : await defaultDiff(d.marks, { root: m.root, rel: m.rel, hsid: m.hsid, repo: m.repo });
  const flags = contentFlags(readCapped(abs));
  return { repo: m.repo, root: m.root, path: m.rel, postHash, markHash: m.postHash, hsid: m.hsid, at: m.at, lastAt: m.lastAt, diff: df.diff, untracked: df.untracked, state, truncated: df.truncated, ...flags };
}

/** ^file-review-gate: request.file.marks{repo?} — the live marks with their diffs, and the hash that binds the list. */
export async function fileMarksRequest(d: FileReviewDeps, asker: Omit<ReviewAsker, 'decide'>, payload: unknown): Promise<Record<string, unknown>> {
  human(asker, 'request.file.marks');
  const p = payload === undefined || payload === null ? {} : payload;
  if (!isObj(p)) throw new RpcRefusal('BAD_REQUEST', 'bad-params', 'request.file.marks takes {repo?}');
  const row = { ...(p.repo !== undefined ? { repo: p.repo } : {}) };
  const errs = validateKindPayload('request.file.marks', { ...p });
  if (errs.length || Object.keys(p).some((k) => k !== 'repo')) throw new RpcRefusal('BAD_REQUEST', 'bad-params', `request.file.marks takes {repo?}${errs.length ? `: ${errs.slice(0, 2).join('; ')}` : ''}`);
  await d.append('request.file.marks', row, { connId: asker.connId });
  const repo = typeof p.repo === 'string' ? p.repo : undefined;
  const files: ShownFile[] = [];
  for (const m of d.marks.list(repo)) files.push(await shownOf(d, m));
  // founder ruling (8.2.4 gaps): each Paradigm entry's text, so the human reads it before marking it reviewed
  const paradigm = d.marks.paradigmList(repo).map((e) => ({ ...e, ...paradigmTextOf(e.idKnown ? d.marks.rootOf(e.hsid) : null, e.id, e.idKnown, d.paradigmFile) }));
  return { files, paradigm, shownHash: shownHashOf(files), paradigmShownHash: paradigmShownHashOf(paradigm) };
}

/**
 * Aegis 8.2.4 M3: the hash that binds a Paradigm review to the entries as shown: sha256 of the sorted
 * [repo, op, id, text body or null, textWhy or null] rows (the GUI computes the same over what it displayed).
 */
export function paradigmShownHashOf(entries: ReadonlyArray<{ repo: string | null; op: string; id: string; text?: { body: string } ; textWhy?: string }>): string {
  const rows = entries.map((e) => [e.repo, e.op, e.id, e.text?.body ?? null, e.text ? null : (e.textWhy ?? null)] as const).sort((a, b) => (`${a[0]}\u0000${a[1]}\u0000${a[2]}` < `${b[0]}\u0000${b[1]}\u0000${b[2]}` ? -1 : 1));
  return sha(JSON.stringify(rows));
}

/** Entry files are read up to this many bytes (the text is then capped at PARADIGM_TEXT_MAX code points). */
const PARADIGM_FILE_MAX_BYTES = 256 * 1024;

/**
 * Where a Paradigm id's entry lives under a root's `.paradigm` (the shapes #paradigm-id-scan extracts): lore L- in
 * lore/entries/<day>/<id>.lore, decisions TD- in decisions/<id>.yaml, notebooks nb- in notebooks/<owner>/<id>.yaml.
 * Tasks (T-) and anything else have no file here (not-found). Ids are checked by PARADIGM_ID shape before any join.
 */
export function paradigmEntryFile(root: string, id: string): string | null {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(id) || id.includes('..')) return null;
  const base = path.join(root, '.paradigm');
  const inDirs = (dir: string, name: string): string | null => {
    let subs: string[] = [];
    try {
      subs = fs.readdirSync(dir).sort().reverse().slice(0, 4096);
    } catch {
      return null;
    }
    for (const s of subs) {
      const f = path.join(dir, s, name);
      if (fs.existsSync(f)) return f;
    }
    return null;
  };
  if (id.startsWith('L-')) {
    const day = /^L-(\d{4}-\d{2}-\d{2})-/.exec(id)?.[1];
    const direct = day ? path.join(base, 'lore', 'entries', day, `${id}.lore`) : null;
    return direct && fs.existsSync(direct) ? direct : inDirs(path.join(base, 'lore', 'entries'), `${id}.lore`);
  }
  if (id.startsWith('TD-')) return path.join(base, 'decisions', `${id}.yaml`);
  if (id.startsWith('nb-')) return inDirs(path.join(base, 'notebooks'), `${id}.yaml`);
  return null;
}

/**
 * request.file.marks{paradigm[].text} (founder ruling, 8.2.4 gaps): the entry's text as OUTSIDE text, read from the
 * writer's root with O_NOFOLLOW, a regular file whose realpath stays under `<root>/.paradigm`, capped at
 * PARADIGM_TEXT_MAX code points. No text names why: id-unknown (a write with no id), not-found, unreadable.
 */
export function paradigmTextOf(root: string | null, id: string, idKnown: boolean, seam?: (root: string, id: string) => string | null): { text: { frame: 'outside-text'; body: string; truncated: boolean } } | { textWhy: 'not-found' | 'id-unknown' | 'unreadable' } {
  if (!idKnown) return { textWhy: 'id-unknown' };
  if (root === null) return { textWhy: 'not-found' };
  const file = (seam ?? paradigmEntryFile)(root, id);
  if (file === null) return { textWhy: 'not-found' };
  // a symlinked entry is unreadable, never followed. win32 has no O_NOFOLLOW (open follows the link, so a dangling
  // one read as not-found there): lstat first on every platform; O_NOFOLLOW still closes the swap race where it exists.
  try {
    if (fs.lstatSync(file).isSymbolicLink()) return { textWhy: 'unreadable' };
  } catch (err) {
    return { textWhy: (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'not-found' : 'unreadable' };
  }
  let fd: number;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  } catch (err) {
    return { textWhy: (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'not-found' : 'unreadable' };
  }
  try {
    const st = fs.fstatSync(fd);
    const base = (() => {
      try {
        return fs.realpathSync(path.join(root, '.paradigm'));
      } catch {
        return null;
      }
    })();
    const real = fs.realpathSync(file);
    if (!st.isFile() || base === null || !real.startsWith(base + path.sep)) return { textWhy: 'unreadable' };
    const buf = Buffer.alloc(Math.min(st.size, PARADIGM_FILE_MAX_BYTES));
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const cps = [...buf.subarray(0, n).toString('utf8')];
    const truncated = cps.length > PARADIGM_TEXT_MAX || st.size > n;
    return { text: { frame: 'outside-text', body: cps.slice(0, PARADIGM_TEXT_MAX).join(''), truncated } };
  } catch {
    return { textWhy: 'unreadable' };
  } finally {
    fs.closeSync(fd);
  }
}

/** ^file-review-gate: request.file.review{items, shownHash} — the human reviewed exactly these files as shown. */
export async function fileReviewRequest(d: FileReviewDeps, asker: ReviewAsker, payload: unknown): Promise<Record<string, unknown>> {
  const by = human(asker, 'request.file.review');
  if (!isObj(payload) || Object.keys(payload).some((k) => k !== 'items' && k !== 'shownHash') || !Array.isArray(payload.items) || typeof payload.shownHash !== 'string') {
    throw new RpcRefusal('BAD_REQUEST', 'bad-params', 'request.file.review takes {items, shownHash}');
  }
  const row = { items: payload.items, shownHash: payload.shownHash };
  const errs = validateKindPayload('request.file.review', row);
  if (errs.length) throw new RpcRefusal('BAD_REQUEST', 'bad-params', `request.file.review: ${errs.slice(0, 3).join('; ')}`);
  const items = payload.items as Array<{ repo: string; root: string; path: string; postHash: string }>;
  // each item is a live mark, and the file is still what was shown (the kernel re-hashes it now)
  const shown: ShownFile[] = [];
  for (const it of items) {
    const m = d.marks.list(it.repo).find((x) => x.rel === it.path && x.root === it.root);
    if (!m) throw new RpcRefusal('BAD_REQUEST', 'bad-params', `not a live mark: ${it.path}`, { why: 'not-live', path: it.path });
    const s = await shownOf(d, m);
    if (s.postHash !== it.postHash) throw new RpcRefusal('CAS_LOST', 'changed-since-shown', `Not reviewed: ${it.path} changed since it was shown`, { why: 'changed-since-shown', path: it.path });
    shown.push(s);
  }
  // Aegis 8.2.4 M2: a cut diff is not what the file holds; such an item is reviewed alone, opened whole
  const cutItem = shown.find((x) => x.truncated);
  if (cutItem && shown.length > 1) throw new RpcRefusal('BAD_REQUEST', 'bad-params', `Not reviewed: ${cutItem.path} is too long to show in a batch; open it and review it on its own`, { why: 'truncated-alone', path: cutItem.path });
  if (shownHashOf(shown) !== payload.shownHash) throw new RpcRefusal('CAS_LOST', 'changed-since-shown', 'Not reviewed: what you see changed before Gnomon recorded it', { why: 'changed-since-shown' });
  await d.append('request.file.review', row, { connId: asker.connId });
  const lines = [
    items.length === 1 ? `Review ${items[0]!.path}` : `Review ${items.length} files`,
    "written after outside text · once reviewed, reading them won't bring the outside text in",
  ];
  const { cardId } = await d.confirm(asker.decide, { shownHash: payload.shownHash, lines, requestedBy: by, op: 'file-review' });
  for (const it of items) {
    const p = { repo: it.repo, root: it.root, path: it.path, postHash: it.postHash, by, cardId, shownHash: payload.shownHash };
    await d.append('file.reviewed', p, { connId: asker.connId });
    d.marks.apply('file.reviewed', p);
  }
  return { reviewed: items.length, cardId, shownHash: payload.shownHash };
}

/** ^file-review-gate: request.paradigm.review{items} — Paradigm entries (an id-unknown write: id = its writer's hsid). */
export async function paradigmReviewRequest(d: FileReviewDeps, asker: ReviewAsker, payload: unknown): Promise<Record<string, unknown>> {
  const by = human(asker, 'request.paradigm.review');
  if (!isObj(payload) || Object.keys(payload).some((k) => k !== 'items' && k !== 'shownHash') || !Array.isArray(payload.items) || typeof payload.shownHash !== 'string') throw new RpcRefusal('BAD_REQUEST', 'bad-params', 'request.paradigm.review takes {items, shownHash}');
  const row = { items: payload.items, shownHash: payload.shownHash };
  const errs = validateKindPayload('request.paradigm.review', row);
  if (errs.length) throw new RpcRefusal('BAD_REQUEST', 'bad-params', `request.paradigm.review: ${errs.slice(0, 3).join('; ')}`);
  const items = payload.items as Array<{ repo: string; op: string; id: string }>;
  const live = d.marks.paradigmList();
  // Aegis 8.2.4 M3: each entry's text is read again now; the list must give the shownHash the human was shown
  const shown: Array<{ repo: string; op: string; id: string; text?: { body: string }; textWhy?: string }> = [];
  for (const it of items) {
    const w = live.find((x) => x.op === it.op && x.id === it.id);
    if (!w) throw new RpcRefusal('BAD_REQUEST', 'bad-params', `not a live Paradigm mark: ${it.id}`, { why: 'not-live', id: it.id });
    shown.push({ repo: it.repo, op: it.op, id: it.id, ...paradigmTextOf(w.idKnown ? d.marks.rootOf(w.hsid) : null, w.id, w.idKnown, d.paradigmFile) });
  }
  const shownHash = payload.shownHash;
  if (paradigmShownHashOf(shown) !== shownHash) throw new RpcRefusal('CAS_LOST', 'changed-since-shown', 'Not reviewed: an entry changed since it was shown', { why: 'changed-since-shown' });
  await d.append('request.paradigm.review', row, { connId: asker.connId });
  const unshown = shown.filter((e) => !e.text).length;
  const lines = [
    items.length === 1 ? `Review ${items[0]!.id}` : `Review ${items.length} Paradigm entries`,
    "written after outside text · once reviewed, reading entries won't bring the outside text in",
    ...(unshown ? [unshown === 1 && items.length === 1 ? "Its text can't be shown: the write named no entry Gnomon can read" : `${unshown} of them can't be shown: the write named no entry Gnomon can read`] : []),
  ];
  const { cardId } = await d.confirm(asker.decide, { shownHash, lines, requestedBy: by, op: 'paradigm-review' });
  for (const it of items) {
    const p = { repo: it.repo, op: it.op, id: it.id, by, cardId, shownHash };
    await d.append('paradigm.reviewed', p, { connId: asker.connId });
    d.marks.apply('paradigm.reviewed', p);
  }
  return { reviewed: items.length, cardId };
}

/**
 * §4d: the checkpoint review's per-file ticks. The live marks under the reset session's root (the review view's rows),
 * and the ticked items folded into the seed hash (so the one press binds the seed AND the ticks).
 */
export function checkpointMarks(marks: MarkWatch, root: string): Array<{ repo: string; root: string; path: string; postHash: string | null }> {
  let real = root;
  try {
    real = fs.realpathSync(root);
  } catch {
    /* the root as given */
  }
  return marks.list().filter((m) => m.root === real && !m.deleted).map((m) => ({ repo: m.repo, root: real, path: m.rel, postHash: marks.hashFile(path.join(real, ...m.rel.split('/'))) }));
}

/** seedHash with the reviewed ticks folded in (no ticks ⇒ the seed hash unchanged). */
export function seedHashWithTicks(seedHash: string, ticks: ReadonlyArray<{ repo: string; root: string; path: string; postHash: string }>): string {
  if (ticks.length === 0) return seedHash;
  const rows = ticks.map((t) => [t.repo, t.root, t.path, t.postHash]).sort();
  return sha(JSON.stringify([seedHash, rows]));
}

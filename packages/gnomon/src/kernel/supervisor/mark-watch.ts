/**
 * @symbol #file-marks
 * @symbol #session-taint
 * Gnomon taint arc D4 §4a–4b (arky-d4-plan, D5 wiring): the kernel's IMPURE half of the mark store. It folds the log's
 * file.* / paradigm.* / rewind.anchor / session.open rows once (lazily), applies every mark row the kernel writes after
 * that, and answers the supervisor's synchronous read checks:
 *
 *   readHit      a file a session read: live by its (root, path) (path-sticky, F5), or its content hash is a live mark's
 *                anywhere (a copy, a rename, another worktree); over READ_HASH_CAP it is checked by path only
 *   scopeHit     any live mark at or under a directory (a Grep or Bash read the scan could not tie to paths)
 *   paradigmHit  a first-party Paradigm read: a live steering mark in the repo, or a live tainted id named in the text
 *   contextHits  the staged repo context a new session loads (CLAUDE*.md, .claude/**, the cwd's Claude memory dir)
 *   codeMarks    the live marks on non-doc files in a repo (F8's card line)
 *
 * Retirement (revert-to-anchor or delete) is checked lazily on lookup: the file is gone, or its bytes equal the blob at
 * the writer's anchor HEAD (`git cat-file`, the kernel's own child, bounded and cached). A retirement is handed to
 * `onRetire` once (the kernel writes file.mark.retired). Every check is synchronous: the stream reader runs it before the
 * next line (the next can_use_tool) is handled.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { AUTO_WORK_PATH_MAX } from '@a-company/gnomon-contracts';
import { FILE_MARK_FOLD_KINDS, FileMarks, normRel, type LiveMark, type MarkLogRow, type RetireWhy, type Retirement } from './file-marks.js';
import { foldParadigmMarks, PARADIGM_MARK_FOLD_KINDS, paradigmConsumedPath, recoveryMarkLive, type ParadigmMarks } from './paradigm-id-scan.js';
import { realpathFollow, RESOLVE_STEPS_MAX, ResolveSteps } from '../manifest/policy.js';
import { kernelGitEnv } from './git-sweep.js';
import { ruleRepoKeyOf } from './repo-identity.js';

/** §4b: a read is hashed up to this size; a larger file is checked by path only (Aegis risk 11). */
export const READ_HASH_CAP = 8 * 1024 * 1024;
/** The anchor-blob git call's bound (the kernel's own child; killed past it, and the mark then stays live). */
export const ANCHOR_BLOB_TIMEOUT_MS = 5_000;
/** The log kinds the watch folds. */
export const MARK_WATCH_KINDS: readonly string[] = Object.freeze([...FILE_MARK_FOLD_KINDS, ...PARADIGM_MARK_FOLD_KINDS, 'rewind.anchor', 'session.open']);

/** A read hit: the session.intake{src:{kind:'file'}} fields (the mark's repo, path and hash, and its writer). */
export interface MarkHit {
  repo: string;
  path: string;
  markHash: string;
  fromHsid?: string;
}
/**
 * A Paradigm-id hit (8.2.4 gaps): a read that named a live tainted Paradigm entry. It has no path or hash: the write's
 * op and id, as paradigm.reviewed{repo, op, id} retires it (an id-unknown write: id = its writer's hsid).
 */
export interface ParadigmIdHit {
  repo: string;
  op: string;
  id: string;
  fromHsid?: string;
}

export interface MarkWatchOptions {
  /** the kernel-signed MARK_WATCH_KINDS rows of the log (read once, on the first lookup) */
  rows?: () => Iterable<MarkLogRow>;
  kernelPrincipal?: string;
  /** the kernel writes file.mark.retired for it (the watch has already dropped the mark) */
  onRetire?: (r: Retirement) => void;
  /** seam: the sha256 of `rel`'s blob at `head` in the worktree `root`, or null (absent there, or git failed) */
  anchorBlob?: (root: string, head: string, rel: string) => string | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const sha = (b: Buffer | string): string => `sha256:${createHash('sha256').update(b).digest('hex')}`;
const realLoose = (p: string): string => {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
};

/**
 * The file-system steps the mark lookups of ONE tool result or one command may take. A result can name 4096 paths; in a
 * real repo each costs one step and each new folder its depth, so an honest result stays well below, and the worst one
 * holds the kernel for about a third of a second.
 */
export const LOOKUP_STEPS_MAX = 8 * RESOLVE_STEPS_MAX;

/**
 * Where the paths of ONE tool result or command lead, for `readHit` and `scopeHit`: links followed as text, the folders
 * they share looked at once, all from one budget. When it is spent `real` THROWS (UnresolvablePath), for every path not
 * yet known: the caller must take the lookup as failed, never as "no mark". A path that leads nowhere for another reason
 * (a loop, a folder it may not look in) is taken as written, as nothing can be read there.
 */
export class PathLookup {
  readonly steps: ResolveSteps;
  readonly #seen = new Map<string, string>();
  /** a folder as written → where it is; null: not there */
  readonly #dirs = new Map<string, string | null>();
  constructor(steps: ResolveSteps = new ResolveSteps(LOOKUP_STEPS_MAX)) {
    this.steps = steps;
  }

  real(p: string): string {
    const abs = path.resolve(p);
    let real = this.#seen.get(abs);
    if (real !== undefined) return real;
    try {
      real = this.#find(abs);
    } catch (err) {
      if (this.steps.spent) throw err;
      real = abs;
    }
    this.#seen.set(abs, real);
    return real;
  }

  #find(abs: string): string {
    const { root } = path.parse(abs);
    if (abs === root) return abs;
    const known = this.#dirs.get(path.dirname(abs));
    if (typeof known === 'string') return this.#child(known, path.basename(abs)) ?? path.join(known, path.basename(abs));
    let cur = root;
    for (let at = root.length; at < abs.length; ) {
      const cut = abs.indexOf(path.sep, at);
      const end = cut < 0 ? abs.length : cut;
      const key = abs.slice(0, end);
      let next = this.#dirs.get(key);
      if (next === undefined) this.#dirs.set(key, (next = this.#child(cur, abs.slice(at, end))));
      else this.steps.take(1 / 8); // known: no file-system call
      if (next === null) return path.join(cur, abs.slice(at)); // past the first missing name, text
      cur = next;
      at = end + 1;
    }
    return cur;
  }

  /** `name` in the folder `dir` (where it really is), a link followed; null: not there. */
  #child(dir: string, name: string): string | null {
    const at = path.join(dir, name);
    this.steps.take();
    let link: boolean;
    try {
      link = fs.lstatSync(at).isSymbolicLink();
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return null;
      throw err;
    }
    return link ? realpathFollow(at, this.steps) : at;
  }
}

/** A doc file (F8 counts only the others: code a clean session may run). */
export function docPath(rel: string): boolean {
  return /\.(md|mdx|markdown|txt|rst|adoc)$/i.test(rel);
}

/** Staged repo context a new session loads (§4b spawn-time): CLAUDE*.md anywhere in the root, and `.claude/**`. */
export function contextPath(rel: string): boolean {
  const r = normRel(rel);
  return /(^|\/)CLAUDE[^/]*\.md$/i.test(r) || r === '.claude' || r.startsWith('.claude/');
}

/** Claude Code's per-cwd memory dir: `<userHome>/.claude/projects/<cwd with every non-alphanumeric as '-'>/memory`. */
export function claudeMemoryDirs(cwd: string, userHome: string): string[] {
  const enc = (c: string): string => path.join(userHome, '.claude', 'projects', c.replace(/[^A-Za-z0-9]/g, '-'), 'memory');
  return [...new Set([enc(cwd), enc(realLoose(cwd))])];
}

/** The `memory:<dir>` repo and the dir-relative path of a file under a session's Claude memory dir, or null. */
export function memoryPlace(abs: string, memDirs: readonly string[]): { repo: string; root: string; rel: string } | null {
  const real = realLoose(abs);
  for (const d of memDirs) {
    const root = realLoose(d);
    for (const p of [real, abs]) {
      const rel = path.relative(root, p);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
      const out = rel.split(path.sep).join('/');
      if (out.length > AUTO_WORK_PATH_MAX || out.split('/').some((x) => x === '' || x === '.' || x === '..')) return null;
      return { repo: `memory:${root}`, root, rel: out };
    }
  }
  return null;
}

/** The default anchor-blob lookup: `git cat-file blob <head>:./<rel>` in the root, bounded; its bytes hashed. */
function gitAnchorBlob(root: string, head: string, rel: string): string | null {
  if (!/^[0-9a-f]{40,64}$/.test(head)) return null;
  try {
    const out = execFileSync('git', ['cat-file', 'blob', `${head}:./${rel}`], { cwd: root, env: kernelGitEnv(root), timeout: ANCHOR_BLOB_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    return sha(out);
  } catch {
    return null;
  }
}

export class MarkWatch {
  readonly #o: MarkWatchOptions;
  #fm: FileMarks | null = null;
  #pRows: MarkLogRow[] = [];
  #pm: ParadigmMarks | null = null;
  /** writer hsid → its anchor HEAD (rewind.anchor{head}) */
  readonly #anchors = new Map<string, string>();
  /** hsid → the repo and root its session ran in (session.open, and the live sessions the supervisor places) */
  readonly #places = new Map<string, { repo: string; root: string }>();
  readonly #blobs = new Map<string, string | null>();
  readonly #files = new Map<string, { mtimeMs: number; size: number; hash: string }>();

  constructor(o: MarkWatchOptions = {}) {
    this.#o = o;
  }

  /** The live session `hsid` runs in this repo and root (places its rows and its Paradigm writes). */
  place(hsid: string, repo: string, root: string): void {
    this.#places.set(hsid, { repo, root });
    this.#pm = null;
  }

  #load(): FileMarks {
    if (this.#fm) return this.#fm;
    const fileRows: MarkLogRow[] = [];
    for (const r of this.#o.rows?.() ?? []) {
      if (this.#o.kernelPrincipal !== undefined && r.principal !== undefined && r.principal !== this.#o.kernelPrincipal) continue;
      if (FILE_MARK_FOLD_KINDS.includes(r.kind)) fileRows.push(r);
      else this.#side(r);
    }
    this.#fm = FileMarks.fromRows(fileRows, {
      ...(this.#o.kernelPrincipal !== undefined ? { kernelPrincipal: this.#o.kernelPrincipal } : {}),
      placeOf: (h) => this.#places.get(h) ?? null,
      retireCheck: (m) => this.#retired(m),
      onRetire: (r) => this.#o.onRetire?.(r),
    });
    return this.#fm;
  }

  /** The non-file rows: Paradigm marks, anchors, session places. */
  #side(r: MarkLogRow): void {
    const p = r.payload;
    if (!isObj(p)) return;
    if (PARADIGM_MARK_FOLD_KINDS.includes(r.kind)) {
      this.#pRows.push(r);
      this.#pm = null;
    } else if (r.kind === 'rewind.anchor' && typeof p.hsid === 'string' && typeof p.head === 'string') {
      if (!this.#anchors.has(p.hsid)) this.#anchors.set(p.hsid, p.head);
    } else if (r.kind === 'session.open' && typeof p.hsid === 'string' && typeof p.cwd === 'string' && !this.#places.has(p.hsid)) {
      const wt = typeof p.worktree === 'string' ? p.worktree : null;
      this.#places.set(p.hsid, { repo: ruleRepoKeyOf([p.cwd, ...(wt ? [wt] : [])]), root: realLoose(wt ?? p.cwd) });
      this.#pm = null;
    }
  }

  /** Fold one row the kernel just wrote (any kind; the rest are ignored). Before the first lookup the log read has it. */
  apply(kind: string, payload: unknown, at: string = new Date().toISOString()): void {
    if (!MARK_WATCH_KINDS.includes(kind)) return;
    if (this.#fm === null) return; // the lazy load reads the log, which already holds this row
    const r: MarkLogRow = { kind, at, payload };
    if (FILE_MARK_FOLD_KINDS.includes(kind)) this.#fm.apply(r);
    else this.#side(r);
  }

  #pmarks(): ParadigmMarks {
    this.#load();
    this.#pm ??= foldParadigmMarks(this.#pRows, { repoOf: (h) => this.#places.get(h)?.repo ?? null });
    return this.#pm;
  }

  /** sha256 of a file (cached by mtime and size), or null when unreadable, not a file, or over the cap. */
  hashFile(abs: string): string | null {
    let st: fs.Stats;
    try {
      st = fs.statSync(abs);
    } catch {
      return null;
    }
    if (!st.isFile() || st.size > READ_HASH_CAP) return null;
    const c = this.#files.get(abs);
    if (c && c.mtimeMs === st.mtimeMs && c.size === st.size) return c.hash;
    try {
      const hash = sha(fs.readFileSync(abs));
      this.#files.set(abs, { mtimeMs: st.mtimeMs, size: st.size, hash });
      while (this.#files.size > 4096) this.#files.delete(this.#files.keys().next().value as string);
      return hash;
    } catch {
      return null;
    }
  }

  /** §4a lazy retirement: gone ⇒ deleted; bytes equal to the writer's anchor-HEAD blob ⇒ reverted; else live. */
  #retired(m: LiveMark): RetireWhy | null {
    if (m.root === null) return null;
    const abs = path.join(m.root, ...m.rel.split('/'));
    let st: fs.Stats;
    try {
      st = fs.lstatSync(abs);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') return null;
      // Aegis 8.2.4 H4: a vanished root (a removed worktree, an unmounted volume) is not a deletion: the mark stays
      // and the review list says root-gone
      return rootGone(m.root) ? null : 'deleted';
    }
    if (!st.isFile() || m.repo.startsWith('memory:')) return null;
    const head = this.#anchors.get(m.hsid);
    if (!head) return null;
    const key = `${m.root}\u0000${head}\u0000${m.rel}`;
    let blob = this.#blobs.get(key);
    if (blob === undefined) {
      blob = (this.#o.anchorBlob ?? gitAnchorBlob)(m.root, head, m.rel);
      this.#blobs.set(key, blob);
    }
    if (blob === null) return null;
    return this.hashFile(abs) === blob ? 'reverted' : null;
  }

  /** Any file mark at all, live or of a deleted file, in any repo? */
  anyFile(): boolean {
    return this.#load().all().length > 0;
  }

  /** Any live mark at all (the fast path: no marks, no checks)? */
  any(): boolean {
    const fm = this.#load();
    if (fm.all().length > 0) return true;
    const pm = this.#pmarks();
    return pm.ids.size > 0 || pm.unknown.length > 0 || pm.recovery.length > 0;
  }

  /** §4b Read (and a Bash reader's operand): the live mark a read of `abs` brings back, or null. */
  readHit(abs: string, sessionRepo: string | null, look: PathLookup = new PathLookup()): MarkHit | null {
    const fm = this.#load();
    if (fm.all().length === 0 || !path.isAbsolute(abs)) return null;
    const real = look.real(abs);
    for (const p of real === abs ? [abs] : [real, abs]) {
      const loc = fm.locate(p);
      const m = loc ? fm.markAt(loc.root, loc.rel) : null;
      if (m) return { repo: m.repo, path: m.rel, markHash: m.postHash, ...(m.hsid ? { fromHsid: m.hsid } : {}) };
    }
    const h = this.hashFile(real);
    if (h === null) return null;
    for (const repo of [...new Set([...(sessionRepo ? [sessionRepo] : []), ...fm.repos()])]) {
      const m = fm.hashLive(repo, h);
      if (m) return { repo: m.repo, path: m.rel, markHash: h, ...(m.hsid ? { fromHsid: m.hsid } : {}) };
    }
    return null;
  }

  /** Any live mark at or under the directory (or file) `abs` (fail-closed scope), or null. */
  scopeHit(abs: string, look: PathLookup = new PathLookup()): MarkHit | null {
    const fm = this.#load();
    if (!path.isAbsolute(abs)) return null;
    const roots = new Set<string>();
    for (const m of fm.all()) if (m.root !== null) roots.add(m.root);
    const real = look.real(abs);
    for (const root of roots) {
      const rel = path.relative(root, real);
      const inside = rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
      const over = !inside && (() => {
        const up = path.relative(real, root);
        return up === '' || (!up.startsWith('..') && !path.isAbsolute(up));
      })();
      if (!inside && !over) continue;
      const m = fm.anyLiveUnder(root, inside ? rel.split(path.sep).join('/') : '');
      if (m) return { repo: m.repo, path: m.rel, markHash: m.postHash, ...(m.hsid ? { fromHsid: m.hsid } : {}) };
    }
    return null;
  }

  /**
   * §4b Paradigm reads: (ii) a live steering mark in the repo (a consumed path, or an id-unknown write) taints every
   * read; (i) a live tainted id named in the text taints. Ids have no path: the hit names the write's op and id
   * (session.intake{src:{op, id}}, 8.2.4 gaps), the id-unknown write by its writer's hsid (its review handle).
   */
  paradigmHit(text: string, sessionRepo: string): MarkHit | ParadigmIdHit | null {
    const fm = this.#load();
    const pm = this.#pmarks();
    const u = pm.unknown.find((w) => w.repo === null || w.repo === sessionRepo);
    if (u) return { repo: u.repo ?? sessionRepo, op: u.op, id: u.hsid, fromHsid: u.hsid };
    const sm = fm.liveFor(sessionRepo).find((m) => paradigmConsumedPath(m.rel));
    if (sm) return { repo: sm.repo, path: sm.rel, markHash: sm.postHash, ...(sm.hsid ? { fromHsid: sm.hsid } : {}) };
    if (typeof text !== 'string' || !text || pm.ids.size === 0) return null;
    for (const [id, w] of pm.ids) {
      if (!containsId(text, id)) continue;
      return { repo: w.repo ?? sessionRepo, op: w.op, id, ...(w.hsid ? { fromHsid: w.hsid } : {}) };
    }
    return null;
  }

  /**
   * Aegis 8.2.4 H3(b): the live tainted checkpoint or handoff write an explicit recover / handoff read in this repo
   * brings back (placed here or unplaced), as a Paradigm hit: its id, else its writer's hsid (the review handle).
   */
  recoveryHit(repo: string): ParadigmIdHit | null {
    const w = this.#pmarks().recovery.find((x) => x.repo === null || x.repo === repo);
    return w ? { repo: w.repo ?? repo, op: w.op, id: w.id ?? w.hsid, ...(w.hsid ? { fromHsid: w.hsid } : {}) } : null;
  }

  /** §4b auto-recovery: a live tainted checkpoint or handoff write placed in this repo (or unplaced). */
  recoveryLive(repo: string): boolean {
    return recoveryMarkLive(this.#pmarks(), repo);
  }

  /** §4b spawn-time context: live marks on what a new session in these roots stages or loads. */
  contextHits(roots: readonly string[], memDirs: readonly string[]): MarkHit[] {
    const fm = this.#load();
    const rs = new Set(roots.map(realLoose));
    const ms = new Set(memDirs.map(realLoose));
    const out: MarkHit[] = [];
    for (const m of fm.all()) {
      if (m.root === null) continue;
      const staged = (rs.has(m.root) && contextPath(m.rel)) || ms.has(m.root);
      if (!staged || fm.markAt(m.root, m.rel) === null) continue;
      out.push({ repo: m.repo, path: m.rel, markHash: m.postHash, ...(m.hsid ? { fromHsid: m.hsid } : {}) });
    }
    return out;
  }

  /**
   * Aegis 824 L3 (the read check fails closed): one live mark in this repo (a file mark, else the hash-only mark of a
   * deleted file, whose copy the lost check may have read, else a live tainted Paradigm write placed here or unplaced), or null when the repo has none. The source a failed or lost read check names.
   */
  liveHit(repo: string): MarkHit | ParadigmIdHit | null {
    const fm = this.#load();
    // deletedFor after liveFor: that call may itself retire the last live mark as deleted
    const m = fm.liveFor(repo)[0] ?? fm.deletedFor(repo)[0];
    if (m) return { repo: m.repo, path: m.rel, markHash: m.postHash, ...(m.hsid ? { fromHsid: m.hsid } : {}) };
    const pm = this.#pmarks();
    const u = pm.unknown.find((w) => w.repo === null || w.repo === repo);
    if (u) return { repo: u.repo ?? repo, op: u.op, id: u.hsid, fromHsid: u.hsid };
    for (const [id, w] of pm.ids) if (w.repo === null || w.repo === repo) return { repo: w.repo ?? repo, op: w.op, id, ...(w.hsid ? { fromHsid: w.hsid } : {}) };
    return this.recoveryHit(repo);
  }

  /**
   * A file mark in any repo (a read whose steps were spent may have been led out of its own), or null: every repo's live
   * marks first, then the hash-only marks of deleted files (a copy still carries the text).
   */
  anyFileHit(): MarkHit | null {
    const fm = this.#load();
    const first = (of: (repo: string) => LiveMark[]): LiveMark | null => {
      for (const repo of fm.repos()) {
        const m = of(repo)[0];
        if (m) return m;
      }
      return null;
    };
    const m = first((repo) => fm.liveFor(repo)) ?? first((repo) => fm.deletedFor(repo));
    return m ? { repo: m.repo, path: m.rel, markHash: m.postHash, ...(m.hsid ? { fromHsid: m.hsid } : {}) } : null;
  }

  /** F8: the live marks on non-doc files in a repo. */
  codeMarks(repo: string): number {
    if (this.#load().all().length === 0) return 0;
    return this.#fm!.liveFor(repo).filter((m) => !docPath(m.rel)).length;
  }

  /** §4c the review list: the live marks, then the hash-only deleted ones (Aegis 8.2.4 H4) (one repo, or every repo). */
  list(repo?: string): LiveMark[] {
    const fm = this.#load();
    const repos = repo !== undefined ? [repo] : fm.repos();
    return repos.flatMap((r) => [...fm.liveFor(r), ...fm.deletedFor(r)]);
  }

  /** §4c the id-unknown and id'd Paradigm writes still live (the Paradigm half of the review list). */
  paradigmList(repo?: string): Array<{ repo: string | null; op: string; id: string; idKnown: boolean; hsid: string; at: string }> {
    const pm = this.#pmarks();
    const inRepo = (r: string | null): boolean => repo === undefined || r === null || r === repo;
    return [
      ...[...pm.ids].filter(([, w]) => inRepo(w.repo)).map(([id, w]) => ({ repo: w.repo, op: w.op, id, idKnown: true, hsid: w.hsid, at: w.at })),
      ...pm.unknown.filter((w) => inRepo(w.repo) && w.hsid).map((w) => ({ repo: w.repo, op: w.op, id: w.hsid, idKnown: false, hsid: w.hsid, at: w.at })),
    ];
  }

  /** The writer session's root (realpath'd), from its placement, or null (8.2.4 gaps: the review reads entry text there). */
  rootOf(hsid: string): string | null {
    this.#load();
    return this.#places.get(hsid)?.root ?? null;
  }

  /** The writer's anchor HEAD (the review's diff base), or null. */
  anchorOf(hsid: string): string | null {
    this.#load();
    return this.#anchors.get(hsid) ?? null;
  }
}

/** Aegis 8.2.4 H4: is a mark's root gone (not a dir any more)? A root that can't be checked is not gone. */
export function rootGone(root: string): boolean {
  try {
    return !fs.statSync(root).isDirectory();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR';
  }
}

const ID_CHAR = /[A-Za-z0-9_-]/;
function containsId(text: string, id: string): boolean {
  for (let k = text.indexOf(id); k >= 0; k = text.indexOf(id, k + 1)) {
    const before = k > 0 ? text[k - 1]! : '';
    const after = text[k + id.length] ?? '';
    if (!ID_CHAR.test(before) && !ID_CHAR.test(after)) return true;
  }
  return false;
}

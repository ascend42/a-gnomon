/**
 * @symbol #file-marks
 * @symbol #session-taint
 * Gnomon taint arc D4 §4a (arky-d4-plan; decision F5, path-sticky): the PURE mark store. A fold over the kernel's
 * file.written / file.reviewed / file.mark.retired rows into the LIVE marks, i.e. the files a tainted session wrote
 * that no human has reviewed and that are not back to their pre-taint content.
 *
 *   live      a file.written{tainted:true} row whose content is not empty (postHash ≠ sha256 of ''), with no
 *             file.reviewed or file.mark.retired for the same (repo, path) after it
 *   sticky    (F5) the mark stays on its (root, path) when the content changes after it (a human edit, a
 *             format-on-save): only review, revert-to-anchor or delete retire it
 *   hashes    every tainted postHash a live mark collected; the repo's hash index catches a copy or a rename of that
 *             content anywhere in the repo (and a landing in another worktree of it)
 *   memory    a memory dir written under taint is its own repo, `memory:<abs dir>` (contracts isFileMarkRepo)
 *
 * Aegis 8.2.4 H4: a `deleted` retirement retires the PATH only. The mark stays as hash-only (LiveMark.deleted): its
 * hashes still catch a copy or a move of the content anywhere in the repo (an ignored path, another worktree) until a
 * human reviews it (file.reviewed ends it); it is listed for review but no path lookup sees it. A later tainted write
 * to the path makes it a path mark again. `reverted` ends the mark as before.
 *
 * Retirement (revert or delete) is checked lazily on lookup through an injected `RetireCheck` (the impure half reads
 * the file and the anchor blob); a retirement it finds is dropped from the view and handed to `onRetire` once, so the
 * kernel can write file.mark.retired. No filesystem, no process here.
 */
import * as path from 'node:path';

/** sha256 of the empty string: a tainted row with no content is no mark (§4a "content length > 0"). */
export const EMPTY_SHA256 = 'sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

/** The log kinds foldFileMarks reads. */
export const FILE_MARK_FOLD_KINDS: readonly string[] = Object.freeze(['file.written', 'file.reviewed', 'file.mark.retired']);

/** A kernel log row (the shape the other supervisor folds take). */
export interface MarkLogRow {
  kind: string;
  at: string;
  payload: unknown;
  /** the row's principal: only the kernel's rows count when `kernelPrincipal` is given */
  principal?: string;
}

/** A live mark on one (repo, path). */
export interface LiveMark {
  repo: string;
  /** the realpath of the root it was written under; null for a row that named none (placed by repo only) */
  root: string | null;
  /** repo-relative, '/'-separated */
  rel: string;
  /** every tainted postHash written to this path while the mark lived (sticky: the first and all later ones) */
  hashes: readonly string[];
  /** the latest tainted postHash */
  postHash: string;
  /** the writer of the first tainted row and its time */
  hsid: string;
  at: string;
  /** the latest tainted row's time */
  lastAt: string;
  /** Aegis 8.2.4 H4: the path was retired `deleted`; only the hashes are live (until reviewed) */
  deleted?: true;
}

export type RetireWhy = 'reverted' | 'deleted';
/** Decides whether a live mark's file is gone or equals its blob at the anchor HEAD (pre-taint). null = still live. */
export type RetireCheck = (m: LiveMark) => RetireWhy | null;
/** A retirement the lookup found: the payload of the file.mark.retired row the kernel writes. */
export interface Retirement { repo: string; path: string; postHash: string; why: RetireWhy }

export interface FileMarksOptions {
  kernelPrincipal?: string;
  /** a C4 row with no repo/root: where its writer session lived (else the row is skipped) */
  placeOf?: (hsid: string) => { repo: string; root: string | null } | null;
  retireCheck?: RetireCheck;
  onRetire?: (r: Retirement) => void;
}

interface MutMark { repo: string; root: string | null; rel: string; hashes: string[]; postHash: string; hsid: string; at: string; lastAt: string; deleted?: true; aliases?: string[] }

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const keyOf = (repo: string, rel: string): string => `${repo}\u0000${rel}`;

/** A scope path as the indexes hold it: '/'-separated, no './' prefix, no trailing '/'; '' = the whole root. */
export function normRel(rel: string): string {
  let s = rel.replace(/\\/g, '/');
  while (s.startsWith('./')) s = s.slice(2);
  s = s.replace(/\/+/g, '/').replace(/\/$/, '');
  return s === '.' ? '' : s;
}

/** A memory dir's repo key prefix (memory:<abs dir>): its own repo, never re-placed by the writer session. */
const MEMORY_REPO_PREFIX = 'memory:';

/**
 * The live key a review or retirement ends: (repo, rel) itself, else (Aegis 824 Q9) the mark at the same root and
 * path that a re-placed row moved under the writer's common-dir key FROM this row's older key (its aliases). Another
 * repo's key (a re-clone at the same path) never ends it.
 */
function endKeyOf(live: Map<string, MutMark>, repo: string, root: string | null, rel: string): string {
  const k = keyOf(repo, rel);
  if (live.has(k) || root === null) return k;
  for (const [key, m] of live) if (m.root === root && m.rel === rel && m.aliases?.includes(repo)) return key;
  return k;
}

/** One fold step: apply a row (log order) to the live map. Pure apart from the map it is given. */
function stepMarks(live: Map<string, MutMark>, r: MarkLogRow, o: Pick<FileMarksOptions, 'kernelPrincipal' | 'placeOf'>): void {
  if (o.kernelPrincipal !== undefined && r.principal !== undefined && r.principal !== o.kernelPrincipal) return;
  const p = r.payload;
  if (!isObj(p) || typeof p.path !== 'string') return;
  const rel = normRel(p.path);
  if (rel === '') return;
  let repo = typeof p.repo === 'string' ? p.repo : null;
  let root = typeof p.root === 'string' ? p.root : null;
  switch (r.kind) {
    case 'file.written': {
      if (p.tainted !== true || typeof p.postHash !== 'string') return;
      // a C4 row with no repo is placed by its writer session; Aegis 824 Q9: so is a row whose repo is not the
      // writer's common-dir key (an older key form), so its mark folds with the current-form rows. A memory dir is its
      // own repo and is never re-placed.
      let alias: string | null = null;
      if (typeof p.hsid === 'string' && o.placeOf && (repo === null || !repo.startsWith(MEMORY_REPO_PREFIX))) {
        const at = o.placeOf(p.hsid);
        if (at && at.repo !== repo) {
          alias = repo;
          repo = at.repo;
          root = root ?? at.root;
        }
      }
      if (repo === null) return;
      const k = keyOf(repo, rel);
      const m = live.get(k);
      if (m && alias !== null && !(m.aliases ??= []).includes(alias)) m.aliases.push(alias);
      if (m) {
        // sticky (F5): a later tainted write adds its content to the same mark
        if (p.postHash !== EMPTY_SHA256) {
          if (!m.hashes.includes(p.postHash)) m.hashes.push(p.postHash);
          m.postHash = p.postHash;
        }
        m.lastAt = r.at;
        if (m.root === null && root !== null) m.root = root;
        delete m.deleted; // a tainted write to a deleted path marks the path again
        return;
      }
      if (p.postHash === EMPTY_SHA256) return;
      live.set(k, { repo, root, rel, hashes: [p.postHash], postHash: p.postHash, hsid: typeof p.hsid === 'string' ? p.hsid : '', at: r.at, lastAt: r.at, ...(alias !== null ? { aliases: [alias] } : {}) });
      return;
    }
    case 'file.mark.retired': {
      // Aegis 8.2.4 H4: a deleted path keeps its hashes (hash-only) until a human reviews them; reverted ends the mark
      const k = repo !== null ? endKeyOf(live, repo, root, rel) : null;
      if (k !== null && p.why === 'deleted') {
        const m = live.get(k);
        if (m) m.deleted = true;
        return;
      }
      if (k !== null) live.delete(k);
      return;
    }
    case 'file.reviewed': {
      // the human reviewed the file as it stood (the RPC bound the current hash), or its deleted content: the mark
      // ends whatever content it collected; a later tainted write starts a new one
      const k = repo !== null ? endKeyOf(live, repo, root, rel) : null;
      if (k !== null) live.delete(k);
      return;
    }
  }
}

const freeze = ({ aliases: _aliases, ...m }: MutMark): LiveMark => ({ ...m, hashes: Object.freeze([...m.hashes]) });

/** Is a fold result a path mark (not a hash-only deleted one)? */
const pathLive = (m: { deleted?: true }): boolean => m.deleted !== true;

/** Fold the rows (log order) into the live marks. Pure. */
export function foldFileMarks(rows: Iterable<MarkLogRow>, o: Pick<FileMarksOptions, 'kernelPrincipal' | 'placeOf'> = {}): LiveMark[] {
  const live = new Map<string, MutMark>();
  for (const r of rows) stepMarks(live, r, o);
  return [...live.values()].filter(pathLive).map(freeze);
}

/**
 * The live marks with their lookups. Build from the log once (`fromRows`), then `apply` each new row the kernel
 * writes (incremental: the live map steps, the indexes are rebuilt from it), so a reviewed or retired mark leaves both.
 */
export class FileMarks {
  readonly #o: FileMarksOptions;
  #live = new Map<string, MutMark>();
  #marks = new Map<string, LiveMark>();
  #byRoot = new Map<string, Map<string, LiveMark>>();
  #byRepo = new Map<string, LiveMark[]>();
  #byRepoHash = new Map<string, Set<string>>();
  /** Aegis 8.2.4 H4: the hash-only (deleted) marks per repo */
  #hashOnly = new Map<string, LiveMark[]>();

  constructor(o: FileMarksOptions = {}) {
    this.#o = o;
  }

  static fromRows(rows: Iterable<MarkLogRow>, o: FileMarksOptions = {}): FileMarks {
    const f = new FileMarks(o);
    for (const r of rows) stepMarks(f.#live, r, o);
    f.#rebuild();
    return f;
  }

  /** Fold one more row (a kind outside FILE_MARK_FOLD_KINDS is ignored). */
  apply(r: MarkLogRow): void {
    if (!FILE_MARK_FOLD_KINDS.includes(r.kind)) return;
    stepMarks(this.#live, r, this.#o);
    this.#rebuild();
  }

  #rebuild(): void {
    this.#marks.clear();
    this.#byRoot.clear();
    this.#byRepo.clear();
    this.#byRepoHash.clear();
    this.#hashOnly.clear();
    for (const m of this.#live.values()) this.#index(freeze(m));
  }

  #index(m: LiveMark): void {
    this.#marks.set(keyOf(m.repo, m.rel), m);
    let h = this.#byRepoHash.get(m.repo);
    if (!h) this.#byRepoHash.set(m.repo, (h = new Set()));
    for (const x of m.hashes) h.add(x);
    if (!pathLive(m)) {
      let d = this.#hashOnly.get(m.repo);
      if (!d) this.#hashOnly.set(m.repo, (d = []));
      d.push(m);
      return;
    }
    if (m.root !== null) {
      let r = this.#byRoot.get(m.root);
      if (!r) this.#byRoot.set(m.root, (r = new Map()));
      r.set(m.rel, m);
    }
    let l = this.#byRepo.get(m.repo);
    if (!l) this.#byRepo.set(m.repo, (l = []));
    l.push(m);
  }

  /** Lazy retirement: ask the hook; a retired mark leaves the view and is reported once (the kernel writes the row). */
  #stillLive(m: LiveMark): boolean {
    const why = this.#o.retireCheck?.(m) ?? null;
    if (why === null) return true;
    const k = keyOf(m.repo, m.rel);
    if (why === 'deleted') this.#live.get(k)!.deleted = true; // H4: hash-only until reviewed
    else this.#live.delete(k);
    this.#rebuild();
    this.#o.onRetire?.({ repo: m.repo, path: m.rel, postHash: m.postHash, why });
    return false;
  }

  /** The live mark on (root, rel), or null. */
  markAt(root: string, rel: string): LiveMark | null {
    const m = this.#byRoot.get(root)?.get(normRel(rel));
    return m && this.#stillLive(m) ? m : null;
  }

  /** Is (root, rel) live (path-sticky: whatever its content now)? */
  isLive(root: string, rel: string): boolean {
    return this.markAt(root, rel) !== null;
  }

  /** Is this content a live mark's anywhere in the repo (a copy, a rename, another worktree)? */
  hashLive(repo: string, hash: string): LiveMark | null {
    if (!this.#byRepoHash.get(repo)?.has(hash)) return null;
    for (const m of [...(this.#byRepo.get(repo) ?? [])]) if (m.hashes.includes(hash) && this.#stillLive(m)) return m;
    // H4: a deleted path's content is still marked wherever it lands (until reviewed)
    for (const m of this.#hashOnly.get(repo) ?? []) if (m.hashes.includes(hash)) return m;
    return null;
  }

  /** Aegis 8.2.4 H4: the repo's hash-only (deleted) marks, for the review list. */
  deletedFor(repo: string): LiveMark[] {
    return [...(this.#hashOnly.get(repo) ?? [])];
  }

  /** The repo's live marks (the review list; the "does this repo have any" gate). */
  liveFor(repo: string): LiveMark[] {
    return [...(this.#byRepo.get(repo) ?? [])].filter((m) => this.#stillLive(m));
  }

  /** Any live mark at or under `scopeRel` in this root ('' or '.' = the whole root)? Returns the first found. */
  anyLiveUnder(root: string, scopeRel: string): LiveMark | null {
    const scope = normRel(scopeRel);
    const r = this.#byRoot.get(root);
    if (!r) return null;
    for (const m of [...r.values()]) {
      if (scope !== '' && m.rel !== scope && !m.rel.startsWith(`${scope}/`)) continue;
      if (this.#stillLive(m)) return m;
    }
    return null;
  }

  /** The repos holding any live mark, path or hash-only (as folded; retirement is checked by the per-repo lookups). */
  repos(): string[] {
    return [...new Set([...this.#byRepo.keys(), ...this.#hashOnly.keys()])];
  }

  /** The marked root holding an absolute path (longest root first), with its repo-relative path; else null. */
  locate(abs: string): { root: string; rel: string } | null {
    let best: { root: string; rel: string } | null = null;
    for (const root of this.#byRoot.keys()) {
      const rel = path.relative(root, abs);
      if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) continue;
      if (best === null || root.length > best.root.length) best = { root, rel: normRel(rel) };
    }
    return best;
  }

  /** Every live mark (as folded; no retirement check). */
  all(): LiveMark[] {
    return [...this.#marks.values()];
  }
}

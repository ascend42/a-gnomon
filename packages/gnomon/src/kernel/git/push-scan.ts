/**
 * @symbol #git-verbs
 *
 * #git-verbs, the secret scan of a push (T-2026-12-22-003, Aegis 2026-12-22): Gnomon's push is scanned before its card.
 * It reads the git OBJECTS the push sends and never a diff, because a diff depends on attributes, merge mode, name
 * quoting and line structure, and the objects are exactly what leaves the machine.
 *
 *   what is read   `rev-list --objects <sha> ^<what the remote has>`, then `cat-file --batch-check` (type and size), then
 *                  `cat-file --batch`: every new commit (message, author, committer), every name in a new tree, every new
 *                  file, and the branch name. A file is read as it is and, when it holds NUL bytes, again without them
 *                  (UTF-16 of either byte order). Never replace refs, grafts or the commit-graph file.
 *   fail closed    `incomplete` holds the reason whenever anything was not read: a git call that failed, was killed or
 *                  answered short, a missing object, an object whose bytes are not its id, a commit whose parents are
 *                  neither new nor on the remote (a shallow clone), an object or a total over the limit, the deadline.
 *   what is new    a hit in a file is dropped only when the exact matched text is in the file at the same path in a commit
 *                  the remote has (the boundary commits); a hit in a name only when that path is there. A base that
 *                  cannot be read, a new or renamed path, and any hit in a commit are reported.
 *   the event loop an async runner (streamGit), pieces of PIECE bytes that overlap by OVERLAP, a yield at least every
 *                  SLICE_MS, one deadline for all of it. The rules are the linear matchers of secret-rules.ts.
 *
 * The matched text stays in this module's memory: a hit carries a place and its kinds. A name that is itself a hit is
 * shown with the match replaced by `[REDACTED:<kind>]`.
 */
import { spawn } from 'node:child_process';
import { createHash, type Hash } from 'node:crypto';
import { SECRET_MATCHERS } from '@a-company/gnomon-contracts';
import { ensureEmptyHooksDir, HARDENED_GIT_FLAGS, pinsEmptyHooks } from './scratch.js';

/* ── matching ───────────────────────────────────────────────────────────── */

export interface SecretSpan {
  kind: string;
  start: number;
  end: number;
  /** inside (or over) a match of an earlier rule: the earlier kind names it */
  covered: boolean;
}

type Matcher = { kind: string; find: (t: string) => Array<[number, number]> };

const PEM_MARK = /-----(BEGIN|END) [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/g;
/** How much of a private key next to its BEGIN or END line is compared with the remote's file. */
const PEM_CONTEXT = 2048;
function privateKeys(t: string): Array<[number, number]> {
  const marks = [...t.matchAll(PEM_MARK)].map((m) => ({ begin: m[1] === 'BEGIN', start: m.index, end: m.index + m[0].length }));
  return marks.map((m, i) => {
    if (!m.begin) return [Math.max(marks[i - 1]?.start ?? 0, m.end - PEM_CONTEXT), m.end];
    const next = marks[i + 1];
    return [m.start, Math.min(next ? (next.begin ? next.start : next.end) : t.length, m.end + PEM_CONTEXT)];
  });
}

/** The table's matchers in its order; both private-key rules are the one matcher above. */
const MATCHERS: readonly Matcher[] = SECRET_MATCHERS.filter((m, i) => m.kind !== 'private-key' || SECRET_MATCHERS.findIndex((x) => x.kind === m.kind) === i)
  .map((m) => ({ kind: m.kind, find: m.kind === 'private-key' ? privateKeys : (t) => m.find(t).map((x) => [x.start, x.end]) }));

const over = (all: readonly SecretSpan[], n: number, start: number, end: number): boolean => {
  for (let i = 0; i < n; i++) if (all[i]!.start < end && start < all[i]!.end) return true;
  return false;
};

/** Every secret-shaped span of `text`, in rule order. Time grows with the length of the text, never with its square. */
export function findSecrets(text: string): SecretSpan[] {
  const out: SecretSpan[] = [];
  for (const { kind, find } of MATCHERS) {
    const earlier = out.length;
    for (const [start, end] of find(text)) out.push({ kind, start, end, covered: over(out, earlier, start, end) });
  }
  return out;
}

/** `text` with every match replaced, for a name that has to be shown. */
export function redactSecrets(text: string): string {
  let out = '';
  let at = 0;
  for (const x of findSecrets(text).sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (x.start >= at) out += `${text.slice(at, x.start)}[REDACTED:${x.kind}]`;
    else if (x.end <= at) continue;
    at = x.end;
  }
  return out + text.slice(at);
}

/* ── the git runner ─────────────────────────────────────────────────────── */

export interface StreamOptions {
  cwd: string;
  env: Record<string, string>;
  input: string | Buffer;
  /** aborted: the child is killed */
  signal: AbortSignal;
  /** stdout, in order; the next chunk waits for the promise */
  onData: (chunk: Buffer) => void | Promise<void>;
}
export type StreamGit = (bin: string, args: readonly string[], o: StreamOptions) => Promise<{ code: number }>;

/** Spawn git with an argv (no shell), bytes in, bytes out as a stream. -1: a signal, an abort or no such program. */
export const streamGit: StreamGit = async (bin, args, o) => {
  if (o.signal.aborted) return { code: -1 };
  if (pinsEmptyHooks(args)) ensureEmptyHooksDir();
  const child = spawn(bin, [...args], { cwd: o.cwd, env: o.env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const kill = (): void => void child.kill('SIGKILL');
  const closed = new Promise<number>((resolve) => {
    child.on('error', () => resolve(-1));
    child.on('close', (code) => resolve(typeof code === 'number' ? code : -1));
  });
  o.signal.addEventListener('abort', kill, { once: true });
  child.stdin.on('error', () => undefined); // git ended before it read everything: its exit code says so
  try {
    child.stdin.end(o.input);
    for await (const c of child.stdout) await o.onData(c as Buffer);
    const code = await closed;
    return { code: o.signal.aborted ? -1 : code };
  } catch (e) {
    kill();
    await closed;
    if (e instanceof ScanStop) throw e;
    return { code: -1 };
  } finally {
    o.signal.removeEventListener('abort', kill);
  }
};

/* ── the scan ───────────────────────────────────────────────────────────── */

/** Measured on this repo (2026-12-22); the numbers are in docs/specs/gnomon.md §6.6. */
export interface PushScanLimits {
  /** one object */
  objectBytes: number;
  /** all new objects */
  totalBytes: number;
  objects: number;
  /** the whole scan */
  deadlineMs: number;
}
export const PUSH_SCAN_LIMITS: Readonly<PushScanLimits> = Object.freeze({ objectBytes: 32 * 1024 * 1024, totalBytes: 4 * 1024 * 1024 * 1024, objects: 1_000_000, deadlineMs: 60_000 });

export const PIECE = 16 * 1024;
export const OVERLAP = 2 * 1024;
const SLICE_MS = 8;
/** Distinct matches one path keeps for the comparison, and the characters all of them may hold; past it, the path is reported. */
const MATCHES_PER_PATH = 200;
const MATCH_CHARS = 32 * 1024 * 1024;
const BASE_LOOKUPS = 50_000;
const PATHS_PER_FILE = 64;
/** The longest path read, in bytes. Longer than macOS and Linux open: only a tree made by hand has one. */
const PATH_BYTES = 4096;

export type SecretPlace = 'file' | 'name' | 'commit' | 'branch';
export interface PushSecret {
  /** the path, the commit's short id, or the branch; a match inside it is redacted */
  file: string;
  kinds: string[];
  /** absent: the content of `file` */
  in?: Exclude<SecretPlace, 'file'>;
}
export interface PushScan {
  secrets: PushSecret[];
  /** why part of the push was not read (the words of the card), or null */
  incomplete: string | null;
  /** files over the size limit */
  unread: string[];
}

export interface PushScanInput {
  git: string;
  gitDir: string;
  cwd: string;
  env: Record<string, string>;
  sha: string;
  /** commits the remote has, by the kernel's own reading */
  not: readonly string[];
  branch: string;
  /** the remote has a branch of this name */
  branchKnown: boolean;
  signal?: AbortSignal;
  limits?: Partial<PushScanLimits>;
  stream?: StreamGit;
}

class ScanStop extends Error {}
interface PathHits {
  /** kind + NUL + matched text; emptied when there are too many to compare (`many`) */
  texts: Map<string, { kind: string; text: string; covered: boolean }>;
  many: Set<string> | null;
}
const ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const REASON = { failed: 'git failed', late: 'it took too long', path: 'it has a path too long to read', large: 'it is larger than Gnomon reads', shallow: 'part of its history is not in this repo' } as const;
const FLAGS = [...HARDENED_GIT_FLAGS, '-c', 'core.commitGraph=false'];

/** A path as raw bytes, one character per byte (git names are bytes). */
const shown = (bytes: string): string => redactSecrets(Buffer.from(bytes, 'latin1').toString('utf8'));

class PushScanner {
  readonly #i: PushScanInput;
  readonly #l: PushScanLimits;
  readonly #abort = new AbortController();
  readonly #signal: AbortSignal;
  readonly #reasons = new Set<string>();
  readonly #unread: string[] = [];
  readonly #out: PushSecret[] = [];
  #slice = performance.now();

  readonly #new: string[] = [];
  /** the new objects, by kind of object, in rev-list order */
  readonly #ids = { commit: [] as string[], tree: [] as string[], blob: [] as string[] };
  readonly #size = new Map<string, number>();
  readonly #trees = new Set<string>();
  readonly #boundary: string[] = [];
  /** the new commits and the boundary: every parent of a new commit is one of them */
  readonly #known = new Set<string>();
  /** new object → the paths the new trees hold it at (a tree: the first one read; a file: PATHS_PER_FILE at most) */
  readonly #at = new Map<string, Set<string>>();
  /** path → what matched in its new versions */
  readonly #hits = new Map<string, PathHits>();
  #hitChars = 0;
  /** a path whose last name matched → its kinds */
  readonly #names = new Map<string, string[]>();

  constructor(i: PushScanInput) {
    this.#i = i;
    this.#l = { ...PUSH_SCAN_LIMITS, ...i.limits };
    this.#signal = i.signal ? AbortSignal.any([i.signal, this.#abort.signal]) : this.#abort.signal;
  }

  async run(): Promise<PushScan> {
    const timer = setTimeout(() => this.#abort.abort(), this.#l.deadlineMs);
    try {
      if (!this.#i.branchKnown) this.#report(this.#i.branch, findSecrets(this.#i.branch), 'branch');
      await this.#list();
      await this.#sizes();
      for (const x of [...this.#ids.commit, ...this.#boundary]) this.#known.add(x);
      for (const x of this.#ids.tree) this.#trees.add(x);
      await this.#read(this.#ids.commit, (id, b) => this.#commit(id, b));
      await this.#read(this.#ids.tree, (id, b) => this.#tree(id, b));
      await this.#read(this.#ids.blob, (id, b) => this.#blob(id, b));
    } catch (e) {
      if (!(e instanceof ScanStop)) this.#reasons.add(REASON.failed);
    }
    try {
      await this.#dropKnown();
    } catch {
      // the base could not be read: what is left is reported
    }
    if (this.#signal.aborted) this.#reasons.add(REASON.late);
    clearTimeout(timer);
    for (const [p, h] of this.#hits) {
      const left = [...h.texts.values()];
      const own = left.filter((x) => !x.covered);
      const kinds = [...new Set([...(h.many ?? []), ...(own.length ? own : left).map((x) => x.kind)])];
      if (kinds.length) this.#out.push({ file: shown(p), kinds });
    }
    for (const [p, kinds] of this.#names) this.#out.push({ file: shown(p), kinds, in: 'name' });
    const order = { branch: 0, commit: 1, name: 2, file: 3 };
    this.#out.sort((a, b) => order[a.in ?? 'file'] - order[b.in ?? 'file'] || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
    if (this.#unread.length) this.#reasons.add(this.#unread.length === 1 ? '1 file is too large to read' : `${this.#unread.length} files are too large to read`);
    return { secrets: this.#out, incomplete: this.#reasons.size ? [...this.#reasons].join('; ') : null, unread: this.#unread.sort() };
  }

  /** Give the event loop its turn; stop at the deadline. */
  async #breathe(): Promise<void> {
    if (performance.now() - this.#slice > SLICE_MS) {
      await new Promise<void>((r) => setImmediate(r));
      this.#slice = performance.now();
    }
    if (this.#signal.aborted) throw this.#stop(REASON.late);
  }

  #stop(reason: string): ScanStop {
    this.#reasons.add(this.#signal.aborted ? REASON.late : reason);
    return new ScanStop(reason);
  }

  async #git(args: readonly string[], input: string | Buffer, onData: StreamOptions['onData']): Promise<void> {
    const r = await (this.#i.stream ?? streamGit)(this.#i.git, [...FLAGS, '--git-dir', this.#i.gitDir, ...args], { cwd: this.#i.cwd, env: this.#i.env, input, signal: this.#signal, onData });
    if (r.code !== 0) throw this.#stop(REASON.failed);
  }

  /** One git call's output, line by line (bytes as latin1); a last line with no end is a cut answer. */
  async #lines(args: readonly string[], input: string | Buffer, on: (line: string) => void): Promise<void> {
    let rest = '';
    await this.#git(args, input, async (c) => {
      const parts = (rest + c.toString('latin1')).split('\n');
      rest = parts.pop()!;
      for (const l of parts) on(l);
      await this.#breathe();
    });
    if (rest !== '') throw this.#stop(REASON.failed);
  }

  async #list(): Promise<void> {
    await this.#lines(['rev-list', '--objects', '--no-object-names', '--boundary', '--stdin'], [this.#i.sha, ...this.#i.not.map((x) => `^${x}`)].join('\n') + '\n', (l) => {
      const edge = l.startsWith('-');
      const id = edge ? l.slice(1) : l;
      if (!ID.test(id)) throw this.#stop(REASON.failed);
      (edge ? this.#boundary : this.#new).push(id);
      if (this.#new.length > this.#l.objects) throw this.#stop(REASON.large);
    });
    // the pushed commit itself comes first; no line at all is an answer only when the remote has something
    if (this.#new.length > 0 ? this.#new[0] !== this.#i.sha : this.#i.not.length === 0) throw this.#stop(REASON.failed);
  }

  async #sizes(): Promise<void> {
    if (!this.#new.length) return;
    let n = 0;
    let total = 0;
    await this.#lines(['cat-file', '--batch-check'], `${this.#new.join('\n')}\n`, (l) => {
      const [id, type, size] = l.split(' ');
      if (id !== this.#new[n++] || (type !== 'commit' && type !== 'tree' && type !== 'blob') || !/^\d+$/.test(size ?? '')) throw this.#stop(REASON.failed);
      this.#size.set(id!, Number(size));
      total += Number(size);
      this.#ids[type].push(id!);
    });
    if (n !== this.#new.length) throw this.#stop(REASON.failed);
    if (total > this.#l.totalBytes) this.#reasons.add(REASON.large);
  }

  #readBytes = 0;
  /** Every listed object, in order, its bytes checked against its id. Past the limits: said, not read. */
  async #read(list: readonly string[], on: (id: string, body: Buffer) => Promise<void>, base = false): Promise<void> {
    const want: string[] = [];
    for (const id of list) {
      const size = this.#size.get(id)!;
      if (size > this.#l.objectBytes) {
        if (!base) this.#unread.push(this.#known.has(id) ? `commit ${id.slice(0, 12)}` : shown(this.#paths(id)[0]!));
      } else if (this.#readBytes + size > this.#l.totalBytes) break;
      else {
        this.#readBytes += size;
        want.push(id);
      }
    }
    if (!want.length) return;
    let n = 0;
    let head: Buffer = Buffer.alloc(0);
    let body: { id: string; size: number; parts: Buffer[]; got: number; hash: Hash } | null = null;
    await this.#git(['cat-file', '--batch', '--buffer'], `${want.join('\n')}\n`, async (chunk) => {
      for (let c = chunk; c.length > 0; ) {
        if (!body) {
          const nl = c.indexOf(10);
          head = Buffer.concat([head, nl < 0 ? c : c.subarray(0, nl)]);
          if (nl < 0) return;
          c = c.subarray(nl + 1);
          const [id, type, size] = head.toString('latin1').split(' ');
          head = Buffer.alloc(0);
          if (id !== want[n++] || Number(size) !== this.#size.get(id!)) throw this.#stop(REASON.failed);
          body = { id: id!, size: Number(size), parts: [], got: 0, hash: createHash(id!.length === 64 ? 'sha256' : 'sha1').update(`${type} ${size}\0`) };
        }
        const part = c.subarray(0, body.size - body.got);
        if (part.length) {
          body.parts.push(part);
          body.hash.update(part);
          body.got += part.length;
          c = c.subarray(part.length);
        }
        await this.#breathe();
        if (body.got === body.size && c.length > 0) {
          if (c[0] !== 10 || body.hash.digest('hex') !== body.id) throw this.#stop(REASON.failed);
          c = c.subarray(1);
          const done = body;
          body = null;
          await on(done.id, Buffer.concat(done.parts));
        }
      }
    });
    if (n !== want.length || body) throw this.#stop(REASON.failed);
  }

  async #commit(id: string, body: Buffer): Promise<void> {
    const spans: SecretSpan[] = [];
    await this.#pieces(body, (t) => void spans.push(...findSecrets(t)));
    this.#report(id.slice(0, 12), spans, 'commit');
    const blank = body.indexOf('\n\n'); // -1: a commit with no message and no blank line is all head
    const head = body.toString('latin1', 0, blank < 0 ? body.length : blank);
    // a parent git did not walk to: a shallow clone, or a file in .git that hides history
    if ([...head.matchAll(/^parent ([0-9a-f]+)$/gm)].some((m) => !this.#known.has(m[1]!))) this.#reasons.add(REASON.shallow);
  }

  readonly #nameKinds = new Map<string, string[]>();
  async #tree(id: string, body: Buffer): Promise<void> {
    const idBytes = id.length / 2;
    const [dir] = this.#at.get(id) ?? []; // absent: the root of a commit (git lists a tree before what is in it)
    for (let p = 0; p < body.length; ) {
      const sp = body.indexOf(32, p);
      const nul = body.indexOf(0, sp);
      if (sp < 0 || nul < 0 || nul + 1 + idBytes > body.length) throw this.#stop(REASON.failed);
      if ((dir === undefined ? 0 : dir.length + 1) + nul - sp - 1 > PATH_BYTES) throw this.#stop(REASON.path);
      const name = body.toString('latin1', sp + 1, nul);
      const child = body.toString('hex', nul + 1, nul + 1 + idBytes);
      p = nul + 1 + idBytes;
      const at = dir === undefined ? name : `${dir}/${name}`;
      if (this.#size.has(child)) {
        const paths = this.#at.get(child);
        if (!paths) this.#at.set(child, new Set([at]));
        else if (!this.#trees.has(child) && paths.size < PATHS_PER_FILE) paths.add(at);
      }
      let kinds = this.#nameKinds.get(name);
      if (!kinds) {
        const found: SecretSpan[] = [];
        await this.#pieces(Buffer.from(name, 'latin1'), (t) => void found.push(...findSecrets(t)));
        this.#nameKinds.set(name, (kinds = kindsOf(found)));
      }
      if (kinds.length) this.#names.set(at, kinds);
      await this.#breathe();
    }
  }

  async #blob(id: string, body: Buffer): Promise<void> {
    const take = (t: string): void => {
      for (const x of findSecrets(t)) {
        const text = Buffer.from(t.slice(x.start, x.end)).toString(); // its own copy: a slice keeps the whole piece alive
        for (const at of this.#paths(id)) this.#hit(at, x, text);
      }
    };
    await this.#pieces(body, take);
    const plain = await this.#withoutNuls(body);
    if (plain) await this.#pieces(plain, take);
  }

  #hit(at: string, x: SecretSpan, text: string): void {
    let h = this.#hits.get(at);
    if (!h) this.#hits.set(at, (h = { texts: new Map(), many: null }));
    if (h.many) return void h.many.add(x.kind);
    const key = `${x.kind}\0${text}`;
    const seen = h.texts.get(key);
    if (seen) return void (seen.covered &&= x.covered);
    h.texts.set(key, { kind: x.kind, text, covered: x.covered });
    this.#hitChars += text.length;
    if (h.texts.size > MATCHES_PER_PATH || this.#hitChars > MATCH_CHARS) {
      h.many = new Set([...h.texts.values()].map((y) => y.kind));
      h.texts.clear();
    }
  }

  #report(file: string, spans: readonly SecretSpan[], where: 'commit' | 'branch'): void {
    const kinds = kindsOf(spans);
    if (kinds.length) this.#out.push({ file: redactSecrets(file), kinds, in: where });
  }

  /** `body` as text in overlapping pieces, each cut at a character. */
  async #pieces(body: Buffer, on: (text: string) => void): Promise<void> {
    const cut = (n: number): number => {
      for (let k = 0; k < 3 && n < body.length && (body[n]! & 0xc0) === 0x80; k++) n--;
      return n;
    };
    for (let p = 0; p < body.length; ) {
      const end = cut(Math.min(body.length, p + PIECE));
      on(body.toString('utf8', p, end));
      await this.#breathe();
      if (end >= body.length) return;
      p = cut(end - OVERLAP);
    }
  }

  async #withoutNuls(body: Buffer): Promise<Buffer | null> {
    if (!body.includes(0)) return null;
    const out = Buffer.allocUnsafe(body.length);
    let n = 0;
    for (let p = 0; p < body.length; p++) {
      if (body[p] !== 0) out[n++] = body[p]!;
      if (p % 65536 === 65535) await this.#breathe();
    }
    return out.subarray(0, n);
  }

  /** Where a new object is; its id when no new tree holds it. */
  #paths(id: string): string[] {
    return [...(this.#at.get(id) ?? [`object ${id.slice(0, 12)}`])];
  }

  /** Drop what the remote has already: the same text at the same path (a name: the same path) in a boundary commit. */
  async #dropKnown(): Promise<void> {
    const base = [...new Set([...this.#boundary, ...(this.#boundary.length ? [] : this.#i.not)])];
    const asks: Array<{ commit: string; path: string }> = [];
    for (const path of new Set([...[...this.#hits].filter(([, h]) => !h.many).map(([p]) => p), ...this.#names.keys()])) {
      if (path.includes('\n')) continue; // the batch input has one object a line
      for (const commit of base) asks.push({ commit, path });
    }
    if (!asks.length || asks.length > BASE_LOOKUPS) return;
    const there = new Set<string>();
    const blobs = new Map<string, Set<string>>();
    let n = 0;
    await this.#lines(['cat-file', '--batch-check'], Buffer.from(asks.map((a) => `${a.commit}:${a.path}\n`).join(''), 'latin1'), (l) => {
      const a = asks[n++];
      const m = /^([0-9a-f]{40}(?:[0-9a-f]{24})?) (blob|tree) (\d+)$/.exec(l);
      if (!a || !m) return;
      there.add(a.path);
      if (m[2] !== 'blob' || !this.#hits.has(a.path)) return;
      this.#size.set(m[1]!, Number(m[3]));
      blobs.set(m[1]!, (blobs.get(m[1]!) ?? new Set()).add(a.path));
    });
    if (n !== asks.length) return;
    for (const p of there) this.#names.delete(p);
    this.#readBytes = 0;
    await this.#read([...blobs.keys()], async (id, body) => {
      const plain = await this.#withoutNuls(body);
      for (const path of blobs.get(id)!) {
        const { texts } = this.#hits.get(path)!;
        for (const [key, { text }] of [...texts]) {
          if (body.includes(text) || plain?.includes(text)) texts.delete(key);
          await this.#breathe();
        }
      }
    }, true);
  }
}

const kindsOf = (spans: readonly SecretSpan[]): string[] => [...new Set(spans.filter((x) => !x.covered).map((x) => x.kind))];

/** Scan what `git push <sha>` sends to a remote that has `not`. Never throws; what was not read is `incomplete`. */
export const scanPush = (i: PushScanInput): Promise<PushScan> => new PushScanner(i).run();

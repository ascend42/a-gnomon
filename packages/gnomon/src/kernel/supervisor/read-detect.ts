/**
 * @symbol #read-detect
 * @symbol #file-marks
 * Gnomon taint arc D4 §4b (arky-d4-plan; decision F7, the full set of reads that taint): the PURE half of read
 * detection. It names WHICH paths a tool result may carry the text of; the supervisor resolves them against the
 * session cwd and asks #file-marks whether any is live. No filesystem, no process here.
 *
 *   Grep          grepContentPaths(output, input): output_mode `content` only (files_with_matches and count carry no
 *                 file text). Every `path:` / `path-N-` prefix a line could have is a candidate (over-matching is
 *                 safe: a candidate is only a lookup); the single searched file when input.path names one; and a
 *                 scope (input.path or the cwd) when the output is non-empty but no line yields a candidate.
 *   Bash readers  bashReaderOperands(command): the file operands of cat head tail less more bat nl sed awk grep rg jq
 *                 yq xxd od strings sort uniq cut column diff (and a few kin), through #shell-readonly's parser,
 *                 following `cd`, wrappers, `sh -c` and substitutions. A glob operand gives its literal directory;
 *                 an operand the parser can't make literal (a variable, a substitution, xargs or find -exec feeding
 *                 a reader) makes the scan `opaque` (fail closed: the caller checks the whole cwd scope).
 *   git           gitContentScope(command): git diff, show, log -p|--patch|-L, blame, stash show, grep, cat-file -p,
 *                 diff-tree/-index/-files -p, format-patch: the pathspec (cwd-relative, or repo-top for `rev:path`
 *                 and `:(top)`) or the whole repo.
 */
import * as path from 'node:path';
import { parseShell, type Cmd, type List, type Word } from './shell-readonly.js';
import { commandName } from './net-class.js';

const MAX_DEPTH = 8;
const MAX_CANDIDATES = 4096;
const MAX_LINE_CANDIDATES = 32;
const MAX_PATH = 4096;

/* ── Grep ─────────────────────────────────────────────────────────────────────────────────────────────────────── */

/** What a Grep result may carry: nothing (`none`), or the candidate paths plus a fail-closed scope. */
export type GrepRead =
  | { kind: 'none' }
  | {
      kind: 'content';
      /** paths as printed (absolute, or relative to the cwd); check each with isLive / locate */
      candidates: string[];
      /** set when the output can't be tied to paths: any live mark under it (input.path, '' = the cwd) taints */
      scope: string | null;
    };

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The paths a Grep tool result may hold the text of (spec §3.4.7). */
export function grepContentPaths(output: string, input: unknown): GrepRead {
  const o = isObj(input) ? input : {};
  if (o.output_mode !== 'content') return { kind: 'none' };
  if (typeof output !== 'string' || output.trim() === '') return { kind: 'none' };
  const inPath = typeof o.path === 'string' && o.path.length > 0 && o.path.length <= MAX_PATH ? o.path : null;
  const numbered = o['-n'] !== false;
  const context = ['-A', '-B', '-C'].some((k) => typeof o[k] === 'number' && (o[k] as number) > 0);
  const out = new Set<string>();
  let overflow = false;
  let fromLines = 0;
  for (const line of output.split(/\r?\n/)) {
    if (line === '' || line === '--') continue;
    let n = 0;
    for (let i = 1; i < line.length && i <= MAX_PATH; i++) {
      const ch = line[i];
      // `path:…` (a match line, numbered or not); `path-N-` / `path-N:` (a numbered context line); `path-…` (an
      // unnumbered context line) only when context was asked for without numbers
      const hit = ch === ':' || (ch === '-' && (numbered ? /^-\d+[-:]/.test(line.slice(i, i + 24)) : context));
      if (!hit) continue;
      if (++n > MAX_LINE_CANDIDATES) {
        overflow = true;
        break;
      }
      out.add(line.slice(0, i));
      fromLines++;
      if (out.size > MAX_CANDIDATES) break;
    }
    if (out.size > MAX_CANDIDATES) {
      overflow = true;
      break;
    }
  }
  if (inPath !== null) out.add(inPath);
  const scope = fromLines === 0 || overflow ? (inPath ?? '') : null;
  return { kind: 'content', candidates: [...out], scope };
}

/* ── words ────────────────────────────────────────────────────────────────────────────────────────────────────── */

/** A word as operand text: literal strings (a brace expands), or a glob's literal directory, or null (opaque). */
interface WordVal { strs: string[]; glob: boolean }

function wordVal(w: Word, home: string | null): WordVal | null {
  let acc: string[] = [''];
  let glob = false;
  for (const p of w.parts) {
    if (p.t === 'lit') acc = acc.map((s) => s + p.v);
    else if (p.t === 'tilde') {
      if (home === null) return null;
      acc = acc.map((s) => s + home);
    } else if (p.t === 'brace') {
      const next: string[] = [];
      for (const s of acc) for (const v of p.vals) next.push(s + v);
      if (next.length > 64) return null;
      acc = next;
    } else if (p.t === 'glob') {
      glob = true;
      acc = acc.map((s) => s + '\u0000'); // the cut point
    } else return null;
  }
  if (!glob) return { strs: acc, glob };
  // a glob: everything before the first glob char's segment is the literal directory it lists
  return { strs: acc.map((s) => globDir(s.slice(0, s.indexOf('\u0000')))), glob };
}

/** The literal directory a glob prefix lists ('' = the cwd). */
function globDir(prefix: string): string {
  const k = Math.max(prefix.lastIndexOf('/'), path.sep === '\\' ? prefix.lastIndexOf('\\') : -1);
  return k < 0 ? '' : k === 0 ? prefix.slice(0, 1) : prefix.slice(0, k);
}

/* ── the walk ─────────────────────────────────────────────────────────────────────────────────────────────────── */

const SHELLS: ReadonlySet<string> = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);
/** wrappers that run the rest as a command; value: their options that take a value */
const WRAPPERS: Readonly<Record<string, ReadonlySet<string>>> = {
  command: new Set(), builtin: new Set(), exec: new Set(['-a']), nohup: new Set(), time: new Set(['-f', '-o']), nice: new Set(['-n']),
  sudo: new Set(['-u', '-g', '-h', '-p', '-C', '-D', '-r', '-t', '-U']), doas: new Set(['-u', '-C']), stdbuf: new Set(['-i', '-o', '-e']), noglob: new Set(),
  timeout: new Set(['-s', '-k']), gtimeout: new Set(['-s', '-k']),
};

/** An argv word: its literal values, or null (not literal). */
type Arg = WordVal | null;

interface Walk {
  home: string | null;
  /** the cwd the next command runs in, relative to the command's start cwd ('' = it); null = unknown */
  cwd: string | null;
  onCmd: (argv: readonly Arg[], cwd: string | null, inRedirs: readonly Arg[], w: Walk, depth: number) => void;
  opaque: boolean;
}

/** Join a cwd and an operand: absolute operands stand; relative ones under an unknown cwd are opaque. */
function under(cwd: string | null, op: string, w: Walk): string | null {
  if (path.isAbsolute(op) || op.startsWith('/')) return op;
  if (cwd === null) {
    w.opaque = true;
    return null;
  }
  if (cwd === '') return op === '' ? '.' : op;
  return op === '' ? cwd : path.join(cwd, op);
}

function walkList(list: List, w: Walk, depth: number): void {
  const start = w.cwd;
  for (const it of list.items) for (const c of it.pipe.cmds) walkCmd(c, w, depth);
  // a cd in a subshell or substitution does not leave it; a top-level list keeps the walk's cwd
  if (depth > 0) w.cwd = start;
}

function subsIn(words: readonly Word[], w: Walk, depth: number): void {
  for (const x of words) for (const p of x.parts) if (p.t === 'sub') {
    if (depth >= MAX_DEPTH) w.opaque = true;
    else walkList(p.list, w, depth + 1);
  }
}

function walkCmd(c: Cmd, w: Walk, depth: number): void {
  if (c.t === 'subshell') {
    const start = w.cwd;
    walkList(c.body, w, depth + 1);
    w.cwd = start;
    return;
  }
  if (c.t === 'for') {
    subsIn(c.items, w, depth);
    walkList(c.body, w, depth);
    return;
  }
  if (c.t === 'case') {
    subsIn([c.subject], w, depth);
    for (const cl of c.clauses) walkList(cl.body, w, depth);
    return;
  }
  subsIn([...c.assigns, ...c.words, ...c.redirs.flatMap((r) => (r.target ? [r.target] : []))], w, depth);
  const argv = c.words.map((x) => wordVal(x, w.home));
  const inRedirs = c.redirs.filter((r) => r.op === '<' && r.target).map((r) => wordVal(r.target!, w.home));
  // `cd <dir>`: the next commands run there (a dir the parser can't make literal makes it unknown)
  if (argv.length && argv[0] && !argv[0].glob && argv[0].strs.length === 1 && commandName(argv[0].strs[0]!) === 'cd') {
    const dest = argv.slice(1).find((a) => !(a && a.strs.length === 1 && a.strs[0]!.startsWith('-')));
    if (!dest || dest.glob || dest.strs.length !== 1 || dest.strs[0] === '-' || dest.strs[0] === '') w.cwd = null;
    else w.cwd = path.isAbsolute(dest.strs[0]!) || dest.strs[0]!.startsWith('/') ? dest.strs[0]! : w.cwd === null ? null : w.cwd === '' ? dest.strs[0]! : path.join(w.cwd, dest.strs[0]!);
    return;
  }
  w.onCmd(argv, w.cwd, inRedirs, w, depth);
}

/** Strip env assignments and wrappers: the index of the real command name, or -1. */
function commandStart(argv: readonly Arg[]): number {
  let i = 0;
  for (let guard = 0; guard < 16 && i < argv.length; guard++) {
    const a = argv[i];
    if (!a || a.strs.length !== 1) return i;
    const s = a.strs[0]!;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(s)) {
      i++;
      continue;
    }
    const n = commandName(s);
    if (n === 'env') {
      i++;
      while (i < argv.length && argv[i] && argv[i]!.strs.length === 1 && (argv[i]!.strs[0]!.startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(argv[i]!.strs[0]!))) {
        const f = argv[i]!.strs[0]!;
        i += f === '-u' || f === '-C' || f === '-S' ? 2 : 1;
      }
      continue;
    }
    const wrap = WRAPPERS[n];
    if (wrap) {
      i++;
      while (i < argv.length && argv[i] && argv[i]!.strs.length === 1 && argv[i]!.strs[0]!.startsWith('-')) i += wrap.has(argv[i]!.strs[0]!) ? 2 : 1;
      if (n === 'timeout' || n === 'gtimeout') i++; // the duration
      continue;
    }
    return i;
  }
  return i < argv.length ? i : -1;
}

/** Parse and walk a script; a script the parser refuses is token-scanned by `fallback`. */
function walkScript(script: string, w: Walk, depth: number, fallback: (toks: string[]) => void): void {
  let list: List;
  try {
    list = parseShell(script);
  } catch {
    const segs = script.replace(/\\\n/g, ' ').split(/[;&|()<>`\n{}]+|\$\(/);
    for (const seg of segs) {
      const toks = seg.split(/\s+/).filter(Boolean).map((t) => t.replace(/^["']|["']$/g, ''));
      if (toks.length) fallback(toks);
    }
    return;
  }
  walkList(list, w, depth);
}

/** Run a nested script's walk from `cwd`; its cds stay inside it. */
function nested(w: Walk, cwd: string | null, f: () => void): void {
  const save = w.cwd;
  w.cwd = cwd;
  f();
  w.cwd = save;
}

/** A nested `sh -c <script>` / `eval …` script among the args, or undefined. */
function nestedScript(name: string, rest: readonly Arg[], w: Walk): string | null | undefined {
  if (name === 'eval') {
    if (rest.some((a) => !a || a.strs.length !== 1)) return null;
    return rest.map((a) => a!.strs[0]!).join(' ');
  }
  if (!SHELLS.has(name)) return undefined;
  const k = rest.findIndex((a) => a !== null && a.strs.length === 1 && /^-[a-z]*c[a-z]*$/i.test(a.strs[0]!));
  if (k < 0) return undefined;
  const s = rest[k + 1];
  if (!s || s.glob || s.strs.length !== 1) {
    w.opaque = true;
    return null;
  }
  return s.strs[0]!;
}

/* ── Bash readers ─────────────────────────────────────────────────────────────────────────────────────────────── */

/** The commands whose file operands print file text (decision F7), plus their kin. */
export const BASH_READERS: ReadonlySet<string> = new Set([
  'cat', 'head', 'tail', 'less', 'more', 'bat', 'batcat', 'nl', 'sed', 'awk', 'gawk', 'mawk', 'nawk', 'grep', 'egrep', 'fgrep', 'zgrep', 'rg', 'ag', 'ack',
  'jq', 'yq', 'xxd', 'od', 'hexdump', 'hd', 'strings', 'sort', 'uniq', 'cut', 'column', 'diff', 'colordiff', 'sdiff', 'diff3',
  'tac', 'rev', 'fold', 'fmt', 'paste', 'comm', 'join', 'pr', 'expand', 'unexpand', 'base64', 'iconv', 'zcat', 'gzcat', 'zless', 'zmore', 'view',
]);

/** Commands that run a reader on operands named elsewhere (stdin, a search). */
const FEEDERS: ReadonlySet<string> = new Set(['xargs', 'find', 'fd', 'parallel']);
/** Searchers that read the cwd tree when given no path (rg, ag, ack; grep only when recursive). */
const IMPLICIT_CWD: ReadonlySet<string> = new Set(['rg', 'ag', 'ack']);
const GREPS: ReadonlySet<string> = new Set(['grep', 'egrep', 'fgrep', 'zgrep', 'rg', 'ag', 'ack']);
/** Searcher options that take the next word as their value (so it is not the pattern or a path). */
const GREP_VALUE_SHORT = 'efmABCdDgtTjMEr';
const GREP_VALUE_LONG: ReadonlySet<string> = new Set([
  '--regexp', '--file', '--max-count', '--after-context', '--before-context', '--context', '--directories', '--devices', '--include', '--exclude', '--exclude-dir',
  '--exclude-from', '--label', '--binary-files', '--group-separator', '--glob', '--iglob', '--threads', '--max-columns', '--type', '--type-not', '--encoding', '--replace',
  '--max-depth', '--max-filesize', '--sort', '--sortr', '--colors', '--color', '--context-separator', '--field-context-separator', '--field-match-separator',
  '--path-separator', '--pre', '--pre-glob', '--type-add', '--type-clear', '--engine', '--dfa-size-limit', '--regex-size-limit', '--ignore-file', '--hyperlink-format',
]);
/** Searcher flags whose output is names or counts only (no file text). */
const GREP_NAMES_SHORT = 'lLcq';
const GREP_NAMES_LONG: ReadonlySet<string> = new Set(['--files-with-matches', '--files-without-match', '--count', '--count-matches', '--quiet', '--files']);

/** What a Bash command's readers read. */
export interface ReaderScan {
  /** operands as written, joined under any `cd` (absolute or cwd-relative); a directory means its tree */
  paths: string[];
  /** a reader's operands could not be named (a variable, a substitution, xargs or find -exec into a reader, an
   *  unknown cwd): fail closed, any live mark under the cwd scope taints */
  opaque: boolean;
  /** the reader commands seen (names) */
  readers: string[];
}

interface Parsed { pos: Arg[]; flags: Set<string>; pattern: boolean }

/** A searcher's argv: positional args (values of valued options skipped), the flags seen, whether -e/-f gave a pattern. */
function grepArgs(args: readonly Arg[]): Parsed {
  const pos: Arg[] = [];
  const flags = new Set<string>();
  let pattern = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const s = a && a.strs.length === 1 && !a.glob ? a.strs[0]! : null;
    if (s === null || !s.startsWith('-') || s === '-') {
      pos.push(a);
      continue;
    }
    if (s === '--') {
      pos.push(...args.slice(i + 1));
      break;
    }
    if (s.startsWith('--')) {
      const [name] = s.split('=', 1) as [string];
      flags.add(name);
      if (name === '--regexp' || name === '--file') pattern = true;
      if (!s.includes('=') && GREP_VALUE_LONG.has(name)) i++;
      continue;
    }
    for (let j = 1; j < s.length; j++) {
      const ch = s[j]!;
      flags.add(`-${ch}`);
      if (ch === 'e' || ch === 'f') pattern = true;
      if (GREP_VALUE_SHORT.includes(ch)) {
        if (j === s.length - 1) i++;
        break;
      }
    }
  }
  return { pos, flags, pattern };
}

function readerCmd(name: string, rest: readonly Arg[], cwd: string | null, inRedirs: readonly Arg[], w: Walk, out: ReaderScan): void {
  const take = (a: Arg): void => {
    if (a === null) {
      w.opaque = true;
      return;
    }
    for (const s of a.strs) {
      if (s === '-' && !a.glob) continue;
      const p = under(cwd, s, w);
      if (p !== null) out.paths.push(p);
    }
  };
  out.readers.push(name);
  for (const r of inRedirs) take(r);
  if (GREPS.has(name)) {
    const g = grepArgs(rest);
    if ([...GREP_NAMES_SHORT].some((c) => g.flags.has(`-${c}`)) || [...g.flags].some((f) => GREP_NAMES_LONG.has(f))) return;
    if (name === 'ag' && g.flags.has('-g')) return;
    const files = g.pattern ? g.pos : g.pos.slice(1);
    const recursive = IMPLICIT_CWD.has(name) || g.flags.has('-r') || g.flags.has('-R') || g.flags.has('--recursive') || g.flags.has('--dereference-recursive');
    if (!files.length && recursive) take({ strs: [''], glob: false });
    for (const a of files) take(a);
    return;
  }
  let ended = false;
  for (const a of rest) {
    const s = a && a.strs.length === 1 && !a.glob ? a.strs[0]! : null;
    if (!ended && s === '--') {
      ended = true;
      continue;
    }
    if (!ended && s !== null && s.startsWith('-') && s !== '-') continue;
    // option values and sed/awk/jq programs ride along as operands: a lookup that matches nothing is harmless
    take(a);
  }
}

/** The file operands of the reader commands in a Bash command (spec §3.4.7). `home` expands `~` (else opaque). */
export function bashReaderOperands(command: string, o: { home?: string } = {}): ReaderScan {
  const out: ReaderScan = { paths: [], opaque: false, readers: [] };
  if (typeof command !== 'string' || !command.trim()) return out;
  const w: Walk = {
    home: o.home ?? null,
    cwd: '',
    opaque: false,
    onCmd: (argv, cwd, inRedirs, ww, depth) => {
      // `$(< file)` / `< file` with no command: the file's text is the output
      if (argv.length === 0) {
        for (const r of inRedirs) readerCmd('<', [], cwd, [r], ww, out);
        return;
      }
      const i = commandStart(argv);
      if (i < 0) return;
      const a0 = argv[i];
      if (!a0 || a0.strs.length !== 1 || a0.glob) {
        if (argv.slice(i + 1).some((a) => a && a.strs.some((s) => BASH_READERS.has(commandName(s))))) ww.opaque = true;
        return;
      }
      const name = commandName(a0.strs[0]!);
      const rest = argv.slice(i + 1);
      const script = nestedScript(name, rest, ww);
      if (script !== undefined) {
        if (script !== null) nested(ww, cwd, () => walkScript(script, ww, depth + 1, (toks) => tokenReaders(toks, cwd, ww, out)));
        return;
      }
      // xargs / find -exec feeding a reader: the operands come from elsewhere
      if (FEEDERS.has(name) && rest.some((a) => a !== null && a.strs.some((s) => BASH_READERS.has(commandName(s))))) {
        ww.opaque = true;
        return;
      }
      if (BASH_READERS.has(name)) readerCmd(name, rest, cwd, inRedirs, ww, out);
    },
  };
  walkScript(command, w, 0, (toks) => tokenReaders(toks, '', w, out));
  out.opaque = out.opaque || w.opaque;
  out.paths = [...new Set(out.paths)];
  return out;
}

/** The parser refused the script: every listed reader token takes the tokens after it (a `$` in one is opaque). */
function tokenReaders(toks: readonly string[], cwd: string | null, w: Walk, out: ReaderScan): void {
  for (let i = 0; i < toks.length; i++) {
    const name = commandName(toks[i]!);
    if (!BASH_READERS.has(name)) continue;
    if (toks.slice(0, i).some((t) => FEEDERS.has(commandName(t)))) {
      w.opaque = true;
      return;
    }
    const rest = toks.slice(i + 1).map((t): Arg => (t.includes('$') ? null : { strs: [t], glob: false }));
    readerCmd(name, rest, cwd, [], w, out);
    return;
  }
}

/* ── git content commands ─────────────────────────────────────────────────────────────────────────────────────── */

export type GitContentSub = 'diff' | 'show' | 'log' | 'blame' | 'stash show' | 'grep' | 'cat-file' | 'diff-tree' | 'diff-index' | 'diff-files' | 'format-patch' | 'whatchanged';

/** One git command that prints file text, and where from. */
export interface GitContentHit {
  sub: GitContentSub;
  /** the dir git runs in (cd and -C), relative to the command's start cwd ('' = it); null = unknown (another
   *  --git-dir / --work-tree, or an unknown cd): fail closed, every repo under the session roots */
  cwd: string | null;
  /** the whole repo (no pathspec, or one the scan can't bound) */
  repoWide: boolean;
  /** cwd-relative pathspecs (a directory means its tree) */
  paths: string[];
  /** repo-top-relative paths (`rev:path`, `:(top)…`, `:/…`) */
  topPaths: string[];
}

export interface GitContentScan { hits: GitContentHit[]; opaque: boolean }

/** Diff-family flags that print names or stats only, unless a patch flag is also given. */
const NO_PATCH: ReadonlySet<string> = new Set(['--stat', '--numstat', '--shortstat', '--name-only', '--name-status', '--summary', '--dirstat', '--raw', '--quiet', '--exit-code', '-s', '--no-patch', '--compact-summary']);
const PATCH: ReadonlySet<string> = new Set(['-p', '-u', '--patch', '--patch-with-stat', '--patch-with-raw', '--cc', '-c', '--word-diff', '--color-words', '--full-diff']);
/** Diff/log options whose value may be the next word. */
const GIT_VALUED: ReadonlySet<string> = new Set([
  '-n', '--max-count', '--skip', '--author', '--committer', '--grep', '--since', '--until', '--after', '--before', '-S', '-G', '-O', '-L', '--min-parents', '--max-parents',
  '--encoding', '--diff-filter', '--word-diff-regex', '--output', '--src-prefix', '--dst-prefix', '--line-prefix', '--anchored', '--ignore-rev', '--ignore-revs-file',
  '--contents', '-e', '-f', '-A', '-B', '-C', '-m', '--max-depth', '--threads', '--relative-date', '--format', '--pretty', '--grep-reflog', '--branches', '--remotes',
]);
const GIT_GREP_VALUED: ReadonlySet<string> = new Set(['-e', '-f', '-A', '-B', '-C', '-m', '--max-depth', '--threads', '--max-count', '--after-context', '--before-context', '--context']);
const GLOB_CHARS = /[*?[]/;

interface GitArgs { flags: string[]; flagVals: Map<string, string[]>; pos: Arg[]; after: Arg[] | null }

/** Split a git subcommand's args: flags (with their values), positional, and the words after `--`. */
function gitArgs(args: readonly Arg[], valued: ReadonlySet<string>): GitArgs {
  const g: GitArgs = { flags: [], flagVals: new Map(), pos: [], after: null };
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const s = a && a.strs.length === 1 && !a.glob ? a.strs[0]! : null;
    if (s === '--') {
      g.after = args.slice(i + 1);
      break;
    }
    if (s === null || !s.startsWith('-') || s === '-') {
      g.pos.push(a);
      continue;
    }
    const eq = s.indexOf('=');
    const name = s.startsWith('--') && eq > 0 ? s.slice(0, eq) : s.startsWith('--') ? s : s.slice(0, 2);
    g.flags.push(name);
    let val: string | null = null;
    if (s.startsWith('--') && eq > 0) val = s.slice(eq + 1);
    else if (!s.startsWith('--') && s.length > 2 && valued.has(name)) val = s.slice(2);
    else if (valued.has(name)) {
      const nx = args[i + 1];
      i++;
      val = nx && nx.strs.length === 1 ? nx.strs[0]! : null;
    }
    if (val !== null) g.flagVals.set(name, [...(g.flagVals.get(name) ?? []), val]);
  }
  return g;
}

/** A pathspec into the hit: magic and globs widen it (fail closed). */
function addSpec(h: GitContentHit, a: Arg): void {
  if (a === null) {
    h.repoWide = true;
    return;
  }
  for (const s of a.strs) {
    if (a.glob) {
      h.paths.push(s === '' ? '.' : s); // pathspecs are cwd-relative: a glob lists its literal directory's tree
      continue;
    }
    if (s.startsWith(':(top)') || s.startsWith(':/')) {
      const p = s.startsWith(':(top)') ? s.slice(6) : s.slice(2);
      if (p === '' || GLOB_CHARS.test(p)) h.repoWide = true;
      else h.topPaths.push(p);
      continue;
    }
    if (s.startsWith(':')) {
      h.repoWide = true; // exclude or other magic: the rest of the repo
      continue;
    }
    if (GLOB_CHARS.test(s)) {
      const d = globDir(s.slice(0, s.search(GLOB_CHARS)));
      h.paths.push(d === '' ? '.' : d);
      continue;
    }
    h.paths.push(s === '' ? '.' : s);
  }
}

/** `rev:path` / `:path` / `:N:path`: the blob's path (top-relative unless it starts ./ or ../), or null (not a blob). */
function blobPath(s: string): { top: boolean; p: string } | null {
  if (s.startsWith(':/')) return null; // a commit-message search
  const m = /^(?::[0-3]:|[^:]*:)(.*)$/.exec(s);
  if (!m) return null;
  const p = m[1]!;
  if (p === '') return null; // a tree listing: names only
  if (p.startsWith('./') || p.startsWith('../')) return { top: false, p };
  return { top: true, p };
}

function gitCmd(rest: readonly Arg[], cwd: string | null, isPath: ((cwd: string | null, arg: string) => boolean) | undefined, out: GitContentHit[]): void {
  let dir = cwd;
  let i = 0;
  // git's own options before the subcommand
  for (; i < rest.length; i++) {
    const a = rest[i];
    const s = a && a.strs.length === 1 && !a.glob ? a.strs[0]! : null;
    if (s === null) return;
    if (!s.startsWith('-')) break;
    if (s === '-C') {
      const d = rest[++i];
      const ds = d && d.strs.length === 1 && !d.glob ? d.strs[0]! : null;
      if (ds === null) dir = null;
      else if (path.isAbsolute(ds) || ds.startsWith('/')) dir = ds;
      else if (dir !== null) dir = dir === '' ? ds : path.join(dir, ds);
      continue;
    }
    if (s === '-c' || s === '--namespace' || s === '--exec-path' || s === '--config-env') {
      i++;
      continue;
    }
    if (s === '--git-dir' || s === '--work-tree') {
      i++;
      dir = null;
      continue;
    }
    if (s.startsWith('--git-dir=') || s.startsWith('--work-tree=')) dir = null;
  }
  const sub0 = rest[i];
  if (!sub0 || sub0.strs.length !== 1) return;
  let sub = sub0.strs[0]!;
  let args = rest.slice(i + 1);
  if (sub === 'stash') {
    const v = args[0];
    if (!v || v.strs.length !== 1 || v.strs[0] !== 'show') return;
    sub = 'stash show';
    args = args.slice(1);
  }
  const hit = (s: GitContentSub): GitContentHit => ({ sub: s, cwd: dir, repoWide: false, paths: [], topPaths: [] });
  const patchless = (g: GitArgs): boolean => g.flags.some((f) => NO_PATCH.has(f)) && !g.flags.some((f) => PATCH.has(f));
  /** positional words before `--`: paths when isPath says so; any that is not a path is a revision */
  const restrict = (h: GitContentHit, g: GitArgs, pos: readonly Arg[]): void => {
    if (g.after !== null) {
      if (!g.after.length) h.repoWide = true;
      for (const a of g.after) addSpec(h, a);
      return;
    }
    const paths: Arg[] = [];
    for (const a of pos) {
      if (a === null) {
        h.repoWide = true;
        return;
      }
      if (!isPath) {
        // no way to tell a revision from a path: the whole repo (fail closed)
        h.repoWide = true;
        return;
      }
      if (a.glob || a.strs.every((s) => isPath(dir, s))) paths.push(a);
    }
    if (!paths.length) h.repoWide = true;
    for (const a of paths) addSpec(h, a);
  };
  switch (sub) {
    case 'diff':
    case 'diff-tree':
    case 'diff-index':
    case 'diff-files':
    case 'log':
    case 'whatchanged': {
      const g = gitArgs(args, GIT_VALUED);
      const h = hit(sub);
      const lines = g.flagVals.get('-L') ?? [];
      for (const l of lines) {
        const k = l.lastIndexOf(':');
        if (k >= 0 && k < l.length - 1) h.paths.push(l.slice(k + 1));
        else h.repoWide = true;
      }
      const wantsPatch = sub === 'diff' ? !patchless(g) : g.flags.some((f) => PATCH.has(f));
      if (wantsPatch) restrict(h, g, g.pos);
      if (h.repoWide || h.paths.length || h.topPaths.length) out.push(h);
      return;
    }
    case 'format-patch': {
      const h = hit('format-patch');
      h.repoWide = true;
      out.push(h);
      return;
    }
    case 'show': {
      const g = gitArgs(args, GIT_VALUED);
      const h = hit('show');
      const revs: Arg[] = [];
      for (const a of g.pos) {
        const b = a && a.strs.length === 1 && !a.glob ? blobPath(a.strs[0]!) : null;
        if (b) (b.top ? h.topPaths : h.paths).push(b.p);
        else revs.push(a);
      }
      const blobsOnly = g.pos.length > 0 && revs.length === 0;
      if (!blobsOnly && !patchless(g)) {
        if (g.after !== null) restrict(h, g, []);
        else h.repoWide = true; // the commit's diff (revs, or HEAD)
      }
      if (h.repoWide || h.paths.length || h.topPaths.length) out.push(h);
      return;
    }
    case 'cat-file': {
      const g = gitArgs(args, new Set(['--batch', '--filters', '--path']));
      const h = hit('cat-file');
      if (g.flags.some((f) => f === '-t' || f === '-s' || f === '-e')) return;
      for (const a of g.pos) {
        if (a === null) {
          h.repoWide = true;
          continue;
        }
        const s = a.strs[0]!;
        if (['blob', 'tree', 'commit', 'tag'].includes(s)) continue;
        const b = blobPath(s);
        if (b) (b.top ? h.topPaths : h.paths).push(b.p);
        else h.repoWide = true; // an object id: any blob
      }
      if (g.flags.some((f) => f.startsWith('--batch'))) h.repoWide = true;
      if (h.repoWide || h.paths.length || h.topPaths.length) out.push(h);
      return;
    }
    case 'blame':
    case 'annotate': {
      const g = gitArgs(args, GIT_VALUED);
      const h = hit('blame');
      for (const c of g.flagVals.get('--contents') ?? []) h.paths.push(c);
      if (g.after !== null) for (const a of g.after) addSpec(h, a);
      else {
        const last = g.pos[g.pos.length - 1];
        if (last !== undefined) addSpec(h, last);
      }
      if (h.repoWide || h.paths.length || h.topPaths.length) out.push(h);
      return;
    }
    case 'stash show': {
      const g = gitArgs(args, GIT_VALUED);
      if (patchless(g)) return;
      const h = hit('stash show');
      h.repoWide = true; // a stash can hold any path (and stash.showPatch may be on)
      out.push(h);
      return;
    }
    case 'grep': {
      const g = gitArgs(args, GIT_GREP_VALUED);
      if (g.flags.some((f) => ['-l', '-L', '-c', '-q', '--files-with-matches', '--files-without-match', '--name-only', '--count', '--quiet'].includes(f))) return;
      const h = hit('grep');
      const pattern = g.flagVals.has('-e') || g.flagVals.has('-f');
      const pos = pattern ? g.pos : g.pos.slice(1);
      if (g.after !== null) {
        for (const a of g.after) addSpec(h, a);
        if (!g.after.length) h.paths.push('.');
      } else if (pos.length) {
        if (!isPath) h.repoWide = true;
        else {
          const ps = pos.filter((a) => a === null || a.glob || a.strs.every((s) => isPath(dir, s)));
          if (ps.length) for (const a of ps) addSpec(h, a);
          else h.paths.push('.');
        }
      } else h.paths.push('.'); // git grep searches the cwd's subtree
      out.push(h);
      return;
    }
  }
}

/**
 * The git commands in a Bash command that print file text, with their scope (spec §3.4.7). `isPath(cwd, arg)` tells a
 * path from a revision (git's own rule without `--`; the caller checks the worktree); without it an unbounded
 * positional makes the hit repo-wide.
 */
export function gitContentScope(command: string, o: { isPath?: (cwd: string | null, arg: string) => boolean; home?: string } = {}): GitContentScan {
  const hits: GitContentHit[] = [];
  if (typeof command !== 'string' || !command.trim()) return { hits, opaque: false };
  const w: Walk = {
    home: o.home ?? null,
    cwd: '',
    opaque: false,
    onCmd: (argv, cwd, _in, ww, depth) => {
      const i = commandStart(argv);
      if (i < 0) return;
      const a0 = argv[i];
      if (!a0 || a0.strs.length !== 1 || a0.glob) return;
      const name = commandName(a0.strs[0]!);
      const rest = argv.slice(i + 1);
      const script = nestedScript(name, rest, ww);
      if (script !== undefined) {
        if (script !== null) nested(ww, cwd, () => walkScript(script, ww, depth + 1, (toks) => tokenGit(toks, cwd, o.isPath, hits)));
        return;
      }
      if ((name === 'xargs' || name === 'find') && rest.some((a) => a !== null && a.strs.includes('git'))) {
        ww.opaque = true;
        return;
      }
      if (name === 'git') gitCmd(rest, cwd, o.isPath, hits);
    },
  };
  walkScript(command, w, 0, (toks) => tokenGit(toks, '', o.isPath, hits));
  return { hits, opaque: w.opaque };
}

function tokenGit(toks: readonly string[], cwd: string | null, isPath: ((cwd: string | null, arg: string) => boolean) | undefined, hits: GitContentHit[]): void {
  const k = toks.findIndex((t) => commandName(t) === 'git');
  if (k < 0) return;
  gitCmd(toks.slice(k + 1).map((t): Arg => (t.includes('$') ? null : { strs: [t], glob: false })), cwd, isPath, hits);
}

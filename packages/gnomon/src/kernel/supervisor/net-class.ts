/**
 * @symbol #net-class
 *
 * Gnomon taint arc §1a (Aegis 3a): which Bash commands bring outside text into a session (cause `bash-network`). PURE:
 * no filesystem, no network, no process; the same answer on every platform.
 *
 *   netClassOf(command, {repoOrigins, remotes?}) → {class, host?} | null
 *
 *   gh-read       gh issue|pr view|list|diff, gh api, gh run view --log[-failed], gh release view. The repo's own counts:
 *                 issue and PR bodies are written by anyone.
 *   http-client   curl, wget, http/https (HTTPie), xh, aria2c, fetch and the text browsers.
 *   git-remote    git clone (always), and git fetch|pull|ls-remote of a URL or a remote that is not the repo's own origin
 *                 (no remote named: the default, which is the origin; --all or `git remote update`: every remote).
 *   pkg-registry  npm|pnpm view|info|show|v, yarn info, pip download (pip, pip3, python -m pip), cargo search.
 *
 * WALK. #shell-readonly's parser: every command of every pipeline, `&&`, `||` and `;` chain, subshell, loop and case
 * body, and every command or process substitution. Evasions are seen through: quoted or split names (`c''url`), env
 * prefixes (`A=1 curl`), wrappers (command, builtin, exec, env, nohup, time, nice, timeout, sudo, xargs, stdbuf, noglob,
 * caffeinate), absolute paths and `.exe`, and `sh|bash|zsh -c '<script>'` and `eval` (their script is parsed again).
 * A command the parser refuses is scanned as plain tokens, so a parse error never hides a network command.
 *
 * NOT A PROOF. A network command outside the list (a test that downloads) does not classify; D4's no-network Bash
 * closes that. A command word that is only a variable or a substitution names no class (its substitution is walked).
 */
import { parseShell, type Cmd, type List, type Word } from './shell-readonly.js';

export type NetClass = 'gh-read' | 'http-client' | 'git-remote' | 'pkg-registry';
export const NET_CLASSES: readonly NetClass[] = Object.freeze(['gh-read', 'http-client', 'git-remote', 'pkg-registry']);
export interface NetHit {
  class: NetClass;
  /** the host named, when one is plain on the command line (never a path or a query) */
  host?: string;
}
export interface NetClassContext {
  /** the repo's own origin URLs (a fetch from one of them is not outside text) */
  repoOrigins: readonly string[];
  /** remote name → URL, read once per session; a named remote whose URL is a repo origin is the repo's own */
  remotes?: Readonly<Record<string, string>>;
}

/** How deep `sh -c` / `eval` scripts and substitutions are followed (deeper: classified by the token scan). */
const MAX_DEPTH = 6;

const HTTP_CLIENTS: ReadonlySet<string> = new Set(['curl', 'wget', 'wget2', 'http', 'https', 'httpie', 'xh', 'xhs', 'aria2c', 'fetch', 'lwp-request', 'lynx', 'w3m', 'links', 'elinks', 'invoke-webrequest', 'iwr', 'invoke-restmethod', 'irm']);
const SHELLS: ReadonlySet<string> = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
/** wrappers that run their first non-option argument as the command; value: options that take a value */
const WRAPPERS: Readonly<Record<string, ReadonlySet<string>>> = {
  command: new Set(),
  builtin: new Set(),
  exec: new Set(['-a']),
  nohup: new Set(),
  time: new Set(['-f', '-o']),
  nice: new Set(['-n']),
  sudo: new Set(['-u', '-g', '-h', '-p', '-C', '-D', '-r', '-t', '-U']),
  doas: new Set(['-u', '-C']),
  xargs: new Set(['-I', '-L', '-n', '-P', '-s', '-E', '-d', '-a']),
  stdbuf: new Set(['-i', '-o', '-e']),
  noglob: new Set(),
  caffeinate: new Set(['-t', '-w']),
  unbuffer: new Set(),
  torsocks: new Set(),
  proxychains: new Set(['-f']),
  proxychains4: new Set(['-f']),
};
const GIT_GLOBAL_WITH_ARG: ReadonlySet<string> = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env']);

/** A command name as the shell would look it up: the basename, lower case, `.exe` dropped. */
export function commandName(w: string): string {
  const base = w.split(/[\\/]/).pop() ?? w;
  return base.toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, '');
}

/** A word's literal text, or null when part of it is not literal (a variable or a substitution). */
function wordText(w: Word): string | null {
  let s = '';
  for (const p of w.parts) {
    if (p.t === 'lit') s += p.v;
    else if (p.t === 'tilde') s += '~';
    else if (p.t === 'glob') s += p.v; // `?` in a URL query is a glob to the parser; its text still names the host
    else if (p.t === 'brace') s += p.vals[0] ?? '';
    else return null;
  }
  return s;
}

/** The host of a URL-ish argument (scheme URL or scp-like user@host:path), else null. */
export function hostOf(arg: string): string | null {
  const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/?#]*@)?(\[[^\]]+\]|[^/:?#]+)/i.exec(arg);
  if (m) return m[1]!.toLowerCase();
  // the dot is looked for once, ahead (the first one, with something after it): `x*\.x+` would try every dot of a long word
  const scp = /^(?:[^@/\s]+@)?((?=[a-z0-9][a-z0-9-]*\.[a-z0-9.-])[a-z0-9][a-z0-9.-]*|localhost):(?!\/\/)/i.exec(arg);
  if (scp) return scp[1]!.toLowerCase();
  return null;
}

const isUrlish = (arg: string): boolean => hostOf(arg) !== null || /^(?:git|ssh|https?|ftp|file):/i.test(arg);

/** A git URL normalised for comparison (scheme, user, .git suffix and trailing slash dropped; scp form as host/path). */
export function normGitUrl(u: string): string {
  let s = u.trim().toLowerCase();
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/^[^@/]*@/, '');
  s = s.replace(/^([^/:]+):(?!\d+\/)/, '$1/');
  s = s.replace(/^([^/:]+):\d+\//, '$1/');
  let end = s.length;
  while (s[end - 1] === '/') end--; // by hand: `/\/+$/` tries every run of slashes. Never cut: a cut URL could equal the repo's own
  return s.slice(0, end).replace(/\.git$/, '');
}

/** The first plain host on an http client's line: a URL's host, or a bare host-looking argument. */
function httpHost(args: readonly string[]): string | undefined {
  for (const a of args) {
    if (a.startsWith('-')) continue;
    const h = hostOf(a);
    if (h) return h;
  }
  for (const a of args) {
    if (a.startsWith('-')) continue;
    const m = /^([a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)+)(?::\d+)?(?:[/?#]|$)/i.exec(a);
    if (m && /[a-z]/i.test(m[1]!.split('.').pop()!)) return m[1]!.toLowerCase();
  }
  return undefined;
}

const positional = (args: readonly string[], withArg: ReadonlySet<string> = new Set()): string[] => {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--') {
      for (const rest of args.slice(i + 1)) out.push(rest); // a spread of 200,000 words overflows the stack
      break;
    }
    if (a.startsWith('-')) {
      if (withArg.has(a)) i++;
      continue;
    }
    out.push(a);
  }
  return out;
};

function gitClass(args: readonly string[], c: NetClassContext): NetHit | null {
  let i = 0;
  while (i < args.length && args[i]!.startsWith('-')) i += GIT_GLOBAL_WITH_ARG.has(args[i]!) ? 2 : 1;
  const sub = args[i];
  const rest = args.slice(i + 1);
  const origins = new Set(c.repoOrigins.map(normGitUrl));
  const remotes = c.remotes ?? {};
  const own = (url: string): boolean => origins.has(normGitUrl(url));
  const ownRemote = (name: string): boolean => (name in remotes ? own(remotes[name]!) : name === 'origin');
  const hit = (target?: string): NetHit => {
    const h = target ? hostOf(target) ?? (target in remotes ? hostOf(remotes[target]!) : null) : null;
    return h ? { class: 'git-remote', host: h } : { class: 'git-remote' };
  };
  if (sub === 'clone') {
    const pos = positional(rest, new Set(['-o', '--origin', '-b', '--branch', '-u', '--upload-pack', '--reference', '--separate-git-dir', '--depth', '-c', '--config', '-j', '--jobs', '--filter', '--template']));
    return hit(pos[0]);
  }
  if (sub === 'remote' && rest[0] === 'update') {
    const names = Object.keys(remotes);
    return names.length && names.every(ownRemote) ? null : hit();
  }
  if (sub !== 'fetch' && sub !== 'pull' && sub !== 'ls-remote') return null;
  if (rest.includes('--all') || rest.includes('--multiple')) {
    const names = Object.keys(remotes);
    return names.length && names.every(ownRemote) ? null : hit();
  }
  const pos = positional(rest, new Set(['--upload-pack', '--depth', '--deepen', '--shallow-since', '--shallow-exclude', '-j', '--jobs', '--refmap', '-o', '--server-option', '--negotiation-tip', '-s', '--strategy', '-X', '--strategy-option', '--sort']));
  const target = pos[0];
  if (target === undefined) return null; // the default remote: the repo's own origin
  if (isUrlish(target) || target.includes('/') || target.startsWith('.')) return own(target) ? null : hit(target);
  return ownRemote(target) ? null : hit(target);
}

/** Classify one command's argv (name first, already a plain string list). */
export function argvClass(argv: readonly string[], c: NetClassContext, depth = 0): NetHit | null {
  let i = 0;
  // env prefixes and wrappers, any number of times
  for (let guard = 0; guard < 16 && i < argv.length; guard++) {
    const w = argv[i]!;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) {
      i++;
      continue;
    }
    const n = commandName(w);
    if (n === 'env') {
      i++;
      while (i < argv.length && (argv[i]!.startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(argv[i]!))) i += argv[i] === '-u' || argv[i] === '-C' || argv[i] === '-S' ? 2 : 1;
      continue;
    }
    if (n === 'timeout' || n === 'gtimeout') {
      i++;
      while (i < argv.length && argv[i]!.startsWith('-')) i += argv[i] === '-s' || argv[i] === '-k' ? 2 : 1;
      i++; // the duration
      continue;
    }
    const wrap = WRAPPERS[n];
    if (wrap) {
      i++;
      while (i < argv.length && argv[i]!.startsWith('-')) i += wrap.has(argv[i]!) ? 2 : 1;
      continue;
    }
    break;
  }
  if (i >= argv.length) return null;
  const name = commandName(argv[i]!);
  const args = argv.slice(i + 1);
  if (HTTP_CLIENTS.has(name)) {
    const host = httpHost(args);
    return host ? { class: 'http-client', host } : { class: 'http-client' };
  }
  if (SHELLS.has(name) || name === 'eval') {
    const k = name === 'eval' ? 0 : args.findIndex((a) => /^-[a-z]*c[a-z]*$/i.test(a) && !a.startsWith('--'));
    if (name === 'eval' && depth > MAX_DEPTH) return null; // the token scan starts at each of its words anyway (rescanning them here doubles per eval)
    if (name === 'eval' || k >= 0) {
      const script = name === 'eval' ? args.join(' ') : args[k + 1];
      return script === undefined ? null : scriptClass(script, c, depth + 1);
    }
    return null;
  }
  if (name === 'gh') {
    const pos = positional(args, new Set(['-R', '--repo', '--hostname']));
    const [g, v] = pos;
    const host = (() => {
      const k = args.indexOf('--hostname');
      return k >= 0 && args[k + 1] ? args[k + 1]!.toLowerCase() : 'github.com';
    })();
    if ((g === 'issue' || g === 'pr') && (v === 'view' || v === 'list' || v === 'diff')) return { class: 'gh-read', host };
    if (g === 'api') return { class: 'gh-read', host };
    if (g === 'run' && v === 'view' && args.some((a) => a === '--log' || a === '--log-failed')) return { class: 'gh-read', host };
    if (g === 'release' && v === 'view') return { class: 'gh-read', host };
    return null;
  }
  if (name === 'git') return gitClass(args, c);
  if (name === 'npm' || name === 'pnpm') {
    const v = positional(args)[0];
    return v === 'view' || v === 'info' || v === 'show' || v === 'v' ? { class: 'pkg-registry' } : null;
  }
  if (name === 'yarn') return positional(args)[0] === 'info' ? { class: 'pkg-registry' } : null;
  if (name === 'cargo') return positional(args)[0] === 'search' ? { class: 'pkg-registry' } : null;
  if (/^pip[0-9.]*$/.test(name)) return positional(args)[0] === 'download' ? { class: 'pkg-registry' } : null;
  if (/^python[0-9.]*$/.test(name) || name === 'py') {
    const k = args.indexOf('-m');
    if (k >= 0 && /^pip[0-9.]*$/.test(args[k + 1] ?? '') && positional(args.slice(k + 2))[0] === 'download') return { class: 'pkg-registry' };
    return null;
  }
  return null;
}

function walkList(list: List, c: NetClassContext, depth: number): NetHit | null {
  for (const it of list.items) {
    for (const cmd of it.pipe.cmds) {
      const h = walkCmd(cmd, c, depth);
      if (h) return h;
    }
  }
  return null;
}

function subsOf(words: readonly Word[], c: NetClassContext, depth: number): NetHit | null {
  for (const w of words) {
    for (const p of w.parts) {
      if (p.t === 'sub') {
        const h = depth < MAX_DEPTH ? walkList(p.list, c, depth + 1) : null;
        if (h) return h;
      }
    }
  }
  return null;
}

function walkCmd(cmd: Cmd, c: NetClassContext, depth: number): NetHit | null {
  if (cmd.t === 'subshell') return walkList(cmd.body, c, depth);
  if (cmd.t === 'for') return subsOf(cmd.items, c, depth) ?? walkList(cmd.body, c, depth);
  if (cmd.t === 'case') {
    const s = subsOf([cmd.subject], c, depth);
    if (s) return s;
    for (const cl of cmd.clauses) {
      const h = walkList(cl.body, c, depth);
      if (h) return h;
    }
    return null;
  }
  const inner = subsOf([...cmd.assigns, ...cmd.words, ...cmd.redirs.flatMap((r) => (r.target ? [r.target] : []))], c, depth);
  if (inner) return inner;
  const argv: string[] = [];
  for (const w of cmd.words) {
    const t = wordText(w);
    // a non-literal word: stop at it (a non-literal command name classifies nothing; its substitution was walked)
    if (t === null) {
      if (!argv.length) return null;
      argv.push('');
      continue;
    }
    argv.push(t);
  }
  return argv.length ? argvClass(argv, c, depth) : null;
}

/** Tokens looked at from each start of the token scan. */
const SCAN_TOKENS = 256;
/** Starts whose class may hang on a token past SCAN_TOKENS (`git -c … fetch x`): looked at whole, this many times. */
const SCAN_WHOLE = 64;
const LATE_NAME = /^(?:git|gh|npm|pnpm|yarn|cargo|py|pip[0-9.]*|python[0-9.]*)$/;
const lateClass = (name: string): NetHit => ({ class: name === 'git' ? 'git-remote' : name === 'gh' ? 'gh-read' : 'pkg-registry' });

/**
 * The fallback when the parser refuses a command: quotes dropped, split on shell operators and spaces, and every
 * token that names a command of the list is classified with the tokens after it. Over-matches rather than misses.
 *
 * Bounded: each start looks at SCAN_TOKENS tokens, and the bound never turns a hit into a miss. An http client is a hit at
 * its own word; a wrapper's command is a start of its own; a command decided by a later word (LATE_NAME) is looked at
 * whole, and after SCAN_WHOLE such looks it is a hit. A hit is always answered from the whole rest, so its host is exact.
 */
export function tokenScan(command: string, c: NetClassContext): NetHit | null {
  const segs = command.replace(/\\\n/g, ' ').replace(/["'\\]/g, '').split(/[;&|()<>`\n{}]+|\$\(/);
  let whole = 0;
  for (const seg of segs) {
    const toks = seg.split(/\s+/).filter(Boolean);
    for (let i = 0; i < toks.length; i++) {
      const from = (n?: number): NetHit | null => argvClass(toks.slice(i, n === undefined ? undefined : i + n), c, MAX_DEPTH + 1);
      let h: NetHit | null;
      if (toks.length - i <= SCAN_TOKENS) h = from();
      else {
        const name = commandName(toks[i]!);
        if (!LATE_NAME.test(name)) h = from(SCAN_TOKENS) && from();
        else if (whole++ < SCAN_WHOLE) h = from();
        else h = lateClass(name);
      }
      if (h) return h;
    }
  }
  return null;
}

function scriptClass(script: string, c: NetClassContext, depth: number): NetHit | null {
  if (depth > MAX_DEPTH) return tokenScan(script, c);
  let list: List;
  try {
    list = parseShell(script);
  } catch {
    return tokenScan(script, c);
  }
  return walkList(list, c, depth);
}

/** The network class of a Bash command, or null (not on the list). */
export function netClassOf(command: string, c: NetClassContext): NetHit | null {
  if (typeof command !== 'string' || !command.trim()) return null;
  return scriptClass(command, c, 0);
}

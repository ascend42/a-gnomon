/**
 * @symbol #work-check
 *
 * The darwin backend of the `work-check` sandbox profile (8.2.4 auto-work Tier A, TD-2026-11-30-560; spec §15.5 the
 * work-check row, §3.4.1 G-AWK-01..05; arky-8.2.4-plan.md §B "The profile"). DEFAULT-DENY, the loop-check-sbpl.ts
 * shape, generated from realpath'd inputs and no looser than what probe P-B2 measured (probes/p-work-check,
 * results/p-work-check.darwin.json: `npm test`, `node --test` and `npx --no-install tsc --noEmit` pass with NO
 * mach-lookup and no read beyond the first cut). Rule order (SBPL: the last matching rule wins):
 *   1. allows — exec: the system dirs, the toolchain dirs and the roots; read: the Node runtime, /usr/lib,
 *      /System/Library, /bin, /usr/bin, the toolchain, the roots, the checks' own cache and the run's private dir (its
 *      HOME and TMPDIR); write: the roots, the private dir, the checks' own cache, /dev/null;
 *      hard links (Aegis B1): file-link denied everywhere, re-allowed only where writes are, re-denied with every
 *      write deny below (link(2) also needs write on the source: P-B2 measured both);
 *   2. write re-denies inside the roots: the session policy's denyWrite (git control files, steering files, worktree
 *      guards) and every gate-class name (manifest/layers.ts gateClassPathRule, any case, any depth) plus
 *      node_modules — a contained run cannot change what the next contained run executes;
 *   3. exec denies: the launchers (open, osascript, lsregister, launchctl, shortcuts, automator), the helper (and its
 *      bundle unreadable), git-credential-osxkeychain (any copy, by name; unreadable) and /usr/bin/security;
 *   4. the Gnomon home read+write denied, then ONLY the private dir and the checks' own cache `<x>-wccache` (both inside
 *      it) re-allowed — Aegis H1: the SESSION's tool cache is never in this profile;
 *   5. last: read+write denied for the Gnomon keys dir, the credential stores (LOOP_CHECK_CREDENTIAL_STORES) and the
 *      persistence paths (PERSISTENCE_PATHS).
 * F4: NO network-* rule at all, loopback included. No mach-lookup (P-B2), no AppleEvents, no IPC beyond pipes.
 * Pure: posix paths only, no filesystem access (the kernel side, kernel/sandbox/work-check.ts, realpaths every input).
 */
import * as path from 'node:path';
import { nodeRuntimeDirs } from '../../kernel/sandbox/transport.js';
import { GATE_CLASS_NAMES } from '../../kernel/manifest/layers.js';
import type { PolicyPath } from '../../kernel/manifest/policy.js';
import { DARWIN_LAUNCHERS, helperDenySbpl, policyPathSbpl, SbplError } from './session-sbpl.js';

export const WORK_CHECK_PROFILE_VERSION = 1;

/** The exec dirs P-B2 measured with (the system's own; the toolchain and the roots are added per run). */
export const WORK_CHECK_SYSTEM_EXEC: readonly string[] = Object.freeze(['/bin', '/usr/bin', '/usr/sbin', '/usr/libexec']);
/** Execs denied after every allow (the plan's launchers + the keychain CLI); helper and osxkeychain go by regex. */
export const WORK_CHECK_EXEC_DENY: readonly string[] = Object.freeze([...DARWIN_LAUNCHERS, '/usr/bin/security']);
/** Write-denied below every root beyond gateClassPathRule: a run never rewrites the deps the next run executes (node_modules is gate-class since Aegis 8.2.4 M3; kept here so the deny never depends on that list). */
export const WORK_CHECK_EXTRA_DENY_DIRS: readonly string[] = Object.freeze(['node_modules']);

export interface WorkCheckProfileInput {
  /** the kernel's child node (its runtime dirs are readable) */
  nodeReal: string;
  /** the session roots: read + write + exec, minus the re-denies */
  rootsReal: readonly string[];
  /** the run's private dir `<home>/sessions/<x>-wc<n>` (its HOME and TMPDIR inside): read + write */
  privateReal: string;
  /** Aegis H1: the contained checks' own cache `<home>/sessions/<x>-wccache` (SESSION_CACHE_ENV inside the run): read + write; never the session's cache */
  cacheReal?: string;
  /** toolchain prefixes (Homebrew, node, the global npm prefix, …): read + exec */
  toolchainReal: readonly string[];
  /** the Gnomon home: read+write denied before the private dir is re-allowed */
  homeReal: string;
  /** the session policy's denyWrite: the entries inside a root are re-denied after the root's write allow */
  denyWrite: readonly PolicyPath[];
  /** read+write denied LAST: the keys dir, the credential stores, the persistence paths (see workCheckLastDenyPaths) */
  lastDenyReal: readonly string[];
  /** the launchers to deny (default WORK_CHECK_EXEC_DENY; the kernel passes them realpath'd) */
  execDenyReal?: readonly string[];
}

/** Names per gate-class file regex (keeps each SBPL string literal well under the reader's limit). */
const WORK_CHECK_REGEX_NAMES = 16;

export class WorkCheckSbplError extends Error {}

const q = (p: string): string => {
  if (/["\\\n\r]/.test(p) || !p.startsWith('/')) throw new WorkCheckSbplError(`path not expressible in SBPL: ${JSON.stringify(p)}`);
  return `"${p}"`;
};
const reEscape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
/** Letter-case-insensitive regex text for an ASCII name (APFS is case-insensitive by default). */
const ci = (w: string): string => [...w].map((c) => (/[a-z]/i.test(c) ? `[${c.toUpperCase()}${c.toLowerCase()}]` : reEscape(c))).join('');
const uniq = (xs: readonly string[]): string[] => [...new Set(xs)];
const within = (p: string, dir: string): boolean => p === dir || p.startsWith(dir.endsWith('/') ? dir : `${dir}/`);

function ancestors(p: string): string[] {
  const out: string[] = [];
  for (let d = path.posix.dirname(p); ; d = path.posix.dirname(d)) {
    out.push(d);
    if (d === path.posix.dirname(d)) break;
  }
  return out;
}

/**
 * The gate-class write denies below one root, as SBPL regex texts (also valid JS regexes: the pure test compiles them
 * and proves they agree with gateClassPathRule). Any depth, any case; trailing dots and spaces tolerated like the rule.
 * Not rendered (accepted, documented for Aegis): the rule's `non-ascii` and `win-alias` classes — on APFS a lookalike or
 * 8.3 name is a different file that no tool loads as the real one.
 */
export function workCheckGateClassRegexes(rootReal: string): string[] {
  q(rootReal);
  const r = `^${reEscape(rootReal)}/(.*/)?`;
  const end = '[. ]*$';
  const dirs = uniq([...GATE_CLASS_NAMES.dirs, ...WORK_CHECK_EXTRA_DENY_DIRS]).map(ci).join('|');
  // the SBPL reader refuses a long string literal ("Error reading string", measured near 3.5k): the file names go in chunks
  const files: string[] = [];
  for (let k = 0; k < GATE_CLASS_NAMES.files.length; k += WORK_CHECK_REGEX_NAMES) files.push(GATE_CLASS_NAMES.files.slice(k, k + WORK_CHECK_REGEX_NAMES).map(ci).join('|'));
  const word = (ws: readonly string[]): string => `(${ws.map(ci).join('|')})`;
  const ext = '(\\.[A-Za-z0-9]+)';
  return [
    `${r}(${dirs})[. ]*(/.*)?$`,
    ...files.map((f) => `${r}(${f})${end}`),
    // memory files (claude*.md), env files (.env, .env.*)
    `${r}${ci('claude')}[^/]*\\.${ci('md')}${end}`,
    `${r}\\.${ci('env')}(\\.[^/]+)?${end}`,
    // test configs (GATE_TEST_CONFIG)
    `${r}${word(['vitest', 'vite', 'jest', 'playwright', 'cypress', 'karma', 'mocha', 'ava', 'wdio', 'nightwatch'])}\\.${word(['config', 'workspace'])}${ext}+${end}`,
    `${r}\\.${ci('mocharc')}${ext}*${end}`,
    `${r}${ci('babel')}\\.${ci('config')}${ext}+${end}`,
    // code configs (GATE_CODE_CONFIG)
    `${r}(${ci('eslint')}\\.${ci('config')}\\.[^/]+|\\.${ci('eslintrc')}[^/]*|${ci('prettier')}\\.${ci('config')}\\.[^/]+|\\.${ci('prettierrc')}[^/]*|\\.${ci('lintstagedrc')}[^/]*|${ci('lint-staged')}\\.${ci('config')}\\.[^/]+|\\.${ci('lefthook')}[^/]*)${end}`,
  ];
}

export function workCheckProfileSbpl(i: WorkCheckProfileInput): string {
  if (!i.rootsReal.length) throw new WorkCheckSbplError('a work check needs at least one root');
  const roots = uniq(i.rootsReal);
  const runtime = uniq(nodeRuntimeDirs(i.nodeReal, path.posix));
  const toolchain = uniq(i.toolchainReal);
  const own = [i.privateReal, ...(i.cacheReal ? [i.cacheReal] : [])];
  const sub = (d: string): string => `(subpath ${q(d)})`;
  const lit = (d: string): string => `(literal ${q(d)})`;
  const rx = (r: string): string => `(regex #"${r}")`;
  const reads = uniq([
    '(literal "/")', '(literal "/dev/null")', '(literal "/dev/urandom")', '(literal "/dev/random")',
    '(subpath "/usr/lib")', '(subpath "/System/Library")', '(subpath "/bin")', '(subpath "/usr/bin")',
    ...[...runtime, ...toolchain, ...roots, ...own].map(sub),
  ]);
  const meta = uniq([...roots, ...own, ...runtime, ...toolchain].flatMap(ancestors));
  // the session's write denies that lie inside a root (the rest are outside every write allow already)
  let denyWrite: string[];
  try {
    denyWrite = uniq(i.denyWrite.filter((d) => roots.some((r) => within(d.path, r))).map(policyPathSbpl));
  } catch (err) {
    if (err instanceof SbplError) throw new WorkCheckSbplError(err.message);
    throw err;
  }
  const lines = [
    `;; gnomon work-check profile v${WORK_CHECK_PROFILE_VERSION} (spec §15.5, TD-2026-11-30-560) — generated, default-deny, every path realpath'd, NO network rule (F4)`,
    '(version 1)',
    '(deny default)',
    '(allow process-fork)',
    `(allow process-exec* ${uniq([...WORK_CHECK_SYSTEM_EXEC, ...toolchain, ...roots]).map(sub).join(' ')})`,
    '(allow signal (target same-sandbox))',
    '(allow process-info* (target same-sandbox))',
    '(allow sysctl-read)',
    `(allow file-read* ${reads.join(' ')})`,
    `(allow file-read-metadata ${meta.map(lit).join(' ')})`,
    `(allow file-write* ${[...roots, ...own].map(sub).join(' ')} (literal "/dev/null"))`,
    '(allow file-ioctl (literal "/dev/null"))',
    // Aegis B1: hard links. P-B2 measured that link(2) needs write on the SOURCE and create on the target, so a link of a
    // protected or outside file into a root is refused already; file-link is named explicitly anyway (it is matched on
    // both paths): denied everywhere, re-allowed only where writes are, and re-denied with every write deny below
    '(deny file-link)',
    `(allow file-link ${[...roots, ...own].map(sub).join(' ')})`,
    // 2. inside the roots: the session's denyWrite, then every gate-class name (the next run's closure stays fixed)
    ...(denyWrite.length ? [`(deny file-write* file-link ${denyWrite.join(' ')})`] : []),
    ...roots.map((r) => `(deny file-write* file-link ${workCheckGateClassRegexes(r).map(rx).join(' ')})`),
    // 3. exec denies: launchers + the keychain CLI, the helper (and its bundle unreadable), the keychain git helper
    `(deny process-exec* ${uniq(i.execDenyReal ?? WORK_CHECK_EXEC_DENY).map(lit).join(' ')})`,
    ...helperDenySbpl(),
    '(deny process-exec* (regex #"/git-credential-osxkeychain$"))',
    '(deny file-read* (regex #"/git-credential-osxkeychain$"))',
    // 4. the Gnomon home, then the run's own private dir (inside it) re-allowed
    `(deny file-read* file-write* file-link ${sub(i.homeReal)})`,
    `(allow file-read* file-write* file-link ${sub(i.privateReal)})`,
    ...(i.cacheReal ? [`(allow file-read* file-write* file-link ${sub(i.cacheReal)})`] : []),
    `(allow file-read-metadata ${ancestors(i.privateReal).map(lit).join(' ')})`,
  ];
  // 5. last: keys, credential stores and persistence paths (no earlier allow can re-open them)
  if (i.lastDenyReal.length) lines.push(`(deny file-read* file-write* file-link ${uniq(i.lastDenyReal).map(sub).join(' ')})`);
  lines.push('');
  return lines.join('\n');
}

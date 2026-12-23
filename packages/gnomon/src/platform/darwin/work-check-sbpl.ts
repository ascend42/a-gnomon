/**
 * @symbol #work-check
 *
 * The darwin backend of the `work-check` sandbox profile (8.2.4 auto-work Tier A, TD-2026-11-30-560; spec §15.5 the
 * work-check row, §3.4.1 G-AWK-01..05; arky-8.2.4-plan.md §B "The profile"). DEFAULT-DENY, the loop-check-sbpl.ts
 * shape, generated from realpath'd inputs and no looser than what probe P-B2 measured (probes/p-work-check,
 * results/p-work-check.darwin.json: `npm test`, `node --test` and `npx --no-install tsc --noEmit` pass with NO
 * mach-lookup and no read beyond the first cut; v2: probes/p-work-check-families, results/p-work-check-families.darwin.json). Rule order (SBPL: the last matching rule wins):
 *   1. allows — exec: the system dirs, the toolchain dirs and the roots; read: the Node runtime, /usr/lib,
 *      /System/Library, /bin, /usr/bin, the toolchain, the roots, the checks' own cache and the run's private dir (its
 *      HOME and TMPDIR); v2: the hosts file (literal) and the /etc link's metadata, so `localhost` resolves; write: the roots, the private dir, the checks' own cache, /dev/null;
 *      hard links (Aegis B1): file-link denied everywhere, re-allowed only where writes are, re-denied with every
 *      write deny below (link(2) also needs write on the source: P-B2 measured both);
 *   2. write re-denies inside the roots: the session policy's denyWrite (git control files, steering files, worktree
 *      guards) and every gate-class name (manifest/layers.ts gateClassPathRule, any case, any depth) plus
 *      node_modules — a contained run cannot change what the next contained run executes. v2 (8.2.5, Aegis 825 §1,
 *      binding order): the node_modules deny, then the ONE carve-out `node_modules/.vite-temp` and its direct children
 *      (exact case, file-write* only, never file-link) with a symlink-create deny on the same names, then every other
 *      gate-class dir and file regex and the session denyWrite AGAIN; v4 (8.2.5 B3, Aegis 825 must-fix A): the carve-out
 *      names ONLY the run's nearest node_modules (the kernel computes it from the cwd, realpaths, lstat-checks and pins
 *      it; none: no carve-out), and `.vite-temp/node_modules` (any case) is re-denied right after it;
 *   3. exec denies: the launchers (open, osascript, lsregister, launchctl, shortcuts, automator), the helper (and its
 *      bundle unreadable), git-credential-osxkeychain (any copy, by name; unreadable) and /usr/bin/security;
 *   4. the Gnomon home read+write denied, then ONLY the private dir and the checks' own cache `<x>-wccache` (both inside
 *      it) re-allowed — Aegis H1: the SESSION's tool cache is never in this profile;
 *   5. last: read+write denied for the Gnomon keys dir, the credential stores (LOOP_CHECK_CREDENTIAL_STORES) and the
 *      persistence paths (PERSISTENCE_PATHS); v3 (8.2.5 B2, Aegis 825 §2): for a cargo run also the cargo secrets
 *      (credentials, credentials.toml, config, config.toml of the real and the shadow CARGO_HOME, each path AND its
 *      realpath, as subpaths).
 * v3 (8.2.5 B2, Aegis 825 §2-3): read-only grants (`readReal`, subpaths: the real cargo registry/ and git/ by realpath)
 * and literal reads (`readLiteralReal`: rustup's settings.toml, /private/var/db/xcode_select_link); in EVERY family's
 * profile a write deny of `<root>/…/target/…` (any depth, any case) for each root holding a Cargo.toml (rendered with
 * the gate-class denies, so a run never plants a build-script binary or a proc-macro dylib a later human
 * `cargo build` loads; cargo's own target dir is the checks' cache).
 * F4: NO network-* rule at all, loopback included. No mach-lookup (P-B2), no AppleEvents, no IPC beyond pipes.
 * Pure: posix paths only, no filesystem access (the kernel side, kernel/sandbox/work-check.ts, realpaths every input).
 */
import * as path from 'node:path';
import { nodeRuntimeDirs } from '../../kernel/sandbox/transport.js';
import { GATE_CLASS_NAMES } from '../../kernel/manifest/layers.js';
import type { PolicyPath } from '../../kernel/manifest/policy.js';
import { DARWIN_LAUNCHERS, helperDenySbpl, policyPathSbpl, SbplError } from './session-sbpl.js';

export const WORK_CHECK_PROFILE_VERSION = 4;

/** The exec dirs P-B2 measured with (the system's own; the toolchain and the roots are added per run). */
export const WORK_CHECK_SYSTEM_EXEC: readonly string[] = Object.freeze(['/bin', '/usr/bin', '/usr/sbin', '/usr/libexec']);
/**
 * The dirs a run may exec system and toolchain programs from: the profile's exec allow (which adds the roots and cargo's
 * target dir) and the run's PATH (sandbox/work-check.ts workCheckPath, which never does) both come from this one list.
 */
export function workCheckProgramDirs(toolchainReal: readonly string[]): string[] {
  return [...new Set([...WORK_CHECK_SYSTEM_EXEC, ...toolchainReal])];
}
/** Execs denied after every allow (the plan's launchers + the keychain CLI); helper and osxkeychain go by regex. */
export const WORK_CHECK_EXEC_DENY: readonly string[] = Object.freeze([...DARWIN_LAUNCHERS, '/usr/bin/security']);
/** Write-denied below every root beyond gateClassPathRule: a run never rewrites the deps the next run executes (node_modules is gate-class since Aegis 8.2.4 M3; kept here so the deny never depends on that list). */
export const WORK_CHECK_EXTRA_DENY_DIRS: readonly string[] = Object.freeze(['node_modules']);
/**
 * v2 (8.2.5, arky-825 §1, Aegis 825 §1): the one write carve-out inside node_modules. Vite (and so vitest) bundles a TS
 * config into `<nearest node_modules>/.vite-temp/<cfg>.timestamp-<ms>-<rand>.mjs`, imports it and unlinks it. Exact
 * case, `.vite-temp` itself and its DIRECT children only (depth 2 stays denied); file-write* only, never file-link.
 * NEVER `.vite/deps` (optimized deps are code a later run executes).
 */
export const WORK_CHECK_VITE_TEMP = '.vite-temp';
/**
 * v2 (8.2.5, measured by probes/p-work-check-families): vite resolves `localhost` at startup (dns.lookup, its
 * client-inject plugin), and getaddrinfo answers it from the hosts file with NO mach-lookup when that file is readable
 * (the literal and the `/etc` link's metadata, nothing else). Any other name still fails (no mDNSResponder, no
 * opendirectoryd: no DNS channel). Read only.
 */
export const WORK_CHECK_HOSTS_FILE = '/private/etc/hosts';
export const WORK_CHECK_HOSTS_LINK = '/etc';
/**
 * The fixed paths every work-check profile names, whatever the inputs (Aegis 825 low: the WORK_CHECK_PROFILE declaration
 * lists exactly these; test/work-check-sbpl.test.ts checks the render against them). Read literals and subpaths, the
 * metadata literals (the `/etc` link and the hosts file's ancestors `/private/etc`, `/private`, `/`; every other
 * metadata grant is an ancestor of an input), the write and ioctl literal.
 */
export const WORK_CHECK_FIXED_READ_LITERALS: readonly string[] = Object.freeze(['/', '/dev/null', '/dev/urandom', '/dev/random', WORK_CHECK_HOSTS_FILE]);
export const WORK_CHECK_FIXED_READ_SUBPATHS: readonly string[] = Object.freeze(['/usr/lib', '/System/Library', '/bin', '/usr/bin']);
export const WORK_CHECK_FIXED_METADATA: readonly string[] = Object.freeze([WORK_CHECK_HOSTS_LINK, '/private/etc', '/private', '/']);
export const WORK_CHECK_FIXED_WRITE_LITERALS: readonly string[] = Object.freeze(['/dev/null']);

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
  /** v3 (Aegis 825 §2): read-only subpaths (the real cargo registry/ and git/, by realpath) */
  readReal?: readonly string[];
  /** v3 (Aegis 825 §2-3): read-only literals (rustup's settings.toml, the xcode_select link) */
  readLiteralReal?: readonly string[];
  /**
   * v3 (B2 measured): exec-only subpaths inside the checks' own cache: cargo's target dir `<x>-wccache/cargo-target`
   * (cargo test runs the test binaries and every build script from there). Read/write come from the cache allow.
   */
  execReal?: readonly string[];
  /** v3 (Aegis 825 §2): the roots holding a Cargo.toml: `<root>/…/target/…` write-denied, every family */
  cargoTargetRootsReal?: readonly string[];
  /**
   * v4 (Aegis 825 must-fix A): the run's NEAREST node_modules (from the cwd up, inside a root; realpath'd, lstat-checked
   * a real dir, pinned by the kernel): the only `.vite-temp` the carve-out opens. Absent: no carve-out at all.
   */
  viteTempParentReal?: string;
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
export function workCheckGateClassRegexes(rootReal: string, omitDirs: readonly string[] = []): string[] {
  q(rootReal);
  const r = `^${reEscape(rootReal)}/(.*/)?`;
  const end = '[. ]*$';
  const dirs = uniq([...GATE_CLASS_NAMES.dirs, ...WORK_CHECK_EXTRA_DENY_DIRS]).filter((d) => !omitDirs.includes(d)).map(ci).join('|');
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

/** The node_modules write deny below one root (any case, any depth): rendered BEFORE the .vite-temp carve-out. */
export function workCheckNodeModulesRegex(rootReal: string): string {
  q(rootReal);
  return `^${reEscape(rootReal)}/(.*/)?(${WORK_CHECK_EXTRA_DENY_DIRS.map(ci).join('|')})[. ]*(/.*)?$`;
}

/**
 * The v4 carve-out (Aegis 825 §1, narrowed by must-fix A): `<nearest node_modules>/.vite-temp` and its direct children,
 * exact case, for the ONE node_modules the kernel pinned for this run (never any depth: a nested node_modules that is
 * not the run's nearest stays denied). Write-allowed (file-write* only) right after the node_modules deny; every other
 * gate-class dir and file regex and the session denyWrite are rendered AGAIN after it.
 */
export function workCheckViteTempRegex(nodeModulesReal: string): string {
  q(nodeModulesReal);
  if (path.posix.basename(nodeModulesReal) !== 'node_modules') throw new WorkCheckSbplError(`not a node_modules dir: ${JSON.stringify(nodeModulesReal)}`);
  return `^${reEscape(nodeModulesReal)}/${reEscape(WORK_CHECK_VITE_TEMP)}(/[^/]+)?$`;
}

/**
 * v4 (Aegis 825 must-fix A): `<nearest node_modules>/.vite-temp/node_modules` (any case, trailing dots and spaces) is
 * write-denied right after the carve-out: node resolves a bare specifier from `.vite-temp/<cfg>.mjs` there first.
 */
export function workCheckViteTempNodeModulesRegex(nodeModulesReal: string): string {
  q(nodeModulesReal);
  return `^${reEscape(nodeModulesReal)}/${reEscape(WORK_CHECK_VITE_TEMP)}/${ci('node_modules')}[. ]*(/.*)?$`;
}

/** Aegis 825 §1: no symlink may be CREATED as `.vite-temp` or a direct child of it (any case: wider than the carve-out). */
export function workCheckViteTempSymlinkRegex(rootReal: string): string {
  q(rootReal);
  return `^${reEscape(rootReal)}/(.*/)?${ci('node_modules')}/\\.${ci(WORK_CHECK_VITE_TEMP.slice(1))}(/[^/]+)?$`;
}

/** v3 (Aegis 825 §2): the cargo target-dir write deny below one root holding a Cargo.toml (any depth, any case). */
export function workCheckCargoTargetRegex(rootReal: string): string {
  q(rootReal);
  return `^${reEscape(rootReal)}/(.*/)?${ci('target')}(/.*)?$`;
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
    ...WORK_CHECK_FIXED_READ_LITERALS.map(lit),
    ...WORK_CHECK_FIXED_READ_SUBPATHS.map(sub),
    ...[...runtime, ...toolchain, ...roots, ...own].map(sub),
    ...(i.readReal ?? []).map(sub),
    ...(i.readLiteralReal ?? []).map(lit),
  ]);
  const meta = uniq([...WORK_CHECK_FIXED_METADATA, ...[...roots, ...own, ...runtime, ...toolchain, ...(i.readReal ?? []), ...(i.readLiteralReal ?? [])].flatMap(ancestors)]);
  const targetRoots = uniq(i.cargoTargetRootsReal ?? []).filter((t) => roots.includes(t));
  const viteParent = i.viteTempParentReal;
  if (viteParent !== undefined && !roots.some((r) => within(viteParent, r) && viteParent !== r)) throw new WorkCheckSbplError(`the .vite-temp parent ${viteParent} is not inside a root`);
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
    `(allow process-exec* ${uniq([...workCheckProgramDirs(toolchain), ...roots, ...(i.execReal ?? [])]).map(sub).join(' ')})`,
    '(allow signal (target same-sandbox))',
    '(allow process-info* (target same-sandbox))',
    '(allow sysctl-read)',
    `(allow file-read* ${reads.join(' ')})`,
    `(allow file-read-metadata ${meta.map(lit).join(' ')})`,
    `(allow file-write* ${[...[...roots, ...own].map(sub), ...WORK_CHECK_FIXED_WRITE_LITERALS.map(lit)].join(' ')})`,
    `(allow file-ioctl ${WORK_CHECK_FIXED_WRITE_LITERALS.map(lit).join(' ')})`,
    // Aegis B1: hard links. P-B2 measured that link(2) needs write on the SOURCE and create on the target, so a link of a
    // protected or outside file into a root is refused already; file-link is named explicitly anyway (it is matched on
    // both paths): denied everywhere, re-allowed only where writes are, and re-denied with every write deny below
    '(deny file-link)',
    `(allow file-link ${[...roots, ...own].map(sub).join(' ')})`,
    // 2. inside the roots: the session's denyWrite, then every gate-class name (the next run's closure stays fixed).
    // v2 order (Aegis 825 §1, binding): the node_modules deny, then the .vite-temp carve-out (file-write* only, never
    // file-link; v4: the run's nearest node_modules only) and its symlink-create deny, then every OTHER gate-class dir and file regex and the session's
    // denyWrite AGAIN, so the carve-out's any-depth prefix re-opens nothing gate-class
    ...(denyWrite.length ? [`(deny file-write* file-link ${denyWrite.join(' ')})`] : []),
    ...roots.map((r) => `(deny file-write* file-link ${rx(workCheckNodeModulesRegex(r))})`),
    // v4: the carve-out names only the run's pinned nearest node_modules; .vite-temp/node_modules re-denied right after
    ...(viteParent !== undefined ? [`(allow file-write* ${rx(workCheckViteTempRegex(viteParent))})`, `(deny file-write* file-link ${rx(workCheckViteTempNodeModulesRegex(viteParent))})`] : []),
    ...roots.map((r) => `(deny file-write-create (require-all (vnode-type SYMLINK) ${rx(workCheckViteTempSymlinkRegex(r))}))`),
    ...roots.map((r) => `(deny file-write* file-link ${workCheckGateClassRegexes(r, WORK_CHECK_EXTRA_DENY_DIRS).map(rx).join(' ')})`),
    // v3 (Aegis 825 §2): a root holding a Cargo.toml: its target dirs (cargo's own is the checks' cache)
    ...targetRoots.map((r) => `(deny file-write* file-link ${rx(workCheckCargoTargetRegex(r))})`),
    ...(denyWrite.length ? [`(deny file-write* file-link ${denyWrite.join(' ')})`] : []),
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

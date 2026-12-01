/**
 * @symbol #first-party-reads
 *
 * #first-party-reads (TD-2026-11-29-483 item 4, Aegis floor §6, 8.2.3 slice A): two closed auto-passes for a Claude
 * Code session's permission requests, each written `approval.auto{modeRef}` BEFORE the allow (log before effect) by
 * the supervisor. Pure functions: the supervisor supplies the facts (server identity, roots, home); neither pass
 * applies on a loop session, in manual mode or on a TAINTED session (the supervisor checks; #session-taint, 8.2.4
 * ^session-taint-clamp: a session that took in a web result, a peer send or a loop origin gets neither pass).
 *
 * (a) FIRST-PARTY PARADIGM MCP READS, modeRef `mode:ask:first-party-read`. A closed allowlist keyed on server
 *     identity, tool AND `op` (the family tools multiplex reads and writes through `op`, so a tool name alone is
 *     never enough). The server identity is the supervisor's: the session's `paradigm` server is the kernel's own
 *     first-party entry (#mcp-servers composeSessionMcp), else nothing here passes (a user server named `paradigm`,
 *     or `paradigm2`, or a plugin namespace, is a lookalike). Write ops (record, create, reindex, …) take a card or
 *     the per-tool Always (cached class). The output is repo-controlled text: tool output, never human instruction.
 *
 * (b) READS OUTSIDE THE ROOTS, modeRef `mode:ask:outside-read`. Read, Glob and Grep whose target (realpath'd; it
 *     must exist) lies under an allowlisted place: another Gnomon repo root, a toolchain or system directory
 *     (`/usr`, `/opt/homebrew`, the global node prefix's lib/node_modules and include/node) or `~/.claude/plans`.
 *     Never: anything under $HOME with a dot component (dotfiles and dot-directories: `~/.ssh`, `~/.aws`,
 *     `~/.config/gh`, `~/.npmrc`, a repo's `.git` or `.env`), any `.env*` file, any keychain. Glob and Grep pass only
 *     with an explicit `path` and a relative pattern/glob with no `..` (an absolute pattern names its own place).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

export const FIRST_PARTY_READ_MODE_REF = 'mode:ask:first-party-read';
export const OUTSIDE_READ_MODE_REF = 'mode:ask:outside-read';
/** The first-party server's tool prefix in a Claude Code session (mcp-servers.ts FIRST_PARTY_PARADIGM_NAME). */
export const FIRST_PARTY_TOOL_PREFIX = 'mcp__paradigm__';

/**
 * The closed allowlist: tool → the ops that are reads (`null` = the tool takes no `op`, and a call that names one does
 * not pass). Family tools and their legacy single-op names both appear.
 */
export const FIRST_PARTY_READ_OPS: Readonly<Record<string, readonly (string | null)[]>> = Object.freeze({
  paradigm_status: [null],
  paradigm_navigate: [null],
  paradigm_search: [null],
  paradigm_ripple: [null],
  paradigm_wisdom: ['context'],
  paradigm_wisdom_context: [null],
  paradigm_lore: ['search', 'get'],
  paradigm_lore_search: [null],
  paradigm_lore_get: [null],
  paradigm_session: ['recover'],
  paradigm_session_recover: [null],
});

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The op a Claude Code MCP call names (`input.op` when a string), else null. */
export function mcpOpOf(input: unknown): string | null {
  return isObj(input) && typeof input.op === 'string' ? input.op : null;
}

/**
 * Aegis 8.2.4 H3(b): is this first-party call an explicit session-recovery read (paradigm_session recover, or a
 * handoff op), which brings back what a checkpoint or handoff write left? The caller has already set writes aside.
 */
export function recoveryReadOf(tool: string, input: unknown): boolean {
  if (!tool.startsWith(FIRST_PARTY_TOOL_PREFIX)) return false;
  const name = tool.slice(FIRST_PARTY_TOOL_PREFIX.length);
  const op = mcpOpOf(input);
  if (/^paradigm_handoff([._]|$)/.test(name) || /^paradigm_session[._](recover|handoff)/.test(name)) return true;
  return name === 'paradigm_session' && op !== null && /^(recover|handoff)/.test(op);
}

/** (a) Does this call pass as a first-party Paradigm read? `firstParty` = the session's `paradigm` server is the kernel's own. */
export function firstPartyReadPass(tool: string, input: unknown, firstParty: boolean): boolean {
  if (!firstParty || !tool.startsWith(FIRST_PARTY_TOOL_PREFIX)) return false;
  const name = tool.slice(FIRST_PARTY_TOOL_PREFIX.length);
  if (!Object.hasOwn(FIRST_PARTY_READ_OPS, name)) return false;
  if (input !== undefined && !isObj(input)) return false;
  const hasOp = isObj(input) && Object.hasOwn(input, 'op');
  const op = mcpOpOf(input);
  if (hasOp && op === null) return false; // an op that is not a string is not a read we know
  return FIRST_PARTY_READ_OPS[name]!.includes(op);
}

/**
 * Aegis #158 M1: the closed allowlist of first-party (tool → ops) a per-tool Always may be OFFERED on (`null` = the
 * tool takes no op). The read set, plus the routine records an agent writes as it works: lore record, task create /
 * update, decision record and the session ops. Never anything that changes enforcement or the tool surface itself
 * (override, propose_block, optout_register, tool_activate, shift, reindex, hooks, config, the agent roster …): those
 * are simply absent, so a new op is never offered until someone adds it here on purpose.
 */
export const FIRST_PARTY_ALWAYS_OPS: Readonly<Record<string, readonly (string | null)[]>> = Object.freeze({
  ...FIRST_PARTY_READ_OPS,
  paradigm_lore: ['search', 'get', 'record'],
  paradigm_lore_record: [null],
  paradigm_task: ['create', 'update'],
  paradigm_task_create: [null],
  paradigm_task_update: [null],
  paradigm_decision: ['record'],
  paradigm_decision_record: [null],
  paradigm_session: ['recover', 'checkpoint', 'health', 'stats'],
  paradigm_session_checkpoint: [null],
  paradigm_session_health: [null],
  paradigm_session_stats: [null],
});

/**
 * Is this Claude Code MCP call one the card may offer a per-tool Always on? Only the verified first-party server
 * (a user server's tools carry no annotation the kernel can trust) and only a (tool, op) in FIRST_PARTY_ALWAYS_OPS.
 */
export function ccToolAlwaysOffer(tool: string, input: unknown, firstParty: boolean): { server: string; tool: string; op: string | null } | null {
  if (!firstParty || !tool.startsWith(FIRST_PARTY_TOOL_PREFIX)) return null;
  const name = tool.slice(FIRST_PARTY_TOOL_PREFIX.length);
  if (!Object.hasOwn(FIRST_PARTY_ALWAYS_OPS, name)) return null;
  if (input !== undefined && !isObj(input)) return null;
  const hasOp = isObj(input) && Object.hasOwn(input, 'op');
  const op = mcpOpOf(input);
  if (hasOp && op === null) return null;
  return FIRST_PARTY_ALWAYS_OPS[name]!.includes(op) ? { server: 'paradigm', tool: name, op } : null;
}

export interface OutsideReadContext {
  /** the user's home (realpath'd by the caller or here) */
  home: string;
  /** other Gnomon repo roots (realpath'd here) */
  repoRoots: readonly string[];
  /** the session PATH (finds the global node prefix); absent ⇒ no node prefix is allowed */
  pathEnv?: string;
}

const real = (p: string): string | null => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
};
const under = (p: string, dir: string): boolean => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

/** The global node prefix's shared dirs (lib/node_modules, include/node), from the first `node` on PATH. */
export function nodePrefixDirs(pathEnv: string | undefined, platform: NodeJS.Platform = process.platform): string[] {
  if (!pathEnv) return [];
  const win = platform === 'win32';
  const P = win ? path.win32 : path.posix;
  for (const d of pathEnv.split(win ? ';' : ':')) {
    if (!d || !P.isAbsolute(d)) continue;
    // win32: the installer puts node.exe in the prefix itself, with node_modules beside it (no bin/, no lib/)
    const node = real(P.join(d, win ? 'node.exe' : 'node'));
    if (!node) continue;
    const prefix = win ? P.dirname(node) : P.dirname(P.dirname(node));
    const dirs = win ? [P.join(prefix, 'node_modules'), P.join(prefix, 'include', 'node')] : [P.join(prefix, 'lib', 'node_modules'), P.join(prefix, 'include', 'node')];
    return dirs.map((x) => real(x)).filter((x): x is string => x !== null);
  }
  return [];
}

/** A path that is never auto-passed, whatever list it falls in (the sensitive set). */
export function sensitiveRead(p: string, home: string): boolean {
  const base = path.basename(p);
  if (/^\.env/i.test(base) || /\.keychain(-db)?$/i.test(base) || /(^|\/)Keychains(\/|$)/.test(p)) return true;
  const h = real(home) ?? home;
  if (under(p, h)) {
    const rel = path.relative(h, p);
    if (rel.split(path.sep).some((seg) => seg.startsWith('.'))) return true;
  }
  return false;
}

const hasDotSeg = (rel: string): boolean => rel.split(path.sep).some((seg) => seg.startsWith('.'));

/** Aegis #158 M2(2): the state and config trees under the toolchain prefixes (never read without a card). */
const TOOLCHAIN_PREFIXES = ['/opt/homebrew', '/usr/local', '/usr'];
const TOOLCHAIN_DENIED = TOOLCHAIN_PREFIXES.flatMap((d) => [path.join(d, 'var'), path.join(d, 'etc')]);

/**
 * The allowlisted places (realpath'd), split by what they allow (Aegis #158 M2(3)): `system` (the toolchain and system
 * dirs) allow Read, Glob and Grep; `fileOnly` (other Gnomon repo roots, `~/.claude/plans`) allow Read of ONE file.
 */
function allowedPlaces(ctx: OutsideReadContext): { system: string[]; fileOnly: string[] } {
  const h = real(ctx.home) ?? ctx.home;
  // never the filesystem root, the home itself or an ancestor of it (a "repo" there would allow everything)
  const keep = (xs: readonly string[]): string[] => xs.map((x) => real(x)).filter((x): x is string => x !== null && x !== '/' && !under(h, x));
  const plans = real(path.join(h, '.claude', 'plans'));
  return { system: keep(['/usr', '/opt/homebrew', ...nodePrefixDirs(ctx.pathEnv)]), fileOnly: [...keep(ctx.repoRoots), ...(plans ? [plans] : [])] };
}

/**
 * Is this one target (absolute) an allowlisted outside read? `search` (Glob / Grep) is allowed only under a system
 * place; a Read only of a regular file. Under EVERY place, a dot component below the place is refused (Aegis #158
 * M2(1): a repo root's `.git/config` on `/Volumes` too, not only under $HOME), and so is `var/` or `etc/` under a
 * toolchain prefix (M2(2)).
 */
export function outsideReadTargetOk(target: string, ctx: OutsideReadContext, kind: 'read' | 'search' = 'read'): boolean {
  if (!path.isAbsolute(target) || target.includes('\u0000')) return false;
  const p = real(target);
  if (!p) return false;
  if (sensitiveRead(p, ctx.home) && !under(p, real(path.join(ctx.home, '.claude', 'plans')) ?? '\u0000')) return false;
  if (TOOLCHAIN_DENIED.some((d) => under(p, d))) return false;
  const { system, fileOnly } = allowedPlaces(ctx);
  const inPlace = (places: readonly string[]): boolean => places.some((d) => under(p, d) && !hasDotSeg(path.relative(d, p)));
  if (inPlace(system)) return true;
  if (kind === 'search') return false;
  let file = false;
  try {
    file = fs.statSync(p).isFile();
  } catch {
    file = false;
  }
  return file && !/^\.env/i.test(path.basename(p)) && inPlace(fileOnly);
}

const relPattern = (v: unknown): boolean => typeof v === 'string' && v.length > 0 && v.length <= 1024 && !path.isAbsolute(v) && !v.startsWith('~') && !v.split(/[\\/]/).includes('..');

/** (b) Does this Read / Glob / Grep pass as an allowlisted outside read? */
export function outsideReadPass(tool: string, input: unknown, ctx: OutsideReadContext): boolean {
  if (!isObj(input)) return false;
  if (tool === 'Read') return typeof input.file_path === 'string' && outsideReadTargetOk(input.file_path, ctx, 'read');
  if (tool === 'Glob') return typeof input.path === 'string' && relPattern(input.pattern) && outsideReadTargetOk(input.path, ctx, 'search');
  if (tool === 'Grep') {
    if (typeof input.path !== 'string' || !outsideReadTargetOk(input.path, ctx, 'search')) return false;
    return input.glob === undefined || relPattern(input.glob);
  }
  return false;
}

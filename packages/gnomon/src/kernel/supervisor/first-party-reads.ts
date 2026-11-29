/**
 * @symbol #first-party-reads
 *
 * #first-party-reads (TD-2026-11-29-483 item 4, Aegis floor §6, 8.2.3 slice A): two closed auto-passes for a Claude
 * Code session's permission requests, each written `approval.auto{modeRef}` BEFORE the allow (log before effect) by
 * the supervisor. Pure functions: the supervisor supplies the facts (server identity, roots, home); neither pass
 * applies on a loop session or in manual mode (the supervisor checks), and a Claude Code session has no taint yet
 * (Aegis §7 gap: when it gets one, a tainted session gets neither pass).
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
 * Destructive op words: a first-party op whose name says it deletes or overwrites is never offered a per-tool Always
 * (Aegis §3: per-tool Always for MCP tools is non-destructive only).
 */
const DESTRUCTIVE_OP = /(delete|remove|purge|reset|drop|clear|prune|destroy|wipe|revoke|uninstall|overwrite|rollback|force)/i;

/**
 * Is this Claude Code MCP call one the card may offer a per-tool Always on? Only the verified first-party server
 * (a user server's tools carry no annotation the kernel can trust), and never a destructive op.
 */
export function ccToolAlwaysOffer(tool: string, input: unknown, firstParty: boolean): { server: string; tool: string; op: string | null } | null {
  if (!firstParty || !tool.startsWith(FIRST_PARTY_TOOL_PREFIX)) return null;
  const name = tool.slice(FIRST_PARTY_TOOL_PREFIX.length);
  if (!/^paradigm_[a-z0-9_]{1,64}$/.test(name) || DESTRUCTIVE_OP.test(name)) return null;
  if (input !== undefined && !isObj(input)) return null;
  const op = mcpOpOf(input);
  if (isObj(input) && Object.hasOwn(input, 'op') && (op === null || !/^[a-z][a-z0-9_-]{0,63}$/.test(op) || DESTRUCTIVE_OP.test(op))) return null;
  return { server: 'paradigm', tool: name, op };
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
export function nodePrefixDirs(pathEnv: string | undefined): string[] {
  if (!pathEnv) return [];
  for (const d of pathEnv.split(path.delimiter)) {
    if (!d || !path.isAbsolute(d)) continue;
    const node = real(path.join(d, 'node'));
    if (!node) continue;
    const prefix = path.dirname(path.dirname(node));
    return [path.join(prefix, 'lib', 'node_modules'), path.join(prefix, 'include', 'node')].map((x) => real(x)).filter((x): x is string => x !== null);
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

/** The allowlisted places (realpath'd). `~/.claude/plans` is the one dot-path allowed (it is checked first). */
function allowedPlaces(ctx: OutsideReadContext): { plans: string | null; places: string[] } {
  const h = real(ctx.home) ?? ctx.home;
  const plans = real(path.join(h, '.claude', 'plans'));
  // never the filesystem root, the home itself or an ancestor of it (a "repo" there would allow everything)
  const places = ['/usr', '/opt/homebrew', ...nodePrefixDirs(ctx.pathEnv), ...ctx.repoRoots].map((x) => real(x)).filter((x): x is string => x !== null && x !== '/' && !under(h, x));
  return { plans, places };
}

/** Is this one target (absolute) an allowlisted outside read? */
export function outsideReadTargetOk(target: string, ctx: OutsideReadContext): boolean {
  if (!path.isAbsolute(target) || target.includes('\u0000')) return false;
  const p = real(target);
  if (!p) return false;
  const { plans, places } = allowedPlaces(ctx);
  if (plans && under(p, plans)) return !/^\.env/i.test(path.basename(p)) && !path.relative(plans, p).split(path.sep).some((s) => s.startsWith('.'));
  if (sensitiveRead(p, ctx.home)) return false;

  return places.some((d) => under(p, d));
}

const relPattern = (v: unknown): boolean => typeof v === 'string' && v.length > 0 && v.length <= 1024 && !path.isAbsolute(v) && !v.startsWith('~') && !v.split(/[\\/]/).includes('..');

/** (b) Does this Read / Glob / Grep pass as an allowlisted outside read? */
export function outsideReadPass(tool: string, input: unknown, ctx: OutsideReadContext): boolean {
  if (!isObj(input)) return false;
  if (tool === 'Read') return typeof input.file_path === 'string' && outsideReadTargetOk(input.file_path, ctx);
  if (tool === 'Glob') return typeof input.path === 'string' && relPattern(input.pattern) && outsideReadTargetOk(input.path, ctx);
  if (tool === 'Grep') {
    if (typeof input.path !== 'string' || !outsideReadTargetOk(input.path, ctx)) return false;
    return input.glob === undefined || relPattern(input.glob);
  }
  return false;
}

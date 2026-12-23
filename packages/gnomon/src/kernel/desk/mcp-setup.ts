/**
 * @symbol #mcp-setup
 *
 * Set up a mod's MCP server from the person's own Claude Code config (8.2 fixes item 1, T-2026-11-28-001; design
 * items-1-2-design.md, Aegis items-1-2-aegis.md conditions 1-12; founder TD-2026-11-28-518 / -897).
 *
 * A mod whose effective launch is not an absolute command is `needs-config` (#mcp-passthrough mergeDeskMcp never adds
 * it). The person usually already runs that server in Claude Code. This module pairs each needs-config mod with the
 * matching servers #mcp-servers discovered, and builds the override copy ON THE KERNEL SIDE. Values never travel to the
 * GUI and back: status carries names only, a request names the server by its declaration id (`from`), and the kernel
 * re-discovers and rebuilds the copy.
 *
 * MATCHING (deterministic; there is NO manifest `match` field: TD-2026-11-28-897 deferred it):
 *   name     the server key equals the mod's name part (`gnomon.neurons` ⇒ `neurons`) or the mod id
 *   command  the basename of the server's command, or of its first non-flag arg (.js/.mjs/.cjs/.ts/.exe dropped),
 *            equals the basename of the manifest's command
 *   order    user, then plugin, then local; inside one source, the order Claude Code lists them
 *   project  a repo's own .mcp.json server is NEVER a candidate (Aegis Q2): a disabled row with its reason, no copy
 *
 * DISQUALIFIED (listed with its reason, never preselected, never copied): a declaration problem (law-7, env-name,
 * not on the session PATH, args too long…), a transport other than stdio, inline code (node -e), a `${NAME}` ref (a mod
 * override has no loop-env path), an arg that looks like a secret (shownArgs would hide it: the card prints args raw),
 * or a copy the manifest's `config` does not permit (checkMcpOverride throws). Reasons come from the closed
 * SETUP_PROBLEMS list, never from a thrown message.
 *
 * THE COPY (McpUserConfig, kernel only): command = the PATH-found path (d.resolved, found on the SESSION PATH, never
 * the daemon's; the card shows its realpath too); args as they are; env = only the names the manifest's config.env
 * declares minus config.secret (the others are named in envDropped / envSecret, never copied).
 *
 * ONE PRESS (Aegis condition 6): only a first-party (verified-tier) mod, and only a user-scope candidate or a plugin
 * candidate matched by command AND name. A local candidate is never preselected and never one press (condition 1).
 * Everything else gets the pre-filled "Review first" form only.
 *
 * REQUEST request.mod.setup{items:[{name, from, command?, args?, env?}]} (1..MOD_SETUP_MAX; dispatcher-only, never a
 * row; ^mod-mcp-config): the human on a gui or device connection. Validate everything first; any refusal names
 * items[i] and field names, never a value. ONE root-class grant card, detail.action 'mod.mcp.setup', one fieldLines
 * block per mod, never standing, never voice. The card-size cap refuses, never cuts. At allow each item's launch hash is
 * checked again against a fresh rebuild; a changed item is skipped and named; the store gets EXACTLY the config whose
 * hash the card showed (never a fresh copy).
 *
 * EVENTS (names only): mcp.setup.offered{mod, declId, source} when a mod's candidate set changes (not per status read),
 * mcp.setup.requested{mods, cardId}, mcp.setup.set{mod, cardId}, mcp.setup.skipped{mod, cardId, why} (why from
 * SETUP_SKIPS).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { mintId, parseModId } from '@a-company/gnomon-contracts';
import { batchCardBlock } from '../broker/batch-card.js';
import type { ApprovalBroker } from '../broker/broker.js';
import { resolveMcpLaunch, type ManifestMcp, type McpUserConfig } from '../manifest/manifest.js';
import { RpcRefusal } from '../socket/rpc.js';
import { fieldLines, MAX_CARD_CHARS } from '../supervisor/permission.js';
import { checkMcpOverride, effectiveLaunch, folderWordOf, isAbsoluteCommand, launchHashOf, needsApprovalOf, needsApprovalWhy, readMcpConfigRequest, readMcpGrants, readMcpOverrides, serverNameOf, writeMcpOverride, type DeskMod, type McpLaunch, type McpOverrides, type NeedsApproval } from './mcp-passthrough.js';
import { autoAllowRules, discoverMcpServers, fetchesOf, inlineOf, mcpServerRow, shellOf, shownArgs, type McpServerDecl, type McpServerRow } from './mcp-servers.js';
import { cardPlace, planGrant, type GrantPlan } from './mcp-write-roots.js';
import { relayedOn } from './mcp-passthrough.js';
import { isUserPaused } from '../modhost/control.js';
import { ENV_SECRET_LINE, mcpServerFactFlags, mcpServerFactLines, readMcpServersStore, RUNS_IN_TEXT, type McpRunsIn } from './mcp-server-cards.js';
import type { DiscoverInput } from './mcp-servers.js';

export const MOD_SETUP_REQUEST = 'request.mod.setup' as const;
/** At most this many mods on one setup card (more is refused, never cut). */
export const MOD_SETUP_MAX = 8;
export const MOD_SETUP_CARD_TTL_MS = 24 * 3600 * 1000;

/** Why a discovered server cannot be copied (closed; the row says SETUP_PROBLEM_TEXT[code]). */
export const SETUP_PROBLEMS = Object.freeze(['project', 'problem', 'transport', 'inline', 'ref', 'secret-arg', 'not-permitted'] as const);
export type SetupProblem = (typeof SETUP_PROBLEMS)[number];
export const SETUP_PROBLEM_TEXT: Readonly<Record<SetupProblem, string>> = Object.freeze({
  project: "it comes from a repo's .mcp.json, written by the repo: a mod's launch applies to every repo, so it is never copied",
  problem: 'Claude Code lists it, but Gnomon cannot run it as it is',
  transport: 'it is a remote server; a mod server runs as a local command',
  inline: 'it runs inline code (node -e and the like)',
  ref: 'it takes a ${NAME} value, which a mod launch cannot take',
  'secret-arg': 'an argument looks like a secret, and the card would print it',
  'not-permitted': "this mod's manifest does not let you set that command, args or env",
});

/** Why a request item is refused or skipped at allow (closed: replies and events use these, never a thrown message). */
export const SETUP_REFUSALS = Object.freeze(['not-installed', 'no-server', 'configured', 'card-pending', 'stale', 'project', 'disqualified', 'secret-arg', 'not-permitted', 'twice', 'too-many', 'too-large', 'not-needed', 'paused'] as const);
export type SetupRefusal = (typeof SETUP_REFUSALS)[number];
const REFUSAL_TEXT: Readonly<Record<SetupRefusal, string>> = Object.freeze({
  'not-installed': 'is not an installed, granted, unpaused mod',
  'no-server': 'declares no MCP server',
  configured: 'already launches (it is not waiting for setup)',
  'card-pending': 'already has a launch card waiting: decide it first',
  stale: 'that server is no longer in your Claude Code config as it was: look again',
  project: "a repo's .mcp.json server is never copied into a mod launch",
  disqualified: 'that server cannot be copied (status names why)',
  'secret-arg': 'an argument looks like a secret, and the card would print it: put it in an env name the mod declares',
  'not-permitted': "the mod's manifest does not let you set that field this way",
  twice: 'names the same mod twice',
  'too-many': `at most ${MOD_SETUP_MAX} mods on one card`,
  'too-large': 'the card would be longer than a card shows in full: set up fewer at once',
  'not-needed': 'does not need your approval (its write folders are approved, or it has none)',
  paused: 'is paused: start it first, then approve it',
});

/**
 * T-2026-11-29-008: the cause of a relayed server's last failed start, in words the row and the session bar show
 * (names only): 'write-denied' (a denied write under its write root `folder`) or 'exited' (its exit code).
 */
/** Aegis L3: reapprove's answer when its card would be longer than a card shows in full (no card is raised). */
export const TOO_LARGE = 'too-large' as const;

/** The status form of NEEDS APPROVAL (names and words only). */
export interface ApprovalState extends NeedsApproval {
  /** Aegis L1: the write folder the card cannot grant (its env name and words), or null */
  blocked: { env: string; folder: string } | null;
  /** Aegis L2: its approval card was denied for the launch in force */
  declined: boolean;
}

interface ApprovalPlan {
  m: DeskMod;
  entry: ManifestMcp;
  config: McpUserConfig;
  launch: McpLaunch;
  grant: GrantPlan;
}

export interface RelayFailure {
  cause: 'write-denied' | 'exited';
  code: number | null;
  folder: string | null;
}
/** Why an item was skipped at allow (closed). */
export const SETUP_SKIPS = Object.freeze(['changed', 'gone', 'configured'] as const);
export type SetupSkip = (typeof SETUP_SKIPS)[number];

export type SetupMatch = 'name' | 'command' | 'both';

/** A candidate as the KERNEL holds it (the copy has values). Never sent anywhere: see setupRow. */
export interface SetupCandidate {
  mod: string;
  decl: McpServerDecl;
  match: SetupMatch;
  /** the override copy; null when disqualified */
  config: McpUserConfig | null;
  envDropped: string[];
  envSecret: string[];
  problem: SetupProblem | null;
  /** the scope words for a local source (was folder-only; a mod launch applies everywhere) */
  scopeNote: string | null;
  /** one press is allowed (Aegis condition 6) */
  oneTap: boolean;
}

/** What a candidate SAYS (status, GUI): names, never values. */
export interface SetupRow {
  declId: string;
  name: string;
  source: McpServerDecl['source'];
  plugin: { id: string; version: string | null } | null;
  match: SetupMatch;
  command: string | null;
  realCommand: string | null;
  args: string[];
  envNames: string[];
  envDropped: string[];
  envSecret: string[];
  problem: string | null;
  problemCode: SetupProblem | null;
  scopeNote: string | null;
  oneTap: boolean;
  preselected: boolean;
}

const RUNNABLE_EXT = /\.(js|mjs|cjs|ts|mts|cts|exe)$/i;
const baseOf = (s: string): string => path.basename(s.replace(/\\/g, '/')).replace(RUNNABLE_EXT, '').toLowerCase();
const realOr = (p: string): string => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return p;
  }
};

/** How a server matches a mod, or null (name: the key; command: the command's or first non-flag arg's basename). */
export function matchOf(mod: string, entry: ManifestMcp, d: McpServerDecl): SetupMatch | null {
  const part = parseModId(mod)?.name ?? mod;
  const byName = d.name === part || d.name === mod;
  const want = baseOf(entry.command);
  const firstArg = d.args.find((a) => !a.startsWith('-'));
  const byCommand = want.length > 0 && ((d.command !== undefined && baseOf(d.resolved ?? d.command) === want) || (firstArg !== undefined && baseOf(firstArg) === want));
  return byName && byCommand ? 'both' : byName ? 'name' : byCommand ? 'command' : null;
}

export const LOCAL_SCOPE_NOTE = (repo: string): string => `was for folder ${path.basename(repo)} only (${repo}); a mod launch applies to every repo`;

/** One candidate: disqualify, or build the override copy (kernel side). */
export function candidateOf(mod: DeskMod, entry: ManifestMcp, d: McpServerDecl, match: SetupMatch, platform: string = process.platform): SetupCandidate {
  const cfg = entry.config ?? {};
  const declared = new Set(cfg.env ?? []);
  const secret = new Set(cfg.secret ?? []);
  const names = Object.keys(d.env).sort();
  const envSecret = names.filter((n) => declared.has(n) && secret.has(n));
  const envDropped = names.filter((n) => !declared.has(n));
  const base = { mod: mod.name, decl: d, match, envDropped, envSecret, scopeNote: d.source === 'local' && d.repo ? LOCAL_SCOPE_NOTE(d.repo) : null };
  const no = (problem: SetupProblem): SetupCandidate => ({ ...base, config: null, problem, oneTap: false });
  if (d.source === 'project') return no('project');
  if (d.transport !== 'stdio') return no('transport');
  if (d.problems.length || !d.resolved) return no('problem');
  if (d.inline) return no('inline');
  if (Object.keys(d.refs).length || d.args.some((a) => a.includes('${'))) return no('ref');
  if (shownArgs(d.args).some((a, i) => a !== d.args[i])) return no('secret-arg');
  const config: McpUserConfig = { command: d.resolved };
  const argsSame = JSON.stringify(d.args) === JSON.stringify(entry.args ?? []);
  if (cfg.args === true) config.args = [...d.args];
  else if (!argsSame) return no('not-permitted');
  const env = Object.fromEntries(names.filter((n) => declared.has(n) && !secret.has(n)).map((n) => [n, d.env[n]!]));
  if (Object.keys(env).length) config.env = env;
  let checked: McpUserConfig;
  try {
    checked = checkMcpOverride(entry, config, platform);
  } catch {
    return no('not-permitted');
  }
  const oneTap = mod.tier === 'first-party' && (d.source === 'user' || (d.source === 'plugin' && match === 'both'));
  return { ...base, config: checked, problem: null, oneTap };
}

const SOURCE_RANK: Readonly<Record<McpServerDecl['source'], number>> = { user: 0, plugin: 1, local: 2, project: 3 };

/** Does this mod wait for setup (its effective launch is not an absolute command)? */
export function needsConfig(mod: DeskMod, overrides: McpOverrides, platform: string = process.platform): boolean {
  const entry = mod.manifest.provides?.mcp?.[0];
  if (!entry) return false;
  return !isAbsoluteCommand(effectiveLaunch(entry, overrides[mod.name], platform).launch.command);
}

/**
 * Every needs-config mod's candidates, in match order (user, plugin, local, then the project rows). Configured mods
 * are offered nothing. Pure over its inputs.
 */
export function setupCandidates(i: { mods: readonly DeskMod[]; decls: readonly McpServerDecl[]; overrides: McpOverrides; platform?: string }): Map<string, SetupCandidate[]> {
  const platform = i.platform ?? process.platform;
  const out = new Map<string, SetupCandidate[]>();
  for (const m of i.mods) {
    const entry = m.manifest.provides?.mcp?.[0];
    if (!entry || !needsConfig(m, i.overrides, platform)) continue;
    const hits: SetupCandidate[] = [];
    i.decls.forEach((d) => {
      const match = matchOf(m.name, entry, d);
      if (match) hits.push(candidateOf(m, entry, d, match, platform));
    });
    const order = new Map(i.decls.map((d, k) => [d, k]));
    hits.sort((a, b) => SOURCE_RANK[a.decl.source] - SOURCE_RANK[b.decl.source] || order.get(a.decl)! - order.get(b.decl)!);
    out.set(m.name, hits);
  }
  return out;
}

/** The candidate a press sends: the first usable one that is not local (Aegis condition 1), or null. */
export function preselectedOf(cs: readonly SetupCandidate[]): SetupCandidate | null {
  return cs.find((c) => !c.problem && c.decl.source !== 'local') ?? null;
}

/** A candidate as status shows it (names only; args through shownArgs, which a copy already equals). */
export function setupRow(c: SetupCandidate, preselected: boolean): SetupRow {
  const r = mcpServerRow(c.decl);
  const cmd = c.decl.resolved ?? c.decl.command ?? null;
  return {
    declId: c.decl.id,
    name: c.decl.name,
    source: c.decl.source,
    plugin: r.plugin,
    match: c.match,
    command: cmd,
    realCommand: cmd && path.isAbsolute(cmd) ? realOr(cmd) : null,
    args: r.args,
    envNames: c.config?.env ? Object.keys(c.config.env).sort() : [],
    envDropped: [...c.envDropped],
    envSecret: [...c.envSecret],
    problem: c.problem ? (c.problem === 'problem' && c.decl.problems[0] ? c.decl.problems[0].text : SETUP_PROBLEM_TEXT[c.problem]) : null,
    problemCode: c.problem,
    scopeNote: c.scopeNote,
    oneTap: c.oneTap,
    preselected,
  };
}

/* ── the setup card ──────────────────────────────────────────────────────── */

export const PLUGIN_THIRD_PARTY = (id: string, version: string | null, root: string): string => `the plugin ${id}${version ? ` ${version}` : ''} is third-party code, installed at ${root}`;
export const PLUGIN_OUTLIVES = 'this copy stays on if you later disable, update or uninstall the plugin in Claude Code';
/** Aegis N1: a gui request comes from the Gnomon app (the Mods row, its banner or the session line), never named narrower. */
export const REQUESTED_VIA = (credential: string | undefined): string => (credential === 'gui' ? 'requested via: the Gnomon app, on your own connection' : "requested via: this home's device connection");

/** One item ready for the card: the merged copy, its launch and hash, what the person edited. */
export interface SetupItem {
  cand: SetupCandidate;
  entry: ManifestMcp;
  config: McpUserConfig;
  launch: McpLaunch;
  hash: string;
  edited: Array<'command' | 'args' | 'env'>;
  /** Aegis N4: the person's own edits as typed (the allow re-check re-applies THESE on a fresh copy, never the merged env) */
  edits: Edits;
  /** the enabled user servers that run the same command and args */
  duplicates: string[];
  /** #mod-mcp-relay: the write-root pins and sign-in this card grants (planGrant; its lines go on the card) */
  grant: GrantPlan;
}

/** The row of the MERGED launch (Aegis condition 7: facts are recomputed on what will run, not on the source). */
export function mergedRow(it: Pick<SetupItem, 'cand' | 'launch'>): McpServerRow {
  const r = mcpServerRow(it.cand.decl);
  return { ...r, command: it.launch.command, args: shownArgs(it.launch.args), envNames: Object.keys(it.launch.env).sort(), headerNames: [], needs: [], shell: shellOf(it.launch.command), fetches: fetchesOf(it.launch.command, it.launch.args), inline: inlineOf(it.launch.command, it.launch.args) };
}

/** The lines of one mod's block on the setup card (names only, never a value). */
export function setupItemLines(it: SetupItem, o: { userHome: string; runsIn?: McpRunsIn }): string[] {
  const d = it.cand.decl;
  const server = serverNameOf(it.cand.mod);
  const real = realOr(it.launch.command);
  return [
    `set how mod ${it.cand.mod} launches its MCP server ${server}, from your ${d.name} server`,
    ...mcpServerFactLines(mergedRow(it), { runsIn: o.runsIn ?? 'session', scope: 'all', via: 'settings', at: 0, launchHash: it.hash, pluginRoot: d.plugin?.root ?? null, autoAllowed: autoAllowRules(o.userHome, server) }),
    `command ${it.launch.command}${real !== it.launch.command ? ` → ${real}` : ''}`,
    ...(it.edited.length ? [`edited by you: ${it.edited.join(', ')}`] : []),
    ...(d.plugin ? [PLUGIN_THIRD_PARTY(d.plugin.id, d.plugin.version, d.plugin.root), PLUGIN_OUTLIVES] : []),
    ...(it.cand.scopeNote ? [it.cand.scopeNote] : []),
    ...(it.cand.envDropped.length ? [`not copied (this mod does not take them): ${it.cand.envDropped.join(', ')}`] : []),
    ...(it.cand.envSecret.length ? [ENV_SECRET_LINE(it.cand.envSecret)] : []),
    ...it.duplicates.map((n) => `also on as your server ${n}; sessions get both`),
    // #mod-mcp-relay (Aegis condition 7, addendum 11): every write root in full, only-this-server, sign-in, Obsidian, drive
    ...it.grant.lines,
    RUNS_IN_TEXT[o.runsIn ?? 'session'].starts,
  ];
}

export function setupCardLines(items: readonly SetupItem[], o: { userHome: string; credential: string | undefined; runsIn?: McpRunsIn }): string[] {
  const n = items.length;
  return [
    n === 1 ? `Set up mod ${items[0]!.cand.mod}'s MCP server from your Claude Code config` : `Set up ${n} mod MCP servers from your Claude Code config`,
    REQUESTED_VIA(o.credential),
    ...items.flatMap((it, i) => fieldLines(`mod ${i + 1} of ${n}: ${it.cand.mod}`, setupItemLines(it, o).join('\n'))),
    `Allow takes the root key and your presence (Touch ID or your Mac password)${n > 1 ? `, once for all ${n}` : ''} · never standing, never by voice; a server that changes before you allow is skipped and named; deny changes nothing`,
  ];
}

/* ── the kernel half: status offers and request.mod.setup ───────────────── */

export interface ModSetupAsker {
  connId: string;
  principal: string | undefined;
  principalClass: string;
  credential: string | undefined;
}

export interface ModSetupOptions {
  home: string;
  broker: Pick<ApprovalBroker, 'raise' | 'card'>;
  mods: () => readonly DeskMod[];
  userHome: string;
  /** the session PATH dirs (never the daemon's PATH) */
  pathDirs: () => readonly string[];
  /** the live sessions' folders (their local servers are candidates, flagged) */
  liveRepos?: () => readonly string[];
  launchKey: Buffer;
  platform?: string;
  emit?: (e: Record<string, unknown>) => void;
  maxCardChars?: number;
  /** TD-2026-11-28-361: how a mod server runs: 'mod-mcp' on darwin (the relay), 'session' where there is no relay */
  runsIn?: McpRunsIn;
  /** Aegis review N8: the daemon's TMPDIR (a write root is never in it); N4 test seam: whether osxkeychain is set */
  tmpdir?: string;
  keychain?: boolean;
  /** #mod-mcp-relay: who raises a re-approve card (the kernel's own principal) */
  kernelPrincipal?: string;
  /** #mod-mcp-relay: test seam for the remote-URL check of a write root (default: git, unsandboxed) */
  remotes?: (root: string) => string[];
  /** Aegis N7: the clock for the offers' discovery cache (tests inject it) and the discovery itself (a test seam) */
  now?: () => number;
  discover?: (i: DiscoverInput) => McpServerDecl[];
}

/** Aegis N7: status reads reuse one discovery for this long while none of its input files changed. */
export const SETUP_DISCOVERY_TTL_MS = 5_000;
/** Aegis N3: why the newest setup card skipped a mod (status names it). */
export interface SetupSkipped {
  cardId: string;
  mod: string;
  why: SetupSkip;
}

const bad = (field: string, why: SetupRefusal, at: string, data: Record<string, unknown> = {}): RpcRefusal =>
  new RpcRefusal('BAD_REQUEST', 'bad-params', `${MOD_SETUP_REQUEST}: ${at ? `${at}: ` : ''}${REFUSAL_TEXT[why]}`, { field, why, ...data });

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

export class ModSetup {
  readonly #o: ModSetupOptions;
  /** mod → its waiting setup card */
  readonly #pending = new Map<string, string>();
  /** mod → the candidate-set key last offered (mcp.setup.offered fires on a change only; Aegis note 4) */
  readonly #offered = new Map<string, string>();
  /** Aegis N3: mod → its skip on the newest allowed card, with the mod's override as it stood then (T-2026-11-28-006) */
  readonly #skipped = new Map<string, { skip: SetupSkipped; stood: string }>();
  /** Aegis N7: the offers' discovery, cached on its input files' stamps and a short TTL */
  #cache: { key: string; at: number; decls: McpServerDecl[] } | null = null;

  constructor(o: ModSetupOptions) {
    this.#o = o;
  }

  #platform(): string {
    return this.#o.platform ?? process.platform;
  }

  #discover(repos: readonly string[], cached: boolean): McpServerDecl[] {
    const input: DiscoverInput = { userHome: this.#o.userHome, repos, pathDirs: this.#o.pathDirs(), platform: this.#platform() };
    const run = (): McpServerDecl[] => (this.#o.discover ?? discoverMcpServers)(input);
    if (!cached) return run();
    const stamp = (f: string): string => {
      try {
        const st = fs.statSync(f);
        return `${st.size}:${st.mtimeMs}`;
      } catch {
        return '-';
      }
    };
    const u = this.#o.userHome;
    const files = [path.join(u, '.claude.json'), path.join(u, '.claude', 'settings.json'), path.join(u, '.claude', 'plugins', 'installed_plugins.json'), ...repos.map((r) => path.join(r, '.mcp.json'))];
    const key = JSON.stringify([input.pathDirs, repos, files.map(stamp)]);
    const now = (this.#o.now ?? Date.now)();
    if (this.#cache && this.#cache.key === key && now - this.#cache.at < SETUP_DISCOVERY_TTL_MS) return this.#cache.decls;
    const decls = run();
    this.#cache = { key, at: now, decls };
    return decls;
  }

  /** The candidates now. `cached` (status reads only): reuse a fresh discovery; a request and its allow re-discover. */
  #candidates(mods: readonly DeskMod[] = this.#o.mods(), cached = false): Map<string, SetupCandidate[]> {
    const decls = this.#discover(this.#o.liveRepos?.() ?? [], cached);
    return setupCandidates({ mods, decls, overrides: readMcpOverrides(this.#o.home), platform: this.#platform() });
  }

  /** Aegis N3: the skip the newest allowed card recorded for this mod, or null. */
  skippedOf(mod: string): SetupSkipped | null {
    const s = this.#skipped.get(mod);
    if (!s) return null;
    // T-2026-11-28-006: a skip lives only until the mod's override or grant CHANGES, by any path (this card, the
    // Configure card, `gnomon mod config`'s card, a re-approve, a hand edit): the store is the one truth, so it is compared
    // by content (a write of the same config changes nothing, and keeps the skip)
    if (this.#overrideOf(mod) !== s.stood) {
      this.#skipped.delete(mod);
      return null;
    }
    return s.skip;
  }

  /** The mod's override and grant in the store now, as one comparable string. */
  #overrideOf(mod: string): string {
    return JSON.stringify([readMcpOverrides(this.#o.home)[mod] ?? null, readMcpGrants(this.#o.home)[mod] ?? null]);
  }

  /** The waiting setup card of a mod, or null. */
  pendingOf(mod: string): string | null {
    const id = this.#pending.get(mod);
    if (!id) return null;
    const c = this.#o.broker.card(id);
    if (!c || c.state !== 'pending') {
      this.#pending.delete(mod);
      return null;
    }
    return id;
  }

  /** status.mods.installed[].mcp.setup per needs-config mod (names only). */
  offers(): Map<string, SetupRow[]> {
    const out = new Map<string, SetupRow[]>();
    for (const [mod, cs] of this.#candidates(undefined, true)) {
      const pre = preselectedOf(cs);
      out.set(mod, cs.map((c) => setupRow(c, c === pre)));
      // Aegis N7: local candidates follow the live sessions; they never re-fire the offer event
      const stable = cs.filter((c) => c.decl.source !== 'local');
      const key = stable.map((c) => `${c.decl.id}:${c.problem ?? 'ok'}`).join('|');
      if (this.#offered.get(mod) !== key) {
        this.#offered.set(mod, key);
        for (const c of stable) this.#o.emit?.({ event: 'mcp.setup.offered', mod, declId: c.decl.id, source: c.decl.source });
      }
    }
    return out;
  }

  /** request.mod.setup{items:[{name, from, command?, args?, env?}]} (^mod-mcp-config). */
  async request(asker: ModSetupAsker, payload: unknown): Promise<Record<string, unknown>> {
    if (asker.principalClass !== 'human' || !asker.principal || (asker.credential !== 'gui' && asker.credential !== 'device')) {
      throw new RpcRefusal('FORBIDDEN', 'human-only', `${MOD_SETUP_REQUEST} is the human's, on a gui or device connection (never voice, an agent or a session)`);
    }
    // T-2026-11-29-008: {approve: <mod>} raises the one-press approval card of a server that needs approval
    if (isObj(payload) && Object.keys(payload).length === 1 && Object.hasOwn(payload, 'approve')) return this.#approve(asker, payload.approve);
    if (!isObj(payload) || Object.keys(payload).some((k) => k !== 'items')) throw new RpcRefusal('BAD_REQUEST', 'bad-params', `${MOD_SETUP_REQUEST} takes {items:[{name, from, command?, args?, env?}]} or {approve: <mod>}`, { field: 'items' });
    const list = payload.items;
    if (!Array.isArray(list) || list.length === 0) throw new RpcRefusal('BAD_REQUEST', 'bad-params', `${MOD_SETUP_REQUEST}: items is a non-empty list`, { field: 'items' });
    if (list.length > MOD_SETUP_MAX) throw bad('items', 'too-many', '', { max: MOD_SETUP_MAX });
    const mods = this.#o.mods();
    const cands = this.#candidates(mods);
    const overrides = readMcpOverrides(this.#o.home);
    const store = readMcpServersStore(this.#o.home);
    const discovered = this.#discover([], false);
    const onUser = discovered.filter((d) => d.transport === 'stdio' && d.resolved && store.enabled.some((e) => e.id === d.id));
    const seen = new Set<string>();
    const items: SetupItem[] = list.map((raw, i) => {
      const at = `items[${i}]`;
      if (!isObj(raw)) throw new RpcRefusal('BAD_REQUEST', 'bad-params', `${MOD_SETUP_REQUEST}: ${at} is {name, from, command?, args?, env?}`, { field: at });
      for (const k of Object.keys(raw)) if (!['name', 'from', 'command', 'args', 'env'].includes(k)) throw new RpcRefusal('BAD_REQUEST', 'bad-params', `${MOD_SETUP_REQUEST}: ${at}: unknown field ${k.slice(0, 32)}`, { field: `${at}.${k.slice(0, 32)}` });
      if (typeof raw.name !== 'string' || !parseModId(raw.name)) throw new RpcRefusal('BAD_REQUEST', 'bad-params', `${MOD_SETUP_REQUEST}: ${at}.name is a mod id`, { field: `${at}.name` });
      if (typeof raw.from !== 'string' || raw.from.length === 0 || raw.from.length > 2048) throw new RpcRefusal('BAD_REQUEST', 'bad-params', `${MOD_SETUP_REQUEST}: ${at}.from names one server (status.mods.installed[].mcp.setup[].declId)`, { field: `${at}.from` });
      const name = raw.name;
      if (seen.has(name)) throw bad(at, 'twice', at, { name });
      seen.add(name);
      const mod = mods.find((m) => m.name === name);
      if (!mod) throw bad(`${at}.name`, 'not-installed', at, { name });
      const entry = mod.manifest.provides?.mcp?.[0];
      if (!entry) throw bad(`${at}.name`, 'no-server', at, { name });
      if (!needsConfig(mod, overrides, this.#platform())) throw bad(`${at}.name`, 'configured', at, { name });
      if (this.pendingOf(name) || readMcpConfigRequest(this.#o.home, name)) throw bad(`${at}.name`, 'card-pending', at, { name });
      const cand = (cands.get(name) ?? []).find((c) => c.decl.id === raw.from);
      if (!cand) throw bad(`${at}.from`, 'stale', at, { name });
      if (cand.problem === 'project') throw bad(`${at}.from`, 'project', at, { name });
      // the person's own edits override only their field (a value is never sent by the GUI unless typed)
      const edits = parseEdits(raw, at);
      if (cand.problem && !(cand.problem === 'secret-arg' && edits.args !== undefined)) throw bad(`${at}.from`, cand.problem === 'secret-arg' ? 'secret-arg' : cand.problem === 'not-permitted' ? 'not-permitted' : 'disqualified', at, { name });
      const item = this.#merge(cand, entry, edits, at, mod.tier);
      item.duplicates = onUser.filter((d) => d.resolved === item.launch.command && JSON.stringify(d.args) === JSON.stringify(item.launch.args)).map((d) => d.name);
      return item;
    });
    const lines = setupCardLines(items, { userHome: this.#o.userHome, credential: asker.credential, runsIn: this.#o.runsIn ?? 'session' });
    const shown = batchCardBlock(lines);
    if (shown.size > (this.#o.maxCardChars ?? MAX_CARD_CHARS)) throw bad('items', 'too-large', '');
    const cardId = mintId('card');
    for (const it of items) this.#pending.set(it.cand.mod, cardId);
    const home = this.#o.home;
    const stillSame = (it: SetupItem): SetupSkip | null => {
      const mod = this.#o.mods().find((m) => m.name === it.cand.mod);
      const entry = mod?.manifest.provides?.mcp?.[0];
      if (!mod || !entry) return 'gone';
      if (!needsConfig(mod, readMcpOverrides(home), this.#platform())) return 'configured';
      const again = (this.#candidates([mod]).get(mod.name) ?? []).find((c) => c.decl.id === it.cand.decl.id);
      if (!again || (again.problem && !(again.problem === 'secret-arg' && it.edited.includes('args')))) return 'changed';
      try {
        const re = this.#merge(again, entry, it.edits, '', mod.tier);
        return re.hash === it.hash ? null : 'changed';
      } catch {
        return 'changed';
      }
    };
    try {
      const card = await this.#o.broker.raise({
        kind: 'grant',
        cardId,
        requestedBy: asker.principal,
        attended: true,
        detail: { action: 'mod.mcp.setup', mods: items.map((it) => ({ name: it.cand.mod, server: serverNameOf(it.cand.mod), from: it.cand.decl.id, source: it.cand.decl.source, envNames: Object.keys(it.launch.env).sort(), edited: it.edited, launchHash: it.hash })), rootRows: [] },
        lines,
        flags: [...new Set(items.flatMap((it) => mcpServerFactFlags(mergedRow(it), 'all')))],
        block: shown.block,
        decisions: ['allow', 'deny'],
        handOnly: true,
        timeoutMs: MOD_SETUP_CARD_TTL_MS,
        prepare: (decision: string) => {
          if (decision === 'allow' && items.every((it) => stillSame(it) !== null)) throw new RpcRefusal('BAD_REQUEST', 'bad-params', `${MOD_SETUP_REQUEST}: every server on the card changed while it was open: ask again`, { why: 'changed' });
          return null;
        },
        effect: async (decision) => {
          for (const it of items) if (this.#pending.get(it.cand.mod) === cardId) this.#pending.delete(it.cand.mod);
          if (decision !== 'allow') return;
          for (const it of items) {
            const why = stillSame(it);
            if (why) {
              this.#skipped.set(it.cand.mod, { skip: { cardId, mod: it.cand.mod, why }, stood: this.#overrideOf(it.cand.mod) });
              this.#o.emit?.({ event: 'mcp.setup.skipped', mod: it.cand.mod, cardId, why });
              continue;
            }
            this.#skipped.delete(it.cand.mod);
            // exactly the config whose hash the card showed (Aegis Q6), never a fresh copy
            // #mod-mcp-relay: the pins and sign-in the card showed (stillSame re-pinned them: a moved root is 'changed')
            writeMcpOverride(home, it.cand.mod, it.config, { writeRoots: it.grant.pins, credentials: it.grant.credentials });
            this.#approvedNow(it.cand.mod);
            this.#o.emit?.({ event: 'mcp.setup.set', mod: it.cand.mod, cardId, launchHash: it.hash });
          }
        },
      });
      this.#o.emit?.({ event: 'mcp.setup.requested', mods: items.map((it) => it.cand.mod), cardId: card.cardId });
      return { pending: true, cardId: card.cardId, mods: items.map((it) => it.cand.mod), note: 'the kernel raised the setup card: decide it in the stack' };
    } catch (err) {
      for (const it of items) if (this.#pending.get(it.cand.mod) === cardId) this.#pending.delete(it.cand.mod);
      throw err;
    }
  }

  /** The candidate's copy with the person's edits on top, checked (names items[i] and fields only). */
  #merge(cand: SetupCandidate, entry: ManifestMcp, edits: Edits, at: string, tier?: string): SetupItem {
    const base: McpUserConfig = cand.config ? { ...cand.config } : { command: cand.decl.resolved!, ...(entry.config?.args ? { args: [...cand.decl.args] } : {}) };
    const merged: McpUserConfig = { ...base };
    const edited: SetupItem['edited'] = [];
    if (edits.command !== undefined) {
      merged.command = edits.command;
      edited.push('command');
    }
    if (edits.args !== undefined) {
      merged.args = edits.args;
      edited.push('args');
    }
    if (edits.env !== undefined) {
      merged.env = { ...(base.env ?? {}), ...edits.env };
      edited.push('env');
    }
    // Aegis Q5: a secret-looking arg would print raw on the card: refused here (both request paths), not at launch
    if (shownArgs(merged.args ?? []).some((a, i) => a !== merged.args![i])) throw bad(`${at}.args`, 'secret-arg', at);
    let config: McpUserConfig;
    try {
      config = checkMcpOverride(entry, merged, this.#platform());
    } catch {
      throw bad(edited.length ? `${at}.${edited.join(',')}` : `${at}.from`, 'not-permitted', at);
    }
    const launch = resolveMcpLaunch(entry, config);
    const grant = this.#grant(entry, launch, tier, `${at}.env`, at);
    return { cand, entry, config, launch, hash: launchHashOf(launch, this.#o.launchKey, { writeRoots: grant.pins, credentials: grant.credentials }), edited, edits, duplicates: [], grant };
  }

  /** #mod-mcp-relay: place-check and pin the write roots (a refused one refuses the item: not-permitted, with why). */
  #grant(entry: ManifestMcp, launch: McpLaunch, tier: string | undefined, field: string, at: string): GrantPlan {
    // no relay on this platform (win32): nothing is pinned, the server stays a plain one (Aegis addendum 14)
    if (!relayedOn(this.#platform())) return { pins: [], drives: [], credentials: [], lines: [] };
    try {
      return planGrant({ writeEnv: entry.config?.writeEnv ?? [], credentials: entry.config?.credentials ?? [], tier, env: launch.env, place: cardPlace(this.#o.userHome, this.#o.home, this.#o.tmpdir), ...(this.#o.keychain !== undefined ? { keychain: this.#o.keychain } : {}), ...(this.#o.remotes ? { remotes: this.#o.remotes } : {}) });
    } catch (e) {
      throw bad(field, 'not-permitted', at, { reason: String((e as Error).message ?? e).replace(/^mcp config: /, '').slice(0, 200) });
    }
  }

  /* ── #mod-mcp-relay: a refused pin, or a server that needs approval, raises this card ── */

  /**
   * mod → the relay's last readable refusal ("drive not connected", "drive remounted: approve again", …), with the
   * mod's override and grant as they stood then: it lives only until they change, by any path (T-2026-11-29-006).
   */
  readonly #relayRefused = new Map<string, { why: string; stood: string }>();
  /** T-2026-11-29-008: mod → the cause of its server's last failed start (cleared by a start or a change) */
  readonly #relayFailed = new Map<string, { f: RelayFailure; stood: string }>();
  /** T-2026-11-29-008: mod → when a card last approved its launch (an older session's failure says "approved") */
  readonly #approved = new Map<string, { at: string; stood: string }>();

  #live<T>(m: Map<string, { stood: string } & T>, mod: string): (T & { stood: string }) | null {
    const e = m.get(mod);
    if (!e) return null;
    if (e.stood !== this.#overrideOf(mod)) {
      m.delete(mod);
      return null;
    }
    return e;
  }

  /** The relay's last refusal of this mod's server (the Mods row says it), or null. */
  relayRefusedOf(mod: string): string | null {
    return this.#live(this.#relayRefused, mod)?.why ?? null;
  }

  /** T-2026-11-29-008: the cause of this mod's server's last failed start, or null. */
  relayFailedOf(mod: string): RelayFailure | null {
    return this.#live(this.#relayFailed, mod)?.f ?? null;
  }

  /** T-2026-11-29-008: when a card last approved this mod's launch (ISO), while that launch is still the one in force. */
  approvedAtOf(mod: string): string | null {
    return this.#live(this.#approved, mod)?.at ?? null;
  }

  /**
   * T-2026-11-29-008: whether this mod's server needs approval now (status: names and words only), and (Aegis L1) when
   * its write folder is one the card cannot grant (a dot folder, ~/Library, …): `blocked` names that env, and no
   * Approve… is offered, since its card could only fail; (Aegis L2) `declined`: the person denied its card and the
   * override and grant are still the ones they denied.
   */
  needsApprovalOf(mod: string): ApprovalState | null {
    const m = this.#o.mods().find((x) => x.name === mod);
    const a = m ? needsApprovalOf(m, readMcpOverrides(this.#o.home), readMcpGrants(this.#o.home), this.#platform()) : null;
    if (!a) return null;
    let blocked: ApprovalState['blocked'] = null;
    try {
      this.#plan(mod);
    } catch (e) {
      const env = /write root ([A-Za-z_][A-Za-z0-9_]*):/.exec(String((e as Error).message ?? e))?.[1] ?? a.writeEnv[0]!;
      blocked = { env, folder: folderWordOf(mod, env) };
    }
    return { ...a, blocked, declined: this.#live(this.#declined, mod) !== null };
  }

  /** Aegis L2: mod → a denied approval card, with the override and grant it was denied for (no card is re-raised by itself) */
  readonly #declined = new Map<string, { stood: string }>();

  /** A card allowed this mod's launch: the old refusal and failure go, and the approval is stamped. */
  #approvedNow(mod: string): void {
    this.#relayRefused.delete(mod);
    this.#relayFailed.delete(mod);
    this.#approved.set(mod, { at: new Date((this.#o.now ?? Date.now)()).toISOString(), stood: this.#overrideOf(mod) });
  }

  /** T-2026-11-29-008: a relay event (the daemon's port): a start clears the failure, an exit records its cause. */
  noteRelay(event: string, data: Record<string, unknown>): void {
    const mod = typeof data.name === 'string' ? data.name : null;
    if (!mod) return;
    if (event === 'mcp.relay.started') this.#relayFailed.delete(mod);
    else if (event === 'mcp.relay.failed' && data.why === 'exited') {
      const env = typeof data.env === 'string' ? data.env : null;
      const f: RelayFailure = { cause: data.cause === 'write-denied' && env ? 'write-denied' : 'exited', code: typeof data.code === 'number' && Number.isInteger(data.code) ? data.code : null, folder: data.cause === 'write-denied' && env ? folderWordOf(mod, env) : null };
      this.#relayFailed.set(mod, { f, stood: this.#overrideOf(mod) });
    }
  }

  /** What the card would grant for this mod now (throws with the reason when its roots cannot be pinned). */
  #plan(mod: string): ApprovalPlan {
    const m = this.#o.mods().find((x) => x.name === mod);
    const entry = m?.manifest.provides?.mcp?.[0];
    const config = readMcpOverrides(this.#o.home)[mod];
    if (!m || !entry || config === undefined) throw new Error('no launch override is in force');
    const launch = resolveMcpLaunch(entry, checkMcpOverride(entry, config, this.#platform()));
    const grant = planGrant({ writeEnv: entry.config?.writeEnv ?? [], credentials: entry.config?.credentials ?? [], tier: m.tier, env: launch.env, place: cardPlace(this.#o.userHome, this.#o.home, this.#o.tmpdir), ...(this.#o.keychain !== undefined ? { keychain: this.#o.keychain } : {}), ...(this.#o.remotes ? { remotes: this.#o.remotes } : {}) });
    return { m, entry, config, launch, grant };
  }

  /**
   * T-2026-11-29-008: request.mod.setup{approve: <mod>} (the Mods row's Approve…, the human): the same card the relay
   * raises for a server that needs approval. A card already waiting is returned, never a second one.
   */
  async #approve(asker: ModSetupAsker, raw: unknown): Promise<Record<string, unknown>> {
    if (typeof raw !== 'string' || !parseModId(raw)) throw new RpcRefusal('BAD_REQUEST', 'bad-params', `${MOD_SETUP_REQUEST}: approve is a mod id`, { field: 'approve' });
    const mod = raw;
    // Aegis N2: a paused mod's server reaches no session; approve it once it runs again
    if (isUserPaused(this.#o.home, mod)) throw bad('approve', 'paused', '', { name: mod });
    const m = this.#o.mods().find((x) => x.name === mod);
    if (!m) throw bad('approve', 'not-installed', '', { name: mod });
    if (!m.manifest.provides?.mcp?.[0]) throw bad('approve', 'no-server', '', { name: mod });
    const waiting = this.pendingOf(mod);
    if (waiting) return { pending: true, cardId: waiting, mods: [mod], note: 'its approval card is already in the stack: decide it there' };
    if (readMcpConfigRequest(this.#o.home, mod)) throw bad('approve', 'card-pending', '', { name: mod });
    const a = this.needsApprovalOf(mod);
    if (!a) throw bad('approve', 'not-needed', '', { name: mod });
    try {
      this.#plan(mod);
    } catch (e) {
      throw bad('approve', 'not-permitted', '', { name: mod, reason: String((e as Error).message ?? e).replace(/^mcp config: /, '').slice(0, 200) });
    }
    const cardId = await this.reapprove(mod, needsApprovalWhy(a), { cause: 'needs-approval', asker });
    if (cardId === TOO_LARGE) throw bad('approve', 'too-large', '', { name: mod });
    if (!cardId) throw bad('approve', 'not-permitted', '', { name: mod });
    return { pending: true, cardId, mods: [mod], note: 'the kernel raised the approval card: decide it in the stack' };
  }

  /**
   * A relayed server refused at spawn because a write-root pin no longer holds, or because it NEEDS APPROVAL (a declared
   * write root, no pin; cause 'needs-approval', T-2026-11-29-008): the same `mod.mcp.setup` card, prefilled from the
   * override in force, one press; allow writes the v3 entry with its pins and sign-in. When the root cannot be pinned
   * now (the drive is not connected) no card is raised and the row says why; the next spawn tries again. Never a
   * second card while one waits.
   */
  async reapprove(mod: string, why: string, o: { cause?: 'needs-approval'; asker?: ModSetupAsker } = {}): Promise<string | typeof TOO_LARGE | null> {
    // a server that needs approval: the row says so from the store (needsApprovalOf), not as a refusal
    if (o.cause !== 'needs-approval') this.#relayRefused.set(mod, { why: why.slice(0, 200), stood: this.#overrideOf(mod) });
    if (this.pendingOf(mod)) return null;
    // Aegis L2: a card the person denied is not raised again by a spawn while the launch they denied stands; the row's
    // Approve… (a human asker) raises it
    if (!o.asker && this.#live(this.#declined, mod)) return null;
    let p: ApprovalPlan;
    try {
      p = this.#plan(mod);
    } catch {
      return null; // nothing to pin yet (e.g. drive not connected): the row carries `why`
    }
    const { m, entry, config, launch, grant } = p;
    const hash = launchHashOf(launch, this.#o.launchKey, { writeRoots: grant.pins, credentials: grant.credentials });
    const server = serverNameOf(mod);
    const runsIn = this.#o.runsIn ?? 'session';
    const approval = o.cause === 'needs-approval';
    const lines = [
      approval ? `Approve mod ${mod}'s MCP server ${server}: it ${why}` : `Approve mod ${mod}'s MCP server ${server} again: ${why}`,
      `command ${launch.command}`,
      `args ${shownArgs(launch.args).join(' ') || '(none)'}`,
      `env names ${Object.keys(launch.env).sort().join(', ') || '(none)'} (values not shown)`,
      ...grant.lines,
      RUNS_IN_TEXT[runsIn].sandbox,
      RUNS_IN_TEXT[runsIn].starts,
      `launch ${hash}`,
      o.asker ? REQUESTED_VIA(o.asker.credential) : approval ? 'requested by: the kernel (its launch was set before Gnomon asked for write folders and sign-in)' : 'requested by: the kernel (a pinned write root no longer matched at spawn)',
    ];
    // Aegis L3: the same size check as request(): the card-size cap refuses, never cuts
    const shown = batchCardBlock(lines);
    if (shown.size > (this.#o.maxCardChars ?? MAX_CARD_CHARS)) return TOO_LARGE;
    const cardId = mintId('card');
    this.#pending.set(mod, cardId);
    try {
      const card = await this.#o.broker.raise({
        kind: 'grant',
        cardId,
        requestedBy: o.asker?.principal ?? this.#o.kernelPrincipal ?? 'kernel',
        attended: true,
        detail: { action: 'mod.mcp.setup', mods: [{ name: mod, server, from: 'override', source: 'override', envNames: Object.keys(launch.env).sort(), edited: [], launchHash: hash, reapprove: true, ...(approval ? { approval: true } : {}) }], rootRows: [] },
        lines,
        block: shown.block,
        decisions: ['allow', 'deny'],
        handOnly: true,
        timeoutMs: MOD_SETUP_CARD_TTL_MS,
        effect: async (decision) => {
          if (this.#pending.get(mod) === cardId) this.#pending.delete(mod);
          if (decision === 'deny') this.#declined.set(mod, { stood: this.#overrideOf(mod) });
          if (decision !== 'allow') return;
          // re-pinned at allow: exactly what the card showed, or nothing (a root that moved again is 'changed')
          let again: GrantPlan;
          try {
            again = planGrant({ writeEnv: entry.config?.writeEnv ?? [], credentials: entry.config?.credentials ?? [], tier: m.tier, env: launch.env, place: cardPlace(this.#o.userHome, this.#o.home, this.#o.tmpdir), ...(this.#o.keychain !== undefined ? { keychain: this.#o.keychain } : {}), ...(this.#o.remotes ? { remotes: this.#o.remotes } : {}) });
          } catch {
            again = { pins: [], drives: [], credentials: [], lines: [] };
          }
          if (launchHashOf(launch, this.#o.launchKey, { writeRoots: again.pins, credentials: again.credentials }) !== hash || JSON.stringify(readMcpOverrides(this.#o.home)[mod]) !== JSON.stringify(config)) {
            this.#skipped.set(mod, { skip: { cardId, mod, why: 'changed' }, stood: this.#overrideOf(mod) });
            this.#o.emit?.({ event: 'mcp.setup.skipped', mod, cardId, why: 'changed' });
            return;
          }
          writeMcpOverride(this.#o.home, mod, config, { writeRoots: again.pins, credentials: again.credentials });
          this.#approvedNow(mod);
          this.#o.emit?.({ event: 'mcp.setup.set', mod, cardId, launchHash: hash, reapprove: true, ...(approval ? { approval: true } : {}) });
        },
      });
      return card.cardId;
    } catch {
      if (this.#pending.get(mod) === cardId) this.#pending.delete(mod);
      return null;
    }
  }
}

export interface Edits {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
}


function parseEdits(raw: Record<string, unknown>, at: string): Edits {
  const e: Edits = {};
  const refuse = (k: string, what: string): never => {
    throw new RpcRefusal('BAD_REQUEST', 'bad-params', `${MOD_SETUP_REQUEST}: ${at}.${k} ${what}`, { field: `${at}.${k}` });
  };
  if (raw.command !== undefined) {
    if (typeof raw.command !== 'string' || raw.command.length === 0 || raw.command.length > 1024) refuse('command', 'must be a non-empty string');
    e.command = raw.command as string;
  }
  if (raw.args !== undefined) {
    if (!Array.isArray(raw.args) || raw.args.length > 64 || raw.args.some((a) => typeof a !== 'string' || a.length > 1024)) refuse('args', 'must be at most 64 strings');
    e.args = [...(raw.args as string[])];
  }
  if (raw.env !== undefined) {
    if (!isObj(raw.env) || Object.keys(raw.env).length > 32 || Object.values(raw.env).some((v) => typeof v !== 'string' || v.length > 4096)) refuse('env', 'must be an object of at most 32 NAME: value strings');
    e.env = { ...(raw.env as Record<string, string>) };
  }
  return e;
}

/** The secret-arg rule for any request path (Aegis Q5): true when shownArgs would hide one of these args. */
export function hasSecretArg(args: readonly string[]): boolean {
  return shownArgs(args).some((a, i) => a !== args[i]);
}

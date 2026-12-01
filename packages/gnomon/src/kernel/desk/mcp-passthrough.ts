/**
 * @symbol #mcp-passthrough
 *
 * The Desk's MCP passthrough (TD-2026-10-20-812 A2, slice S1). A mod reaches the model through its own local MCP
 * server (`provides.mcp`); this module puts the servers of every installed, granted, unpaused mod into the session's
 * kernel-written mcp.json (supervisor.ts, `--strict-mcp-config`), named by the kernel:
 *
 *   - S0b: one server per mod, `gm_<publisher>_<name>` (or the hashed `gx_…` form), contracts mcpServerName(id)
 *     through serverNameOf (the one naming helper); the override store is keyed by mod id;
 *   - a name the repo's own .mcp.json already uses is NEVER overridden (the mod server is skipped), nor is a name an
 *     earlier mod (sorted by name) took;
 *   - the repo's VERIFIED GENERATED distro servers (`opts.distro`: the kernel-written, record-verified
 *     `.gnomon/generated/.mcp.json`, named by renderGenerated as mcpServerName(`<publisher>.<name>`), i.e. `gm_…`) are
 *     kernel output, not repo-authored: they pass through the reserved-prefix rule (S0b regression fix: the distro's
 *     own server, e.g. gm_gnomon_paradigm-distro, was being dropped). H1 is kept: a distro entry never displaces an
 *     installed mod's server (the mod wins its own name; the entry is reported `shadowed`), and a distro server is
 *     never in `added`, so it can never receive an offer handoff or a kept credit (H1b);
 *   - a mod the human muted for the session's repo (request.offer.mute) is skipped;
 *   - a server whose resolved command is not absolute (isAbsoluteCommand) is skipped as 'needs-config' (fail
 *     closed; the daemon reports UNCONFIGURED_HINT).
 *
 * PER-USER LAUNCH OVERRIDE (S0's resolveMcpLaunch; Aegis D2). First-party servers launch as `node <absolute path>`
 * from their own repos, so a manifest's fixed command cannot name them. The override lives ONLY in kernel state
 * (`<home>/desk/mcp-overrides.json`, 0600), never in a repo file, so a cloned repo cannot set a command. Writing it is
 * human-only and goes through a card: `gnomon mod config <mod> --command <abs> --args …` writes a REQUEST under the
 * mod's home dir (a session's sandbox cannot write the home), and the kernel (McpConfigCards) raises a root-class
 * `grant` card showing the effective launch — command, args and env NAMES, never values — plus its launch hash. Only
 * `allow` writes the store. Only what the manifest entry's `config` declares is accepted (validateMcpUserConfig), and
 * an overridden command must be an absolute path (an .exe on Windows), args must fit the card unshortened, and
 * secret-marked env names are refused. WRITE LIMITS (confirmed): the request file lives under <home>/mods/<mod>/, which
 * the `session` sandbox profile write-denies (modhost/control.ts "WHO MAY WRITE"), so a session cannot plant one; any
 * process of the OS user can, which is why the card labels it unverified and shows the full effective launch.
 * Claude Code spawns stdio MCP servers itself (its own spawn, outside the kernel's control).
 */

import { createHmac, randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { mcpServerName, mintId, parseModId } from '@a-company/gnomon-contracts';
import type { RowVerifier } from '../identity/registry.js';
import type { ApprovalBroker } from '../broker/broker.js';
import { checkEgressHost } from '../manifest/egress.js';
import { checkAgainstGrants, effectiveInstall, grantsPath, pinDirKey, readGrants } from '../manifest/grants.js';
import { MANIFEST_FILE, readManifest, resolveMcpLaunch, validateMcpUserConfig, type ManifestLoopbackFile, type ManifestMcp, type ManifestV2, type McpUserConfig, type TrustTier } from '../manifest/manifest.js';
import { computePackageHash, hashPinnedTree, modDir, pinnedDir } from '../manifest/snapshot.js';
import { isUserPaused, modNames } from '../modhost/control.js';
import { cardPlace, planGrant, type GrantPlan, type WriteRootPin } from './mcp-write-roots.js';
import { RUNS_IN_TEXT } from './mcp-server-cards.js';
import { shownArgs } from './mcp-servers.js';

/** An installed, granted, unpaused mod as the Desk sees it (manifest read from its pinned snapshot). */
export interface DeskMod {
  /** the mod id <publisher>.<name> (S0b) */
  name: string;
  manifest: ManifestV2;
  /** S1.4 (#mod-tool-bridge): the installed snapshot's package hash and the manifest's trust tier, as verified here */
  packageHash?: string;
  tier?: TrustTier;
}

/**
 * Desk server-name prefixes the kernel reserves (Aegis S1 H1a): `gnomon-` now, `gm_` and `gx_` for the coming
 * gm_<pub>_<name> rename. A repo .mcp.json entry with such a name is dropped (it could receive a mod's handoff).
 */
export const RESERVED_DESK_PREFIXES = Object.freeze(['gnomon-', 'gm_', 'gx_']);
export function isReservedDeskName(name: string): boolean {
  return RESERVED_DESK_PREFIXES.some((p) => name.startsWith(p));
}

/**
 * Every installed mod whose pinned snapshot verifies, whose manifest matches its grant, whose capabilities and egress
 * are granted and which the user has not paused. Fail closed per mod (a mod that does not verify is left out).
 */
export function readDeskMods(home: string, trust: RowVerifier): DeskMod[] {
  const grants = readGrants(home, trust);
  const out: DeskMod[] = [];
  for (const name of [...new Set(grants.installs.map((r) => r.name))].sort()) {
    const row = effectiveInstall(grants, name);
    if (!row || isUserPaused(home, name)) continue;
    try {
      const dir = pinnedDir(home, pinDirKey(row), row.packageHash);
      if (computePackageHash(hashPinnedTree(dir)) !== row.packageHash) continue;
      const pub = parseModId(name)?.publisher;
      const tier = grants.trust.get(row.manifestHash) ?? 'local';
      const r = readManifest(fs.readFileSync(path.join(dir, MANIFEST_FILE)), { tier, ...(row.legacyName ? { legacyPublisher: pub === 'gnomon' ? 'gnomon' : 'local' } : {}) });
      if (r.manifestHash !== row.manifestHash || (row.upgradedHash !== undefined && r.upgradedHash !== row.upgradedHash) || !checkAgainstGrants(r.manifest, row.manifestHash, grants).ok) continue;
      out.push({ name, manifest: r.manifest, packageHash: row.packageHash, tier });
    } catch {
      continue;
    }
  }
  return out;
}

/** readDeskMods cached on the grant table and pause markers (the pinned-tree hash runs only on a change). */
export class DeskMods {
  readonly #home: string;
  readonly #trust: RowVerifier;
  #key = '';
  #mods: DeskMod[] = [];
  constructor(home: string, trust: RowVerifier) {
    this.#home = home;
    this.#trust = trust;
  }
  list(): readonly DeskMod[] {
    let st = 'absent';
    try {
      const s = fs.statSync(grantsPath(this.#home));
      st = `${s.size}:${s.mtimeMs}`;
    } catch {
      /* no grants yet */
    }
    const key = `${st}|${modNames(this.#home).filter((n) => isUserPaused(this.#home, n)).join(',')}|${this.#trust.rootKeyId ?? ''}`;
    if (key !== this.#key) {
      this.#mods = readDeskMods(this.#home, this.#trust);
      this.#key = key;
    }
    return this.#mods;
  }
}

/* ── the per-user override store (kernel state only) ─────────────────────── */

/**
 * S0b: keyed by mod id (one server per mod); a v1 store (keyed by bare name and server entry) reads as empty.
 * T-2026-11-28-004 (#mod-mcp-relay, Aegis condition 3): v3. Each entry may also carry the grant recorded at allow:
 * `writeRoots: [{env, real, dev, ino, mount, fstype}]` and `credentials: [] | ['git']`. A v2 store reads as configs with
 * no grant (it still relays). An older kernel that meets v3 drops the overrides (fails closed).
 */
export const MCP_OVERRIDES_SCHEMA = 'gnomon-mcp-overrides:v3' as const;
export const MCP_OVERRIDES_SCHEMA_V2 = 'gnomon-mcp-overrides:v2' as const;
export const MCP_CONFIG_REQUEST = 'mcp-config.request.json';
const STORE_MAX_BYTES = 256 * 1024;

export type McpOverrides = Record<string, McpUserConfig>;
/** What the human granted at allow beyond the launch (v3): pinned write roots and credential use. */
export interface McpGrant {
  writeRoots: WriteRootPin[];
  credentials: Array<'git'>;
}
export type McpGrants = Record<string, McpGrant>;

export function mcpOverridesPath(home: string): string {
  return path.join(home, 'desk', 'mcp-overrides.json');
}

function readStore(home: string): { overrides: McpOverrides; grants: McpGrants } {
  try {
    const p = mcpOverridesPath(home);
    const st = fs.lstatSync(p);
    if (!st.isFile() || st.size > STORE_MAX_BYTES) return { overrides: {}, grants: {} };
    const v = JSON.parse(fs.readFileSync(p, 'utf8')) as { schema?: unknown; mods?: unknown };
    if ((v.schema !== MCP_OVERRIDES_SCHEMA && v.schema !== MCP_OVERRIDES_SCHEMA_V2) || v.mods === null || typeof v.mods !== 'object' || Array.isArray(v.mods)) return { overrides: {}, grants: {} };
    const overrides: McpOverrides = {};
    const grants: McpGrants = {};
    for (const [mod, e] of Object.entries(v.mods as Record<string, unknown>)) {
      if (e === null || typeof e !== 'object' || Array.isArray(e)) continue;
      const { writeRoots, credentials, ...config } = e as Record<string, unknown>;
      overrides[mod] = config as McpUserConfig;
      if (v.schema !== MCP_OVERRIDES_SCHEMA) continue; // v2: no grant
      const g: McpGrant = { writeRoots: [], credentials: [] };
      if (Array.isArray(writeRoots)) for (const w of writeRoots) if (isPin(w)) g.writeRoots.push(w);
      if (Array.isArray(credentials) && credentials.every((c) => c === 'git') && credentials.length <= 1) g.credentials = credentials as Array<'git'>;
      if (g.writeRoots.length || g.credentials.length) grants[mod] = g;
    }
    return { overrides, grants };
  } catch {
    return { overrides: {}, grants: {} };
  }
}

const isPin = (w: unknown): w is WriteRootPin => {
  const o = w as Record<string, unknown> | null;
  return o !== null && typeof o === 'object' && typeof o.env === 'string' && typeof o.real === 'string' && path.isAbsolute(o.real) && Number.isInteger(o.dev) && Number.isInteger(o.ino) && typeof o.mount === 'string' && typeof o.fstype === 'string';
};

/** The store's launch configs, or {} when absent or unreadable (fail closed: no override). Each entry is re-validated at use. */
export function readMcpOverrides(home: string): McpOverrides {
  return readStore(home).overrides;
}

/** v3: the grants recorded at allow (a v2 store, or an entry without one: none). */
export function readMcpGrants(home: string): McpGrants {
  return readStore(home).grants;
}

/** Write one mod's override (the card's `allow` effect; never called from a request path). null removes it. */
export function writeMcpOverride(home: string, mod: string, config: McpUserConfig | null, grant?: McpGrant): void {
  const { overrides, grants } = readStore(home);
  if (config === null) {
    delete overrides[mod];
    delete grants[mod];
  } else {
    overrides[mod] = config;
    if (grant && (grant.writeRoots.length || grant.credentials.length)) grants[mod] = grant;
    else delete grants[mod];
  }
  const mods: Record<string, unknown> = {};
  for (const [k, c] of Object.entries(overrides)) mods[k] = grants[k] ? { ...c, writeRoots: grants[k]!.writeRoots, credentials: grants[k]!.credentials } : c;
  const p = mcpOverridesPath(home);
  fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ schema: MCP_OVERRIDES_SCHEMA, mods }, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, p);
}

/** An override after the S0 check, with D2's extra rule: an overridden command is an absolute path. Throws. */
export function checkMcpOverride(entry: ManifestMcp, override: unknown, platform: string = process.platform): McpUserConfig {
  const u = validateMcpUserConfig(entry, override);
  if (u.command !== undefined && !isAbsoluteCommand(u.command)) throw new TypeError('mcp config: command must be an absolute path');
  // Aegis S1 M2: on Windows only an .exe runs (never a .cmd/.bat that a shell would interpret)
  if (u.command !== undefined && platform === 'win32' && !/\.exe$/i.test(u.command)) throw new TypeError('mcp config: on Windows the command must be an .exe');
  if ((u.args ?? []).join(' ').length > MCP_CARD_ARGS_MAX) throw new TypeError(`mcp config: args are longer than the card can show (${MCP_CARD_ARGS_MAX} characters)`);
  return u;
}

/** The card shows args in full (Aegis S1 L6): a request whose args would not fit is refused, never truncated. */
export const MCP_CARD_ARGS_MAX = 300;

export interface McpLaunch {
  command: string;
  args: string[];
  env: Record<string, string>;
}

/** The effective launch of one server under the store (an override that fails the checks is ignored: fail closed). */
export function effectiveLaunch(entry: ManifestMcp, override: unknown, platform: string = process.platform): { launch: McpLaunch; overridden: boolean } {
  if (override !== undefined) {
    try {
      checkMcpOverride(entry, override, platform);
      return { launch: resolveMcpLaunch(entry, override), overridden: true };
    } catch {
      /* fall through to the manifest's own launch */
    }
  }
  return { launch: resolveMcpLaunch(entry), overridden: false };
}

/**
 * The launch hash (Aegis S1 M2): an HMAC under a kernel-held key, so a logged hash never lets anyone confirm a guessed
 * env value. Logged on the config card and per added server at spawn; values are never shown.
 */
export function launchHashOf(l: McpLaunch, key: Buffer, grant?: McpGrant): string {
  const env = Object.keys(l.env).sort().map((k) => [k, l.env[k]]);
  // #mod-mcp-relay (Aegis condition 3): a v3 grant (write-root pins, credentials) feeds the hash; none ⇒ the v2 hash
  const g = grant && (grant.writeRoots.length || grant.credentials.length) ? [[...grant.writeRoots].sort((a, b) => (a.env < b.env ? -1 : 1)).map((w) => [w.env, w.real, w.dev, w.ino, w.mount, w.fstype]), [...grant.credentials].sort()] : null;
  return `hmac-sha256:${createHmac('sha256', key).update(JSON.stringify(g ? [l.command, l.args, env, g] : [l.command, l.args, env]), 'utf8').digest('hex')}`;
}

/** The kernel-held launch-hash key (<home>/desk/launch-hash.key, 32 random bytes, 0600; created on first use). */
export function deskLaunchKey(home: string): Buffer {
  const p = path.join(home, 'desk', 'launch-hash.key');
  try {
    const b = fs.readFileSync(p);
    if (b.length === 32) return b;
  } catch {
    /* first use */
  }
  fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
  const k = randomBytes(32);
  fs.writeFileSync(p, k, { mode: 0o600 });
  return k;
}
const PROCESS_KEY = randomBytes(32);

/** The server name of a mod (S0b: contracts mcpServerName(id); one server per mod). */
export function serverNameOf(mod: string): string {
  return mcpServerName(mod);
}

/**
 * The fail-closed launch rule (Aegis, coordinator ruling): the RESOLVED command (manifest default or per-user override)
 * must be an absolute path — POSIX `/…` or a Windows drive path `X:\…` / `X:/…`; a UNC or `//` prefix is refused.
 * Otherwise the server is not added to mcp.json and is reported needs-config. Both shipped first-party defaults fail
 * this until the user sets an absolute command with `gnomon mod config`.
 */
export function isAbsoluteCommand(cmd: string): boolean {
  if (cmd.startsWith('//') || cmd.startsWith('\\\\')) return false;
  return cmd.startsWith('/') || /^[A-Za-z]:[\\/]/.test(cmd);
}
export const UNCONFIGURED_HINT = 'set it with gnomon mod config <mod> --command <abs> --args … (or --from-claude), or press Set up in Mods';

export interface PassthroughResult {
  servers: Record<string, unknown>;
  /** repo server names dropped for using a reserved desk prefix (H1a) */
  dropped: string[];
  /** verified distro server names displaced by an installed mod deriving the same name (the mod wins; H1) */
  shadowed: string[];
  added: Array<{ mod: string; server: string; launchHash: string; overridden: boolean }>;
  skipped: Array<{ mod: string; server?: string; why: 'repo-muted' | 'name-taken' | 'needs-config' | 'sandbox-unavailable' }>;
  /** #mod-mcp-relay: the servers this session reaches through the SDK relay (each also in `added`) */
  relayed: RelaySpec[];
}

/**
 * T-2026-11-28-004 (#mod-mcp-relay): one mod server the kernel spawns under its own `mod-mcp` profile. Its mcp.json
 * entry is `{type:'sdk', name}` only; the launch (env values included) stays in the kernel.
 */
export interface RelaySpec {
  mod: string;
  server: string;
  launch: McpLaunch;
  launchHash: string;
  tier: TrustTier;
  /** the grant in force: pins only for declared writeEnv names the launch sets; credentials only first-party + declared */
  grant: McpGrant;
  /** declared writeEnv names the launch sets but no pin covers: the row says "approve again to grant writes" */
  ungranted: string[];
  /** write roots or credentials: launchCheck, the temp denies, its own TMPDIR, never a stdio fallback */
  extended: boolean;
  /**
   * T-2026-11-29-008: set when `ungranted` is not empty (a v2 entry, or a v3 one with no pin for a declared writeEnv):
   * the server NEEDS APPROVAL. The relay refuses it up front (it would run plain and fail on its first write) and
   * raises the one-press approval card. Absent on a spec built without it: the words are derived from `ungranted`.
   */
  approval?: NeedsApproval;
  /**
   * Aegis 824 M1: the mod's declared (and, for a desk mod, granted) egress hosts. Empty or absent: the server runs with
   * NO network; otherwise only through its own mod EgressProxy to these hosts (#mod-mcp-relay).
   */
  egressHosts?: string[];
  /** founder TD: the manifest's declared loopback ports (requires.loopback); the profile allows `localhost:<port>` for each */
  loopback?: number[];
  /** founder TD: the manifest's loopback files ({fromFile, key}); the kernel reads each port at spawn (fail closed) */
  loopbackFiles?: ManifestLoopbackFile[];
}

/** Aegis 824 M1: a desk mod's egress hosts (readDeskMods already refused a mod whose declared hosts are not all granted). */
export function modEgressHosts(m: Pick<DeskMod, 'manifest'>): string[] {
  const e = m.manifest.requires?.egress;
  if (!Array.isArray(e)) return [];
  return [...new Set(e.map((x) => checkEgressHost(x.host)).filter((v) => v.ok).map((v) => v.host))].sort();
}

/** Founder TD: a desk mod's declared loopback ports (validated at load: 1024..49151). */
export function modLoopbackPorts(m: Pick<DeskMod, 'manifest'>): number[] {
  const l = m.manifest.requires?.loopback;
  return Array.isArray(l) ? [...new Set(l.filter((p): p is number => typeof p === 'number' && Number.isInteger(p)))].sort((a, b) => a - b) : [];
}

/** Founder TD: a desk mod's loopback files ({fromFile, key}, validated at load). */
export function modLoopbackFiles(m: Pick<DeskMod, 'manifest'>): ManifestLoopbackFile[] {
  const l = m.manifest.requires?.loopback;
  return Array.isArray(l) ? l.filter((p): p is ManifestLoopbackFile => typeof p === 'object' && p !== null).map((p) => ({ fromFile: p.fromFile, key: p.key })) : [];
}

/** T-2026-11-29-008: what a server that needs approval would be granted at allow (names and words only, no value). */
export interface NeedsApproval {
  /** the declared writeEnv names its launch sets that no pin covers */
  writeEnv: string[];
  /** the same, in words ("vault folder") */
  folders: string[];
  /** a first-party mod that declares the git sign-in */
  signIn: boolean;
}

/**
 * The words for a write root's env name: the mod's own name prefix is dropped, `_` is a space, and a trailing
 * dir / path / root / folder becomes "folder" (`NEURONS_VAULT` of gnomon.neurons → "vault folder"; `X_DATA_DIR` → "data
 * folder"). A name, never a value.
 */
export function folderWordOf(mod: string, env: string): string {
  const part = (parseModId(mod)?.name ?? mod).toUpperCase().replace(/[^A-Z0-9]/g, '_');
  const rest = env.toUpperCase().startsWith(`${part}_`) ? env.slice(part.length + 1) : env;
  const w = rest.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s*\b(dir|directory|path|root|folder)$/, '').trim().slice(0, 32);
  return w ? `${w} folder` : 'folder';
}

const listedWords = (xs: readonly string[]): string => (xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

export function approvalOf(mod: string, entry: ManifestMcp | undefined, tier: TrustTier | string | undefined, ungranted: readonly string[]): NeedsApproval {
  return { writeEnv: [...ungranted], folders: ungranted.map((n) => folderWordOf(mod, n)), signIn: tier === 'first-party' && (entry?.config?.credentials ?? []).includes('git') };
}

/** The refusal's words: "needs your approval: its vault folder and git sign-in". */
export function needsApprovalWhy(a: Pick<NeedsApproval, 'folders' | 'signIn'>): string {
  return `needs your approval: its ${listedWords([...a.folders, ...(a.signIn ? ['git sign-in'] : [])])}`;
}

/**
 * T-2026-11-29-008: whether a mod's server NEEDS APPROVAL now (status and the approval request read it; the relay
 * refuses on the spec's own `ungranted`, which is the same rule). Only where the relay runs (darwin): on win32 a
 * server with no grant stays a plain stdio one. A needs-config server (no absolute command) is not in this state.
 */
export function needsApprovalOf(m: { name: string; manifest: ManifestV2; tier?: TrustTier | string }, overrides: McpOverrides, grants: McpGrants, platform: string = process.platform): NeedsApproval | null {
  if (!relayedOn(platform)) return null;
  const entry = m.manifest.provides?.mcp?.[0];
  if (!entry) return null;
  const { launch, overridden } = effectiveLaunch(entry, overrides[m.name], platform);
  if (!isAbsoluteCommand(launch.command)) return null;
  const { ungranted } = effectiveGrant(entry, launch, m.tier as TrustTier | undefined, overridden ? grants[m.name] : undefined);
  return ungranted.length ? approvalOf(m.name, entry, m.tier, ungranted) : null;
}

/** The grant a relayed server runs with (never more than the manifest declares and the human pinned). */
export function effectiveGrant(entry: ManifestMcp, launch: McpLaunch, tier: TrustTier | undefined, grant: McpGrant | undefined): { grant: McpGrant; ungranted: string[] } {
  const declared = entry.config?.writeEnv ?? [];
  const writeRoots: WriteRootPin[] = [];
  const ungranted: string[] = [];
  for (const name of declared) {
    if (launch.env[name] === undefined) continue;
    const pin = grant?.writeRoots.find((w) => w.env === name);
    if (pin) writeRoots.push(pin);
    else ungranted.push(name);
  }
  // Aegis review N5: the sign-in stands only with at least one pinned write root (it pulls and pushes that root)
  const credentials = writeRoots.length > 0 && tier === 'first-party' && (entry.config?.credentials ?? []).includes('git') && grant?.credentials.includes('git') ? (['git'] as Array<'git'>) : [];
  return { grant: { writeRoots, credentials }, ungranted };
}

/**
 * Merge mods' provides.mcp into the repo's mcp servers. Pure (overrides passed in). The repo's entries come first and
 * are never replaced.
 */
export function mergeDeskMcp(repo: Record<string, unknown>, mods: readonly DeskMod[], opts: { distro?: Record<string, unknown>; overrides?: McpOverrides; grants?: McpGrants; repoMuted?: (mod: string) => boolean; launchKey?: Buffer; platform?: string; relay?: boolean } = {}): PassthroughResult {
  const { servers, dropped } = repoServersOnly(repo, opts.distro);
  const distroNames = new Set(Object.keys(opts.distro ?? {}).filter((k) => servers[k] === opts.distro?.[k]));
  const shadowed: string[] = [];
  const added: PassthroughResult['added'] = [];
  const skipped: PassthroughResult['skipped'] = [];
  const relayed: RelaySpec[] = [];
  for (const m of [...mods].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const entries = m.manifest.provides?.mcp ?? [];
    if (!entries.length) continue;
    if (opts.repoMuted?.(m.name)) {
      skipped.push({ mod: m.name, why: 'repo-muted' });
      continue;
    }
    for (const e of entries) {
      const server = serverNameOf(m.name);
      if (distroNames.has(server)) {
        // H1: a distro entry never takes an installed mod's own name; the mod's server replaces it
        delete servers[server];
        distroNames.delete(server);
        shadowed.push(server);
      }
      if (Object.prototype.hasOwnProperty.call(servers, server)) {
        skipped.push({ mod: m.name, server, why: 'name-taken' });
        continue;
      }
      const { launch, overridden } = effectiveLaunch(e, opts.overrides?.[m.name], opts.platform);
      // fail closed: a relative command (e.g. `neurons`, `constellation-mcp`) never launches
      if (!isAbsoluteCommand(launch.command)) {
        skipped.push({ mod: m.name, server, why: 'needs-config' });
        continue;
      }
      const { grant, ungranted } = effectiveGrant(e, launch, m.tier, overridden ? opts.grants?.[m.name] : undefined);
      const extended = grant.writeRoots.length > 0 || grant.credentials.length > 0;
      const launchHash = launchHashOf(launch, opts.launchKey ?? PROCESS_KEY, grant);
      if (opts.relay) {
        // TD-2026-11-28-361 (founder call 1): every mod server goes through the SDK relay; env values never reach mcp.json
        servers[server] = { type: 'sdk', name: server };
        relayed.push({ mod: m.name, server, launch, launchHash, tier: m.tier ?? 'local', grant, ungranted, extended, egressHosts: modEgressHosts(m), ...(modLoopbackPorts(m).length ? { loopback: modLoopbackPorts(m) } : {}), ...(modLoopbackFiles(m).length ? { loopbackFiles: modLoopbackFiles(m) } : {}), ...(ungranted.length ? { approval: approvalOf(m.name, e, m.tier, ungranted) } : {}) });
      } else if (extended) {
        // Aegis condition 9 / addendum 14: no relay on this platform ⇒ a server with write roots or credentials is refused
        // (never the stdio path: inside the session sandbox it would either fail or need the session to hold its grant)
        skipped.push({ mod: m.name, server, why: 'sandbox-unavailable' });
        continue;
      } else {
        // the regular-mod marker (no relay here, e.g. win32): set after the launch env, which never keeps a GNOMON_* name;
        // it is added to the entry only, after launchHashOf, so it feeds no hash and re-raises no card
        const env = Object.fromEntries(Object.entries(launch.env).filter(([k]) => !/^GNOMON_/i.test(k)));
        servers[server] = { type: 'stdio', command: launch.command, args: launch.args, env: { ...env, GNOMON_MOD_NAME: m.name } };
      }
      added.push({ mod: m.name, server, launchHash, overridden });
    }
  }
  return { servers, dropped, shadowed, added, skipped, relayed };
}

/**
 * The repo's servers minus any using a reserved desk prefix (H1a; also the fail-closed result when the Desk is not
 * bound), plus the verified generated distro servers, which are kernel output and pass as is (a repo-authored name
 * never displaces one).
 */
export function repoServersOnly(repo: Record<string, unknown>, distro: Record<string, unknown> = {}): { servers: Record<string, unknown>; dropped: string[] } {
  const servers: Record<string, unknown> = {};
  const dropped: string[] = [];
  for (const [k, v] of Object.entries(repo)) {
    // Aegis review I5: a repo never owns an SDK server, whatever its key or name (only the kernel answers one)
    if (isReservedDeskName(k) || (v !== null && typeof v === 'object' && (v as { type?: unknown }).type === 'sdk')) dropped.push(k);
    else if (!Object.prototype.hasOwnProperty.call(distro, k)) servers[k] = v;
  }
  for (const [k, v] of Object.entries(distro)) servers[k] = v;
  return { servers, dropped };
}

/**
 * Aegis items-1-2 Q3 (P1): the launches a session must not be able to rewrite: every mod whose override is in force
 * (checkMcpOverride passes and the command is absolute). McpServers.sessionDenies write-denies each command and its
 * absolute-path args, as it does for `all` servers (a copied launch often points into a dev checkout).
 */
export function overrideLaunches(mods: readonly DeskMod[], overrides: McpOverrides, platform: string = process.platform): Array<{ id: string; command: string; args: string[] }> {
  const out: Array<{ id: string; command: string; args: string[] }> = [];
  for (const m of mods) {
    const e = m.manifest.provides?.mcp?.[0];
    if (!e || overrides[m.name] === undefined) continue;
    const { launch, overridden } = effectiveLaunch(e, overrides[m.name], platform);
    if (overridden && isAbsoluteCommand(launch.command)) out.push({ id: `mod:${m.name}`, command: launch.command, args: launch.args });
  }
  return out;
}

/* ── the human-only config request → card → store ────────────────────────── */

export interface McpConfigRequest {
  config: McpUserConfig;
  at: string;
}

function requestPath(home: string, mod: string): string {
  return path.join(modDir(home, mod), MCP_CONFIG_REQUEST);
}

/** Why a request with a secret-looking arg is refused (names no value). */
export const MCP_SECRET_ARG_REFUSAL = 'mcp config: an argument looks like a secret, and the card would print it; put it in an env name the mod declares';

/** The CLI half: write the request (the kernel raises the card). Validates against the installed manifest first. */
export function requestMcpConfig(home: string, mod: DeskMod, config: unknown, at = new Date(), platform: string = process.platform): McpConfigRequest {
  const entry = mod.manifest.provides?.mcp?.[0];
  if (!entry) throw new TypeError(`${mod.name} declares no mcp server`);
  const checked = checkMcpOverride(entry, config, platform);
  // Aegis items-1-2 Q5: the card prints args raw, so a secret-looking arg is refused on every request path (never at
  // launch: a stored override keeps launching)
  if (shownArgs(checked.args ?? []).some((a, i) => a !== checked.args![i])) throw new TypeError(MCP_SECRET_ARG_REFUSAL);
  const req: McpConfigRequest = { config: checked, at: at.toISOString() };
  const p = requestPath(home, mod.name);
  fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
  fs.writeFileSync(p, `${JSON.stringify(req)}\n`, { mode: 0o600 });
  return req;
}

export function readMcpConfigRequest(home: string, mod: string): McpConfigRequest | null {
  try {
    const p = requestPath(home, mod);
    const st = fs.lstatSync(p);
    if (!st.isFile() || st.size > 64 * 1024) return null;
    const v = JSON.parse(fs.readFileSync(p, 'utf8')) as McpConfigRequest;
    if (v === null || typeof v !== 'object' || v.config === null || typeof v.config !== 'object') return null;
    return v;
  } catch {
    return null;
  }
}

function dropRequest(home: string, mod: string): void {
  try {
    fs.rmSync(requestPath(home, mod), { force: true });
  } catch {
    /* gone */
  }
}

/** The card lines of an effective launch: command, args, env NAMES (never values), the launch hash. */
/** #mod-mcp-relay: where a mod server runs on this platform (darwin: the relay under mod-mcp; elsewhere the session). */
export const relayedOn = (platform: string): boolean => platform === 'darwin';

export function launchCardLines(mod: string, server: string, launch: McpLaunch, key: Buffer, grant?: GrantPlan, platform: string = process.platform): string[] {
  const args = launch.args.join(' '); // never truncated: checkMcpOverride refuses args over MCP_CARD_ARGS_MAX
  const g = grant && (grant.pins.length || grant.credentials.length) ? { writeRoots: grant.pins, credentials: grant.credentials } : undefined;
  return [
    `Set how mod ${mod} launches its MCP server ${server}`,
    `command ${launch.command}`,
    `args ${args || '(none)'}`,
    `env names ${Object.keys(launch.env).sort().join(', ') || '(none)'} (values not shown)`,
    ...(Object.keys(launch.env).length ? [relayedOn(platform) ? RUNS_IN_TEXT['mod-mcp'].values : "env values are written to this session's mcp.json and readable by the session"] : []),
    // #mod-mcp-relay (Aegis condition 7, addendum 11): every write root in full, the sign-in, Obsidian, the drive
    ...(grant?.lines ?? []),
    `launch ${launchHashOf(launch, key, g)}`,
    'requested by: a request file under the Gnomon home (unverified; a session sandbox cannot write there)',
    relayedOn(platform) ? RUNS_IN_TEXT['mod-mcp'].starts : 'every new session in every repo starts this command as you, under the session sandbox',
  ];
}

/** The kernel half: raise a root-class card per pending request; `allow` writes the store. */
export class McpConfigCards {
  readonly #o: { home: string; broker: Pick<ApprovalBroker, 'raise' | 'card'>; mods: () => readonly DeskMod[]; requestedBy: string; launchKey: Buffer; platform?: string; busy?: (mod: string) => boolean; userHome?: string; remotes?: (root: string) => string[]; tmpdir?: string; keychain?: boolean };
  readonly #raised = new Map<string, string>();
  #seen = new Map<string, string>();

  constructor(o: { home: string; broker: Pick<ApprovalBroker, 'raise' | 'card'>; mods: () => readonly DeskMod[]; requestedBy: string; launchKey: Buffer; platform?: string; busy?: (mod: string) => boolean; userHome?: string; remotes?: (root: string) => string[]; tmpdir?: string; keychain?: boolean }) {
    this.#o = o;
  }

  async scan(): Promise<void> {
    const { home, broker } = this.#o;
    for (const [mod, id] of [...this.#raised]) {
      const c = broker.card(id);
      if (!c || c.state !== 'pending') this.#raised.delete(mod);
    }
    const mods = new Map(this.#o.mods().map((m) => [m.name, m]));
    for (const name of modNames(home)) {
      if (this.#raised.has(name)) continue;
      // Aegis N8: a #mcp-setup card waiting for this mod holds the request file back (raised once that card is decided)
      if (this.#o.busy?.(name)) continue;
      const req = readMcpConfigRequest(home, name);
      if (!req) continue;
      const stamp = JSON.stringify(req);
      if (this.#seen.get(name) === stamp) continue;
      const mod = mods.get(name);
      const entry = mod?.manifest.provides?.mcp?.[0];
      let launch: McpLaunch;
      let grant: GrantPlan;
      try {
        if (!mod || !entry) throw new TypeError('not an installed server');
        const checked = checkMcpOverride(entry, req.config, this.#o.platform);
        if (shownArgs(checked.args ?? []).some((a, i) => a !== checked.args![i])) throw new TypeError(MCP_SECRET_ARG_REFUSAL); // a hand-written request file too
        launch = resolveMcpLaunch(entry, req.config);
        // #mod-mcp-relay (Aegis condition 2/3): a write root is place-checked and pinned HERE; a refused one drops the request
        grant = !relayedOn(this.#o.platform ?? process.platform) ? { pins: [], drives: [], credentials: [], lines: [] } : planGrant({ writeEnv: entry.config?.writeEnv ?? [], credentials: entry.config?.credentials ?? [], tier: mod.tier, env: launch.env, place: cardPlace(this.#o.userHome ?? process.env.HOME ?? '/', home, this.#o.tmpdir), ...(this.#o.keychain !== undefined ? { keychain: this.#o.keychain } : {}), ...(this.#o.remotes ? { remotes: this.#o.remotes } : {}) });
      } catch {
        dropRequest(home, name); // refused: nothing the request says reaches a card
        continue;
      }
      this.#seen.set(name, stamp);
      const cardId = mintId('card');
      const server = serverNameOf(name);
      const card = await broker
        .raise({
          kind: 'grant',
          cardId,
          requestedBy: this.#o.requestedBy,
          attended: true,
          detail: { action: 'mod.mcp.config', name, server, launchHash: launchHashOf(launch, this.#o.launchKey, { writeRoots: grant.pins, credentials: grant.credentials }), envNames: Object.keys(launch.env).sort(), requestedVia: 'request-file' },
          lines: launchCardLines(name, server, launch, this.#o.launchKey, grant, this.#o.platform),
          decisions: ['allow', 'deny'],
          effect: async (decision) => {
            dropRequest(home, name);
            if (decision === 'allow') writeMcpOverride(home, name, req.config, { writeRoots: grant.pins, credentials: grant.credentials });
          },
        })
        .catch(() => null);
      if (card) this.#raised.set(name, card.cardId);
    }
  }
}

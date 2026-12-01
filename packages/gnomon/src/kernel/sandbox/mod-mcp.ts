/**
 * @symbol #mod-mcp-sandbox
 *
 * The `mod-mcp` sandbox profile (T-2026-11-28-004; Aegis option (b) condition 4, addendum conditions 4, 5 and 14):
 * ONE builder for the profile a kernel-spawned MCP server runs under, for Claude sessions (a mod's server behind the
 * SDK relay, #mod-mcp-relay) and local sessions (#local-session's mcpPolicy).
 *
 * modMcpPolicyInput derives the server's SessionPolicyInput from the session's OWN input, so the session roots stay
 * readable and writable exactly as they are today:
 *   - homeReadable: the neutral cwd only (never the session dir), plus an extended server's own TMPDIR and its git
 *     snapshot dir;
 *   - the neutral cwd write-denied; the server's own launch paths stay write-denied (the session's extraDenyWrite);
 *   - Claude Code's own carve-backs (transcripts, session-env, its /private/tmp subtree, the test rig) are dropped:
 *     they are claude's, not the server's;
 *   - write roots (modWriteRoots) appended to writeAllow, each re-denied as a literal and given the full git deny set
 *     (policy.ts);
 *   - an EXTENDED server (write roots or credentials) gets its own TMPDIR (modTmpDir) and read + write denies on
 *     /private/tmp, /private/var/tmp, the session TMPDIR and the session cache (no repo the agent can shape there).
 * The kernel socket is denied through the extras' agentSockets, credential use through the session generator; the
 * git allowances of a credential grant are the darwin generator's (platform/darwin/mod-mcp-sbpl.ts).
 *
 * modMcpLaunchPlan: darwin = `sandbox-exec -p <mod-mcp SBPL> <command> <args…>`, under the same floor as the session
 * profile. Every other platform refuses `sandbox-unavailable` (Aegis condition 9 / addendum 14: never a fallback to the
 * stdio path for a server with write roots or credentials; a plain server on win32 keeps today's path, which is the
 * passthrough's decision, not this module's).
 *
 * modMcpEnv: the server env from an ALLOWLIST, never claude's env (probe item 5: claude passes its messaging token and
 * SSH_AUTH_SOCK down to stdio servers). The kernel itself sets GNOMON_MOD_NAME=<mod id>, the marker host.ts gives a
 * regular mod, so a relayed server can tell it is sandboxed (Constellation's sandboxedBy() then never spawns an opener
 * with a sign-in token in its argv). The manifest's launch env can never set or override a GNOMON_* name. GNOMON_HSID
 * is NOT passed: it is a session identifier, regular mods do not get it either, and a server needs only the marker.
 * PATH is FILTERED (serverPath, Aegis): an entry that is empty, relative, or whose realpath overlaps a session-writable
 * path either way round is dropped, and the realpath'd command's dir goes first; a session can then never plant an
 * `open` (or any name the server runs) earlier on the server's PATH. A filter, not a pin: /opt/homebrew/bin etc. stay.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { LifecycleRefusal } from '../lifecycle/refusal.js';
import { buildSessionPolicy, realpathLoose, WRITE_TEMP_PATHS, type PolicyPath, type SessionPolicy, type SessionPolicyInput } from '../manifest/policy.js';
import { darwinFloor } from './session.js';
import type { MacosProbe, SipProbe } from '../../platform/darwin/macos.js';
import { SbplError, type DarwinSessionExtras } from '../../platform/darwin/session-sbpl.js';
import { modMcpProfileSbpl, MOD_MCP_PROFILE_VERSION, type ModMcpCredentialAllow, type ModMcpNetwork } from '../../platform/darwin/mod-mcp-sbpl.js';

export { MOD_MCP_PROFILE_VERSION };
export type { ModMcpNetwork };

export interface ModMcpPolicyOptions {
  /** the realpath of the per-session neutral cwd `<home>/sessions/<hsid>-mcp` (empty, kernel-made, 0500) */
  neutralCwd: string;
  /** pinned write-root realpaths (re-checked by the caller right before this) */
  writeRoots?: readonly string[];
  /** an extended server's own TMPDIR `<home>/sessions/<hsid>-mt<n>` */
  tmpDir?: string;
  /** an extended server's git snapshot dir `<home>/sessions/<hsid>-mg<n>` (read only) */
  snapshotDir?: string;
  /** extended (write roots or credentials): the shared temp dirs, the session TMPDIR and the session cache are denied */
  extended?: boolean;
}

/**
 * Aegis review I1: what an extended server can neither read nor write: EVERY path the session may write that is not a
 * session root, derived from the session's own policy (writeAllow + the allowWrite carve-backs: the shared temp dirs,
 * the session TMPDIR and cache, ~/.claude/projects, session-env/<uuid>, claude's /private/tmp subtree, and any
 * carve-back added later), so no repo the agent can shape outside the roots is visible to the server. The roots stay
 * readable (ingest reads them); their nested git internals are write-denied to the session (policy.ts nested-git).
 */
export function extendedDenies(base: SessionPolicyInput): PolicyPath[] {
  const sp = buildSessionPolicy(base);
  const seen = new Map<string, PolicyPath>();
  const add = (p: PolicyPath): void => void seen.set(`${p.match}\u0000${p.path}`, { path: p.path, match: p.match, class: p.class });
  for (const t of WRITE_TEMP_PATHS) add({ path: realpathLoose(t), match: 'subpath', class: 'temp' });
  for (const p of [...(sp.writeAllow ?? []), ...(sp.allowWrite ?? [])]) if (p.class !== 'root') add(p);
  return [...seen.values()];
}

export function modMcpPolicyInput(base: SessionPolicyInput, o: ModMcpPolicyOptions): SessionPolicyInput {
  // claude's own carve-backs are never the server's
  const { claudeTranscripts: _t, claudeTranscriptScope: _s, claudeSessionEnv: _e, claudeTasks: _k, claudeTmp: _c, testWriteAllow: _w, homeReadable: _h, mcpStateDir: _m, modWriteRoots: _r, modTmpDir: _d, ...rest } = base;
  const temp = o.extended ? extendedDenies(base) : [];
  return {
    ...rest,
    homeReadable: [{ path: o.neutralCwd, match: 'subpath' }, ...(o.extended && o.tmpDir ? [{ path: o.tmpDir, match: 'subpath' as const }] : []), ...(o.extended && o.snapshotDir ? [{ path: o.snapshotDir, match: 'subpath' as const }] : [])],
    extraDenyWrite: [...(base.extraDenyWrite ?? []), { path: o.neutralCwd, match: 'subpath', class: 'binary' }, ...temp],
    ...(temp.length ? { extraDenyRead: [...(base.extraDenyRead ?? []), ...temp] } : {}),
    ...(o.writeRoots?.length ? { modWriteRoots: [...o.writeRoots] } : {}),
    ...(o.extended && o.tmpDir ? { modTmpDir: o.tmpDir } : {}),
  };
}

/** The server's own policy (throws when its TMPDIR carve-back is withheld: an extended server never runs without it). */
export function buildModMcpPolicy(base: SessionPolicyInput, o: ModMcpPolicyOptions): SessionPolicy {
  const p = buildSessionPolicy(modMcpPolicyInput(base, o));
  if (p.modTmpRefused) throw new LifecycleRefusal('sandbox-unavailable', `the mod-mcp temp dir was withheld: ${p.modTmpRefused}`, { profile: 'mod-mcp' });
  return p;
}

export interface ModMcpLaunchInput {
  policy: SessionPolicy;
  extras: DarwinSessionExtras;
  command: string;
  args: readonly string[];
  credentials?: ModMcpCredentialAllow;
  /** Aegis 824 M1: no network, or only the server's own mod EgressProxy port (required: there is no open variant) */
  network: ModMcpNetwork;
}

export interface ModMcpLaunchPlan {
  command: string;
  args: string[];
  profile: string;
  profileHash: string;
}

const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

function darwinModMcp(i: ModMcpLaunchInput, probe?: MacosProbe, sip?: SipProbe): ModMcpLaunchPlan {
  const floor = darwinFloor(probe, sip);
  if (!floor.ok) throw new LifecycleRefusal('sandbox-unavailable', `the mod-mcp profile needs the session profile's floor (${floor.floor}: have ${String(floor.have)}, need ${String(floor.need)})`, { profile: 'mod-mcp', floor: floor.floor });
  if (!existsSync(SANDBOX_EXEC)) throw new LifecycleRefusal('sandbox-unavailable', `${SANDBOX_EXEC} is missing`, { profile: 'mod-mcp' });
  let profile: string;
  try {
    profile = modMcpProfileSbpl(i.policy, i.extras, i.credentials, i.network);
  } catch (err) {
    if (err instanceof SbplError) throw new LifecycleRefusal('sandbox-unavailable', err.message, { profile: 'mod-mcp' });
    throw err;
  }
  return { command: SANDBOX_EXEC, args: ['-p', profile, i.command, ...i.args], profile, profileHash: `sha256:${createHash('sha256').update(profile).digest('hex')}` };
}

/** Platform registry (G-WIN-05): darwin only; win32 refuses until a win32 mod-mcp backend exists (Aegis condition 9). */
export const MOD_MCP_SANDBOX_BACKENDS: Readonly<Partial<Record<string, (i: ModMcpLaunchInput, probe?: MacosProbe, sip?: SipProbe) => ModMcpLaunchPlan>>> = Object.freeze({ darwin: darwinModMcp });

export function modMcpLaunchPlan(i: ModMcpLaunchInput, platform: string = process.platform, probe?: MacosProbe, sip?: SipProbe): ModMcpLaunchPlan {
  const backend = MOD_MCP_SANDBOX_BACKENDS[platform];
  if (!backend) throw new LifecycleRefusal('sandbox-unavailable', `no mod-mcp sandbox profile on ${platform}`, { platform, profile: 'mod-mcp' });
  return backend(i, probe, sip);
}

/** Session env names a mod server may inherit (an ALLOWLIST; everything else, claude's handles included, is dropped). */
export const MOD_MCP_ENV_ALLOW = Object.freeze(['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'LC_MESSAGES', 'TZ', 'USER', 'LOGNAME', 'SHELL', 'TERM']);

/** The git config every extended server runs with (GIT_CONFIG_COUNT pairs win over the repo's config). */
export const MOD_MCP_GIT_CONFIG: ReadonlyArray<readonly [string, string]> = Object.freeze([
  ['core.hooksPath', '/dev/null'],
  ['core.fsmonitor', 'false'],
  ['safe.bareRepository', 'explicit'],
  ['protocol.ext.allow', 'never'],
] as const);

export interface ModMcpEnvInput {
  /** the session env the kernel built for claude (never claude's own, which adds its handles) */
  sessionEnv: Readonly<Record<string, string | undefined>>;
  userHome: string;
  /** the mod id: the kernel sets GNOMON_MOD_NAME to it (never the manifest, never the person) */
  modName: string;
  /** the server's command (its realpath'd dir leads PATH) */
  command: string;
  /** the paths the session may write (sessionWritable(sessionPolicy)); PATH entries overlapping one are dropped */
  sessionWritable: readonly string[];
  /** the override's env values (validated; write-root values included) */
  launchEnv: Readonly<Record<string, string>>;
  /** claude's launch cwd: the worktree if there is one, else the session cwd */
  projectDir: string;
  extended: boolean;
  tmpDir?: string;
  /** a credential grant: the snapshot gitconfig and the agent socket the server may use */
  git?: { globalConfig: string; sshAuthSock?: string };
  /** Aegis 824 M1: the server's own mod EgressProxy port (granted egress); the proxy env names it, after the launch env */
  egressProxyPort?: number;
}

/**
 * Founder TD (credential hosts): the ssh option that sends a credential-granted server's ssh through its own mod
 * EgressProxy (HTTP CONNECT; macOS /usr/bin/nc supports `-X connect -x`). Appended to the snapshot's core.sshCommand.
 */
export function sshProxyOption(port: number): string {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error(`egress proxy port not a port: ${String(port)}`);
  return `-o 'ProxyCommand=/usr/bin/nc -X connect -x 127.0.0.1:${port} %h %p'`;
}

/** The proxy env names a server with granted egress gets (and a server without never inherits). */
export const MOD_MCP_PROXY_ENV = Object.freeze(['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy', 'NO_PROXY', 'no_proxy']);

const overlaps = (a: string, b: string): boolean => a === b || a.startsWith(b.endsWith('/') ? b : `${b}/`) || b.startsWith(a.endsWith('/') ? a : `${a}/`);

/** The server's PATH: the session PATH less empty, relative and session-writable entries (realpath'd), command dir first. */
export function serverPath(sessionPath: string | undefined, command: string, sessionWritable: readonly string[]): string {
  // the shared temp dirs by their host names too (/tmp, /var/tmp: /private/… on darwin, themselves on Linux)
  const writable = [...sessionWritable, ...WRITE_TEMP_PATHS, '/tmp', '/var/tmp'].map((w) => realpathLoose(w));
  const keep = (dir: string): string | null => {
    if (!dir || !path.isAbsolute(dir)) return null;
    const real = realpathLoose(dir);
    return writable.some((w) => overlaps(real, w)) ? null : real;
  };
  const out: string[] = [];
  const add = (d: string | null): void => {
    if (d && !out.includes(d)) out.push(d);
  };
  if (path.isAbsolute(command)) add(keep(path.dirname(realpathLoose(command))));
  for (const d of (sessionPath ?? '').split(':')) add(keep(d));
  return out.join(':');
}

export function modMcpEnv(i: ModMcpEnvInput): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of MOD_MCP_ENV_ALLOW) {
    const v = i.sessionEnv[k];
    if (typeof v === 'string') out[k] = v;
  }
  out.HOME = i.userHome;
  if (i.extended && i.tmpDir) out.TMPDIR = i.tmpDir;
  else if (typeof i.sessionEnv.TMPDIR === 'string') out.TMPDIR = i.sessionEnv.TMPDIR;
  for (const [k, v] of Object.entries(i.launchEnv)) if (!/^GNOMON_/i.test(k) && !MOD_MCP_PROXY_ENV.includes(k)) out[k] = v;
  if (i.egressProxyPort !== undefined) {
    const u = `http://127.0.0.1:${i.egressProxyPort}`;
    for (const k of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']) out[k] = u;
    out.NO_PROXY = '';
    out.no_proxy = '';
  }
  out.GNOMON_MOD_NAME = i.modName; // after the launch env, so nothing from the manifest can stand in its place
  out.PATH = serverPath(i.sessionEnv.PATH, i.command, i.sessionWritable); // after the launch env too: always the filtered form
  out.CLAUDE_PROJECT_DIR = i.projectDir;
  if (i.extended) {
    out.GIT_TERMINAL_PROMPT = '0';
    out.GIT_CONFIG_COUNT = String(MOD_MCP_GIT_CONFIG.length);
    MOD_MCP_GIT_CONFIG.forEach(([k, v], n) => {
      out[`GIT_CONFIG_KEY_${n}`] = k;
      out[`GIT_CONFIG_VALUE_${n}`] = v;
    });
  }
  if (i.git) {
    out.GIT_CONFIG_NOSYSTEM = '1';
    out.GIT_CONFIG_GLOBAL = i.git.globalConfig;
    if (i.git.sshAuthSock) out.SSH_AUTH_SOCK = i.git.sshAuthSock;
  }
  return out;
}

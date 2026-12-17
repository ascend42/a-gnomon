/**
 * @symbol #mod-mcp-sandbox
 *
 * The darwin backend of the `mod-mcp` profile (T-2026-11-28-004, Aegis option (b), conditions 4 and addendum 2/5):
 * the profile a mod's MCP server runs under when the kernel spawns it OUTSIDE the session's process tree and the
 * session reaches it through the SDK relay (#mod-mcp-relay).
 *
 * It is the SESSION generator (session-sbpl.ts sessionProfileSbpl) run over the server's own derived SessionPolicy
 * (kernel/sandbox/mod-mcp.ts modMcpPolicyInput), never mod-sbpl.ts: the session profile is `(allow default)` and denies
 * no securityd / SecurityServer mach lookup, which keychain access needs (probe item 6). Only two things differ:
 *   - the header line names `mod-mcp` and its own version (MOD_MCP_PROFILE_VERSION), so a session's bytes never change;
 *   - for a first-party server granted `credentials: ['git']`, the EXACT allowances of the addendum, rendered after the
 *     credential-use denies (last match wins): `network-outbound (remote unix-socket (path-literal S))` for the realpath
 *     of the daemon's SSH_AUTH_SOCK and any IdentityAgent of the copied ssh config that has one of the agent socket
 *     forms credentialUseDenySbpl lists; `process-exec` + `file-read*` of exactly the realpath of the
 *     git-credential-osxkeychain the snapshot names. No other socket, no `~/.ssh` read, no mach allow.
 * The helper (M5) denies stay last.
 *
 * Aegis 824 M1 (Q2 a/b): the relayed server's NETWORK is its own, never the session's open egress (profile v2):
 *   - `none` (no egress grant): `(deny network-outbound)`, every IP bind denied, and the fetch couriers the guarded
 *     session profile denies (FETCH_COURIER_MACH_SERVICES: nsurlsessiond, trustd, ocspd); the URL-open couriers stay
 *     open (a mod server may start its own app, e.g. Constellation's autostart; residual, spec §6.6); the kernel socket stays denied (agentSockets) and only the
 *     credential agent sockets above are re-allowed after it (last match wins);
 *   - `proxy` (granted egress hosts): the same, plus `(allow network-outbound (remote ip "localhost:<port>"))` for the
 *     server's own mod EgressProxy (kernel/modhost/egress-proxy.ts), which tunnels CONNECT :443 to granted hosts only.
 * Callers must name the network; there is no open variant.
 * Founder TD (credential hosts, loopback): the `proxy` form also serves a credential-granted server with no egress grant
 * (its EgressProxy admits only the write roots' remote host:port pairs; ssh rides it as a ProxyCommand, so the profile
 * still allows only the proxy port). `loopback` (either form) adds `(allow network-outbound (remote ip
 * "localhost:<port>"))` per port the manifest declares (requires.loopback; 1024..49151, never the ephemeral range the
 * kernel's own proxies listen in); profile v3. `loopbackFile` (v4) adds the same allow for a port the kernel read at
 * spawn from a declared loopback file (Constellation's connection.json; 1024..65535, never the server's own proxy port).
 */
import * as path from 'node:path';
import { realpathLoose, type SessionPolicy } from '../../kernel/manifest/policy.js';
import { FETCH_COURIER_MACH_SERVICES, helperDenySbpl, messagingSocketDenySbpl, SbplError, sessionProfileSbpl, SESSION_PROFILE_VERSION, type DarwinSessionExtras } from './session-sbpl.js';

export const MOD_MCP_PROFILE_VERSION = 4; // 4: founder TD — a loopback file's port (requires.loopback {fromFile, key}, read at spawn, 1024..65535); 3: founder TD — declared loopback ports (requires.loopback); 2: Aegis 824 M1 — no network without an egress grant; granted egress only through the server's mod EgressProxy port; 1: T-2026-11-28-004 first cut (session rules for the server's own policy + git credential allowances)

/** The git-credential allowances of one server (only ever for a first-party mod that declares credentials: ['git']). */
export interface ModMcpCredentialAllow {
  /** realpaths of the agent sockets the server may connect to (allowedAgentSocket already checked each) */
  agentSockets: readonly string[];
  /** realpath of the snapshot's git-credential-osxkeychain, or null (ssh only) */
  keychainHelper: string | null;
}

const q = (p: string): string => {
  if (/["\\\n\r]/.test(p)) throw new SbplError(`path not expressible in SBPL: ${JSON.stringify(p)}`);
  return `"${p}"`;
};

/**
 * Aegis addendum (2): an agent socket the server may use — the daemon's SSH_AUTH_SOCK, or an IdentityAgent that has
 * one of the known agent forms (launchd's per-user Listeners socket, the 1Password `agent.sock`, Secretive's
 * `socket.ssh`). Anything else (a socket in a root, in /private/tmp under another name, a relative path) is refused.
 */
export function allowedAgentSocket(p: string, home: string, daemonSock: string | undefined): boolean {
  if (!path.isAbsolute(p) || /["\\\n\r]/.test(p)) return false;
  const real = realpathLoose(p);
  if (daemonSock && path.isAbsolute(daemonSock) && real === realpathLoose(daemonSock)) return true;
  const h = realpathLoose(home);
  if (/^\/private\/tmp\/com\.apple\.launchd\.[^/]+\/Listeners$/.test(real)) return true;
  if (real === path.join(h, '.1password', 'agent.sock')) return true;
  if (real.startsWith(`${path.join(h, 'Library', 'Group Containers')}/`) && /^[^/]+\/(t\/)?agent\.sock$/.test(real.slice(path.join(h, 'Library', 'Group Containers').length + 1))) return true;
  if (real === path.join(h, 'Library', 'Containers', 'com.maxgoedjen.Secretive.SecretAgent', 'Data', 'socket.ssh')) return true;
  return false;
}

/** The credential allow lines (empty without a grant). Exported for the golden and attack tests. */
export function credentialAllowSbpl(c: ModMcpCredentialAllow | undefined): string[] {
  if (!c) return [];
  const out: string[] = [];
  const socks = [...new Set(c.agentSockets.map(realpathLoose))].sort();
  if (socks.length) out.push(`(allow network-outbound ${socks.map((s) => `(remote unix-socket (path-literal ${q(s)}))`).join(' ')})`);
  if (c.keychainHelper) {
    const h = realpathLoose(c.keychainHelper);
    if (path.basename(h) !== 'git-credential-osxkeychain') throw new SbplError('the keychain helper is not git-credential-osxkeychain');
    out.push(`(allow process-exec (literal ${q(h)}))`, `(allow file-read* (literal ${q(h)}))`);
  }
  return out;
}

/** Aegis 824 M1: a relayed server's network — none, or only its own mod EgressProxy port on loopback; plus any declared loopback ports. */
export type ModMcpNetwork =
  | { kind: 'none'; loopback?: readonly number[]; loopbackFile?: readonly number[] }
  | { kind: 'proxy'; port: number; loopback?: readonly number[]; loopbackFile?: readonly number[] };

/** Declared loopback ports: registered or user range only (the ephemeral range 49152..65535 is the kernel proxies'). */
export const LOOPBACK_PORT_MIN = 1024;
export const LOOPBACK_PORT_MAX = 49151;
/**
 * Founder TD: a port the kernel READ from a declared loopback file at spawn (Constellation's connection.json; the app
 * listens on a random port, so the ephemeral range is allowed): 1024..65535, never the server's own proxy port.
 */
export const LOOPBACK_FILE_PORT_MIN = 1024;
export const LOOPBACK_FILE_PORT_MAX = 65535;

/** The network lines (rendered after the session's own network lines and before the credential allows). */
export function modMcpNetworkSbpl(n: ModMcpNetwork): string[] {
  const out = ['(deny network-outbound)', '(deny network-bind (local ip "*:*"))', `(deny mach-lookup ${FETCH_COURIER_MACH_SERVICES.map((s) => `(global-name ${q(s)})`).join(' ')})`];
  if (n.kind === 'proxy') {
    if (!Number.isInteger(n.port) || n.port <= 0 || n.port > 65535) throw new SbplError(`egress proxy port not a port: ${String(n.port)}`);
    out.push(`(allow network-outbound (remote ip "localhost:${n.port}"))`);
  } else if (n.kind !== 'none') throw new SbplError('unknown mod-mcp network');
  for (const p of [...new Set(n.loopback ?? [])].sort((a, b) => a - b)) {
    if (!Number.isInteger(p) || p < LOOPBACK_PORT_MIN || p > LOOPBACK_PORT_MAX) throw new SbplError(`loopback port not allowed: ${String(p)}`);
    if (n.kind === 'proxy' && p === n.port) continue;
    out.push(`(allow network-outbound (remote ip "localhost:${p}"))`);
  }
  for (const p of [...new Set(n.loopbackFile ?? [])].sort((a, b) => a - b)) {
    if (!Number.isInteger(p) || p < LOOPBACK_FILE_PORT_MIN || p > LOOPBACK_FILE_PORT_MAX) throw new SbplError(`loopback file port not allowed: ${String(p)}`);
    if ((n.kind === 'proxy' && p === n.port) || (n.loopback ?? []).includes(p)) continue;
    out.push(`(allow network-outbound (remote ip "localhost:${p}"))`);
  }
  return out;
}

export function modMcpProfileSbpl(policy: SessionPolicy, x: DarwinSessionExtras, creds: ModMcpCredentialAllow | undefined, net: ModMcpNetwork): string {
  const base = sessionProfileSbpl(policy, x).split('\n');
  const header = `;; gnomon session profile v${SESSION_PROFILE_VERSION} `;
  if (!base[0]!.startsWith(header)) throw new SbplError('the session profile header moved');
  base[0] = `;; gnomon mod-mcp profile v${MOD_MCP_PROFILE_VERSION} (T-2026-11-28-004) — the session profile v${SESSION_PROFILE_VERSION} rules over the server's own ${policy.schemaVersion}, every path realpath'd`;
  // the #messaging-closure cc-socks denies and the M5 helper denies are the last lines before the trailing newline:
  // the allowances go right before them (so no agent-socket allow re-opens a cc-socks path)
  const helper = [...messagingSocketDenySbpl(), ...helperDenySbpl()];
  const at = base.length - 1 - helper.length;
  if (base.slice(at, at + helper.length).join('\n') !== helper.join('\n')) throw new SbplError('the session profile tail moved');
  base.splice(at, 0, ...modMcpNetworkSbpl(net), ...credentialAllowSbpl(creds));
  return base.join('\n');
}

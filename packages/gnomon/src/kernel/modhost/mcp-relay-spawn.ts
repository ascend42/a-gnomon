/**
 * @symbol #mod-mcp-relay
 *
 * One relayed mod server's spawn (T-2026-11-28-004): everything checked right before `spawn`, in this order, each
 * refusal readable and NEVER a fallback to the stdio path:
 *   0. a server that NEEDS APPROVAL (a declared writeEnv its launch sets, no pin: `spec.ungranted`) is refused
 *      (RelayRefused cause 'needs-approval', reapprove: the one-press approval card; T-2026-11-29-008);
 *   1. every write-root pin holds (verifyWriteRootPin against the session's own write denies; a mismatch re-raises
 *      the mod's setup card: RelayRefused reapprove);
 *   2. an EXTENDED server (write roots or credentials) passes launchCheck (its CLAUDE_PROJECT_DIR and writeEnv values
 *      exempt), and the package root of its command and entry overlaps no session-writable path in either direction;
 *   3. credentials (first-party, declared, granted): the kernel's mod snapshot (capturePushConfig mod) is captured into a
 *      per-server read-only dir; refused (the server runs WITHOUT them, reported) when a snapshot program or origin is
 *      session-writable or a write root's remote URL carries a secret; the agent sockets are the daemon's SSH_AUTH_SOCK
 *      and the copied ssh config's IdentityAgent entries of a known agent form; the keychain helper is the snapshot's
 *      git-credential-osxkeychain;
 *   4. the neutral cwd `<home>/sessions/<hsid>-mcp` (empty, kernel-made, 0500; shared by the session's servers), an
 *      extended server's own TMPDIR `<hsid>-mt<n>`;
 *   5. the `mod-mcp` policy and SBPL (#mod-mcp-sandbox), the allowlisted env, its own process group;
 *   6. Aegis 824 M1, the server's network: with no egress hosts it runs with NO network (`network: none`); with granted
 *      hosts the kernel starts the server's own mod EgressProxy (CONNECT :443 to those hosts only; refusals are
 *      `mod.effect.refused` through ctx.emit), the profile allows only that loopback port and the env names it as
 *      HTTPS_PROXY. The proxy closes when the server exits (or the spawn fails).
 *      Founder TD (credential hosts): a granted git credential (step 3 passed) adds its write roots' remote targets as
 *      exact `host:port` pairs (credentialPairsOf: ssh 22 or the URL's port, https 443, the copied ssh config's
 *      HostName / Port applied), admitted by the same proxy with no egress grant. ssh rides it: the snapshot's
 *      core.sshCommand gains `-o ProxyCommand=nc -X connect -x 127.0.0.1:<port> %h %p` (sshProxyOption). No other host.
 *      The manifest's declared loopback ports (requires.loopback, RelaySpec.loopback) are allowed as
 *      `localhost:<port>` in the profile (Constellation's app); never a port in the ephemeral range.
 *      Founder TD (Constellation's random port): a `{fromFile, key}` entry (RelaySpec.loopbackFiles) is read now, at
 *      each spawn, from its fixed path under the app-data dir (loopback-file.ts: no symlink, the uid's, a regular file,
 *      size cap, port 1024..65535); its port goes on ModMcpNetwork.loopbackFile. A file that fails any check gives no
 *      allow and a refusal line (RelaySpawned.loopbackRefused, reported as `mcp.relay.refused{what:'loopback'}`).
 */
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { folderWordOf, needsApprovalWhy, type RelaySpec } from '../desk/mcp-passthrough.js';
import { remoteUserinfo, verifyWriteRootPin, type PlaceInput } from '../desk/mcp-write-roots.js';
import { capturePushConfig, snapshotWritableBy, type PushConfigSnapshot } from '../git/verb-exec.js';
import { execFileSync } from 'node:child_process';
import { checkEgressHost } from '../manifest/egress.js';
import { launchCheck } from '../local/mcp-client.js';
import { buildSessionPolicy, realpathLoose, type SessionPolicy, type SessionPolicyInput } from '../manifest/policy.js';
import { buildModMcpPolicy, modMcpEnv, modMcpLaunchPlan, sshProxyOption } from '../sandbox/mod-mcp.js';
import { allowedAgentSocket, type ModMcpCredentialAllow } from '../../platform/darwin/mod-mcp-sbpl.js';
import type { DarwinSessionExtras } from '../../platform/darwin/session-sbpl.js';
import type { MacosProbe, SipProbe } from '../../platform/darwin/macos.js';
import { RelayRefused } from './mcp-relay.js';
import { EgressProxy } from './egress-proxy.js';
import { noEvents, type ManifestEventSink } from '../manifest/refusal.js';
import type { ModMcpNetwork } from '../sandbox/mod-mcp.js';
import { appDataDirOf, loopbackFilePortsOf } from './loopback-file.js';

export interface RelaySpawnContext {
  /** the Gnomon home */
  home: string;
  hsid: string;
  /** the short form used in `<home>/sessions/<x>-mcp` */
  hsidShort: string;
  userHome: string;
  /** the session's OWN policy input and extras (the server's profile is derived from them) */
  policyInput: SessionPolicyInput;
  extras: DarwinSessionExtras;
  /** the env the kernel built for claude (allowlisted again here) */
  sessionEnv: Readonly<Record<string, string | undefined>>;
  /** claude's launch cwd: the worktree if there is one, else the session cwd */
  projectDir: string;
  roots: readonly string[];
  platform?: string;
  macosMajor?: MacosProbe;
  sip?: SipProbe;
  /** the kernel socket: denied to the server (agentSockets) */
  kernelSock?: string;
  /** the daemon's SSH_AUTH_SOCK */
  sshAuthSock?: string;
  git?: string;
  /** every LIVE session's roots (this one's included): the server's PATH drops entries inside any of them */
  liveRoots?: readonly string[];
  /** the index of this server in the session (its temp dir name) */
  index: number;
  /** Aegis 824 M1: the sink for the server's EgressProxy refusals (`mod.effect.refused`) */
  emit?: ManifestEventSink;
  /** test seams */
  place?: Partial<PlaceInput>;
  /** test seam: the EgressProxy's dialer (a local server stands in for the internet) */
  egressDial?: ConstructorParameters<typeof EgressProxy>[0]['dial'];
  capture?: (dir: string) => Promise<PushConfigSnapshot>;
  spawn?: typeof nodeSpawn;
  remotes?: (root: string) => string[];
  /** test seam: a write root's remote URLs (default remoteUrlsOf through the snapshot config) */
  remoteUrls?: (root: string) => string[];
  /** test seam: the app-data dir loopback files are read under (default appDataDirOf(userHome)) */
  appDataDir?: string;
  /** test seam: the uid a loopback file must belong to (default the daemon's) */
  uid?: number;
}

export interface RelaySpawned {
  child: ChildProcess;
  profileHash: string;
  policy: SessionPolicy;
  /** what the spawn dropped and why (credentials refused), names only */
  notes: string[];
  /** dirs to remove at session end */
  dirs: string[];
  /** Aegis 824 M1: the server's network (none, or its own EgressProxy port) */
  network: ModMcpNetwork;
  /** founder TD: the credential host:port pairs its EgressProxy admits (empty without a credential grant) */
  credentialPairs: Array<{ host: string; port: number }>;
  /** founder TD: one line per loopback file that gave no port (its card word and why); empty when all were read */
  loopbackRefused: string[];
}

const within = (p: string, root: string): boolean => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

/** The nearest dir holding a package.json at or above `p` (its realpath), or null. */
export function packageRootOf(p: string): string | null {
  let cur: string;
  try {
    cur = fs.realpathSync.native(p);
  } catch {
    return null;
  }
  try {
    if (!fs.statSync(cur).isDirectory()) cur = path.dirname(cur);
  } catch {
    return null;
  }
  for (;;) {
    if (fs.existsSync(path.join(cur, 'package.json'))) return cur;
    const up = path.dirname(cur);
    if (up === cur) return null;
    cur = up;
  }
}

/** The paths a session may write (its policy's write allows), realpath'd. */
export function sessionWritable(p: SessionPolicy): string[] {
  return [...(p.writeAllow ?? []), ...(p.allowWrite ?? [])].map((x) => x.path);
}

/** Every live session's roots (its cwd and worktree), deduped: a relayed server's PATH drops entries inside any of them. */
export function liveSessionRoots(sessions: Iterable<{ cwd: string; worktree?: string }>, own: readonly string[] = []): string[] {
  const out = new Set<string>(own);
  for (const s of sessions) {
    out.add(s.cwd);
    if (s.worktree) out.add(s.worktree);
  }
  return [...out];
}

/** Make `<dir>` fresh (non-recursive mkdir; an existing entry that is not an empty owned real dir refuses). */
function freshDir(dir: string, mode: number): void {
  fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 });
  try {
    fs.mkdirSync(dir, { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    const st = fs.lstatSync(dir);
    if (st.isSymbolicLink() || !st.isDirectory() || st.uid !== process.getuid?.() || fs.readdirSync(dir).length) throw new RelayRefused(`${path.basename(dir)} exists and is not an empty directory of the kernel user`);
  }
  if (mode !== 0o700) fs.chmodSync(dir, mode);
}

/** The IdentityAgent values of an ssh config copy (`~` expanded; quoted values unquoted). */
export function identityAgentsOf(sshConfig: string, userHome: string): string[] {
  const out: string[] = [];
  for (const raw of sshConfig.split('\n')) {
    const m = /^\s*IdentityAgent\s*=?\s*("?)([^"]+)\1\s*$/i.exec(raw);
    if (!m) continue;
    const v = m[2]!.trim();
    if (v === 'none' || v === 'SSH_AUTH_SOCK') continue;
    out.push(v.startsWith('~/') ? path.join(userHome, v.slice(2)) : v);
  }
  return out;
}

/** One remote's network target: ssh (`ssh://`, `git+ssh://`, scp-like `[user@]host:path`) or https. Anything else is null. */
export function remoteTarget(url: string): { host: string; port: number | null; ssh: boolean } | null {
  const u = url.trim();
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(u)?.[1]?.toLowerCase();
  if (scheme) {
    const ssh = scheme === 'ssh' || scheme === 'git+ssh' || scheme === 'ssh+git';
    if (!ssh && scheme !== 'https') return null;
    try {
      const p = new URL(ssh ? `ssh://${u.slice(scheme.length + 3)}` : u);
      const host = p.hostname.replace(/^\[|\]$/g, '').toLowerCase();
      if (!host) return null;
      return { host, port: p.port ? Number(p.port) : ssh ? null : 443, ssh };
    } catch {
      return null;
    }
  }
  // scp-like: no slash before the first colon (git's rule), host not empty
  const m = /^(?:[^@/:]+@)?(\[[^\]]+\]|[^:/]+):/.exec(u);
  if (!m) return null;
  return { host: m[1]!.replace(/^\[|\]$/g, '').toLowerCase(), port: null, ssh: true };
}

/** ssh's pattern match (`*`, `?`, comma / space lists, `!` negation) for a Host line. */
function sshHostMatches(patterns: readonly string[], host: string): boolean {
  let hit = false;
  for (const raw of patterns) {
    const neg = raw.startsWith('!');
    const pat = (neg ? raw.slice(1) : raw).toLowerCase();
    const re = new RegExp(`^${pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`);
    if (re.test(host)) {
      if (neg) return false;
      hit = true;
    }
  }
  return hit;
}

/** HostName / Port for `host` in an ssh config copy (first value wins, in file order; Match blocks are skipped). */
export function sshResolve(sshConfig: string, host: string): { host: string; port: number | null } {
  let active = true;
  let hostName: string | null = null;
  let port: number | null = null;
  for (const raw of sshConfig.split('\n')) {
    const m = /^\s*([A-Za-z]+)\s*(?:=\s*|\s+)(.*?)\s*$/.exec(raw);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const val = m[2]!.replace(/^"(.*)"$/, '$1');
    if (key === 'host') active = sshHostMatches(val.split(/[\s,]+/).filter(Boolean), host);
    else if (key === 'match') active = false;
    else if (active && key === 'hostname' && hostName === null) hostName = val.replace(/%h/g, host).toLowerCase();
    else if (active && key === 'port' && port === null && /^\d+$/.test(val)) port = Number(val);
  }
  return { host: hostName ?? host, port };
}

/**
 * Founder TD (credential hosts): the exact host:port pairs a credential-granted server may reach, from its write roots'
 * remote URLs (an ssh URL's own port wins over the ssh config's, as git passes -p). A name that fails the egress name
 * check (an IP literal, a single label, a private name) is dropped: fail closed.
 */
export function credentialPairsOf(urls: readonly string[], sshConfig: string): Array<{ host: string; port: number }> {
  const out = new Map<string, { host: string; port: number }>();
  for (const url of urls) {
    const t = remoteTarget(url);
    if (!t) continue;
    const r = t.ssh ? sshResolve(sshConfig, t.host) : { host: t.host, port: null };
    const port = t.port ?? r.port ?? (t.ssh ? 22 : 443);
    const v = checkEgressHost(r.host);
    if (!v.ok || !Number.isInteger(port) || port <= 0 || port > 65535) continue;
    out.set(`${v.host}:${port}`, { host: v.host, port });
  }
  return [...out.values()].sort((a, b) => (a.host === b.host ? a.port - b.port : a.host < b.host ? -1 : 1));
}

/** A write root's remote URLs (url, pushurl and the insteadOf bases), read under the snapshot config; [] when none or unreadable. */
export function remoteUrlsOf(root: string, git: string, env: Readonly<Record<string, string>> = {}): string[] {
  let out = '';
  try {
    out = execFileSync(git, ['-C', root, '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', 'config', '--includes', '--get-regexp', '^(remote\\..*\\.(url|pushurl)|url\\..*\\.(insteadof|pushinsteadof))$'], { encoding: 'utf8', timeout: 10_000, env: { PATH: '/usr/bin:/bin', HOME: env.HOME ?? '/nonexistent', GIT_TERMINAL_PROMPT: '0', ...env }, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return [];
  }
  const urls: string[] = [];
  for (const line of out.split('\n')) {
    const sp = line.indexOf(' ');
    if (sp < 0) continue;
    const key = line.slice(0, sp);
    urls.push(/^url\./i.test(key) ? key.replace(/^url\./i, '').replace(/\.(push)?insteadof$/i, '') : line.slice(sp + 1));
  }
  return [...new Set(urls)];
}

/** The Constellation-style loopback ports a relayed server may reach (`localhost:<port>`): 1024..49151, never ephemeral. */
export function loopbackPortsOf(ports: readonly number[] | undefined): number[] {
  return [...new Set((ports ?? []).filter((p) => Number.isInteger(p) && p >= 1024 && p <= 49151))].sort((a, b) => a - b);
}

export async function prepareRelaySpawn(spec: RelaySpec, ctx: RelaySpawnContext, attempt: number): Promise<RelaySpawned> {
  const platform = ctx.platform ?? process.platform;
  if (platform !== 'darwin') throw new RelayRefused('sandbox-unavailable: no mod-mcp sandbox on this platform');
  // 0. T-2026-11-29-008: a declared write root the launch sets with no pin (a v2 entry, or v3 without that pin) NEEDS
  // APPROVAL. Never spawned plain (it would fail on its first write); the one-press approval card is raised instead.
  if (spec.ungranted.length) throw new RelayRefused(needsApprovalWhy(spec.approval ?? { folders: spec.ungranted.map((n) => folderWordOf(spec.mod, n)), signIn: false }), true, 'needs-approval');
  const sessionPolicy = buildSessionPolicy(ctx.policyInput);
  const place: PlaceInput = { userHome: ctx.userHome, gnomonHome: ctx.home, ...(ctx.policyInput.tmpdir ? { tmpdir: ctx.policyInput.tmpdir } : {}), denyWrite: [...sessionPolicy.denyWrite, ...(sessionPolicy.denyWriteAlways ?? [])], ...ctx.place };
  // 1. the pins
  for (const pin of spec.grant.writeRoots) {
    const why = verifyWriteRootPin(pin, spec.launch.env[pin.env], place);
    if (why) throw new RelayRefused(why, true);
  }
  const notes: string[] = [];
  const dirs: string[] = [];
  const neutral = path.join(ctx.home, 'sessions', `${ctx.hsidShort}-mcp`);
  if (!fs.existsSync(neutral)) freshDir(neutral, 0o500);
  else {
    const st = fs.lstatSync(neutral);
    if (st.isSymbolicLink() || !st.isDirectory() || fs.readdirSync(neutral).length) throw new RelayRefused('the neutral MCP directory is not an empty directory');
  }
  const neutralReal = realpathLoose(neutral);
  const writable = sessionWritable(sessionPolicy);
  // Aegis review I3: a write root the session can also write (either way round) is refused: "only this server can
  // write it" would be false, and the agent could steer the server's git through the root's own .git/config
  for (const pin of spec.grant.writeRoots) {
    const hit = writable.find((w) => within(w, pin.real) || within(pin.real, w));
    if (hit) throw new RelayRefused(`its folder ${pin.real} is one your sessions can also change (${hit}): choose a folder outside your session folders in Mods`);
  }
  // 2. an extended server's code integrity
  if (spec.extended) {
    const exempt = new Set([...spec.grant.writeRoots.map((w) => w.env)]);
    const env = Object.fromEntries(Object.entries(spec.launch.env).filter(([k]) => !exempt.has(k)));
    const r = launchCheck([{ id: `mod:${spec.mod}`, name: spec.server, transport: 'stdio', command: spec.launch.command, args: spec.launch.args, env, trust: 'enabled' }], { roots: ctx.roots, cwd: neutralReal, sessionPath: ctx.sessionEnv.PATH, home: ctx.userHome, platform });
    if (r.refused.length) throw new RelayRefused(`launch check: ${r.refused[0]!.why}`);
  }
  // 2b. EVERY server (plain too): its code may not lie in, or hold, a path the session can write; else the session could
  // rewrite the code the server runs with its own grants (the founder's repo-checkout case: the row says what to do)
  {
    const entry = spec.launch.args.find((a) => path.isAbsolute(a) && fs.existsSync(a));
    for (const p of [spec.launch.command, ...(entry ? [entry] : [])]) {
      const root = packageRootOf(p) ?? (() => {
        try {
          return path.dirname(fs.realpathSync.native(p));
        } catch {
          return null;
        }
      })();
      if (!root) continue;
      const hit = writable.find((w) => within(w, root) || within(root, w));
      if (hit) throw new RelayRefused(`this server's code (${root}) ${within(root, hit) ? 'is inside' : 'holds'} a folder this session can change (${hit}): open the session elsewhere, or install the server outside it`);
    }
  }
  // 3. credentials
  let creds: ModMcpCredentialAllow | undefined;
  let git: { globalConfig: string; sshAuthSock?: string } | undefined;
  let snapshotDir: string | undefined;
  let credentialPairs: Array<{ host: string; port: number }> = [];
  // Aegis review N5: the sign-in needs at least one pinned (and just verified) write root
  if (spec.grant.credentials.includes('git') && spec.grant.writeRoots.length > 0) {
    snapshotDir = path.join(ctx.home, 'sessions', `${ctx.hsidShort}-mg${ctx.index}`);
    fs.rmSync(snapshotDir, { recursive: true, force: true });
    freshDir(snapshotDir, 0o700);
    dirs.push(snapshotDir);
    const snap = await (ctx.capture ?? ((dir: string) => capturePushConfig({ dir, git: ctx.git ?? '/usr/bin/git', userHome: ctx.userHome, mod: true, from: ctx.sessionEnv })))(snapshotDir);
    const writableBy = snapshotWritableBy(snap, writable);
    const remotes = spec.grant.writeRoots.flatMap((w) => (ctx.remotes ?? ((root: string) => remoteUserinfo(root, ctx.git ?? '/usr/bin/git', { HOME: ctx.userHome, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: snap.path })))(w.real));
    if (writableBy) notes.push(`credentials refused: the git snapshot runs or reads ${writableBy}, which the session can write`);
    else if (remotes.length) notes.push(`credentials refused: remote ${remotes.join(', ')} carries a sign-in in its URL, which git would print into tool results`);
    else {
      let sshConfig = '';
      try {
        sshConfig = fs.readFileSync(path.join(snapshotDir, 'ssh_config'), 'utf8');
      } catch {
        sshConfig = '';
      }
      const sockets = [...(ctx.sshAuthSock ? [ctx.sshAuthSock] : []), ...identityAgentsOf(sshConfig, ctx.userHome)].filter((s) => allowedAgentSocket(s, ctx.userHome, ctx.sshAuthSock));
      const helper = snap.programs.find((p) => p.program && path.basename(p.program) === 'git-credential-osxkeychain')?.program ?? null;
      creds = { agentSockets: sockets.map(realpathLoose), keychainHelper: helper };
      git = { globalConfig: snap.path, ...(ctx.sshAuthSock ? { sshAuthSock: ctx.sshAuthSock } : {}) };
      const urls = spec.grant.writeRoots.flatMap((w) => (ctx.remoteUrls ?? ((root: string) => remoteUrlsOf(root, ctx.git ?? '/usr/bin/git', { HOME: ctx.userHome, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: snap.path })))(w.real));
      credentialPairs = credentialPairsOf(urls, sshConfig);
    }
  }
  // 4. the server's own TMPDIR
  let tmpDir: string | undefined;
  if (spec.extended) {
    tmpDir = path.join(ctx.home, 'sessions', `${ctx.hsidShort}-mt${ctx.index}`);
    fs.rmSync(tmpDir, { recursive: true, force: true });
    freshDir(tmpDir, 0o700);
    dirs.push(tmpDir);
  }
  // 5. the profile, the env, the spawn
  const writeRoots = spec.grant.writeRoots.map((w) => w.real);
  const policy = buildModMcpPolicy(ctx.policyInput, { neutralCwd: neutralReal, writeRoots, ...(tmpDir ? { tmpDir: realpathLoose(tmpDir) } : {}), ...(snapshotDir ? { snapshotDir: realpathLoose(snapshotDir) } : {}), extended: spec.extended });
  const extras: DarwinSessionExtras = { ...ctx.extras, roots: [...ctx.extras.roots, ...writeRoots], agentSockets: [...new Set([...(ctx.extras.agentSockets ?? []), ...(ctx.kernelSock && path.isAbsolute(ctx.kernelSock) ? [ctx.kernelSock] : [])])] };
  // 6. the network: none, or the server's own EgressProxy to its granted hosts
  const hosts = [...new Set(spec.egressHosts ?? [])];
  const loopback = loopbackPortsOf(spec.loopback);
  const files = loopbackFilePortsOf(ctx.appDataDir ?? appDataDirOf(ctx.userHome, platform), spec.loopbackFiles, ctx.uid !== undefined ? { uid: ctx.uid } : {});
  const loopbackFile = files.ports;
  const lb = { ...(loopback.length ? { loopback } : {}), ...(loopbackFile.length ? { loopbackFile } : {}) };
  let proxy: EgressProxy | null = null;
  let network: ModMcpNetwork = { kind: 'none', ...lb };
  if (hosts.length || credentialPairs.length) {
    proxy = new EgressProxy({ name: spec.mod, hosts: new Set(hosts), pairs: credentialPairs, emit: ctx.emit ?? noEvents, ...(ctx.egressDial ? { dial: ctx.egressDial } : {}) });
    await proxy.listen();
    network = { kind: 'proxy', port: proxy.port, ...lb };
  }
  try {
    // ssh to a credential host rides the proxy: the snapshot's ssh command gains the ProxyCommand (command-line -o wins
    // over the copied ssh config's own ProxyCommand / ProxyJump)
    if (git && proxy && credentialPairs.length) {
      const g = ctx.git ?? '/usr/bin/git';
      const genv = { PATH: '/usr/bin:/bin', HOME: ctx.userHome, GIT_CONFIG_NOSYSTEM: '1' };
      let cmd = 'ssh';
      try {
        cmd = execFileSync(g, ['config', '--file', git.globalConfig, '--get', 'core.sshCommand'], { encoding: 'utf8', env: genv, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || 'ssh';
      } catch {
        cmd = 'ssh';
      }
      execFileSync(g, ['config', '--file', git.globalConfig, 'core.sshCommand', `${cmd} ${sshProxyOption(proxy.port)}`], { env: genv, stdio: 'ignore' });
    }
    const plan = modMcpLaunchPlan({ policy, extras, command: spec.launch.command, args: spec.launch.args, network, ...(creds ? { credentials: creds } : {}) }, platform, ctx.macosMajor, ctx.sip);
    const env = modMcpEnv({ sessionEnv: ctx.sessionEnv, userHome: ctx.userHome, modName: spec.mod, command: spec.launch.command, sessionWritable: [...writable, ...(ctx.liveRoots ?? [])], launchEnv: spec.launch.env, projectDir: ctx.projectDir, extended: spec.extended, ...(tmpDir ? { tmpDir: realpathLoose(tmpDir) } : {}), ...(git ? { git } : {}), ...(network.kind === 'proxy' ? { egressProxyPort: network.port } : {}) });
    void attempt;
    const child = (ctx.spawn ?? nodeSpawn)(plan.command, plan.args, { cwd: neutralReal, env, detached: true, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }); // item 5: stderr is the relay's (drained, redacted, kept)
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', () => resolve());
      child.once('error', (e) => reject(e));
    });
    if (proxy) {
      const p = proxy;
      child.once('exit', () => void p.close());
    }
    return { child, profileHash: plan.profileHash, policy, notes, dirs, network, credentialPairs, loopbackRefused: files.refused };
  } catch (err) {
    if (proxy) await proxy.close();
    throw err;
  }
}

/** Session end: the per-session dirs (the neutral cwd made writable again first). */
export function removeRelayDirs(home: string, hsidShort: string, dirs: readonly string[]): void {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  const neutral = path.join(home, 'sessions', `${hsidShort}-mcp`);
  try {
    const st = fs.lstatSync(neutral);
    if (!st.isSymbolicLink() && st.isDirectory()) {
      fs.chmodSync(neutral, 0o700);
      fs.rmdirSync(neutral);
    }
  } catch {
    /* gone */
  }
}

/**
 * @symbol #session-runner
 *
 * The darwin backend of the `session` sandbox profile (spec §15.5 row
 * `session`, §16 "Session denies"; p10m, p10m-claude-compat, P8-D79/D80;
 * T-2026-10-18-008). Generated from #manifest-loader's platform-neutral
 * SessionPolicy DATA (kernel/manifest/policy.ts) and the class → mechanism
 * table (platform/session-denies.ts): allow-default, then
 *   - `file-read*` deny on policy.denyRead (the whole Gnomon home included),
 *     then `allow file-read*` on policy.allowRead (own session dir, the exec'd
 *     binary copy, the runner copy), `allow file-read-metadata` on their
 *     literal ancestors (realpath lstat's them), and `file-read*` deny again
 *     on policy.denyReadAlways (keys, the kernel log) — last match wins
 *     (T-2026-10-18-010);
 *   - `file-write*` deny on
 *     policy.denyWrite + the T-008 git denies (a `.git` POINTER FILE literal,
 *     `<gitDir>/config.worktree`, `<commonDir>/modules/**​/{hooks,config,info}`
 *     by regex), then `allow file-write*` on policy.allowWrite (only
 *     Claude Code's transcripts, TD-2026-10-19-814 — from v13 (T-2026-10-21-013) only this session's
 *     `projects/<enc>/<uuid>.jsonl` (literal), `<enc>/<uuid>/**` and `<enc>/memory/**` — and this session's
 *     `~/.claude/session-env/<uuid>`, and from v14 its `~/.claude/tasks/<uuid>`) and `file-write*` deny again on
 *     policy.denyWriteAlways (the projects / <enc> / <uuid> / memory / session-env / tasks dirs themselves as literals, so they can
 *     be neither removed, renamed nor swapped for a link; the denies inside
 *     it; the steering regex re-rooted at it). A hardlink planted into it
 *     needs `link(2)`, which the sandbox checks against the SOURCE path's
 *     write rule: a write-denied file cannot be linked in (measured macOS 15,
 *     test/session-sandbox.test.ts);
 *   - `network-outbound (remote ip "localhost:<port>")` per endpoint port;
 *   - `process-info*` denied except self, `kern.proc` sysctl, and the
 *     `com.apple.sysmond` mach-lookup (without it pgrep reads every argv);
 *   - unix-socket connects to the tmux dir (`/private/tmp/tmux-<uid>`) and
 *     the screen dirs (`$TMPDIR/.screen`, `/private/tmp/screens`, `~/.screen`);
 *   - `appleevent-send`, `device-microphone`, `device-camera`;
 *   - with `appleevent-send`, a service-level deny: `mach-lookup` of
 *     APPLEEVENT_MACH_SERVICES (appleeventsd), so a sender whose in-process
 *     `appleevent-send` check does not run still cannot reach the AppleEvent
 *     service (CI run 39100811385);
 *   - `process-exec` of /usr/bin/open, /usr/bin/osascript, lsregister and
 *     /bin/launchctl, by realpath (P8-D80; launchctl is the service-manager
 *     class).
 * Every path is realpath'd (loose: the longest existing prefix) — SBPL
 * matches resolved paths and an unresolved path is a deny that silently does
 * not apply (p10m). A path SBPL cannot express (a quote, backslash or
 * newline) refuses the whole profile (fail closed).
 * COPIES of these launchers: on macOS 15 (darwin 24) launch constraints
 * SIGKILL an Apple platform binary started from another path, sandboxed or
 * not (cp /bin/launchctl, /usr/bin/osascript, /usr/bin/open, also re-signed
 * ad hoc ⇒ exit 137). On macOS 14 (CI macos-14) a copied launchctl RUNS and
 * exits 1: launchd refuses submit/bootstrap/list from any sandbox-exec'd
 * caller (measured on 15 under `(allow default)`; the test asserts on every
 * version that a copied launchctl cannot submit a job and a copied osascript
 * cannot send an AppleEvent). A copied `open` on macOS < 15 is a
 * LaunchServices launcher — the accepted residual of §A.2(i).
 * COPIED_PLATFORM_BINARY_KILLED_FROM_MACOS is that version boundary (data,
 * read by tests; no kernel branch).
 * T-2026-10-18-028 M5 — the signed helper, ALWAYS (not a policy class): the
 * session can neither exec nor read GnomonHelper.app, the pinned bundle or any
 * copy of it, nor exec any file named `gnomon-helper` (HELPER_EXEC_DENY /
 * HELPER_READ_DENY, regexes on the RESOLVED path, so a symlink is no way round).
 * Unreadable means it cannot be copied out; a copy that keeps the executable
 * name is still denied; a bare copy of the executable alone is SIGKILLed by
 * the OS (its signature needs the bundle; measured 2026-10-18). Backstop: the
 * helper refuses `serve`/`once` under ANY sandbox (main.swift isSandboxed,
 * fail closed if the check cannot be made), and a session's children inherit
 * the profile. Residual: a copy renamed in BOTH bundle and executable needs an
 * edited Info.plist, which breaks the signature.
 * 8.2.4 D4 chunk D2 (#net-guard, arky-d4-plan §2d + Addendum 1, 2, 5): with
 * `guard`, the GUARDED variant appends, after the network lines and before the
 * credential and helper denies (last match wins):
 *   - `(deny network-outbound)`: IP, UDP and every unix socket (DNS through
 *     mDNSResponder, docker.sock, …);
 *   - `(allow network-outbound (remote ip "localhost:<proxyPort>"))` and the
 *     kernel unix socket by realpath (plus `allowUnix`, empty by default);
 *   - a BLANKET `(deny network-bind (local ip "*:*"))` with no allow
 *     (p-guard-sbpl: SBPL's `localhost` on network-bind also admits 0.0.0.0);
 *   - `(deny mach-lookup …)` of GUARD_DENIED_MACH_SERVICES: nsurlsessiond (the
 *     background-URL-session route) and, v16 (Aegis 824 H5), the LaunchServices
 *     URL-open and trustd/ocspd fetch couriers (p-netguard A: Claude runs with
 *     them denied).
 * The per-spawn marker (`guard.markerPath`, or `x.spawnMarker` on an un-guarded
 * profile) is denied `file-read-data`, so the unsandboxed kernel can name this
 * spawn's processes with sandbox_check (platform/darwin/spawn-sweep.ts); it is
 * rendered last-but-helper so no allow re-opens it.
 * #messaging-closure (v17, G-MSG-03): ALWAYS, on every variant, no unix-socket bind, no unix-socket connect and no
 * file write on any path with a `cc-socks` component (messagingSocketDenySbpl), rendered right before the helper denies.
 * #app-link (v18, TD-2026-12-25-833): ALWAYS, on every variant, no connect to `<gnomon home>/app.sock` (appSocketDenySbpl),
 * after the guarded rules and before the cc-socks denies, whether or not the socket exists yet.
 * Not realised here (reported by sessionDenyCoverage): the helper's XPC
 * service name (`ipc:helper-service` — no XPC service yet).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { realpathHost, type PolicyPath, type SessionPolicy } from '../../kernel/manifest/policy.js';

export const SESSION_PROFILE_VERSION = 18; // 18: #app-link (TD-2026-12-25-833) — every profile denies connecting to the Gnomon home's app.sock (appSocketDenySbpl). 17: #messaging-closure (linked sessions phase 0, T-2026-12-15-002, G-MSG-03) — every profile, un-guarded and guarded, denies unix-socket bind, unix-socket connect and file writes on any path with a `cc-socks` component, any letter case (messagingSocketDenySbpl: Claude Code's cross-session inbox dir, measured at /tmp/cc-socks by probe p-cross-session); 16: Aegis 824 H5 — the guarded variant also denies the URL-open couriers (LaunchServices, quarantine resolver, Apple Events + appleevent-send) and the trustd/ocspd fetch couriers (probe p-guard-sbpl H5); un-guarded bytes unchanged but for the header; // 15: Aegis 824 H2 — no symlink and no hard link may be CREATED in the carve-backs (probe p-guard-sbpl symlink step, macOS 15.7.3);  // 14: probe p-tasks-writes (Claude Code 2.1.333: TaskCreate/TaskUpdate/TaskList replace TodoWrite) — this session's ~/.claude/tasks/<uuid>/** is carved back (claudeTasks), with tasks and tasks/<uuid> literal re-denied (a sibling session's task list stays write-denied); 13: T-2026-10-21-013 (probe p-projects-writes) — the transcript carve is scoped to the session: projects/<enc>/<uuid>.jsonl (literal), <enc>/<uuid>/** and the shared <enc>/memory/** only, with projects, <enc>, <uuid> and memory literal re-denied (a sibling session's transcript is write-denied); 12: 8.2.4 D4 chunk D2 — the guarded variant (sessionProfileSbpl's `guard`: outbound only to the egress proxy port and the kernel socket, every IP bind denied, nsurlsessiond denied, the per-spawn marker read-denied) and the optional per-spawn marker on every profile; 11: 8.2.4 chunk B0 — PERSISTENCE_PATHS gains the package-manager and fetch-tool configs (~/.npmrc, ~/.yarnrc(.yml), ~/.bunfig.toml, ~/.cargo/config(.toml), ~/.config/pip, ~/.pip, ~/.gemrc, ~/.curlrc, ~/.wgetrc, ~/.config/direnv); 10: T-2026-11-28-004 (Aegis review I2 + round 2) nested repos' git control files (worktrees included) below every root write-denied, and the root's own worktree git dirs always guarded; 9: 9: T-2026-10-23-004 deny-by-default writes (policy.writeAllow); 8: 8: Aegis H1/M1 — the session-env carve-back is scoped to session-env/<uuid> (both dirs literal-denied); 7: ~/.claude/session-env write carve-back; 4: T-2026-10-18-028 M5 helper exec/read denies; 5: TD-2026-10-19-814 transcript write carve-back; 6: its root literal-denied (Aegis M1) and the steering regex re-rooted inside it (Aegis L3)

/** macOS major from which a relocated Apple platform binary is SIGKILLed (launch constraints; observed 15 yes, 14 no). */
export const COPIED_PLATFORM_BINARY_KILLED_FROM_MACOS = 15;
/**
 * The session profile's macOS floor (P8 note, CI run 39100281741): below 15 a
 * relocated platform binary is not SIGKILLed, and on macos-14 a copied
 * osascript reached System Events from inside the profile. The darwin
 * session backend REFUSES below this major (fail closed).
 */
export const SESSION_SANDBOX_MIN_MACOS = 15;

/**
 * The AppleEvent service (appleeventsd), denied by name with
 * `(deny appleevent-send)` (CI run 39100811385). Narrow on purpose: a
 * `com.apple.coreservices.*` / `com.apple.lsd.*` deny would take
 * LaunchServices from Claude Code; measured 2026-10-17 that even a
 * deny-ALL mach-lookup does not stop `tell application "System Events" to get
 * name`, which AppleScript answers without sending an event (see spec §A.2(iv)).
 */
export const APPLEEVENT_MACH_SERVICES = Object.freeze(['com.apple.coreservices.appleevents']);

/** T-2026-10-23-004: the device files every process writes (the null device, the terminal, fds, ptys, dtrace helper). */
export const DEVICE_WRITE_ALLOW: readonly string[] = Object.freeze(['(literal "/dev/null")', '(literal "/dev/zero")', '(literal "/dev/tty")', '(literal "/dev/dtracehelper")', '(literal "/dev/ptmx")', '(literal "/dev/urandom")', '(literal "/dev/random")', '(regex #"^/dev/fd/[0-9]+$")', '(regex #"^/dev/ttys[0-9]+$")']);

export const DARWIN_LAUNCHERS = Object.freeze([
  '/usr/bin/open',
  '/usr/bin/osascript',
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister',
  '/bin/launchctl',
  '/usr/bin/shortcuts',
  '/usr/bin/automator',
]);

/** M5: exec of the helper bundle (pinned or a copy) and of any file named gnomon-helper (SBPL regex, resolved paths). */
export const HELPER_EXEC_DENY = Object.freeze(['/GnomonHelper\\.app(/|$)', '/gnomon-helper$']);
/** M5: the helper bundle is unreadable from a session, so it cannot be copied out. */
export const HELPER_READ_DENY = Object.freeze(['/GnomonHelper\\.app(/|$)']);

/** The M5 helper deny lines, appended to every session profile. */
export function helperDenySbpl(): string[] {
  const rx = (r: string): string => `(regex #"${r}")`;
  return [`(deny process-exec ${HELPER_EXEC_DENY.map(rx).join(' ')})`, `(deny file-read* ${HELPER_READ_DENY.map(rx).join(' ')})`];
}

/**
 * #messaging-closure (linked sessions phase 0, T-2026-12-15-002, G-MSG-03): the directory NAME Claude Code keeps its
 * cross-session inbox sockets in (probe p-cross-session, claude 2.1.340: CLAUDE_CODE_MESSAGING_SOCKET under
 * /tmp/cc-socks). A session's own TMPDIR and its roots allow unix binds, so the rule is on the name, not on one path.
 */
export const MESSAGING_SOCKET_DIR = 'cc-socks';

/**
 * The messaging-inbox deny lines, on EVERY session profile (un-guarded, guarded and mod-mcp), ALWAYS (not a policy
 * class): no unix socket may be bound or connected, and no file written, created, renamed or linked, on any path with a
 * `cc-socks` component at any depth and in any letter case (the volume is case-insensitive: `CC-Socks/x` is the same
 * dir). SBPL matches the RESOLVED path, so a symlink to such a dir is no way round (measured macOS 15.7.3: bind,
 * connect and write through `alias -> cc-socks` are EPERM; `mkdir` of and `mv` onto the name are EPERM; `xcc-socks` and
 * `cc-socks2` are not matched). Rendered after the guarded rules and the credential denies and right before the helper
 * denies (last match wins), so no allow of this profile, the guarded kernel-socket allow included, re-opens it.
 */
export function messagingSocketDenySbpl(): string[] {
  const rx = `(regex #"/${ci(MESSAGING_SOCKET_DIR)}(/|$)")`;
  return [`(deny network-bind (local unix-socket ${rx}))`, `(deny network-outbound (remote unix-socket ${rx}))`, `(deny file-write* ${rx})`];
}

/** #app-link: the socket paired Mac apps connect to, inside the Gnomon home. Sessions keep gnomon.sock, never this one. */
export const APP_SOCKET_FILE = 'app.sock';

/**
 * #app-link (TD-2026-12-25-833): no session connects to the app socket. Rendered ALWAYS, also while no app is paired, so
 * a session started before a pairing is closed too. The home comes from the policy's own `gnomon-home` read deny; a policy
 * without one is refused (fail closed). SBPL matches the resolved path in any letter case, and the home's read and write
 * denies refuse a hard link to it (measured macOS 15.7.3: direct, APP.SOCK, symlink and link are EPERM).
 */
export function appSocketDenySbpl(policy: Pick<SessionPolicy, 'denyRead'>): string {
  const homes = [...new Set(policy.denyRead.filter((p) => p.class === 'gnomon-home' && p.match === 'subpath').map((p) => realpathHost(p.path)))];
  if (homes.length === 0) throw new SbplError('the session policy names no Gnomon home: the app socket cannot be denied');
  return `(deny network-outbound ${homes.map((h) => `(remote unix-socket (path-literal ${q(path.join(h, APP_SOCKET_FILE))}))`).join(' ')})`;
}

export interface DarwinSessionExtras {
  uid: number;
  /** the daemon's TMPDIR (screen's socket dir lives under it) */
  tmpdir: string;
  home: string;
  /** cwd + worktree: their git pointer files / config.worktree / modules are denied */
  roots: readonly string[];
  /** Aegis round 3 H: the ssh-agent sockets the daemon's env names (SSH_AUTH_SOCK), denied by path beside the known ones */
  agentSockets?: readonly string[];
  /** #net-guard: this spawn's marker file (EXISTING; sandbox_check answers 1 for a missing path too), read-denied so the sweep can name the spawn's processes */
  spawnMarker?: string;
}

/** #net-guard (arky-d4-plan §2d): the guarded variant's inputs. */
export interface SessionGuard {
  /** the session's egress proxy port on 127.0.0.1 */
  proxyPort: number;
  /** the kernel's unix socket (GNOMON_SOCK), realpath'd here */
  kernelSock: string;
  /** this spawn's marker file (see DarwinSessionExtras.spawnMarker); required on a guarded spawn */
  markerPath: string;
  /** further unix sockets the guarded session may connect to (p-netguard: none needed) */
  allowUnix?: readonly string[];
}

/**
 * The fetch couriers: daemons that fetch a URL OUTSIDE the sandbox for the asker.
 *   - nsurlsessiond: background URL sessions (D2, Addendum 5);
 *   - Aegis 824 H5 (probe p-guard-sbpl H5, macOS 15.7.3, local listener only): trustd fetched a missing intermediate
 *     (AIA caIssuers) and an OCSP URL named by a certificate the session wrote (trustd, trustd.agent, ocspd).
 */
export const FETCH_COURIER_MACH_SERVICES = Object.freeze(['com.apple.nsurlsessiond', 'com.apple.trustd', 'com.apple.trustd.agent', 'com.apple.ocspd']);

/**
 * The URL-open couriers (Aegis 824 H5): LSOpenCFURLRef on an http URL opened it in the default browser, which fetched
 * it. Denying launchservicesd + lsd.open/openurl alone did NOT stop it; the quarantine resolver did (H5 bisect), and the
 * Apple Events route (`open location`) is the appleevents service plus `appleevent-send` (guardSbpl).
 */
export const URL_OPEN_MACH_SERVICES = Object.freeze(['com.apple.coreservices.launchservicesd', 'com.apple.lsd.open', 'com.apple.lsd.openurl', 'com.apple.coreservices.quarantine-resolver', 'com.apple.coreservices.appleevents']);

/**
 * The mach services the guarded profile denies: every fetch and URL-open courier.
 * Not denied (spec §6.6 residuals): configd (SystemConfiguration answers reachability and DNS-config questions and
 * fetches nothing); dnssd is already closed by the unix-socket deny (/var/run/mDNSResponder), and libinfo lookups
 * through opendirectoryd failed with it (H5 dscacheutil, dns-sd -G, getaddrinfo of a registered .local name).
 */
export const GUARD_DENIED_MACH_SERVICES = Object.freeze([...FETCH_COURIER_MACH_SERVICES, ...URL_OPEN_MACH_SERVICES]);

/** #net-guard: the guarded rules (rendered after the network lines, before the credential and helper denies). */
export function guardSbpl(g: SessionGuard): string[] {
  if (!Number.isInteger(g.proxyPort) || g.proxyPort <= 0 || g.proxyPort > 65535) throw new SbplError(`guard proxy port not a port: ${String(g.proxyPort)}`);
  const unix = [...new Set([g.kernelSock, ...(g.allowUnix ?? [])].map(realpathHost))];
  return [
    '(deny network-outbound)',
    `(allow network-outbound (remote ip "localhost:${g.proxyPort}"))`,
    ...unix.map((u) => `(allow network-outbound (remote unix-socket (path-literal ${q(u)})))`),
    '(deny network-bind (local ip "*:*"))',
    `(deny mach-lookup ${GUARD_DENIED_MACH_SERVICES.map((n) => `(global-name ${q(n)})`).join(' ')})`,
    '(deny appleevent-send)',
  ];
}

/**
 * Aegis round 3 H: a session must not USE the human's credentials without reading a file — the ssh agents (launchd's
 * per-user Listeners socket, 1Password, Secretive, any SSH_AUTH_SOCK the daemon names) cannot be connected to, the
 * launchd socket dirs cannot be written, and the macOS keychain credential helper cannot be run (any copy: by name).
 * Residual, documented (spec §6.6, the session.sandbox partial list): `security find-generic-password` reads a token
 * the human's gh stored in the login keychain; `security` itself is not denied (Claude Code and others use it).
 */
export function credentialUseDenySbpl(x: Pick<DarwinSessionExtras, 'home' | 'agentSockets'>): string[] {
  const h = reEscape(realpathHost(x.home));
  q(x.home);
  const lits = [...new Set([path.join(x.home, 'Library', 'Containers', 'com.maxgoedjen.Secretive.SecretAgent', 'Data', 'socket.ssh'), path.join(x.home, '.1password', 'agent.sock'), ...(x.agentSockets ?? [])].map(realpathHost))];
  return [
    `(deny network-outbound (remote unix-socket (regex #"^/private/tmp/com\\.apple\\.launchd\\.[^/]+/")) (remote unix-socket (regex #"^${h}/Library/Group Containers/[^/]+/(t/)?agent\\.sock$")) ${lits.map((l) => `(remote unix-socket (path-literal ${q(l)}))`).join(' ')})`,
    `(deny file-write* (regex #"^/private/tmp/com\\.apple\\.launchd\\."))`,
    `(deny process-exec (regex #"/git-credential-osxkeychain$"))`,
    // Aegis final H: the helper cannot be READ either (so never copied under another name and run: the copy keeps its
    // signature and the keychain trusts it). The kernel's own pushes run unsandboxed and are not affected
    `(deny file-read* (regex #"/git-credential-osxkeychain$"))`,
  ];
}

export class SbplError extends Error {}

const q = (p: string): string => {
  if (/["\\\n\r]/.test(p)) throw new SbplError(`path not expressible in SBPL: ${JSON.stringify(p)}`);
  return `"${p}"`;
};

const reEscape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** One letter-case-insensitive SBPL regex fragment for an ASCII word (`claude` => `[Cc][Ll]…`). */
const ci = (w: string): string => [...w].map((c) => (/[a-z]/i.test(c) ? `[${c.toUpperCase()}${c.toLowerCase()}]` : reEscape(c))).join('');

function filter(p: PolicyPath): string {
  // an exhaustive switch with no default: a new PathMatch does not compile until it has a rendering here
  switch (p.match) {
    case 'steering': {
      // P8-D97 R1: under the root, at any depth, any case: CLAUDE*.md files, and .claude dirs with everything in them
      q(p.path); // refuse an inexpressible root before it reaches the regex
      const r = reEscape(p.path);
      return `(regex #"^${r}/(.+/)?${ci('claude')}[^/]*\\.${ci('md')}$") (regex #"^${r}/(.+/)?\\.${ci('claude')}(/.*)?$")`;
    }
    case 'dep-steering': {
      // P8-D97 F2: under the root, inside any node_modules, any case: CLAUDE*.md files and .claude dirs (read-deny)
      q(p.path);
      const r = reEscape(p.path);
      const nm = '(.+/)?node_modules/(.+/)?';
      return `(regex #"^${r}/${nm}${ci('claude')}[^/]*\\.${ci('md')}$") (regex #"^${r}/${nm}\\.${ci('claude')}(/.*)?$")`;
    }
    case 'worktree-guard': {
      // #git-verbs: each kernel worktree's own entry, its .git pointer and its .mcp.json (any case)
      q(p.path);
      const r = reEscape(p.path);
      return `(regex #"^${r}/[^/]+$") (regex #"^${r}/[^/]+/\\.${ci('git')}$") (regex #"^${r}/[^/]+/\\.${ci('mcp')}\\.${ci('json')}$")`;
    }
    case 'dotgit-any': {
      // Aegis round 2 M5: an entry named .git at any depth below the root, any case
      q(p.path);
      return `(regex #"^${reEscape(p.path)}/(.+/)?\\.${ci('git')}$")`;
    }
    case 'worktree-gitdir': {
      // #git-verbs: each worktree git dir's entry and the files that say where its config lives
      q(p.path);
      const r = reEscape(p.path);
      return `(regex #"^${r}/[^/]+$") (regex #"^${r}/[^/]+/(${ci('commondir')}|${ci('gitdir')}|${ci('config')}\\.${ci('worktree')})$")`;
    }
    case 'subpath':
      return `(subpath ${q(p.path)})`;
    case 'prefix':
      return `(prefix ${q(p.path)})`;
    case 'literal':
    case 'entry': // a directory entry itself (policy.ts PathMatch): an SBPL literal, exactly as `literal` is
      return `(literal ${q(p.path)})`;
  }
  const unhandled: never = p.match;
  throw new SbplError(`no SBPL rendering for match ${String(unhandled)}`);
}

/** #work-check (8.2.4 B1): one PolicyPath as SBPL filter text, the session profile's own rendering (re-used, not copied). */
export const policyPathSbpl = (p: PolicyPath): string => filter(p);

/** T-008: the git denies beyond policy.ts's hooks/config/info (pointer file, config.worktree, submodules). */
export function extraGitDenies(roots: readonly string[]): { filters: string[]; paths: string[] } {
  const filters: string[] = [];
  const paths: string[] = [];
  for (const r of roots) {
    // v10 (T-2026-11-28-004, Aegis review I2 / P1): a NESTED repo's control files below a root, any depth, any case:
    // its config, config.worktree, commondir, hooks, info, remotes, branches and modules. A nested repo's working files,
    // index, objects and refs stay writable; the root's own git dir keeps the rules above and below (its objects and
    // modules/<x>/objects stay writable, so the session's own commits and submodule fetches work)
    q(r);
    // Aegis round 2: `worktrees` too, so a nested repo's linked worktree cannot be repointed (commondir, gitdir)
    const names = [ci('config'), `${ci('config')}\\.${ci('worktree')}`, ci('commondir'), ci('hooks'), ci('info'), ci('remotes'), ci('branches'), ci('modules'), ci('worktrees')];
    filters.push(`(regex #"^${reEscape(realpathHost(r))}/.+/\\.${ci('git')}/(${names.join('|')})(/.*)?$")`);
    const dotgit = path.join(r, '.git');
    let st: fs.Stats | null = null;
    try {
      st = fs.lstatSync(dotgit);
    } catch {
      st = null;
    }
    if (!st) continue;
    let gitDir = dotgit;
    if (st.isFile()) {
      paths.push(realpathHost(dotgit));
      filters.push(`(literal ${q(realpathHost(dotgit))})`);
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(dotgit, 'utf8'));
      if (m) gitDir = path.resolve(r, m[1]!);
    }
    let commonDir = gitDir;
    try {
      commonDir = path.resolve(gitDir, fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim());
    } catch {
      commonDir = gitDir;
    }
    for (const g of new Set([realpathHost(gitDir), realpathHost(commonDir)])) {
      paths.push(path.join(g, 'config.worktree'));
      filters.push(`(literal ${q(path.join(g, 'config.worktree'))})`);
      q(g); // refuse an inexpressible root before it reaches the regex
      filters.push(`(regex #"^${reEscape(g)}/modules/.*/(hooks|info)(/.*)?$")`, `(regex #"^${reEscape(g)}/modules/.*/(config|commondir)$")`);
      // Aegis round 2: the root's own linked-worktree git dirs, ALWAYS (not only with the git verbs): no entry under
      // <gitDir>/worktrees may be created, removed or renamed, and none's commondir, gitdir or config.worktree written
      // (what tells git where a worktree's config lives); their HEAD, index and logs stay writable
      const wt = `${reEscape(g)}/${ci('worktrees')}`;
      filters.push(`(regex #"^${wt}/[^/]+$")`, `(regex #"^${wt}/[^/]+/(${ci('commondir')}|${ci('gitdir')}|${ci('config')}\\.${ci('worktree')})$")`);
    }
  }
  return { filters: [...new Set(filters)], paths: [...new Set(paths)] };
}

/** v15 (Aegis 824 H2): the link-create denies for the carve-backs (exported for the test). */
export function carveLinkDenySbpl(carves: readonly PolicyPath[]): string[] {
  if (!carves.length) return [];
  const each = carves.map(filter);
  return [
    `(deny file-write-create ${each.map((f) => `(require-all (vnode-type SYMLINK) ${f})`).join(' ')})`,
    `(deny file-link ${each.join(' ')})`,
  ];
}

/**
 * Aegis 824 H2: the kernel's scrub of the carved dirs at session exit. Walks each path WITHOUT following links (lstat
 * first) and unlinks only symbolic links; regular files, dirs and anything else are left. Returns what it removed and
 * the regular files with more than one link (reported, never removed). A missing path is skipped.
 */
export function scrubCarvedLinks(paths: readonly string[]): { removed: string[]; multiLinked: string[]; errors: string[] } {
  const removed: string[] = [];
  const multiLinked: string[] = [];
  const errors: string[] = [];
  const walk = (p: string, depth: number): void => {
    let st: fs.Stats;
    try {
      st = fs.lstatSync(p);
    } catch {
      return;
    }
    if (st.isSymbolicLink()) {
      try {
        fs.unlinkSync(p);
        removed.push(p);
      } catch (err) {
        errors.push(`${p}: ${(err as NodeJS.ErrnoException).code ?? 'error'}`);
      }
      return;
    }
    if (st.isFile()) {
      if (st.nlink > 1) multiLinked.push(p);
      return;
    }
    if (!st.isDirectory() || depth > 64) return;
    let names: string[];
    try {
      names = fs.readdirSync(p);
    } catch {
      return;
    }
    for (const n of names) walk(path.join(p, n), depth + 1);
  };
  for (const p of paths) walk(p, 0);
  return { removed, multiLinked, errors };
}

export function sessionProfileSbpl(policy: SessionPolicy, x: DarwinSessionExtras, guard?: SessionGuard): string {
  if (guard && !guard.markerPath) throw new SbplError('a guarded profile needs its spawn marker');
  const marker = guard ? guard.markerPath : x.spawnMarker;
  const git = extraGitDenies(x.roots);
  const screenDirs = [path.join(x.tmpdir, '.screen'), '/private/tmp/screens', path.join(x.home, '.screen')].map(realpathHost);
  const launchers = DARWIN_LAUNCHERS.map(realpathHost);
  const lines = [
    `;; gnomon session profile v${SESSION_PROFILE_VERSION}${guard ? ' guarded' : ''} (spec §15.5) — generated from ${policy.schemaVersion}, every path realpath'd`,
    '(version 1)',
    '(allow default)',
  ];
  if (policy.denyRead.length) lines.push(`(deny file-read* ${policy.denyRead.map(filter).join(' ')})`);
  // T-2026-10-18-010: SBPL's last matching rule wins — the carve-backs follow the home deny, and keys + the kernel log are re-denied after them
  if (policy.allowRead.length) lines.push(`(allow file-read* ${policy.allowRead.map(filter).join(' ')})`);
  if (policy.allowReadMetadata.length) lines.push(`(allow file-read-metadata ${policy.allowReadMetadata.map(filter).join(' ')})`);
  if (policy.denyReadAlways.length) lines.push(`(deny file-read* ${policy.denyReadAlways.map(filter).join(' ')})`);
  // T-2026-10-23-004: writes are DENY BY DEFAULT — only the device files, the roots, the session temp and the measured
  // caches are opened, and every deny below is rendered AFTER them (last match wins), so none of them reopens a deny
  lines.push('(deny file-write*)');
  lines.push(`(allow file-write* ${[...DEVICE_WRITE_ALLOW, ...(policy.writeAllow ?? []).map(filter)].join(' ')})`);
  lines.push(`(deny file-write* ${[...policy.denyWrite.map(filter), ...git.filters].join(' ')})`);
  // TD-2026-10-19-814 item 1 (probe p-resume): the transcript carve-back AFTER the ~/.claude deny (last match wins),
  // then its root (literal), every deny inside it and the re-rooted steering regex again (and the T-008 git denies,
  // whose regexes cannot be judged by path: harmless repeats); no later rule in this profile allows file-write*
  // a policy object without the fields (built before TD-2026-10-19-814) renders no carve-back: fail closed
  const allowWrite = policy.allowWrite ?? [];
  if (allowWrite.length) {
    lines.push(`(allow file-write* ${allowWrite.map(filter).join(' ')})`);
    const again = [...(policy.denyWriteAlways ?? []).map(filter), ...git.filters];
    if (again.length) lines.push(`(deny file-write* ${again.join(' ')})`);
    // v15 (Aegis 824 H2): nothing in the carve-backs may become a link, so an outside `claude --resume` writing there
    // never writes through to ~/.zshrc and the like. SBPL ANDs filters only inside require-all (a bare second filter
    // is an OR and would deny every create). Measured: a symlink create or rename-in and a hard link are refused;
    // a DIRECTORY renamed in with a symlink inside is not, so the kernel scrubs the carves at exit (scrubCarvedLinks)
    lines.push(...carveLinkDenySbpl(allowWrite));
  }
  for (const port of policy.denyLoopbackPorts) lines.push(`(deny network-outbound (remote ip "localhost:${port}"))`);
  if (policy.processInfo === 'deny-others') {
    lines.push('(deny process-info*)', '(allow process-info* (target self))', '(deny sysctl-read (sysctl-name-prefix "kern.proc"))', '(deny mach-lookup (global-name "com.apple.sysmond"))');
  }
  const classes = new Set(policy.denyClasses);
  if (classes.has('unix-socket:tmux')) lines.push(`(deny network-outbound (remote unix-socket (subpath ${q(realpathHost(`/private/tmp/tmux-${x.uid}`))})))`);
  // Aegis round 2 M2: the multiplexer socket dirs are write-denied too (no planted socket or renamed dir), and no unix
  // socket may be BOUND in the shared temp dirs (only in the roots and the session's own TMPDIR)
  lines.push(`(deny file-write* (subpath ${q(realpathHost(`/private/tmp/tmux-${x.uid}`))}) ${screenDirs.map((d) => `(subpath ${q(d)})`).join(' ')})`);
  lines.push(`(deny network-bind (local unix-socket (subpath "/private/tmp")) (local unix-socket (subpath "/private/var/tmp")))`);
  if (classes.has('unix-socket:screen')) lines.push(`(deny network-outbound ${screenDirs.map((d) => `(remote unix-socket (subpath ${q(d)}))`).join(' ')})`);
  if (classes.has('automation:apple-events')) lines.push('(deny appleevent-send)', `(deny mach-lookup ${APPLEEVENT_MACH_SERVICES.map((n) => `(global-name ${q(n)})`).join(' ')})`);
  if (classes.has('media:microphone')) lines.push('(deny device-microphone)');
  if (classes.has('media:camera')) lines.push('(deny device-camera)');
  if (policy.launchers === 'deny' || classes.has('launchers') || classes.has('service-manager')) lines.push(`(deny process-exec ${launchers.map((l) => `(literal ${q(l)})`).join(' ')})`);
  // #net-guard: the guarded rules after every network line above (last match wins), before the credential denies
  if (guard) lines.push(...guardSbpl(guard));
  // Aegis round 3 H: no use of the human's ssh agents or keychain helper
  lines.push(...credentialUseDenySbpl(x));
  // #net-guard: the per-spawn marker, after every read allow (no later allow re-opens it). The realpath is the path the
  // kernel's sandbox_check asks about, so both sides name the same file
  if (marker) lines.push(`(deny file-read-data (literal ${q(realpathHost(marker))}))`);
  // #app-link: after the guarded kernel-socket allow, so nothing re-opens it
  lines.push(appSocketDenySbpl(policy));
  // #messaging-closure (G-MSG-03): Claude Code's cross-session inbox dir, after every allow above (the guarded
  // kernel-socket allow included), so nothing re-opens it
  lines.push(...messagingSocketDenySbpl());
  // M5: last, so no later allow can re-open it
  lines.push(...helperDenySbpl());
  lines.push('');
  return lines.join('\n');
}

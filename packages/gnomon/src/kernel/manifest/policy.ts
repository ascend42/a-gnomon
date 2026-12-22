/**
 * @symbol #manifest-loader
 *
 * #manifest-loader per-session policy (spec §3.6, §6.1 step 6, §15.5 `session`
 * profile, §16 "Session denies"; D55, S16-1, S22-H2, P8-D79/D80).
 *
 * This module produces the platform-NEUTRAL policy DATA the `session` sandbox
 * profile is generated from. Generating the profile itself (SBPL on macOS, the
 * restricted token + ACEs + the S29-08 WFP mechanism on Windows) and spawning
 * under it is M1.7 (#session-runner / #supervisor); M1.7 consumes
 * `SessionPolicy` as its input and re-runs p10m against the generated profile.
 *
 * Every M1.5 deny is here, on EVERY mode:
 *   - home reads (M1.7 slice 2, T-2026-10-18-010): the WHOLE Gnomon home is
 *     read-denied — keys/ (device key, keystore files), the kernel log
 *     (`kernel.db*`, `log/**`, also denied by name), every other session's
 *     dir, the claude pin, generated plugins. `allowRead` carves back only
 *     `homeReadable` (the session's own dir, the exec'd `<home>/bin` copy,
 *     the pinned runner copy; each strictly inside HOME_READABLE_ROOTS, else
 *     the policy refuses), `allowReadMetadata` the literal ancestors realpath
 *     lstat's, and `denyReadAlways` re-denies keys + the kernel log after the
 *     allows;
 *   - keys (read + write): `<home>/keys/**` (link key pins included),
 *     `<home>/warpline/**`, `<home>/link/**`, `<home>/head`, and the Warpline
 *     token files of the cwd and the worktree (`.warpline/keys/**`,
 *     `.warpline/daemon-tokens.jsonl`, `.warpline/daemon/mcp-tokens.json`,
 *     `.warpline/daemon/mcp.token`), plus the browser-profile and wrapper
 *     WebView directories the caller's platform names (S29-K7);
 *   - settings (write): `<home>/**`, every Claude settings layer — the WHOLE
 *     user `~/.claude/**` (subpath; Aegis F2: skills, plugins, agents, commands
 *     and hooks there all steer Claude) and `~/.claude.json` (literal: its
 *     user-scope mcpServers run commands), the managed files, project and
 *     worktree `.claude/**` and `CLAUDE*.md` (prefix), and the same pair for
 *     every memory-chain dir (P8-D97, `memoryDirs`); every input layersHash
 *     reads is covered (test-proved);
 *     (#trace-capture keeps its captures in `<home>/trace/` (TD-2026-10-19-057),
 *     covered by the gnomon-home read and write denies above: no rule of its own,
 *     and nothing in the project tree is denied for it);
 *   - transcripts (write ALLOW, TD-2026-10-19-814 item 1, probe p-resume
 *     darwin): `<userClaudeDir>/projects/**` is carved back out of the
 *     `~/.claude` write deny for a Claude session (`claudeTranscripts`), so
 *     Claude Code saves transcripts and `--resume` works; the rest of
 *     `~/.claude` and `~/.claude.json` stay denied, any other deny inside the
 *     carve-back is re-denied after it (`denyWriteAlways`), and the allow is
 *     withheld (`allowWriteRefused`) if the dir links elsewhere. With
 *     `claudeTranscriptScope` (darwin, profile v13, T-2026-10-21-013, probe
 *     p-projects-writes) the carve is ONLY this session's paths under each
 *     `projects/<enc>` its cwd encodes to: `<uuid>.jsonl` (literal),
 *     `<uuid>/**` (subagents, tool-results) and the shared `memory/**`;
 *     `projects`, `projects/<enc>`, `<uuid>` and `memory` are literal
 *     re-denied, and a sibling session's transcript stays write-denied;
 *   - session-env (write ALLOW, same pattern, Aegis H1/M1): ONLY this
 *     session's `<userClaudeDir>/session-env/<uuid>/**` (`claudeSessionEnv` =
 *     the backend session uuid, strict format). Claude Code mkdirs
 *     `session-env/<session-id>` before running any command hook; denied,
 *     every SessionStart/Stop/... hook failed with EPERM. Never the whole
 *     `session-env`: another session's CLAUDE_ENV_FILE there is sourced as
 *     shell by that session (the user's unsandboxed Claude Code included).
 *     `session-env` and `session-env/<uuid>` are re-denied as entries (neither can
 *     be removed or swapped for a link); siblings stay under the `~/.claude`
 *     deny; withheld (`sessionEnvRefused`) if either links elsewhere;
 *   - tasks (write ALLOW, the session-env pattern, darwin, profile v14, probe
 *     p-tasks-writes): ONLY `<userClaudeDir>/tasks/<uuid>/**` (`claudeTasks`),
 *     the task list TaskCreate / TaskUpdate / TaskList keep per session id;
 *     `tasks` and `tasks/<uuid>` re-denied as entries; withheld (`tasksRefused`);
 *   - git (write, Aegis F9; a spec amendment to §15.5): `.git/hooks/**`,
 *     `.git/config`, `.git/info/**` of the cwd and worktree (and the common
 *     git dir of a linked worktree) — the gitHash inputs;
 *   - linked mod folders (write), the list regenerated at each spawn;
 *   - the web endpoint's port (outbound loopback), when the endpoint is up;
 *   - process information on other processes;
 *   - the platform-neutral DENY CLASSES §15.5 names beyond paths (Aegis F9):
 *     terminal-multiplexer sockets (tmux, screen), the helper's IPC service
 *     and the process-table service (sysmond), automation (AppleEvents),
 *     the service manager (launchctl / schtasks), media devices (TCC mic and
 *     camera), launchers. Each class maps to its platform mechanism in
 *     src/platform/session-denies.ts (the platform registry); M1.7 realises it.
 * Paths are realpath'd (the longest existing prefix is resolved, the rest
 * appended): SBPL filters match resolved paths, and an unresolved path is a
 * deny that silently does not apply (§15.5 "Paths").
 *
 * `policyHash = sha256(canonicalJson(policy))`, recorded on the session (§3.3).
 * `claudePermissions` is the matching `policy.json` permissions block (§6.1
 * step 6) — Claude Code's own deny rules, defence in depth under the sandbox.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { canonicalJson } from '@a-company/gnomon-contracts';
import { defaultClaudeJson, resolveGitDirs } from './layers.js';

// The id labels a document nothing parses back (it is hashed and rendered, never read); a bump becomes mandatory the day anything does.
export const SESSION_POLICY_SCHEMA = 'gnomon-session-policy:v1' as const;

/** §15.5 `session` denies that are not file paths (platform-neutral names). */
export const SESSION_DENY_CLASSES = ['unix-socket:tmux', 'unix-socket:screen', 'ipc:helper-service', 'ipc:process-table-service', 'automation:apple-events', 'service-manager', 'media:microphone', 'media:camera', 'launchers', 'process-info:others', 'loopback:endpoint-port'] as const;
export type SessionDenyClass = (typeof SESSION_DENY_CLASSES)[number];

/**
 * `steering` (P8-D97 R1): under `path`, at ANY depth and in ANY letter case, a `CLAUDE*.md` file or anything in a
 * `.claude` dir — the memory and settings Claude Code may load from a subtree. Write-deny only.
 */
/**
 * `dep-steering` (P8-D97 F2): under `path`, inside ANY `node_modules` at any depth, in any case, a `CLAUDE*.md` file or
 * anything in a `.claude` dir — dependency-shipped memory the subtree audit does not walk. Read-deny only.
 */
/**
 * `worktree-guard` (#git-verbs, T-2026-10-23-002): `path` is a kernel worktrees dir W (`<root>/.gnomon/worktrees`).
 * Write-deny of each worktree's own entry `W/<name>` (no create, remove or rename: only the kernel adds or removes a
 * worktree), its `.git` pointer file `W/<name>/.git` and its `W/<name>/.mcp.json` (any case).
 * `worktree-gitdir`: `path` is `<commonDir>/worktrees`. Write-deny of each worktree's private git dir entry and its
 * `commondir`, `gitdir` and `config.worktree` (what tells git where the config lives); HEAD, index and logs stay writable.
 */
/**
 * `dotgit-any` (Aegis round 2 M5): under `path` (a session root), at ANY depth and in any case, an entry named `.git`
 * (a planted nested repo or gitfile the human's git would later read). Only the entry itself: an existing nested repo's
 * contents stay as they were. The kernel worktrees' pointers are below it too (and guarded by worktree-guard).
 */
/**
 * `literal`: exactly this path, and the path is a FILE (or a link to one). Claude Code reads a bare path that is a
 * directory as "everything inside it", so a directory is never a `literal`: it is an `entry`.
 * `entry`: exactly this path as a directory entry, whatever it is (a directory, a file, a link, or nothing yet): the
 * entry itself is not created, removed, renamed or swapped; what lies inside it is judged by other entries. The kernel
 * gate and both platform profiles treat it exactly as `literal` (exactMatch); only the Claude mirror differs (it has no
 * exact form for it and emits nothing, see claudeRules). Also used for a caller-supplied path that may be either.
 */
export type PathMatch = 'subpath' | 'literal' | 'entry' | 'prefix' | 'steering' | 'dep-steering' | 'worktree-guard' | 'worktree-gitdir' | 'dotgit-any';
/** Does this kind name exactly one path (`literal` or `entry`)? Every consumer but the Claude mirror treats the two alike. */
export function exactMatch(m: PathMatch): m is 'literal' | 'entry' {
  return m === 'literal' || m === 'entry';
}
/** Where the kernel makes a session's worktrees, relative to a session root (#git-verbs git.worktree.add). */
export const KERNEL_WORKTREES_REL = '.gnomon/worktrees';
export interface PolicyPath {
  path: string;
  match: PathMatch;
  /** why the deny exists (the §15.5 class) */
  class: 'keys' | 'kernel-log' | 'warpline-tokens' | 'browser-profile' | 'gnomon-home' | 'settings' | 'linked-folder' | 'git' | 'binary' | 'persistence' | 'transcripts' | 'session-env' | 'tasks' | 'worktrees' | 'root' | 'temp' | 'cache' | 'mod-state';
}

export interface SessionPolicy {
  schemaVersion: typeof SESSION_POLICY_SCHEMA;
  profile: 'session';
  denyRead: PolicyPath[];
  /**
   * M1.7 slice 2 (T-2026-10-18-010): the ONLY reads carved back out of the
   * read-denied Gnomon home — the session's own dir, the binary the kernel
   * execs from `<home>/bin`, the pinned runner copy. Never under keys/,
   * the kernel log, or another session's dir (buildSessionPolicy refuses).
   */
  allowRead: PolicyPath[];
  /** metadata only (lstat, for realpath) on the literal ancestors of allowRead inside the home; no listing, no data */
  allowReadMetadata: PolicyPath[];
  /** re-denied AFTER allowRead (belt and braces: keys + the kernel log stay unreadable whatever is allowed) */
  denyReadAlways: PolicyPath[];
  denyWrite: PolicyPath[];
  /**
   * TD-2026-10-19-814 item 1 (probe p-resume, darwin): writes carved back out of denyWrite, rendered AFTER it (last
   * match wins). Only ever `<userClaudeDir>/projects` (subpath) — Claude Code's transcripts, so `--resume` works; with
   * `claudeTranscriptScope` (T-2026-10-21-013) instead only `projects/<enc>/<uuid>.jsonl` (literal), `projects/<enc>/<uuid>`
   * and `projects/<enc>/memory` (subpath) —
   * and `<userClaudeDir>/session-env/<uuid>` (subpath) — THIS session's dir Claude Code creates before any command
   * hook runs (never the whole session-env, Aegis H1) — and only for a Claude session (`claudeTranscripts` / `claudeSessionEnv`). Never an input path: no
   * manifest or caller can name one.
   */
  allowWrite: PolicyPath[];
  /**
   * T-2026-10-23-004 (Aegis, the root fix): session file writes are DENY BY DEFAULT. The profile opens with
   * `(deny file-write*)` and allows ONLY these (rendered before denyWrite, so every deny still wins inside them): the
   * session roots (subpath; the kernel worktrees live under them), the session's temp (its TMPDIR's per-user
   * /private/var/folders/<a>/<b> dir, /private/tmp, /private/var/tmp) and the measured tool caches
   * (WRITE_CACHE_PATHS under the user home). The transcript and session-env carve-backs stay allowWrite. A policy
   * object without the field allows nothing but those carve-backs and the device files (fail closed).
   */
  writeAllow?: PolicyPath[];
  /**
   * re-denied AFTER allowWrite so the carve-back reopens nothing else: each subpath allowWrite root itself (literal — it
   * can be neither removed, renamed nor replaced; Aegis M1; a literal allow, the transcript file, is not re-denied), the
   * transcript scope's `projects` and `projects/<enc>` dirs (literal, T-2026-10-21-013), the denyWrite entries inside
   * it, and the steering regexes re-rooted at it (Aegis L3)
   */
  denyWriteAlways: PolicyPath[];
  /** why the transcript carve-back was withheld (fail closed: no allow), when `claudeTranscripts` asked for it */
  allowWriteRefused?: string;
  /** why the session-env carve-back was withheld (fail closed: no allow), when `claudeSessionEnv` asked for it */
  sessionEnvRefused?: string;
  /** v14: why the task-list carve-back was withheld (fail closed: no allow), when `claudeTasks` asked for it */
  tasksRefused?: string;
  /** TD-2026-10-27-833: why the mcpStateDir carve-back was withheld */
  mcpStateRefused?: string;
  /** T-2026-11-28-004 (#mod-mcp-relay): why the modTmpDir carve-back was withheld (absent from every session policy) */
  modTmpRefused?: string;
  /** outbound loopback connects refused to these ports (the web endpoint) */
  denyLoopbackPorts: number[];
  /** process-info on every process but self (process-info*, sysctl process lists, the sysmond lookup on macOS) */
  processInfo: 'deny-others';
  /** launcher escapes (open/osascript/lsregister on macOS; job limits on Windows) — realised by M1.7 */
  launchers: 'deny';
  /** platform-neutral deny classes (SESSION_DENY_CLASSES); mapped per platform in src/platform/session-denies.ts */
  denyClasses: SessionDenyClass[];
  /** the M1.7 step that turns this data into a platform profile */
  realisedBy: 'M1.7';
}

export interface SessionPolicyInput {
  home: string;
  cwd: string;
  worktree?: string;
  userClaudeDir: string;
  managedSettingsPaths: readonly string[];
  linkedFolders: readonly string[];
  /** the web endpoint port, or null when the endpoint is not listening */
  endpointPort: number | null;
  /** platform-specific browser profile + wrapper WebView data dirs (S29-K7) */
  browserProfileDirs?: readonly string[];
  /** `~/.claude.json` (default: beside userClaudeDir) */
  userClaudeJson?: string;
  /**
   * M1.7 (Aegis M2): the user's home — its persistence paths are write-denied
   * (PERSISTENCE_PATHS: LaunchAgents, shell rc files, git config, ~/.ssh).
   */
  userHome?: string;
  /**
   * M1.7 (Aegis H1): extra write denies the supervisor computes, ALREADY
   * resolved (a symlink's own path must stay literal: the claude binary's
   * known-location links, its realpath and its versions dir).
   */
  extraDenyWrite?: readonly PolicyPath[];
  /**
   * M1.8 slice 2 round 3 (Aegis H1, node half): the root-signed local runner. EVERY session profile — Claude
   * and local alike — denies writes to its node binary, node's install prefix (bin/ + lib/libnode) and the
   * pinned runner source dir, so no running session can swap what the next local session execs.
   */
  localRunner?: { node: string; dir: string };
  /**
   * M1.7 slice 2 (T-2026-10-18-010): what the session may READ inside the
   * read-denied Gnomon home. Each entry must sit strictly inside one of
   * HOME_READABLE_ROOTS (`sessions/<short>/…`, `bin/<file>`,
   * `runners/<tree>/…`); anything else refuses the policy (fail closed).
   */
  homeReadable?: ReadonlyArray<{ path: string; match: 'literal' | 'subpath' }>;
  /**
   * P8-D97 (Aegis M1): the memory chain (the cwd and its ancestors up to the git top-level). Each dir's `CLAUDE*`
   * (prefix) and `.claude/**` join the settings write denies, so a session cannot plant steering that a later
   * session loads (`--add-dir` memory, or an ancestor's `.claude`).
   */
  memoryDirs?: readonly string[];
  /**
   * P8-D97 (Aegis R1): the memory subtree root (the git top-level, else the cwd). Every `CLAUDE*.md` and `.claude/**`
   * below it, in any case, joins the settings write denies (`steering` match: an SBPL regex), because Claude Code
   * loads a subdirectory's CLAUDE.md lazily.
   */
  memorySubtree?: string;
  /**
   * P8-D97 (Aegis F3): every in-repo `@` import target the memory audit resolved, existing or not. Each is a
   * settings-class write-deny literal, so a session cannot plant or rewrite what an approved memory file imports.
   */
  memoryImports?: readonly string[];
  /**
   * TD-2026-10-19-814 item 1: a Claude Code session — carve `<userClaudeDir>/projects` (its transcripts) back out of
   * the `~/.claude` write deny. A flag, not a path: the carve-back is derived here and nowhere else, so nothing a
   * project supplies can widen it to another `~/.claude` path. Withheld (allowWriteRefused) when its realpath is not
   * exactly `realpath(userClaudeDir)/projects` or another write deny covers it.
   */
  claudeTranscripts?: boolean;
  /**
   * T-2026-10-21-013 (profile v13, probe p-projects-writes): narrow the transcript carve to THIS session. With it,
   * `claudeTranscripts` carves only, for each distinct `projects/<enc>` the `cwds` encode to (Claude Code's encoding:
   * every non-alphanumeric → `-`): `<enc>/<uuid>.jsonl` (literal: the transcript, appended), `<enc>/<uuid>` (subpath:
   * subagent transcripts, large tool results) and `<enc>/memory` (subpath: auto-memory, shared by every session of
   * that cwd — a stated residual). A sibling session's transcript, and any new file in `<enc>`, stay write-denied.
   * `projects`, `projects/<enc>`, `<enc>/<uuid>` and `<enc>/memory` are re-denied as entries (none can be removed,
   * renamed or swapped for a link); the supervisor pre-creates them (ensureTranscriptScope). A fork carves its NEW
   * uuid only: the old transcript is read, never written. Withheld (allowWriteRefused), all or nothing, on a
   * malformed uuid, no cwd, a relative cwd, an encoding over CLAUDE_PROJECT_ENC_MAX (Claude Code is believed to shorten longer names; unmeasured), any
   * path resolving anywhere but its own place under `realpath(userClaudeDir)/projects`, or another deny covering it.
   * Absent (win32; a caller with no uuid): the whole `projects` carve as before.
   */
  claudeTranscriptScope?: { uuid: string; cwds: readonly string[] };
  /**
   * T-2026-10-21 (hooks fix; Aegis H1/M1 rework): the backend session uuid (`--session-id` / `--resume`) of a Claude
   * Code session — carve ONLY `<userClaudeDir>/session-env/<uuid>` back out of the `~/.claude` write deny. Claude Code
   * creates `session-env/<session-id>/` before it runs ANY command hook; with it denied, every hook fails with
   * `EPERM mkdir`. Not a path: a uuid, checked against a strict lowercase RFC 4122 shape, so it can never name
   * `..`, a separator or a sibling. Writing another session's dir would let this session plant that session's
   * CLAUDE_ENV_FILE, which Claude Code sources as shell before its Bash commands (the user's unsandboxed Claude Code
   * included) — so siblings stay denied. `session-env` and `session-env/<uuid>` are both re-denied as entries (neither
   * can be removed, renamed or swapped for a link). Withheld (sessionEnvRefused) on a malformed uuid, when the dir's
   * realpath is not exactly `realpath(userClaudeDir)/session-env/<uuid>`, or another write deny covers it.
   */
  claudeSessionEnv?: string;
  /**
   * Session profile v14 (probe p-tasks-writes, Claude Code 2.1.333): the backend session uuid of a darwin Claude
   * session — carve ONLY `<userClaudeDir>/tasks/<uuid>` back out of the `~/.claude` write deny. TaskCreate /
   * TaskUpdate / TaskList (TodoWrite's replacement) keep the session's task list in `tasks/<session-id>/` (`.lock`,
   * `.highwatermark`, `<n>.json`); denied, every task call failed with ENOENT on `.lock`. Same shape and rules as
   * `claudeSessionEnv`: a strict uuid, `tasks` and `tasks/<uuid>` re-denied as entries, siblings stay denied, withheld
   * (tasksRefused) on a malformed uuid, a realpath anywhere but `realpath(userClaudeDir)/tasks/<uuid>`, or another
   * deny covering it. The supervisor passes it only after `claudeTasksInput` pre-created both dirs (transcript-dir.ts).
   */
  claudeTasks?: string;
  /**
   * #git-verbs (T-2026-10-23-002): the session may work in kernel-made worktrees under `<root>/.gnomon/worktrees/<name>`
   * (git.worktree.add runs outside the sandbox). Ordinary files there stay writable (they are under the root); what
   * steers Claude or git there is write-denied: `<root>/.gnomon` and W as entries (never renamed or removed), each
   * worktree's own entry, `.git` pointer and `.mcp.json` (worktree-guard), every CLAUDE*.md and `.claude/**` below W
   * (steering), and each worktree git dir's entry, commondir, gitdir and config.worktree (worktree-gitdir). The common
   * dir's hooks, config and info stay denied as for any root.
   */
  kernelWorktrees?: boolean;
  /** T-2026-10-23-004 / Aegis round 2 M1: the session's TMPDIR — only its own realpath is writable (a Gnomon-made dir for a Claude session) */
  tmpdir?: string;
  /**
   * TD-2026-10-27-833: the first-party Paradigm MCP's own profile only — its per-session global dir
   * `<home>/sessions/<x>-pg` (kernel-made, empty at open, removed at exit) is carved back WRITABLE after the home
   * deny (re-denied as entries: never removed, renamed or swapped). Any other path (or a realpath elsewhere) is withheld
   * (mcpStateRefused) and the server then cannot write its global state.
   */
  mcpStateDir?: string;
  /** TD-2026-10-27-833: extra READ denies (the staged Paradigm's profile: the user's real ~/.paradigm, ~/.conductor) */
  extraDenyRead?: readonly PolicyPath[];
  /**
   * T-2026-11-28-004 (#mod-mcp-relay, Aegis condition 4): a `mod-mcp` server's write roots (realpaths the kernel pinned
   * and re-checked at spawn). Each is appended to writeAllow (class mod-state), so every deny still wins; each is
   * re-denied as an entry (never removed, renamed or swapped) and gets the session roots' full git deny set. Never set
   * for a session's own policy, so session policyHash values do not change.
   */
  modWriteRoots?: readonly string[];
  /** #mod-mcp-relay (Aegis addendum 5): an extended server's own TMPDIR `<home>/sessions/<x>-mt<n>` (write carve-back) */
  modTmpDir?: string;
  /** Aegis round 2 H: the session's Gnomon-made tool cache dir (SESSION_CACHE_ENV); writable */
  sessionCache?: string;
  /**
   * Aegis round 3 M (measured, probe p10m-write-allow): Claude Code writes its task outputs under
   * /private/tmp/claude-<uid>/<encoded cwd>/<session uuid>/, a tree the human's own unsandboxed Claude Code shares. The
   * whole /private/tmp/claude-<uid> is write-denied and only this session's subtree is carved back (re-denied as entries,
   * so it is never removed or swapped); the supervisor makes its parents first. Absent ⇒ the whole tree stays denied.
   */
  claudeTmp?: { uid: number; uuid: string; cwds: readonly string[] };
  /** TEST RIG ONLY (the supervisor passes it only with allowScripts): the fake claude's own dir, where it writes its trace */
  testWriteAllow?: readonly string[];
}

/**
 * T-2026-10-23-004: the tool caches under the user home a session may write (deny-by-default writes). MEASURED, not
 * guessed: what Claude Code and an `npm install` in a root wrote under the profile (test/session-sandbox.test.ts,
 * probes/p10m-write-allow). Anything else under the home stays denied; add one only when measured, narrowly.
 */
export const WRITE_CACHE_PATHS: readonly string[] = Object.freeze([]);
/**
 * Aegis round 2 H (T-2026-10-23-004): a session never writes the human's own tool caches (~/.npm/_npx is run unsandboxed
 * by the human's npx). Each session gets a Gnomon-made cache per repo (SESSION_CACHE_ENV points the tools at it,
 * `sessionCache` is its write allow) and a Gnomon-made 0700 TMPDIR (`tmpdir`), both made by the supervisor.
 */
export const SESSION_CACHE_ENV: Readonly<Record<string, string>> = Object.freeze({ npm_config_cache: 'npm', NPM_CONFIG_CACHE: 'npm', XDG_CACHE_HOME: 'xdg', PIP_CACHE_DIR: 'pip', GOCACHE: 'go-build', GOMODCACHE: 'go-mod', BUN_INSTALL_CACHE_DIR: 'bun' });
/** Aegis round 2 M6: credential stores a session can neither read nor write (subpath / literal / prefix, under the user home). */
export const CREDENTIAL_READ_DENY: ReadonlyArray<{ rel: string; match: PathMatch }> = Object.freeze([
  { rel: '.ssh', match: 'subpath' },
  { rel: '.aws', match: 'subpath' },
  { rel: '.config/gh', match: 'subpath' },
  { rel: '.netrc', match: 'literal' },
  { rel: '.git-credentials', match: 'literal' },
  { rel: '.docker/config.json', match: 'literal' },
  { rel: '.kube', match: 'subpath' },
  { rel: '.gnupg', match: 'subpath' },
  { rel: '.config/gcloud', match: 'subpath' },
  { rel: '.azure', match: 'subpath' },
  { rel: '.pypirc', match: 'literal' },
  { rel: '.cargo/credentials', match: 'prefix' },
]);
/** T-2026-10-23-004: the shared temp dirs every session may write. */
export const WRITE_TEMP_PATHS: readonly string[] = Object.freeze(['/private/tmp', '/private/var/tmp']);

/** Aegis round 2 M1: the TMPDIR a session may write is exactly its realpath (never the per-user /private/var/folders parent). */
export function userTempRoot(tmpdir: string): string {
  return realpathHost(tmpdir).replace(/\/+$/, '') || '/';
}

/** The one write carve-back (TD-2026-10-19-814): Claude Code's transcript dir, relative to the user Claude dir. */
export const CLAUDE_TRANSCRIPTS_REL = 'projects';
/** T-2026-10-21-013: the auto-memory dir inside a `projects/<enc>` dir (probe p-projects-writes: mkdir'd at session start). */
export const CLAUDE_MEMORY_REL = 'memory';
/** T-2026-10-21-013: the longest `projects/<enc>` name the scoped carve accepts (Claude Code is believed to shorten longer ones; unmeasured). */
export const CLAUDE_PROJECT_ENC_MAX = 200;
/** Claude Code's `projects/<enc>` name for a cwd: every character but A-Z, a-z, 0-9 becomes `-` (probe p-projects-writes). */
export function claudeProjectEnc(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, '-');
}
/** The second write carve-back: Claude Code's per-session hook environment dir, relative to the user Claude dir. */
export const CLAUDE_SESSION_ENV_REL = 'session-env';
/** v14 (probe p-tasks-writes): Claude Code's per-session task-list dir (`tasks/<session-id>/`), relative to the user Claude dir. */
export const CLAUDE_TASKS_REL = 'tasks';
/** The only session id shape the session-env carve-back accepts (lowercase RFC 4122, as `randomUUID()` mints). */
export const SESSION_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Does deny `d` cover path `p` (equal, or an ancestor for subpath / a string prefix for prefix)? Regex matches are judged by the caller. */
function covers(d: PolicyPath, p: string): boolean {
  if (exactMatch(d.match)) return d.path === p;
  if (d.match === 'prefix') return p.startsWith(d.path);
  if (d.match === 'subpath') return p === d.path || p.startsWith(d.path.endsWith(path.sep) ? d.path : d.path + path.sep);
  return false;
}

/** Is `p` at or below `root`? */
function within(p: string, root: string): boolean {
  return p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

/** The only top-level home entries a session may be granted a read under (one level below them, never the root itself). */
/** TD-2026-10-27-833: `mcp/<…>` holds the staged first-party Paradigm MCP (read by its own server's profile only). */
export const HOME_READABLE_ROOTS = Object.freeze(['sessions', 'bin', 'runners', 'mcp']);
/** TD-2026-10-27-833: the name of a session's first-party MCP state dir (`<home>/sessions/<name>`). */
export const MCP_STATE_DIR_RE = /^[A-Za-z0-9]{1,64}-pg$/;
/** T-2026-11-28-004 (#mod-mcp-relay): the name of an extended mod server's own TMPDIR (`<home>/sessions/<name>`). */
export const MOD_TMP_DIR_RE = /^[A-Za-z0-9]{1,64}-mt[0-9]{1,3}$/;
/** #paradigm-stage stagedDirName: `<safe version>-<treeSha256[:12]>`. */
export const STAGED_PARADIGM_DIR_RE = /^[A-Za-z0-9._-]{1,64}-[0-9a-f]{12}$/;

/** The kernel log files inside the home (spec §3.2; kernel-log.ts ACTIVE_DB + SEGMENTS_DIR): read-denied by name too. */
export const KERNEL_LOG_PATHS: ReadonlyArray<{ rel: string; match: PathMatch }> = Object.freeze([
  { rel: 'kernel.db', match: 'prefix' }, // kernel.db, -wal, -shm, -journal
  { rel: 'log', match: 'subpath' }, // log/segments/**, quarantine
]);

/** The write denies for the local runner's node install and source dir (realpath'd; a prefix that is /, the user home or above it narrows to node's own dir). */
export function localRunnerDenies(r: { node: string; dir: string }, userHome?: string): PolicyPath[] {
  const node = realpathHost(r.node);
  // POSIX: <prefix>/bin/node, so the prefix (bin/ + lib/) is two up. Windows: node.exe sits at the top of its install
  // dir (Program Files/nodejs/node.exe) beside its DLLs: the prefix is that dir, never Program Files itself (keyed on the
  // layout, a node.exe outside a bin/ dir, not on the platform: a POSIX-layout node under a drive path stays two up)
  const winLayout = path.basename(node).toLowerCase() === 'node.exe' && path.basename(path.dirname(node)).toLowerCase() !== 'bin';
  let prefix = winLayout ? path.dirname(node) : path.dirname(path.dirname(node));
  // Homebrew (Aegis): node loads sibling kegs' dylibs via <prefix>/opt/*/lib (libuv, llhttp, ada-url, simdjson, …),
  // so a Cellar node denies the WHOLE Homebrew prefix — the parent of `Cellar` (/opt/homebrew, /usr/local,
  // /home/linuxbrew/.linuxbrew) — covering Cellar/, opt/ and lib/. Consequence: sessions cannot brew install/upgrade.
  const parts = node.split(path.sep);
  const cellar = parts.lastIndexOf('Cellar');
  if (cellar > 0) prefix = parts.slice(0, cellar).join(path.sep) || path.sep;
  const uh = userHome ? realpathHost(userHome) : null;
  const above = (a: string, b: string): boolean => a === b || b.startsWith(a.endsWith(path.sep) ? a : a + path.sep);
  if (prefix === path.parse(prefix).root || (uh && above(prefix, uh))) prefix = path.dirname(node);
  return [
    { path: node, match: 'literal', class: 'binary' },
    { path: prefix, match: 'subpath', class: 'binary' },
    { path: realpathHost(r.dir), match: 'subpath', class: 'binary' },
  ];
}

/** Aegis M2: user persistence paths a session may not write (relative to the user's home). */
export const PERSISTENCE_PATHS: ReadonlyArray<{ rel: string; match: PathMatch }> = Object.freeze([
  { rel: 'Library/LaunchAgents', match: 'subpath' },
  { rel: '.zshrc', match: 'literal' },
  { rel: '.zprofile', match: 'literal' },
  { rel: '.zshenv', match: 'literal' },
  { rel: '.zlogin', match: 'literal' },
  { rel: '.bashrc', match: 'literal' },
  { rel: '.bash_profile', match: 'literal' },
  { rel: '.profile', match: 'literal' },
  { rel: '.bash_login', match: 'literal' },
  { rel: '.zlogout', match: 'literal' },
  { rel: '.config/fish', match: 'subpath' },
  { rel: '.gitconfig', match: 'literal' },
  { rel: '.config/git', match: 'subpath' },
  { rel: '.ssh', match: 'subpath' },
  // Aegis M4 (T-2026-10-23-002): gh's sign-in and config (hosts.yml) — the kernel's repo.create runs gh with them
  { rel: '.config/gh', match: 'subpath' },
  // Aegis M (TD-2026-10-21-077): ~/.local/bin is on every session's PATH ahead of /usr/bin — a planted `ls`/`git`
  // there would run in a later session's auto-passed read-only command with no card
  { rel: '.local/bin', match: 'subpath' },
  // 8.2.4 chunk B0 (Aegis, T-2026-11-29-009): package-manager and fetch-tool configs a later command reads with the
  // human's trust (a registry, a proxy, a script hook, a credential helper, an env loader): never session-writable
  { rel: '.npmrc', match: 'literal' },
  { rel: '.yarnrc', match: 'literal' },
  { rel: '.yarnrc.yml', match: 'literal' },
  { rel: '.bunfig.toml', match: 'literal' },
  { rel: '.cargo/config', match: 'literal' },
  { rel: '.cargo/config.toml', match: 'literal' },
  { rel: '.config/pip', match: 'subpath' },
  { rel: '.pip', match: 'subpath' },
  { rel: '.gemrc', match: 'literal' },
  { rel: '.curlrc', match: 'literal' },
  { rel: '.wgetrc', match: 'literal' },
  { rel: '.config/direnv', match: 'subpath' },
]);

/** A path whose symlinks cannot be followed to an answer (a loop, too many hops, a component that cannot be lstat'd, or a spent ResolveSteps). */
export class UnresolvablePath extends Error {}

/**
 * The most file-system steps the kernel spends on finding where ONE request's paths lead, over every form of them and
 * both resolvers. Why this number (T-2026-12-22-002, measured on an M-series Mac): a request walks each path about six
 * times, so a plain path as deep as macOS can open (1024 bytes, about 475 one-letter folders) takes under 3000 steps
 * and a file in a real repo takes tens to a few hundred; a chain of long links would take 15,000 for each walk.
 */
export const RESOLVE_STEPS_MAX = 4096;

/** What is left of one request's budget. Once spent it stays spent: every later `take` throws UnresolvablePath. */
export class ResolveSteps {
  readonly #max: number;
  #used = 0;
  constructor(max: number = RESOLVE_STEPS_MAX) {
    this.#max = max;
  }
  /** steps taken so far; never more than the budget */
  get used(): number {
    return Math.min(this.#used, this.#max);
  }
  get spent(): boolean {
    return this.#used > this.#max;
  }
  take(n = 1): void {
    this.#used += n;
    if (this.#used > this.#max) throw new UnresolvablePath('too many file-system steps to resolve the path');
  }
}

/** The lstat failures after which no realpath call on this path, or on a longer one, can succeed. */
const NOTHING_THERE = new Set(['ENOENT', 'ENOTDIR', 'EACCES', 'ELOOP', 'ENAMETOOLONG']);

interface LinkWalk {
  /** how many leading components of the path exist, each link among them followed to something that exists */
  existing: number;
  /** can realpath succeed on no prefix longer than `existing`? False where it may see more than lstat and readlink show */
  sure: boolean;
  /** where a write to the path lands; past the first missing component, text */
  lands: string;
  /** why the walk could not go on (`lands` is then no answer) */
  stop?: UnresolvablePath;
}

/** ONE forward walk of an absolute, normalised path: an lstat for each component, a readlink for each link. Throws only when `steps` is spent. */
function walkLinks(abs: string, steps: ResolveSteps): LinkWalk {
  const { root } = path.parse(abs);
  const names = abs.slice(root.length).split(path.sep).filter((x) => x !== '' && x !== '.');
  const queue = [...names].reverse(); // the next one last; a link's target goes on top of what is left of the path
  let cur = root;
  let hops = 0;
  let missing = false;
  let taken = 0; // components of the path itself taken off the queue
  let existing = 0;
  let sure = true;
  const below = (seg: string): string => (cur.endsWith(path.sep) ? cur + seg : cur + path.sep + seg);
  while (queue.length) {
    if (queue.length === names.length - taken) {
      if (!missing) existing = taken;
      taken++;
    }
    const seg = queue.pop()!;
    if (seg === '..') {
      cur = path.dirname(cur);
      continue;
    }
    const next = below(seg);
    if (missing) {
      cur = next;
      continue;
    }
    let st: fs.Stats;
    steps.take();
    try {
      st = fs.lstatSync(next);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? 'error';
      // Not sure: win32, where a link may lead where its text does not say (a volume mount point); and right below a
      // dot name in the root, for macOS, where realpath sees through `/.NOFOLLOW` in any letters and lstat only in its own
      sure &&= NOTHING_THERE.has(code) && (path.sep === '/' || (hops === 0 && code === 'ENOENT')) && !/^(?:\/\.[^/]+)+$/.test(cur);
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        missing = true;
        cur = next;
        continue;
      }
      return { existing, sure, lands: next, stop: new UnresolvablePath(`cannot lstat ${next}: ${code}`) };
    }
    if (!st.isSymbolicLink()) {
      cur = next;
      continue;
    }
    if (++hops > 40) return { existing, sure: sure && path.sep === '/', lands: next, stop: new UnresolvablePath(`too many symlinks at ${next}`) };
    let target: string;
    steps.take();
    try {
      target = fs.readlinkSync(next);
    } catch (e) {
      return { existing, sure: false, lands: next, stop: new UnresolvablePath(`cannot readlink ${next}: ${(e as NodeJS.ErrnoException).code ?? 'error'}`) };
    }
    if (target.includes('\ufffd')) sure = false; // bytes that are no text: the OS follows them, this walk cannot
    const t = path.parse(target);
    if (t.root) cur = path.resolve(t.root);
    // a backslash is a separator on win32 only: elsewhere it is a character of a name
    queue.push(...target.slice(t.root.length).split(path.sep === '/' ? '/' : /[\\/]+/).filter((x) => x !== '' && x !== '.').reverse());
  }
  return { existing: missing ? existing : names.length, sure, lands: cur };
}

/**
 * Realpath the longest existing prefix of `p` and append the rest. One forward walk finds that prefix, then realpath
 * is asked for it (it alone gives the names as they are on the disk). Where realpath refuses what the walk found (more
 * links than it follows, a path too long for it), or the walk was not sure, the prefixes are tried one by one, longest
 * first. Each realpath call is charged as the walk it repeats. Throws UnresolvablePath when `steps` is spent, and for
 * no other reason: a caller that says nothing gets the bound of a path an AGENT chose. For a path the host or the
 * policy chose, `realpathHost`.
 */
export function realpathLoose(p: string, steps: ResolveSteps = new ResolveSteps()): string {
  const abs = path.resolve(p);
  const { root } = path.parse(abs);
  const names = abs.slice(root.length).split(path.sep).filter((x) => x !== '');
  const before = steps.used;
  const walk = walkLinks(abs, steps);
  const walked = steps.used - before;
  for (let n = walk.sure ? walk.existing : names.length; n >= 0; n--) {
    steps.take(Math.max(walked, n, 1));
    try {
      const real = fs.realpathSync.native(root + names.slice(0, n).join(path.sep));
      return n < names.length ? path.join(real, ...names.slice(n)) : real;
    } catch {
      /* one folder up */
    }
  }
  return abs;
}

/** `realpathLoose` with no budget, so it never throws: for building a policy or a profile, which must not fail. Most of those paths are the
 * host's or the human's own; an import target of a repo's memory files (repo-context.ts) is the repo's, and has no bound here. Never for a path a tool call names. */
export function realpathHost(p: string): string {
  return realpathLoose(p, new ResolveSteps(Infinity));
}

/**
 * Aegis H1 (run modes): the path a WRITE to `p` actually lands on. Unlike realpathLoose, a DANGLING symlink is
 * followed (readlink, textually, as the OS does when it creates the target), so `scripts/x -> ../.git/hooks/pre-commit`
 * resolves to the hook, not to `scripts/x`. Components past the first missing one are appended as text. Throws
 * UnresolvablePath on a loop (more than 40 hops), on an lstat/readlink failure other than ENOENT/ENOTDIR, or when
 * `steps` is spent — the caller treats that as denied/carded, never as a plain name.
 */
export function realpathFollow(p: string, steps: ResolveSteps = new ResolveSteps()): string {
  const walk = walkLinks(path.resolve(p), steps);
  if (walk.stop) throw walk.stop;
  return walk.lands;
}

function uniq(list: PolicyPath[]): PolicyPath[] {
  const seen = new Map<string, PolicyPath>();
  for (const p of list) seen.set(`${p.match}\u0000${p.path}`, p);
  return [...seen.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.match < b.match ? -1 : 1));
}

export function buildSessionPolicy(inp: SessionPolicyInput): SessionPolicy {
  const P = (p: string, match: PathMatch, cls: PolicyPath['class']): PolicyPath => ({ path: realpathHost(p), match, class: cls });
  const home = inp.home;
  const roots = [inp.cwd, ...(inp.worktree ? [inp.worktree] : [])];
  const keys: PolicyPath[] = [
    P(path.join(home, 'keys'), 'subpath', 'keys'),
    P(path.join(home, 'warpline'), 'subpath', 'keys'),
    P(path.join(home, 'link'), 'subpath', 'keys'),
    P(path.join(home, 'head'), 'literal', 'keys'),
    ...roots.flatMap((r) => [
      P(path.join(r, '.warpline', 'keys'), 'subpath', 'warpline-tokens'),
      P(path.join(r, '.warpline', 'daemon-tokens.jsonl'), 'literal', 'warpline-tokens'),
      P(path.join(r, '.warpline', 'daemon', 'mcp-tokens.json'), 'literal', 'warpline-tokens'),
      P(path.join(r, '.warpline', 'daemon', 'mcp.token'), 'literal', 'warpline-tokens'),
    ]),
  ];
  const browsers = (inp.browserProfileDirs ?? []).map((d) => P(d, 'subpath', 'browser-profile'));
  const settings: PolicyPath[] = [
    P(path.join(home), 'subpath', 'gnomon-home'),
    P(inp.userClaudeDir, 'subpath', 'settings'),
    P(inp.userClaudeJson ?? defaultClaudeJson(inp.userClaudeDir), 'literal', 'settings'),
    ...inp.managedSettingsPaths.map((m) => P(m, 'literal', 'settings')),
    ...[...roots, ...(inp.memoryDirs ?? [])].flatMap((r) => [P(path.join(r, '.claude'), 'subpath', 'settings'), P(path.join(r, 'CLAUDE'), 'prefix', 'settings')]),
    ...(inp.memorySubtree ? [P(inp.memorySubtree, 'steering', 'settings')] : []),
    // an import target is whatever the memory file names (a file, a directory, or nothing yet): an `entry`, never a `literal`
    ...(inp.memoryImports ?? []).map((t) => P(t, 'entry', 'settings')),
  ];
  // T-2026-10-18-010: the WHOLE Gnomon home is read-denied (keys, the kernel log, other sessions, the device key,
  // the pin, generated plugins…); the session's own reads are carved back explicitly and checked here
  const homeReal = realpathHost(home);
  const kernelLog = KERNEL_LOG_PATHS.map((x) => P(path.join(home, x.rel), x.match, 'kernel-log'));
  const allowRead: PolicyPath[] = [];
  const meta = new Set<string>();
  for (const a of inp.homeReadable ?? []) {
    if (a.match !== 'literal' && a.match !== 'subpath') throw new TypeError(`#manifest-loader: homeReadable match must be literal|subpath, got ${String(a.match)}`);
    const real = realpathHost(a.path);
    const rel = path.relative(homeReal, real);
    const parts = rel.split(path.sep);
    // Aegis (staged Paradigm, low): `mcp/` is readable ONLY as mcp/first-party/paradigm/<version>-<treeSha12>[/…]
    const mcpBad = parts[0] === 'mcp' && !(parts.length >= 4 && parts[1] === 'first-party' && parts[2] === 'paradigm' && STAGED_PARADIGM_DIR_RE.test(parts[3]!));
    if (!rel || path.isAbsolute(rel) || parts[0] === '..' || parts.length < 2 || !HOME_READABLE_ROOTS.includes(parts[0]!) || mcpBad || parts.some((x) => x === '' || x === '.' || x === '..')) {
      throw new TypeError(`#manifest-loader: a session may read only inside ${HOME_READABLE_ROOTS.map((r) => `${r}/<x>`).join(', ')} of the Gnomon home (got ${JSON.stringify(rel)})`);
    }
    allowRead.push({ path: real, match: a.match, class: 'gnomon-home' });
    for (let i = 0; i < parts.length; i++) meta.add(path.join(homeReal, ...parts.slice(0, i))); // the home itself and every ancestor below it
  }
  const linked = inp.linkedFolders.map((f) => P(f, 'subpath', 'linked-folder'));
  const persistence = inp.userHome ? PERSISTENCE_PATHS.map((x) => P(path.join(inp.userHome!, ...x.rel.split('/')), x.match, 'persistence')) : [];
  const extra = [...(inp.extraDenyWrite ?? []), ...(inp.localRunner ? localRunnerDenies(inp.localRunner, inp.userHome) : [])].map((x) => ({ ...x }));
  const gitDirs = roots.flatMap((r) => {
    const d = resolveGitDirs(r);
    return [...new Set([path.join(r, '.git'), ...(d ? [d.gitDir, d.commonDir] : [])])];
  });
  // Aegis H1/M3 (T-2026-10-23-002): also each git dir's commondir (where its config lives), remotes/ and branches/ (legacy
  // remote definitions git reads beside the config), and every root's own `.git` entry as a literal, existing or not
  // (never renamed, replaced or created by the session: `mv .git .git2`, a planted gitfile)
  // #mod-mcp-relay: each write root gets exactly the session roots' git deny set, plus its own literal
  const modRoots = (inp.modWriteRoots ?? []).map((r) => realpathHost(r));
  const modGitDirs = modRoots.flatMap((r) => {
    const d = resolveGitDirs(r);
    return [...new Set([path.join(r, '.git'), ...(d ? [d.gitDir, d.commonDir] : [])])];
  });
  const modGit: PolicyPath[] = [
    ...modGitDirs.flatMap((g) => [P(path.join(g, 'hooks'), 'subpath', 'git'), P(path.join(g, 'config'), 'literal', 'git'), P(path.join(g, 'info'), 'subpath', 'git'), P(path.join(g, 'commondir'), 'literal', 'git'), P(path.join(g, 'remotes'), 'subpath', 'git'), P(path.join(g, 'branches'), 'subpath', 'git')]),
    ...modRoots.flatMap((r) => [P(path.join(r, '.git'), 'entry', 'git'), P(r, 'dotgit-any', 'git'), { path: r, match: 'entry' as const, class: 'mod-state' as const }]),
  ];
  const git = [
    ...modGit,
    ...gitDirs.flatMap((g) => [P(path.join(g, 'hooks'), 'subpath', 'git'), P(path.join(g, 'config'), 'literal', 'git'), P(path.join(g, 'info'), 'subpath', 'git'), P(path.join(g, 'commondir'), 'literal', 'git'), P(path.join(g, 'remotes'), 'subpath', 'git'), P(path.join(g, 'branches'), 'subpath', 'git')]),
    ...roots.map((r) => P(path.join(r, '.git'), 'entry', 'git')),
    // Aegis round 2 M5: no `.git` entry may be created, replaced or renamed anywhere below a root
    ...roots.map((r) => P(r, 'dotgit-any', 'git')),
  ];
  // #git-verbs: kernel worktrees under each root (only the kernel creates or removes one; their steering stays denied)
  const worktrees: PolicyPath[] = !inp.kernelWorktrees
    ? []
    : [
        ...roots.flatMap((r) => {
          const w = path.join(r, ...KERNEL_WORKTREES_REL.split('/'));
          return [P(path.join(r, '.gnomon'), 'entry', 'worktrees'), P(w, 'entry', 'worktrees'), P(w, 'worktree-guard', 'worktrees'), P(w, 'steering', 'settings')];
        }),
        ...gitDirs.flatMap((g) => [P(path.join(g, 'worktrees'), 'entry', 'git'), P(path.join(g, 'worktrees'), 'worktree-gitdir', 'git')]),
      ];
  // Aegis round 3 M: the shared Claude Code temp tree, denied whole (this session's own subtree is carved back below)
  const claudeTmpRoot = inp.claudeTmp && Number.isInteger(inp.claudeTmp.uid) && inp.claudeTmp.uid >= 0 ? `/private/tmp/claude-${inp.claudeTmp.uid}` : null;
  const denyWrite = uniq([...keys, ...settings, ...linked, ...git, ...worktrees, ...persistence, ...extra, ...(claudeTmpRoot ? [{ path: claudeTmpRoot, match: 'subpath' as const, class: 'temp' as const }] : [])]);
  // T-2026-10-23-004: the deny-by-default write allowlist (every deny above is rendered AFTER it)
  const writeAllow = uniq([
    ...roots.map((r) => P(r, 'subpath', 'root')),
    ...WRITE_TEMP_PATHS.map((t) => P(t, 'subpath', 'temp')),
    ...(inp.tmpdir ? [{ path: userTempRoot(inp.tmpdir), match: 'subpath' as const, class: 'temp' as const }] : []),
    ...(inp.userHome ? WRITE_CACHE_PATHS.map((c) => P(path.join(inp.userHome!, ...c.split('/')), 'subpath', 'cache')) : []),
    ...(inp.sessionCache ? [P(inp.sessionCache, 'subpath', 'cache')] : []),
    ...(inp.testWriteAllow ?? []).map((t) => P(t, 'subpath', 'temp')),
    ...modRoots.map((r): PolicyPath => ({ path: r, match: 'subpath', class: 'mod-state' })),
  ]);
  // TD-2026-10-19-814 item 1: the transcript carve-back. Fail closed (no allow) when ~/.claude/projects is a link
  // elsewhere, or any write deny other than the user Claude dir's own subpath (and the steering regexes, which match
  // `.claude` dirs anywhere) covers it — the allow must reopen exactly ~/.claude/projects and nothing else.
  const allowWrite: PolicyPath[] = [];
  const claudeReal = realpathHost(inp.userClaudeDir);
  /** One `~/.claude/<rel>` carve-back: the allowed path, or why it is withheld (fail closed). */
  const carve = (rel: string, cls: PolicyPath['class'], what: string): string | undefined => {
    const want = path.join(claudeReal, rel);
    const real = realpathHost(path.join(inp.userClaudeDir, rel));
    const other = denyWrite.filter((d) => d.match !== 'steering' && d.match !== 'dep-steering' && !(d.match === 'subpath' && d.path === claudeReal) && covers(d, real));
    if (real !== want) return `${what} dir resolves outside the user Claude dir (${real})`;
    if (other.length) return `${what} dir is covered by another write deny (${other.map((d) => `${d.class}:${d.match}:${d.path}`).join(', ')})`;
    allowWrite.push({ path: real, match: 'subpath', class: cls });
    return undefined;
  };
  // T-2026-10-21-013: the scoped transcript carve (all or nothing) and the dirs it literal-denies after the allow
  const transcriptGuards: PolicyPath[] = [];
  const carveTranscriptScope = (scope: { uuid: string; cwds: readonly string[] }): string | undefined => {
    if (!SESSION_UUID_RE.test(scope.uuid)) return `transcript uuid is not a lowercase RFC 4122 uuid (${JSON.stringify(scope.uuid).slice(0, 60)})`;
    if (!scope.cwds.length || scope.cwds.some((c) => typeof c !== 'string' || !path.isAbsolute(c))) return 'transcript scope needs at least one absolute cwd';
    const encs = [...new Set(scope.cwds.map(claudeProjectEnc))];
    const long = encs.find((e) => e.length > CLAUDE_PROJECT_ENC_MAX);
    if (long) return `the cwd encodes to a projects dir name over ${CLAUDE_PROJECT_ENC_MAX} characters (${long.length})`;
    const projectsWant = path.join(claudeReal, CLAUDE_TRANSCRIPTS_REL);
    if (realpathHost(path.join(inp.userClaudeDir, CLAUDE_TRANSCRIPTS_REL)) !== projectsWant) return `transcript dir resolves outside the user Claude dir (${realpathHost(path.join(inp.userClaudeDir, CLAUDE_TRANSCRIPTS_REL))})`;
    const allows: PolicyPath[] = [];
    const guards: PolicyPath[] = [{ path: projectsWant, match: 'entry', class: 'transcripts' }];
    for (const enc of encs) {
      const parts: Array<{ rel: string[]; match: PathMatch }> = [
        { rel: [enc], match: 'literal' },
        { rel: [enc, `${scope.uuid}.jsonl`], match: 'literal' },
        { rel: [enc, scope.uuid], match: 'subpath' },
        { rel: [enc, CLAUDE_MEMORY_REL], match: 'subpath' },
      ];
      for (const x of parts) {
        const want = path.join(projectsWant, ...x.rel);
        const real = realpathHost(path.join(inp.userClaudeDir, CLAUDE_TRANSCRIPTS_REL, ...x.rel));
        if (real !== want) return `transcript path ${x.rel.join('/')} resolves outside its place under the user Claude dir (${real})`;
        const other = denyWrite.filter((d) => d.match !== 'steering' && d.match !== 'dep-steering' && !(d.match === 'subpath' && d.path === claudeReal) && covers(d, real));
        if (other.length) return `transcript path ${x.rel.join('/')} is covered by another write deny (${other.map((d) => `${d.class}:${d.match}:${d.path}`).join(', ')})`;
        if (x.rel.length === 1) guards.push({ path: want, match: 'entry', class: 'transcripts' });
        else allows.push({ path: want, match: x.match, class: 'transcripts' });
      }
    }
    allowWrite.push(...allows);
    transcriptGuards.push(...guards);
    return undefined;
  };
  const allowWriteRefused = !inp.claudeTranscripts ? undefined : inp.claudeTranscriptScope ? carveTranscriptScope(inp.claudeTranscriptScope) : carve(CLAUDE_TRANSCRIPTS_REL, 'transcripts', 'transcript');
  // TD-2026-10-27-833: the staged Paradigm server's per-session global dir (strict shape; realpath must be exactly it)
  let mcpStateRefused: string | undefined;
  if (inp.mcpStateDir !== undefined) {
    const want = path.join(homeReal, 'sessions', path.basename(inp.mcpStateDir));
    const real = realpathHost(inp.mcpStateDir);
    if (!MCP_STATE_DIR_RE.test(path.basename(inp.mcpStateDir))) mcpStateRefused = 'the MCP state dir name is not <x>-pg';
    else if (real !== want) mcpStateRefused = `the MCP state dir resolves outside <home>/sessions (${real})`;
    else allowWrite.push({ path: real, match: 'subpath', class: 'cache' });
  }
  // #mod-mcp-relay (Aegis addendum 5): an extended server's own TMPDIR (strict shape; realpath must be exactly it)
  let modTmpRefused: string | undefined;
  if (inp.modTmpDir !== undefined) {
    const want = path.join(homeReal, 'sessions', path.basename(inp.modTmpDir));
    const real = realpathHost(inp.modTmpDir);
    if (!MOD_TMP_DIR_RE.test(path.basename(inp.modTmpDir))) modTmpRefused = 'the mod-mcp temp dir name is not <x>-mt<n>';
    else if (real !== want) modTmpRefused = `the mod-mcp temp dir resolves outside <home>/sessions (${real})`;
    else allowWrite.push({ path: real, match: 'subpath', class: 'temp' });
  }
  // Aegis round 3 M: this session's own Claude Code temp subtree (a strict uuid; each cwd as Claude Code encodes it)
  if (claudeTmpRoot && SESSION_UUID_RE.test(inp.claudeTmp!.uuid)) {
    for (const c of new Set(inp.claudeTmp!.cwds)) allowWrite.push({ path: path.join(claudeTmpRoot, c.replace(/[^A-Za-z0-9]/g, '-'), inp.claudeTmp!.uuid), match: 'subpath', class: 'temp' });
  }
  // the session-env carve-back follows the transcript one (same fail-closed rules, same entry re-deny of the allowed
  // dir below) but is scoped to THIS session's uuid (Aegis H1): never session-env itself, never a sibling
  const sessionEnvUuid = inp.claudeSessionEnv;
  const sessionEnvRefused =
    sessionEnvUuid === undefined ? undefined
    : !SESSION_UUID_RE.test(sessionEnvUuid) ? `session-env uuid is not a lowercase RFC 4122 uuid (${JSON.stringify(sessionEnvUuid).slice(0, 60)})`
    : realpathHost(path.join(inp.userClaudeDir, CLAUDE_SESSION_ENV_REL)) !== path.join(claudeReal, CLAUDE_SESSION_ENV_REL) ? 'session-env dir resolves outside the user Claude dir'
    : carve(path.join(CLAUDE_SESSION_ENV_REL, sessionEnvUuid), 'session-env', 'session-env');
  // v14: the task-list carve-back, the session-env rules (this session's tasks/<uuid> only; tasks itself re-denied below)
  const tasksUuid = inp.claudeTasks;
  const tasksRefused =
    tasksUuid === undefined ? undefined
    : !SESSION_UUID_RE.test(tasksUuid) ? `tasks uuid is not a lowercase RFC 4122 uuid (${JSON.stringify(tasksUuid).slice(0, 60)})`
    : realpathHost(path.join(inp.userClaudeDir, CLAUDE_TASKS_REL)) !== path.join(claudeReal, CLAUDE_TASKS_REL) ? 'tasks dir resolves outside the user Claude dir'
    : carve(path.join(CLAUDE_TASKS_REL, tasksUuid), 'tasks', 'tasks');
  // Aegis M1: the carve-back root itself is re-denied (literal): its children match on their own paths, so transcripts
  // are still written, but `projects` cannot be removed, renamed or swapped for a link (a link there would redirect
  // the user's own unsandboxed Claude Code). Aegis L3: a steering regex whose root holds the carve-back is re-rooted
  // AT it (the original regex would also match `~/.claude` itself and re-close the whole allow); one rooted inside it
  // is re-denied as is. The supervisor creates `projects` before the spawn, so the literal never names a missing dir.
  const steeringAgain = denyWrite.flatMap((d) =>
    d.match !== 'steering' ? [] : allowWrite.filter((a) => a.match === 'subpath').flatMap((a): PolicyPath[] => (within(a.path, d.path) ? [{ path: a.path, match: 'steering', class: d.class }] : within(d.path, a.path) ? [d] : [])),
  );
  const denyWriteAlways = uniq([
    ...allowWrite.filter((a) => a.match === 'subpath').map((a): PolicyPath => ({ path: a.path, match: 'entry', class: a.class })),
    // T-2026-10-21-013: the scoped transcript carve's `projects` and `projects/<enc>` dirs (never removed, renamed or swapped)
    ...transcriptGuards,
    // Aegis M1: the session-env dir itself stays a literal deny too (it cannot be removed, renamed or swapped)
    ...(allowWrite.some((a) => a.class === 'session-env') ? [{ path: path.join(claudeReal, CLAUDE_SESSION_ENV_REL), match: 'entry' as const, class: 'session-env' as const }] : []),
    // v14: and the tasks dir (a sibling session's task list can be neither written, removed nor swapped)
    ...(allowWrite.some((a) => a.class === 'tasks') ? [{ path: path.join(claudeReal, CLAUDE_TASKS_REL), match: 'entry' as const, class: 'tasks' as const }] : []),
    ...denyWrite.filter((d) => d.match !== 'steering' && allowWrite.some((a) => d.path !== a.path && within(d.path, a.path))),
    ...steeringAgain,
  ]);
  if (inp.endpointPort !== null && !(Number.isInteger(inp.endpointPort) && inp.endpointPort > 0 && inp.endpointPort < 65536)) {
    throw new TypeError(`#manifest-loader: endpoint port must be 1..65535 or null, got ${String(inp.endpointPort)}`);
  }
  return {
    schemaVersion: SESSION_POLICY_SCHEMA,
    profile: 'session',
    denyRead: uniq([...keys, ...browsers, ...kernelLog, P(home, 'subpath', 'gnomon-home'), ...(inp.userHome ? CREDENTIAL_READ_DENY.map((c) => P(path.join(inp.userHome!, ...c.rel.split('/')), c.match, 'keys')) : []), ...(inp.memorySubtree ? [P(inp.memorySubtree, 'dep-steering', 'settings')] : []), ...(inp.extraDenyRead ?? [])]),
    allowRead: uniq(allowRead),
    allowReadMetadata: uniq([...meta].map((m) => ({ path: m, match: 'entry' as const, class: 'gnomon-home' as const }))),
    denyReadAlways: uniq([...keys.filter((k) => k.class === 'keys'), ...kernelLog]),
    denyWrite,
    allowWrite,
    denyWriteAlways,
    writeAllow,
    ...(allowWriteRefused ? { allowWriteRefused } : {}),
    ...(sessionEnvRefused ? { sessionEnvRefused } : {}),
    ...(tasksRefused ? { tasksRefused } : {}),
    ...(mcpStateRefused ? { mcpStateRefused } : {}),
    ...(modTmpRefused ? { modTmpRefused } : {}),
    denyLoopbackPorts: inp.endpointPort === null ? [] : [inp.endpointPort],
    processInfo: 'deny-others',
    launchers: 'deny',
    denyClasses: SESSION_DENY_CLASSES.filter((c) => c !== 'loopback:endpoint-port' || inp.endpointPort !== null),
    realisedBy: 'M1.7',
  };
}

/** git's own test of a git dir (setup.c is_git_directory, the part the file system shows): a HEAD file, objects/ and refs/ dirs. */
function looksLikeGitDir(dir: string): boolean {
  try {
    return fs.statSync(path.join(dir, 'HEAD')).isFile() && fs.statSync(path.join(dir, 'objects')).isDirectory() && fs.statSync(path.join(dir, 'refs')).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Every git dir of the session roots, realpath'd and de-duplicated, for the auto-edits pass (auto-edits.ts `git-dir`,
 * Aegis gate E F1): each root's gitDir and commonDir (resolveGitDirs: `<root>/.git`, a `.git` file followed, so a
 * `--separate-git-dir` and a linked worktree's git dirs are here), and a root that is itself a git dir (a bare
 * repository opened as the session root: HEAD, objects/ and refs/ at its top). The gate-class rule knows a git dir only
 * by the NAME `.git`; these are the ones with another name. Read from the file system, no subprocess; the supervisor
 * calls it once per spawn.
 */
export function sessionGitDirs(roots: readonly string[]): string[] {
  const out = new Set<string>();
  for (const r of roots) {
    const d = resolveGitDirs(r);
    if (d) for (const g of [d.gitDir, d.commonDir]) out.add(realpathHost(g));
    if (looksLikeGitDir(r)) out.add(realpathHost(r));
  }
  return [...out];
}

export function policyHash(p: SessionPolicy): string {
  return `sha256:${createHash('sha256').update(canonicalJson(p), 'utf8').digest('hex')}`;
}

/** The Claude globs of the two regex kinds (both common spellings: Claude Code's glob matching may be case-sensitive). */
const STEERING_GLOBS = Object.freeze(['**/CLAUDE*.md', '**/claude*.md', '**/.claude/**', '**/.Claude/**']);
const DEP_STEERING_GLOBS = Object.freeze(['**/node_modules/**/CLAUDE*.md', '**/node_modules/**/claude*.md', '**/node_modules/**/.claude/**', '**/node_modules/**/.Claude/**']);

/**
 * The Claude Code permission rules that mirror ONE policy path (`//` = filesystem root form), or none.
 *
 * THE INVARIANT (spec §6.1 step 6): the Claude mirror is never wider than the kernel deny it mirrors. Claude Code
 * decides a deny rule ALONE: it refuses the call itself and no permission request reaches the kernel, so a rule that
 * is too wide takes files away with no card, no row and no way for the human to allow them. Claude Code reads a bare
 * path that is a directory as "everything inside it". So a kind with no exact Claude form emits NOTHING, and the kernel
 * gate (deniedWrite) and the platform profile, which both judge every kind exactly, stay the deny:
 *   subpath          `<path>/**`           the directory and everything in it
 *   prefix           `<path>*`             every path starting with it (narrower than the kernel's string prefix)
 *   literal          `<path>`              a FILE, bare (a directory is never a literal)
 *   steering         the STEERING_GLOBS below the path (R1)
 *   dep-steering     the DEP_STEERING_GLOBS below the path (F2)
 *   entry            nothing               a bare directory path would deny its whole content
 *   dotgit-any       nothing               "an entry named .git at any depth" has no glob proven not to take a directory whole
 *   worktree-guard   nothing               a per-worktree entry and two files below an unknown name
 *   worktree-gitdir  nothing               the same, in the git dir
 * The switch has no default branch: a new PathMatch does not compile until it is given a line here. A glob added for
 * one of the empty kinds needs a real-Claude probe first (test/policy-reach-claude.probe.test.ts) showing both the
 * refusal and that a sibling write still reaches the kernel.
 */
export function claudeRules(tool: 'Read' | 'Edit', p: PolicyPath): string[] {
  const posix = p.path.split(path.sep).join('/');
  const abs = posix.startsWith('/') ? `/${posix}` : `//${posix}`;
  switch (p.match) {
    case 'subpath':
      return [`${tool}(${abs}/**)`];
    case 'prefix':
      return [`${tool}(${abs}*)`];
    case 'literal':
      return [`${tool}(${abs})`];
    case 'steering':
      return STEERING_GLOBS.map((g) => `${tool}(${abs}/${g})`);
    case 'dep-steering':
      return DEP_STEERING_GLOBS.map((g) => `${tool}(${abs}/${g})`);
    case 'entry':
    case 'dotgit-any':
    case 'worktree-guard':
    case 'worktree-gitdir':
      return [];
  }
  // no default branch above: every kind returns, so this line is reached only by a value outside PathMatch (fail closed)
  const unhandled: never = p.match;
  throw new TypeError(`#manifest-loader: no Claude rule decision for match ${String(unhandled)}`);
}

/**
 * P8-D96 (Aegis C2, probe p01b (h)): every tool that writes, runs or fetches is ALWAYS asked. An `allow` rule in
 * any loaded settings layer would otherwise run it with no can_use_tool request (no card); `ask` wins over `allow`,
 * so the request reaches the kernel and the card stays the gate. `deny` still wins over `ask`.
 *
 * #messaging-closure (T-2026-12-15-002): `SendMessage` is asked too, so every send reaches the kernel, which decides it
 * by rule with no card (supervisor/messaging-closure.ts). Fallback mode moves it from here to MESSAGING_DENY_TOOLS.
 */
export const ALWAYS_ASK_TOOLS = Object.freeze(['Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'WebFetch', 'PowerShell', 'SendMessage']);

/**
 * #messaging-closure: Claude Code's built-in tools that are dropped from every session on every platform (a bare tool
 * name in `permissions.deny` removes the tool; probe p-cross-session). `ListAgents` lists the user's other sessions.
 */
export const MESSAGING_DENY_TOOLS = Object.freeze(['ListAgents']);
/**
 * #messaging-closure: policy.json's top-level `crossSessionInbound`. Defence in depth only: the probe shows Claude Code
 * accepts `refuse` and still binds its inbox (the session profile closes the socket).
 */
export const CROSS_SESSION_INBOUND = 'refuse' as const;

/** The `policy.json` permissions block: the sandbox deny mirror (§6.1 step 6) and the always-ask tools (P8-D96). */
/**
 * F7 (TD-2026-10-20-086): settings env for every Claude session. CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR=1 makes
 * Claude Code return to the project dir after each Bash command, so its idea of the cwd matches the anchored
 * read-only pass (#shell-readonly K1, which stays the proof: it cds into the root itself).
 */
export const CLAUDE_SESSION_ENV: Readonly<Record<string, string>> = Object.freeze({ CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: '1' });

/** The most paths `session.sandbox{mirrorDropped.first}` lists. */
export const MIRROR_DROPPED_LIST_MAX = 5;

/** The native path of a Claude rule with no glob (`Read(//abs)` / `Edit(//abs)`), or null for a glob rule or a bare tool name. */
export function bareRulePath(rule: string): string | null {
  const m = /^(?:Read|Edit)\((.*)\)$/s.exec(rule);
  if (!m || m[1]!.includes('*')) return null;
  const body = m[1]!;
  return (/^\/\/[A-Za-z]:/.test(body) ? body.slice(2) : body.slice(1)).split('/').join(path.sep);
}

/**
 * The spawn-time GUARD behind the mirror invariant (Aegis gate E F3), not its design: the kinds decide what is
 * mirrored (claudeRules), and a `literal` is meant to be a file. But some literals come from callers and from fixed
 * lists (the binary's known locations, managed settings paths, the persistence dotfiles, ~/.claude.json), and nothing
 * proves each is a file on THIS machine. So where policy.json is written, a rule with no glob whose path is a
 * directory right now is dropped: Claude Code would read it as "everything inside". `stat`, not `lstat`: a symlink to a
 * directory is dropped too (Claude Code resolves the path it judges). A path that does not exist, or cannot be read,
 * keeps its rule (a missing file is still a file rule). The kernel gate and the profile keep the deny either way.
 */
export function dropDirectoryRules(deny: readonly string[]): { deny: string[]; dropped: string[] } {
  const keep: string[] = [];
  const dropped: string[] = [];
  for (const r of deny) {
    const p = bareRulePath(r);
    let dir = false;
    if (p !== null) {
      try {
        dir = fs.statSync(p).isDirectory();
      } catch {
        dir = false;
      }
    }
    if (dir) dropped.push(p!);
    else keep.push(r);
  }
  return { deny: keep, dropped };
}

export function claudePermissions(p: SessionPolicy, platform: string = process.platform): { permissions: { deny: string[]; ask: string[] }; env: Record<string, string>; crossSessionInbound: typeof CROSS_SESSION_INBOUND } {
  const deny = new Set<string>(MESSAGING_DENY_TOOLS); // #messaging-closure: every platform
  // W5 (win32): sessions run at Low integrity, where Git Bash cannot start nested: Claude Code's PowerShell tool is the
  // shell and its Bash tool is removed (a bare tool name in deny drops it from the session)
  const win = platform === 'win32';
  if (win) deny.add('Bash');
  // the mirror of the sandbox denies: a kind with no exact Claude form adds no rule (claudeRules, the invariant)
  for (const d of p.denyRead) for (const r of claudeRules('Read', d)) deny.add(r);
  for (const d of p.denyWrite) for (const r of claudeRules('Edit', d)) deny.add(r);
  return { permissions: { deny: [...deny].sort(), ask: [...ALWAYS_ASK_TOOLS] }, env: { ...CLAUDE_SESSION_ENV, ...(win ? { CLAUDE_CODE_USE_POWERSHELL_TOOL: '1' } : {}) }, crossSessionInbound: CROSS_SESSION_INBOUND };
}

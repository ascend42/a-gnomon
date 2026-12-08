## [Aegis (security)] T-2026-11-28-004: write paths for a mod's MCP server under a Gnomon session

All paths below are relative to `/Users/ascend/Documents/GitHub/a-paradigm-p4b4/packages/gnomon/src` (branch `fix/gnomon-mod-setup`) unless they are absolute. I worked read-only. I could not call the Paradigm MCP tools in this context, so this is based on reading the code.

### What the code does today
- Writes are denied by default. `(deny file-write*)` comes first. The allow list is the device files plus `policy.writeAllow`, which holds the roots, temp, the session cache and the test rig. Every deny comes after that, and the last match wins (`platform/darwin/session-sbpl.ts:247-259`, `kernel/manifest/policy.ts:554-561`). `~/neurons` is in none of these, which is why the server gets `EPERM <vault>/.neurons/git.lock`.
- In a Claude session, Claude Code spawns stdio mod servers itself (`kernel/desk/mcp-passthrough.ts:33,277`). So they inherit the session profile.
- `sessionDenies` write-denies an override's command and its absolute-path args (`kernel/desk/mcp-server-cards.ts:412-425`). It does not touch env values, so `NEURONS_VAULT` is not covered.
- Override env values end up in the session-readable `mcp.json` (`kernel/manifest/manifest.ts:812`).
- **Precedent for (b), already shipped:**
  - Local sessions spawn MCP servers from the kernel, under their own derived profile. That profile has a neutral cwd and no session dir (`kernel/supervisor/local-session.ts:1400-1467, 2535-2560`).
  - The staged Paradigm server gets its own write carve-back for its state dir (`policy.ts:579-586`).
  - Claude sessions already route SDK-type MCP servers through the stdio control channel, dispatched by server name (`kernel/supervisor/supervisor.ts:1147-1159, 1592-1618`; `kernel/modhost/mcp-bridge.ts:94-96`).
- What neurons needs (`/Users/ascend/Documents/GitHub/a-neurons/src/core/git-sync.ts:30-102`): it runs `git` in the vault (pull at open, a commit for each operation, batched pushes). It never throws on git failure.
  - Inside any Gnomon profile, push and pull fail cleanly, because ssh agents and `git-credential-osxkeychain` are denied (`session-sbpl.ts:135-147`).
  - Its pull-failure message wrongly blames a conflict when the real cause is auth (`git-sync.ts:61`). That is a small fix on the neurons side.

### Can SBPL scope writes to one child process? No.
`sandbox-exec` applies one profile to the process it execs. Every descendant inherits that profile. A sandboxed process can only narrow it: a nested sandbox intersects with the outer one and never widens it. SBPL has no filter that picks out one process in the tree by its argv or its parent. The filters that identify a process key on the binary (signing identity or path). The server's binary is `/opt/homebrew/bin/node`, and the agent can run that same node with `-e`.

So any write path granted inside the session profile is writable by the agent. This comes from SBPL's semantics; nobody has measured it in this repo. Option (b) does not depend on it either way.

### Options

**(a) Approved `writePaths` added to the session profile**
- Cost: small, about 1–2 days.
- What an injected agent could do: write anything in the vault directly.
  1. **[critical]** Plant `<vault>/.git/hooks/*` or `<vault>/.git/config` (`core.fsmonitor`, `core.hooksPath`). Code then runs as the user, outside any sandbox, the next time the user runs `neurons sync`, or the neurons server in their non-Gnomon Claude Code runs, or any git GUI opens the vault.
  2. **[critical]** The vault is edited in Obsidian (`git-sync.ts:82`). Obsidian loads `.obsidian/plugins/*/main.js` from the vault. Planting a plugin and enabling it in `community-plugins.json` gives code execution in Obsidian.
  3. **[high]** Change notes without any record of who did it. `commitAll` (`git-sync.ts:83-91`) sweeps raw edits into history with no `Neurons:` trailer, so every later session's knowledge is quietly poisoned.
  4. Corrupt `.git/objects` and refs.
- Points 1–2 could be blunted with a blocklist. But every app that reads config from a granted folder is a new escape, and a per-mod `writePaths` would apply to mods we have never seen.
- Seamless: one card, but it has to say "every agent in every session can write this folder".
- **Rejected.**

**(b) The kernel spawns the mod server under its own `mod-mcp` profile, and the session reaches it through an SDK-type relay**
- Cost: medium. The pieces exist: the SDK dispatch by name, the `#spawnMcp` pattern, and the derived-policy builder. New work: a raw JSON-RPC relay, a profile builder with the write carve-back, a manifest field, override store v3, card lines, and attack tests.
- What an injected agent could do: only call the server's own tools. That is the same as today. Writes go through Neurons and are committed with trailers, so they can be found and reverted.
  - It gets no raw write to the vault, and no access to the server's process or env: the server is outside the session's process tree, and `process-info` is denied for other processes.
  - The confused-deputy case is `source_ingest <path>`. The server's profile keeps the session's read denies (credentials, the Gnomon home, keys), so this gains the agent nothing.
  - Pushing exfiltrated text to the vault remote adds nothing; network egress is already open (`kernel/sandbox/session.ts:113`).
- Seamless: the card stays the same single card, with one more line, `writes <realpath> (from NEURONS_VAULT)`. The value is pre-filled from the copied env, and the press is still one press. As a bonus, env values leave the session-readable `mcp.json`.
- **Recommended.**

**(c) Read-write to the vault only through a broker**
- Cost: large, and it has to be built per server. Neurons writes through the git CLI and plain fs calls, so every file operation would need rewriting.
- What an injected agent could do: no better than (b).
- **Rejected.**

**(d) Others considered**
- A copy-on-write clone of the vault for each session, merged back by the kernel: merge semantics and heavy. Rejected.
- An unsandboxed launchd neurons server reached over HTTP: remote transports are refused and it would run unsandboxed. Rejected.
- **Running neurons as a real modhost mod:** the `mod` profile allows exec of node only and no fork (`kernel/sandbox/mod.ts:38-40`), and neurons needs git. It does not fit.

### Recommendation
Take (b), but only for mod servers whose approved override carries write paths. Every other mod server keeps today's stdio path in this release (founder decision 1).

### Conditions for building it
1. **Manifest field.** Add `provides.mcp[].config.writeEnv?: string[]`. It must be a subset of `config.env`, disjoint from `config.secret`, and validated where `validateMcpUserConfig` is (`manifest.ts:783-819`). A `writeEnv` value must be an absolute path, contain no `${`, and be expressible in SBPL (the `q()` rule, `session-sbpl.ts:151-154`). The neurons manifest declares `writeEnv: ['NEURONS_VAULT']`.
2. **Where a write path may be.** Its realpath must be strictly below the user home, at depth ≥1. It must not be any of these:
   - the home itself;
   - `~/Library`;
   - `~/.claude` or `~/.claude.json`;
   - the Gnomon home;
   - any `CREDENTIAL_READ_DENY` or `PERSISTENCE_PATHS` entry, or an ancestor of one (`policy.ts:294-307, 375-395`);
   - `/private/tmp`, `/private/var/tmp` or TMPDIR;
   - the local runner or Homebrew prefix (`policy.ts:351-372`).
   
   It must not be covered by any `denyWrite` entry; refuse the same way `carve()` does (`policy.ts:568-576`). Refuse at the card, and check again at every spawn.
3. **Pinned at allow.** Override store `gnomon-mcp-overrides:v2` becomes v3. Each mod records `writeRoots: [{env, real, dev, ino}]` at allow; v2 reads as having no write roots. At spawn, compare: lstat must show a real directory and not a symlink, and the realpath, dev and ino must equal the pinned values. On any mismatch, refuse that server with a readable reason and a `session.sandbox` row. Never fall back to the stdio path.
4. **The `mod-mcp` profile.** It is derived like `mcpPolicy` (`local-session.ts:1450`), using the same `policyInput` the session uses, so session roots stay writable as they are today:
   - `homeReadable`: the neutral cwd only (never the session dir);
   - write roots appended to `writeAllow` (rendered before `denyWrite`, so every deny still wins);
   - each write root also re-denied as a literal (it cannot be removed, renamed or swapped);
   - the full git deny set applied to each write root, exactly as for session roots: `hooks`, `config`, `info`, `commondir`, `remotes`, `branches`, `.git` as a literal, and `dotgit-any` (`policy.ts:534-539`), plus `extraGitDenies`;
   - the kernel socket denied through `agentSockets` (`local-session.ts:1498-1500`);
   - credential use kept denied (`session-sbpl.ts:135-147`).
   
   The env is minimal (`serverEnv`), with git hooks and fsmonitor off, as in `stagedParadigmEnv`. The cwd is the neutral cwd. Use one builder for Claude and local sessions.
5. **The relay.**
   - The session's `mcp.json` gets `{type:'sdk', name:<gm_…>}` only for names in this session's `mergeDeskMcp().added`. Dispatch on `ev.serverName`, after the `gnomon-mods` check (`supervisor.ts:1595`). Any other SDK name keeps today's error.
   - Pass JSON-RPC through raw, ids preserved.
   - Exactly one answer for every request, including when the child crashes or times out.
   - Line and size caps on the same scale as `MOD_BRIDGE_LIMITS`.
   - Server-to-client requests (sampling, roots, elicitation) get an error back to the server.
   - Spawn lazily on the first message. Track it as kind `mcp-server` and kill it at session end.
6. **Probe first.** Before building, find out whether Claude Code's SDK channel carries server-initiated notifications such as `tools/list_changed`, and what its call timeout is. If notifications are unsupported, drop them, so the tool list is fixed at `initialize`. Then pick the relay timeout from the measured limit.
7. **Card lines.** Add one line per write root, `writes <realpath> (from <ENV>)`, shown in full, never as names only. Add "only this server can write it; agents reach it through its tools". The one-press rule is unchanged (`kernel/desk/mcp-setup.ts:184`).
8. **Events and rows.** Log `session.sandbox{phase:'mod-mcp-profile', server, profileHash}`, plus `mcp.relay.{started,failed,refused}`. Names only, never env values.
9. **win32.** Refuse with `sandbox-unavailable` until a win32 backend exists. Never fall back to the stdio path.
10. **Tests.**
    - A golden test that session SBPL bytes are unchanged when no such mod is on.
    - Attack tests showing that from the session:
      - the agent cannot write the vault;
      - the server cannot write `<vault>/.git/hooks` or `<vault>/.git/config`;
      - a write root swapped for a symlink refuses the spawn;
      - the server cannot read `~/.ssh`;
      - a repo `.mcp.json` entry with `type:sdk` and a `gm_` name is dropped.

### What the founder must decide
1. Proxy only mod servers that have write paths now (my recommendation), or move every mod server to the relay for uniformity.
2. Vault push and pull from sessions. Either they degrade (local commits only; the user's own `neurons sync` pushes; my recommendation for 8.2.x), or the `mod-mcp` profile gets git-credential use for first-party mods only.
3. Write paths only under `$HOME` (my recommendation), or also `/Volumes/<x>/…`.
4. Whether `<vault>/.obsidian` is write-denied for the server too: kernel default, or a manifest-declared `writeDeny`.
5. The neurons manifest bump. Older kernels reject the new closed field, which fails closed.

### Contract, schema and profile-version impact
- **Session profile:** stays v9. The session SBPL generator does not change for sessions. The new profile has its own name and version: `mod-mcp` v1, in its own SBPL header line. If the builder edits `sessionProfileSbpl`'s code path, the repo convention says bump to v10.
- **`policy.json`** (Claude permissions): no change.
- **`SessionPolicy`:** stays `gnomon-session-policy:v1`, additive only. Add a `PolicyPath.class` value `mod-state` and optional fields absent from session policies, so session `policyHash` values do not change.
- **Changed:**
  - manifest `provides.mcp.config.writeEnv` (new field; contracts schema);
  - `gnomon-mcp-overrides:v2` becomes v3;
  - session `mcp.json` gains SDK entries for proxied mods.
  
  `request.mod.setup` keeps its payload. Only its card lines change.


---

## [Aegis (security)] T-2026-11-28-004 addendum: conditions for the founder's four calls

I worked read-only in `/Users/ascend/Documents/GitHub/a-paradigm-p4b4` (paths below are under `packages/gnomon/src` unless absolute) and in `/Users/ascend/Documents/GitHub/a-neurons`. I could not call the Paradigm MCP tools here, so this is from reading the code. All four calls can be built. Each needs the conditions below and nothing more.

### Code facts that change the conditions
- **Mod servers can only be stdio.** `provides.mcp[]` accepts only `command`, `args` and `config` (`kernel/manifest/manifest.ts:588`). There is no transport field, so a mod cannot declare HTTP or SSE.
- **User, local, project and plugin servers are a separate system.** `#mcp-servers` (`kernel/desk/mcp-servers.ts:4-49`) keeps the rule "nothing is ever spawned outside the session sandbox" and supports http/sse.
- **The tier says nothing about the code that runs.** The first-party neurons manifest's command is `neurons`, a relative name (`/Users/ascend/Documents/GitHub/a-paradigm-p4b4/packages/gnomon-mods/neurons/gnomon-manifest.json:12`). It always needs a per-user override, so what actually runs is the launch the human approved on the card.
- **`launchCheck` already exists for local sessions** (`kernel/local/mcp-client.ts:177-249`). It refuses a server whose command, args, env or PATH lie inside a session root, and refuses shells and inline code.
- **The kernel already has a credential snapshot.** `capturePushConfig` (`kernel/git/verb-exec.ts:166-254`) keeps only `credential.*` and `core.sshCommand`, copies `~/.ssh/config`, and runs with `GIT_CONFIG_NOSYSTEM=1` and `GIT_CONFIG_GLOBAL=<snapshot>`. A check refuses the snapshot when one of its programs or origins is session-writable (`verb-exec.ts:256+`).
- **New confused-deputy path.** Neurons runs `git -C <root>` on any path it ingests (`a-neurons/src/core/ingest/local.ts:154-155, 348`). The agent can write `/private/tmp`, its TMPDIR and its roots. In those it can plant a repo whose config runs code, either a normal repo in temp or a bare-layout repo (`HEAD`, `config`, `objects/`, `refs/`) inside a root, which `dotgit-any` does not catch. Today that only gives the agent session powers again. Once the server has write roots or credentials, it is an escalation.
- **Neurons has no containment check on vault paths.** `Vault.abs` (`a-neurons/src/core/vault.ts:128-130`) is a bare `path.join`, so it does not check that a path stays inside the vault. Neurons never writes `.obsidian` itself; only `git pull` does.

### (1) All mod servers on the relay
- **Scope: mods only** (`provides.mcp`). User, local, project and plugin servers and the first-party Paradigm server keep today's in-session path; their own design rule says they are never spawned outside the sandbox. Low, optional: when an enabled `#mcp-servers` launch resolves to the same command as a relayed mod, its row says so, so the user does not end up running two copies of neurons.
- **Profile defaults for a server with no write paths:** the `mod-mcp` profile with no extensions. It is derived from the session's `policyInput` as `mcpPolicy` is (`kernel/supervisor/local-session.ts:1450`):
  - session roots stay readable and writable, as they are today;
  - the session dir is not readable;
  - the kernel socket is denied;
  - credential use stays denied;
  - writes to the server's own launch paths stay denied.
  
  For these servers it is the session profile, just outside the session's process tree.
- **cwd:** a neutral cwd per session, `<home>/sessions/<hsid>-mcp`: empty, made by the kernel, mode 0500, the same checks as `local-session.ts:1436-1449`. One server instance per session, never shared across sessions.
- **How a server finds the repo:** the kernel sets `CLAUDE_PROJECT_DIR` to the worktree, or else the session cwd. The relay answers the server's `roots/list` itself with the session roots. Every other server-to-client request gets an error. `launchCheck`'s env rule must exempt `CLAUDE_PROJECT_DIR`, the way it already exempts the staged Paradigm server's repo argument (`mcp-client.ts:220-228`).
- **HTTP and remote transports:** no change. The manifest cannot declare them. Keep refusing them; never make the kernel an HTTP client for a mod.
- **Launch rule:** servers with no write paths keep today's rule (command and absolute args write-denied in sessions). `launchCheck` is required only for servers with write roots or credentials (see the list, condition 6).
- **Process lifetime:** spawn each server in its own process group and kill the group at session end.
- **Rollback:** a switch back to stdio is security-neutral for servers with no write roots or credentials. It must never apply to a server that has either.
- **The probe is now a release gate for every mod.** Run it with the real constellation and neurons servers before the switch. It must measure:
  1. whether Claude Code's SDK channel carries server-initiated notifications (`tools/list_changed`, progress, logging), and whether it sends `notifications/cancelled`;
  2. its per-call timeout;
  3. whether requests run concurrently, with ids preserved;
  4. when Claude Code sends `initialize` (at session start or lazily);
  5. whether Claude Code itself sets `CLAUDE_PROJECT_DIR` for stdio servers.
  
  How to act on it:
  - Notifications that are not supported are dropped, so the tool list is fixed at `initialize`.
  - The relay timeout is the measured limit minus a margin. A timeout answers that one request with an error and does not kill the server.
  - Only a crash or breaking a size cap kills the server.

### (2) Git credentials for first-party mods
- **Who gets them:** only when all of these hold:
  - tier is `first-party` (publisher `gnomon`);
  - the pinned snapshot verifies (`readDeskMods`);
  - the manifest declares a new field, `config.credentials: ['git']`, which is refused below the first-party tier, as `FIRST_PARTY_ONLY_CAPABILITIES` are.
  
  The grant is recorded in the v3 override entry and feeds the launch hash.
- **Exact SBPL allowances, in `mod-mcp` only:**
  - an allow for `network-outbound (remote unix-socket (path-literal …))`, rendered after the credential denies, for:
    - the realpath of the daemon's `SSH_AUTH_SOCK`;
    - any `IdentityAgent` in the copied ssh config, only if it matches the agent socket forms `credentialUseDenySbpl` already lists (launchd `Listeners`, the 1Password `agent.sock`, the Secretive `socket.ssh`).
    
    No other socket.
  - an allow for exec and read of exactly the realpath of the `git-credential-osxkeychain` that the snapshot's `programs` names, overriding the regex denies at `platform/darwin/session-sbpl.ts:142, 145`.
  - mach services: none to add. The profile is `(allow default)` and denies no `securityd` or `SecurityServer` lookup. Confirm this in the probe.
  - read literals for the snapshot files in the Gnomon home: `gitconfig`, `ssh_config` and a new `known_hosts` copy.
  - `~/.ssh` read: **not granted.** It stays fully denied. The snapshot copies `known_hosts`, and the ssh command becomes `ssh -F <copy> -o UserKnownHostsFile=<kh copy> -o BatchMode=yes`. Keys stored only on disk with no agent fail cleanly, which is correct: if `~/.ssh` were readable, `source_ingest ~/.ssh/id_ed25519` would hand the agent the key.
- **Server env:**
  - `GIT_CONFIG_NOSYSTEM=1` and `GIT_CONFIG_GLOBAL=<snapshot>`. The snapshot adds `user.name` and `user.email`; otherwise commits fail.
  - `GIT_CONFIG_COUNT` pairs, which take precedence over repo config:
    - `core.hooksPath=/dev/null`
    - `core.fsmonitor=false`
    - `safe.bareRepository=explicit`
    - `protocol.ext.allow=never`
  - `GIT_TERMINAL_PROMPT=0`
  - `SSH_AUTH_SOCK`
- **Is it enough that only the `mod-mcp` profile gets them? No.** Direct use by the agent is closed, because the session profile is unchanged (prove it with the golden test). Three more conditions are needed:
  1. **Code integrity.** `launchCheck` passes, and the entry's package root (the nearest `package.json` dir of the realpath'd command or entry) does not overlap any session-writable path in either direction.
  2. **No git steering.** The `mod-mcp` profile read- and write-denies `/private/tmp`, `/private/var/tmp`, the session TMPDIR and the session cache, and gives the server its own TMPDIR. With `safe.bareRepository=explicit` and the session's git denies on roots, no repo the agent can shape can run code in the server.
  3. **No credential in output.** At allow, and again at spawn, the kernel reads the write root's remote URLs unsandboxed. Credentials are refused if any URL carries userinfo, because git's error lines would print it into tool results.
  
  The agent cannot read the server's memory, because the server is out of its process tree and `process-info` is denied. Add an attack test that a debugger attach (`task_for_pid`) from the session fails.
- **Probe:** an ssh push with only the socket literal; an https push through osxkeychain with only the exec and read allow. If https needs more than that, ship ssh only and have the card say so.
- **Card line:** `uses your git sign-in (ssh agent[, keychain]) to pull and push <real write root>; first-party mod: the code that runs is the launch shown above`.

### (3) External drives
- **Where it may be:** the realpath is `/Volumes/<name>/<x>[/…]`, at least 2 components below `/Volumes`; the volume root itself is refused. All of these must hold, checked with lstat dev numbers and no extra tools:
  - `dev(/Volumes/<name>) ≠ dev(/Volumes)`, so it is a real mount and not a stale folder left on the boot disk;
  - `dev(path) = dev(/Volumes/<name>)`;
  - `dev(path)` differs from `dev(/)`, `dev(/System/Volumes/Data)` and `dev(<user home>)`.
  
  Refuse any realpath under `/System/Volumes/`, because a firmlinked spelling would get around the home deny rules. The boot volume alias `/Volumes/Macintosh HD` realpaths to `/` and so fails the prefix.
- **Volume type:** the kernel runs `/sbin/mount` unsandboxed. The mount line must say `local`, not read-only, with fstype in {apfs, hfs, exfat, msdos}. Everything else is refused: smbfs, afpfs, nfs, webdav, macFUSE and unknown types. Paths and inode numbers are unreliable there, and the `.git` deny literals may not match. Network volumes were not part of the founder's call.
- **The same exclusions as home paths** (the denyWrite cover, the Gnomon home, ancestors of a deny), plus refuse `Backups.backupdb` and `.timemachine` anywhere in the path.
- **Pinning:** pin `{real, dev, ino, mount, fstype}`. On any mismatch, which includes every remount since dev changes, or when the drive is not mounted, that server is refused. The kernel re-raises the same `request.mod.setup` card, prefilled, one press. Do not spawn the server without its write root, and never fall back to stdio. The row says "drive not connected" or "drive remounted: approve again". The check runs at every spawn and respawn. A disk image the agent mounts under the same name fails the pin.

### (4) `.obsidian` writable
- **Nothing more to deny inside it in the kernel.** The server writes there only through `git pull`, which applies synced settings and plugins. Denying `plugins/` or `community-plugins.json` would break the rebase halfway, and the kernel cannot tell a pull's write from a tool's.
- **Neurons-side fix, required.** `Vault.abs` must refuse any relative path that normalizes outside the root, and any path whose first segment starts with `.` other than `.neurons`. Add a regression test that no tool argument can produce a write under `.obsidian` or `.git`. Until that exists, the agent could, through a tool, plant an Obsidian plugin, which runs unsandboxed.
- **Card line:** `Obsidian runs plugins from <vault>/.obsidian/plugins; this server can write there (git pull)`.
- The `.git` deny set still applies inside the write root.

### Contract and profile impact
- **`mod-mcp` profile:** v1, with its own header line `;; gnomon mod-mcp profile v1`. Write roots, credentials and the temp deny are inputs to the `profileHash` that is logged. The session profile stays v9 only if the golden byte test shows no change; any byte that changes means v10.
- **Override store:** `gnomon-mcp-overrides:v2` becomes v3. Each entry gains `writeRoots: [{env, real, dev, ino, mount, fstype}]` and `credentials: [] | ['git']`. Both feed the launch hash.
  - A v2 entry reads as no write roots and no credentials, and still relays.
  - If the manifest declares `writeEnv` but the entry has no pin, the server runs without write roots and the row says "approve again to grant writes". That is no more than what was approved, so it is safe.
  - An older kernel that meets v3 drops the overrides, which fails closed.
- **Manifest:** new fields `config.writeEnv` and `config.credentials` (first-party only). Older kernels reject them, which fails closed. The manifest is checked by the kernel's validator, not by a contracts schema, so this is not a `clientApiId` input.
- **`clientApiId`: no second move is needed for item 4.** These are not inputs:
  - kernel log events (`mcp.relay.*`, like `mcp.deny.skipped`);
  - new `session.sandbox{phase}` values (only the resume phase is closed: `gnomon-contracts/src/rpc.ts:224`, `event.ts:911`);
  - mod row strings;
  - card line text;
  - the `request.mod.setup` payload, which is unchanged.
  
  A move becomes necessary only if the builder adds a card kind, a verb or verb parameter, or a value in `D98_CLOSED_VALUES` or `ADDITIVE_ENUMS` (the descriptor is at `gnomon-contracts/src/client-api.ts:145`). The re-approve flow must reuse `request.mod.setup` so that none of that is needed.

### Build-ready conditions (these extend conditions 1–10 in `/Users/ascend/Documents/GitHub/a-paradigm/.paradigm/research/gnomon-8.2-fixes/item-4-mod-write-paths-aegis.md`)
1. **Scope.** Every `provides.mcp` server goes through the SDK relay under the same server name. `#mcp-servers` sources and the first-party Paradigm server are unchanged.
2. **Probe first** (the 5 items in (1), plus the ssh and https probes in (2)) with the real servers. The relay timeout comes from the measurement, and unsupported notifications are dropped.
3. **Relay behaviour.**
   - It answers `roots/list` with the session roots and errors every other server-to-client request.
   - It keeps the caps, exactly one answer per request, and lazy spawn.
   - It spawns in its own process group, one instance per session, and kills the group at session end.
4. **Base `mod-mcp` profile.**
   - Built from the session's `policyInput`, so roots stay as they are today.
   - The neutral cwd per session.
   - Session dir and kernel socket denied; credential use denied.
   - `CLAUDE_PROJECT_DIR` set by the kernel.
   - One builder for Claude and local sessions.
5. **Extended servers** (write roots or credentials) also get:
   - their own TMPDIR;
   - read and write denies on `/private/tmp`, `/private/var/tmp`, the session TMPDIR and the session cache;
   - git env `core.hooksPath=/dev/null`, `core.fsmonitor=false`, `safe.bareRepository=explicit`, `protocol.ext.allow=never`.
6. **Extended servers must pass `launchCheck`** (with the exemptions for `CLAUDE_PROJECT_DIR` and for `writeEnv` values). The entry's package root must not overlap any session-writable path. If either fails, the server is refused with a readable reason, and never falls back to stdio.
7. **Where a write root may be.** Under home (the earlier condition 2), or under `/Volumes` per (3): depth ≥2, dev checks, `/System/Volumes` refused, local apfs/hfs/exfat/msdos read-write only.
8. **Pinning.** Pin `{real, dev, ino, mount, fstype}` in store v3. On a mismatch or an unmounted drive, refuse and re-raise the `request.mod.setup` card.
9. **Credentials** only for first-party, verified-snapshot mods that declare `config.credentials:['git']`. The SBPL allowances are exactly those in (2). `~/.ssh` stays denied. The snapshot gains `user.*` and a `known_hosts` copy. Credentials are refused when a remote URL carries userinfo or a snapshot program or origin is session-writable.
10. **`.obsidian`.** No kernel deny. `Vault.abs` containment (refuse a leading dot segment other than `.neurons`) ships in neurons before or with this release.
11. **Card lines:**
    - `writes <realpath> (from <ENV>)`;
    - `only this server can write it; agents reach it through its tools`;
    - the credential line from (2);
    - the Obsidian line from (4);
    - for a drive, `on drive <name> (<fstype>); re-approve after a remount`.
    
    The press is still one press.
12. **Versions.** `mod-mcp` v1. Golden test that session SBPL bytes are unchanged, else v10. Store v3 reads v2. No `clientApiId` move, as long as no card kind, verb or closed value is added.
13. **Attack tests** (beyond the earlier 10):
    - a planted repo in temp and a bare-layout repo in a root, each ingested, run nothing;
    - the server cannot read `~/.ssh`;
    - the session cannot connect to the agent socket or run the keychain helper;
    - a remote URL with userinfo refuses credentials;
    - a `/Volumes` stale folder, a remount and a disk image with the same name are each refused;
    - a `/System/Volumes/Data/...` spelling is refused;
    - a session root inside the server's package is refused;
    - a `task_for_pid` attach from the session fails.
14. **win32.** Refuse with `sandbox-unavailable` for extended servers. Plain servers may keep today's path there.

Founder decisions: TD-2026-11-28-361.

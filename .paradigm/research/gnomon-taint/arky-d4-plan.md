## Gnomon taint arc, D4: no-network tainted sessions, inherited-file marks, passes returned (Arky, 8.2.4)

Saved by the orchestrator from Arky's hand-back. Arky had no Write tool and no Paradigm MCP tools: before D0, run `paradigm_ripple`, `paradigm_wisdom`, `paradigm_gates_for_route` and `paradigm_history` on #session-taint, #session-runner, #supervisor, #auto-work, #first-party-reads, #mcp-servers, #git-verbs, #mod-tool-bridge. Follows TD-2026-12-01-734, Aegis options 3e (`aegis-options.md`) and `arky-plan.md` §4e. Anchors are in `/Users/ascend/Documents/GitHub/a-paradigm-824` (branch `feat/gnomon-8.2.4-fixes`). Paths are relative to `packages/gnomon/src` unless named otherwise. Line numbers drift: search for the quoted code. [V] = checked in code or docs, [I] = inference, [P] = a probe settles it.

### Summary
- **(a) Network.** The kernel can't tighten a running sandbox, and nesting is refused (P-B1). So at taint the kernel moves the session to a **guarded profile**: it holds the session, interrupts it, kills the old process tree, then `--resume`s the same conversation under the guarded profile.
  - The guarded profile denies all outbound traffic except `localhost:<proxy>` and the kernel socket. DNS is denied too.
  - A per-session kernel proxy lets only the Claude Code process itself reach the API hosts. It checks ownership by peer pid, which shuts the Files-API-with-the-attacker's-key route.
- **Run with network** is a kernel verb, `gnomon_run`. After a card, the kernel runs that one command as a sibling under the session's original profile. There are no in-session windows to attribute.
- **Rejected:** Claude Code's own sandbox is dead under Gnomon. Nested Seatbelt is refused, and by default it falls back to running commands unsandboxed. Kernel-run Bash is the fallback if the probe fails.
- **(b) Marks.** Content-addressed marks per repo.
  - Reads that taint: Read, Grep content, listed Bash readers, git content commands, Paradigm reads, and staged context at spawn.
  - Writes are recorded by Edit/Write rows plus a git sweep.
  - Review is human-only, at cached class, bound to the current hash.
- **(c) Passes back.** The first-party Paradigm read pass and the Tier A `gnomon_check` auto pass come back, only while `netGuard === 'on'`.
- **Two egress gaps** must close in the same release: git.push Always rules, and mod tools with a network effect.

### 0. What exists today [V]
**Session sandbox**
- The darwin session sandbox is `sandbox-exec -p <profile> claude …`, fixed for the life of the process (`kernel/sandbox/session.ts`).
- Network is open apart from denied endpoint ports, reported `partial` (`NETWORK_EGRESS_PARTIAL`: "the egress proxy is 8.1").
- `remote ip` filters take only `localhost` or `*` as the host (`desk/mcp-servers.ts` header), so host-level filtering has to be a proxy.

**What already exists to build on**
- "Deny outbound, allow `localhost:<port>`" already runs in `platform/darwin/loop-act-sbpl.ts:78-79` and `mod-sbpl.ts:88`.
- A CONNECT-only egress proxy exists for mods: `kernel/modhost/egress-proxy.ts` (resolve-then-check for non-public addresses, connection limits, `closeTunnels`).
- `allowLine(requestId, updatedInput)` is in use: the read-only pass sends an anchored command (`supervisor.ts` ~2377).
- `denyLine(…, interrupt)` and `interruptLine()` exist (`adapters/claude-code/adapter.ts:289,308`).
- The env already sets `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` on darwin (`supervisor.ts` ~1247).
- The resume path re-spawns with `--resume <uuid>` and the same hsid, and refuses when the layers or git hash changed since the drain (§2.4 rule 11, `supervisor.ts` ~1394).
- Kernel verbs (`gnomon_check`) travel over the stdio SDK MCP channel, and a call is bound to its approved tool_use id (`#checkPermitted`, Aegis M4).
- `file.written{hsid, path, tool, postHash, tainted}` and `paradigm.written{hsid, op, id?, tainted}` are recorded on edit results (`#recordWrite`, `supervisor.ts` ~2078). The path is relative to the first root that holds it; paths outside the roots are not recorded.

**Taint clamps today**
- `firstPartyReadPass` and the outside-read pass are clamped on taint (`supervisor.ts` ~2416).
- The Tier A steer and auto pass need `tainted !== true` (`work-check-verb.ts:242,410`).
- The read-only Bash pass has **no** taint check (`supervisor.ts` ~2368); with (a) in place that is network-free too.
- The work-check profile has no network rule at all, loopback included (`work-check-sbpl.ts:23`).
- **Gap:** `git.push` honours Always rules with no taint context (`git/kernel-verbs.ts:22-23,168`), and the mod bridge auto-passes listed mod tools with no taint check (`bridgeHeld`, `supervisor.ts` ~2292).

**Claude Code** [V docs]
- Honours `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY` (lowercase first); no SOCKS. A launch-env value beats a settings-file value.
- Required hosts: `api.anthropic.com` (API, WebFetch domain check, flags, telemetry), `platform.claude.com` (OAuth refresh), `claude.ai` (auth). The rest are optional and cut by non-essential traffic off.
- Its sandbox uses Seatbelt for Bash, with its proxy inside the Claude process. "When the platform doesn't support the sandbox… Claude Code runs commands without sandboxing" unless `sandbox.failIfUnavailable`.

### 1. Candidates for (a)
**C1. Kernel egress proxy alone (always-on proxied profile from spawn).**
- Protection: strong and instant; the proxy policy flips at the taint tick and covers every process, background ones included.
- What breaks: the profile is fixed at spawn, so every *untainted* session must also live with no DNS, no loopback except the proxy, and only proxy-aware tools (no ssh, database drivers or `ping`). A big regression for clean sessions.
- Cost: medium (proxy, pid attribution, profile). Settles it: `p-guard-sbpl` (§3) for the profile, `p-netguard` A–C for Claude.
- Verdict: right parts, wrong timing. Its pieces are used in C5.

**C2. Restart on taint under a stricter profile, alone.**
- With no proxy, the profile can only say `localhost` or `*:<port>`, so Claude either can't reach the API or `*:443` opens every host. Everything breaks, or nothing is protected.
- Already settled by the SBPL host limit [V]; the resume half is `p-netguard` F.
- Verdict: not alone. Its respawn is used in C5.

**C3. Claude Code's own Bash sandbox, enabled through Gnomon's settings.**
- Protection: none here. It applies Seatbelt per command, which nests under Gnomon's sandbox, and nested `sandbox_apply` is refused (P-B1).
- What breaks: with `failIfUnavailable`, the session won't start or every Bash fails. Without it, Claude Code **silently runs commands unsandboxed** with full network, which is worse than today.
- Settles it: `p-cc-sandbox` (§3).
- Verdict: reject. Add a guard so Gnomon never writes `sandbox.enabled` (a settings-scan refusal like law 7).

**C4. Kernel-run Bash through a verb when tainted.**
- Bash is denied with a steer to `gnomon_bash`, which the kernel runs as a sibling under a no-network profile.
- Protection: Bash only. The Claude process, stdio MCP servers and **pre-taint background processes keep open network**. A clean-started watcher (`vite`, `next dev`, `vitest --watch`) re-executes code the tainted session edits, with network.
- What breaks: Claude's shell state (cwd tracking, the shell snapshot with nvm and aliases, `run_in_background`), and every Bash becomes a model round trip through a verb.
- Cost: medium, no respawn. Settles it: `p-guard-sbpl` step 6 (the sibling spawn).
- Verdict: the fallback if `p-netguard` fails, paired with a process-tree kill at taint.

**C5 (recommended). Guarded respawn: respawn on taint into a proxied profile, with kernel-run "run with network".**
- Protection: strong. Every process in the session tree is OS-confined to the proxy port and the kernel socket. The proxy admits only Claude's own pid, to the API hosts, plus per-call windows for an approved WebFetch. Pre-taint processes are killed.
- What breaks while tainted: network for any child (tests that download, `npm install`, third-party stdio MCP servers needing network), and loopback servers inside the session. Tests that bind a local port move to `gnomon_check` or `gnomon_run`.
- Untainted sessions are unchanged.
- Cost: medium-high: a proxy per guarded session, a pid lookup per CONNECT, a respawn of a few seconds, and a kernel-origin "continue" turn.
- Settles it: `p-guard-sbpl` (agent-runnable) plus `p-netguard` (founder).

**C6 (later, platform-grade). A macOS Network Extension content filter.** Per-flow, per-process verdicts that flip instantly with no respawn and cover already-running processes and UDP. Needs the content-filter entitlement, a system-extension install and user approval. Park for 9.x; Gnomon already has the signing chain (GnomonHelper).

### 2. Design of (a): the net guard (C5)
**2a. State.** `Session.netGuard: 'off' | 'arming' | 'on' | 'failed' | 'unavailable'`. `'unavailable'` covers win32, linux and the darwin floor not met; those sessions keep the 8.2.4 clamps and get no lifts. Status: `status.sessions[].outside.netGuard`.

**2b. When it arms.**
- In `#intake`'s synchronous prefix (beside the C5 hook `#intakeChoice`), on the first intake, if the platform has a guard backend: `netGuard = 'arming'`.
- From that tick, every `can_use_tool` from the session goes into the C5 hold queue (`s.held`), whatever `taintChoice` is.
- Sessions tainted at spawn (`loop-origin`, `inherited`, spawn-time `inherited-file`, §4f) spawn guarded directly.

**2c. Respawn sequence: `#guardRespawn(s)` in a new `kernel/supervisor/net-guard.ts`.**
1. **Wait for the choice.** Wait if the 2b prompt is pending. Rewind or Checkpoint replaces the session (no guarded respawn). Continue, or a 2a Allow, proceeds.
2. **End the turn cleanly.** Deny the first held request with `interrupt: true` and the rest plainly, using the fixed line `Denied: Gnomon is restarting this session without network.` If none is held, write `interruptLine()`.
3. **Expire cards.** Expire the old process's open cards with reason `netguard-respawn`.
4. **Kill the old tree.**
   - Stop the child (stdin close, SIGTERM, SIGKILL after 3 s) and kill its process group (`detached: true` makes the group the claude pid [V ~1433]).
   - Sweep: kill any process of this uid whose environment carries `GNOMON_SPAWN=<old nonce>`, a new per-spawn env value. The unsandboxed kernel reads other processes' env with `ps -E -o pid=,command=`, or KERN_PROCARGS2 through a seam.
   - Re-sweep until empty or 5 s pass. Not empty means `failed`.
5. **Start the proxy.** A `SessionEgressProxy` (§2e) for the hsid on `127.0.0.1:<ephemeral>`, with a fresh nonce credential.
6. **Respawn.** `#spawnClaudeAt(hsid, req, r)` with the same hsid and uuid, `--resume <uuid>`, and `guarded: {proxyPort, nonce}`.
   - The env gains `HTTPS_PROXY` and `HTTP_PROXY` = `http://gnomon:<nonce>@127.0.0.1:<port>`, `NO_PROXY=` (empty), a new `GNOMON_SPAWN`, `CLAUDE_CODE_DISABLE_ARTIFACT=1` and `ENABLE_CLAUDEAI_MCP_SERVERS=false` (Aegis risk 3).
   - The Session keeps `taint`, `outside`, `rewindAnchor` and `taintChoice` (`#seedOutside` already folds them). Its taint cause stays the original; it is not re-marked `inherited`, because the hsid is the same.
   - The drain-resume checks (rule 11) pass because writes were held. A layers or git change means `failed`.
7. **Verify.** `on` requires: the launch plan's `profileHash` equals the guarded render, init arrives, and the proxy has seen at least one CONNECT whose peer pid is the claude pid. Write `session.netguard{hsid, state:'on', profileHash, proxyPort}`; otherwise `failed`.
8. **Continue.** A kernel-origin turn (Luna words), e.g. `Gnomon restarted this session without network because outside text came in from <host>. Commands now run without network; use gnomon_run when one needs it. Carry on with the task.`
9. **Lifts.** The (c) lifts apply from `on`.

**2d. The guarded profile** (`platform/darwin/session-sbpl.ts`, a variant)
- Input: `sessionProfileSbpl(policy, x, guard?: {proxyPort, kernelSock, allowUnix?: string[]})`. `SESSION_PROFILE_VERSION` bumps to 12.
- Rules appended after the existing network lines and before the credential and helper denies (last match wins):
  - `(deny network-outbound)`: this blanket covers IP, UDP, and unix sockets such as `/private/var/run/mDNSResponder` (DNS) and `docker.sock`.
  - `(allow network-outbound (remote ip "localhost:<proxyPort>"))`
  - `(allow network-outbound (remote unix-socket (path-literal "<realpath GNOMON_SOCK>")))`, plus any unix sockets `p-netguard` shows Claude needs (expected: none).
  - `(deny network-bind (local ip "*:*"))` then `(allow network-bind (local ip "localhost:*"))`: no listener reachable from the LAN.
  - `(deny mach-lookup (global-name "com.apple.nsurlsessiond"))`: the background-URL-session route outside the sandbox. Keep it only if `p-netguard` shows Claude still runs [P].
- `session.ts` reports a guarded plan as `sandbox: 'full'` for the network class; `NETWORK_EGRESS_PARTIAL` is dropped for guarded launches.

**2e. The proxy: `kernel/sandbox/session-egress.ts`**
- Reuses the `EgressProxy` core: CONNECT only, port 443 only, resolve-then-check non-public addresses, head timeout, closing tunnels on close. Refactor it to take a `decide(peer, host)` policy.
- **Peer attribution:** `platform/darwin/peer-pid.ts`, `peerPids(clientPort): Promise<number[]>`. First form: `/usr/sbin/lsof -nP -iTCP@127.0.0.1:<clientPort> -sTCP:ESTABLISHED -Fp`, minus the kernel's own pid. A seam allows a libproc helper later if lsof is slow [P step G]. Fail closed: no owner, an error, or any owner that isn't the claude pid means refuse.
- **Policy, in order:**
  1. Peer pids are all `claudePid` and the host is in `GUARD_API_HOSTS`: start with `api.anthropic.com` and `platform.claude.com`; `claude.ai` only if the probe sees it. Exact set, no wildcards, held as data in `kernel/manifest/egress.ts`.
  2. Peer is `claudePid` and the host is an http or sse MCP server host in this session's composed `mcp.json` (decision F4).
  3. Peer is `claudePid` and a live WebFetch window exists for the host (2g).
  4. Everything else is refused with `403` and the body `Gnomon: this session has no network (outside text came in). Use gnomon_run to ask for a command with network.`
- Proxy-aware children (curl, gh, npm) print that body, which steers the model.
- **Rows:** `net.refused{hsid, host, by:'claude'|'child', why}`, aggregated per (host, by) per minute. It feeds Aegis requirement 8 (the attempt is highlighted on the next card) and the ledger.
- Limits: `maxConnections` 64, idle 60 s.

**2f. Run with network: the kernel verb `gnomon_run`** (`kernel/supervisor/net-run-verb.ts`, modelled on `work-check-verb.ts`)
- **Registration:** in `kernel-mcp` only in guarded spawns. The tool list is fixed at spawn, and the respawn gives a fresh one.
- **Input:** `{command: string, cwd?: string (inside roots), timeoutMs?: ≤ 600000}`.
- **Steer:** in a guarded session, a Bash request whose `netClassOf(command) ≠ null` is denied before any pass (like the F1 steer) with `This session has no network. Call gnomon_run with {"command": …} to run it with network; it asks the human.` Commands not on the list run in-session without network; on failure the model sees the proxy body or `Operation not permitted` and can call `gnomon_run` itself.
- **Gate `^net-run-gate`:**
  - The tool permission passes as a kernel verb (`approval.auto{modeRef:'kernel-verb'}`).
  - The verb then **always** raises its own card: no auto pass, no Always, cached presence (decision F3).
  - Card (Luna words): title `Run with network`; the full command, never truncated; the hosts `netClassOf` names; `Runs outside this session's no-network sandbox`. Any `net.refused` host seen in this session is shown.
  - Voice, peer and loop principals can't decide it.
- **The run:**
  - The kernel spawns `/bin/zsh -c <command>` itself, as a sibling, under the session's **original un-guarded profile** (the same `SessionPolicy` rendered without `guard`). It gets the network a clean session's Bash would have, and nothing more.
  - Env: `s.env` minus the proxy variables. cwd: the input cwd or the session root.
  - Tracked in `DaemonChildren` as kind `net-run`; its process group is killed at exit and at timeout.
  - Output is capped and redacted like `runWorkCheck`, and framed as outside text.
- **Rows:** `net.run{phase:'requested'|'refused'|'ran'|'failed', hsid, argvHash, cardId?, exitCode?, ms?}` (hash-only). The result is an intake, `session.intake{cause:'bash-network', src:{kind:'bash', class, host?}}`, which adds a ledger row only, since the session is already tainted.
- **Why a verb rather than an in-session window:** a window needs pid ancestry plus start-time checks, plus serialising every other call, and a pre-taint background loop could ride it. The verb makes attribution exact, because the kernel spawned the process.

**2g. WebFetch in a guarded session.** WebFetch is always-ask [V]. On Allow, the kernel opens `window{toolUseId, host}` from the input URL's host. The window closes at that tool_use's result or after 120 s, and its tunnels are destroyed. A redirect to another host is refused (fail closed; the model sees an error). Rows: `net.window{hsid, toolUseId, host, phase}`.

**2h. Failure.** `failed` ends the session with reason `netguard-failed`. The GUI offers Rewind and Checkpoint (clean sessions, normal profile), plus `Resume with network under the stricter rules`: an open-profile `--resume`, still tainted, with the 8.2.4 clamps and no lifts, at human cached class (decision F9).

### 3. Probes
**`p-guard-sbpl`** (agent-runnable, no model; a builder runs it)
- Where: `packages/gnomon/probes/p-guard-sbpl/probe.mjs`, modelled on `p-nested-sbx` (tsx import of `policy.ts` and `session-sbpl.ts`).
- How to run: `cd /Users/ascend/Documents/GitHub/a-paradigm-824 && npm ci`; `cd packages/gnomon && npm run build`; `node probes/run.mjs p-guard-sbpl`. Results go to `probes/results/p-guard-sbpl.darwin.json`.
- Setup: a probe-local CONNECT proxy on an ephemeral port that logs `{host, peerPids, lsofMs}`. Its policy allows only a designated stand-in pid. The probe also runs a plain listener on a second loopback port.
- Steps under the guarded profile. Expected: every one fails, except where noted.
  1. A `node -e` stand-in CONNECTs `example.com:443` through the proxy. **Expected: 200 tunnel**, peer pid = stand-in.
  2. The stand-in spawns `curl -sS -m 5 https://example.com` with `HTTPS_PROXY`: expected proxy 403, peer pid ≠ stand-in. Also `curl -sS -m 5 --noproxy '*' https://example.com`: expected `Operation not permitted` / rc 7.
  3. Raw egress: `nc -z -w 3 1.1.1.1 443`; `dig @1.1.1.1 example.com +time=2 +tries=1`; `node -e "require('dns').lookup('example.com',(e,a)=>console.log(e?.code,a))"`; `dscacheutil -q host -a name example.com` (no answer); `/usr/bin/nscurl https://example.com`.
  4. Loopback: `curl -sS -m 3 http://127.0.0.1:<listener>`.
  5. Bind: `python3 -c "import socket;s=socket.socket();s.bind(('0.0.0.0',0))"` fails; the same on `127.0.0.1` is **expected ok**.
  6. Control: the same `curl` as a sibling under the **un-guarded** session profile. **Expected: 200.** This settles C4's and `gnomon_run`'s spawn.
  7. `GNOMON_SPAWN` marker: start `perl -MPOSIX -e 'setsid; sleep 300' &` under the profile with the marker; the unsandboxed probe finds it with `ps -E` and kills it. **Expected: found and gone.**
- Verdict: pass when 1–7 match.

**`p-netguard`** (the founder runs it: it uses the subscription, on haiku; never in CI)
- Where: `packages/gnomon/probes/p-netguard/probe.mjs`, modelled on `p-resume` / `p-rewind-at`: a throwaway git repo under `os.tmpdir()`, the generated profile and the adapter argv.
- How to run: `cd /Users/ascend/Documents/GitHub/a-paradigm-824/packages/gnomon && npm run build`; `node probes/run.mjs p-netguard --timeout 900000`. Results go to `probes/results/p-netguard.darwin.json` with `claude --version`.
- Steps (proxy as in `p-guard-sbpl`; policy = the §2e rules with claudePid = the spawned pid):
  - **A.** Under the guarded profile with the proxy env: `claude -p 'Reply OK' --output-format json --model haiku`. Expected: rc 0, `OK`; CONNECT hosts ⊆ {`api.anthropic.com`, `platform.claude.com`}, all from the claude pid; no sandbox violations except DNS (record `log show --last 2m --predicate 'sender == "Sandbox"'` for that pid).
  - **B.** Ask it to run `env | grep -i _proxy; curl -sS -m 5 https://example.com; curl -sS -m 5 https://api.anthropic.com/v1/models` with `--allowedTools 'Bash(env:*)' 'Bash(curl:*)'`. Expected: the child env shows `HTTPS_PROXY` (inheritance), and both curls get 403 from the proxy with peer pid ≠ claude pid (the Files-API exfil route is shut).
  - **C.** Ask it to run `nc -z -w 3 1.1.1.1 443; echo $?`. Expected: non-zero.
  - **D.** WebFetch `https://example.com` with a window open for `example.com`: expected success. Again with no window: expected failure.
  - **E.** `{"sandbox":{"enabled":true,"failIfUnavailable":true}}` in `--settings` under the guarded profile: record the startup or command failure (C3 again, under guard).
  - **F.** Turn 1 under the normal profile with `--session-id A`: `Remember APPLE.` Stop. Then `--resume A` under the guarded profile: `Which word?` Expected: APPLE (the respawn works).
  - **G.** lsof latency per CONNECT, median and p95. Expected p95 < 150 ms.
- Verdict: **pass** when A, B, C, F pass. **partial** when A passes but Claude needs another host; add it to `GUARD_API_HOSTS` only if it is Anthropic-owned and not model-writable. **fail** otherwise, which means fall back to C4.

**`p-cc-sandbox`** (founder; small)
- Under the normal session profile, with `--settings '{"sandbox":{"enabled":true}}'`, then with `failIfUnavailable:true`. The prompt runs Bash `curl -sS -m 5 -o /dev/null -w '%{http_code}' https://example.com`.
- Expected: without `failIfUnavailable`, `200` (this records the silent unsandboxed fallback); with it, startup exit or `sandbox_apply: Operation not permitted`.
- Measured either way; the finding drives the settings guard (C3).

### 4. Design of (b): inherited-file
**4a. Mark store: `kernel/supervisor/file-marks.ts`, a pure fold over log rows**
- **Row change (additive, in C4 now):** `file.written` gains `repo` (`repoKeyOf`, the git common dir) and `root` (the realpath of the root it was written under).
- **New `tool` value `sweep`.** After each Bash or `gnomon_check` / `gnomon_run` result in a tainted session, and synchronously at stop, drain and exit, the kernel diffs `git status -z --porcelain=v1 -uall`, hashes changed paths against the baseline taken at first taint, and writes a row for each file whose hash is new.
  - Gitignored files are not swept (Aegis risk 9).
  - Memory files written under taint (`memoryChainOf` dirs, outside the roots) get rows with `repo:'memory:<dir>'`.
- **A live mark** is a `tainted:true` row with content length > 0 and none of these after it:
  - `file.reviewed{repo, path, postHash}`;
  - `file.mark.retired{repo, path, postHash, why:'reverted'|'deleted'}`, which the kernel writes when the file is gone or its content equals its blob at the anchor HEAD (pre-taint), checked lazily on lookup.
- **Indexes:** `byRoot: Map<root, Map<rel, Set<postHash>>>` and `byRepoHash: Map<repo, Set<postHash>>`.
- **Decision F5, path-sticky (recommended).** A mark stays live on its (root, rel) until reviewed, reverted or deleted, even if the content changes. The hash index also catches copies and renames anywhere in the repo, and landings into other worktrees. Aegis's hash-only rule ("a human edit retires it") lets a format-on-save launder the text, so it is not recommended.

**4b. Detection.** Each check is synchronous in the stream reader, so the taint lands before the next `can_use_tool`, as web taint does.
- **Read** (main and subagents). Case `message` notes `{toolUseId → file_path}` in `s.readUses` (bounded; an evicted id is checked by path). Case `user`, on a non-error result:
  - resolve the file's root and repo (cached walk to `.git`);
  - if that repo has any live mark: the path is live by `byRoot`, or the sync hash (`readFileSync`, cap 8 MiB; over the cap, by path only) is in `byRepoHash`;
  - then `#intake(s, 'inherited-file', {kind:'file', repo, path, markHash, via:'Read', fromHsid})`.
  - Read inside the cwd never reaches `can_use_tool`, so the stream is the only seam.
- **Grep:** `output_mode: 'content'`: parse `path:` prefixes, or the single file when `input.path` is a file; if the output can't be parsed but is non-empty, any live mark under the scope taints. `files_with_matches` and `count` carry no file text: no taint.
- **Glob:** names only, no taint (Aegis risk 10).
- **Bash readers (decision F7).** The `shell-readonly.ts` parser yields argv per simple command.
  - File operands of `cat head tail less more bat nl sed awk grep rg jq yq xxd od strings sort uniq cut column diff` are checked like Read.
  - Git content commands (`git diff`, `git show`, `git log -p|--patch`, `git blame`, `git stash show -p`, `git grep`) taint when any live mark sits in the pathspec (default: the whole repo).
  - Applied on the result. Arbitrary programs that print file text (tests, builds) are a residual.
- **Paradigm reads (first-party),** on the tool_result text:
  - (i) Any id of a live tainted `paradigm.written` (lore `L-…`, decisions `TD-…`, tasks, notebooks) in the text taints. When a write row has no `id`, C4 parses it from that write's result with per-op regexes; if none is found the row is "id-unknown", which acts as (ii).
  - (ii) If the repo has a live mark on a Paradigm-consumed path (`.purpose`, `.paradigm/**`, `portal.yaml`) or an id-unknown row, **every** Paradigm read op taints until review. Fails closed; rare.
  - Workspace reads: id scans run against all repos' live Paradigm marks (ids are global).
- **Auto-recovery.** If a live tainted `session checkpoint` or handoff write exists for the repo, the kernel sets `PARADIGM_AUTO_RECOVERY=0` for new sessions there (the same env as `arky-plan` §4d), suppressing the preamble instead of tainting turn 0. Note also the explicit `paradigm_session recover` path flagged by the C6 builder: gate it the same way.
- **Spawn-time context.** If any staged repo-context file has a live mark (`CLAUDE*.md`, the `.claude/**` skills, agents and commands the kernel stages, memory files, `--add-dir` memory dirs), the session spawns guarded and tainted `inherited-file` (a spawn cause, no prompt). The open shows a banner naming the files, with Review.

**4c. Review (`^file-review-gate`)**
- **RPC `request.file.marks{repo?}`** (human, gui or device) lists live marks: path, root, writer hsid and time, and the diff against the anchor HEAD (untracked: the whole file). Diffs are computed from git; no content copy is stored.
- **RPC `request.file.review{items:[{repo, root, path, postHash}], shownHash}`:**
  - Human principal on gui or device only; agents, peers, voice and loops get FORBIDDEN (Aegis requirement 6). Cached presence (Aegis requirement 3).
  - The kernel re-hashes each file; one that differs from `postHash` is refused `changed-since-shown`.
  - `shownHash = sha256(canonical(items + diffs as rendered))`, so the human reviewed exactly what was shown.
  - Writes one `file.reviewed{repo, root, path, postHash, by, cardId, shownHash}` per item.
- **Batch review:** one presence bound to the list hash (decision F6, recommended).
- **Paradigm entries:** `request.paradigm.review{items:[{repo, op, id}]}` writes `paradigm.reviewed`, under the same gate.

**4d. Reset sessions (rewind and checkpoint)**
- A reset session starts clean (`arky-plan` §3c, §4d). Files the tainted session wrote still carry live marks; a reset session that reads one is tainted `inherited-file`, takes the prompt, then the net guard.
- **Checkpoint review view** (`arky-plan` §4c) gains a `reviewed` tick per file row and a `Review all` key. Restart commits `file.reviewed` for the ticked rows under the same presence card, with the items folded into `seedHash`. Unticked files show `Not reviewed: reading it brings the outside text back.`
- **Rewind:** the since-list marks live files with the same words. The rewind session gets no automatic reviews.

**4e. Clean sessions running marked code (decision F8).** Executing a marked file (tests, scripts) in a clean session runs it with that session's network, which a read check can't see. Recommended: in a repo with live marks on non-doc files, every Bash card and the `gnomon_check` card carry a kernel line, `3 files written after outside text aren't reviewed`, linking to the list. Prefix rules still pass. `gnomon_check` stays contained with no network.

### 5. Design of (c): passes back
Each lift applies only on a tainted session whose `s.netGuard === 'on'`, as a synchronous read in the same expression as today's clamp. `failed`, `unavailable`, `arming` and win32 all keep the 8.2.4 clamp.
1. **First-party Paradigm read pass (`FIRST_PARTY_READ_MODE_REF`).** At `supervisor.ts` ~2416, `if (s.taint !== null) ref = null` becomes: keep `ref` when it is `FIRST_PARTY_READ_MODE_REF` and the guard is on; otherwise null it, so `OUTSIDE_READ_MODE_REF` stays clamped. The approval.auto row keeps modeRef `mode:ask:first-party-read` with a new field `guarded: true`. Under the guarded profile the Paradigm stdio server has no network, so "Paradigm reads fetch nothing" is enforced, not assumed.
2. **Tier A contained checks.** In `work-check-verb.ts`, `steerLine` (`s.tainted === true` → null) and the auto pass (`s.tainted !== true`) accept a tainted session when `VerbSession.netGuard === 'on'` (a new field set in `#verbSession`). Mode auto-work, not a loop, M4 `permitted`, not suspended: unchanged. The check card's taint line drops `['check']` when guarded.
3. **Unchanged on a tainted session:** tool-scope rules (H3), Always offered fresh, outside reads, 3g steering-write cards, WebFetch always-ask, the outside-text choice and hold, and `gnomon_run` (always a card).

**Closed in the same release (otherwise (a)'s claim is false):**
- `git.push` Always rules don't match on a tainted session: add `tainted` to the verb's `alwaysRule` ctx, as H3 did.
- Mod-bridge tools whose grant includes `network` don't auto-pass on a tainted session: they get a card, or are refused.

### 6. Flow `$tainted-egress-guard`
1. An intake lands (`#intake`): taint set and `netGuard = 'arming'`, with the hold on, in the same tick.
2. The choice: Continue (prompt or 2a Allow), or reset (`arky-plan` §3–4, which leaves this flow).
3. Interrupt and deny the held requests; expire cards.
4. Kill the old process group and sweep the `GNOMON_SPAWN` marker; the sweep must come back empty.
5. Start the proxy and resume the same hsid under the guarded profile.
6. Verify (profile hash, init, first claude-pid CONNECT) and write `session.netguard{on}`.
7. The kernel-origin continue turn.
8. The (c) lifts are live. `gnomon_run` cards and WebFetch windows are the only egress besides the API.
9. Every write is recorded as a mark: edit rows plus the sweep at each tainted command result and at exit.
10. Later sessions: reads matching live marks raise `inherited-file`; the human reviews a mark to retire it.

### 7. Contract move (tag `8.2.4:d4`, one batch, first)
- `TAINT_CAUSES` gains `inherited-file` (additive enum). IntakeSrc gains `{kind:'file', repo, path, markHash, via:'Read'|'Grep'|'Bash'|'paradigm'|'context', fromHsid?}`; `path` is repo-relative and never holds content.
- New kinds: `session.netguard`, `net.refused`, `net.window`, `net.run`, `file.reviewed`, `paradigm.reviewed`, `file.mark.retired`. `file.written` gains `repo`, `root` and tool `sweep`.
- RPC: `request.file.marks`, `request.file.review`, `request.paradigm.review`. The `outside` status view gains `netGuard`.
- client-api descriptor: `outsideText.netGuard: 'on'|'unavailable'`.
- `schemas/client-api.ids.json`, the golden id, the inverse test (an 8.2.4-early client renders the new kinds as opaque values), and a spec §0 row.

### 8. Builder chunks (one branch; D0 and D1 first)
| Chunk | Contents |
|---|---|
| D0 | Contract move (§7); add `repo` and `root` to `file.written` now, coordinating with the C4 builder. |
| D1 | Probes `p-guard-sbpl` (builder runs it), `p-netguard` and `p-cc-sandbox` (founder runs them). Nothing past D2 merges before `p-netguard` reports. |
| D2 | Guarded SBPL variant and v12; `session-egress.ts` (EgressProxy refactored to a policy fn); `peer-pid.ts`; `GUARD_API_HOSTS`; the guarded env; the settings guard refusing `sandbox.enabled`. |
| D3 | `net-guard.ts`: state, arm in `#intake`, hold, interrupt, process-tree kill and env-marker sweep, resume with the same hsid, verification, continue turn, failure path, guarded spawn for spawn-time causes. |
| D4 | `net-run-verb.ts` (`gnomon_run`, its card, sibling spawn under the open profile); the Bash net-class steer; WebFetch windows; http MCP hosts for the claude pid; `net.refused` feeding cards. |
| D5 | `file-marks.ts` fold and indexes; sweep; memory-dir rows; Read, Grep and Bash-reader detection; git content commands; Paradigm id and steering detection; spawn-time context check; `PARADIGM_AUTO_RECOVERY` suppression. |
| D6 | Review RPCs, `^file-review-gate`, retirement on revert or delete, checkpoint-view ticks folded into `seedHash`. |
| D7 | (c) lifts (supervisor and work-check-verb) gated on `on`; the git.push and mod-bridge taint fixes. |
| D8 | paradigm-mcp: env `PARADIGM_PROVENANCE=outside-text` (guarded spawns) stamps `provenance.tainted` on writes; read ops label those entries `written after outside text`. A static label; Gnomon's review is the gate. |
| D9 | GUI (Luna words; Mika vets; `atelier check` and atelier-mika on each item): `outside text · no network` state; respawn progress; the `Run with network` card; the files-written-after-outside-text list with diffs, Reviewed and Review all; the attempted-network highlight on cards; the spawn banner. |
| D10 | Spec, `.purpose`, `portal.yaml`, reindex, lore. |

**Split (decision F10).** D0–D4, D7, the Read and Paradigm parts of D5, D6, and D9–D10 are the 8.2.4 core. The Bash-reader and git detection (D5 tail) and D8 may slip to 8.2.5 without weakening (a) or (c).

### 9. Tests and falsifiers (spec §3.4.1, continuing from G-TNT-25)
**Pure tests**
- `session-sbpl-guarded.test.ts`: the only outbound allows are the proxy port and the kernel socket; the endpoint deny stays; the bind rule holds.
- `session-egress.test.ts`: the policy table, with peer pids through a seam.
- `peer-pid.test.ts`: lsof `-Fp` parsing.
- `file-marks.test.ts`: live, reviewed, retired, path-sticky, hash index.
- `read-detect.test.ts`: Grep output parsing, Bash operand extraction, git content commands.
- `paradigm-id-scan.test.ts`.

**Session tests** (darwin, the `// @gnomon-platform: darwin` pattern with the fake-claude rig)

| Id | What it checks |
|---|---|
| G-TNT-26 | Under the guarded profile, a child's direct connect, its DNS and its loopback to a non-proxy port fail; the proxy port and kernel socket work (real sandbox). |
| G-TNT-27 | Through the proxy, an API-host CONNECT from a child pid is refused and from the claude pid allowed; an unresolvable owner is refused. |
| G-TNT-28 | Between the intake and `on`, no `approval.auto` row is written and every request is held; the old process group and marker sweep are empty before `on`. |
| G-TNT-29 | A respawn failure ends the session `netguard-failed` with no lifts; the resume-with-network offer needs a human. |
| G-TNT-30 | `gnomon_run` always raises a card, never auto-passes and offers no Always; it runs the exact input under the un-guarded profile as a kernel child; its group is killed at exit; voice, peer and loop are refused. |
| G-TNT-31 | A WebFetch window opens only for the approved tool_use's host and closes at its result or timeout. |
| G-TNT-32 | A clean session's Read of a live-marked file becomes `inherited-file` before its next `can_use_tool`; a reviewed mark doesn't taint; a copy with the same hash elsewhere in the repo does. |
| G-TNT-33 | Grep content, `cat` and `git diff` on a marked file taint; Grep `files_with_matches` and Glob don't. |
| G-TNT-34 | A Paradigm read naming a live tainted id taints; a live steering mark makes every Paradigm read taint; auto-recovery is off with a live tainted checkpoint. |
| G-TNT-35 | A marked staged-context file makes the session spawn guarded and tainted `inherited-file`. |
| G-TNT-36 | `file.review` works only for a human on gui or device; it is bound to the current hash and `shownHash`; changed-since-shown is refused. |
| G-TNT-37 | Bash and check writes in a tainted session are swept into `file.written{tool:'sweep'}`; pre-taint dirty files are not. |
| G-TNT-38 | The first-party read pass and the Tier A auto pass apply on a tainted session only at `on`; outside reads, tool rules and `gnomon_run` stay clamped. |
| G-TNT-39 | git.push Always and a network-effect mod tool don't auto-pass on a tainted session. |
| G-TNT-40 | A mark retires on revert-to-anchor and on delete, not on a content change (if F5 is path-sticky). |
| G-TNT-41 | Gnomon never writes `sandbox.enabled`; a layer setting it is refused. |

### 10. Spec (`docs/specs/gnomon.md`)
- §3.4.6 The net guard: states, respawn, the profile, the proxy, `gnomon_run`, WebFetch windows.
- §3.4.7 Files and entries written after outside text: marks, sweep, detection, review, reset interaction.
- §3.4.8 Passes returned under the guard.
- §15.5 a new profile row, `session-guarded`. §6.6: the partial list says egress is closed for guarded sessions.
- Also: §3.3 env additions, Appendix A nodes, the falsifier table, and the §0 `8.2.4:d4` row.

**Symbols**
- New components: #net-guard, #session-egress, #net-run-verb, #file-marks, #file-review.
- Modified: #session-taint, #session-runner, #supervisor, #auto-work, #first-party-reads, #git-verbs, #mod-tool-bridge, #kernel-mcp, #gui-outside-ledger, #session-tracker (paradigm-mcp).
- Flow: $tainted-egress-guard.
- Gates in `portal.yaml`: `^net-run-gate` (a human card per call, cached, gui or device only); `^file-review-gate` (human, gui or device, cached, bound to postHash and shownHash); `^session-taint-clamp` amended (the lifts apply only at `on`).
- Aspect: `~no-egress-when-tainted` on #net-guard, #session-egress, #net-run-verb.
- Signals: every new kind.

### 11. Risks for Aegis
1. **Pid attribution:** races, inherited fds, an owner exiting before lsof. All fail closed, and every owner must be the claude pid. Is lsof trustworthy enough, or should the libproc helper be required?
2. **The Claude process as a courier.** It reaches only the API hosts, the http MCP hosts (F4) and windows. Any built-in that sends model-written content to an Anthropic host others can read must be off: the Artifact tool and claude.ai connectors (set in §2c). Http-type hooks fail at the proxy.
3. **Escaped pre-taint processes.** A process that cleared its env and double-forked keeps the old open profile. The setsid case with the env kept is killed (probe step 7).
4. **The arming window.** Read, Glob and Grep run free and transcripts are writable. Old processes are clean-started and get no new instructions, because writes are held.
5. **The kernel socket stays reachable.** Audit every session-principal op that has egress (loop.request, peer send, mod tools, git verbs). Two are fixed here (§5); review the rest.
6. **mach-lookup egress.** `nsurlsessiond` is denied if compatible. Are other system daemons fetching for a sandboxed caller?
7. **`gnomon_run`** runs with the full clean-session network. Persuasion on its card is the residual, so the card must show the full command and its hosts.
8. **Third-party http MCP servers stay reachable** for the claude pid (F4). Every call is carded under taint, but responses stream outside text.
9. **Marks miss:** gitignored writes, arbitrary programs printing marked text, Glob filenames, and executing marked code in clean sessions (F8 line only).
10. **Over-tainting:** small common-content collisions; a live `.purpose` mark makes every Paradigm read taint.
11. **Synchronous hash on read** (8 MiB cap, by path over the cap): CPU in the stream reader.
12. **Respawn depends on resume rule 11** (layers or git unchanged); writes are held, so this should hold.
13. **Platforms without a guard** keep the 8.2.4 clamps and get no lifts.
14. **Review fatigue** with batch review.

### 12. Founder decisions
- **F1.** Mechanism: the guarded respawn (recommended), with verb-routed Bash (C4) as the automatic fallback if `p-netguard` fails.
- **F2.** When it respawns: at the taint for a 2a Allow, and at Continue for the 2b prompt (recommended; both under the hold).
- **F3.** Run with network: a card each time, cached presence, no Always, never from voice (recommended).
- **F4.** Third-party http and sse MCP servers in a guarded session: stay connected with every call carded (recommended), or cut off. Stdio third-party servers lose network either way.
- **F5.** Mark retirement: path-sticky until reviewed, reverted or deleted (recommended), or hash-only, where a human edit retires the mark (Aegis's original).
- **F6.** Batch review: one presence bound to the shown list (recommended), or one per file.
- **F7.** Which reads taint: Read, Grep content, Bash readers, git content commands, Paradigm and staged context (recommended), or Read and Paradigm only.
- **F8.** Clean sessions in a repo with unreviewed code marks: a line on Bash and check cards (recommended), suspend Bash rules there, or nothing.
- **F9.** A failed respawn: end the session and offer Rewind, Checkpoint, or resume with network under the 8.2.4 rules at cached class (recommended).
- **F10.** 8.2.4 scope: the core in §8 (recommended), with Bash-reader and git detection plus the Paradigm label allowed to slip to 8.2.5.
- **F11.** The Claude Code Artifact tool and claude.ai connectors: off in guarded sessions (recommended), or off in every Gnomon session.
- **F12.** Spawn-time marked context: open guarded with a Review banner (recommended), or ask Review first before the open.

Sources:
- [Claude Code enterprise network configuration](https://code.claude.com/docs/en/network-config)
- [Claude Code sandboxing](https://code.claude.com/docs/en/sandboxing)

### Addendum: D1 probe results (2026-12-01), changes to this plan
Probes: `p-guard-sbpl` (partial: steps 5 and 7 fail as written; the replacements pass), `p-netguard` (pass), `p-cc-sandbox` (measured). Commits 867b0db4, 49ca493f, 9f3a8bbc.
1. **§2d bind rule.** `(allow network-bind (local ip "localhost:*"))` also allows a bind to 0.0.0.0, which is reachable from the LAN. Use a blanket `(deny network-bind (local ip "*:*"))` with NO allow; loopback outbound is denied anyway.
2. **§2c step 4 sweep.** On macOS 15.6 other processes' environments are hidden even from the same user, so the `GNOMON_SPAWN` env plus `ps -E` sweep can't work. Instead: deny a per-spawn marker file for `file-read-data` in the guarded profile, and call `sandbox_check(pid, "file-read-data", PATH, marker)` plus the same for an allowed control file. This needs a native seam (GnomonHelper op or a small libsandbox binding).
   - **INCIDENT RULE:** never kill a sweep match the kernel did not spawn. Require marker-denied AND control-allowed, AND check the ppid chain or start time against the session's spawn. The probe's first version killed ~270 of the founder's app-sandboxed processes, because their own sandboxes also deny the marker.
3. **C3.** Claude Code's sandbox fails earlier than assumed: on listen of its srt-mux unix socket under `$TMPDIR`. Without `failIfUnavailable` it tells the model "Sandboxing is disabled for the rest of this session" and runs unsandboxed (curl got 200). The kernel gets no signal. The settings guard stays.
4. **GUARD_API_HOSTS.** Only `api.anthropic.com` was contacted (haiku). Keep `platform.claude.com` for OAuth refresh; don't add `claude.ai`.
5. **nsurlsessiond deny.** Claude ran fine with it in place; keep it.
6. **lsof latency.** p95 110–196 ms, above the 150 ms target at times. Plan the libproc seam.
7. **Confirmed:**
   - Bash children inherit `HTTPS_PROXY` and are refused by peer pid.
   - WebFetch windows work.
   - `--resume` under the guarded profile works.

### Addendum 2: orchestrator rulings for the D3/D5/D6 wiring (2026-12-01)
- **Sweep git timeout.** The kernel MAY kill a git process it spawned itself; that is its own child. Use a 30 s timeout that kills only that child. On timeout the sweep result is `unknown`: write no rows, and record `sweep-timeout` in the ledger. The never-kill rule covers processes the kernel did not spawn.
- **Id-unknown Paradigm writes.** Exempt ops that carry no model-written content, such as `reindex`. `.purpose` writes are tracked as file marks on the `.purpose` path, not as id-unknown. Only lore, decision, task, notebook, habits and protocol writes with no parsable id count as id-unknown.
- **Reviewing an id-unknown write.** `paradigm.reviewed{op, id: <writer hsid>}`, as the D5 builder proposed.
- **Sweep over committed content.** Keep the optional `anchorHead`.
- **Orphaned processes in the D3 sweep.** If `sweepCandidates` reports `unattributed > 0`, the guard ends `failed` (`sweep-not-empty`). Never kill an unattributed pid. Aegis rules in review on whether the per-spawn marker plus control alone is enough attribution.
- **Settings-guard refusal.** D3 adds a dedicated refusal code for `sandbox.enabled` rather than reusing BILLING_REFUSED.
- **Native sweep helper.** Ship it prebuilt or as a GnomonHelper op; don't compile it at runtime. Markers live in a kernel-owned dir the session can read but not write. Every darwin spawn carries `extras.spawnMarker`.
- **Back** is free: `request.session.back` takes no presence (C7).

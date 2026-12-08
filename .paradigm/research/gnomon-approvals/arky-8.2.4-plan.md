## Gnomon 8.2.4 build plan: Claude-lane taint, auto-work Tier A, wrapper code identity (Arky)

Branch `feat/gnomon-8.2.4-fixes`, worktree `/Users/ascend/Documents/GitHub/a-paradigm-824`. Anchors were read on 2026-11-30. Line numbers in supervisor.ts moved about 12 lines while I read it, so the worktree is being edited. Builders search for the quoted code rather than trusting the number. Paths are relative to `packages/gnomon/src` unless the path names another package.

### Corrections to the brief
- **The rc-file hardening is mostly shipped.**
  - Session writes are deny-by-default since profile v9 (T-2026-10-23-004).
  - `PERSISTENCE_PATHS` (`kernel/manifest/policy.ts:388-408`) already write-denies `~/.zshrc`, `~/.zshenv`, `~/.zprofile`, `~/.bashrc`, `~/.profile` and more, plus `~/.gitconfig` and `~/.config/git`.
  - Still missing: `~/.npmrc` and its sibling tool configs. Chunk B0 adds them, plus a test that pins Aegis's full list.
- **S4 click approvals shipped in 8.2.3** with the per-launch arm (`kernel/broker/click-mode.ts:179-194`). Item C replaces arming with an identity check. `arm()` stays as the fallback.
- **No peer-handoff path into a Claude session exists today.** `send()` logs origin `kernel` or `client` only (`supervisor.ts` ~2390). Item A puts the taint at that seam so the first peer path cannot miss it.

### Chunk 0: the one batched contract move (goes first)
Files:
- `gnomon-contracts/src/{event,card,rpc,client-api,schemas}.ts`
- `schemas/client-api.ids.json`
- kind registration and payload checks in `kernel/log/kernel-log.ts`

Reservation tag: `8.2.4:approvals`.

**event.ts**
- `TAINT_CAUSES = ['web-fetch','web-search','peer-handoff','loop-origin','inherited','local-tool-result','skill-template']`.
- New kinds:
  - `session.tainted{hsid, uuid, cause, tool?, toolUseId?}`.
  - `auto-work.suspended{hsid, why: 'gate-class-changed' | 'gate-class-edit', paths[] (repo-relative, at most 32), closureHash}`.
  - `auto-work.resumed{hsid, cardId}`.
  - `work.check{phase: requested | refused | ran | failed, hsid, family, argvHash, closureHash, profileHash, exitCode?, ms?, why?}`. Hashes only, never argv text or output, following the `git.verb` precedent.
  - `wrapper.identity{ok, identifier?, teamId?, cdhash?, pid?, why?}`.
- `approval.click.armed.via` gains `app-identity`, plus a `wrapperCdhash` field.

**card.ts**
- `RUN_MODES` gains `'auto-work'`, ordered manual < ask < auto-edits < auto-work.
- `runModeOf` still maps an unknown value to manual.

**rpc.ts:** `ADDITIVE_ENUMS` gains `session.tainted.cause`. `run.mode` and `session.open.runMode` follow `RUN_MODES` automatically.

**client-api.ts:** the descriptor gains `autoWork{available, families, modeRefs:['mode:auto-work:check']}` and `clickApprovals.armedVia`.

**STANDING_TUPLES:** unchanged (see F2). If the founder chooses fresh presence to enter auto-work, `'mode.loosen:auto-work'` joins `STANDING_TUPLES` and `STANDING_REPO_TUPLES` in this same move.

**Test:** `gnomon-contracts/test/approvals-824-contracts.test.ts`. It checks that the golden id moved, plus an inverse test: an 8.2.3 client renders `auto-work` and the new causes as opaque additive values.

**Spec:** a §0 change row `8.2.4:approvals`, giving the old and new clientApiId.

### A. Claude-lane taint (T-2026-11-29-011)

**Where the kernel observes it: the supervisor's stream-json reader, not hooks.** Hooks are repo-configurable and can be missing.
- `#onLine` case `'message'` already records every tool_use id and name, subagents' included, with no parent filter (`supervisor.ts:1583-1584`).
- Case `'user'` already walks `toolResults` (`:1647`).
- Lines are handled first in, first out (the queue at `:1486`). So every later `can_use_tool` from the same session is decided after the taint is set.

**Triggers**
1. **A WebFetch or WebSearch tool_result** (subagent results included) where `r.decision !== 'reject'`. `isError` results count too, because an error body can carry page text.
   - The taint goes on the result, not the tool_use. A denied fetch carries no content, and parallel calls were written before the content existed.
2. **Loop origin**, at the spawn where `s.loopOrigin` is set (`:1361-1362`).
3. **A peer send**: in `send()`, a sender whose principalKind is peer, or origin `'peer'`. The taint is set before any await, following local-lane rule N1. This path is unreachable today; it is tested with a synthetic peer principal.
4. **Inherited**: a resume or fork of a conversation uuid that already has a `session.tainted` row. The kernel folds those rows by uuid at spawn. A `/clear` id change keeps the taint.

**Semantics**
- Taint lasts for the session's life, with no clear in 8.2.4 (F7).
- The in-memory flag is set first and synchronously, then the row is awaited. If the row write fails, the flag stays.
- One row per cause per session, at its first occurrence.
- Taint never ends the cached unlock (Aegis §7).

**New module** `kernel/supervisor/taint.ts` (`#session-taint`):
- `TAINT_TOOLS`, `taintCauseOf(toolName)`;
- `Session.taint: {cause, at} | null`.

**Sites that must check taint**
1. The first-party Paradigm MCP read pass and the outside-read pass (`supervisor.ts` ~1965-1976): skipped when tainted.
2. `b.raise(...)` (~2053/2065): `alwaysFresh` becomes `loopBy !== null || s.taint !== null`.
   - This turns every Always offer fresh: edit scopes, the cc tool scope, Bash exact and prefix.
   - That runs through `alwaysClassOf` (`broker/classes.ts:149-151`).
   - The click path refuses it (`broker/broker.ts:1371`).
   - A test confirms that the standing grant does not cover it.
3. `verbSession` (~1827/1839) gains `tainted`. `gnomon_check` (item B) refuses its auto pass on a tainted session.
4. The auto-work steer (B3) is skipped on a tainted session.
5. `first-party-reads.ts:7-8`: update the comment.

**Unchanged on a tainted session (per the brief):**
- read-only Bash (~1931);
- one-off cards;
- auto-edits (~1914) and learned-rule matches (~1993). See F6.

**Status:** each session entry in the status list gains `tainted{cause, at}`.

**GUI:**
- a mark in the session header;
- one kernel-written line on permission cards in a tainted session.
- Luna writes the wording. Mika reviews, and `atelier check` runs.

**Local-lane parity (chunk A3, small):** emit `session.tainted` at `local-session.ts` ~2369, 2474, 3093 and 3166.

**Symbols**
- `#session-taint` (in `supervisor/.purpose`)
- `!session.tainted`
- `^session-taint-clamp` (portal.yaml, capability, modelled on `loop-origin-clamp`)

**Spec:** a §3.4 paragraph "Session taint (both lanes)", falsifiers G-TNT-01..07 in §3.4.1, and an Appendix A node.

**Tests**
- `test/session-taint.test.ts`, pure (no platform marker): the `taintCauseOf` table.
- `test/session-taint-session.test.ts` (`// @gnomon-platform: darwin`, like permission-session):
  - G-TNT-01: a WebFetch result taints the session, with exactly one row.
  - G-TNT-02: a rejected WebFetch does not taint.
  - G-TNT-03: a subagent's WebSearch result (with parent_tool_use_id) taints.
  - G-TNT-04: on a tainted session, an outside Read and `mcp__paradigm__*` status get a card; read-only Bash still passes.
  - G-TNT-05: a tainted card's Always is fresh; a click is refused; the standing grant does not cover it.
  - G-TNT-06: a loop session gets a row with cause `loop-origin`.
  - G-TNT-07: a resume inherits the taint.
- An addition to `test/always-standing-rules.test.ts`: `alwaysFresh` is never covered by the standing grant.

**Probe P-A1 (before A1): `p-taint-stream`.** Modelled on `p-replay-order`. Run `node packages/gnomon/probes/run.mjs p-taint-stream`. It records three things:
- (a) subagent tool_use lines appear in stream-json with `parent_tool_use_id`;
- (b) their tool_result lines carry `tool_use_id`;
- (c) WebSearch emits a tool_result.

If (a) or (b) fails, the fallback taints on the parent Task or Agent result whenever the subagent can use the web tools. That costs a lot: most subagent use would taint.

**Risks Aegis will check**
- Ordering: the flag is set before the next decision.
- Subagent coverage.
- Resume inheritance.
- MCP web tools (residual, F5).
- The unlock stays live when a session is tainted.
- Rows carry only the tool name and id, never page text.

### B. Auto-work Tier A (T-2026-11-29-009)

**Route: a kernel verb `gnomon_check`, served by `supervisor/kernel-mcp.ts` like the git verbs.** Chosen over the nested `sandbox-exec` rewrite for four reasons:
1. The kernel builds argv and env itself. There is no Claude Code Bash wrapper or shell snapshot, so the alias and function anchoring problem disappears instead of having to be defended.
2. The kernel runs unsandboxed, so it applies the profile directly, as `#loop-check` does (`kernel/sandbox/loop-check.ts`). It does not depend on nested `sandbox_apply`, which macOS has historically refused with EPERM.
3. Output caps, redaction, timeouts and rows belong to the kernel (`git/verb-exec.ts` `EXEC_OUTPUT_CAP`, `redactOutput`).
4. There is one log-before-effect point.

The cost: the model must call a tool instead of Bash. The tool description and the steer (below) cover that.

**Probe P-B1 (nesting; does not block 8.2.4).** It records whether nesting works, for a possible Bash-transparent rewrite in 8.3. On this Mac:
1. Run `sandbox-exec -p '(version 1)(allow default)' /usr/bin/sandbox-exec -p '(version 1)(allow default)(deny network*)' /usr/bin/true; echo rc=$?`.
2. Then nest under the real session profile:
   - write the profile with `sessionProfileSbpl` from the dist build into the scratchpad;
   - run `/usr/bin/sandbox-exec -f <session.sb> /usr/bin/sandbox-exec -p '(version 1)(allow default)(deny network*)' /usr/bin/curl -sS -m 3 https://example.com`.
3. Record rc and stderr in `probes/results/p-nested-sbx.darwin.json`. The stderr "sandbox_apply: Operation not permitted" means nesting is refused.

**Probe P-B2 (blocks B1): `probes/p-work-check/probe.mjs`.** Run `node packages/gnomon/probes/run.mjs p-work-check --timeout 600000`. It uses a tmp fixture repo (a `node --test` script and a tsc project) and this repo's gnomon-contracts.
- (a) Inside the profile, these pass: `npm test`, `npx --no-install tsc --noEmit`, `node --test`.
- (b) These are refused:
  - TCP to 1.1.1.1:443 and to the kernel's localhost port;
  - reads of `~/.ssh`, `~/.aws`, `~/.npmrc` and `~/.zshrc`;
  - an O_APPEND open of `~/.zshrc` or `~/.gitconfig`;
  - writes outside the roots, and writes to the root's `package.json`;
  - exec of `/usr/bin/open`, `osascript` and `launchctl`;
  - a LaunchServices mach-lookup;
  - `security find-generic-password`.
- (c) The mach-lookup services and read paths the runs actually needed are recorded. Start from none, as loop-check does, and add only what was measured.

**The profile, `#work-check`.** Files: `platform/darwin/work-check-sbpl.ts`, `kernel/sandbox/work-check.ts`, plus registration in `kernel/sandbox/index.ts`. It is default-deny, uses the `loop-check-sbpl.ts` shape, and every path is realpath'd.
- **Read:** the node runtime dirs, `/usr/lib`, `/System/Library`, `/bin`, `/usr/bin`, the toolchain prefixes (Homebrew, node, the global npm prefix, cargo, GOROOT), the roots, the session cache, and the run's private HOME and TMPDIR.
- **Write:** the roots, the private HOME and TMPDIR (`<home>/sessions/<x>-wc<n>`, 0700, made by the kernel), and the session cache.
- **Re-denied for writes after that (the last match wins):**
  - the session policy's `denyWrite` inside the roots (git control files, steering files, worktree guards);
  - every gate-class path under the roots (`manifest/layers.ts` `gateClassPathRule`). A contained run then cannot change what the next contained run executes.
- **Exec:** the system dirs, toolchain dirs and the roots. Denied last: the launchers, the helper, `git-credential-osxkeychain` and `/usr/bin/security`.
- **Other denies:** no network rules at all (F4); mach-lookup only for the list P-B2 measured; no AppleEvents.
- **Last:** read and write denied for the Gnomon home, `LOOP_CHECK_CREDENTIAL_STORES` and `PERSISTENCE_PATHS`.
- **Platform:** darwin only, under `darwinFloor` (macOS 15 plus SIP). On linux and win32, `status.autoWork.available` is false and the mode is not offered.
- **Grant checks:** `assertNoProtectedGrant` runs on every granted path. A root at or above `$HOME` is refused.

**The classifier, `#auto-work`** (`kernel/supervisor/auto-work.ts`). Its input is structured, not a shell string: `{command: test|build|lint|typecheck|run, script?, args?, cwd?}`. The kernel builds argv from it.
- **Families (F3):**
  - JS: `<pm> test`, and `<pm> run <script>`.
    - The package manager is npm, pnpm, yarn or bun, picked from the root's lockfile, never by the model.
    - The script must exist in the root `package.json` and match `^(test|build|lint|typecheck|check|tsc)(:[a-z0-9_-]{1,32})?$`.
    - `npx --no-install tsc|vitest|eslint` is also allowed.
  - Rust: `cargo test|build|check|clippy --offline`.
  - Go: `go test|build|vet ./...` with `GOFLAGS=-mod=readonly GOPROXY=off`.
- **argv0:** resolved through the session PATH to a realpath outside every root.
- **Arguments:**
  - each must pass `prefixMatchRefusal` (`supervisor/prefix-policy.ts`);
  - `--` is refused outright;
  - each family has a closed flag list, e.g. `-t <literal>`, `--run`, and paths inside the roots.
- **cwd:** a root or a directory inside one (K1).
- **Env:** built by the kernel.
  - PATH keeps only dirs outside the roots.
  - HOME and TMPDIR are the private ones.
  - `SESSION_CACHE_ENV` (`policy.ts:303`) is set, with `CI=1` and `npm_config_offline=true`.
  - `NODE_OPTIONS` is never set.
- **Limits:** 15 min timeout; one run per root at a time.

**Suspension when gate-class files change**
- Factor `closureOf` (`kernel/loops/hash.ts:294`) into a generic `closureOfRoots`, sharing the digest cache. It walks every package dir that a workspace argument names.
- The kernel snapshots the closure at the session's first contained run and recomputes it before each run.
- On a change:
  - it writes `auto-work.suspended{why:'gate-class-changed', paths}`;
  - the run becomes a card;
  - a cached-class "Resume contained checks?" card takes a new snapshot when allowed, then writes `auto-work.resumed`.
- Any card for an edit or command on a gate-class path also suspends auto-work at once. The hook point is where auto-edits refuses gate-class paths (`supervisor/auto-edits.ts:114`).

**The gate, `^auto-work-gate`.** A check passes with no card only when all of these hold:
- the effective mode is auto-work;
- the session is not a loop (`mayAuto` already default-denies new refs);
- not tainted;
- not suspended;
- the classifier accepts the call;
- the profile is available;
- `approval.auto{hsid, tool:'gnomon_check', inputHash, modeRef:'mode:auto-work:check'}` was written before the spawn.

Otherwise the call gets a permission card: allow or deny, cached class, no Always in 8.2.4. Even then the run is still contained. The verb never runs uncontained, in any mode.

**Rows and output**
- `work.check` requested, then refused, ran or failed.
- Output goes to the agent capped and redacted, and is never logged.
- The tool's output is repo-controlled text: it is treated as tool output, not as instructions.

**Steer (F1).** In auto-work mode only, a Bash request whose command parses with `simpleArgv` into an allowlisted family is denied. The deny carries a kernel-written line naming `gnomon_check`, with `why:'auto-work-steer'`. Outside auto-work, Bash is unchanged. Luna writes the wording.

**Mode** (`kernel/broker/run-mode.ts`, `kernel/broker/classes.ts:52`)
- `auto-work` is ordered above auto-edits.
- Ceiling: L0 only (F2).
- The `$HOME` refusal applies.
- Tightening is free.
- Loosening from auto-edits to auto-work is a strictness card at cached class: a per-op override when `detail.op` is mode.loosen, from is auto-edits and to is auto-work. Any other jump goes through auto-edits, which stays fresh.
- Opt-in per repo or per session through the picker. The config default `runModes.default` refuses auto-work in 8.2.4.

**Tier B:** out of scope. It is not trivial: it needs a fresh per-repo opt-in, a daily end and a prefix-policy change. `ALLOW_NPM_TEST_PREFIX` stays off.

**GUI:**
- the mode picker gains auto-work, hidden unless available;
- a suspended banner with Resume;
- wording hooks for the contained-check card and the steer line.
- Luna writes the wording; Mika reviews.

**Hardening, chunk B0 (ships regardless)**
- `PERSISTENCE_PATHS` gains:
  - `.npmrc`, `.yarnrc`, `.yarnrc.yml`, `.bunfig.toml`;
  - `.cargo/config`, `.cargo/config.toml`;
  - `.config/pip`, `.pip`;
  - `.gemrc`, `.curlrc`, `.wgetrc`, `.config/direnv`.
- `SESSION_PROFILE_VERSION` moves to 11 (`platform/darwin/session-sbpl.ts:72`).

**Symbols**
- `#auto-work`, `#work-check`, `^auto-work-gate` (portal.yaml)
- `!auto-work.suspended`, `!auto-work.resumed`, `!work.check`
- `$auto-work-check`: session, then kernel-mcp, then `^auto-work-gate`, then `#work-check`, then `approval.auto`, then the result.
- `.purpose` updates: `supervisor/`, `sandbox/`, `platform/`, `broker/` (run modes).

**Spec**
- §3.4 Run modes: the auto-work row, the ceiling and the loosen class.
- §3.4.1: G-AWK-01..11.
- §15.5: a `work-check` profile row.
- §16: Session denies v11, G-SBX-09.
- §A.2 residual: contained runs execute repo code as the user, inside the profile.

**Tests**
- `test/work-check-sbpl.test.ts`, pure, posix paths only, so Windows-safe:
  - the profile has deny default and no network allow;
  - gate-class write denies come after the root allow;
  - credential and persistence denies come last;
  - the launchers are denied;
  - a root at or above `$HOME` is refused.
- `test/work-check-sandbox.test.ts` (`// @gnomon-platform: darwin`):
  - G-AWK-01: `node --test` passes inside the profile.
  - G-AWK-02: network is refused, to a local listener and to 1.1.1.1.
  - G-AWK-03: `~/.ssh`, `~/.aws` and `~/.npmrc` are unreadable; `~/.zshrc` is unwritable.
  - G-AWK-04: `package.json` is unwritable, while a source file is writable.
  - G-AWK-05: exec of `open` and `osascript` is refused.
- `test/auto-work-classifier.test.ts`, pure:
  - the families, and the package manager taken from the lockfile;
  - the script regex and that the script exists;
  - an argv0 inside the roots is refused;
  - `--` is refused;
  - `;`, `&&`, `$(` and `VAR=` are refused;
  - a cwd outside the roots is refused.
- `test/auto-work-session.test.ts` (`// @gnomon-platform: darwin`):
  - G-AWK-06: the auto row is written before `work.check` ran.
  - G-AWK-07: a tainted session or a loop gets a card.
  - G-AWK-08: a gate-class change suspends, and Resume takes a new snapshot.
  - G-AWK-09: in ask mode the call gets a card and the run is still contained.
  - G-AWK-10: the steer applies only in auto-work.
  - G-AWK-11: an L1 ceiling or a `$HOME` folder refuses auto-work.
- Extensions to `run-modes.test.ts` and `strictness-levels.test.ts`: the mode ordering, and the loosen class is cached only for auto-edits to auto-work.
- `session-sandbox.test.ts` (darwin), G-SBX-09: an O_APPEND open is refused for each path Aegis named, including when the root is a subdir of `$HOME`.
- A pure policy test: `PERSISTENCE_PATHS` contains Aegis's whole list.
- GUI: `gnomon-gui/test/modes.test.ts`.

**Risks Aegis will check**
- The profile is the boundary, so the P-B2 evidence and the measured mach list matter.
- Loopback (F4).
- Gate-class write denies inside the profile.
- Closure coverage of workspaces.
- An argv0 planted in a PATH dir (`~/.local/bin` is already write-denied; PATH dirs inside the roots are dropped).
- `npx` fetching (network is denied anyway).
- The session cache, which is Gnomon-made and per repo, so the human's `~/.npm` is never touched.

### C. Wrapper code identity (T-2026-11-30-001)

**Where the check runs: the signed helper.**
- Node cannot call SecCode.
- The wrapper checking itself proves nothing.
- The helper already does exactly this check on its own caller: audit token plus `SecCodeCheckValidity` (`gnomon-helper/darwin/Sources/gnomon-helper/Caller.swift:139-303`).
- A same-user process cannot impersonate the helper.

**Mechanism**
1. **Wrapper** (`gnomon-wrapper/src/kernel.rs:196-218`).
   - The kernel channel becomes `UnixStream::pair()`: one end is the child's stdin and stdout, the wrapper keeps the other, and stderr stays a pipe.
   - `channelKind` already accepts `'socket'` (`cli/launch-tty.ts:281`).
2. **Kernel** (`kernel/identity/helper.ts:409`). In `--wrapper` mode, when fd 0 is a unix socket, the helper is spawned with stdio `['pipe','pipe','pipe', 0]`. The helper then inherits the channel as fd 3. In every other mode, fd 3 is absent.
3. **Helper**: new `WrapperIdentity.swift` and op `wrapper.identity`, in helper 1.12.0.
   - At startup, if fd 3 is a socket, the helper reads `LOCAL_PEERTOKEN` once, then closes fd 3. It never reads the channel.
   - Checks:
     - the token's pid equals the verified kernel's `e_ppid`;
     - that ppid is unchanged after the check and is not 1;
     - a strict `SecCodeCheckValidity` passes against `kernelRequirementBase and identifier "gnomon.wrapper"`;
     - hardened runtime, no get-task-allow;
     - no disable-library-validation or allow-dyld-environment-variables entitlements;
     - not ad-hoc.
   - The dev identifier `gnomon.wrapper.dev` is accepted only by a dev helper (F9).
   - It answers only after `caller.require()`.
4. **Kernel** (`kernel/broker/click-mode.ts`). `ClickHelperPort.wrapperIdentity()` is asked at `start()` while Touch ID is off, and again on every helper respawn.
   - If ok: the kernel logs `wrapper.identity{ok:true}`, then `approval.click.armed{via:'app-identity', modeRowHash, wrapperCdhash}`, with no presence prompt.
   - If not ok, or the helper is older than 1.12.0 (`HELPER_OP_MIN` in helper.ts:63): it logs `wrapper.identity{ok:false, why}`, and `arm()` stays as today.
   - `status.clickApprovals.armedVia`. Replay accepts the new `via` value; nothing else changes there.
5. **GUI:** a Settings line, "Verified Gnomon.app" (Mika). The arm prompt already appears only when the kernel is not armed.

**Probe P-C1 (blocks C1-C3): `p16-wrapper-peertoken`.** Modelled on `p15-sea-peertoken`. Run `node packages/gnomon/probes/run.mjs p16-wrapper-peertoken --timeout 900000`. An ad-hoc run gives `partial`. The founder's run with the signing identity gives `pass`.
- (a) A signed Rust probe app (`gnomon.wrapper.probe`, hardened runtime) spawns the probe SEA over a socketpair. The SEA sees a unix stream socket on fd 0 and fd 1, and readline and stdout work over it.
- (b) The SEA spawns the probe tool with fd 3 = 0. The tool's token pid equals the SEA's ppid, which is the app, the socketpair's creator.
- (c) The probe requirement (identifier `gnomon.wrapper.probe`, Apple anchor, team SW4BMQ8PNL) passes. The production identifier `gnomon.wrapper` fails for the probe app.
- (d) Negatives fail: a python3 or zsh parent that makes its own socketpair, and an ad-hoc copy of the app.
- (e) After the app exits, the SEA's ppid is 1 and the check refuses.

**Fallbacks**
- If (b) fails: the helper checks the kernel's parent by pid (`kSecGuestAttributePid` on `e_ppid`, ppid stable before and after, start time recorded). This is weaker and needs an Aegis ruling.
- If (c) fails, or there is no helper release: the per-launch arm password stays (TD-2026-11-29-496 (1)), and C does not ship.

**Symbols**
- `#wrapper-identity`, `!wrapper.identity`
- `$wrapper-identity-arm`: Gnomon.app, then the socketpair, then the kernel, then helper fd 3, then `wrapper.identity`, then click mode armed.
- `^click-armed` in portal.yaml (none exists today): Touch ID off, AND armed by app identity or one presence, AND an app-bound connection.
- `.purpose` updates: `gnomon-helper/`, `gnomon-wrapper/`, `kernel/broker/`, `kernel/identity/`.

**Spec**
- §11.1: the channel is a socketpair.
- §11.2 rule 2.
- Amend the §0 `8.2:click` row.
- G-HLP-05: the helper refuses a peer that is not the wrapper.
- G-HLP-06: the helper closes fd 3, and a ppid change refuses.
- §A.1 residual: the arm is retired when identity is verified.

**Tests**
- Swift XCTest `WrapperIdentityTests`, driven by facts. Each of these refuses: a wrong pid, ppid 1, ad-hoc, a wrong identifier, dev on a release helper, get-task-allow, entitlement exceptions.
- Rust (`gnomon-wrapper/src/kernel.rs` unit tests and `tests/live_kernel.rs`): the child gets a socket, and the channel round-trips.
- `test/wrapper-channel.test.ts` (`// @gnomon-platform: darwin, linux`): the channel works over a socket.
- `test/helper-spawn-fd.test.ts` (`// @gnomon-platform: darwin, linux`): fd 3 is passed only in wrapper mode with a socket stdin.
- `test/click-approvals.test.ts`, pure, with a fake port:
  - identity ok arms with `via:'app-identity'` and never calls `provePresence`;
  - a failure, or a helper older than 1.12.0, falls back to `arm()`;
  - Touch ID on never asks for identity.

**Risks Aegis will check**
- pid reuse (pidversion);
- a parent swap;
- fd 3 leaking to any other child (every spawn uses explicit stdio);
- dev and release accepting each other;
- dylib injection (the wrapper's `Entitlements.plist` is empty, which is good);
- the WebKit inspector enabled in a release build (check the Tauri devtools feature);
- GUI CSP (the click ruling's medium finding).

### Build chunks (one branch, commits in sequence)
0. **Chunk 0:** the contract move and the kernel-log kinds. Done alone.
1. **Group 1:** these touch disjoint files and can run in parallel.
   - **B0 (hardening):** `kernel/manifest/policy.ts`; `platform/darwin/session-sbpl.ts`; `test/session-sandbox.test.ts`; a policy test; spec §16.
   - **A1 (taint), after P-A1:** `kernel/supervisor/taint.ts`; `kernel/supervisor/supervisor.ts`; the comment in `kernel/supervisor/first-party-reads.ts`; `supervisor/.purpose`; the taint tests.
   - **B1 (profile), after P-B2:** `platform/darwin/work-check-sbpl.ts`; `kernel/sandbox/work-check.ts`; `kernel/sandbox/index.ts`; the profile tests.
   - **B2 (classifier):** `kernel/supervisor/auto-work.ts`; the `closureOfRoots` factor in `kernel/loops/hash.ts`; the classifier test.
   - **C1 (helper), after P-C1:** the Swift files, XCTest, and the 1.12.0 version bump.
   - **C2 (wrapper):** `gnomon-wrapper/src/kernel.rs` and its channel reader, plus the Rust tests.
2. **Group 2:** sequential, because these share supervisor.ts and daemon.ts.
   - **B3:** `kernel/supervisor/kernel-mcp.ts`, `supervisor.ts`; `kernel/broker/run-mode.ts`, `kernel/broker/classes.ts`; the daemon wiring; the session tests; `^auto-work-gate` in portal.yaml.
   - **C3:** `kernel/identity/helper.ts`, `kernel/identity/hardware.ts`; `kernel/broker/click-mode.ts`; the daemon start order; the tests; `^click-armed` in portal.yaml.
3. **Group 3:** one GUI chunk, combining A2, B4 and C4. Run `atelier system which` and `atelier check`; Mika reviews; Luna writes the wording.
4. **Group 4:** the sweep. Spec, Appendix A and `.purpose` files; lore, then `paradigm_reindex`; Aegis reviews the whole branch before the PR.

### Founder decisions
- **F1.** The Tier A route is the kernel verb `gnomon_check`, plus a steer-deny on Bash in auto-work mode.
- **F2.** Entering auto-work: cached class from auto-edits (Aegis: "no presence to enter"), L0 ceiling only, opt-in per repo or session, never the config default. STANDING_TUPLES stays unchanged; choosing fresh presence instead adds `mode.loosen:auto-work` in Chunk 0.
- **F3.** The families: JS package-manager test and allowlisted run scripts, `npx --no-install` tsc/vitest/eslint, cargo (`--offline`), go. Python and make are out.
- **F4.** No loopback networking in the work-check profile for 8.2.4. Revisit with measured failures.
- **F5.** Only WebFetch and WebSearch taint. Third-party MCP web tools are a recorded residual.
- **F6.** Auto-edits and learned-rule matches keep working on a tainted session. The floor's line "none of these auto-passes apply on a tainted session" conflicts with §7, so Aegis needs to confirm.
- **F7.** Taint lasts the whole session and cannot be cleared in 8.2.4.
- **F8.** Ship helper 1.12.0 in 8.2.4, which the founder signs and notarizes, plus the founder's signed p16 run. Without it, C falls back to the per-launch password.
- **F9.** The dev wrapper identifier `gnomon.wrapper.dev` is accepted only by a dev helper.
- **F10.** Tier B stays out of 8.2.4.

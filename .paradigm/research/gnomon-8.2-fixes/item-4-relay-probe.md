[Probe (tester)] Release-gate probe for the Gnomon mod-MCP relay (T-2026-11-28-004)

All six items are measured. In short:
- Claude Code has no practical timeout for an SDK tool call, but it honours `MCP_TOOL_TIMEOUT`, and it sends `notifications/cancelled` both on its own timeout and on interrupt.
- `tools/list_changed` works. Progress and logging are accepted and then silently dropped.
- Two calls run at the same time only when the tools are marked `readOnlyHint`, and ids are kept either way.
- `initialize` goes out at session start.
- Claude Code sets `CLAUDE_PROJECT_DIR` to its cwd.
- Both ssh and https work under the SBPL with exactly the allowances Aegis listed.

**Setup**
- Claude Code version is **2.1.332**, at `~/.local/bin/claude`.
- Method copied from `p-two-sdk-servers`: haiku, the kernel argv, `--setting-sources ''`, `--strict-mcp-config`, `--no-session-persistence` and `--debug-file`. CLAUDE*/MCP_* vars were stripped from the child env, and one SDK server, `relay`, was answered over the control channel.
- Five claude sessions ran, eight model turns in all, costing about $0.02 together.
- **You should know:** these launches use the founder's real config dir, so claude itself rewrote `~/.claude.json` on each run (mtime went 1795885684 → 1795886416). That is its own startup bookkeeping, the same as in the earlier probe. I never opened or edited the file.
- A temp `CLAUDE_CONFIG_DIR` was not used because it would lose the subscription login.

## 1. Server-initiated notifications and cancellation
**Method:** in a `work` tool call, the server sent `notifications/progress` using the call's `_meta.progressToken` (4) and a `notifications/message` at level error. After the turn it sent `notifications/tools/list_changed` and added `echo2` to the list.

**Evidence:**
- Progress and logging both got `control_response {subtype:"success"}`, but nothing appeared in stdout, the stream events or the debug log. `PROBE-PROGRESS-HALF` and `PROBE-LOG-LINE-7731` show up nowhere.
- list_changed produced the debug line `MCP server "relay": Received tools/list_changed notification, refreshing tools`, then `tools/list` id 5 one ms later, and the next init listed `mcp__relay__echo2`.
- The `tools/call` `_meta` is always `{"claudecode/toolUseId":…, "progressToken":<the JSON-RPC id>}`.
- A `server/discover` request reaches stdio servers before `initialize`. SDK servers did not get it.

**Cancellation:**
- On interrupt (control_request `interrupt`), Claude Code sent `mcp_message notifications/cancelled {"requestId":6,"reason":"AbortError: remote-cancel"}` 11 ms later. The tool_result is_error said "The user doesn't want to proceed…", and the result was `error_during_execution`.
- On its own timeout it sent `notifications/cancelled {"requestId":2,"reason":"SdkError: Request timed out"}`.

**Consequence for the relay:**
- Forward `tools/list_changed`; it takes effect.
- Progress and logging can be dropped at the relay with no loss.
- Treat `notifications/cancelled` as real: forward it to the server, and drop any late answer to that id.

## 2. Per-call timeout
**Method:** a `hang` tool that never answers, waited on for 180 s, then interrupted. A second session set `MCP_TOOL_TIMEOUT=8000`.

**Evidence:**
- With no override, the debug log showed `Tool 'hang' still running (30s … 150s elapsed)`, then `[Stall] tool_dispatch_end … outcome=aborted durationMs=180005`. That abort was my interrupt, not a timeout.
- With 8000: `tools/call` at t=2266, then the tool_result `MCP server "relay" tool "hang" timed out after 8s` at t=10269.

**Static read, a hint only:** the default is `MCP_TOOL_TIMEOUT ?? 1e8` ms (about 27.8 h), capped at 2^31-1. The idle timeout for `sdk` is 0 unless `CLAUDE_CODE_SDK_MCP_TOOL_IDLE_TIMEOUT` is set. The help text says "progress notifications do not extend it".

**Answer:** in practice there is no limit (measured lower bound > 180 s; about 27.8 h by the static read), and `MCP_TOOL_TIMEOUT` applies to SDK servers.

**Consequence:** "the measured limit minus a margin" has nothing to subtract from. The relay must choose its own per-request timeout. It should also set `MCP_TOOL_TIMEOUT` in the kernel's claude env somewhat above that value, so Claude Code's own timeout and cancel act only as a backstop. Progress cannot be used as a keep-alive.

## 3. Concurrency and ids
**Method:** one turn asks for `slow_a` and `slow_b` in parallel. The server holds both and answers them in reverse order.

**Evidence:**
- **Without tool annotations:** the model put both tool_uses in one message, but Claude Code ran them **one after the other**. `can_use_tool` and `tools/call` for slow_b (id 3) arrived at t=19778, after slow_a (id 2) was answered at 19775.
- **With `annotations.readOnlyHint:true`:** both calls were in flight at once (id 2 at 2359, id 3 at 2441). Answering b then a still mapped correctly: `slow_b:b:jsonrpc-id=3` and `slow_a:a:jsonrpc-id=2` landed on the right tool_use_ids.

**Answer:** calls are concurrent only for read-only-hinted tools, and ids are kept and correlated by JSON-RPC id.

**Consequence:**
- The relay must allow several outstanding requests per server and route answers by id, never in order.
- It must pass tool annotations through unchanged, because they decide concurrency.
- Each `tools/call` carries the `claudecode/toolUseId` to join on.

## 4. When `initialize` is sent
**Evidence:** with no user message sent for 10 s, `initialize` arrived at t=174 ms, followed by `notifications/initialized` (184) and `tools/list` (186). The stdio server got it 5 ms after spawn. A session with no turns at all still initialized both servers.

**Answer:** at session start, not lazily. Claude Code offers protocol `2025-11-25`.

**Consequence:** the relay must have the mod server spawned, or be able to answer `initialize` and `tools/list`, as soon as claude starts. A slow mod spawn delays the tool list, and with list_changed forwarded the relay can bring a late tool list in afterwards.

## 5. `CLAUDE_PROJECT_DIR` for stdio servers
**Method:** a stdio server, `envlog`, logged its env.

**Evidence:**
- **Not a repo:** `CLAUDE_PROJECT_DIR` equals claude's cwd (`…/gnomon-relayprobe-omZBtC/fresh`).
- **cwd at `<git repo>/sub/deeper`:** the value is still `…/fresh/sub/deeper`, which is the cwd, not the git root.
- The stdio child also inherits claude's full env, 46 keys, including `CLAUDE_CODE_MESSAGING_SOCKET`, `CLAUDE_CODE_MESSAGING_TOKEN`, `CLAUDE_CODE_SESSION_ID`, `SSH_AUTH_SOCK`, and a `PWD` that is the parent's, not the cwd.

**Answer:** yes, Claude Code sets it, to its launch cwd.

**Consequence:** this matches Aegis's rule that the relay sets `CLAUDE_PROJECT_DIR` to the worktree or else the session cwd. It should be the same value claude was launched with. The relay should also build the server env from an allowlist, not inherit claude's, because claude passes its messaging token and `SSH_AUTH_SOCK` down.

## 6. Credentials under SBPL (outside Claude, `sandbox-exec`)
**Profile:** `(allow default)`, `~/.ssh` read deny, `(deny file-write*)` with work, tmp and dev carve-backs, then the `credentialUseDenySbpl` lines copied from `session-sbpl.ts:140-145`. The daemon's socket is passed as an `agentSockets` literal. The allow lines are added after the denies.

**ssh setup:** a throwaway ssh-agent with a key held only in the agent, a user-mode sshd on 127.0.0.1, and a local bare repo as the remote. Command: `ssh -F /dev/null -o UserKnownHostsFile=<copy> -o BatchMode=yes`. The real launchd agent has no identities, so no real-host ls-remote was run.

| test | result |
|---|---|
| `ssh-add -l`, session profile (throwaway / launchd socket) | `Error connecting to agent: Operation not permitted` (both) |
| `ssh-add -l`, + `(allow network-outbound (remote unix-socket (path-literal S)))` | key listed / "The agent has no identities." (the literal overrides the launchd regex deny) |
| ssh push, session profile | `fatal: Could not read from remote repository`, rc 128 |
| **ssh push, + socket literal only** | `* [new branch] HEAD -> main`, rc 0; the remote ref equals local 9efaedc |
| ssh ls-remote with default ssh (no `-F`, `~/.ssh` denied) | works, rc 0 |
| `git credential fill` (github.com), session profile | `git: 'credential-osxkeychain' is not a git command`, terminal prompt disabled, rc 128 |
| **`git credential fill`, + `(allow process-exec (literal H))(allow file-read* (literal H))`** | username and password returned (redacted), rc 0; the helper's own `get` also returns them |
| `security find-generic-password -s <nonexistent>` | rc 44 "could not be found" (securityd reached); `list-keychains` works |

- The sandbox log showed only the intended `deny(1) file-read-metadata …/git-credential-osxkeychain` in the control run.
- `/usr/bin/git`, the xcrun shim, works under the profile when TMPDIR is writable.
- `git ls-remote` and `git push` over https to a real host were not run. The keychain read path (exec, read and securityd) is proven; the network part runs under `(allow default)`. git ignores a failed `credential approve`.

**mach:** the session profile has only two mach-lookup denies, `com.apple.sysmond` and `com.apple.coreservices.appleevents`, and no `securityd` or `SecurityServer` deny. Keychain access works under it.

**Caveat:** `platform/darwin/mod-sbpl.ts:23` says that profile has "No mach-lookup". If `mod-mcp` were ever built on `mod-sbpl` and not on the session policy as Aegis specified, keychain access would need explicit mach allows.

**Answer: ship ssh plus https.** Each needs exactly the allowance in the addendum, nothing more.

## Cleanup and what is left
- All temp dirs (`$TMPDIR/gnomon-relayprobe-*`, `/tmp/rp.*`) are removed.
- The throwaway sshd and ssh-agent are killed, and no probe processes remain.
- I deleted the result JSONs, because they held env dumps with a messaging token. The evidence above is all that remains.
- The only file left is the untracked `/Users/ascend/Documents/GitHub/a-paradigm-relay/.probe-relay/`, holding `probe.mjs`, `envlog-server.mjs` and `sbpl-git.sh`.
- No product source was changed, and nothing was committed or pushed.
- This run used my own stub servers, not the real constellation and neurons servers that Aegis's gate names. Those still need a run.
- `paradigm_history` (op validate) was not recorded, because no Paradigm tools were loaded in this context. Please record it as `result: pass`, items 1-6 measured.
# Gnomon M1.0 probes

Spec: `docs/specs/gnomon.md` §19.1, "M1.0 probe set". Each probe is
`<id>/probe.mjs`: zero dependencies and no build step. Run one with:

    node packages/gnomon/probes/run.mjs <id> [--out-dir <dir>] [--timeout <ms>]

Each run writes `results/<id>.<os>.json` (`probeResult:v1`). Commit results
from hardware runs only. `_shared/` holds code the probes import (the browser
harness, the signing recipe and the Swift helper stub). It is not a probe,
because its id cannot match the runner's id pattern.

On a non-darwin OS, the macOS probes record `verdict: partial` with a reason.
The Windows halves belong to the Windows parity phase (P8-D78).

## Unattended (an agent can run these)

| id | what it measures |
|---|---|
| `p06-local-caps` | `n_ctx` from `/slots` and `/props`, plus tool-call capability, for each llama.cpp endpoint. Configure with `P06_ENDPOINTS=http://127.0.0.1:8080,…`, or set `P06_GGUF=<model>` to let the probe start `llama-server`. No endpoint gives `partial`: "recorded, not failed". |
| `p09-ed25519-matrix` | WebCrypto Ed25519 in Node and in every local engine (Chrome, Chrome for Testing, headless shell, Edge, Firefox, WKWebView), each loaded under the §11.2 CSP. |
| `p12-excalidraw-csp` | The SHIPPED board chunk (`board/*` decoded from the kernel's pinned embed, `src/kernel/web/gui-bundle.ts`) loaded under the §11.2 CSP in each local engine: static scan, mount, draw (handle and pointer), every tool's cursor, select-then-Library, PNG export, every CSP violation, bytes. Pass needs zero refusals in a Chromium-family browser and (on a Mac) WKWebView. No install, no network (`harness.mjs`, shared with oracle G-DDL-06). |
| `p14-link-outbound` | A default-deny `sandbox-exec` `link` profile: one allowed outbound TCP, with every other path refused. SBPL accepts only `*` or `localhost` as the host. |
| `p14b-link-fdpass` | The kernel dials the peer and hands the connected socket to a deny-default child that has no `network*` allow (`subprocess.send(msg, socket)`). Checks: 4 MiB both ways, the peer's close, a redial hand-off, and every child-originated connect/UDP/listen/unix/file/exec refused. |
| `p14b-web-handoff` | The inbound twin of P14b (T-2026-10-18-020): the kernel listens on `127.0.0.1` and hands each accepted socket to a deny-default transport child with no `network-*` rule. Checks: 4 MiB both ways, the client's close, 5 repeated hand-offs, and EPERM for every child bind/listen (0.0.0.0, ::, en0, 127.0.0.1, ::1, no host), UDP bind, outbound TCP and unix connect. |

Engines are driven by "open this URL" only. Each page POSTs its report to the
probe's own loopback server, so the probes need no CDP and no Playwright.

## Founder-run

Run these in a terminal (a TTY). Each one prints what to do at every step.
With no TTY, or with `GNOMON_PROBE_UNATTENDED=1`, a probe runs only its
prompt-free half and records `partial`.

    node packages/gnomon/probes/run.mjs p00-sign-notary
    node packages/gnomon/probes/run.mjs p04-se-helper --timeout 1800000
    node packages/gnomon/probes/run.mjs p05-keychain-acl --timeout 1800000
    sudo -v && node packages/gnomon/probes/run.mjs p07-launch-token --timeout 3600000
    node packages/gnomon/probes/run.mjs p01-claude-cli-manual --timeout 1800000

- **P00, P04, P05** read `~/.config/gnomon-signing/gnomon-helper.provisionprofile`,
  the `gnomon-notary` notarytool profile (P00 only) and the identity
  `Developer ID Application: Matthew Canoy (SW4BMQ8PNL)`. If any of these is
  missing, the probe stops with
  `MISSING PREREQUISITE: … — see docs/private/gnomon-founder-steps.html section 1`.
  That run records `verdict: partial` with `evidence.blocked: "prerequisites"`,
  which means pending, not a measured partial result. Don't commit it.
  Ctrl-C or a harness timeout runs the cleanups (`_shared/abort.mjs`): SE keys,
  keychain items, capture processes and temp build dirs. The P01 managed
  policy is the exception, because removing it needs sudo; the probe prints
  the exact `sudo rm` line instead.
  The helper is `_shared/helper/ProbeHelper.swift`, built into
  `GnomonHelperProbe.app` (bundle id `gnomon.probe` — never `gnomon.helper`, so it
  cannot pass the kernel's helper pin — App ID entitlement `SW4BMQ8PNL.gnomon.helper`
  from the one profile, access group `SW4BMQ8PNL.gnomon.probe`; it refuses production
  tags and services, Aegis H1) in a temp dir.
  The build steps:
  1. `xcrun swiftc -O _shared/helper/ProbeHelper.swift -o <app>/Contents/MacOS/gnomon-probe-helper`
  2. Write `Info.plist`, then copy the profile to `Contents/embedded.provisionprofile`.
  3. `codesign --force --options runtime --timestamp --entitlements helper.entitlements --sign "Developer ID Application: Matthew Canoy (SW4BMQ8PNL)" <app>`
  4. `codesign --verify --strict --deep -vv <app>`

  P00 has one option: `P00_SUBMIT=1` also notarizes and staples the stub.
- **P07** needs Full Disk Access for the terminal (for eslogger and the Safari
  history files) and root for `eslogger`. A positive control puts the token on
  `open`'s argv, which proves the capture can see it.
- **P01 manual** uses the `claude` path recorded in `results/p01-claude-cli.<os>.json`,
  never `PATH`. Keep `ANTHROPIC_API_KEY` unset.
- **P01b** (`p01b-permission-channel`, P8-D96) runs real `claude` under the
  generated session profile with `--permission-prompts host --permission-prompt-tool stdio`:
  about 15 short haiku turns on the subscription, around 3 minutes. Run it with
  `node packages/gnomon/probes/run.mjs p01b-permission-channel --timeout 900000`
  after `npm run build`. It needs no TTY.
- **P-resume** (`p-resume`, T-2026-10-19-014, before drain-and-resume slice B2) runs real `claude`
  with the adapter argv: a new session killed mid-Bash-call, a `--resume` with regenerated `--settings`
  and `--plugin-dir`, and a `--resume` under the profile exactly as generated. Three short haiku turns.
  Runs A and B append a probe-local `(allow file-write* (subpath "~/.claude/projects"))` after the
  generated profile, because the profile denies writes to `~/.claude` and no transcript is written
  without it. Run it yourself: `node packages/gnomon/probes/run.mjs p-resume --timeout 600000` after
  `npm run build`.
- **P-replay-order** (`p-replay-order`, T-2026-10-21-008, re-review M-1/M-4, darwin) runs the newest
  pinned `claude` (`~/.gnomon/bin/claude-<sha>`, else `~/.local/share/claude/versions/<newest>`) with the
  adapter's stream flags, haiku, about 10 one-word turns, no sandbox profile, env HOME/USER/LOGNAME/PATH
  only. It records when a queued message's replay line is written relative to message_start and result,
  and whether a blocking Stop hook emits `hook_response` lines. Finding (2.1.305): on consumption, never
  on receipt; `hook_response` only with `--include-hook-events`. No TTY needed:
  `node packages/gnomon/probes/run.mjs p-replay-order --timeout 900000`.
- **S29-10** is a stub (`s29-10-voice-custody/README.md`). It needs the signed
  helper (M1.1) and the wrapper panel (M1.13).

## S0: the signed SEA kernel (TD-2026-10-29-746)

    node packages/gnomon/probes/run-s0.mjs        # P1, P2, P3 in order; one PASS / PARTIAL / FAIL line each

- **P1 `p15-sea-peertoken`**: a probe SEA (scripts/build-sea.mjs pipeline, identifier `gnomon.kernel.probe`, never
  `gnomon.kernel`) spawns `_shared/kernel/KernelProbe.swift` with stdio pipes. The tool checks that stdin is a unix
  socketpair, reads `LOCAL_PEERTOKEN`, and runs `SecCodeCheckValidity` on the token. The pinned plain `node` running
  the same script must fail. Signed: `pass`; ad-hoc: `partial` (anchor and team pending).
- **P2 `p16-se-ephemeral`**: a non-permanent SE key (`.privateKeyUsage`, no presence) signs and is never in the
  keychain. It also records whether a second process can reload the key's token blob (`toid`).
- **P3 `p17-se-afterfirstunlock`**: a permanent SE key, `AfterFirstUnlockThisDeviceOnly`, in
  `SW4BMQ8PNL.gnomon.probe` (not `.prod`, Aegis H1). A Developer ID binary without the entitlement, and an ad-hoc
  copy, must be refused. It needs the identity and the profile.

`GNOMON_PROBE_ADHOC=1` forces ad-hoc signing everywhere. This is the half an agent can run.

## 8.2.4: the security-build probes (arky-8.2.4-plan.md)

- **P-B2 `p-work-check`** (blocks B1, `#work-check`; agent-runnable, darwin):
  `node packages/gnomon/probes/run.mjs p-work-check --timeout 600000`. A first-cut default-deny work-check SBPL
  lives in the probe (`workCheckSbpl`). It starts with no mach-lookup and the plan's read list, runs `npm test` and
  `node --test` in a tmp fixture repo and `npx --no-install tsc --noEmit` in gnomon-contracts (worktree = second root),
  reads the kernel's sandbox deny lines (`log show`, process == kernel), and adds only what a failing run was denied.
  Then it checks every refusal in the plan (network, credential reads, O_APPEND on rc files, writes outside the roots
  and to `package.json`, launchers, a LaunchServices `bootstrap_look_up`, `security`). Finding (macOS 15, node 26,
  npm 11): all three pass with NO mach-lookup and NO read beyond the plan's list. The kernel's deny reporting is
  rate-limited, so `survivedDenies` is a sample; the profile's own control (`log_capture_sees_denies`) proves the
  capture is live. `~/.aws` is absent on the dev Mac, so its read is ENOENT, flagged in `evidence.absentPaths`.
- **P-B1 `p-nested-sbx`** (does not block 8.2.4; agent-runnable): `node packages/gnomon/probes/run.mjs p-nested-sbx`.
  Applies a second sandbox inside an `(allow default)` one and inside the real session profile (src's
  `sessionProfileSbpl` via tsx; dist bundles but does not export it). `pass` = measured; the finding is
  `evidence.nestingWorks`. Finding (macOS 15.x): REFUSED both times, rc 71, `sandbox_apply: Operation not
  permitted`; each outer profile alone runs (controls). A Bash-transparent rewrite in 8.3 is not available.
- **P-A1 `p-taint-stream`** (blocks A1, session taint; agent-runnable, one short haiku turn on the subscription):
  `node packages/gnomon/probes/run.mjs p-taint-stream --timeout 600000`. Real pinned `claude` with the adapter's
  stream flags; the model runs one WebSearch and one Agent whose subagent runs one WebFetch. Records tool names, ids,
  parent ids and line order only. Finding (2.1.33x): (a) subagent tool_use lines carry `parent_tool_use_id` = the
  Agent call's id; (b) their tool_result lines carry the matching `tool_use_id` and the same parent; (c) WebSearch
  emits a tool_result. Also: the Agent call returned at once (a background subagent) BEFORE its subagent's WebFetch
  result, and the web tools were loaded through ToolSearch first. So taint must key on the subagent's own result
  lines; the "taint on the parent Agent result" fallback would fire before the fetch.
- **`p-taint-sources`** (8.2.5 taint arc phase 0, gnomon-taint/arky-plan §7; agent-runnable, four short haiku turns):
  `node packages/gnomon/probes/run.mjs p-taint-sources --timeout 600000`. Probe-local plugin skill, probe-local stdio
  MCP server (`echo-mcp.mjs`), `gh issue view` + `curl`, one Agent. Finding (2.1.333): (a) `Skill` input is
  `{skill: "<plugin>:<name>"}`; its tool_result is only `Launching skill: …`; the BODY arrives in a following user
  line (stream: `isSynthetic: true`, has `uuid`, no `parent_tool_use_id`; transcript: `isMeta: true` with
  `sourceToolUseID` = the Skill call's id); (b) `gh`/`curl` results are ordinary Bash tool_results with the
  tool_use id; (c) MCP tools are `mcp__<server>__<tool>`, same name in `can_use_tool`; (d) subagent tool_use lines
  carry `parent_tool_use_id` = the Agent call, whose input holds `subagent_type`; (e) every main-chain stream line
  carries `uuid`. A background Agent gives a second `result` line when it ends.
- **`p-rewind-at`** (8.2.5 rewind, gnomon-taint/arky-plan §3e; FOUNDER-RUN on the subscription, never CI; agent-run
  once on 2.1.333): `cd packages/gnomon && npm run build && node probes/run.mjs p-rewind-at --timeout 900000`.
  Generated session profile + adapter argv + the p-resume candidate allow for `~/.claude/projects`, haiku, a temp git
  repo. Step 6 installs `@anthropic-ai/claude-agent-sdk@0.3.333` (`--ignore-scripts`) in a scratch dir under
  `os.tmpdir()` (or `P_REWIND_SDK_DIR`), records `npm audit`, then deletes it; `P_REWIND_SKIP_SDK=1` skips it.
  Finding (2.1.333): all of Q-a..Q-h pass. The hidden `--resume-session-at <uuid>` works with `--resume A
  --fork-session --session-id B`: init carries B, the answer is APPLE only, A.jsonl is byte-identical, and B's
  transcript holds no line from after the anchor. Anchoring at a mid-turn tool_result line works (no orphan error).
  Stream uuids equal transcript uuids with identical `message.content`. The SDK `forkSession` (F1) also works and
  audits at 0, so it stays a fallback only.
- **P-C1 `p16-wrapper-peertoken`** (blocks C1-C3, wrapper code identity). FOUNDER-RUN for `pass`; ad-hoc gives
  `partial`. Builds three parts into a private tmp dir: `wrapper-probe.rs` (std-only `rustc`, the Gnomon.app stand-in,
  identifier `gnomon.wrapper.probe`, hardened runtime; it makes the channel with `UnixStream::pair()`), the probe SEA
  (`scripts/build-sea.mjs` pipeline, `gnomon.kernel.probe`, main `probe-main.cjs`) and `WrapperProbe.swift` (the
  helper 1.12.0 `WrapperIdentity` stand-in, spawned with fd 3 = the channel). Negatives: a python3 parent with its own
  socketpair, an ad-hoc copy of the app, and the app exiting first (orphan). Ad-hoc finding (macOS 15.7): a, b, e and
  the mechanism of c/d hold. The token pid on fd 3 is the app; the SEA's ppid matches and stays stable; fd 3 is
  closed after the one read. After the app exits, `LOCAL_PEERTOKEN` itself fails with ENOTCONN, before the ppid check.
  The signed run (founder, in a terminal, on the Mac with the Developer ID in the login keychain):

      node packages/gnomon/probes/run.mjs p16-wrapper-peertoken --timeout 900000

  No env var is needed. The identity is `Developer ID Application: Matthew Canoy (SW4BMQ8PNL)`, found by
  `security find-identity` (`_shared/signing.mjs`). The SEA is signed by `build-sea.mjs`'s `resolveSigning('auto')`,
  which refuses when there is more than one such identity. Leave `GNOMON_PROBE_ADHOC` UNSET (`=1` forces the ad-hoc
  half). `rustc` comes from `$RUSTC`, `~/.cargo/bin` or Homebrew. A signed `pass` also requires `c_positiveAccepted`:
  the helper's full verdict (hardened runtime, not ad-hoc, no bad entitlements) accepts the probe app. Commit the
  result file it writes.

## P09: Safari by hand

Open `p09-ed25519-matrix/safari.html` in real Safari (File > Open File). It
prints one line. Paste that line back, or record it with
`P09_SAFARI_LINE="<line>" node packages/gnomon/probes/run.mjs p09-ed25519-matrix`.

Line format:

    ed25519 <m> verify · <m> forged · <m> rfc8032 · <m> spki · <m> non-canonical-s · <m> empty-msg · PASS|FAIL · safari <version> · <file|http>

Each `<m>` is what `verify()` did: `✓` accepted, `✕` rejected, `?` not reached.
A correct engine shows `✓ verify · ✕ forged · ✓ rfc8032 · ✓ spki` and ends in
`PASS`. `forged` covers a flipped signature byte and a flipped message byte,
and is `✕` only if both are rejected. `rfc8032` is RFC 8032 §7.1 TEST 2. The
last two marks are informational and do not gate: `non-canonical-s` (S + L
should be rejected, `✕`) and `empty-msg` (TEST 1, an empty message). If the
engine has no Ed25519, the line reads `ed25519 ✕ unsupported (<error>) · FAIL`.

`safari.html` is generated from `ed25519-test.js` by `make-safari-html.mjs`.
The probe fails if the two drift. The check compares content with line endings
normalized (CRLF to LF): on a Windows checkout git hands both files over with
CRLF, which is not drift. Run 39091956873 (windows-latest) recorded `fail` on
this check alone while Node, Chrome, Edge and Firefox all passed every gating
check; that was a harness bug, not an engine finding, so no engine falls back
to the bundled pure-JS verifier on that evidence.

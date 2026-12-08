# Aegis review: Gnomon 8.2.4 taint arc + D4 kernel (c82898809..HEAD)

Saved by the orchestrator from Aegis's hand-back. The full text is in the session transcript; this file records the verdict, rulings and findings. Aegis reviewed by reading code only: no shell, no tests run, nothing signalled. Items marked [UNVERIFIED] need a probe or a test.

## Verdict
Do NOT merge until B1 and H1–H7 are fixed or the founder accepts them. M1–M9 may follow with tracked tasks.

Signalling discipline holds: no code path signals a process the kernel did not spawn or attribute.
- Sweep: kills only pids matching ancestry/group AND marker-denied AND control-allowed (spawn-sweep.ts:76-108). Unattributed pids are counted, never named.
- git-sweep timeout: kills only its own child.
- gnomon_run and work-check: kill only groups they created.
- Two narrow pid-reuse windows remain (M5, L4).

## Rulings on the ten questions
1. **Orphan attribution by marker + control.** Sufficient as identity, but keep failing closed until these all land:
   - (1) a start-time bound on the orphan;
   - (2) the kill happens inside the helper, after an immediate re-check of start time and both sandbox_check answers (closes M5);
   - (3) a test that only the session spawn ever carries spawnMarker;
   - (4) a helper integrity check (H6);
   - (5) more than 64 orphans means fail, never kill;
   - (6) a ledger row per orphan kill.
2. **Relayed mod MCP servers keeping network.** Not acceptable as built (M1).
   - (a) a mod without an egress grant runs with no network;
   - (b) a mod with egress goes only through the mod EgressProxy to its granted hosts;
   - (c) no exact-rule auto-pass on a tainted session.
3. **Voice Continue.** Sound for 8.2.4, with L1: refuse on handOnly, record the real presence, and add a TTS echo guard [UNVERIFIED].
4. **Memory dir.** Not acceptable (H1). The guarded profile denies memory writes; otherwise add a memory-dir hash sweep.
5. **Own-.jsonl link.** Not acceptable (H2). Deny symlink creation in carved dirs (SBPL vnode-type SYMLINK; probe it) and add a kernel scrub at exit.
6. **lsof.** Acceptable for 8.2.4. Bound concurrent lsof runs (L2). libproc can come later.
7. **Sweep helper with no pin.** An integrity check is required (H6):
   - release builds: codesign requirement;
   - dev builds: sha256 baked into the kernel;
   - always: refuse a helper whose realpath is inside a session root or is group/other-writable;
   - SEA only (L5).
8. **Re-pin grant class.** The class is correct, but the card cuts the text (M8). Show it whole or as a diff, or refuse.
9. **Repo key.** Acceptable pre-release. A row whose repo is not in common-dir form is re-placed by hsid; add a fold test.
10. **Clearing taint without a human.**
    - deleted-retirement launders marks (H4); reverted is sound;
    - the read check fails open (L3);
    - explicit recover is ungated (H3);
    - Paradigm review is not bound to the text shown (M3);
    - everything else is human-only or only widens taint.

## BLOCK
- **B1.** The human's Claude Code allow rules bypass the hold, the taint clamp and F4's per-call MCP card.
  - Where: mcp-servers.ts:699-725 (user permissions.allow honoured); supervisor.ts:3302 (the hold sees only can_use_tool); proxy rule 2 admits every http/sse MCP host for the claude pid.
  - Fix:
    - (a) Tainted spawns write permissions.ask for Bash, WebFetch and mcp__<name> into policy.json. Probe that ask from --settings beats a user allow; otherwise use --setting-sources without user.
    - (b) Proxy rule 2 admits only servers with no user allow rule.
    - (c) Send interruptLine at the first intake while the choice is pending.
    - (d) Add a falsifier.

## HIGH
- **H1.** Bash writes into the shared memory dir leave no mark (supervisor.ts:2584-2607, 1493; mark-watch.ts:307-319).
- **H2.** Symlink planting in the carved transcript, tasks and memory dirs lets an outside-Gnomon `claude --resume` write through to ~/.zshrc and similar (session-sbpl.ts:15-27, 319-324; transcript-dir.ts:50-54).
- **H3.** Explicit `paradigm_session recover` is ungated (paradigm-mcp context.ts:717-720; paradigm-id-scan.ts:81-84, 147-150; mark-watch.ts:286-299). Fix: (a) recover returns nothing when PARADIGM_AUTO_RECOVERY=0; (b) the kernel taints inherited-file on a recover/handoff read when recoveryLive.
- **H4.** `deleted` retirement drops the hashes, which launders marks through worktree removal or moves into ignored paths (file-marks.ts:118-123, 189-197; mark-watch.ts:210-219). Fix: retire the path but keep a hash-only index until reviewed; a vanished root is `root-gone`, not deleted.
- **H5.** [UNVERIFIED] Daemon couriers under the guarded profile: LaunchServices URL open, trustd AIA/OCSP fetch, SystemConfiguration, dnssd. Fix: extend p-guard-sbpl, deny what Claude can run without, and name the rest as residuals.
- **H6.** The sweep helper runs unsandboxed with no integrity check (spawn-sweep.ts:186-226); see Q7.
- **H7.** The gnomon_run card doesn't say the command may run code written after outside text (net-run-verb.ts:140-153). Fix: add the unreviewed line and name operands that carry marks. Founder decision: optionally refuse while operands carry live marks.

## MEDIUM
- **M1.** Mod relays have open network (mod-mcp-sbpl.ts:69-80, mcp-outside.ts:282-287); see Q2.
- **M2.** The review diff can hide content (-diff attribute, binary, truncation). Fix: `git diff --text --no-ext-diff --no-textconv`; no batch review of truncated items; flag binary items.
- **M3.** Paradigm review is not bound to the shown text hash (file-review.ts:248-268).
- **M4.** [UNVERIFIED] The kernel runs unsandboxed git (filters, .gitattributes) in a session-controlled worktree. Fix: a read-only no-network profile for kernel git, or skip in-tree attributes.
- **M5.** Pid reuse between the sweep listing and kill (net-guard.ts:161-166). Fix: kill inside the helper.
- **M6.** gnomon_run descendants outlive the run with full network. Fix: a per-run marker and sweep.
- **M7.** Exact Always rules on egress-holding MCP tools still match when tainted (rules.ts:181-188).
- **M8.** The re-pin card truncates the server's words (mcp-server-cards.ts:150-177).
- **M9.** [UNVERIFIED] Session-principal kernel-socket ops with egress are not enumerated against taint.

## LOW
- **L1.** Voice path: refuse on handOnly, record the real presence, add the echo guard (broker.ts:858-862, 1212).
- **L2.** Unbounded concurrent lsof (egress-proxy.ts:255-264).
- **L3.** The read check fails open on an exception or an evicted id (supervisor.ts:2558-2560, 2016-2019).
- **L4.** A second group kill after the grace period on a possibly empty group (work-check.ts:323-333, 354-355; net-run-verb.ts:191).
- **L5.** The helper fallback to execPath/dist outside a SEA (spawn-sweep.ts:200-210).
- **L6.** Wording: the enable and mark cards copy the re-pin "Use the new words" line (mcp-server-cards.ts:393, 748).

## Checked and sound
- marker placement and lifecycle;
- the respawn order (hold, deny, stop, wait, sweep);
- the guarded profile and its verification;
- the proxy (nonce, 443, peer=claude, private-address check, windows);
- gnomon_run gating;
- the D7 git.push and mod-bridge fixes;
- lifts only at `on`;
- the settings guard;
- human-only gates for review, reset and back;
- the never-standing kinds.

## Aegis: Gnomon 8.2.4 batch review (feat/gnomon-8.2.4-fixes)

Saved by the orchestrator from Aegis's hand-back (Aegis had no Write tool in this run). Aegis also had no Bash: the review read the worktree at `/Users/ascend/Documents/GitHub/a-paradigm-824` against `arky-8.2.4-plan.md`, `aegis-floor.md` (§4, §7), `aegis-click-ruling.md` and TD-2026-11-30-560, without a git diff or test runs. Not reviewed: starting-roots, and the dim-view offset + repin. The modhost restart-cap code was skipped as asked. Paths are relative to `packages/gnomon/src` unless the path names another package.

**Verdict: BLOCK until the hardlink/rename probe (B1) runs. Once B1 passes and H1–H3 are fixed: approve with fixes.**

### Rulings
- **F6:** confirmed, with one carve-out. Auto-edits and exact, prefix, file and repo-edits rules keep passing on a tainted session: their input is fixed by the human, or bounded by the prefix policy (which bans network, interpreters and destructive programs). Tool-scope rules (Claude Code MCP per-tool+op, and brokered tool rules) stop matching while tainted, because their input is unbounded and model-written (H3). §7 governs. The floor's closing line becomes: "None of the Tier A, outside-read, Paradigm-read or tool-scope-rule auto-passes apply on a tainted or loop session. Read-only Bash, auto-edits and exact, prefix and file rules do."
- **Click on entering auto-work:** refused. It takes a fresh password, or a standing grant that names `mode.loosen:auto-work` (F2). Loosening to auto-edits stays a click, per TD-2026-11-29-496 (H2).
- **standingMayCover:** fix confirmed. It needs a CHANGELOG security line (L8).

### BLOCK
**B1. Hardlinks and renames are untested in the work-check profile** (UNVERIFIED either way)
- Where: `platform/darwin/work-check-sbpl.ts:148-164`, `probes/results/p-work-check.darwin.json`. Probe section b tests opens and appends, never link(2), rename(2) or symlink-then-write. `test/work-check-sandbox.test.ts` (G-AWK-03/04) doesn't test them either.
- Scenario:
  1. In auto-work, auto-edits writes `test/x.test.mjs` with no card. It contains `fs.linkSync('/Users/<u>/.zshrc','z'); fs.appendFileSync('z','alias git=…')`, or the same through a link to `<root>/package.json` or `<root>/.git/config`.
  2. `gnomon_check {command:'test'}` auto-passes.
  3. If the sandbox authorises the write by the link's own path (`<root>/z`, which the root allow covers), the denies on shell files and protected names never match.
- That is floor §4's `~/.zshrc` threat. Rename has the same open question: moving a protected file away, or another file into a protected name.
- Fix:
  - Add rows to P-B2 and G-AWK-03/04: link `~/.zshrc`, `~/.gitconfig`, `<root>/package.json` and `<root>/.git/config` into the root, then write and O_APPEND through the link. Rename `package.json` away and a file onto `package.json`. Make a symlink into a denied path, then write through it.
  - If any write lands, deny link creation in the profile, using the SBPL link operation if the probe shows one exists. Failing that, auto-work does not ship.
  - The floor said "once containment is proven". This is the one write path containment hasn't been shown to cover.

### HIGH
**H1. A contained run can write the shared session cache**
- Where:
  - `kernel/sandbox/work-check.ts:119,135,141`: `cacheReal` goes into the write allow.
  - `platform/darwin/work-check-sbpl.ts:119,148`.
  - `kernel/supervisor/work-check-verb.ts:416` passes `s.work.sessionCache`.
  - `kernel/manifest/policy.ts:303` (`SESSION_CACHE_ENV`: npm, xdg, go-build, go-mod, bun, pip).
- Scenario:
  1. A test, written by auto-edits, runs with no card and rewrites entries in the shared cache: npm packuments or `_npx` packages, an xdg tool such as a downloaded browser or node-gyp, or go-build objects.
  2. Later, the human approves a harmless-looking Bash card in the same repo (`npx playwright test`, `go test`, an `npm i` without a lockfile).
  3. That command runs the poisoned cache contents in the session profile, which has network.
- Auto-edits can't write the cache, so this is a new cardless write path. It doesn't show in `git diff`, and it turns F4's no-network rule into "no network until the next card".
- Fix:
  - Give each session's contained checks their own cache, e.g. `<home>/sessions/<x>-wccache` (0700, made by the kernel, never in the session profile), pointed at by `SESSION_CACHE_ENV` inside the run.
  - Or mount the session cache read-only in the profile and send cache writes to a private copy.
  - Re-run P-B2 `npm test` and `npx tsc` with the split.

**H2. Entering auto-work is a click while Touch ID is off**
- Where:
  - `kernel/broker/classes.ts:102,113,125`: `MAC_CLICK_DECISIONS.strictness` allows `allow`, and `CLICK_STRICTNESS_OP = 'mode.loosen'`, whatever `detail.to` is.
  - The callers: `broker.ts:1367` (`#clickRefusal`), `broker.ts:1388` (`#suspicions`), `log/replay.ts:330`.
  - `run-mode.ts:537` even records `presence:'click'` for this card.
- Scenario: Touch ID is off and the app is armed by identity, so no password at all this launch. One click on "Loosen <repo> to auto-work" makes every test and build run with no card. F2 says entering auto-work takes FRESH presence, and a click involves no presence at all.
- Fix:
  - Pass `to` (from `r.detail.to`, or `card.detail.to` in replay) into `macClickRefusal`.
  - Refuse `kind==='strictness' && decision==='allow' && op==='mode.loosen' && to==='auto-work'`, so it falls through to fresh presence.
  - Replay flags a click on such a card as `click-beyond-table`.
  - Add a test to `click-approvals.test.ts` and `auto-work-session.test.ts`.
  - The standing-grant tuple (F2) keeps working, because the standing path runs only when there is no click.

**H3. Tool-scope rules match on a tainted session (the F6 carve-out)**
- Where:
  - `kernel/supervisor/rules.ts:615-617`: a Claude Code MCP rule matches the same tool and `op`, with any other input.
  - `kernel/supervisor/supervisor.ts:2090-2095`: `alwaysRule` is called with no taint context.
  - By contrast, `supervisor.ts:2072-2073` does drop the Paradigm read pass when tainted.
- Scenario:
  1. A session has a cached Always on `mcp__paradigm__paradigm_lore` op `record`, or habits, protocol or decision writes. Floor §6 allows those.
  2. The session reads a hostile page.
  3. The injected text calls the tool with attacker-written content. It passes on the rule with no card and lands in `.paradigm/`, which is gate-class because it steers agents. Future sessions read it as context.
- Brokered local-lane tool rules have the same shape.
- Fix:
  - Add `tainted: s.taint !== null` to the `alwaysRule` ctx.
  - In `#matchOne`, return null for `match:'tool'` rules (the cc branch and the `mcp:` branch) when tainted. Exact, prefix, file and repo-edits rules keep matching.
  - Have the card's taint line say it ("this tool asks first").
  - Add a test, G-TNT-08.
  - Check that the local lane's taint gate (`kernel/local/tool-broker.ts` ~976) covers non-destructive tool rules too.

### MEDIUM
**M1. A contained run's grandchildren survive the run**
- Where: `kernel/git/verb-exec.ts:51,58,72`, `work-check-verb.ts:384,432`. The runner spawns the process with no process group of its own. SIGKILL at the timeout hits only the exec'd child, and the promise resolves on `close`, which waits for every holder of the pipes.
- Scenario A: a test starts a background process that keeps stdout open. `runWorkCheck` never resolves: SIGKILL kills npm, but the grandchild still holds the pipe. `#busyRoots` keeps the root forever, and auto-work in that repo is stuck until a restart.
- Scenario B: a detached grandchild that closes its stdio keeps running in the profile after the `ran` row, after its private dir is gone, and across a Resume snapshot. It silently rewrites source files after the human has reviewed the diff, with no `approval.auto` row.
- Fix:
  - Spawn the check `detached: true`, so it gets its own process group.
  - Resolve on `exit` plus a short grace period rather than on `close`.
  - Kill the whole group (`kill(-pgid)`) on exit and on timeout.
  - Track the run with `children` like other kernel children.
  - Record setsid escape as a §A.2 residual: the process stays contained, but outlives the run.

**M2. A missed taint when a tool name is evicted**
- Where: `kernel/supervisor/supervisor.ts:172-176` (`bounded`, `TOOL_ID_CAP = 1024`, first in first out), `:1627`, `:1692-1694`.
- Scenario: a WebFetch or WebSearch tool_use is recorded, then more than 1024 other tool uses (a large subagent burst) evict it before its result arrives. `s.toolNames.get(id)` is then undefined, `taintCauseOf` returns null, and the session is never tainted. This fails open.
- Fix: keep web tool_use ids in their own small set that is never evicted (web calls are rare). Or, when evicting an entry whose name is in `TAINT_TOOLS` and whose result hasn't been seen, taint at once (fail closed).

**M3. node_modules and Yarn PnP files can be written with no card** (pre-existing, and now inconsistent)
- Where: `kernel/manifest/layers.ts:300-325` (`GATE_DIRS` and `GATE_FILES` don't include `node_modules`, `.pnp.cjs`, `.pnp.loader.mjs` or `.pnp.data.json`). `kernel/supervisor/auto-edits.ts` has no node_modules check.
- Scenario: in auto-edits (and so auto-work), the agent edits `node_modules/.bin/vitest` or `.pnp.cjs` with no card. The human's next `npm test` or `yarn` in their own terminal runs it uncontained, with network and the full home. The work-check profile already write-denies node_modules (`WORK_CHECK_EXTRA_DENY_DIRS`), but auto-edits doesn't, and `.pnp.*` is writable by the contained run too.
- Fix: add `node_modules` (dir) and `.pnp.cjs`, `.pnp.loader.mjs`, `.pnp.data.json` (files) to the gate-class lists. Gate-class rules are name-based and case-folded, so the profile picks them up automatically. Add test cases.

**M4. Taint ordering for `gnomon_check` relies on the tool's permission request** (UNVERIFIED)
- Where: `work-check-verb.ts:390` reads `s.tainted` when the call is served. `supervisor.ts:1971-1983` approves the tool's permission request through the stdout queue.
- Risk: the ordering holds only if every `gnomon_check` call is preceded by its permission request in the same queue, after the WebFetch result line.
- Scenario: if Claude Code ever calls the tool without asking (a settings allow, or a client change), a check could auto-pass while the taint-setting result line is still waiting in the queue.
- Fix: refuse the auto pass unless this call's permission was approved through `#onPermission`, matched by `toolUseId`. Or drain the session's stdout queue before reading taint. Add a test where a WebFetch result line and a `gnomon_check` call arrive in one chunk.

**M5. The standing grant bundles auto-work entry by default**
- Where: `packages/gnomon-gui/src/core/standing.ts:27,126-127`. `grantRequest` always sends every tuple, now including `mode.loosen:auto-work`.
- Scenario: the human presses the usual "today's grant" button to cut Always prompts. For 12 h that also pre-approves loosening that repo to auto-work, with no separate choice. F2 accepts the tuple, but intends a deliberate act.
- Fix: leave `mode.loosen:auto-work` out of the default bundle. Offer it as its own line the human opts into on the grant card, or only from the auto-work picker.

### LOW
- **L1. The dev helper accepts the release identifier.** `packages/gnomon-helper/darwin/Sources/gnomon-helper/WrapperIdentity.swift:90-91,186`. The kernel enforces strict pairing (`kernel/identity/helper.ts:415-416`), so there's no hole today. Fix: a dev helper matches only `gnomon.wrapper.dev` (F9's intent).
- **L2. The wrapper's CLI passthrough doesn't refuse `up --wrapper`.** `packages/gnomon-wrapper/src/kernel.rs:252-269`. `gnomon-wrapper --cli -- up --wrapper`, with a socketpair the caller made as stdin, makes the signed app the kernel's parent. The identity check still refuses, because the peer token is the caller, not the kernel's parent (pid-mismatch). As defence in depth, refuse `up`, `dev up` and `--wrapper` in `parse_cli`.
- **L3. The work-check profile can read the whole Homebrew prefix.** `kernel/sandbox/work-check.ts:133`. That includes `/opt/homebrew/var` (database data) and `/opt/homebrew/etc`, and the run's output goes back to the agent. The session can read these already, so nothing is gained, but narrow it to `bin`, `lib`, `Cellar`, `opt` and `share`.
- **L4. Refused calls are logged with a guessed family.** `work-check-verb.ts:480-485` (`guessFamily` defaults to `js`), so the audit record is inaccurate. At the next contract move, allow `family:'unknown'` or make family optional before classification.
- **L5. Local-lane taint rows use a made-up uuid.** `kernel/supervisor/local-session.ts:2428`. The rows are a record only and can never be inherited. Document this, or key local-lane inheritance by hsid.
- **L6. Taint residuals to record in spec §A.2:** Bash network commands a card approved (`curl`, `gh api`, fetches of foreign repos) don't taint; third-party MCP web tools don't taint (F5).
- **L7. Repo-key residuals, accepted:**
  - A legacy rule re-keys once in whatever repo now sits at its path.
  - On Linux without birth time, only `dev:ino` tells re-clones apart.
  - An 8.2.3 standing grant stops covering after the upgrade. That fails closed (friction only). Add it to the CHANGELOG's "changes you may notice".
- **L8. CHANGELOG.** Add a Fixed/Security line for `standingMayCover`: the 8.2.3 notes say "an Always on a loop session needs a fresh password", but a live `permission:always` standing grant covered it; that is now fixed for loop and tainted sessions. Update the 8.2.3 "Known risks with Touch ID off" line about app identity only if the founder's signed p16 run passes and C ships.
- **L9. probeGroup parsing** (`kernel/lifecycle/process-control.ts:172-229`). A malformed `ps` line for a live member is skipped, which in theory could make a group read as zombie. With `LC_ALL=C` this is implausible. No change needed.
- **`.yarn/releases` in the closure (LOW).** `.yarn/releases/*` is a directory rule, so it is not in the suspension closure. Add `.yarn/releases` to `closureOfRoots`.

### Answers to the builder's flagged items
- **Executable configs:** `.pnpmfile.cjs`, `vitest.*` and `eslint.config.*` are in the closure (`isClosureName`). All three, plus `.yarn/**`, are write-denied in the profile (verified against `layers.ts` `GATE_CLASS_NAMES`). The real gap is `.pnp.*` (M3). The text-based `gateClassTargets` misses quoted, globbed or substituted words; it is a defence-in-depth hook only, and the closure re-hash and profile denies carry the boundary.
- **node_modules:** write-denied in the profile (`WORK_CHECK_EXTRA_DENY_DIRS`), not in auto-edits (M3).
- **Shared session cache:** H1.
- **argv0 realpath + PATH filtering:** verified. PATH dirs inside the roots are skipped. The first hit decides, and its realpath must lie outside the roots. argv0 is pinned and re-checked before spawn. The run's PATH is filtered the same way. `.local/bin` is persistence-denied.
- **Click table and `mode.loosen` to auto-work:** H2.
- **Rows that need family and hashes before classification:** L4.

### Verified as correct
- **standingMayCover:** applied at `broker.ts:1010` on both the helper-signed and client-signed paths. The click path is refused through `alwaysClassOf` (`:1372`). The supervisor sets `alwaysFresh` for taint or loop (`supervisor.ts:2165`).
- **Taint triggers:** set synchronously in the result-line handler (`:1691-1695`), first in, first out. Peer send is marked before any await (`:2461-2465`). Loop origin and inherited taint are marked at spawn, before wiring (`:1401-1404`). The inheritance fold only adds, and a read error counts as tainted. Rows carry the tool name and id only.
- **Auto-work gate:** `approval.auto` is written before the spawn. The classifier re-runs and suspension is re-checked before the spawn. Loop, taint and local sessions get a card. No path runs a check uncontained. Resume re-snapshots before `auto-work.resumed`.
- **Profile:** default deny with no network rule (P-B2: TCP to 1.1.1.1 and localhost get EPERM). No mach-lookup. Protected-file write denies come after the root allow. Keys, credential stores and persistence paths are denied last, by realpath. Launchers, the helper, `git-credential-osxkeychain` and `security` cannot be exec'd. P-B1 shows nested sandbox-exec is refused, so the kernel route is right.
- **Wrapper identity:** the audit-token SecCode is pid-version bound, so pid reuse fails. The kernel's parent pid is checked three times and never 1. Strict validation, hardened runtime, no get-task-allow, no library-validation or dyld entitlements. fd 3 is closed at helper start and never read. No `'inherit'` stdio anywhere in the kernel's `src/`. Devtools exist only in debug builds, and the GUI's CSP is `script-src 'self'`.
- **Click mode:** the armed row is written before the launch is armed, on the first app-bound connection. A helper exit disarms an identity arm (`click-mode.ts:242-250`). The kernel holds strict release/dev pairing.
- **B0:** `PERSISTENCE_PATHS` holds the plan's full list (`policy.ts:388-421`).
- **Auto-work entry rules:** never the config default (`budget/config.ts:86`); entered from auto-edits only; L0 only; a home-folder root is refused.

### Before merge
B1 probe → H1, H2, H3 → M1, M3 (both small) → the rest can follow in the same branch or be tracked as tasks.

# Arky: Gnomon 8.2.5 auto-work and release-lock plan (main at 2a0663a8, 2026-12-02)

Verified by the orchestrator: AUTO_WORK_OFFERED (work-check-verb.ts:61), homeShaped (gnomon-gui/src/core/modes.ts:165), guessFamily (work-check-verb.ts:503-508). Item 001.4 (app.js cap) is already on main in b1cde9192: closed, not in the batch.

## 1. Auto-work families (001.2)
Families are already CLASSIFIED (vitest/eslint as NPX_TOOLS, cargo as a classifier case; auto-work.ts:63, 157-159, 341-351). The limit is `AUTO_WORK_OFFERED = {families:['js','npx'], npx:['tsc']}` (work-check-verb.ts:61).

- vitest: writes node_modules/.vite and bundles a TS config into node_modules/.vite-temp/; both hit the write deny from WORK_CHECK_EXTRA_DENY_DIRS=['node_modules'] (work-check-sbpl.ts:39, :160).
- cargo is refused today, fail closed: argv0 is the rustup proxy ~/.cargo/bin/cargo, so prefix(argv0Real) grants all of ~/.cargo (work-check.ts:150, 153). That contains credentials(.toml), so assertNoProtectedGrant throws (transport.ts:125-126) → sandbox-unavailable. HOME is rewritten to the private home (work-check.ts:165), so RUSTUP_HOME/CARGO_HOME must be explicit.
- Extra finding: workCheckToolchain grants ~/.rustup/toolchains read+exec to every family, js included (daemon.ts:1256, work-check-verb.ts:578).

Changes:
- work-check-sbpl.ts (WORK_CHECK_PROFILE_VERSION → 2): per root, after the gate-class deny, allow writes under `^<root>/(.*/)?node_modules/\.vite-temp(/[^/]+)?$`; deny symlink creation there (`(deny file-write-create (vnode-type SYMLINK) …)`), file-link stays denied. `.vite/vitest/` only if measurement shows vitest fails with its cache off. NEVER `.vite/deps` (optimized deps = code a later run executes).
- work-check.ts: new input `familyGrants {readExec, read, readLiteral}`; argv0 rule: if prefix(argv0) is under $HOME grant only dirname(argv0); add <CARGO_HOME>/credentials{,.toml} to the last-deny list and forbiddenTrees; pin grant realpaths and re-check in runWorkCheck's moved-check (:381-391); update the WORK_CHECK_PROFILE declaration.
- auto-work.ts: AutoWorkContext gains cargoHome, rustupHome (kernel env or ~/.cargo / ~/.rustup, realpath'd once); autoWorkEnv('cargo') sets CARGO_HOME, RUSTUP_HOME, RUSTUP_AUTO_INSTALL=0, CARGO_NET_OFFLINE; drop `--ext` from eslint flags (ESLint 9 flat config rejects it).
- cargo grants: read+exec <CARGO_HOME>/bin, <RUSTUP_HOME>/toolchains; read <CARGO_HOME>/registry, <CARGO_HOME>/git, literal <RUSTUP_HOME>/settings.toml. NEVER the <CARGO_HOME> subpath, config.toml (can set rustc-wrapper) or credentials*. Lock-file writes (.package-cache, .package-cache-mutate, .global-cache) only as literals and only if measured necessary. Linker: read+exec realpath of `xcode-select -p` (CLT) + read /private/var/db/xcode_select_link, asserted not under $HOME.
- work-check-verb.ts: workCheckToolchain per family (cargo only); AUTO_WORK_OFFERED from measured passes; WORK_CHECK_TOOL_SPEC wording (Luna).
- Measurement probe packages/gnomon/probes/p-work-check-families/probe.mjs (`node packages/gnomon/probes/run.mjs p-work-check-families --timeout 900000`), using the BUILT classifyAutoWork + runWorkCheck, collecting `log show` Sandbox denies. Pass: `npx --no-install vitest run <one file>` in gnomon-contracts; `npm test` on a fixture whose script runs vitest with a .ts config; `npx --no-install eslint <file>`; `cargo test|check|clippy --offline` on a zero-dep crate, a build.rs crate, a crate with a pre-fetched dep. Negative (must refuse): read ~/.cargo/credentials.toml or config.toml; write ~/.cargo/registry, node_modules/.vite/deps, node_modules/x/index.js; symlink in .vite-temp; TCP. Results → probes/results/p-work-check-families.darwin.json.

Tests: SBPL carve-out regex units (.vite/deps stays denied); argv0 narrowing; cargo plan has no grant containing credentials; pins re-checked; per-family toolchain; AUTO_WORK_OFFERED ⊆ passes in the results file.

Risks: ship vitest/eslint even if cargo misses. Aegis sign-off: .vite-temp write + symlink rule; any .vite/vitest grant; ~/.cargo subdir reads + lock-file writes; CLT read+exec; argv0 prefix rule; profile v2.

## 2. Unavailable reason (001.3)
homeShaped matches `^/(Users|home)(/[^/]+)?$` (modes.ts:165-169), so /Users/Shared reads as home. Kernel truth: isHomeOrAbove (realpath, case-folded; run-mode.ts:151), enforced by #refuseHomeRoot (:393) and #refuseUnavailable (:400).
- Contracts: closed list AUTO_WORK_OFF_REASONS = ['platform','macos-version','sip','no-sandbox-exec','home-root','level']; autoWork descriptor (client-api.ts:190) gains why: 'status.autoWork.why', sessionOff: 'status.runModes.sessions[].autoWorkOff', offReasons.
- Kernel: workCheckAvailability() in work-check.ts → {available, why?} from WORK_CHECK_BACKENDS, darwinFloor().floor, SANDBOX_EXEC; workCheckAvailable wraps it. WorkCheckVerb.status() adds why. RunModes.status() adds autoWorkOff: reason|null per session (machine reason first, then isHomeOrAbove(cwd), then ceiling ≠ auto-work), via new dep autoWorkWhy in daemon.ts. Cache the realpath by cwd.
- GUI: autoWorkOffer reads autoWorkOff, maps to words (Luna's strings); delete homeShaped; missing field (older kernel) → hidden (fail safe).
- Tests: contracts delta + pinned clientApiId; kernel per-floor reasons, /Users/Shared offered, home and above → home-root; GUI auto-work-menu.test.ts:43, 61.

## 3b. family 'unknown' (001.5)
guessFamily falls back to 'js' (work-check-verb.ts:503-508), used at :355, :372.
- event.ts:859: WORK_CHECK_ROW_FAMILIES = [...WORK_CHECK_FAMILIES,'unknown']; keep WorkCheckFamily for input.
- event.ts:2071 validator: row families; 'unknown' only for requested|refused.
- client-api.ts:192: keep families, add rowFamilies.
- work-check-verb.ts:355, 372, 492, 496, 503-508: guessFamily returns the input's valid family else 'unknown'; drop the script heuristic.
- Tests: contracts approvals-824-contracts.test.ts:103, 132-140; gnomon test/auto-work-session.test.ts.
- No change: auto-work.ts:76 + tool schema (:75) input-only; kernel-log.ts:2234; gui render.ts; schemas/event.v1.schema.json (only regenerated ids).
Items 2 + 3b = one contract move: tag 8.2.5:auto-work, new test/auto-work-825-delta.ts, CLIENT_API_ID_8_2_4 pinned, client-api.ids.json regenerated.

## 4. Platform lock
publish-gnomon.mjs:43 refreshes in whatever checkout runs it; :89 only prints a reminder; no workflow references it; release.mjs preflight (:69) only checks npm presence; changesets runs publish only with no pending changesets.
1. `refresh-platform-lock.mjs --check --if-published`: fail when any PLATFORM lock key is a placeholder or its version ≠ the platform package.json version, only if that version is on npm (registry error = fail). Run in release.yml (every push to main) and a paradigm-ci job (every PR); call the same check from releasePreflightProblems.
2. publish-gnomon.mjs after `lock`: if `git diff --quiet -- package-lock.json` is dirty, or differs from origin/main after a fetch, exit 2 with the commit instruction and skip `release`. Idempotent re-runs.
3. Pre-pinning: rejected (new publish-path risk).
Tests: refresh-platform-lock.test.ts (stale version, --if-published with stubbed registry); release-excludes-gnomon.test.ts (preflight lock problem; publishPlan exit when dirty).

## Symbols / .purpose
#work-check, #auto-work, ^auto-work-gate: kernel/sandbox, kernel/supervisor, probes .purpose. #approval-broker: kernel/broker. #gui: gnomon-gui. contracts: gnomon-contracts. #publish-gnomon, #release-publish: scripts. Spec §15.5 / G-AWK rows: profile v2.

## Briefs
- A contracts (first): 2-contract, 3b-contract.
- B kernel (after A): 1, 2-kernel, 3b-kernel.
- C GUI + release (after A, parallel with B): 2-GUI, 4.

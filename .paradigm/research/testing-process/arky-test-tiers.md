# Gnomon test tiers: a testing process for iterating in minutes

Arky (Architect), 2026-12-09, branch feat/standalone. Status: proposed; it needs the founder rulings in section 12.

**Inputs:**
- the repo: gnomon.yml and its .purpose, every vitest config, platform-registry.ts, session-helpers.ts, spec §16 and §19, gate-gnomon-publish.mjs;
- the first macOS-only CI run (a-gnomon PR #1, run 48363429509);
- six a-paradigm CI runs and the Tester's local profile (2026-12-09);
- the Probe report of 2026-11-30 (`a-paradigm/.paradigm/research/test-time/probe-report.md`).

The Paradigm MCP tools (ripple, wisdom, flow) were not available in the design session. Run `paradigm_ripple` on `#gnomon-ci` and `#gnomon-npm-packaging` before step 6.

---

## 1. What the data says

### 1.1 Time

- **Local full run:** `test:gnomon:ci` takes about 165 s on the M4. The gnomon package takes 151–174 s at the default 9 workers, 197 s at 6 and 439 s at 2. `build:gnomon` takes 6.9 s.
- **CI (macos-15, 3 vCPU, 2 workers):**
  - the gnomon suite takes 366 s;
  - the `test` job took 605 s on a-gnomon PR #1;
  - whole runs take 16–26 min;
  - **probes are the longest job every time (13.4–16.3 min; 811 s on PR #1)**, and each board-app shard takes about 11 min;
  - **waiting for a macOS slot costs 5–12 min per run.**
- **The cost is concentrated:**
  - 326 of 376 gnomon files (4,812 of 5,915 tests) each take under 5 s. Together they run in about 30–40 s wall time locally.
  - The other 50 files hold 879 of 1,133 s of summed time:

| Group | About | Main files | Notes |
|---|---|---|---|
| A packaging (tsup, npm pack, ditto, SEA inside tests) | 180 s | gate-gnomon-publish 94 s, release-pins, app-zip, sea-kernel, release-darwin, pack-roundtrip | changes rarely |
| B real sandbox + fake claude | 205 s | session-supervisor 71 s, permission-session, session-resume, file-marks-session, session-model, session-taint-session | **mostly skipped on CI (SIP off)** |
| C real kernel + dimension mod | 82 s | bridge-attacks (13 s of deliberate pacing), e2e-sip-off (**re-runs all of dimension-bridge-e2e**) | |
| D real git | 84 s | loop-land-git 59 s | |
| F daemon sockets | 80 s | | |
| G mod-host with sleeps | 34 s | | |
| H CPU-bound boards | 56 s | dimension-edit 35 s, dimension-tools 21 s | |

- **Oversubscription makes heavy files slower.** Heavy files run 2–3x slower at 9 workers than at 2, because each worker spawns child processes and the machine runs out of cores.
- **gui** spends 55 % of its time on module imports under `isolate: true`.
- **Duplicated CI steps** cost 30–50 s per run. The honesty step and the four e2e steps re-run files that `test:gnomon:ci` already ran.

### 1.2 Flakes: the root cause is measured

- No timing failures at 2 or 6 workers, and none in 54 isolated runs.
- All timing failures appeared at 9 or more workers, or under external load. Their causes:
  - short wall-clock windows in tests: a 1 s window in dimension-bridge-e2e D, a 400 ms drain in G-TNT-07, a 300 ms fixed-sleep race in G-TNT-11;
  - product timeouts used unchanged in tests: the 5 s RPC and `session.open` timeouts, the mod-host init timeout and the readiness timeouts.
- 56 files use `waitFor(…, 5000)`.
- The CI board-app 1/2 failure on PR #1 is the same class. G-DDL-08 "decide preset 1280×800 slow 4" took 37.6 s, then "the page never reached the board open after /board" (a polling deadline). It passes locally, and the shard was green on a-paradigm's last 10 runs.

### 1.3 Coverage gaps

1. **G-AWK-09 is a real product bug that CI cannot see.** The work-check sandbox exits 255 when `/System/Cryptexes/App/usr/bin` comes before `/usr/bin` in PATH, which is stock macOS `/etc/paths`. CI skips the test because SIP is off, so CI is green while the founder's Mac is red.
2. **The sandbox enforcement suites never run on CI.** GitHub's macOS runners have SIP off, so the `*-sandbox` enforcement blocks and most of group B skip. The workflow says "the merge gate is the recorded local run on a SIP-on Mac", but nothing records or checks that run.
3. **The publish gate runs no tests.** `gate-gnomon-publish.mjs` checks 1–7 cover packaging, signing, pins and audit only.
4. **The gnomon-voice suite (16 files, including its own G-WIN-05 registry test) runs nowhere.** It is not in `test:gnomon:ci` and not in any workflow.
5. **Nine real-Chrome gui files run on no CI runner** (about 1,200 s, 11-30 profile): board-e3-review, dim-session-live, board-leaf-golden, board-e3-app, board-dim, board-c8, board-csp and others.
6. **Typecheck runs last in the CI job,** so PR #1's missing gnomon-gui `@types/react` (a dependency left over from the split, now fixed) turned red at minute 10.
7. **No required status check is configured.** The merge gate today is "the founder sees green".

### 1.4 Constraints

- Every package uses vitest 5.0.5 defaults: forks, isolate, `maxWorkers = cores-1`, no globalSetup.
- Per-test timeouts are raised to 60–240 s in places.
- The test folder is flat (381 files) and has a de facto naming vocabulary: `*-e2e`, `*-sandbox`, `*-session`, `*-daemon`, `*-lane`.
- 175 files carry `@gnomon-platform` markers, enforced by the registry.
- Gating by environment variable already exists: `GNOMON_BROWSER_TESTS`, `GNOMON_E2E_SIP_STUB`/`GNOMON_E2E_REQUIRED`, `PERF`, `SEA_TEST`, `HW_TESTS`, `REAL_CLAUDE`.
- Vitest 5 supports `projects` (each with its own `env`), `--shard`, `--changed`/`related`, blob reports and test tags (`test.tags`, file-level `@module-tag`, `--tags-filter`, `strictTags`).
- An import-graph selector cannot see the main guard edges:
  - 25 gnomon and 53 gui files assert on source text read through `fs` (G-WEB-06 reads `rules.ts`);
  - G-KRN-02 scans `dist/`;
  - integration tests reach the kernel through spawned children;
  - Swift reads the decision vectors JSON.

---

## 2. The recommendation in one paragraph

Classify every test file on two axes:
- **Cost:** unit / integration / package / browser / perf. Declared by a file marker and turned into vitest projects.
- **Must-run:** `guard`. Declared by a file tag and pinned by a registry.

Run **unit tests at full parallelism and integration tests at a capped worker count**. The measured flakes disappear at 6 workers or fewer, and heavy files are faster there. Fix the named short windows and the habit of using product timeouts in tests at their root.

The required PR check is one aggregate check, `gnomon / gate`, with an **8 min p90 budget**. It is made of:
- a Linux job that typechecks first and runs all unit tests;
- **one** macOS job that runs everything else that can run on a hosted Mac.

It asks for one macOS slot, so the 5–12 min queue mostly goes away. Probes, real Chrome, packaging (unless its paths changed) and cross-OS move to push-to-main and a nightly deep run. Local tiers use affected-only selection but always run all unit tests and all guards. There are no test retries. A release needs a tree-bound test receipt from a SIP-on Mac, which the publish gate checks.

---

## 3. Tiers

| Tier | Trigger | Where | Budget | Runs |
|---|---|---|---|---|
| **T0 inner loop** | on save; an agent iterating | local | < 15 s | `npm run t -- <files>`: `vitest related` within the unit project of the touched package; watch mode for humans |
| **T1 pre-push** | `git push` (committed hook) | founder's Mac | **about 75 s target, 2 min max** | `build-if-stale` (≤ 7 s); `tsc -b`; **all** unit projects in every package, voice included (about 35 s); **all** `guard` files whatever their tier; `vitest --changed origin/main` on the integration project at the capped worker count; `test:browser --changed` if GUI or board paths changed |
| **T2 PR gate (required)** | every PR the paths filter triggers on | CI: `gate-fast` (ubuntu) + `gate-mac` (macos-15, **one job**) + `package` and `native-macos` (only when their paths changed) → aggregator `gate` | **8 min p90, queue excluded** | typecheck first; gui `build.mjs --check`; all unit, integration and e2e-stubbed projects in every package; honesty and every other guard, once each |
| **T3 main** | push to main | CI | about 20 min; does not block | T2, plus `package` (always), `native-macos` (always), board Chrome shards, probes P09/P12, and **cross-OS**: Windows + Linux full legs, Windows probes, Windows native |
| **T4 deep (nightly)** | scheduled on main only if main moved since the last green deep run; also `workflow_dispatch` | CI | 60 min or less | T3, plus **every** real-Chrome file (the nine that run nowhere today), `test:perf`, stress mode (§8.4), the timing and tier-drift report |
| **T5 release** | before `publish:gnomon` | founder's SIP-on Mac + a check that CI is green | about 6–8 min local, plus Chrome and perf | `npm run test:release`: everything with `GNOMON_TEST_REQUIRE=all` (a skip because a capability is missing fails), full `test:browser`, `test:perf`, Swift/Rust; writes the receipt (§10) |

**Estimates from the data:**
- **T1:** unit tests about 35 s, plus typecheck, plus the changed integration slice. That is about 60–90 s. The whole suite run locally at 6 workers is 197 s, so the pre-push hook can never cost more than about 3.5 min, even when everything changed.
- **T2:**
  - `gate-fast` (ubuntu): install, build, typecheck, then unit tests. About 1.5–2 min. **A type error goes red at about 1 min, not at minute 10.**
  - `gate-mac`: 366 s is today's gnomon suite at 2 workers. Take out group A (now the `package` job) and the duplicated e2e and honesty steps, and add gui, voice and contracts. With setup, that is about 5–6 min.
  - So T2 takes about 6 min of wall time, plus one macOS queue wait instead of four.
  - Today a macOS-only PR takes 15.5 min (PR #1), and 13.5 min of that is probes.
- **Sharding:** split `gate-mac` into `--shard 1/2` and `2/2` only if its p90 goes over 8 min. Each extra macOS job adds another queue wait, and that wait (5–12 min) costs more than the shard saves.

---

## 4. How a tier is declared, and how classification is kept from rotting

### 4.1 Cost axis: a file marker turned into vitest projects

- **The marker:**
  - `// @gnomon-tier: integration | e2e-stubbed | package | browser | perf | manual`; no marker means `unit`.
  - It has the same shape as `@gnomon-platform` and is parsed by a zero-dependency module `scripts/test-tiers.mjs`, which every `vitest.config.ts` loads the way `platform-registry.ts` is loaded today.
  - Markers, not folders: moving 381 files would break their history, every registry path and every cross-reference in the spec.
- **The root `vitest.config.ts` projects:**
  - `contracts`, `mod-sdk`, `local`, `voice`, `gui:unit`, `gui:browser`;
  - `gnomon:unit`, `gnomon:integration`, `gnomon:e2e-stubbed`, `gnomon:package`, `gnomon:browser`, `gnomon:perf`, `gnomon:manual`.

  Each project's `include` is the file list derived from the markers. The G-WIN-05 platform exclusion stays exactly as it is.
- **Where the current environment gates go:**
  - `GNOMON_BROWSER_TESTS` → `browser`;
  - `PERF` → `perf`;
  - `SEA_TEST` → `package`;
  - `HW_TESTS` and `REAL_CLAUDE` → `manual` (founder hardware or the real claude; run on demand, and the release runs them when `GNOMON_TEST_REQUIRE` names them).

  The variables stay as the switch inside each file, so nothing is lost. The project decides when a file is collected at all.
- **`gnomon:e2e-stubbed` replaces the four duplicated CI steps.**
  - It holds the e2e files the CI steps ran: session-sip-stub, dimension-bridge-e2e, dimension-dogfood, dimension-board-browser.
  - Its project `env` sets `GNOMON_E2E_SIP_STUB=1` and `GNOMON_E2E_REQUIRED=1`. session-sip-stub, which must run unstubbed, is listed with only `GNOMON_E2E_REQUIRED` set.
  - These files are excluded from `integration`, so each runs exactly once.
  - The environment variables stay read only by tests, never by `src`, so the Aegis condition is unchanged.
- **Scripts:**
  - `test:unit`, `test:integration`, `test:guards` (`--tags-filter=guard`), `test:changed`, `test:release`;
  - `test:gnomon` means "everything but browser, perf and manual", as today;
  - `test:browser` and `test:perf` keep their meaning.

### 4.2 Must-run axis: the `guard` tag

- Each guard file carries `/** @module-tag guard */`. Tags are declared in the config with `strictTags` on.
- `packages/<pkg>/test/guards.ts` lists each guard file with its oracle ids and a one-line reason. It is the record you review, as `PLATFORM_REGISTRY` is.
- A guard can never be quarantined, deselected by `--changed`, or moved out of T2. The one exception is that the packaging guards run in T2 when packaging paths change, and always in T3 and T5 (R11).

### 4.3 Anti-rot checks, run inside the unit tier itself

`tier-registry.test.ts` is a guard and a sibling of `platform-registry.test.ts`. It proves, for every package:

1. **The file lists add up.** Every test file is in exactly one project, and the project lists equal a fresh marker scan.
2. **No integration rig hides in `unit`.**
   - A `unit` file must not import the integration rigs: `node:child_process`, `session-helpers`' `sessionWorld`, the daemon and dev-launch rigs, the sandbox-exec helpers, the Chrome launcher, or the packaging helpers.
   - The file names `*-e2e`, `*-sandbox`, `*-session`, `*-daemon` and `*-lane` must not be `unit` either.
   - Either one fails with "mark it `@gnomon-tier: …`".
3. **The guard registry matches the tags in both directions.** A file whose test titles carry a guard oracle id (the list in §5) but has no tag also fails.
4. **Quarantine rows are well formed** (if R7 allows quarantine): each has a task id and an expiry no later than 7 days, and no row names a guard.
5. **Every workspace declares what it uses.** A sibling test, `workspace-deps.test.ts`, checks that every bare import and every `@types/*` that a package's tsconfig and sources resolve is declared in that package's own `package.json`. The PR #1 `@types/react` failure would have been caught by this at T1.

**The nightly timing report** (T4) takes per-file durations from the JSON reporter and compares them with the tier budgets (a unit file under 5 s, which is the Tester's own cut). It reports and files tasks. It never fails the run, because a timing gate would itself be load-sensitive.

---

## 5. Suites that must stay in the required tier (initial guard set)

Derive the final rows with the oracle-id scan in §4.3. Aegis signs off the registry.

- **Kernel fence:** `fence.test.ts` (G-KRN-01; G-KRN-02 scans dist, so it needs the build), `seams-fence.test.ts`, `agent-entry-fence.test.ts`.
- **No dependencies:** `sec-01.test.ts` (G-SEC-01).
- **Honesty:** `honesty.test.ts` (G-HON-02, 03, 05, 06, 07, 08 and their falsifiers); contracts `client-api-doc.test.ts` (the G-HON-04 rule). It runs **once**; the `gate` summary lists each G-HON result by name, so the old separate step is no longer needed.
- **Pinned bytes:**
  - `web-csp-pin` (G-WEB-06);
  - `web-units` (G-WEB-08) and gui `build.mjs --check`;
  - `retired-pins`, `superseded-pins`, `pin-tables`;
  - `identity-helper-pin` (G-HLP-01), `helper-dev-pin`, `sea-voice-pin`, `voice-v2e-client-pin`;
  - `version-lockstep`.
- **Registries:** gnomon and voice `platform-registry` (G-WIN-05), `tier-registry`, `workspace-deps`.
- **Contract ids, replay, conformance:** `m112-replay`, `m112-clients`, `m112-conformance`, contracts `display`, `decision-sig-v2`, `decision-batch`.
- **Socket, web and ABI:** `socket-auth`, `socket-abi` (G-ABI, G-SOCK), `web-endpoint`, `web-sandbox` (profile generation; enforcement runs at T5), `egress-proxy-peer-bound`.
- **Broker:** `approval-broker`, `broker-deny-safe`, `broker-expire-race`, `broker-voice-outside-text`, `auto-work-session` (G-AWK; 09 enforces at T5).
- **Attacks and taint:** `bridge-attacks` (its 13 s of pacing is the attack and stays), `mods-bridge-attack`, `session-taint*`, `taint-allow-bypass-session`, `outside-text-choice-session`.
- **Sandbox and e2e:** every `*-sandbox` file, `persistence-paths` (G-SBX-09), `session-sip-stub`, `e2e-sip-off`, `sip-off-floors`, `dimension-bridge-e2e`. Hosted CI runs their profile and refusal halves; T5 runs their enforcement halves.
- **Kernel log:** `kernel-log*` (G-LOG-06..11). G-LOG-04 stays perf-only, as the spec requires.
- **Packaging guards** (the `package` job; R11): `gate-gnomon-publish`, `release-pins`, `app-zip`, `pack-roundtrip`, `sea-kernel`, `release-darwin`, `launcher-install`.
- **Native, conditionally required:** `swift test` of gnomon-helper (testSharedBindingVectors, Aegis L2), gnomon-voice-io, the wrapper's `cargo test --locked`.

---

## 6. Where real Chrome, probes, packaging, native and cross-OS run

| Suite | PR (T2) | main (T3) | deep (T4) | release (T5) | local |
|---|---|---|---|---|---|
| Packaging (group A, about 180 s) | when packaging paths change (required via the aggregator) | always | always | always | T1 when changed |
| Board Chrome shards | label `ci:browser` | yes | yes | yes | `test:browser --changed` at T1 |
| The nine Chrome files that run nowhere | no | no | **yes (new)** | yes | `test:browser` |
| P09 / P12 probes (macOS) | label `ci:browser` | yes | yes | hardware results, as today | on demand |
| Windows / Linux full legs, Windows probes, Windows native | label `ci:full` | **yes** | yes | the T3 or T4 run on the release tree must be green | none |
| Swift / Rust (macOS) | when native paths change (required via the aggregator) | always | always | yes | on demand |
| `test:perf` | no | no | yes | yes | on demand |
| Enforcement with SIP on (group B, G-AWK-09) | impossible on hosted runners | impossible | impossible | **required by the receipt** | T1 when sandbox or session paths change |

- **Path filters for the conditional jobs:**
  - `package`: `packages/gnomon/scripts/**`, `scripts/{release,publish-gnomon,gate-gnomon-publish,seal-npm-release,write-release-manifest,sync-gnomon-versions}*.mjs`, `packages/gnomon/launcher/**`, `packages/gnomon/seam.json`, `packages/gnomon-darwin-arm64/**`, the tsup configs, every `package.json`, the lock, and the release-manifest sources.
  - `native`: as today.
- **The `gate` aggregator:**
  - it `needs` every T2 job and runs with `if: always()`;
  - it fails when a needed job failed or was cancelled, and passes when a job skipped by its path filter;
  - its summary lists the guard results by oracle id.

  It is the only required check, so the ruleset never changes when jobs are renamed or sharded, and nothing is ever left pending.
- **The PR label `ci:full`** replaces the repo-wide variable `GNOMON_FULL_MATRIX` from TD-2026-12-09-463. A label is scoped to one PR and cannot be left on by accident.
- **Main always runs the full matrix.** The Windows and Linux legs have caught real platform bugs, so they stay one merge away. A red cross-OS leg on main files a task and does not block the next PR, which fits P8-D78 (macOS first, Windows parity later).

---

## 7. Affected-only test selection

- **T0 and T1 use it:** `vitest related` and `--changed`. All unit tests (about 35 s) and all guards still run, so whatever the module graph misses there is cheap to catch.
- **T2 does not use it.** The module graph misses the edges listed in §1.4: source-text fences, dist scans, spawned kernels, the generated gui bundle, the JSON vectors that Swift reads. Selection would save about 2–3 min of `gate-mac`, and the cost would be a PR that is green when it should be red, on exactly the guard-like tests. Moving packaging, Chrome and probes off the PR path gets that time back with no blind spot.
- **Path filters** decide only whether the conditional and optional jobs run (package, native, browser).
  - **Their residual:** a glob that misses a dependency. T3 forces every filter on, and T4 runs everything, so a miss shows up within one merge.
  - **A `filters-cover` test** checks that each glob matches at least one file, and that the board-chunk contracts files equal `CONTRACTS_ALLOW` in `board-build.mjs`.
- **The symbol graph (`paradigm_ripple`) is advice only.** It helps agents pick T0 targets. It does not know which tests cover what, and it never decides what a gate runs.

---

## 8. Fixing load-sensitivity properly (no retries)

The data shows the flakes come from too many child processes competing for cores, combined with short time windows in tests. The fix works on both, in this order.

### 8.1 Cap the integration pool (speed and determinism)

- `integration`, `e2e-stubbed` and `package` run in their own invocation, capped at `--maxWorkers=min(6, cores-1)` locally and 2 on macos-15.
- `unit` keeps full parallelism; it spawns nothing.
- Heavy files are 2–3x faster at low worker counts, and there were zero flakes at 6 or fewer workers. So the split pays for itself: unit tests take about 35 s at full parallelism, and integration runs at its measured best.
- This is test isolation, not masking. These tests assert kernel behaviour, and contention from unrelated test files is not part of the system under test.

### 8.2 Fix the named windows at their root

- **dimension-bridge-e2e D (a 1 s window), G-TNT-07 (a 400 ms drain), G-TNT-11 (a 300 ms fixed-sleep race).** Each waits on the causal event instead: the log row, the drain-complete signal, the child's exit. Where "nothing happens" is the claim, assert it after a causal marker that proves the system got past the point where it would have happened, never after a sleep.
- **G-DDL-08 (board-app, CI PR #1).**
  - Wait on the page's own signal (a DevTools-protocol navigation or load event, or the app's board-ready marker) instead of polling to a deadline.
  - If the claim is a time bound under "slow 4", that half moves to `perf`.

### 8.3 Stop using product timeouts in tests

- The 5 s RPC and `session.open` timeouts, the mod-host init timeout and the readiness timeouts are product behaviour.
- A test that is not *about* a timeout sets it through the existing seams (`DaemonSeams` and the rig options) to a hang-guard value tied to `testTimeout`.
- A test that *is* about a timeout uses the kernel's clock seam or fake timers. The idle exit (10 min), unlock (15 min), TTLs, restart caps and the mod-host sleeps (group G) are clock tests.

### 8.4 Make `waitFor` a hang guard, not a deadline

- **Positive waits.** `waitFor` returns as soon as its condition holds. A 5 s deadline only changes the outcome when the machine is slow, which is exactly the flake. Its default becomes the hang guard (bounded by `testTimeout`). That fixes the positive waits in the 56 files in one place.
- **Negative waits** ("still false after N ms") are found by the same change. A new `expectNever(cond, until: causalMarker)` makes each one fail until it is rewritten per §8.2.

### 8.5 Time as the property moves to `perf`

The remaining wall-clock assertions where the bound *is* the claim (G-ABI-03 "< 50 ms", G-LOG-04, M3) move to `perf` and run serially, as TD-2026-11-30-757 began.

### 8.6 Detection (T4 stress mode)

- Nightly, `integration` runs with `--sequence.shuffle` and an oversubscribed pool (`--maxWorkers=cores*2`).
- A failure there is a finding (a task), caught before it reaches anyone's full run.
- The registry test also runs with gui `isolate: true` (see §9).

Infrastructure retries stay as they are: `rerun-dropped.yml` re-runs only jobs GitHub never picked up. Test retries stay forbidden. Quarantine is R7.

### 8.7 Duplicated work to remove

- **The four e2e steps and the honesty step** re-run files the suite already ran (30–50 s per run). Fixed by the `e2e-stubbed` project and one honesty run.
- **`e2e-sip-off` re-runs all of `dimension-bridge-e2e`.** It should assert only what differs when SIP is off: the floor answer, the stub marks and the refusal reaching the page. The shared bridge cases run once.
- **`loop-land-git` (59 s).** Profile it; it most likely builds a fresh repo for every case where one fixture per describe would do.

---

## 9. Build and runtime caching

**CI:**
- Cache `node_modules` with `actions/cache`, keyed on OS, Node major and the lock hash. The rollup and rolldown binding workaround then runs only on a cache miss.
- Cache SwiftPM `.build`, keyed on `Package.resolved` and the Xcode version.
- Cache cargo `~/.cargo/registry` and `target`, keyed on `Cargo.lock` and the toolchain.
- Cache the Paradigm bundle `.cache/paradigm/<version>`, keyed on `paradigm-bundle.pin.json`.
  - **Security condition:** a cache restore never skips verification. `fetch-paradigm.mjs` re-checks the restored bundle against its manifest and the pinned integrity on every run; a cache hit only saves the download.
- Each job builds once (`build:gnomon` takes about 7–14 s). Sharing build output as an artifact costs about the same, so don't.

**Local:**
- `scripts/build-if-stale.mjs` keeps a **content-hash stamp** per package. The stamp covers `src/`, the tsup config, `package.json` and the stamps of its workspace dependencies. It hashes content, not mtime, so G-KRN-02 can never scan a stale `dist/`.
- `tsc -b` with incremental `.tsbuildinfo`.
- `test:gnomon` and `test:release` always rebuild.

**gui runtime:**
- 55 % of gui time is imports under `isolate: true`. Try `isolate: false` for the `gui:unit` project only.
- The guard is T4, which runs `gui:unit` with `isolate: true` and shuffle. Any test that depends on order or shared state then shows up as a finding.
- If any test needs isolation, mark that file `isolate` in its own project instead of keeping it on for all files.

**Not recommended:** a remote build cache (Turborepo, Nx). It adds dependencies and a trust surface to save seconds.

---

## 10. The release receipt (T5)

- **What it runs:** `npm run test:release` runs every project with `GNOMON_TEST_REQUIRE=all`. This generalises `GNOMON_E2E_REQUIRED` and `GNOMON_BROWSER_TESTS`: a skip because SIP, Chrome, sandbox-exec or work-check is unavailable fails by name. It also runs full `test:browser`, `test:perf` and the native tests. On the founder's M4 this is about 3.5 min for the suite at 6 workers, plus Chrome and perf.
- **What it writes:** `.gnomon/test-receipts/<treeHash>.json` (gitignored), with:
  - `git rev-parse HEAD^{tree}` of a clean tree;
  - macOS version, SIP state, Node and vitest versions, machine;
  - per-project pass, skip and todo counts;
  - the skip list with reasons;
  - the guard count against the number of rows in `guards.ts`.
- **What the publish gate checks:** `gate-gnomon-publish.mjs` **check 8** refuses unless:
  - a receipt exists for HEAD's tree, with SIP on, zero failures and zero unexpected skips;
  - the latest T3 or T4 run on that commit is green (`gh api`; it fails closed on an error, as check 7 does).
- **What it closes:** the receipt turns "the recorded local run on a SIP-on Mac" from prose into a check. G-AWK-09-style "red on the Mac, skipped on CI" can no longer ship.
- **Residual (stated):** the receipt is an honesty device on the founder's own machine, not a signature.

---

## 11. Migration order (small steps; each is one commit and keeps CI green)

1. **Fix the known reds.**
   - **G-AWK-09 in the product:** the work-check profile must allow the cryptex `usr/bin`, or the kernel must build the work-check PATH explicitly. Today it exits 255 on a stock Mac, so this hits daily use as well as the test.
   - Add the gnomon-voice suite to `test:gnomon:ci` and fix what it shows.
   - Add `workspace-deps.test.ts`. (The `@types/react` fix is done.)
   - The gate must start green.
2. **Quick wins on load-sensitivity:**
   - the integration worker cap (as a separate invocation, before projects exist);
   - `waitFor` as a hang guard, plus `expectNever`;
   - the four named windows (§8.2).

   Confirm the suite is flake-free at the default worker count.
3. **Tier markers and projects:** `scripts/test-tiers.mjs`, the root `vitest.config.ts` projects (including `e2e-stubbed` with its `env`), and `tier-registry.test.ts`. Mark about 50 heavy files, the e2e, packaging, Chrome and perf files, and the manual (`HW_TESTS`, `REAL_CLAUDE`) files. `test:gnomon` keeps its meaning.
4. **Guards:** the `guard` tag, the `guards.ts` registries and the oracle-id scan. Aegis reviews the registry.
5. **Local tiers:** `npm run t`, `test:changed`, `test:guards`, a committed `.githooks/pre-push` running T1, and `npm run setup` setting `core.hooksPath`. Measure T1 against its budget.
6. **CI restructure:**
   - `gate-fast` (typecheck first), one `gate-mac`, conditional `package` and `native-macos`, the `gate` aggregator;
   - drop the duplicated steps;
   - browser, probes and cross-OS move to main and labels; labels replace `GNOMON_FULL_MATRIX`;
   - then make `gate` required (R4).
7. **Product timeouts out of tests (§8.3):** clock seams, `e2e-sip-off` deduplication, `loop-land-git` fixture reuse.
8. **Caches:** CI node_modules, Swift, cargo, and the verified Paradigm bundle; local `build-if-stale`; the gui `isolate: false` trial.
9. **`gnomon-deep.yml` (T4):** the Chrome files that run nowhere, perf, stress mode, the timing and tier-drift report, auto-filed tasks.
10. **The release receipt and publish-gate check 8.**
11. **Paperwork:**
    - amend spec §16 (R1) and the §19 "every PR" wording;
    - a decision that supersedes TD-2026-12-09-463 and the "no nightly" part of TD-2026-11-30-757;
    - update `.github/workflows/.purpose` and `scripts/.purpose`;
    - point the gnomon.yml "recorded local run" comment at the receipt;
    - record lore.

### File plan

- **Sub-phase 0:**
  - `scripts/test-tiers.mjs`;
  - `vitest.config.ts` (root projects);
  - `packages/*/test/guards.ts`.
- **Sub-phase 1:**
  - every `packages/*/vitest.config.ts`;
  - markers and tags in test files;
  - root `package.json` scripts;
  - `packages/gnomon/test/session-helpers.ts` (`waitFor`, `expectNever`);
  - `scripts/test-changed.mjs`, `scripts/build-if-stale.mjs`, `scripts/test-receipt.mjs`;
  - `.githooks/pre-push`;
  - the product fix for G-AWK-09 (the work-check profile / PATH).
- **Sub-phase 2:**
  - `.github/workflows/gnomon.yml` and the new `gnomon-deep.yml`;
  - `scripts/gate-gnomon-publish.mjs` (check 8);
  - the `.purpose` files;
  - `docs/specs/gnomon.md` §16 and §19;
  - the decision record.
- **Sub-phase 3:**
  - `tier-registry.test.ts`, `workspace-deps.test.ts`, `filters-cover.test.ts`;
  - the receipt tests;
  - `gate-gnomon-publish.test.ts` cases for check 8;
  - the rewrites of the named-window tests.

### Symbols

- Modified: #gnomon-ci, #test-browser, #test-perf, #gnomon-npm-packaging (the publish gate), and the work-check sandbox component (G-AWK-09).
- New: #test-tiers, #test-receipt, #gnomon-deep-ci, and $release-gate (test:release → receipt → gate check 8 → publish).

---

## 12. Founder rulings

| # | Ruling | Recommendation |
|---|---|---|
| R1 | Spec §16 says Windows CI runs the platform-independent tests **on every PR**. Change that to every push to main, the nightly deep run, and the `ci:full` label. | Yes. It fits P8-D78 (macOS first) and the Mac daily-driver goal, and the Windows signal stays one merge away. |
| R2 | Reverse "there is NO nightly" (TD-2026-11-30-757) for a deep run on main, run only when main has moved. | Yes. Nine Chrome files and `test:perf` currently run on no runner. |
| R3 | Board Chrome and P12 leave the PR path: they run on main, in the deep run and by label, and locally through `test:browser --changed` at pre-push. | Yes. Probes were the longest job in every run (13.4–16.3 min), and Chrome shards take about 11 min. G-WEB-06 and G-WEB-08 stay required. |
| R4 | Make `gnomon / gate` a required status check in the a-gnomon ruleset. | Yes. Today nothing gates a merge technically. |
| R5 | A publish needs a SIP-on receipt for the exact tree and a green T3 or T4 run on that commit. | Yes. It closes the gaps of CI-invisible enforcement (G-AWK-09 is the proof) and of a publish gate that runs no tests. |
| R6 | A Linux `gate-fast` job (typecheck first, all unit tests), required on every PR, or macOS only. | Linux. It goes red in 1–2 min and uses no macOS slot. |
| R7 | Quarantine for non-guard flakes (a task plus a 7-day expiry, run only in the deep run), or none. | Allow it narrowly, as a labelled stopgap; never for guards. With §8 the data predicts it will rarely be used. |
| R8 | A self-hosted runner with SIP on, so enforcement suites run on PRs. | Not on the founder's own Mac: PR code would run beside his keys and `~/.claude`. Revisit only with a dedicated machine that is wiped between runs. |
| R9 | What happens when main goes red at T3 or T4. | Fix forward the same day or revert. The auto-filed task names the job. |
| R10 | Is G-DDL-08 (decide latency on the board) a guard? | If yes, split it: a logic half without Chrome in T2, the real-Chrome half in T3 and T4, any time bound in perf. If no, it stays in T3 and T4 with the §8.2 fix. |
| R11 | Packaging tests (group A, about 180 s) run on a PR only when packaging paths change, and always on main and at release. | Yes. They are release machinery and change rarely. A miss surfaces at T3, and T5 blocks a publish. |
| R12 | One macOS job for T2 (shard only if its p90 goes over 8 min). | Yes. The 5–12 min queue per macOS job costs more than a shard saves. |

---

## 13. Risks and mitigations

- **A filter or selector misses a dependency.**
  - T2 uses no selection.
  - Packaging, native and browser filters are backed up by T3 (every filter forced on) and by T4.
  - The `filters-cover` test keeps the globs from going stale.
- **Classification rots** (an e2e file lands in `unit`). The registry's rig and name checks fail at T1, and the nightly timing report catches the rest.
- **`gate-mac` grows past its budget.** The `gate` summary records its duration, and T4 reports the trend. The move is to shard (R12), not to cut guards.
- **Post-merge reds** (browser, packaging, cross-OS) are accepted by design under R3, R11 and R1, and handled by R9. Guards that need no special hardware stay in T2.
- **`isolate: false` in gui hides a test that depends on shared state.** The T4 isolated, shuffled run catches it, and any file that needs isolation gets its own project.
- **The receipt can be forged.** This residual is stated in §10.
- **The worker cap slows an M4 full run** (197 s at 6 against 165 s at 9). In exchange, the run is free of the measured flakes, and the pre-push hook runs only the changed integration slice.

Sources:
- [Vitest: test tags](https://vitest.dev/guide/test-tags)
- [Vitest: tags config](https://main.vitest.dev/config/tags)
- [Vitest 4.1 release notes](https://cn.vitest.dev/blog/vitest-4-1)

---

## Founder rulings, 2026-12-09 (added by the session)

- **R1: no.** No Windows or Linux CI for now, on PRs or on main. Windows and Linux tests are still written and kept up to date; they are just not run in CI, for speed.
- **R2: no.** No nightly runs.
- **R6: no.** No Linux fast job; the PR check stays on macOS.
- R3-R5 and R7-R12: open.

Recorded as a Paradigm decision.

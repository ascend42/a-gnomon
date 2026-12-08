# Cut plan v2: separating Gnomon from a-paradigm into ascend42/a-gnomon

Author: Arky (Architect). Date: 2026-12-08. Supersedes `arky-cut-plan.md` (v1), including its appended founder rulings D1-D11, which are worked in here. Read-only pass; nothing was changed.

Inputs: v1 and its rulings, `START-HERE.md`, `precheck-findings.md` (renames, tags, PRs, git status and npm checked by session a-paradigm-a5), and the a-paradigm code at `e275ea6d7`.

Limits: the Paradigm MCP tools were not in my toolset, so there is still no ripple or fragility data. Run `paradigm_ripple` on `#gnomon-shim`, `#gnomon-app-installer` and `#gnomon-npm-packaging` before step 6. Unverified points are marked `[A#]` (section 10). Paths are relative to `/Users/ascend/Documents/GitHub/a-paradigm` unless they start with `a-gnomon/`.

## 0. One-screen summary

**Method.** Unchanged from v1:
- `git filter-repo` on a fresh clone with a path list, keeping the `packages/` layout;
- every a-gnomon commit is replayed on top;
- one force-push;
- a-paradigm's history is never rewritten.

**Rulings in force.**

| # | Ruling |
|---|---|
| D1 | a-gnomon goes public right after the import (step 5) |
| D2 | All untracked lore, decisions and text research, Gnomon ones included, are committed to a-paradigm first (PR #179), so they arrive with history. The 315 review screenshots stay out; they are kept in the snapshot |
| D3 | Move Gnomon-only records, copy shared ones, one manifest |
| D4 | Tasks stay out of git in both repos |
| D5 | The installer moves to Gnomon inside the cut. Paradigm keeps a thin `gnomon` trampoline (section 4.2). Aegis reviews it before the first publish |
| D6 | Gnomon keeps its own numbering from 8.2.5 |
| D7 | Fix T-2026-12-03-004 in step 6 |
| D8 | MIT |
| D9 | a-paradigm docs link to a-gnomon |
| D10 | Rewrite PR numbers in imported commit messages |
| D11 | No secret scan gate anywhere |

**Four findings that shape the plan.**
1. **The seam is not clean yet.** Paradigm tests read Gnomon source by relative path, and one Gnomon e2e reads Paradigm's built bundle (4.1). This is fixed in steps 6, 7 and 10, before any path is deleted.
2. **D5 changes a security boundary.** Paradigm's `gnomon` bin will execute a file from the `@a-company/gnomon` package. Until now it only read data from it. Aegis reviews this in step 8, before the first Gnomon publish from a-gnomon.
3. **a-gnomon is not just the scaffold.** Its main has `81da6b0` (scaffold) and `b960092` (starter lore, the cut plan, the handoff), and its working tree has uncommitted planning files. PR #179 commits `.paradigm/research/gnomon-split/` and `gnomon-platform/` to a-paradigm, so the import collides with a-gnomon's copies. Step 0 commits everything in a-gnomon; step 5 replays every a-gnomon commit and resolves those collisions to a-gnomon's side.
4. **The imported tip contains `.github/workflows/gnomon.yml`.** Actions on a-gnomon must be off before step 5's push, or the push starts a macOS run on a repo that cannot build yet.

**Steps.**

| # | Step | Size | Founder approval |
|---|---|---|---|
| 0 | a-gnomon housekeeping: commit planning files, ignore lines, config fix; push | S | no |
| 1 | Freeze. Snapshot (done). Save patches of #53 and #62 and close them | S | no new approval (ruled in T-2026-12-08-001 and -002) |
| 2 | Merge a-paradigm PR #179. Its merge commit is the base `B` | S | **yes: data becomes public** |
| 3 | Classify project data at `B` (dry run, manifest); finish the path list | M | no |
| 4 | Filter a fresh clone at `B`; verify file sets and tree hashes | M | no |
| 5 | Actions off; replay a-gnomon commits; force-push; flip to public | S | **yes: Actions off and force-push; yes: public** |
| 6 | Make a-gnomon stand alone, including the launcher move (D5). Source of truth flips at the end | L | **yes: repo settings** |
| 7 | a-paradigm PR-A1: build from published Gnomon 8.2.5. Both repos coexist | M | no |
| 8 | Aegis review of the launcher and the draft trampoline | M | **yes: accept residual findings** |
| 9 | Gnomon 8.2.6 from a-gnomon: the proof | M | **yes: npm settings check; yes: npm publish** |
| 10 | a-paradigm PR-A2: pin 8.2.6, trampoline, delete Gnomon paths | L | **yes: deletes on public main** |
| 11 | Paradigm patch release (8.2.7) from the Gnomon-free tree | S | **yes: npm publish** |
| 12 | Fresh-install and upgrade checks; unfreeze; records; snapshot retention | S | **yes: only to delete the snapshot after 30 days** |

The founder publishes; agents never publish.

## 1. Inventory

### 1.1 Grep for "gnomon" outside `packages/gnomon*`

Unchanged from v1 section 1.1. The lore, decision and research counts there predate PR #179. Step 3 retakes them at `B`. A mention is not ownership; classification uses symbols (section 3).

### 1.2 What moves, stays or is shared

"Move+H": in the path list, arrives with history, deleted from a-paradigm in step 10. "Dup+H": arrives with history, and a-paradigm keeps its own copy; each side trims.

| Path | Action | Note |
|---|---|---|
| `packages/gnomon`, `gnomon-contracts`, `gnomon-darwin-arm64`, `gnomon-gui`, `gnomon-helper`, `gnomon-local`, `gnomon-mod-sdk`, `gnomon-voice`, `gnomon-wrapper`, `gnomon-mods` | Move+H | With their `.purpose` files and `packages/gnomon/probes` |
| `packages/paradigm/bin/gnomon-app.js` | Move+H | **D5.** Becomes `packages/gnomon/launcher/gnomon-app.js` in step 6's first commit |
| `packages/paradigm/bin/gnomon.js` | Dup+H | **D5.** a-gnomon: becomes `packages/gnomon/launcher/launch.js`. a-paradigm: rewritten as the trampoline in step 10 |
| `packages/paradigm/tests/gnomon-shim-install.test.ts` | Move+H | **D5.** Becomes `packages/gnomon/test/launcher-install.test.ts` |
| `packages/paradigm/tests/gnomon-shim.test.ts` | Dup+H | **D5.** a-gnomon: `packages/gnomon/test/launcher.test.ts`. a-paradigm: rewritten as the trampoline test |
| `docs/specs/gnomon.md`, `gnomon-loops.md`, `gnomon-client-api.md`, `gnomon-fixtures/`, `gnomon-mods/` | Move+H | Tests read them at this path; keep it |
| `docs/guides/gnomon-dogfood.md`, `gnomon-loops-field-run.md`, `table-talk.md` | Move+H | |
| `docs/plans/gnomon-loops-build.md`, `gnomon-windows.md` | Move+H | |
| `docs/private/gnomon-*.html` (3) | Copy by hand from the snapshot | gitignored; never in history |
| `scripts/sync-gnomon-versions.mjs`, `publish-gnomon.mjs`, `gate-gnomon-publish.mjs`, `refresh-platform-lock.mjs`, `test-browser.mjs` | Move+H | Edits in 5.1 |
| `scripts/release.mjs` | Dup+H, then split | Helper imports, 5.1 |
| `scripts/audit-shipped.mjs`, `scripts/.purpose` | Dup+H, then trim | |
| `scripts/pre-publish-check.mjs`, `record-bundle-inputs.mjs`, `migrate-tool-names.mjs`, `test-orchestration-comparison.ts`, `check-gnomon-published.mjs` | Stay | |
| `.github/workflows/gnomon.yml`, `rerun-dropped.yml` | Move+H | |
| `.github/workflows/audit-shipped-weekly.yml`, `.github/workflows/.purpose`, `.github/actions/` | Dup+H | |
| `paradigm-ci.yml`, `release.yml`, `pages.yml`, `paradigm-plugin-windows.yml`, `warpline-*.yml` | Stay, edited | 5.3 |
| `tsconfig.base.json`, `portal.yaml` | Dup+H, then split | a-gnomon needs its own `portal.yaml` (about 21 gates) |
| `.nvmrc`, `.prettierrc`, `.prettierignore`, `LICENSE`, `CONTRIBUTING.md` | Copy | |
| `.gitattributes`, `.gitignore` | Split by line | Gnomon rules: `.gitattributes:8-31,52-62`, `.gitignore:231-241` |
| Root `package.json` | New in a-gnomon | 11 Gnomon scripts, `!packages/gnomon-darwin-*`, the excalidraw overrides |
| `package-lock.json` | Derive (5.1) | |
| `.changeset/` | Stays | |
| `.atelier/systems/gnomon/`, `.atelier/sessions/*gnomon*` | Move+H | The scaffold holds a copy of the system |
| `.atelier/sessions/2026-10-15-paradigm-8-spec`, `2026-10-21-design-systems` | Dup+H | |
| `.atelier/systems.yaml` | Edit both | |
| `.paradigm/research/gnomon*` (now including PR #179's text files) | Move+H | Screenshots are not in git and do not come |
| `.paradigm/research/paradigm-8/` | Dup+H | |
| `.paradigm/protocols/gnomon-table-talk-voice-replies.protocol` | Move+H | |
| Lore and decisions classified G or B at `B` | Move+H (G) / Dup+H (B) | Literal lines from step 3 |
| `pages/`, `CHANGELOG.md`, `.warpline/fabric.jsonl` | Stay | a-gnomon keeps a CHANGELOG snapshot under `docs/history/` |
| `README.md`, `packages/paradigm/README.md`, `CLAUDE.md:50-57` | Edit in a-paradigm (step 10); text moves to a-gnomon (step 6) | D9: links go to a-gnomon |
| `packages/paradigm-mcp/src/utils/gnomon-staged.ts`, `loop-files.ts` | Stay | Consumer side |

## 2. Git history

**Method.** `git filter-repo --paths-from-file`.

**Path list** (`gnomon-paths.txt`, committed to `a-gnomon/.paradigm/research/gnomon-split/` in step 3):

```
regex:^packages/gnomon[^/]*/
regex:^docs/specs/gnomon[^/]*
regex:^docs/(guides|plans)/gnomon[^/]*
docs/guides/table-talk.md
regex:^\.atelier/systems/gnomon/
regex:^\.atelier/sessions/[^/]*gnomon[^/]*/
.atelier/sessions/2026-10-15-paradigm-8-spec/
.atelier/sessions/2026-10-21-design-systems/
regex:^\.paradigm/research/gnomon[^/]*
.paradigm/research/paradigm-8/
.paradigm/protocols/gnomon-table-talk-voice-replies.protocol
packages/paradigm/bin/gnomon.js
packages/paradigm/bin/gnomon-app.js
packages/paradigm/tests/gnomon-shim.test.ts
packages/paradigm/tests/gnomon-shim-install.test.ts
scripts/sync-gnomon-versions.mjs
scripts/publish-gnomon.mjs
scripts/gate-gnomon-publish.mjs
scripts/refresh-platform-lock.mjs
scripts/release.mjs
scripts/audit-shipped.mjs
scripts/test-browser.mjs
scripts/.purpose
.github/workflows/gnomon.yml
.github/workflows/rerun-dropped.yml
.github/workflows/audit-shipped-weekly.yml
.github/workflows/.purpose
.github/actions/
tsconfig.base.json
portal.yaml
# plus one literal line per lore and decision file classified G or B at B (step 3)
```

- Root files a-gnomon already owns (`README.md`, `CLAUDE.md`, `.gitignore`, `.gitattributes`, `.purpose`, `.premise`, `.atelier/systems.yaml`) and `package-lock.json` stay out on purpose.

**Renames (resolved).** `--analyze` found that every rename touching the list stays inside it. No predecessor lines are needed. Do **not** add `.paradigm/.nav-reminded`: its match to `packages/gnomon-helper/bin/.gitkeep` is a false empty-blob match.

**Commit messages (D10).** filter-repo's default hash rewriting inside messages stays on. Add this callback, which touches the subject line only and rewrites digits only, so `#gnomon` symbols and `Symbols:` trailers are untouched:

```
--message-callback '
import re
first, sep, rest = message.partition(b"\n")
first = re.sub(rb"^Merge pull request #(\d+)", rb"Merge pull request ascend42/a-paradigm#\1", first)
first = re.sub(rb"\(#(\d+)\)\s*$", rb"(ascend42/a-paradigm#\1)", first)
return first + sep + rest'
```

**Replaying a-gnomon (step 5).** Replay every commit on a-gnomon main, oldest first: `81da6b0`, `b960092`, and the step 0 commit or commits. The expected add/add collisions are:
- `.atelier/systems/gnomon/*`, which should be byte-identical and apply cleanly;
- `.paradigm/research/gnomon-split/*` and `.paradigm/research/gnomon-platform/*`, which come in through PR #179.

On any collision, take a-gnomon's side. a-gnomon's copies are newer: they carry the rulings and v2.

**Old hashes.** Commit `.git/filter-repo/commit-map` to a-gnomon as `.paradigm/history/a-paradigm-commit-map.tsv`.

**Tags (resolved).** There are 0 tags and 0 releases on origin.
- a-gnomon: tag the import tip `a-paradigm-import-<B short>`; from 8.2.6 on, tag `vX.Y.Z` at each release.
- a-paradigm: tag `gnomon-split-base` at `B`.

**Open PRs and issues (resolved).**
- No open issue is Gnomon's, so none is transferred.
- Open Gnomon PRs #53 (`feat/gnomon-windows-release`) and #62 (`fix/chrome-code-sign-clone`) are carried as patches. Step 1 saves them and closes the PRs; they continue as a-gnomon tasks T-2026-12-08-001 and -002.
- Patches apply with `git am -3`. Blob ids are unchanged by the filter, so the 3-way fallback works.
- Any hunk outside the path list (root `package.json`, workflows) is applied by hand.
- #45 (paradigm-mcp, external) stays open. Step 1 checks its file list. If it touches `packages/gnomon/test/fixtures/paradigm-tools-list.json` or `paradigm-tool-annotations.json`, the same fixture change is mirrored in a-gnomon after step 6.

**Verification.** See step 4: file-set equality, tree hashes per moved top-level path, and message checks.

## 3. Paradigm project data

### 3.1 How it is stored

Unchanged from v1 3.1, with three differences:
- After PR #179 merges, all lore, decisions and text research are tracked.
- Tasks stay ignored (D4).
- `work-log` (42 files) and tutorial (6 files) stay untracked in a-paradigm `[A14]`.

### 3.2 Division

Classify each lore entry and decision at `B` by its symbols, resolved through the symbol index to a defining `.purpose` path:
- **G**: every symbol resolves under `packages/gnomon*`, or the entry has only Gnomon tags and no symbols.
- **P**: no symbol resolves there.
- **B**: mixed.

Tasks have no symbol field: use tags and blurb, and list the ambiguous ones for a human pass.

| Class | a-gnomon | a-paradigm |
|---|---|---|
| G lore and decisions | Arrive with history (literal path lines) | Removed from the live store in step 10; stay in history |
| B lore and decisions | Arrive with history, same id and bytes | Stay |
| P | Not copied | Stay |
| Tasks G | Copied as files into the ignored store (step 6d) | Removed from the local store in step 10 |
| Tasks B, closed | Copied | Stay |
| Tasks B, open | One owner chosen by hand; the other side is closed with "continues in a-gnomon under a-gnomon:T-…" | |

The "G, untracked" class from v1 no longer exists (D2).

**The pointer.** a-paradigm gets `.paradigm/gnomon-split-manifest.json` in step 10: cut date, `B`, and every moved or copied id with its class.

**Ids.**
- Historic ids are not renumbered.
- A bare id means this repo; a cross-repo reference is `a-gnomon:T-…` or `a-paradigm:T-…`. Record this rule as a decision in both repos (step 12).
- Exception: a-gnomon issued T-2026-12-08-001 to -003 before the cut, and a-paradigm has ids for that date too. Step 6d copies tasks with a collision check. A G task whose id is taken gets the next free id for its date in a-gnomon, plus an `origin: a-paradigm:T-…` line in its blurb. Lore ids carry a time and a-gnomon has no decisions, so step 3 only checks that the two sets do not intersect.

**Other stores.**
- Habits and `wisdom/antipatterns.yaml`: copied to both. `release-version-bump.habit` gets a per-repo edit.
- Protocols: only the table-talk one moves.
- Project notebooks: stay.
- `history/log.jsonl`: copied whole `[A4]`.
- Events: stay as an archive.
- Symbol index: rebuilt on both sides.
- a-gnomon's `.paradigm/config.yaml` is fixed in step 0: `discipline` monorepo, `purpose-required` `packages/*`, `learning.visibility: public` (the repo is public), `sync.github.repo: ascend42/a-gnomon`.
- Task sync only mirrors tasks linked to issues, so tasks do not become public through it.
- Logging convention: confirm how the zero-dependency kernel logs `[A5]`, and write a-gnomon's rule to match.

### 3.3 Uncommitted data

1. **Snapshot: done.** `~/Backups/gnomon-split/a-paradigm-data-20261208-115442.tgz`: sha256 `a446e06d…d9ff21`, 2588 files. It holds `.paradigm`, `.claude`, `docs/private/gnomon-*` and Claude Code memory.
2. **PR #179** (branch `chore/gnomon-split-project-data`, commit `7505ba3c1`) adds 195 text files under `.paradigm/` and no screenshots. Before merging, reconcile the count. The precheck implies about 161 added files: lore 68, decisions 27, research text 65, `events/provisional-mined.jsonl` 1, plus the 4 modified files. Records written since the precheck likely account for the rest. Confirm the PR holds no `work-log` or tutorial file `[A14]`, and say whether it includes `provisional-mined.jsonl` `[A15]`.
3. **The 315 screenshots** (`gnomon-approvals/mika-8.2.4-shots`, `gnomon-taint/mika-824-taint-shots`, 71 MB) stay untracked in a-paradigm and in the snapshot. Step 10 adds an ignore line for `.paradigm/research/*/*-shots/` so they never get committed by accident. Their deletion is a separate founder call (section 8).
4. **The 4 modified files** (3 protocols, `events/stream.jsonl`) are Paradigm's. They are committed in PR #179 or a follow-up before `B`.

## 4. The seam after the split

### 4.1 Cross-seam reads today, and where each is fixed

| # | Where | Reads | Fix | Step |
|---|---|---|---|---|
| 1 | `packages/paradigm/src/commands/loop/index.test.ts:9` | `../../../../gnomon/src/loops/schema.js` | Import `LOOP_BUILTINS` from `@a-company/gnomon/loops`. `src/loops/index.ts:9` re-exports `schema.js`; check that the published 8.2.5 `dist/loops.d.ts` carries it `[A7]` | 7 |
| 2 | `packages/paradigm-mcp/src/tools/tools-list-fixture.test.ts:20-21` | Writes and checks Gnomon's tool-list fixtures | Each repo keeps its own copy. Paradigm checks its own; Gnomon regenerates from the pinned bundle | 6f, 7 |
| 3 | `packages/paradigm-mcp/src/utils/scoped-learning.test.ts:347,378-386` | Gnomon's `local-session.ts`, for `repoId` parity; passes silently when the file is absent | Compare against `@a-company/gnomon/seam.json` | 9 (export), 10 (test) |
| 4 | `packages/paradigm/tests/gnomon-shim-install.test.ts:282-288` | `WRAPPER_REQUIREMENT` and `LAYOUT` from Gnomon scripts | **Closed by D5.** The test moves with the installer and becomes an in-repo test in a-gnomon | 6g |
| 5 | `packages/gnomon/test/paradigm-staged-lane.test.ts:33`, `gnomon.yml:145-151` | Paradigm's built MCP bundle | Pinned published tarball fetch (4.3) | 6f |
| 6 | `packages/gnomon/test/version-lockstep.test.ts:26-56,99-104` | Paradigm's `package.json` and bin map | Gnomon side drops the paradigm files. A paradigm test asserts `bin.gnomon === './bin/gnomon.js'`, `files` contains `bin`, and the pin is exact | 6b, 10 |
| 7 | `packages/gnomon/test/gate-gnomon-publish.test.ts:33` | Fixture with paradigm folders | Trim with the script | 6b |
| 8 | `packages/gnomon/scripts/app-version.mjs:8` | The shim's `LAYOUT.kernelPackage` (comment) | **Closed by D5.** Repoint to `launcher/gnomon-app.js`, with an in-repo parity test | 6g |
| 9 | `src/kernel/lifecycle/.purpose:153` | The shim mirrors `appInstallDir` | **Closed by D5.** In-repo parity test between the launcher and `app-bundle.ts` | 6g |

### 4.2 How Paradigm consumes Gnomon (D5)

**npm does not link a dependency's bins on a global install, so paradigm keeps a `gnomon` bin, but it becomes a trampoline. The installer and launcher move into `@a-company/gnomon`.**

| Piece | After the split |
|---|---|
| Bins | `@a-company/paradigm`: `gnomon` -> `bin/gnomon.js` (trampoline). `@a-company/gnomon`: `gnomon`, `gnomond`, `gnomon-web` unchanged in the cut (section 8, Q1) |
| Launcher (new in Gnomon 8.2.6) | `packages/gnomon/launcher/launch.js` (from `bin/gnomon.js`) and `launcher/gnomon-app.js` (moved verbatim). Plain JS, node built-ins only, not bundled by tsup. `files` gains `launcher`; `exports` gains `./launcher` and `./seam.json`. Exports `LAUNCHER_API = 'gnomon-launcher:v1'` and `launch(argv)`. It resolves its own platform package inside its own allowed roots and keeps every Aegis M3 and M4 behaviour, the lock name and the prefixes. `run(argv, o)` stays as the tests-only seam; `launch` and the `isMain` entry never pass `o` (static test) |
| Trampoline (paradigm, step 10) | Node built-ins only, about 90 lines. (1) Read its own pin. (2) `resolveOwned('@a-company/gnomon')` within `allowedRoots(paradigmRoot)`: today's code, kept. (3) Resolved version must equal the pin. (4) `<realpath gnomonRoot>/launcher/launch.js` must be a regular file, not a symlink, with its realpath inside gnomonRoot. (5) `import(pathToFileURL(L).href)`. (6) `LAUNCHER_API` must be in the accepted set. (7) `process.exitCode = await m.launch(argv)`. Missing gnomon: today's `REINSTALL` line, exit 69. Any refusal: one line, exit 69 |
| Static test (paradigm) | Imports only `node:` built-ins; exactly one dynamic `import()`, whose argument is the checked path; the call passes argv only; no `require`; no spawn of `process.execPath` |
| Version pinning | The exact pin stays in `packages/paradigm/package.json:38` and `packages/paradigm-mcp/package.json:26`. New a-paradigm script `gnomon:bump <v>`: sets both pins, refuses a version not on npm or without `launcher/launch.js` in its tarball, updates the lock. A breaking launcher change takes a new API id; paradigm accepts old and new ids for one release |
| Compatibility C1 | Gnomon 8.2.6 keeps `dist/build-id.json` `release.appZips` as in 8.2.5, so paradigm's old in-package installer still works against it (this is what makes the step 11 rollback work) |
| `seam.json` (Gnomon 8.2.6) | `{ schema: 'gnomon-seam:v1', launcherApi, repoId: { pattern, vectors } }`. Only item 3 needs it now |
| `check-gnomon-published.mjs` | Stays. Its error text names a-gnomon |
| `@a-company/gnomon/loops`, `/agent` | Resolve from the registry; types from the published `.d.ts` |
| `gnomon-staged.ts` | Stays |
| `@a-company/gnomon-contracts` | Not published now (unchanged from v1) |
| Symbols | `#gnomon-shim` stays in paradigm, redefined as the trampoline. `#gnomon-app-installer` moves to `packages/gnomon/launcher/.purpose`, plus a new `#gnomon-launcher`. Spec §18 items 9-11 are rewritten in a-gnomon |

Why in-process rather than a child process, a postinstall link, or a gnomon-only install: see the D5 design note that comes with this plan. In short, the launcher sits in the same npm install tree as the trampoline, so a child process isolates nothing. A gnomon-only install breaks the one-install promise. A postinstall breaks "no postinstall, no sudo".

### 4.3 What Gnomon consumes from Paradigm

Unchanged from v1 4.3:
- a-gnomon pins one published Paradigm version and its tarball integrity in `packages/gnomon/test/fixtures/paradigm-bundle.pin.json`;
- a script fetches it with `npm pack` and extracts `dist/mcp-bundle`;
- `@a-company/paradigm` is never a devDependency;
- a weekly a-gnomon job runs the staged lane against `@a-company/paradigm@latest`.

### 4.4 A change that spans both repos

Unchanged from v1 4.4, with one addition for the launcher: a trampoline or launcher change is tested locally with `npm pack --ignore-scripts` of a-gnomon, then `npm i --no-save <tgz>` in a-paradigm, before Gnomon publishes.

### 4.5 First-party mods

Unchanged from v1 4.5. `.gitattributes:29` (LF) moves in step 6's first commit.

## 5. Release and CI

### 5.1 Gnomon standing alone

| Piece | Change |
|---|---|
| `publish-gnomon.mjs` | Drop the `--release` Paradigm step. Import helpers from a local library |
| `release.mjs` | In a-gnomon, a small library: `manualOnlyPackages`, `npmHasVersion`, `platformLockProblems`, `readLock` |
| `sync-gnomon-versions.mjs` | Drop the two Paradigm files (lines 28-29, 57-60) |
| `gate-gnomon-publish.mjs` | Audit modes become `--root --gui` plus an installed check. **New:** the tarball must contain `launcher/`, unbundled, and pass the launcher static invariant (one shared `launcherProblems()` used by the test and the gate) |
| `prepack.mjs`, `pack-roundtrip.mjs`, `sec-01.test.ts` | Expect `launcher/` in the tarball |
| `version-lockstep.test.ts` | `files` becomes `['dist', 'gnomon-mods', 'launcher']`; the paradigm describe block is removed |
| `refresh-platform-lock.mjs` | Unchanged |
| T-2026-12-03-004 | Fixed here (D7) |
| Lock | Derive: copy a-paradigm's lock, apply the trimmed root `package.json`, run `npm install --package-lock-only`. Gate: `GUI_BUNDLE_HASH` unchanged |
| Signing, notarization, SEA | On the founder's Mac. Team `SW4BMQ8PNL`, keychain profile `gnomon-notary` |
| Package metadata | `repository`, `bugs`, `homepage` in all nine `package.json` files point to `ascend42/a-gnomon`. They resolve, because the repo is public |
| npm publishing | The founder runs `npm run publish:gnomon` locally with a token, unchanged. Provenance needs a CI publish and is not in the cut. **Founder check before step 9** on npmjs.com, for both `@a-company/gnomon` and `@a-company/gnomon-darwin-arm64`: (a) remove any trusted-publisher entry that names a-paradigm; (b) make sure the publishing-access setting still allows token publishes `[A8]` |

### 5.2 a-gnomon CI

- `gnomon.yml`: drop the `packages/paradigm-mcp/**` and `build-mcp-bundle.mjs` triggers; replace the "Build the Paradigm MCP bundle" step with the pinned fetch; add `packages/gnomon/launcher/**` to the test filter. Runners unchanged: macos-15, windows-latest, ubuntu-latest.
- `rerun-dropped.yml`: `workflows: [Gnomon]`.
- `audit-shipped-weekly.yml`: `--root --gui`.
- New weekly job: the staged lane against Paradigm `latest`.
- No GitHub Pages.
- The repo is public, so standard runners cost nothing. The v1 cost section is removed.

### 5.3 What is left in a-paradigm

Unchanged from v1 5.3:
- root `build`, `test` and `typecheck` drop Gnomon;
- `paradigm-ci.yml` loses `platform-lock` and the Gnomon filters;
- `release.yml` loses the platform lock check;
- the `release.mjs` preflight shrinks;
- `audit-shipped.mjs` loses `--gui`;
- `rerun-dropped.yml` is deleted.

Added: `tests/gnomon-shim.test.ts` becomes the trampoline test (static plus a fake gnomon package with refusal cases), and `tests/gnomon-shim-install.test.ts` and `bin/gnomon-app.js` are deleted (they moved).

### 5.4 Secrets and settings for a-gnomon (names only)

| Kind | Name |
|---|---|
| Actions secrets | None. No `NPM_TOKEN` |
| Repo settings, before step 5 | Actions **disabled** |
| Repo settings, step 6 | Actions enabled once 6c is green locally; allowed actions `actions/*` and `dorny/paths-filter`; default workflow permissions read-only; fork PR workflows need approval for outside contributors (macOS runners); branch ruleset on `main` with required checks; merge commits allowed; Issues on; Dependabot alerts on; private vulnerability reporting on; Pages off; wiki off |
| Founder's Mac | Developer ID certificate (team `SW4BMQ8PNL`), keychain profile `gnomon-notary`, npm login with publish rights on `@a-company`, Swift, Rust and cargo-tauri |
| npmjs.com | See 5.1 (founder check before step 9) |

a-paradigm keeps `NPM_TOKEN` and the `github-pages` environment.

## 6. Order of operations

**[APPROVE]** marks a founder approval. **[REVIEW]** marks an agent review gate. `B` = the PR #179 merge commit. `A` = a-gnomon main after step 0.

| # | Step | Verified by | Rolled back by |
|---|---|---|---|
| 0 | In a-gnomon: commit `arky-cut-plan.md` (with the rulings), `arky-cut-plan-v2.md`, `precheck-findings.md`; add ignore lines `.paradigm/tasks/`, `.paradigm/cache/`, `.paradigm/session-breadcrumbs.json`; fix `.paradigm/config.yaml` (3.2). Push main. Record `A` and `git ls-remote origin main` | `git status --porcelain` is empty; origin main = `A` | `git revert` |
| 1 | **Freeze**: no merge touching the path list. Snapshot: done. For #53 and #62: record the head SHA; `git format-patch $(git merge-base origin/main origin/<branch>)..origin/<branch> -o ~/Backups/gnomon-split/patches/pr-<n>/`; close the PR with a comment naming the a-gnomon task; **do not delete the branch**. Check #45's file list (section 2) | Patch counts equal the PR commit counts; `gh pr list` shows only #45 open; one worktree | Reopen the PRs |
| 2 | **[APPROVE: data becomes public]** Reconcile PR #179's file list (3.3), then merge it. Record `B` | `git status` in a-paradigm shows only work-log, tutorial, screenshots and ignored files; no `*-shots/` path in `B` | `git revert -m 1 B` |
| 3 | Classifier dry run at `B` (writes the manifest only); append G and B literal lines to `gnomon-paths.txt`; commit both to a-gnomon | Manifest totals equal `git ls-files` counts at `B` for lore and decisions, and the local task count; the ambiguous list is reviewed; no lore or decision id exists on both sides | Nothing written in a-paradigm |
| 4 | `git clone --no-local --single-branch --branch main <a-paradigm> <work dir>`. If main is not `B`, `git reset --hard B` and pass `--force` (the clone is disposable). Run `git filter-repo --paths-from-file gnomon-paths.txt` with the message callback | (a) The sorted `git ls-tree -r --name-only` of the result equals that of `B` filtered by the same list. (b) `git rev-parse <tip>:<path>` equals `B`'s for each top-level moved path. (c) `git log --format=%s` has no line matching `^Merge pull request #[0-9]` or `\(#[0-9]+\)$`. (d) `Symbols:` trailers are present on a sample of 20. (e) No `.paradigm/.nav-reminded` | Delete the clone |
| 5 | **[APPROVE: Actions off and force-push]** Disable Actions on a-gnomon. In the clone: `git fetch <a-gnomon path> main`, then `git cherry-pick $(git rev-list --reverse FETCH_HEAD)`. On add/add conflicts in `.atelier/systems/gnomon/*`, `.paradigm/research/gnomon-split/*` or `gnomon-platform/*`, take a-gnomon's side (`git checkout --theirs`); stop and ask on any other conflict or any merge commit. Add the remote, then `git push --force-with-lease=main:A origin main`. Tag `a-paradigm-import-<B short>`. In the local a-gnomon checkout: confirm `git status --porcelain` lists no tracked changes, then `git fetch && git reset --hard origin/main`. **[APPROVE: public]** `gh repo edit ascend42/a-gnomon --visibility public --accept-visibility-change-consequences` | `git log` shows the history, then a-gnomon's commits; the planning files equal a-gnomon's versions; no Actions run was started; the repo shows as public | Before the flip: push `A` back with lease. After the flip: set it private again (the content was already public in a-paradigm) |
| 6 | **Standalone a-gnomon.** First commit: the `.gitattributes` and `.gitignore` Gnomon rules, and the `git mv` of the four shim files into `packages/gnomon/launcher/` and `packages/gnomon/test/` (D5), so `packages/paradigm/` disappears. Then the tracks in section 9. **[APPROVE: repo settings]** (5.4), then enable Actions | `npm ci` on three OSes; `build:gnomon`, `test:gnomon`, `test:browser` green on the Mac; CI green; `gnomon:check-versions`; `gnomon:pack-roundtrip` shows `launcher/`; `gnomon:gate-publish` fails only for dev-build reasons; `GUI_BUNDLE_HASH` unchanged; launcher parity tests green; reindex and `paradigm doctor` clean; `atelier system which packages/gnomon-gui/src/...` answers `gnomon`; no test reads outside the repo | Reset a-gnomon main to the step 5 tip |
| | **Source of truth flips here.** Gnomon work resumes in a-gnomon. Apply the #53 and #62 patches as ordinary a-gnomon PRs (`git am -3`), not in 8.2.6 unless the founder says so | | `git format-patch` from a-gnomon applies in a-paradigm (same paths) |
| 7 | a-paradigm PR-A1: `!packages/gnomon*` in workspaces; drop Gnomon from `build`, `test`, `typecheck`; disable `gnomon.yml`; fix 4.1 items 1 and 2. Pin stays 8.2.5; the old installer stays | `npm ls @a-company/gnomon` shows the registry package; `paradigm-ci` green; `release:check` and `audit-shipped` pass; on the Mac, `node packages/paradigm/bin/gnomon.js --version` still launches 8.2.5 | Revert the PR |
| 8 | **[REVIEW: Aegis]** Review the launcher on a-gnomon main and the draft trampoline (a PR-A2 branch, tested against `npm pack` of a-gnomon) using the scope in section 4.2 and the D5 design note. **[APPROVE: accept residual findings]** | Aegis verdict recorded as a decision in a-gnomon; every high finding fixed; C1 confirmed | Fix and re-review |
| 9 | **[APPROVE: npm settings check]** (5.1). **[APPROVE: npm publish]** Gnomon 8.2.6 from a-gnomon: new URLs, `seam.json`, `launcher/`, the T-004 fix. `publish:gnomon --dry-run` first. Tag `v8.2.6` | Both packages at 8.2.6 on npm with a-gnomon URLs; `npm ci` green after the lock commit; on a clean Mac, `npm i --prefix <tmp> @a-company/gnomon@8.2.6`, then `node <tmp>/node_modules/@a-company/gnomon/launcher/launch.js` installs and opens 8.2.6 | Cannot unpublish. Harmless: Paradigm still pins 8.2.5. Deprecate and ship 8.2.7 |
| 10 | **[APPROVE: deletes on public main]** a-paradigm PR-A2: `gnomon:bump 8.2.6`; the trampoline (Aegis confirms it matches step 8) and its tests; item 3 against `seam.json`; delete every Move path and the moved shim files; trim scripts, workflows, `portal.yaml`, `.gitattributes`, `.gitignore` (add the `*-shots/` ignore), `.atelier/systems.yaml`, README (D9 links to a-gnomon), CLAUDE.md, `packages/paradigm/.purpose`; remove G entries; write the manifest; tag `gnomon-split-base` at `B` | CI green; a grep for `gnomon` outside an allowlist (trampoline, pin, loops, staged, pages, CHANGELOG, fabric, manifest) is empty; reindex clean; `pages/build/stamp.mjs --check --release` passes | Revert the PR; history intact |
| 11 | **[APPROVE: npm publish]** Paradigm patch release (8.2.7 unless another ships first), through the normal release PR | Clean Mac: `npm i -g @a-company/paradigm@8.2.7`; audit 0; `gnomon` installs and opens 8.2.6; a verb runs through the wrapper; MCP handshake works. **Upgrade Mac** (8.2.5 app installed): `gnomon` prints "updating Gnomon 8.2.5 to 8.2.6" and opens it. Intel or Linux: the same one-line messages and exit 69 as before | Patch release reverting the trampoline; it works because of C1 |
| 12 | Unfreeze. Lore and decisions in both repos (the split, the id rule, D5). Memory and roster (section 7). Keep the snapshot 30 days; **[APPROVE]** before deleting it | Both `paradigm_status` runs are clean | |

## 7. Agent and tooling context

Unchanged from v1 section 7, with these changes:
- **CLAUDE.md** for a-gnomon: add the launcher test commands, and keep the "no postinstall, no sudo, never run the kernel on the user's Node" rules from the paradigm `.purpose`.
- **Claude Code memory:** copy the Gnomon and cross-cutting files from `~/.claude/projects/-Users-ascend-Documents-GitHub-a-paradigm/memory/` into the a-gnomon folder in step 6, and trim a-paradigm's in step 12.
- **Tasks:** G tasks are copied in step 6d with the collision rule (3.2). The a-gnomon cleanup cadence T-2026-12-08-003 applies from step 12.
- `[A10]` Re-point any local dev link (`gnomon:install` symlink, daily-driver kernel) from `a-paradigm/packages/gnomon` to `a-gnomon/packages/gnomon` after step 6.
- **Roster:** `paradigm shift` with Arky, Aegis, Loid, Rune, Luna, Mika and release.

## 8. Risks and open questions

| # | Item | Recommendation |
|---|---|---|
| R1 | D5 widens what paradigm trusts: it now executes a file from its gnomon dependency | Step 8 review; ownership and version check before the import; fixed path; file-URL import; API id; static tests on both sides |
| R2 | A launcher bug strands users after step 11 | C1 keeps the old installer valid; rollback is a paradigm patch. Clean-Mac and upgrade-Mac checks in step 11 |
| R3 | Old and new installers on one Mac at once (local and global paradigm) | Same lock name, prefixes and install dir; Aegis covers it in step 8 |
| R4 | The push starts CI on an unbuildable tree | Actions off before step 5, on in step 6 |
| R5 | Replay collisions with PR #179's research files | Take a-gnomon's side; any other conflict stops the step |
| R6 | Paradigm ships an MCP bundle that breaks Gnomon staging | Weekly job; previous-version rule (4.4) |
| R7 | The lock re-resolves and changes the GUI bundle | Derive the lock; gate on the hash |
| R8 | Windows line endings break byte pins | `.gitattributes` in step 6's first commit |
| R9 | Long freeze | The flip is at the end of step 6 |
| R10 | Task id collisions on 2026-12-08 | Collision rule in 3.2 |
| R11 | A stale trusted publisher on npm still names a-paradigm | Founder check before step 9 |
| R12 | The voice-model mirror (`packages/gnomon-voice/voice-models.manifest.json:3`) points at a release on a-paradigm, and a-paradigm has none | Open question Q5 |

Open questions for the founder: see the list that comes with this plan.

## 9. Sizes and parallel work

| Step | Size | Parallel |
|---|---|---|
| 0-2 | S each | |
| 3 | M | Classifier and path list, two builders |
| 4, 5 | M, S | One builder, in order |
| 6 | L | Seven tracks after the first commit: (a) root config and lock; (b) scripts, the publish gate and the T-004 fix, with the release agent; (c) workflows; (d) project data and tasks import, reindex, with Rune; (e) `portal.yaml`, CLAUDE.md, Atelier, with Aegis on the gates; (f) cross-seam tests and the pinned Paradigm fetch; (g) **D5 launcher**: `launch.js`, `LAUNCHER_API`, `seam.json`, `files` and `exports`, in-repo parity tests, `.purpose` and spec §18 rewrite |
| 7 | M | Prepared during steps 4-6 |
| 8 | M | The draft trampoline (PR-A2 branch) is built during step 6g |
| 9 | M | Founder-heavy |
| 10 | L | Three tracks: code and tests (trampoline); scripts and CI; docs and project data |
| 11, 12 | S, S | |

Reviews:
- Aegis: launcher and trampoline (step 8), portal split (6e), publish gate (6b).
- Loid: roster and learning store.
- Mika: not needed.

## 10. Assumptions

Resolved since v1:
- A1: renames, none needed;
- A2: no tags or releases;
- A3: issues, plus PRs #53, #62 and #45;
- A6: full git status;
- A9: cost no longer applies;
- A11: dropped by D11.

Open:
- `[A4]` Reindex ignores `history/log.jsonl` rows for symbols that are not in the repo.
- `[A5]` How the zero-dependency kernel logs.
- `[A7]` Published 8.2.5 `dist/loops.d.ts` exports `LOOP_BUILTINS` (the source re-exports it at `src/loops/index.ts:9`).
- `[A8]` npm trusted-publisher and publishing-access settings; the founder checks them.
- `[A10]` Local dev links point into the a-paradigm checkout.
- `[A12]` Other `packages/gnomon*` references to `scripts/` or `docs/` are fixture strings; the step 6 gate catches any I missed.
- `[A13]` `record-bundle-inputs.mjs` is not used by gnomon-gui.
- `[A14]` work-log (42) and tutorial (6) stay untracked in a-paradigm and do not come to a-gnomon (no ruling).
- `[A15]` Whether PR #179 includes `events/provisional-mined.jsonl`, and why its count (195) exceeds the precheck's about 161.
- `[A16]` npm refuses a second global package's `gnomon` bin with `EEXIST` unless `--force` (relevant to Q1).
- `[A17]` a-gnomon main has no merge commits, and origin main equals the local main after step 0.

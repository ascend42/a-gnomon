# Cut plan: separating Gnomon from a-paradigm into ascend42/a-gnomon

Author: Arky (Architect). Date: 2026-12-08. Base: a-paradigm `main` at `e275ea6d7`. Read-only pass; nothing was changed.

Limits of this pass:
- The Paradigm MCP tools (`paradigm_status`, `ripple`, `wisdom`, `history` fragility) and `neuron_search` were not in my toolset, and I had no shell. There is no ripple or fragility data here, and nothing git-derived (log, tags on the remote, renames) was run.
- Every claim cites a file I read. Unverified points are marked `[A#]` and listed in section 10.
- Paths are relative to `/Users/ascend/Documents/GitHub/a-paradigm` unless they start with `a-gnomon/` (`/Users/ascend/Documents/GitHub/a-gnomon`).

## 0. One-screen summary

**Method.** `git filter-repo` on a fresh clone with a path list, keeping the `packages/` layout unchanged. The filtered history becomes `a-gnomon` main; the existing scaffold commit `81da6b0` is cherry-picked on top; one force-push. a-paradigm's history is never rewritten.

**Three findings that change the plan.**
1. **The seam is not clean yet.** Four Paradigm tests read Gnomon source by relative path, and one Gnomon e2e reads Paradigm's built MCP bundle (section 4.1). They must be fixed before any path is deleted.
2. **A private a-gnomon makes the current CI matrix cost money.** Standard runners are free only for public repos. A full `gnomon.yml` run is about 45 to 49 macOS minutes, roughly $3 at GitHub's listed $0.062 per macOS minute. GitHub Free includes $12 a month, about four full runs (section 5.4).
3. **The Gnomon code is already public.** a-paradigm is a public repo (`.paradigm/config.yaml:140`) and the packages are MIT on npm. Going private protects only future work and the project data that is not in git today (tasks, the November and December lore and decisions).

**Steps, one line each.**

| # | Step | Size | Founder approval |
|---|---|---|---|
| 1 | Freeze Gnomon paths on a-paradigm; snapshot all uncommitted and ignored project data | S | no |
| 2 | Classify project data (dry run, writes a manifest); build the path list with rename analysis | M | no |
| 3 | Commit the Paradigm-side uncommitted `.paradigm` data to a-paradigm | S | yes (it becomes public) |
| 4 | Filter a fresh clone; verify tree hashes against the base | M | no |
| 5 | Cherry-pick the scaffold on top; force-push a-gnomon main | S | yes (force-push) |
| 6 | Make a-gnomon stand alone: root config, lock, scripts, CI, portal, project data, agent context. Source of truth flips here | L | yes (repo settings) |
| 7 | a-paradigm PR-A1: take Gnomon out of the workspaces and build from published 8.2.5. Both repos coexist | M | no |
| 8 | First Gnomon release from a-gnomon (8.2.6): the proof | M | yes (npm publish) |
| 9 | a-paradigm PR-A2: bump the pin, delete every Gnomon path, trim scripts and CI | L | yes (deletes on public main) |
| 10 | Paradigm 8.2.7 release from the Gnomon-free tree | S | yes (npm publish) |
| 11 | Fresh-install check, unfreeze, lore and decision records in both repos | S | no |

**Decisions the founder must make** (detail and recommendations in section 8).
- D1. Private with a CI budget, or public. This sets the cost.
- D2. Where the untracked Gnomon lore and decisions go. I recommend a-gnomon only.
- D3. Project data policy. I recommend: move Gnomon-only, copy shared, leave a manifest as the pointer.
- D4. Whether tasks are tracked in git in a-gnomon. I recommend ignored, as today.
- D5. The shim stays in paradigm; Gnomon 8.2.6 publishes the shared constants as data.
- D6. Gnomon keeps its own semver from 8.2.5, with no promise to match Paradigm.
- D7. Do not wait for T-2026-12-03-004; fix it inside step 6.
- D8. Licence stays MIT.
- D9. Public docs lose their link to the spec if the repo is private.
- D10. Approve rewriting `Merge pull request #N` to `ascend42/a-paradigm#N` in imported commit messages.

## 1. Inventory

### 1.1 Grep for "gnomon" outside `packages/gnomon*` (case-insensitive)

| Area | Occurrences / files | Notable |
|---|---|---|
| Repo root, docs, pages, scripts, .github, .atelier | 3,488 / 93 | `docs/specs/gnomon.md` (536), `.atelier/systems/gnomon/design-system.yaml` (528), `CHANGELOG.md` (189), `.warpline/fabric.jsonl` (180), `pages/facts.json` (135), `docs/guides/gnomon-dogfood.md` (106), `.github/workflows/gnomon.yml` (90), `portal.yaml` (44) |
| Other packages | 535 / 70 | `packages/paradigm/tests/gnomon-shim-install.test.ts` (76), `gnomon-shim.test.ts` (66), `packages/paradigm/bin/gnomon-app.js` (57), `bin/gnomon.js` (32), `packages/paradigm/.purpose` (30) |
| `.paradigm/lore/entries` | 1,344 / 329 of 772 entries | |
| `.paradigm/tasks/entries` | 397 / 206 of 518 tasks (252 open in total) | gitignored (`.gitignore:45`) |
| `.paradigm/decisions` | 77 of 159 files | |
| `.paradigm/research` | 1,465 / 105 | |
| `.paradigm/protocols` | 11 / 2 | `gnomon-table-talk-voice-replies.protocol` |
| `.claude/`, `packages/site` | 0 | |

A mention is not ownership. `L-2026-12-04-ascend-151209-001` mentions Gnomon but is a Paradigm release record. Classification must use symbols, not grep (section 3).

### 1.2 What moves, stays, or is shared

"Move+H" means the path is in the filter list, so it arrives with history, and is deleted from a-paradigm in step 9. "Dup+H" means it arrives with history and a-paradigm keeps its own copy; each side then trims.

| Path | Action | Note |
|---|---|---|
| `packages/gnomon`, `gnomon-contracts`, `gnomon-darwin-arm64`, `gnomon-gui`, `gnomon-helper`, `gnomon-local`, `gnomon-mod-sdk`, `gnomon-voice`, `gnomon-wrapper`, `gnomon-mods` | Move+H | Their `.purpose` files and `packages/gnomon/probes` go with them |
| `docs/specs/gnomon.md`, `gnomon-loops.md`, `gnomon-client-api.md`, `gnomon-fixtures/`, `gnomon-mods/` | Move+H | Tests read them at this path (`packages/gnomon-contracts/test/m1-1-reservations.test.ts:98`; `scripts/write-client-api-doc.mjs:7`). Keep the path |
| `docs/guides/gnomon-dogfood.md`, `gnomon-loops-field-run.md`, `table-talk.md` | Move+H | `table-talk.md` is the Gnomon voice protocol (its line 3 cites spec §14) |
| `docs/plans/gnomon-loops-build.md`, `gnomon-windows.md` | Move+H | |
| `docs/private/gnomon-*.html` (3 files) | Copy by hand | gitignored (`.gitignore:66`); never in history |
| `scripts/sync-gnomon-versions.mjs`, `publish-gnomon.mjs`, `gate-gnomon-publish.mjs`, `refresh-platform-lock.mjs`, `test-browser.mjs` | Move+H | Each needs edits, section 5.1 |
| `scripts/release.mjs` | Dup+H, then split | `publish-gnomon.mjs` and `refresh-platform-lock.mjs` import `manualOnlyPackages`, `npmHasVersion`, `platformLockProblems` from it |
| `scripts/audit-shipped.mjs` | Dup+H, then trim | `--gui` goes to a-gnomon; `--dist` stays with paradigm; `--installed` splits (`PACKED_WORKSPACES`, line 317) |
| `scripts/.purpose` | Dup+H, then trim | |
| `scripts/pre-publish-check.mjs`, `record-bundle-inputs.mjs`, `migrate-tool-names.mjs`, `test-orchestration-comparison.ts` | Stay | `pre-publish-check.mjs` has 0 Gnomon hits |
| `.github/workflows/gnomon.yml` | Move+H | |
| `.github/workflows/rerun-dropped.yml` | Move+H | Only Gnomon asks for macOS runners (its own comment, lines 26-27) |
| `.github/workflows/audit-shipped-weekly.yml` | Dup+H | a-gnomon keeps `--root --gui`; a-paradigm keeps `--root` |
| `.github/actions/install-deps`, `.github/workflows/.purpose`, issue and PR templates | Dup | |
| `paradigm-ci.yml`, `release.yml`, `pages.yml`, `paradigm-plugin-windows.yml`, `warpline-*.yml` | Stay, edited | Section 5.3 |
| `tsconfig.base.json` | Dup+H | All six Gnomon tsconfigs extend `../../tsconfig.base.json` |
| `.nvmrc`, `.prettierrc`, `.prettierignore`, `LICENSE`, `CONTRIBUTING.md` | Dup | |
| `.gitattributes` | Split by line | Lines 8-31 and 52-62 are Gnomon byte-pin rules; `*.mjs`, `*.sh`, `*.woff2` are generic and go to both. The scaffold's file has only the history block |
| `.gitignore` | Split by line | Lines 231-241 are Gnomon; the scaffold's file is 6 lines and lacks them |
| Root `package.json` | New one in a-gnomon | Takes the 11 Gnomon scripts, `!packages/gnomon-darwin-*`, and the `@excalidraw/excalidraw` overrides (lines 80-84), which exist for gnomon-gui |
| `package-lock.json` | Derive, not move | Section 5.1 |
| `.npmrc`, root eslint or vitest config, root `patches/` | None exist | Globbed; nothing to move |
| `.changeset/` | Stays | a-gnomon does not use changesets; the founder publishes by script |
| `portal.yaml` | Dup+H, then split | About 21 Gnomon gates (lines 40-163) are located in `packages/gnomon`. **Yes, a-gnomon needs its own `portal.yaml`** |
| `.atelier/systems/gnomon/` (7 files) | Move+H | The scaffold already holds a copy |
| `.atelier/systems.yaml` | Edit both | a-paradigm drops the `gnomon` product; the scaffold's version is already right |
| `.atelier/sessions/*gnomon*` (9 folders) | Move+H | |
| `.atelier/sessions/2026-10-15-paradigm-8-spec`, `2026-10-21-design-systems` | Dup+H | Shared |
| `.atelier/design-system.yaml`, `.atelier/DESIGN.md`, `.atelier/systems/pages/` | Stay | The root file is the Warpline console system (its line 3) |
| `.paradigm/research/gnomon-*` (canvas, 8.2-fixes, coworking, approvals, session-panel, platform), `gnomon-orca-audit-2026-10-19.md`, `gnomon-canvas-vision.md` | Move+H | |
| `.paradigm/research/paradigm-8/` (47 files) | Dup+H | Gnomon's origin research, but it also holds the 8.0 README and CHANGELOG drafts |
| `.paradigm/protocols/gnomon-table-talk-voice-replies.protocol` | Move+H | All other protocols are Paradigm's |
| `pages/` (hub, `pages/gnomon/`, `content/gnomon.md`, `captures/gnomon-verification.txt`, `facts.json`) | Stay | Excerpts are read with `git show <pinned commit>:<path>` (`pages/build/lib.mjs:56`), so they keep working after the delete. They can never be re-pinned past the split |
| `CHANGELOG.md` | Stay; snapshot copy to a-gnomon | Mixed file. a-gnomon starts a new one and keeps the snapshot under `docs/history/` |
| `README.md` (9 hits), `packages/paradigm/README.md` (9) | Stay, edited | The Gnomon install section is still true. Line 93 links the spec on a-paradigm main and breaks at step 9 |
| `CLAUDE.md` lines 50-57 | Move the text | Test commands and the Atelier section |
| `packages/paradigm/bin/gnomon.js`, `gnomon-app.js`, `scripts/check-gnomon-published.mjs`, `packages/paradigm-mcp/src/utils/gnomon-staged.ts`, `loop-files.ts` | Stay | They are the consumer side, section 4 |
| `packages/site` | Nothing | 0 hits |
| `.warpline/fabric.jsonl` | Stays whole | a-paradigm's meaning history; a-gnomon starts Warpline fresh, or not at all |
| `packages/.purpose`, `docs/specs/.purpose`, `docs/guides/.purpose`, `.github/actions/.purpose` | Edit in a-paradigm; write new ones in a-gnomon | |

## 2. Git history

**Method: `git filter-repo --paths-from-file`.** Subtree split handles one prefix; this move has about 30 paths.

**Path list** (`gnomon-paths.txt`):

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
# plus one literal line per tracked lore and decision file classified G or B (step 2)
# plus predecessor paths from the rename analysis
```

Root files the scaffold already owns (`README.md`, `CLAUDE.md`, `.gitignore`, `.gitattributes`, `.purpose`, `.premise`, `.atelier/systems.yaml`) and `package-lock.json` are left out on purpose. That avoids conflicts and keeps a large lock history out.

**Renames.** `filter-repo` filters by path name and does not follow renames. Run `git filter-repo --analyze` first on the clone and read `.git/filter-repo/analysis/renames.txt`. Add every earlier name of a listed path. `[A1]` I could not run this.

**Commit messages and `Symbols:` trailers.** They are kept as written. Two rewrites happen:
- `filter-repo` updates commit hashes quoted inside messages to the new hashes. Keep that default.
- A `--message-callback` limited to two patterns: `Merge pull request #N` and a trailing `(#N)` in a subject become `ascend42/a-paradigm#N`. Otherwise GitHub links `#178` to a-gnomon's own issue 178. The pattern is digits only, so `#gnomon` symbols and the trailers are untouched.

**Reconciling with the scaffold.**
1. In the filtered clone: `git fetch /Users/ascend/Documents/GitHub/a-gnomon main`, then `git cherry-pick 81da6b0`.
2. The only shared paths are `.atelier/systems/gnomon/*`. Before the pick, check that the scaffold's copies are byte-identical to the filtered tip; identical add/add applies cleanly.
3. `git push --force-with-lease=main:81da6b0 origin main`.
4. In the local a-gnomon checkout: confirm it is clean, then `git fetch && git reset --hard origin/main`.

Result: Gnomon's real history, then the scaffold commit, then the standalone commits of step 6.

**Old hashes.** Lore `git_context.ref`, decisions, CHANGELOG and `pages/facts.json` cite a-paradigm hashes. They stay valid there. Commit `.git/filter-repo/commit-map` into a-gnomon as `.paradigm/history/a-paradigm-commit-map.tsv` so an old hash can be resolved.

**Tags.** I found none: `.git/packed-refs` has 411 refs and none under `refs/tags`, and `.git/refs/tags` is empty. Releases are marked by commit subject (`chore(#release): 8.2.6`) and the CHANGELOG. `[A2]` Confirm with `git ls-remote --tags origin` and `gh release list`. Recommendation:
- a-gnomon: tag the import tip `a-paradigm-import-<sha>`; from 8.2.6 on, tag `vX.Y.Z` at each release.
- a-paradigm: tag the last commit that contains Gnomon `gnomon-split-base`.

**Open PRs and issues.** None are in flight. Issues do not move with history. `[A3]` Run `gh issue list` on a-paradigm; transfer any open Gnomon issue with `gh issue transfer`.

**Verification.** Tree hashes are content-addressed, so `git rev-parse <base>:packages/gnomon` in a-paradigm must equal `git rev-parse <import-tip>:packages/gnomon` in the clone. Check each top-level moved path.

## 3. Paradigm project data

### 3.1 How it is stored

| Store | Location | In git | Id shape | Split key |
|---|---|---|---|---|
| Lore | `.paradigm/lore/entries/<date>/L-*.lore` (772) | yes, but November and December are untracked | `L-<date>-<author>-<time>-<seq>` | `symbols_touched`, `tags` |
| Decisions | `.paradigm/decisions/TD-*.yaml` (159) | yes, but 25 are untracked | `TD-<date>-<3 digits>` | `symbols_affected`, `tags` |
| Tasks | `.paradigm/tasks/entries/<date>/T-*.yaml` (518) | **no**, ignored | `T-<date>-<seq>`, a per-day counter | `tags`, blurb, `claimant`; no symbol field |
| Habits | `.paradigm/habits/*.habit` (4), `habits.yaml` | yes | | |
| Protocols | `.paradigm/protocols/*.protocol` | yes; 3 are modified in the working tree | | |
| Notebooks | `.paradigm/notebooks/<agent>/`; global ones in `~/.paradigm/notebooks/` | yes / machine | | |
| Research | `.paradigm/research/` | yes | | by folder |
| Authored history | `.paradigm/history/log.jsonl` (`merge=union`) | yes | | by symbol per row |
| Events | `.paradigm/events/*.jsonl` | partly; `stream.jsonl` is modified | | not split |
| Symbol index | `scan-index.json`, `navigator.yaml`, `flow-index.json` | no, generated | | rebuilt |

### 3.2 Division

Classify each lore entry and decision by its symbols, resolved through the symbol index to a defining `.purpose` path:
- **G**: every symbol resolves under `packages/gnomon*`, or the entry has only Gnomon tags and no symbols.
- **P**: no symbol resolves there.
- **B**: mixed. This covers release, CI and seam records.

Tasks have no symbol field, so use tags and blurb, and produce a short list of ambiguous ones for a human pass.

| Class | a-gnomon | a-paradigm |
|---|---|---|
| G, tracked | Arrives with history (literal lines in the path list) | Removed from the live store in step 9; stays in git history |
| G, untracked | Copied as files, then committed | Never committed |
| B | Same id, same bytes, in both | Stays |
| P | Not copied | Stays; untracked ones committed in step 3 |
| Tasks G | Files copied | Removed from the local store in step 9 |
| Tasks B, closed | Copied | Stay |
| Tasks B, open | One owner repo chosen by hand; the other side is closed with "continues in a-gnomon under the same id" | |

**The pointer.** a-paradigm gets one file, `.paradigm/gnomon-split-manifest.json`: the cut date, the base SHA, and every moved or copied id with its class. That is the archive pointer. No per-entry stubs.

**Ids.** Nothing is renumbered. Ids issued up to the cut date came from one store, so a bare historic id is unambiguous. After the cut each repo issues its own ids, and task ids are per-day counters, so two repos can both issue `T-2026-12-10-001`. Rule: a bare id means this repo; a cross-repo reference is written `a-gnomon:T-…` or `a-paradigm:T-…`. Record the rule as a decision in both repos.

**Other stores.**
- Habits and `wisdom/antipatterns.yaml`: copy to both. `release-version-bump.habit` needs a per-repo edit.
- Protocols: only the table-talk one moves.
- Project notebooks: stay. Global notebooks and agents under `~/.paradigm` are machine-level and need no action.
- `history/log.jsonl`: copy the whole file to a-gnomon. `[A4]` I assume rows for unknown symbols are ignored on reindex.
- Events: stay as a frozen archive.
- Symbol index: rebuild on both sides with `paradigm_reindex`. Gate: a-paradigm's count drops, a-gnomon's is roughly the difference, and `paradigm doctor` shows no dangling references.
- a-gnomon's `.paradigm/config.yaml` is the scaffold default and is wrong for this repo: `discipline: backend` and `purpose-required: src/services/*` (lines 11, 111-117). It needs `monorepo`, `packages/*`, `learning.visibility: private`, and `sync.github.repo: ascend42/a-gnomon`.
- The convention "ALWAYS use Paradigm logger" cannot hold in the kernel, which ships zero runtime dependencies (`packages/gnomon/package.json:4`). `[A5]` Confirm how the kernel logs today and write a-gnomon's convention to match.

### 3.3 Uncommitted data, handled safely

1. Before anything else, tar the whole `.paradigm/` (ignored files included), `docs/private/gnomon-*`, `.claude/` and the Claude Code memory folder. Record a sha256 and store it outside both repos.
2. Run the classifier as a dry run that only writes the manifest.
3. P and B untracked files: commit to a-paradigm in one chore PR (step 3). This makes them public, as lore and decisions through October already are.
4. G untracked files: copy into a-gnomon in step 6; never commit them to a-paradigm.
5. The three modified protocol files and `events/stream.jsonl` are Paradigm's: commit them in step 3.
6. Run `git status` in full first. The snapshot I was given was truncated. `[A6]`

## 4. The seam after the split

### 4.1 Cross-seam reads that exist today (must be fixed)

| # | Where | What it reads | Fix |
|---|---|---|---|
| 1 | `packages/paradigm/src/commands/loop/index.test.ts:9` | `../../../../gnomon/src/loops/schema.js` (`LOOP_BUILTINS`) | Import from `@a-company/gnomon/loops`. `[A7]` Confirm the published 8.2.5 exports it |
| 2 | `packages/paradigm-mcp/src/tools/tools-list-fixture.test.ts:20-21` | Writes and checks `packages/gnomon/test/fixtures/paradigm-tools-list.json` and `paradigm-tool-annotations.json` | Each repo keeps its own copy. Paradigm checks its copy against its live tool list. Gnomon regenerates its copy from the pinned published bundle |
| 3 | `packages/paradigm-mcp/src/utils/scoped-learning.test.ts:347,378-386` | Gnomon's `local-session.ts` source, for `repoIdOf` parity. It silently passes when the file is absent (line 379) | Compare against published data (section 4.2) |
| 4 | `packages/paradigm/tests/gnomon-shim-install.test.ts:283` | `WRAPPER_REQUIREMENT` from `packages/gnomon-wrapper/scripts/build-darwin.mjs` | Same |
| 5 | `packages/gnomon/test/paradigm-staged-lane.test.ts:33` and `gnomon.yml:145-151` | `packages/paradigm/dist/mcp-bundle`, built from source in CI | Fetch a pinned published `@a-company/paradigm` tarball (section 4.3) |
| 6 | `packages/gnomon/test/version-lockstep.test.ts:26-56,100-102` | `packages/paradigm/package.json`, including its `bin` map | Split: the paradigm-pin and bin assertions move to a paradigm test |
| 7 | `packages/gnomon/test/gate-gnomon-publish.test.ts:33` | A fixture with `paradigm` and `paradigm-mcp` folders | Trim with the script |
| 8 | `packages/gnomon/scripts/app-version.mjs:8,19` | The shim's `LAYOUT.kernelPackage`, by comment only | Covered by 4.2 |

Item 3 matters most: once the source is gone, that parity test would pass without checking anything.

### 4.2 How Paradigm consumes Gnomon

| Piece | After the split |
|---|---|
| Exact pin | Stays, in `packages/paradigm/package.json:38` and `packages/paradigm-mcp/package.json:26`. `sync-gnomon-versions.mjs` no longer reaches paradigm. a-paradigm gets a small `gnomon:bump <version>` script that sets both pins, refuses a version not on npm, and updates the lock |
| `check-gnomon-published.mjs` | Stays as is. Its error text (line 51) should name a-gnomon |
| `@a-company/gnomon/loops` and `/agent` | Resolve from the registry package instead of the workspace link. Types come from the published `.d.ts` (`packages/gnomon/tsup.config.ts:113`) |
| `gnomon-staged.ts` | Stays. It is Paradigm's half of the staged contract |
| `gnomon` bin shim | **Stays in paradigm.** npm does not link a dependency's bins on a global install (`bin/gnomon.js:4-5`), and users install one package. The ownership check (`allowedRoots`, lines 64-79) is Paradigm checking its own dependency and belongs there |
| Shim constants | `gnomon-app.js` holds copies of the wrapper signing requirement and the app layout (its lines 31-33). **Gnomon 8.2.6 publishes them as data**, for example `dist/seam.json`: layout, wrapper requirement, the `repoId` regex and vectors. Paradigm's tests compare their copies to the installed package. This closes items 3, 4 and 8 with one additive export |
| Moving the installer logic into Gnomon | A later arc with Aegis, not part of the cut. It is security-reviewed code (Aegis M3) and should not ride the proof release |
| `@a-company/gnomon-contracts` | **Do not publish it now.** It is private, inlined into Gnomon's dist (`tsup.config.ts:119`), and nothing in Paradigm imports it. Publish it when the first consumer outside a-gnomon exists (community mods, a-neurons). The relay from my scoping doc lives in a-gnomon, so it uses the workspace |

### 4.3 What Gnomon consumes from Paradigm

This direction is not in the brief's facts, but it is real.

| Contract | Gnomon side | Owner |
|---|---|---|
| MCP bundle layout, `paradigm-mcp-bundle:v1` | `packages/gnomon/src/kernel/local/paradigm-stage.ts:31-32` | Paradigm |
| Staged tool list and annotations | The fixtures in 4.1 item 2 | Paradigm |
| `paradigm loop builtin <name> --json` | Run inside the loop-check sandbox (`packages/paradigm/src/commands/loop/index.ts:275-276`) | Paradigm |
| On-disk `.paradigm/` formats (tasks, decisions, lore) | `kernel/modhost/paradigm-slice.ts`, read by the `paradigm-context` mod | Paradigm |
| `PARADIGM_GNOMON_STAGED`, `GNOMON_HSID`, `.gnomon/project.yaml` `repoId` | Both sides | Shared |

Recommendation: a-gnomon pins one published Paradigm version and its tarball integrity in a file (for example `packages/gnomon/test/fixtures/paradigm-bundle.pin.json`). A script fetches it with `npm pack` and extracts `dist/mcp-bundle`. Do **not** add `@a-company/paradigm` as a devDependency: it depends on `@a-company/gnomon`, so npm would nest a published Gnomon and pull the app zip onto every Mac install.

Cost: a Paradigm MCP change no longer triggers Gnomon's e2e (`gnomon.yml:14-15` does today). Cover it with a weekly a-gnomon job that runs the staged lane against `@a-company/paradigm@latest`.

### 4.4 A change that spans both repos

1. Additive change in the providing repo, with its tests.
2. Local check before publishing: `npm pack --ignore-scripts` in a-gnomon (prepack refuses a dev build), `npm i --no-save <tgz>` in a-paradigm, run the suites.
3. The founder publishes the provider.
4. The consumer bumps its pin in its own PR and adapts.
5. Never break both sides in one step. A staged-contract schema keeps the previous version working for one release.

There is no install-time cycle: Paradigm's pin on Gnomon is a runtime dependency; Gnomon's pin on Paradigm is test-only.

### 4.5 First-party mods

- All six live in `packages/gnomon-mods`, have no `package.json`, and are pinned by `packageHash`. They move byte for byte; `.gitattributes:29` (LF) must move with them or the pins break on Windows.
- `paradigm-context` needs only the kernel capability `paradigm.read:summary` (its manifest, line 14). It is affected only through the format contract in 4.3.
- `neurons` and `constellation` face their own external repos; the split changes nothing for them.
- `workshop` is governed by the Atelier `gnomon` system; the paths are unchanged, so the scaffold's `systems.yaml` already matches.

## 5. Release and CI

### 5.1 Gnomon standing alone

| Piece | Change |
|---|---|
| `publish-gnomon.mjs` | Drop step 5 (`--release` runs Paradigm's release, lines 18-20, 53). Import helpers from a local library, not `release.mjs` |
| `release.mjs` | In a-gnomon it becomes a small library: `manualOnlyPackages`, `npmHasVersion`, `platformLockProblems`, `readLock`. No changesets |
| `sync-gnomon-versions.mjs` | Drop the two Paradigm files (lines 28-29, 57-60) |
| `gate-gnomon-publish.mjs` | Unchanged in shape. Its audit modes become a-gnomon's own `--root --gui` plus an installed check of gnomon and the platform package. `prepublishOnly: node ../../scripts/gate-gnomon-publish.mjs` (`packages/gnomon/package.json:48`) keeps working because the layout is kept |
| `refresh-platform-lock.mjs` | Unchanged. It is now only a-gnomon's problem |
| T-2026-12-03-004 | Fix here: when `verify` fails, say that a staged publish needs approval on npmjs.com and that a re-run finishes the lock step; or make the lock repair its own command |
| Lock | Derive, do not re-resolve: copy a-paradigm's `package-lock.json`, apply the trimmed root `package.json`, run `npm install --package-lock-only`. The GUI bundle hash is pinned and the lock pins the board engine (`gnomon.yml:65`). Gate: `npm run check:bundle` in gnomon-gui passes with the same `GUI_BUNDLE_HASH` |
| Platform package, SEA, signed helper, notarization | All run on the founder's Mac and need no CI secret: Developer ID team `SW4BMQ8PNL` (`gate-gnomon-publish.mjs:37`), notarytool keychain profile `gnomon-notary` (`packages/gnomon/scripts/.purpose:43-44`) |
| `pack-roundtrip`, `test:browser`, `test:perf` | Move unchanged |
| Package metadata | All nine `package.json` files name `ascend42/a-paradigm` in `repository`, `bugs`, `homepage`. Update them. If the repo is private, those npm links will 404 for the public |
| npm provenance | Not available: Gnomon is published from a Mac, not from Actions, and provenance needs a public repo. `[A8]` Check npmjs.com for any trusted-publisher entry on `@a-company/gnomon` and `@a-company/gnomon-darwin-arm64` that names a-paradigm |

### 5.2 a-gnomon CI

- `gnomon.yml`: remove the `packages/paradigm-mcp/**` and `build-mcp-bundle.mjs` triggers; replace the "Build the Paradigm MCP bundle" step with the pinned fetch; the rest is unchanged, including macos-15, windows-latest and ubuntu-latest.
- `rerun-dropped.yml`: `workflows: [Gnomon]`.
- `audit-shipped-weekly.yml`: `--root --gui`.
- New weekly job: staged lane against Paradigm `latest`.
- GitHub Pages: none. The public Gnomon page stays in a-paradigm.

### 5.3 What is left in a-paradigm, and what gets simpler

- Root `build`, `test` and `typecheck` drop Gnomon (`package.json:17,31,40`). No macOS or Windows job is needed for Gnomon.
- `paradigm-ci.yml`: the `platform-lock` job (lines 98-112) and the Gnomon path filters (lines 69-70, 77-78, 85-86) go.
- `release.yml`: the "Platform lock check" step (lines 33-34) goes.
- `release.mjs`: the preflight shrinks to "the pinned Gnomon and its platform package are on npm".
- The placeholder-lock failure cannot happen in a-paradigm any more. Paradigm bumps its pin after Gnomon is published, so npm always writes a real entry.
- `audit-shipped.mjs` loses `--gui`. The lock loses excalidraw and React 19, which shrinks the audit surface.
- `rerun-dropped.yml` can be deleted: every remaining job is ubuntu.

### 5.4 Cost of a private repo

- GitHub's runner pricing lists macOS at $0.062 per minute, Windows at $0.010, Linux at $0.006. Standard runners are free in public repos. GitHub Free includes $12 of usage a month for private repos; Pro includes $18.
- One full Gnomon run (every push to main, and any GUI or native PR): test about 12 min, two board jobs about 11 min each, probes about 14 min on macOS (`gnomon.yml:105, 256-257, 352-353`). That is 45 to 49 macOS minutes, about $3, plus under $0.50 for Windows and Linux.
- Recent pace was 1,540 Gnomon commits in about 14 weeks. Even with batched PRs, a few full runs a day is $200 to $400 a month. This is my estimate, not a measurement.
- `[A9]` I do not know the account's plan. Branch protection on a private repo may also need a paid plan.

### 5.5 Secrets and settings for a-gnomon (names only)

| Kind | Name |
|---|---|
| Actions secrets | None required. `GITHUB_TOKEN` is automatic. Do **not** add `NPM_TOKEN`; it would create a CI publish path, and the founder publishes |
| Repo settings | Actions enabled; allowed actions include `actions/*` and `dorny/paths-filter`; default workflow permissions read-only; Actions spending limit; branch ruleset on `main` with required checks; merge commits allowed; Issues on (task sync); Dependabot alerts; Pages off; visibility |
| Founder's Mac | Developer ID Application certificate (team `SW4BMQ8PNL`); keychain profile `gnomon-notary`; npm login with publish rights on `@a-company`; Swift, Rust and cargo-tauri toolchains |
| npmjs.com | Publishing access and staged-publishing settings on the two packages |

a-paradigm keeps `NPM_TOKEN` and the `github-pages` environment (`release.yml:55`, `pages.yml:75-76`).

## 6. Order of operations

Irreversible or outward-facing steps are marked **[APPROVE]**. The founder publishes; agents do not.

| # | Step | Verified by | Rolled back by |
|---|---|---|---|
| 1 | Freeze: no merge touching the path list. Record the base SHA. Snapshot (section 3.3) | `git worktree list` shows one; no open PR; the tar file count equals the source count | Lift the freeze |
| 2 | Classifier dry run; path list; rename analysis | Manifest counts add up to 772 lore, 159 decisions, 518 tasks; the ambiguous list is reviewed | Nothing written |
| 3 | **[APPROVE: public]** Commit P and B untracked data and the modified protocols to a-paradigm. New base SHA | `git status` shows only G files and ignored files | `git revert` |
| 4 | Fresh clone, `filter-repo` with the list and the message callback | Tree hashes match the base for every moved path; commit count is near `git rev-list --count <base> -- <paths>`; `Symbols:` trailers present on a sample; no numeric `#N` PR reference left unrewritten | Delete the clone |
| 5 | **[APPROVE: force-push]** Cherry-pick `81da6b0`; push with lease | `git log` shows history, then the scaffold; the atelier files are byte-identical | Push `81da6b0` back |
| 6 | Standalone commits in a-gnomon (parallel tracks in section 9). **[APPROVE: repo settings]** | `npm ci` on three OSes; `build:gnomon`, `test:gnomon`, `test:browser` green on the Mac; CI green; `gnomon:check-versions`; `gnomon:pack-roundtrip`; `gnomon:gate-publish` fails only for the reasons a dev build should; `GUI_BUNDLE_HASH` unchanged; reindex and `paradigm doctor` clean; `atelier system which packages/gnomon-gui/src/...` answers `gnomon`; no test reads a path outside the repo | Reset a-gnomon main to the step 5 tip |
| | **Source of truth flips here.** Gnomon work resumes in a-gnomon. a-paradigm's copy stays frozen until step 9 | | After the flip: `git format-patch` from a-gnomon applies in a-paradigm, because the paths are the same |
| 7 | a-paradigm PR-A1: add `!packages/gnomon*` to the workspaces; drop Gnomon from `build`, `test`, `typecheck`; disable `gnomon.yml` there; fix 4.1 items 1 and 2. The pin stays 8.2.5 | `npm ls @a-company/gnomon` shows the registry package, not a link; `paradigm-ci` green; `release:check` and `audit-shipped` pass. **This is the coexist point: a-paradigm builds from the published package while the folders still exist** | Revert the PR |
| 8 | **[APPROVE: npm publish]** Gnomon 8.2.6 from a-gnomon: new repository URLs, the `seam.json` export, the T-004 fix. `publish:gnomon --dry-run` first | Both packages visible on npm at 8.2.6; `npm ci` green on a-gnomon main after the lock commit; a clean Mac installs and launches the 8.2.6 app | Cannot unpublish. Harmless if wrong: Paradigm still pins 8.2.5. Deprecate and ship 8.2.7 |
| 9 | **[APPROVE: deletes on public main]** a-paradigm PR-A2: bump both pins to 8.2.6; tests read `seam.json` (4.1 items 3, 4); delete every "Move" path; trim scripts, workflows, `portal.yaml`, `.gitattributes`, `.gitignore`, `.atelier/systems.yaml`, README and CLAUDE.md; remove G entries and write the manifest; tag `gnomon-split-base` | CI green; a grep for `gnomon` outside an allowlist (shim, pin, loops, staged, pages, CHANGELOG, fabric, manifest) returns nothing; reindex clean; `pages/build/stamp.mjs --check --release` still passes | Revert the PR; history is intact |
| 10 | **[APPROVE: npm publish]** Paradigm 8.2.7 through the normal release PR | `npm i -g @a-company/paradigm@8.2.7` on a clean Mac: audit 0, `gnomon` launches the 8.2.6 app, MCP handshake works | Patch release |
| 11 | Unfreeze; record lore and one decision in each repo; update memory and roster (section 7); keep the snapshot for 30 days | Both `paradigm_status` runs are clean | |

## 7. Agent and tooling context

| Item | Keyed to | In a-gnomon |
|---|---|---|
| `CLAUDE.md` | repo | The scaffold's is generic. Carry over the test commands and the Atelier section (a-paradigm `CLAUDE.md:50-57`), the commit format, the framework-bug protocol. Rewrite the logging rule (A5). Remove those lines from a-paradigm |
| `.claude/settings.json`, `settings.local.json` | repo, gitignored (`.gitignore:183`) | Not in history. The founder copies them by hand. The permission allowlist matters for the approval-friction rule; I do not change permission settings |
| `.cursor/rules`, `.cursor/hooks`, `.mcp.json` | generated | Regenerate with `paradigm sync`; do not copy |
| Git hooks (post-commit `Symbols:` capture) | `.git/` | Install again in the new clone |
| Claude Code project memory | folder path: `~/.claude/projects/-Users-ascend-Documents-GitHub-a-paradigm/memory/` | A new folder is created for the a-gnomon path. Copy the six `*gnomon*` files plus the cross-cutting ones (approval friction, Touch ID, release process, prune builds, zero vulnerabilities, Atelier workflow, team first). Remove the Gnomon section from a-paradigm's `MEMORY.md` |
| `~/.paradigm/agents`, `~/.paradigm/notebooks` | machine | Shared already; no action |
| `~/.paradigm/sessions/<hash>` and learning stores | project path hash (`packages/paradigm-mcp/src/utils/repo-id.ts:5-14`) | a-gnomon gets a new id and starts empty. Do not reuse a-paradigm's id |
| Roster: `.paradigm/roster.yaml`, `agents.yaml`, `.paradigm/agents/*.agent` | repo | Set up with `paradigm shift`: Arky, Aegis, Loid, Rune, Luna, Mika, release |
| Atelier | `.atelier/systems.yaml` | Already declared in the scaffold. a-paradigm drops the product in step 9 |
| GitHub task sync | `.paradigm/config.yaml` `sync.github.repo` | Set to `ascend42/a-gnomon` |
| The founder's daily-driver Gnomon | local paths | `[A10]` Any dev kernel, wrapper or `gnomon:install` path that points into `a-paradigm/packages/gnomon` must be re-pointed after step 6 |

## 8. Risks and open questions

| # | Question or risk | Recommendation |
|---|---|---|
| D1 | Private costs CI money; public is free. The code is already public | Keep private as decided, set an Actions spending limit before step 6, and keep the matrix unchanged through the proof release. Revisit after step 11: go public, or a self-hosted Mac runner |
| D1b | Going public later | Newly exposed would be: tasks (518, never in git, likely to hold open security findings), the November and December lore and decisions, `docs/private`. Risk classes to scan first: unfixed Aegis findings, absolute local paths, probe results from real hardware (`packages/gnomon/probes/results`), event logs. I saw no secret in what I read, but I did not scan for secrets `[A11]`. Run a secret scanner on the full history before any visibility change |
| D2 | Untracked Gnomon lore and decisions | a-gnomon only. Committing them to a-paradigm first would publish a month of records and then need pointers |
| D3 | Division policy | Move G, copy B, one manifest. Open B tasks get one owner |
| D4 | Track tasks in git in a-gnomon? | Keep them ignored, as in a-paradigm, until D1b is settled. The scaffold `.gitignore` does not ignore them yet; add the line in step 6 |
| D5 | Shim | Stays; constants published as data in 8.2.6. Installer move is a later Aegis arc |
| D6 | Versions | Continue from 8.2.5 on Gnomon's own semver. They already differ (gnomon 8.2.5, paradigm 8.2.6). Paradigm pins exactly, so no alignment is needed |
| D7 | Wait for T-2026-12-03-004? | No. The fix is in a script that is edited in step 6 anyway, and step 8 proves it. After the split a bad lock can no longer block a Paradigm release |
| D8 | Licence | Stay MIT; add `LICENSE` to a-gnomon. Published versions are MIT for good. A different licence is a separate decision and must be made before the release that carries it |
| D9 | Public docs | If private: `README.md:93` loses its target, and the public Gnomon page stays frozen at its pinned commit. Accept, and point the README at the hero page |
| D10 | PR references in imported messages | Approve the two-pattern rewrite |
| R1 | The shim's security constants drift across repos | Closed by `seam.json` and the tests in 4.2 |
| R2 | Paradigm ships an MCP bundle that breaks Gnomon staging | The weekly job in 5.2, and the previous-version rule in 4.4 |
| R3 | The lock re-resolves and changes the pinned GUI bundle | Derive the lock; gate on the unchanged hash |
| R4 | Windows line endings break byte pins | Move the `.gitattributes` rules in the first standalone commit, before any Windows CI run |
| R5 | Long freeze at this commit pace | The flip is at the end of step 6, not step 9; Gnomon work resumes there |
| R6 | Repo name | `a-gnomon` matches `a-paradigm` and `a-neurons`. Keep it |

## 9. Sizes and parallel work

| Step | Size | Parallel |
|---|---|---|
| 1 | S | |
| 2 | M | Classifier and path list by two builders |
| 3 | S | |
| 4, 5 | M, S | One builder, in order |
| 6 | L | Six tracks at once: (a) root config and lock; (b) scripts and the T-004 fix, with the release agent; (c) workflows; (d) project data import and reindex, with Rune; (e) `portal.yaml`, CLAUDE.md, config, Atelier, with Aegis reviewing the gates; (f) the cross-seam tests and the pinned Paradigm fetch |
| 7 | M | Can be prepared during steps 4 to 6 |
| 8 | M | Founder-heavy; the `seam.json` export can be built during step 6 |
| 9 | L | Three tracks: code and tests; scripts and CI; docs and project data |
| 10, 11 | S, S | |

Reviews: Aegis on `seam.json`, the portal split and the publish gate; Loid on the roster and learning-store choices; Mika is not needed, since no UI changes.

## 10. Assumptions

- `[A1]` No rename analysis was run; earlier names of moved paths are unknown.
- `[A2]` No tags exist on the remote and no GitHub releases exist; I checked the local `.git` only.
- `[A3]` No open Gnomon issues exist on a-paradigm; `gh issue transfer` works from this public repo to the private one.
- `[A4]` Reindex ignores `history/log.jsonl` rows for symbols that are not in the repo.
- `[A5]` How the kernel logs today, given zero runtime dependencies.
- `[A6]` The full list of uncommitted files; the status I saw was truncated.
- `[A7]` `LOOP_BUILTINS` is exported from the published `@a-company/gnomon/loops` at 8.2.5. It is exported from `src/loops/schema.ts:82`; I did not read `src/loops/index.ts`.
- `[A8]` No trusted-publisher or provenance setting on npmjs.com binds the Gnomon packages to a-paradigm.
- `[A9]` The GitHub plan of the account, and so the included usage and private-repo branch protection.
- `[A10]` Local dev installs of Gnomon point into the a-paradigm checkout.
- `[A11]` No secret scan was run on history or project data.
- `[A12]` About 45 files in `packages/gnomon*` mention `scripts/`, `docs/` or parent paths. I read the ones in section 4.1; the rest look like fixture strings. The step 6 gate (no test reads outside the repo) catches any I missed.
- `[A13]` `record-bundle-inputs.mjs` is not used by gnomon-gui's build.

Sources:
- [GitHub Actions runner pricing](https://docs.github.com/en/billing/reference/actions-runner-pricing)
- [GitHub Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions)

---

## Founder rulings, 2026-12-08 (added by the session, not by Arky)

These override sections 0, 5.4 and 8 where they differ. Recorded as a Paradigm decision.

| # | Ruling | Same as Arky? |
|---|---|---|
| D1 | a-gnomon goes **public**, like a-paradigm. It flips right after the history import (step 5), after a secret scan of the imported history and project data | No (he recommended private with a limit) |
| D2 | Commit the untracked Gnomon lore and decisions to a-paradigm first; then pre-prepare some lore in a-gnomon | No (he recommended a-gnomon only) |
| D3 | Move Gnomon-only records, copy shared, one manifest | Yes |
| D4 | Tasks stay ignored by git in a-gnomon | Yes |
| D5 | **Move the installer to Gnomon now**, as part of the cut | No (he recommended it stay in paradigm) |
| D6 | Gnomon keeps its own numbering from 8.2.5 | Yes |
| D7 | Fix T-2026-12-03-004 during step 6 | Yes |
| D8 | MIT | Yes |
| D9 | a-paradigm docs link to the a-gnomon repo | Yes (given public) |
| D10 | Rewrite PR numbers in imported messages | Yes |

What the three changes do to the plan (to be worked into a revision):
- **D1:** section 5.4's cost no longer applies after the flip. A secret scan becomes a gate before step 5's push is made public. npm provenance becomes possible later. Package metadata links will resolve.
- **D2:** step 3 commits all untracked lore and decisions, Gnomon ones included, so they arrive in a-gnomon with history. The "G, untracked" row in section 3.2 goes away. "Pre-prepare some lore" is not yet specified.
- **D5:** section 4.2's shim rows change. Needs a design for how `gnomon` is launched from a global paradigm install (npm does not link a dependency's bins), and an Aegis review inside the cut. Step 8's release carries security-reviewed code.

**D11 (2026-12-08):** No secret scan. Gnomon's code has always been public in a-paradigm and on npm, and the records cover only the founder's own projects. The scan gate is dropped from D1 and from step 3. a-gnomon still goes public after the import.

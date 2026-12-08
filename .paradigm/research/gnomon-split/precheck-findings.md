# Pre-step-1 checks: findings

Run 2026-12-08 by session a-paradigm-a5, against a-paradigm. Input to the plan revision (START-HERE.md, "Before step 1").

## Base and snapshot

- a-paradigm main `e275ea6d79044007333ebfdd8fd5440e318531c8`; one worktree.
- Snapshot: `~/Backups/gnomon-split/a-paradigm-data-20261208-115442.tgz` (sha256 `a446e06d…d9ff21`), 2588 files, equal to the source count. Holds `.paradigm`, `.claude`, `docs/private/gnomon-*` and Claude Code memory.

## A1. Renames in history

- `git filter-repo --analyze` on a clone: every rename touching the move list stays inside it (`neurons-brain -> neurons`, the e3 goldens). **No predecessor lines need adding.**
- One false hit: `.paradigm/.nav-reminded -> packages/gnomon-helper/bin/.gitkeep` (an empty-blob match). Leave it out of the path list.
- Packages deleted from history (visualizer, cli, gate, loom, prism, dream, scan, gnomon-darwin-x64) are not earlier names for Gnomon.

## A2. Tags and releases

- 0 tags on origin, 0 GitHub releases.

## A3. Open issues and PRs

- Open issues 20-34 (Classroom, .purpose fixes, task store): none is a Gnomon issue, so none needs transferring.
- **The plan's "no open PR" is wrong.** Open:
  - #62 fix(#gui) Chrome code-sign clone leak (`fix/chrome-code-sign-clone`): Gnomon.
  - #53 Gnomon Windows release blockers (`feat/gnomon-windows-release`): Gnomon.
  - #45 paradigm-mcp, external contributor: not Gnomon.
- **Ruling needed before the freeze:** close #62 and #53, or carry them over as patches.

## A6. Full git status of a-paradigm

- 4 modified: 3 protocols, `events/stream.jsonl`.
- 522 untracked:
  - lore 68, decisions 27 (covered by D2);
  - research 380: gnomon-approvals 177 and gnomon-taint 169 (mostly PNG screenshots), gnomon-canvas 15, gnomon-8.2-fixes 7, gnomon-825 3, gnomon-session-panel 2, and 1 each for gnomon-split, gnomon-platform, gnomon-coworking, test-time, session-2026-11-12;
  - work-log 42, tutorial 6, `events/provisional-mined.jsonl` 1.
- **Ruling needed:** D2 covers only lore and decisions. Research, work-log and tutorial are not covered. The research folders match the `regex:^\.paradigm/research/gnomon` path list, so if step 3 commits them, the import brings them over (and they become public under D1).

## npm

- `@a-company/gnomon` 8.2.5 and `gnomon-darwin-arm64` 8.2.5, both public. `gnomon-darwin-x64` is not on npm.
- `repository.url` on all of them points to a-paradigm. No provenance attestations.
- Gnomon is published by the founder's local `npm run publish:gnomon` with a token, not by CI OIDC. `release.yml` publishes only paradigm (NPM_TOKEN, `id-token: write`).
- This machine has no npm login (`whoami` returns 401). The trusted-publisher setting is visible only on npmjs.com: **the founder must confirm it.**

## Secret scan

- Not run yet. Neither gitleaks nor trufflehog is installed.

## Step 3 done

- a-paradigm PR #179 merged. **New base SHA for the step 4 import: `3cb593bea`** (the merge commit). It added 195 text files under `.paradigm/`: lore 68, decisions, text research, plus 42 work-log and 6 tutorial files. The 315 review screenshots stay untracked in a-paradigm and in the snapshot.
- Whether the work-log and tutorial files come over in the import is decided by the path list (step 2), not by step 3.

## Step 2 done (dry run)

Run against a clone of a-paradigm at `3cb593bea`; nothing in a-paradigm was written. Script: `classify-step2.mjs`; outputs `classification.json`, `gnomon-paths.txt`, `tasks-for-human-pass.tsv`.

- Totals: 774 lore, 161 decisions, 519 tasks (v1 expected 772, 159, 518 at the older base). 1,591 symbols indexed from `.purpose` files and `portal.yaml`.
- Rule (plan v2, 3.2): each symbol resolves to its defining `.purpose` dir. G = all under `packages/gnomon*`; P = none; B = mixed. Companion lore follows its decision. Unresolved `gnomon-*` symbols count as Gnomon.
- Review rulings made in this step:
  - 19 decisions and 19 lore entries had no symbols but every one is tagged `gnomon` (auto-edits, loops, spec oracles, taint, mods): **G**.
  - 15 records are Gnomon's origin (spec v1/v2, pivots, mod ideas, Move 1 kickoff), written before Gnomon symbols existed and citing `#paradigm-harness`: **B** (both repos).
- Result: decisions G 46, B 30, P 85; lore G 223, B 139, P 412. **438 lore and decision files** are literal lines in `gnomon-paths.txt`.
- Every literal path in the list exists at the base. The regex lines match 1,771 package files, 7 spec docs, 4 guides/plans, 7 design-system files, 13 Atelier session files, 62 research files and 0 screenshots.
- Tasks (step 6d, not part of the import): G 136, P 312, and 71 that mention both (44 still open). The open ones need one owner chosen by hand; see `tasks-for-human-pass.tsv`.

## Step 4 done (local, disposable clone)

- Fresh `--no-local --single-branch` clone of a-paradigm, reset to `3cb593bea`, then `git filter-repo --paths-from-file gnomon-paths.txt` with the plan v2 message callback. 2,808 commits became **1,751**. Filtered tip `16c2d10e3f3a` ("Merge pull request ascend42/a-paradigm#179 ..."). Pack size 66.7 MiB; the largest blobs are past versions of the 4.7 MB embedded `gui-bundle.ts`, with no release archives or screenshots.
- (a) File set equals the base filtered by the same list: 2,373 = 2,373.
- (b) Every one of the 2,373 blobs equals the base; every fully kept top-level tree has the same hash.
- (c) 0 unrewritten `Merge pull request #N` or `(#N)` subjects; 61 rewritten to `ascend42/a-paradigm#N`.
- (d) `Symbols:` trailer on 20 of a 20-commit sample (1,559 of 1,581 non-merge commits overall).
- (e) `.paradigm/.nav-reminded` appears nowhere in history.
- Verification script: `scratchpad/verify4.py` (session-local). The clone is rebuilt from scratch in step 5, so nothing here is reused.

## Step 1 done (freeze, by session a-paradigm-a5)

- Freeze in place: a-paradigm origin/main == `3cb593bea`; the only open PR is #45, which touches nothing on the path list and stays Paradigm's.
- #53 closed. Head `c0bf4af79984893b71499964d811191a65843153`. **Its base was `feat/gnomon`, not main** (merge-base `a674bddb7`), so its 13 patches (the other session reported 12; the folder holds 0001-0013) were cut against an older Gnomon branch and may need `git am -3` plus hand fixes. Patches: `~/Backups/gnomon-split/patches/pr-53/`. Continues as a-gnomon T-2026-12-08-001.
- #62 closed. Head `bedbd2d4dba11923c81e0c56d0dd75b297984e4e`, base main, merge-base `d9e2ff991`. 1 patch: `~/Backups/gnomon-split/patches/pr-62/`. Continues as a-gnomon T-2026-12-08-002.
- Both branches are kept on origin; each patch folder holds a HEAD_SHA file.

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

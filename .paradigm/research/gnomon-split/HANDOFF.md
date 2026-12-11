# Gnomon split: where things stand (checkpoint 2026-12-11)

Read this first when resuming. The plan is `arky-cut-plan-v2.md` (steps 0-12); findings and step records are in `precheck-findings.md`; the history is in lore (tag `gnomon-split`).

## Done

| Step | State |
|---|---|
| 1-5 | Freeze, classification, history import (1,751 commits), force-push, repo public |
| 6 | a-gnomon stands alone. PR #1 merged at `87ad44b8`: **source of truth is a-gnomon** |
| 7 | a-paradigm#180 (PR-A1) merged at `d9c173f1d`: Paradigm builds from the published Gnomon 8.2.5 |
| 8 | Aegis passed the D5 launcher; all findings fixed (TD-2026-12-09-031). Founder accepted the residuals after explanation |
| 9 (prep) | PR #2 merged at `e5451e1d`: versions at 8.2.6, CHANGELOG `[8.2.6]`, lock with the pre-publish placeholder. Founder's Mac checked: toolchain and Developer ID present; release-darwin dry run passes |

## Next: step 9, the founder publishes Gnomon 8.2.6

1. npmjs.com: on `@a-company/gnomon` and `@a-company/gnomon-darwin-arm64`, remove any trusted publisher naming a-paradigm; keep token publishing allowed.
2. `npm login` (this Mac returned 401 on 2026-12-09).
3. From the main checkout:

   ```
   cd ~/Documents/GitHub/a-gnomon && git switch main && git pull --ff-only && npm ci && [ "$(node -p "require('./packages/gnomon/package.json').version")" = "8.2.6" ] && node packages/gnomon/scripts/release-darwin.mjs --notarize && node packages/gnomon/scripts/seal-npm-release.mjs && npm run publish:gnomon
   ```

4. Approve both staged versions on npmjs.com while it waits (15 min); otherwise `npm run publish:gnomon -- --finish` afterwards.

## After the publish (agent)

- Commit the repaired `package-lock.json` (platform entry at 8.2.6 with integrity) through a PR to main.
- Prune old builds (keep current and previous): delete `a-paradigm/packages/gnomon/release/Gnomon-8.2.4-darwin-arm64.zip(.sha256)`.
- Clean-install check: `npm i --prefix <tmp> @a-company/gnomon@8.2.6`, audit 0, launcher present.
- Tell the a-paradigm session (`a-paradigm-a5`) to start step 10 (PR-A2): `gnomon:bump 8.2.6`, the trampoline from `draft-trampoline/` (final, 74 tests), delete the Gnomon paths, and its items (a)-(e). Then step 11 (Paradigm release) and step 12 (unfreeze, records).

## Founder rulings made in this session

- D11 no secret scan. Q1-Q7 per Arky (TD-2026-12-08-366). Work-log and tutorial stay out of the import.
- CI: macOS only, no Windows or Linux CI (tests still maintained), no nightly, no scheduled or cron jobs (TD-2026-12-09-463, TD-2026-12-09-462). Board Chrome and probes run on relevant path changes, the `ci:browser` label, or a manual run.
- Gnomon goes app-only; languages stay (TD-2026-12-09-916). Design study queued (T-2026-12-09-004).
- Test tiers (`../testing-process/arky-test-tiers.md`): R1, R2, R6 = no; R3-R5, R7-R12 open.

## Open tasks (a-gnomon)

- T-2026-12-09-001 (high): G-AWK-09, work-check sandbox fails on stock macOS PATH (`/System/Cryptexes/App/usr/bin` before `/usr/bin`).
- T-2026-12-09-002: symbol integrity cleanup inherited from a-paradigm.
- T-2026-12-09-003: two Dependabot alerts in `gnomon-wrapper/Cargo.lock` (cookie, glib).
- T-2026-12-09-004: app-only design study.
- T-2026-12-08-001/-002: carried a-paradigm PRs #53, #62 (patches in `~/Backups/gnomon-split/patches/`).
- T-2026-12-08-004 (kernel bins, Q1), T-2026-12-08-005 (voice-model mirror, Q5), T-2026-12-08-003 (cleanup cadence).

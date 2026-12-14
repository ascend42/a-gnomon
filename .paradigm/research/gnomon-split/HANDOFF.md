# Gnomon split: finished (checkpoint 2026-12-14)

The split is complete. The plan was `arky-cut-plan-v2.md` (steps 0-12); findings and step records are in `precheck-findings.md`; the history is in lore (tag `gnomon-split`).

## Done

| Step | State |
|---|---|
| 1-5 | Freeze, classification, history import (1,751 commits), force-push, repo public |
| 6 | a-gnomon stands alone. PR #1 merged at `87ad44b8`: **source of truth is a-gnomon** |
| 7 | a-paradigm#180 (PR-A1) merged at `d9c173f1d`: Paradigm builds from the published Gnomon 8.2.5 |
| 8 | Aegis passed the D5 launcher; all findings fixed (TD-2026-12-09-031) |
| 9 | Gnomon 8.2.6 published from a-gnomon on 2026-12-11 (lore L-2026-12-11-ascend-193005-001). PR #2 at `e5451e1d`, lock repair PR #3 at `2126aded`; `publish:gnomon --finish` done; clean install 0 vulnerabilities |
| 10 | a-paradigm#181 (PR-A2): the trampoline (equal to `draft-trampoline/gnomon.js`), Gnomon paths removed |
| 11 | Paradigm 8.2.7 (a-paradigm#182), then 8.2.8 (#185); both pin `@a-company/gnomon` 8.2.6 |
| 12 | a-paradigm#183: step 12 records |

## After the split (a-gnomon)

- T-2026-12-08-004 (kernel bins, Q1): fixed on `fix/gnomon-bins-launcher`. `bin` is `{ gnomon: launcher/launch.js }`; `binProblems` guards it in prepack, the pack round trip and the publish gate. Ships in the next Gnomon release, then `gnomon:bump` in a-paradigm.
- `publish:gnomon` now names every staged package to approve (8.2.6: `@a-company/gnomon` was approved before its platform package).
- Still worded for a Paradigm install: the launcher's reinstall hints ("reinstall paradigm the way you installed it"). They are pinned by the launcher invariant (`GLOBAL_HINT`, Aegis step 8 T2), so changing them is its own reviewed change.

## Founder rulings made during the split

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
- T-2026-12-08-005 (voice-model mirror, Q5), T-2026-12-08-003 (cleanup cadence).
- Gnomon Bridge (not part of the split): `../gnomon-bridge/index.html`, TD-2026-12-14-346, T-2026-12-14-001, T-2026-12-14-002.

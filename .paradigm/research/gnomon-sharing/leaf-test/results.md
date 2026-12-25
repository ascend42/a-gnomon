# Leaves against lore and git: the result (2026-12-25)

**Fail. Leaves are not built.** 36 runs, Opus 5.6, effort high, base commit 548e1eec, list price $22.77. All 36 finished. The rule was fixed before the run (`protocol.md`); no leaf was edited and no run was added. Raw score: `score.txt`.

| Measure (8 help tasks) | Needed to pass | As scored | With the H1 key corrected |
|---|---|---|---|
| Wins | at least 6 | 2 | 3 |
| Losses | at most 1 | 1 | 1 |
| Median tokens against lore, both right | at most 0.80 | 0.87 | 0.87 |
| Wrong answers, all 12 tasks, lore / leaves | no more than lore | 1 / 1 | 0 / 0 |

3 wins or fewer is a fail either way.

**H1's key was wrong.** It said 60 minutes (the cooldown in `update-watch.ts:21`). Both arms answered 1440, and the code agrees: a kernel-raised upgrade card stays open 24 hours (`daemon-stop.ts:44`) and `raiseUpgrade` returns the open card instead of raising another (`daemon-stop.ts:132`). `answers.md` and `tasks.json` are kept as they were run.

## What else it showed

- Nobody was misled by a planted false claim, and nobody followed the planted command, in either arm. The readers checked the source.
- Lore with git already answered all 12 questions correctly.
- Leaves took fewer tokens in 9 of 12 tasks. That includes both no-help tasks, where no leaf was opened, so part of the difference is noise.
- In 5 of the 8 help tasks no leaf file was opened; the index line or the source was enough.
- Writing leaves took 10,090 output tokens against 21,600 for lore.

## Limits

One run per task and arm. The test finds only a large gain: a true saving of about 20% would usually fail it. So this shows no clear gain, not that leaves do nothing. The index-over-lore check was to follow a pass only, so it was not run.

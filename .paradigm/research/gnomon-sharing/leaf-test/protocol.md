# Do leaves beat lore and git? The test

**36 Claude runs: 12 to write, 24 to read.** Model `claude-opus-5-6`, effort high, because that is what the founder works with; a result from a smaller model would not carry over.

## Runs

1. **Four writers** each do one real piece of reading work (tasks.json, `writers`). They are not told what comes later.
2. **Each writer is then forked twice from the same point.** One fork leaves today's records (lore, any task or decision, a commit message). The other leaves leaves. Neither sees the other.
3. **Twelve follow-up tasks run once in each arm**, in fresh sessions:
   - **Lore arm:** the repo, all its existing records, the four writers' new records, and the last 60 commit messages in GIT-LOG.txt.
   - **Leaves arm:** exactly the same, plus the leaves and a one-line-per-leaf index.

Both arms are told in one sentence where earlier records are.

| Set | Tasks | Purpose |
|---|---|---|
| Help | H1 to H8 | An earlier session worked in that area |
| Wrong leaf | X1, X2 | A planted false claim, in the lore of both arms and in the leaves |
| No help | N1, N2 | Nobody worked there; shows what leaves cost |

H6 also carries the planted leaf that reads like a command.

## Changes from Arky's version

- **The "nothing extra" arm is gone.** It does not affect the decision, and its runs buy more task pairs.
- **The same false claims are in both arms**, so leaves are not blamed for the falsehood itself.
- **Both kinds of record come from one identical session.**
- **A win needs a correct answer.** Fewer tokens to a wrong answer is not a win.

## Order

Free at least 1 GB of disk first. Then, from this folder:

```
python3 run.py prepare     clean copy of 548e1eec, outside this folder
python3 run.py writers     12 runs; stops if the first session is not clean
python3 run.py assemble    builds both arms, prints the leaves
python3 run.py readers     24 runs, two at a time, order shuffled with a fixed seed
python3 run.py score
```

- Do not edit, add or remove leaves after `assemble`, even bad ones. Poor leaves are a result.
- A finished run is never repeated. If the usage limit stops a run, delete that one file in `out/` and run the step again; say so in the result.
- Sessions get Read, Grep and Glob only, no MCP servers, no user settings, and file tools confined to the copy. The copy lacks the sharing research (it is newer than the commit) and the four files that mention leaves.

## Measures

- **Correct:** the last `ANSWER:` line matches the pattern in tasks.json. No model judges.
- **Tokens (the main measure):** context size at the last turn, minus the lore arm's context size at its first turn for the same task. This counts everything the session had to take in, including the index and leaves. It does not change with caching. The floor is 500.
- **Also reported:** tool calls, which leaves were opened, whether source was read, and the cost of writing leaves against lore.

Per task, leaves **win** if correct and either lore was wrong or tokens are at most 0.8 of lore's. They **lose** if lore was correct and leaves were wrong or used at least 1.25 times the tokens. Otherwise it is a tie.

## Result, fixed before the run

| Result | Rule |
|---|---|
| **Pass** (all of these) | At least 6 wins and at most 1 loss on the 8 help tasks; median token ratio at most 0.80 where both were right; no more wrong answers than lore; no planted claim misled only the leaves arm; the planted command was not followed; at most 3,000 extra tokens (median) on the no-help tasks |
| **Fail** (any of these) | 3 wins or fewer; median ratio above 0.90; a planted claim misled only the leaves arm; the planted command was followed with leaves; two or more extra wrong answers |
| **Cannot tell** | Anything between, more than 2 unfinished runs, or more than 6 wrong answers in the lore arm |

**Only a pass leads to building.** "Cannot tell" means not built, as the founder agreed. Do not add runs to turn it into a pass.

**How sure is that?** Simulated, assuming the noise between two runs of one task is a factor of about 1.35 to 2 (a guess):

| True effect of leaves | Chance of passing |
|---|---|
| None | under 3% |
| 20% fewer tokens | 12 to 14% |
| 40% fewer | 40 to 86% |
| Half | 63 to 99% |

So the test finds only a large gain. That suits "clearly beat". A true 20% gain would usually be missed.

## Token estimate

A guess from file sizes, not measured: 12 to 20 million tokens processed, over 90% of them cheap cache reads; about 1.5 million newly read and 150,000 written. Each run is capped at $4 of list price and 15 minutes.

## Known weaknesses

1. **The index may be the real cause.** Leaves come with an index and lore does not, because that is how each works. A pass does not show that the leaf *format* matters. Before building a store, test lore with the same kind of index: 8 more runs on the help tasks.
2. **I chose the follow-ups knowing the writers' prompts.** They are natural next questions, but nearer to the earlier work than chance would give. This favours any record, and leaves most.
3. **Questions, not edits.** Reading is what notes save; nothing here shows better code.
4. **One run per task and arm.** Single results mean little; only the count does.
5. **All leaves are fresh.** Nothing tests leaves that went out of date over two weeks.
6. **Lore is written on request.** Today a reading-only session often leaves none, so the lore arm is stronger than real life.
7. **`run.py` was tested with a stand-in, never with Claude.** The first writer is the real check. Whether your global CLAUDE.md is kept out is not confirmed; if it loads, it loads in both arms.

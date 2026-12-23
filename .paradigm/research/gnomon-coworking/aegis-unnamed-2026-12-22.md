# Aegis on unnamed writes, unnamed branches and macOS path aliases (2026-12-22)

Review of the change built from `arky-unnamed-2026-12-22.md`. Written from reading; nothing was run.

# Verdict: APPROVE WITH SMALL ITEMS

I found no way for an ordinary write, in a repo at an ordinary place, to pass a human-enforced lease silently. Fix F1 and F2 on this branch, since both are gaps in the new alias handling. F3 and F4 are small enough to go with them. The rest can be tasks.

This is from reading code only. I ran nothing and changed nothing. "Proven" means it follows from the code; "suspected" means it depends on OS behaviour I could not observe.

Short paths: `room/` and `supervisor/` are under `/Users/ascend/Documents/GitHub/a-gnomon/packages/gnomon/src/kernel/`.

# Findings

**F1. Medium. An inode path into another lane is not denied. Proven.**
- Where: `room/footprint.ts:287`, `room/service.ts:347-353` and `:802-814`.
- Sequence:
  1. The human enforces a lease on `shared/` in the main lane.
  2. A session whose own lane is a worktree writes `/.vol/<dev>/<inode of main>/shared/x`.
  3. `relOf` throws, and the catch asks `#foreignEnforced(hsid)`, which reads only the asker's own lane. It finds nothing, so the gate returns null.
- Result: the write goes on to a card with no lease line. Auto-edits refuses it, so it is not silent. An exact Always rule on that same input would pass it with no card.
- Fix: deny an `isByInode` path outright in `deniedWrite` (see h). Or, for this throw only, ask whether any lane of the room holds a foreign enforced path lease.

**F2. Low to medium. A mixed alias misses a repo that really lives under a prefix. Text logic proven; the effect needs realpath to leave `/.nofollow` in place, as `path-alias.ts` says it does.**
- Where: `room/path-alias.ts:18-22`, `room/footprint.ts:144-148`, `supervisor/permission.ts:224`.
- Input: the root is `/System/Volumes/Data/foo/repo` with no plain twin, so `unaliasedReal` keeps it. The write is `/.nofollow/System/Volumes/Data/foo/repo/shared/x`.
- Result: only the original and the fully stripped `/foo/repo/shared/x` are tried. Neither is under the root, so the lease does not apply.
- Fix: strip one prefix at a time and judge every intermediate form, in both `relUnderRoots` and `writeForms`.

**F3. Low. `unaliased` has no bound on repeated prefixes. The unbounded loop is proven; the size of the stall is suspected.**
- Where: `room/path-alias.ts:20`.
- Input: a write path of `/.nofollow` repeated tens of thousands of times.
- Result: each pass removes one prefix with `replace`. If the engine copies the string each time, the work is quadratic. It is called in `writeForms` before the `tooLongToOpen` cut, and again per form in the footprint. Commit c937d7aa closed this same class of stall.
- Fix: walk an index with a sticky regex and slice once at the end. With F2's fix, also cap the number of intermediate forms and treat going over the cap as a failed check.

**F4. Low. An enforced lease keyed before the upgrade can stop matching. Proven.**
- Where: `room/leases.ts:687-717` (`checkWrite`) and `:751-768` (`checkLand`).
- Input: an old row holds `straße/`. The write now keys to `strasse/x`, and `pathCovers` is a plain string test.
- Result: the lease no longer covers the write, after a restart or on replay. Exposure is small: leases last at most 240 minutes, only names that full folding changes are affected, and the arc is unreleased.
- Fix: compare against `pathKey(l.target.path, platform)` in `checkWrite`, `checkLand`, `competes` and `markCompetes`. Leave stored rows as they are.

**F5. Low. A symlink into `/.resolve/<n>` that crosses a second symlink. Suspected.**
- Where: `supervisor/permission.ts:224-233`.
- Input: `free/l -> /.resolve/1<repo>/alias2`, with `alias2 -> shared`; write `free/l/x`.
- Result: if realpath cannot open `/.resolve`, `realpathFollow` returns text. That text is stripped later but never resolved again, so it is judged as `alias2/x`, not `shared/x`. It matters only if macOS follows such a link.
- Fix: strip each resolver result and resolve again if it changed, with a small bound.

**F6. Medium, older, separate taint task. A write through an alias leaves no taint mark. Proven.**
- Where: `supervisor/supervisor.ts:2940` (`#repoRel`) and `:2637-2684`.
- Input: a tainted session writes `/System/Volumes/Data<repo>/notes.md` and the human approves the card.
- Result: `#repoRel` returns null, so there is no `file.written` row and no file mark. A later session that reads the file is not warned. The new `wrote` call fixes the room count only. Unnameable names and top-level `..name` files have the same gap.
- Fix: run the realpath through `unaliasedReal` before `#repoRel`, and test `..` as a whole first segment.

**F7. Low. Some approved writes are still not counted. Proven for the first case, suspected for the second.**
- Where: `supervisor/supervisor.ts`, about lines 2649-2653.
- If `readFile` for the hash fails (file deleted or unreadable right after the write), it returns without calling `wrote`. An approved `/.vol` write is probably dropped too.
- Fix: call `#roomWrote` in that catch when the realpath resolved, and state the inode exception in G-ROOM-02.

**F8. Low. A refused HEAD keeps the old branch name. Proven.**
- Where: the `refused` path of `laneMoved`.
- Input: `git symbolic-ref HEAD refs/foo/bar`.
- Result: the room still shows the previous branch. An agent that can write HEAD can already fake any plain branch, so this gives it nothing new.
- Fix: optionally show the lane's branch as unknown.

**F9. Hardening. `PREFIX` uses `/i` without `u`** (`room/path-alias.ts:15`), so `/\u017fystem/Volumes/Data/...` is not stripped as text. Native realpath should canonicalise that existing folder. Use `/iu`.

# Answers

**a. Getting past an enforced lease.** Only F1, F2 and F5.
- Repeated and trailing slashes and `..` are settled by `path.resolve`. Repeated and mixed prefixes over an ordinary root are settled by the strip loop.
- A symlink to `/System/Volumes/Data/...` is caught, because every form is stripped again in the footprint.
- `realpathLoose` uses `realpathSync.native` (`manifest/policy.ts:493`), so existing folders should come back in their on-disk spelling.
- A symlink swapped between the check and the write is a race this gate cannot close. It is not new.

**b. Folding.** Yes, on case-sensitive APFS different files merge.
- For leases the error is towards deny. For counts, two files can count as one.
- One rare exception (suspected, very low): with two roots differing only by case, `placeUnder` could choose the wrong lane.

**c. Old keys.** Yes, see F4.

**d. Pathless rate key.** It hides only a second odd-named file in the same lease within 10 minutes, and `n` still rises. Another lease or session gets its own row, and named and pathless rows do not suppress each other. There is no new flood, since the hourly cap is shared.

**e. Realpath after the write.** A swap can misplace or drop only the writer's own write, among its own roots. It can hide an advisory trespass or falsely incriminate the writer. It cannot name another session as the writer and does not touch the enforced deny. `file.written` has the same race. Accept.

**f. False statements and leaks.**
- `unnamed` is a fixed word and cannot be confused with `refs/heads/unnamed`. The false-state case is F8.
- I found no raw path or branch text reaching a row, notice, status field or tool result.
- A hidden or loop-only asker produces no overlap.
- Older and unchanged: a lease holder whose view is not `full` can still be named as `other` in an overlap. Its leases are already visible.

**g. Tests.** They bite: real writes through each spelling, the card, rule and auto-edits routes, replay, and leak checks. Missing:
- `/.vol` with the lease in another lane (F1)
- a mixed alias over a root under a prefix (F2)
- a very long repeated prefix (F3)
- an old-key lease replayed (F4)
- an alias write through the supervisor (the darwin spellings test calls the gate directly)
- a non-ASCII spelling of a root component
- a symlink swap before `wrote`, and `readFile` failing

The letter tests skip on a case-sensitive volume.

**h. `deniedWrite` and aliases.** Medium, older than this branch, not a regression.

- **One correction to the brief.** `.claude/\u017fettings.json` should not get through with the real session policy. `buildSessionPolicy` denies `<root>/.claude` as a `subpath` (`manifest/policy.ts:591`), which covers any name below it. A null there suggests the reproduction used a literal entry; please check. The letter hole is real for denied names that contain the folded letter and do not exist yet, such as `~/.z\u017fhrc`, `~/.\u017f\u017fh/...`, `.git/hook\u017f/...` when `hooks` is absent, and `.mcp.j\u017fon` in a kernel worktree.
- **The alias hole is real for the whole policy**, because the entries are plain paths and `deniedWrite` strips nothing.
- **With no card?** I found one route: an exact Always rule, which matches on the input hash alone (`supervisor/rules.ts:647`). The human must already have pressed Always on that same alias input. File and repo-edits rules need `editPath`, which `autoEditPass` refuses to give. The OS sandbox is a likely backstop, but I did not read its renderer.
- **Block this branch?** No. It can be its own task, but I would do it before the release: the card shows an odd spelling of a file the human was promised is never writable, and the helpers now exist.
- **Smallest safe fix, in `supervisor/permission.ts:266-297`, on darwin:**
  1. Judge every stripped form of the path too: itself, its `realpathLoose` and its `realpathFollow`.
  2. Fold both sides with the full folding `pathKey` uses, not `toLowerCase`, including inside `isSteering` and the `.git` and worktree tests.
  3. Deny an `isByInode` path outright, as `UnresolvablePath` is. This also closes F1.
- **Tests for it:** each alias, `/.vol`, and the absent letter names against the real policy, plus an ordinary sibling that still passes.

# Not checked

- Anything that needs running, including the tests.
- How macOS treats `/.nofollow` and `/.resolve` in realpath and as symlink targets (F2, F5).
- The macOS sandbox profile renderer, so whether the OS stops an alias write is unconfirmed.
- Whether real Claude expands or trims a path after it asks.
- `local-session.ts` beyond its `wrote` call and `#fileRefOf`. The latter refuses a path not lexically under a root, so a local session's alias write is not counted by that call.
- `room/lines.ts`, contracts `room.ts`, `render.ts` and the spec beyond the diff; `room-panel.ts` beyond the diff and its notices section.
- The embedded GUI bundle and the id pins.
- Windows and Linux behaviour.

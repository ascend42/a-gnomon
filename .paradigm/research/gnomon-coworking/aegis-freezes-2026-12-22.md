# Aegis: text that can freeze the kernel (T-2026-12-23-006, T-2026-12-23-013), 2026-12-22

R1 (`redactOutput`), R2 (the shared secret table) and L1 (tainted rows always count as after): approved, no blockers. The
rest of this list is fixed before the gate. The bar: an agent can reach it, and the text is unbounded or large enough for
many seconds (a stdout line may be 4 MB, check output 8 MB). Found by reading; paths under `packages/gnomon/src/kernel/`.

| # | Where | How it is reached | Fix |
|---|---|---|---|
| 1 | `supervisor/shell-readonly.ts:1021-1046` `segRegex` | A file named with 250 `a`s, then `ls a*a*a*a*a*a*a*a*b` | A linear glob matcher (two pointers, back up to the last `*`), same superset rules |
| 2 | `loops/hash.ts:483-520` | `workspaces` in package.json plus a folder name, via `gnomon_check`; repeated `**` multiplies the walk; only matches spend the budget | The same matcher; collapse repeated `**`; every step spends the budget; a `capped` closure must not pass automatically |
| 3 | `loops/hash.ts:457`, `:464`, `:470`, `:478` | Workspace files with no size limit | `[ \t]*` after `^`; trim `:457` and `:478` by hand; never skip a large file |
| 4 | `supervisor/intake.ts:60` | WebSearch query | Per word: `includes('://')` gives `<url>`; cut to 512 UTF-16 units without splitting a pair (today a query of 300 emoji fails the contract and its `session.intake` row is dropped) |
| 5 | `loops/check-parse.ts:43`, `:44` | Check output | `^[ \t]*`, not `[^\S\r\n]*` (that still matches U+2028) |
| 6 | `loops/check-parse.ts:63`, `:66`, `:70` | Many `<testsuite ` with no `>` | Walk with `indexOf`; stop when no closer is left |
| 7 | `supervisor/net-class.ts:90`, `:103` | `curl a.a.a...`, at every Bash request | The first 4,096 characters of an argument; the class stays a hit |
| 8 | `supervisor/net-class.ts:299-309` `tokenScan` | Copies the rest of the tokens at every token | At most 256 tokens from each start |
| 9 | `supervisor/instruction-like.ts:108`, `:189`, `:217` | A to-do or commit subject of any length | Cut to 2,000 code points, with `…`, at the start of `reviewText()` and of `fact()` (`checkpoint.ts:190`) |
| 10 | `git/push-scan.ts:190`, `over()` at `:57` | A crafted tree with a name of megabytes | In `#tree`, a path over 4,096 bytes stops the scan as incomplete |
| 11 | `loops/loop-env.ts:112`, `:103-106` | An env file up to 1 MiB that a trusted loop names | `/\s#.*$/`; look for the closing quote from where the last look stopped |
| 12 | `desk/offer-router.ts:249` | A 64 KB line of a reply | `l.startsWith('```offer') && l.trimEnd() === '```offer'` |

Also: the trims at `supervisor/prefix-policy.ts:99` and `git/verbs.ts:300`, if a caller passes text with no limit; the
size cap of a staged SKILL.md (`supervisor/skill-run.ts:139`, `:208`): with none, they join this list.

Every fix: one hostile test at 1 MB (row 1: a 250-character name and ten stars) under a fixed 2 s, and the same results as
the old code on ordinary text. One 1 MB Bash command goes through the whole permission path. One `redactOutput` run goes
through a real `runWorkCheck`. Aegis reads rows 1, 2 and 7 to 10.

Tasks, not now: voice `speakable.ts` (only a session with voice attached), `gnomon-local/src/repair.ts`, `gnomon-voice`,
`local/probe.ts:131`, `desk/mcp-passthrough.ts:365`, `modhost/mcp-relay-spawn.ts:207`, `loops/events.ts:120`. After this
list a new slow pattern is a task unless it meets the bar.

## Second reading (same day): rows 7 to 9

- **Row 7: the 4,096 cut above was wrong.** It could name the wrong host and turn a hit into a miss. The patterns are linear
  and read the whole argument.
- **Row 8: accepted.** 256 words from each start; `git`, `gh` and package managers are read to the end, up to 64 times, and
  after that count as a hit.
- **Found while building and fixed:** repeated `eval` doubled the work with each word (`net-class.ts:213`); `git fetch --`
  with 200,000 words overflowed the stack, and that request was never answered (failed closed, silently).
- **Row 9: the cut is accepted, with one blocker, B1.** A to-do's `status` was carried whole and unflagged into the clean
  session's seed, and `FRAMING` (`checkpoint.ts:305`) is quadratic. Only `pending`, `in_progress` and `completed` pass;
  `FRAMING` becomes linear.
- Tasks: T-2026-12-23-014 (0.8 s for a card just under 512 K), an exception in `#onPermission`, substitutions nested deeper
  than 6.

## Third reading (same day): rows 1, 2, 3, 10, 11 and B1 accepted, no blockers

- One command may match at most 500,000 names; past that it asks. A capped closure never passes automatically.
- `WORKSPACE_MAX_DEPTH` goes to 64 and the folder limit up (8,192 to be measured, the whole call under 1 s), so that large
  repos do not ask at every check. No trust is asked again: loop trust never reads workspaces, and a check's snapshot lives
  in memory.
- pnpm entries at column 0, a column-0 comment in the list and the one-line form were missed silently: fixed before the
  gate. A folder that cannot be listed, and a brace or bracket pattern that names nothing, make the closure capped.
- Task: T-2026-12-23-018 (a check folder outside the workspaces suspends auto-work again after Resume).

## Fourth reading (same day): the review page and the rewind note

- The checkpoint page shows the seed and the human's messages whole: accepted. `paradigmFamily` and the count by family:
  accepted.
- **B2, before the gate.** The rewind note sent Claude up to 50 entries per list, chosen by the tainted session, while the
  page shows 3 files, 3 commits and 2 commands. Rule: agent text that enters a clean session must be readable by the human
  first. Fix: the note holds only what the page shows, Paradigm writes as counts without ids, and `flagged` counts only
  what is sent.
- That the human sees the note only after the rewind is not a gate matter: it is shown before Claude gets it, with the
  human's next message. T-2026-12-23-017 has the rest.

## Fifth reading (same day): B2 closed; B3 before the gate

- B3: a line break in a file name made a line of its own in the kernel's rewind note, and `; ` made one item look like two.
  Each path, subject and command goes on one line and in quotes (`safe()` in `supervisor/rewind.ts`, after `reviewText`).
  Built as written, it needs no further reading.
- Task T-2026-12-23-020: `sanitize()` lets variation selectors and Hangul fillers through.

## Sixth reading (same day): the closure accepted, no blockers

Depth 64, 6,144 folders, 50,000 looks (8,192 folders went over 1 s with hostile patterns); pnpm at column 0, comments and
the one-line form; what cannot be read asks. The file cache is safe (device, inode, size, mtime and ctime must match). A
first call over 1 s in a repo with very many protected files is acceptable. Tasks: T-2026-12-23-021 (symlinked member
folders, a ceiling on files, YAML aliases, a safer open).

After B3, only the full run and the gate are left: all eight parts and the reach probe, once, on the final commit.

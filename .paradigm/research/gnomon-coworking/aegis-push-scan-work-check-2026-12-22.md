# Aegis: the bar for T-2026-12-22-003 (push scan) and T-2026-12-09-001 (auto-work check), 2026-12-22

Read from the code; the misses in A were reproduced with plain git and the same parser. The founder ruled that both are
fixed before the linked-sessions release.

## A. Push scan: read the new git objects, do not parse a diff

A diff depends on attributes, merge mode, name quoting and line structure. Objects are exactly what is sent.

### Fix now

| # | Way a secret goes unseen | Where |
|---|---|---|
| 1 | a `++ /dev/null` line, a merge commit, `-diff`, a NUL byte | `#scanPush` parses a diff |
| 2 | git fails and the result is "no secrets, complete" | `r.code` unread |
| 3 | `repo.create` pushes the whole history with no scan, possibly to a public repo | `#create` goes to `#doPush` |
| 4 | `repo.create` can push a commit the card did not cover | compares the branch, not the sha; the card shows no sha |
| 5 | `ls-remote -- <remote>` asks the fetch URL, the push goes to `pushurl` | ask `info.url` |
| 6 | `#pushed` is keyed by remote name | add `info.url`; if the remembered sha is gone, fall back to `ls-remote` |
| 7 | commit messages and author fields | `--format=` drops them |
| 8 | file, folder and branch names | never scanned |
| 9 | UTF-16 text | NULs break the patterns |
| 10 | grafts, a stale or planted commit-graph | `GIT_GRAFT_FILE=/dev/null`, `core.commitGraph=false` |
| 11 | incomplete card | still prints the `always:` line; `detail` leaves out `scanIncomplete` |

Closed already, keep with a cheap test: replace refs (set `GIT_NO_REPLACE_OBJECTS=1` in the push env too), tags,
submodules, LFS pointers, partial and shallow clones, over 256 remote heads. A repo config with `diff.*` is refused by
`CONFIG_ALLOW` (`unsafe-config`), so `diff.orderFile` and `diff.noprefix` are not live holes: one test proves the refusal.

Tasks: encoded, compressed or split secrets; pushes outside this verb (a mod server with the credential grant, an
approved Run with network). Docs say "Gnomon's push is scanned", never "every push is scanned".

### Shape

1. `rev-list --objects <sha> --not <not>`, `cat-file --batch-check` for sizes, `cat-file --batch`. Scan commits, trees
   (names), blobs and the branch name.
2. A new ASYNC runner. Not `execTool` (no stdin, UTF-8, 256 KB), not `hardenedGit` (spawnSync).
3. Fail closed. Incomplete on: non-zero exit, signal, timeout, cut list, `missing` object, a count that does not match,
   an object or total over the limit.
4. Scan text as is, and again with NULs removed (UTF-16 LE and BE).
5. Report only what is new to the remote (required). For a file with a hit, read the same path at the boundary commits
   (`rev-list --boundary`); drop a hit only if the exact matched text is in that file there. Never compare by count or
   kind. Base unreadable, or path new or renamed: report. Matched text stays in memory: no card, log or error.
6. Never block the daemon. `generic-secret` and `url-password` can go quadratic. Pieces of about 16 KB with at least 1 KB
   overlap, yield between them, one total deadline (or a worker stopped at the deadline). Deadline means incomplete.
7. Limits, to be measured: 8 MB per object, 64 MB in total, 60 s.

### Card and rules

- A standing rule never passes an incomplete or failed scan. Allow and deny only; no `always:` line.
- `Warning: Gnomon could not check all of this push for secrets (<reason>). Something secret may be in the part it did not read.`
  Reasons: `git failed`, `it took too long`, `it is larger than Gnomon reads`, `N files are too large to read` (up to 12
  named, through `agentText`). Shown with any hits, never instead of them. Over 12 hits: "and N more".
- `scanIncomplete` and its reason are in `detail`, so in the hash.
- `repo.create`: scan all history before the card, same lines, show the sha, refuse if it changed after the card.

### Tests (real git, through the verb)

1. the five commits, each under the right name; 2. each failure: a card, incomplete, no `approval.auto` with a matching
rule, no `always:` line, reason in `detail`; 3. a key added then removed; 4. a key in a message, a file name, UTF-16 LE
and BE, CR-only text, a line over 1 MB; 5. a key across a piece boundary; 6. `pushurl` differs from `url`; 7. the remote
URL changes after a push; 8. a graft and a replace ref; 9. `repo.create` with an old key, private and public, on the card
before `gh` runs; the branch moves after the card: nothing is created; 10. an object over the limit, named; 11. no new
friction with an Always rule: a clean push, an edit to a file whose match is already on the remote, a merge of a `main`
the remote has; 12. that old key replaced by another of the same kind raises a card; 13. several MB of `a.a.a.`: the event
loop answers and the scan ends by its deadline; 14. no matched text in the card, rows or result; 15. `diff.*` config is
refused; 16. falsifier: a scan stubbed to "clean" fails 1, 3, 4, 6, 7 and 9.

## B. Auto-work check: drop PATH folders by the profile's own exec grants; the profile does not change

(Second ruling, after the measurement; it replaces the first.) Cause: the sandbox answers EPERM where Node's own PATH
search expects ENOENT, and only Node's search stops there; npm then exits 255. It happens (A) when a PATH entry goes
through a link the profile cannot read, and (B) when a folder without a grant holds the wanted program.

1. In `darwinWorkCheck` (`sandbox/work-check.ts`), after the grants are computed. One shared list feeds the profile and
   the filter: `WORK_CHECK_SYSTEM_EXEC` plus `toolchainReal` ONLY, never the roots or cargo's target.
2. Each entry by real path, kept only inside that list and outside the roots, the Gnomon home, the private dir, the
   checks' cache and every last-denied path. `darwinWorkCheck` excludes the roots itself; the `auto-work.ts` filter stays.
3. Pass the real path; keep the order, remove duplicates. Drop an entry that is relative, does not resolve, or whose real
   path holds `:`.
4. Nothing left: exactly `/usr/bin:/bin` (an empty PATH can mean the current folder, the repo). Never as an addition; the
   result says so.
5. `/usr/sbin`: measure a program that is NOT there, with it before `/bin`. ENOENT: keep. EPERM: drop. No read grant.
6. Pin the kept folders and re-check them in `runWorkCheck` before the spawn; a swap is refused.
7. The result names the dropped folders. `argv[0]`, `execVia`, the session's PATH and the profile text do not change.

Accepted limit: a kept folder may hold a link to a denied program; the search stops there. That is the deny working.
Loop checks: a task. Their profile grants single pinned files and their PATH resolves the pinned interpreter; it fails
closed (a wrong "failed" at worst).

Tests: 1. Cryptexes first, and G-AWK-09 with the machine's own PATH; 2. condition A first; 3. condition B: its `sh` and
`node` never run, the check passes, the folder is named; 4. a tool in an ungranted folder and again in a granted later
one runs from the later one, else ENOENT; 5. entries into a root, private dir, cache, cargo target or home are dropped
when `runWorkCheck` is called directly; 6. `:`, relative and missing entries; 7. the fallback; 8. Homebrew, nvm-style and
cargo folders in order; 9. a swap between plan and spawn is refused; 10. the `/usr/sbin` measurement; 11. the profile
byte-identical, launchers and `/usr/bin/security` denied; 12. falsifier: without the filter 1 to 3 fail with 255.

## Release

Aegis reads both diffs before the gate. Then all eight parts and the reach probe again on the final commit, and the full
kernel suite with NO known failure: G-AWK-09 is no longer excused.

## After the build (same day)

- **Part B: approved, no blockers.** The left-out folders are named on the first check of a session that ran, and later only
  when a check fails or times out, a folder that is not a Gnomon default was dropped, or the fallback was used. The
  kernel log does not hold the list.
- **Part A: approved, no blockers.** Accepted: 32 MB per object, 4 GB, 1,000,000 objects, 60 s (64 MB in total would make a
  50-commit push of this repo incomplete); a fifth reason, `part of its history is not in this repo`; bytes checked
  against the id; a key in a name shown as `[REDACTED:<kind>]`; private keys compared by 2 KB at each end; 100 hits in
  `detail` plus `secretCount`; `denied` for a denied `repo.create`. Known limit: a session that swaps a tree the remote
  already has between scan and push, and restores it.
- **Two freezes to fix before the gate (T-2026-12-23-006).** R1: the userinfo pattern in `redactOutput`
  (`git/verb-exec.ts`) is quadratic and auto-work output reaches it with no card (measured: 16 KB 148 ms, 32 KB 674 ms,
  64 KB 2143 ms). R2: `generic-secret` and `jwt` in the shared table, reached through `scanSecrets`; the linear matchers
  move beside the table, with the same output as today.
- Aegis reads the tightening diff and the R1/R2 diff together before the gate.

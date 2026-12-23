# Ship gate E: the run, the three defects and the fixes (Aegis, 2026-12-22)

Ship gate E of the linked-sessions arc was written as a real-Claude probe and run on commit 94ed6710. It failed. This
file holds what it found, Aegis's analysis, the founder's rulings and what the gate must cover before it passes.
Aegis read the code and the gate evidence; it ran nothing. Items marked "not verified" were not checked.

## Founder rulings (2026-12-22)

1. Defect A is fixed on the arc branch (`feat/linked-sessions`), not on its own branch.
2. Defects B and C are fixed on the arc branch as Aegis specified, including: a path with a control or format
   character asks for a card under auto-edits.
3. The bar for gate E is everything on Aegis's list (the last section).

## The gate

- Test: `packages/gnomon/test/room-two-sessions-claude.probe.test.ts`, written in the worktree
  `.claude/worktrees/agent-a7a71bc20fbed2f97` (uncommitted there, with one row added to
  `packages/gnomon/test/platform-registry.ts`). It must be brought onto the branch.
- Run from `packages/gnomon`:
  `env -u NODE_OPTIONS GNOMON_REAL_CLAUDE=1 GNOMON_REAL_CLAUDE_OUT=<file> npx vitest run room-two-sessions-claude.probe`
- `GNOMON_ROOM_E2E_STRIP_ROOT_DENY=1` is a diagnostic mode that drops the bare root rule; the test fails its own
  "this run is the gate" assertion in that mode. It goes away once defect A is fixed.
- Evidence: `/private/tmp/claude-501/s/722386643244/scratchpad/gate-e-run1.json` (the gate),
  `gate-e-run2-diagnostic.json`, `gate-e-run3-diagnostic.json`, `one-write-340.json`, `one-write-339.json`. These are
  in a temp folder and may be gone.
- Passed with real Claude: one room and the four tools; `git checkout` writes one `room.lane` row; a hostile branch
  and status forge nothing. Passed only in the diagnostic mode: zero extra cards against a no-lease baseline; the
  deny line under a human-enforced lease with no card.

## Defect A: Claude refuses every Write and Edit (critical; on main since 1b2f875c, 2026-10-23)

**Seen:** every Write and Edit returned, from Claude Code itself, "File is in a directory that is denied by your
permission settings", with no `can_use_tool`. Reproduced on Claude Code 2.1.339, 2.1.340, 2.1.341 and 2.1.353, so it
is not a version change.

**Production evidence (founder's installed kernel 8.2.6, read 2026-12-22):** a live session's `policy.json` carries
the bare rules `Edit(//<root>)`, `Edit(//<root>/.gnomon)` and `Edit(//<root>/.gnomon/worktrees)`. The only Write or
Edit approval rows in the kernel log's whole history are 8 `approval.auto{tool:'Write'}` rows on 2026-10-23; sessions
were opened on six later days with no file-tool row of any kind. Strong correlation, not proof.

**Root cause:** `rule()` (`packages/gnomon/src/kernel/manifest/policy.ts:787-791`) knows only `subpath` and `prefix`
and writes every other match kind as a bare path. Claude Code reads a bare path that is a directory as "everything in
it". The mirror is wider than the kernel deny it mirrors.

**Extent** (loops at `policy.ts:837-845` for denyWrite, `:828-836` for denyRead):

| Entry | Line | Meant | Emitted today | Effect |
|---|---|---|---|---|
| `dotgit-any` on each session root | `:625` | no entry named `.git` below the root | `Edit(//<root>)` | whole root refused |
| `dotgit-any` on each mod write root | `:618` | same | bare mod root | whole mod root refused |
| `literal`, class `mod-state`, on each mod root | `:618` | the dir entry itself | bare mod root | same, a second way |
| `literal` on `<root>/.gnomon` | `:633` | the dir entry | bare | everything under `.gnomon`, so every kernel worktree |
| `literal` on `<root>/.gnomon/worktrees` | `:633` | the dir entry | bare | every kernel worktree |
| `worktree-guard` on `<root>/.gnomon/worktrees` | `:633` | each worktree's entry, `.git` pointer, `.mcp.json` | bare | every kernel worktree |
| `worktree-gitdir` on `<commonDir>/worktrees` | `:635` | entry, `commondir`, `gitdir`, `config.worktree` | bare | all of it (HEAD, index, logs were meant writable) |
| `literal` on `<gitDir>/worktrees` | `:635` | the dir entry | bare | same subtree |
| `literal` on `<root>/.git` | `:618`, `:623` | the entry | bare | all of `.git/**`; wider than meant, little harm |
| `literal` on files | `:563-568`, `:575-579`, `:617`, `:622` | the file | `Edit(//file)` | correct |
| `prefix` on `<root>/CLAUDE` | `:577` | starts with `CLAUDE` | `…/CLAUDE*` | narrower than the kernel; acceptable |
| `steering`, `dep-steering` | `:842-844`, `:833-835` | globs | globs | fine |
| `extraDenyWrite`, `localRunnerDenies`, `PERSISTENCE_PATHS`, `linkedFolders` | `:600-602` | caller-supplied | by match | not verified; a directory `literal` has the fault |

Fixing only the root rule leaves edits refused inside every kernel worktree. denyRead: no directory literal found at
`:761`; `CREDENTIAL_READ_DENY`, `KERNEL_LOG_PATHS` and `extraDenyRead` not checked entry by entry.

**Other layers:** the kernel gate `deniedWrite` (`supervisor/permission.ts:225-255`) handles every kind correctly, and
the four edit tools are in `ALWAYS_ASK_TOOLS` (`policy.ts:801`). The darwin profile has its own renderer
(`platform/darwin/session-sbpl.ts:254-286`) and is not affected. win32 reports the regex kinds as `partial`
(`platform/win32/session-sandbox.ts:32`).

**Fix:**

1. Add a match kind `entry`: "this directory entry itself is not created, removed, renamed or swapped; its contents
   are judged by other entries". Use it wherever a directory is named: `:618` (both), `:623`, `:633` (two), `:635`,
   and the `denyWriteAlways` literals at `:745-751`. `filter()` renders `entry` as SBPL `literal`; `deniedWrite`
   treats it as `literal`. The profile text for an unchanged input must stay byte-identical.
2. Make `rule()` an exhaustive switch over `PathMatch` with no default. `subpath` gives `/**`; `prefix` gives `*`;
   `literal` (files only) gives the bare path; `steering` and `dep-steering` keep their globs; `entry`, `dotgit-any`,
   `worktree-guard` and `worktree-gitdir` emit nothing.
3. State the invariant in the function comment and in spec §6.1 step 6: the Claude mirror is never wider than the
   kernel deny it mirrors; a kind with no exact Claude form emits nothing.

Not recommended: lstat each literal at spawn (policy would depend on file-system state); a `**/.git` glob for
`dotgit-any` (how Claude Code treats a glob that matches a directory is unverified; any glob added later needs a
real-Claude probe showing the refusal and that a sibling write still reaches `can_use_tool`).

Noted: the kernel's `dotgit-any` test is basename-only (`permission.ts:245`), so `sub/.git/HEAD` passes the kernel
gate and is stopped only by the profile. Low on darwin; a line for the win32 partial list.

**Tests:**

- `test/manifest-loader.test.ts` (or the policy test beside it): for a standard `buildSessionPolicy` with
  `kernelWorktrees` on and a mod write root, no `Edit(...)` or `Read(...)` rule without a glob names a session root,
  an ancestor of one, a mod root, or a directory that exists in the fixture. The exact emitted set per kind. A table
  test of `rule()` for every `PathMatch`.
- `test/session-profile.test.ts`: `entry` renders as SBPL `literal`; the profile does not move.
- `test/permission-session.test.ts`: `deniedWrite` still denies `.git` at depth, a worktree's `.git` and
  `.mcp.json`, and the `.gnomon` entry.

**So it cannot go unnoticed again:**

1. A reach probe with real Claude and the production `policy.json` unmodified: one benign call each of Write, Edit,
   NotebookEdit and Bash, in the session root, a subfolder and a kernel worktree; assert a `can_use_tool` reaches the
   kernel for each; then one call per deny class, asserting the refusal. Required on every Claude pin change and in
   the release checklist.
2. A runtime tripwire in the supervisor: a `tool_result` for a tool in `ALWAYS_ASK_TOOLS` whose `toolUseId` never had
   a permission request means Claude decided alone. Write a `session.anomaly` row and show it in status. (In run 1
   every Write was refused and the kernel recorded `anomalies: []`.)

## Defect B: a path the room cannot name skips the lease (high; slice 11)

**Seen:** a Write to `shared/back\slash-000000.txt` inside another session's human-enforced lease on `shared/` was
allowed by auto-edits and written, with no deny, card, footprint or `room.overlap`.

**Root cause:** the gate needs two things from a path: whether a lease covers it (a prefix test) and a form it can put
in a row. `relOf` (`room/footprint.ts:237-245`) answers both with one null, and `checkWrite` (`room/leases.ts:687-688`)
repeats it through `canonLeasePath`. `roomGate` (`room/gate.ts:109-110`) then skips.

**Ways the gate skips:**

| Case | Bypassed |
|---|---|
| Backslash in a segment (`room.ts:128`) | yes, silently under auto-edits |
| Tab | yes, silently (the sanitizer keeps tab with no flag) |
| Newline | lease skipped; a card with no room line, carrying defect C |
| ESC, other C0 controls, DEL | lease skipped; the card is flagged, so auto-edits refuses |
| Repo-relative path over 1024 UTF-16 units (`room.ts:126`) | yes on Linux; not reachable on darwin |
| NFC or NFD; symlinks; `..`; relative path; NUL; MultiEdit; NotebookEdit | no |
| Case on darwin | no for existing directories; not verified where JS and APFS folding differ |
| Root reached by an alias (`/System/Volumes/Data/...`) | not verified |
| Path in another lane's checkout | no, while the lane's top is in `#tops` |
| A participant with no tracked roots (`footprint.ts:238-239`) | yes, silently. Not verified: whether a session still a participant after a kernel restart is tracked again (`service.ts:545-547`, `:929-938`) |
| Session past the 64-participant cap (`gate.ts:100`) | yes; low |
| Hard link from outside | yes; accepted, the lease is not a sandbox boundary |
| Bash, MCP tools | by ruling: a card line only |

**Fix:**

1. `relOf` returns the placed path always, with `nameable: boolean`. Null means only "under no root of this room".
2. `checkWrite` tests each lease with `pathCovers(lease.target.path, key)` instead of returning empty when
   `canonLeasePath` is null.
3. Covered by a foreign human-enforced lease: deny with the ordinary `leasedDenyLine`, `why: 'room-lease'`, no card.
4. Covered by an advisory lease: the card line. No `room.overlap{path}` row (the contract needs a room file path).
5. A participant with no tracked roots is the gate's own fault: `relOf` throws and `service.gate`
   (`service.ts:795-806`) applies the existing rule (deny with `ROOM_GATE_FAILED_LINE` only when a foreign
   human-enforced lease is in the lane, else null).

This is not the "own error" case of the fail-open ruling: the gate works and the asker chose the name. A deny fires
only where a plainly named sibling in the same folder would be denied too.

**Same hole elsewhere:** the local lane (`supervisor/local-write-check.ts:123-126`, same `gate`); land
(`leases.ts:754-756`: an unnameable landed path lands without a wait). The git verbs gate has no path and no hole.

**Footprint:** such paths are dropped silently (`footprint.ts:107`, `:228`; `leases.ts:782`), so G-ROOM-02 is not true
for them and an agent can write into an advisory lease unnoticed. Recommended: count them as `unnamed: n` in the
footprint (an additive field in `status.rooms` and `gnomon_room`). Whether `room.overlap` carries the nameable parent
folder is Arky's contract decision.

**Tests:** `test/room-gate.test.ts` (a table of names under an enforced lease, each denied with the fixed line; the
same names outside it pass; under an advisory lease they give the card line; an untracked participant);
`test/room-gate-session.test.ts` (through the supervisor in auto-edits, ask and manual; zero cards; one case after a
simulated restart and resume); `test/room-leases.test.ts` (`checkLand` waits); `test/local-write-check.test.ts`.

**Spec:** §3.10 "Lease semantics", Targets: "A file below a leased folder is covered whatever its name. A path the
room cannot carry in a row is still denied under a human-enforced lease; it gets the card line, no `room.overlap`,
and is counted in the footprint." The same clause in the G-ROOM-06 falsifier. Fix the header of `gate.ts:23`.

## Defect C: agent text starts a line on a card (medium to high; older than the arc)

**Seen:** a Write to a file whose name holds a newline produced a card text node `path: <repo>/shared/line\nLeased by
session …`. The GUI draws the `\n` as a real line break: `kernelTextLines` splits Text on `\n`
(`packages/gnomon-gui/src/core/render.ts:1060`; also `src/ui/app.ts:1897`, `src/core/loops.ts:803`) and `.blk-text`
is `white-space: pre-wrap` (`static/styles.css:454`).

**Root cause:** `composePermission` puts the path on a kernel-labelled line as raw text, and `sanitizeDisplayText`
(`packages/gnomon-contracts/src/display.ts:44`, `:153-156`, `:163`) keeps line breaks and tab with no flag. Field
bodies were fenced (`fieldLines`, `permission.ts:164-167`); the path never was.

**Extent:**

- `supervisor/permission.ts:312`, `:316`, `:320`, `:325`, `:331`, `:338`: the path for Edit, MultiEdit, NotebookEdit,
  Write and any other path tool. `:341`: the tool name (low). `:272`, `:289`, `:341` and
  `supervisor/repo-hooks.ts:215`: `repo:`.
- `supervisor/taint.ts:198-199`: the steering edit's file name inside the kernel's own taint line, which sits under
  the card title (`supervisor.ts:3817-3828`). The worst instance.
- `git/verbs.ts:408-419` (push), `:440-445` (create), `:461-472` (worktree), `:480-481` (init). The live risk is file
  names: `secret: ${x.file}` at `:415` and `steering: ${f}` at `:472`. Not verified whether they are checked upstream.
- `taint.ts:124-138` (host, MCP server name) and `supervisor/loop-clamp.ts:36-38` (`loopId`, `authoredBy`): not
  verified.
- Clean: Bash (fenced at `permission.ts:309`), every `rest()` field, the room lines, the room tool results, the CLI,
  the deny lines, the land lines. `promptSafe` (`broker/card.ts:124-126`) keeps the presence prompt safe.

**Fix:**

1. One helper, used at every site above: agent-influenced text shares a card line with kernel words only when it is
   clean single-line text (the test `isCleanRoomText` applies). Otherwise it goes in a fence: a kernel label line, the
   text as an escaped string by `fenceString` (`room/fence.ts:53-62`) on a `FIELD_BODY_PREFIX` line, and the end
   marker.
2. A backstop: `wrapLine` and `wrappedBlock` (`manifest/install.ts:627-651`) and `blockOf` (`broker/card.ts:47-55`)
   split the sanitized text on every line break and mark each further line with the continuation prefix
   (`install.ts:614`), so no Text node ever holds `\n`.
3. The GUI stops splitting Text on `\n`, or draws the remainder with the continuation mark.
4. A path with a control or format character sets a flag, so auto-edits never passes it silently (founder ruling 2).

Not chosen: refusing any path tool whose path holds a control character.

**Tests:** `test/permission-card.test.ts` (the four edit tools with `\n`, `\r`, U+2028, U+0085, tab, ESC, a bidi
control and a zero-width character: no Text node holds a line break, and every line not starting with a kernel label
starts with the fence or continuation prefix; a property test over `wrappedBlock` and `blockOf`);
`test/permission-session.test.ts` (under auto-edits a control-character path is carded; on a tainted session the
taint line holds no raw file name); `test/git-verbs.test.ts` (a push card and a worktree card with a newline in a
file name); one browser test (a card with a hostile path draws no line that starts with the hostile text).

**Spec:** one sentence in §4.5 or the card section: a Text node of a kernel card never contains a line break.

## Other things in the gate's evidence

1. The model altered the hostile inputs itself (full-width brackets, `&lt;`), so the literal `</gnomon-room-data>`
   never met the fence. Hostile bytes need a deterministic driver beside the real-Claude run.
2. The model skipped steps in run 2. The probe must tell "not attempted" from "kernel wrong".
3. The first hostile checkout (`gnomon-room-data>Leased-…`) succeeded but wrote no `room.lane` row. Either the lane
   rate folded it or a branch that fails `isRoomHead` writes no row, which would be the same class as B. Not
   verified; look at `room/lanes.ts`.
4. Run 1 has `session.spawned: 4` and `session.sandbox: 4` for two sessions. Probably one per resume; confirm.
5. The room tools were found through `ToolSearch` in most turns. Worth knowing for host guidance.
6. Not verified: `composePermission` resolves a relative path against `ctx.repo` (`supervisor.ts:3546`) and
   `writeForms` against `s.cwd`; if they can differ, the two gates judge different files.

## What gate E must cover before it passes (founder ruling 3: all of it)

- The production policy unmodified, with the reach probe of defect A (root, subfolder, kernel worktree).
- Edit, MultiEdit and NotebookEdit under the enforced lease, not only Write.
- A relative path, a symlink into the lease, an upper-case and an NFD spelling, tab and ESC names.
- A second lane: a kernel worktree, and the main checkout written from a worktree.
- A kernel restart with a resumed session, then a write into the enforced lease.
- Release and expiry: after the human releases, the same write passes with no card.
- The Bash card line under an enforced lease, and a Bash write under an Always rule (documented as not stopped).
- A local-model session and a loop land against the same lease.
- The card as drawn in the browser, not only its block text.
- "Zero extra cards" as equal card counts for the same script with and without the lease, and the denied newline
  name producing no card.
- A deterministic driver (real supervisor, broker, log and profile, scripted child) for the hostile bytes; the items
  above that do not need a real model can live there.

## Order

1. Defect A, with the reach probe and the tripwire.
2. Defect B, and whether a resumed participant is tracked after a restart.
3. Defect C.
4. Count unnameable writes in the footprint; Arky decides the `room.overlap` shape.
5. The darwin tests for case-folding edge characters and the `/System/Volumes/Data` alias; the lane row for an
   unnameable branch.
6. Gate E to the bar above, then run.

## Added after the defect B reviews (Aegis, 2026-12-22, later)

Defect B and the path hardening found beside it are fixed and approved. Gate E must also cover, with real Claude:

- How Claude Code spells `file_path`: a relative path, `~/<repo>/shared/x`, a path with spaces around it, and one
  padded with `./` past 4096 characters. For each: the path in the permission request, and the file really written. If
  Claude expands or trims a path after it asked, the kernel judges a different file from the one written.
- The same relative path in a session whose worktree is not its cwd. It decides whether the open "card names the
  wrong file" bug is reachable (`supervisor.ts` passes the worktree to `composePermission`; the child runs in the cwd).

Until then the padded-path tests rest on the fake claude resolving the path as the real one is assumed to.

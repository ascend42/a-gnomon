[Luna (Design Director)] Session options panel (T-2026-11-29-005), for 8.2.3. Recommendation: **Option A, a session sheet that hangs from its row.** I read only from `origin/feat/gnomon-8.2.3-fixes`, through a detached worktree I have since removed. Nothing was written in the repo.

## Mock and screenshots
All drawn with the real `styles.css`, copied from the branch.
- Folder: `/private/tmp/claude-501/-Users-ascend-Documents-GitHub-a-paradigm/b939ec34-6e15-4898-bd0d-7d90659b14bc/scratchpad/session-panel/`
- Draft CSS (existing tokens only): `.../session-panel/panel.css`
- Page generator: `.../session-panel/build.mjs`, which writes the pages with `.html` names matching the shots. Re-shoot with `.../session-panel/shoot.sh`.
- Screenshots in `.../session-panel/shots/`:
  - Option A, live session, day and night at 1280 and 1024: `a-1280-day.png`, `a-1280-night.png`, `a-1024-day.png`, `a-1024-night.png`
  - The row with only the ⋯ key: `a-rowhover-1280-day.png`, `a-rowhover-1280-night.png`
  - Every row and panel state, day and night: `states-day.png`, `states-night.png`
  - The alternatives: `b-1280-day.png`, `b-1280-night.png`, `c-1280-day.png`, `c-1280-night.png`

## The options
- **A, session sheet hung from its row (recommended).**
  - A 344px sheet whose left edge sits 10px right of the rail, level with its row and kept inside the desk.
  - Focus behaves as in a modal (`role=dialog aria-modal=true`, Tab stays inside, Esc closes). There is no scrim, so the stack, the header and toasts stay in view.
  - A 2px ink "tab" on the sheet's left edge is exactly as tall as the row, and a hairline ties it to the row. This is the one new crafted device.
  - It fits the 424px centre at 1024 and covers only the centre, so it obeys `zones.centre.never`.
- **B, a centred sheet in the overlays zone.** This is the founder's "full modal" taken literally: 600px, two columns, scrim.
  - It loses sight of the row it is about.
  - The scrim hides the stack and every toast, which is heavy for the most common job: tidying the rail.
- **C, a leaf over the centre column**, like the Loops and board leaves: full height, Esc folds it.
  - It has the most room, but it covers the chat. That is far too much for "remove this one".
  - It is the right home later if the panel grows (a turn list, files touched, cost). A can gain an "Open as leaf" key then.

**Why A.** It is a modal (contained focus, Esc, focus returned) holding all the options and all the context the founder asked for. It also keeps its row in sight, so "which session am I acting on" is never in doubt. It costs one press to open and one to act, and nothing else on the desk goes dark.

## The row
- The wide "Stop and remove" / "Remove" key (`.srow-rm`) is replaced by **one 28×28 quiet glyph key, `⋯`**.
  - It sits at the row's right end over the state-note column, so it never covers the title.
  - It is the same glyph as the chat head's `⋯` More key.
  - It shows on hover, on focus-within, and while its sheet is open (`aria-expanded=true`, row filled with `--fold`).
  - `aria-label="Session options"`, `aria-haspopup="dialog"`, `title="Session options (right-click or ⇧F10)"`.
- **Keyboard:**
  - Delete on an ENDED row still removes it at once, with no sheet.
  - Delete on a LIVE row opens the sheet with focus on "Stop and remove". A second Delete or Enter stops it. This keeps Mika's B1 rule (a live session never stops on one key from the row).
  - Shift+F10, the ContextMenu key and right-click open the sheet with focus on the first action.
  - F2 renames as today.
  - Tab from the row reaches ⋯.
- **Kept as they are:** the "Removed · Undo" line, "Stopped and removed · Show again", the ▸ Removed list with Restore, the 8 s undo, the hold on hover and focus, and the single-press rule.

## The sheet: anatomy
- **Head.** The title wraps to two lines, with the full title in `title=`. Under it: `■ <project> · <mark> <state>`, then a quiet `close` key.
- **Readout.** This reuses the CLI "instrument readout" voice: aligned lower-case labels in a 64px gutter, values in `--ink2`, groups set apart by 8px of space, with no boxes, chips or uppercase labels. The groups are:
  - where: folder, worktree, branch
  - how it runs: model · backend, endpoint, tools, run mode
  - when and how much: started, last, turns, tokens
  - id, followed by a quiet `copy` key
- **Actions.** These are the existing menu rows (`.mode-item`: name, note, kbd), under one `--rule`. The danger group sits last, under `.menu-rule`.
  - Colour still means one thing, so Stop is ink, not vermilion. Its danger is shown by position and words.

## Actions by state
- **Live Claude session:**
  - Open chat
  - Open board
  - Rename (F2)
  - ── rule ──
  - Stop
  - Stop and remove (Delete)
- **Live local session:** "Tools and memory…" replaces Open board.
- **Starting:** Open chat, Rename, then Stop and Stop and remove.
- **Ended or failed:** Open chat, Open board, Rename, then Remove (Delete).
- **Removed:** Restore first (it is not a danger action), then Open chat and Rename.
- **Resume:** not drawn. The kernel has no human resume verb (`supervisor.ts` resumes only after an upgrade), so the slot appears only once `status.verbs` offers one.

## Confirm and undo
There are no confirmation dialogs.
- **Remove / Stop and remove:** the sheet closes, the row collapses to the existing undo line, and focus goes to its Undo key.
- **Stop:** this is the one action that cannot be undone. It is one press of a key that says its name, inside a sheet you deliberately opened.
  - The sheet stays open, and the row reads "Stopping…" (`aria-busy`).
  - Once the session ends, Remove takes the same slot and keeps focus.
  - Stop and remove stays pressable while it is stopping, and switches to the stop-then-hide follow-through.

## Focus
- Open from ⋯: focus goes to the first action.
- Open from Delete: focus goes to Stop and remove or Remove.
- Esc, close, or a press outside: the sheet closes and focus returns to whatever opened it (the ⋯ key or the row).
- A rail repaint keeps the sheet and its focus (the menu survives-repaint rule).
- Scrolling the rail re-measures the tab, which hides when its row is out of view. The tab is kept inside the sheet's own height.

## Exact strings
- **Row key:** `⋯` · aria `Session options` · title `Session options (right-click or ⇧F10)`
- **Head:**
  - `close` (title `Close (Esc)`)
  - `■ <project> · ● idle` (and `● streaming`)
  - `◐ starting` (the store's `open` with no turn yet)
  - `○ ended`
  - `✕ failed` (in `--fail`)
  - `◆ orphaned · removed` (in `--warn-ink`)
  - `· removed` is appended for a removed session
- **Orphan sentence** (`--warn-ink`): `May still be running. Gnomon lost track of it in a restart and could not stop it.`
- **Readout labels:** `folder` `worktree` `branch` `model` `endpoint` `tools` `run mode` `started` `last` `turns` `tokens` `id`
- **Readout values:**
  - `opus · claude`, `qwen2.5-coder:14b · local model`, `tier 2`
  - `14:02 · 1h 12m ago`; when ended, `09:40 · ran 38m`
  - `15:11 · 3m ago`
  - `184,210 · in 160,950 + out 23,260`
  - `hsid:v1:01JDX4T9…A79FC0`: the first 8 and last 6 characters of the ULID, with the full id in `title=`, and the full id is what gets copied
  - `run mode` shows only while live; `worktree` and `branch` show only when known
- **Copy:**
  - `copy` → `copied` for 2 s
  - spoken: `Copied the session id`
  - with no clipboard: `Selected the session id: press ⌘C to copy it`
- **Actions (name / note / kbd):**
  - `Open chat` / `show it in the centre`
  - `Open board` / `this session’s last dimension, or a new one`
  - `Tools and memory…` / `this local session’s tools, servers, pins and memory`
  - `Rename` / `give it a name of your own` / `F2`
  - `Stop` / `ends the run · the chat stays, under Past`; while starting, `ends it before its first turn`
  - `Stopping…` / `waiting for the session to end`
  - `Stop and remove` / `ends the run, then takes it out of the sidebar · Undo for 8 s` / `Delete`
  - `Remove` / `takes it out of the sidebar · cards stay · Undo for 8 s` / `Delete`
  - `Restore` / `puts it back in the sidebar`
- **Retired:** the row-key words `Stop and remove` / `Remove` and their `removeLabel` aria and title strings, which move into the sheet. Also `STOPPING_WORD` on the row.

## Data: what exists, and what needs the kernel
- **Already in the GUI store:** repo (project), cwd (folder), backend, state, openedAt (started), hsid, owner, loop, endpoint, tier (local), orphanMaybeRunning, hidden.
- **The model** comes from `sessionModelOf(transcript)`.
- **Run mode while live** comes from `status.runModes.sessions[]`.
- **GUI-only work, no kernel change:**
  - store `worktree` from `session.open.worktree`, which the kernel already logs and the store drops today;
  - `lastAt`, the `at` of the session's last row;
  - `turns`, counted from the session's own `turn.result` rows (where its view is full).
- **Needs new kernel fields:**
  - **K1 branch.** Nothing records it. Proposal: `session.open{branch}`, taken at spawn (`gitHash` is computed there already). The line is omitted until then.
  - **K2 token total.** Do not sum per-turn rows in the page, because double-counting is a real risk. Proposal: `status.sessions[].usage{tokens,input,output}`, backed by the fuse or permit. The line is omitted until then.
  - **K3 resume.** A human `session.open{resume:hsid}` verb, offered through `status.verbs`. Out of 8.2.3.

## Proposed design-record amendment (`components.session-row.amended_by`, plus a new `components.session-options`)
```
session-row amended_by += { date: 2026-11-29, decided_by: none, status: proposed, by: "T-2026-11-29-005, founder 8.2.2: 'it should just show an info / more icon as we may want to show a full modal of options and contextual info when invoked'", what: "removable/stop-and-remove keys leave the row. The row's one key is a 28px quiet glyph key '⋯' (aria 'Session options', aria-haspopup dialog, aria-expanded) at the row's right end over the state-note column, shown on the wrap's hover, focus-within or while its sheet is open (row --fold); it never covers the title. Delete on an ended row removes at once (unchanged); on a live row it opens session-options with focus on 'Stop and remove' (B1 kept). Shift+F10, the ContextMenu key and right-click open it. removed-undo, removed, Restore, B2-B7 unchanged." }

session-options:
  role: "Everything about one session and every verb on it, hung from its rail row. A modal for focus, no scrim."
  placement: "left = rail right edge + 10; top = row top − 12, clamped 8px inside the desk; width 344; max-height desk − 16, body scrolls. Over the centre column only (zones.centre.never holds)."
  device: "the tab: a 2px --key-edge bar on the sheet's left edge exactly the row's height, tied to the row by a 1px hairline; clamped inside the sheet; hidden when the row scrolls out of view"
  anatomy: [head (title 17 day / 13.5 caps night, 2-line clamp; '■ project · mark state'; quiet close), readout (dl, 64px lower-case label gutter 10.5 --sec, values 11.5 --ink2 tabular, groups by 8px space, never boxes), actions (.mode-item rows name/note/kbd; danger pair last under .menu-rule; ink, never vermilion)]
  states: [live, starting, stopping, ended, failed, removed, orphan-maybe-running, local, copied]
  keyboard: "open from ⋯: first action; from Delete: the remove verb. Tab stays inside (shared trapTab); Esc, close or a press outside closes; focus returns to its opener. A rail repaint keeps it open (menu survives-repaint)."
  undo: "no confirm dialogs. Remove and Stop and remove close the sheet into the row's undo line, focus on Undo. Stop keeps the sheet open: 'Stopping…' aria-busy, then Remove takes its slot and focus."
  never: ["a field the kernel did not give (branch and tokens are left out until K1/K2)", "Resume before status.verbs offers it", "vermilion on a verb", "a scrim"]
  source: "packages/gnomon-gui/src/ui/app.ts railRowEl + new ui/session-options.ts; src/core/hide.ts; static/styles.css #gui-session-options"
```
DESIGN.md also needs one paragraph under "The zones › Sessions". I will write it once Mika vets this.

## For Mika to check
1. Render A at 1024 × 768 and 1280 × 800, day and night, with real rail rows. Rows near the bottom should push the sheet up while the tab stays on its row. Check that the sheet never covers the composer's send key.
2. The night ⋯ key: brackets or none, matching the chat head's ⋯. Check its 28px target.
3. B1 stays satisfied. A live row never stops from one key on the row, and Delete opening the sheet with "Stop and remove" focused reads well in VoiceOver.
4. `aria-modal` without a scrim. Focus is contained while the rest stays visible; confirm a press outside closes it without acting on what was pressed. Return focus when the opener was a row the repaint rebuilt.
5. Contrast of `--sec` on `--sheet` for labels and notes (6.5:1 by day, from the record). The night warn sentence.
6. Stop's single press, with no confirm, for the one verb that cannot be undone. Is position, words and a deliberately opened sheet enough? My answer is yes, given the founder's dislike of friction.
7. That the readout doesn't count as the "uppercase micro-label" tell. It is lower case and in a gutter: the CLI's instrument voice.
8. The `starting` mapping: the store's `open` with no turn yet shows as "starting". Should the rail note say the same?
9. The tab device: crafted enough, and never mistaken for the active-row marker.

A disagreement on any of these goes to the founder as an annotated choice.
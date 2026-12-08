## Verdict: approved-with-fixes. Go with A.

The sheet hung from its row is the right shape for a per-row action. B adds a scrim and a 600px sheet for a dozen lines of readout. C hides the composer and leaves the centre mostly empty.

The verdict covers whether A holds up against the design record and the heuristics, at 1024×768 and 1280×800, day and night. It does not show that people find `⋯` or understand Stop compared with Stop and remove. The cheapest check is a 5-minute hallway test: "stop the billing session but keep its chat", once with the mouse and once with the keyboard.

`atelier check` on `panel.css` gives 0 fail, 0 warn. I copied the file into a temporary detached worktree of `origin/feat/gnomon-8.2.3-fixes` to run it, then removed the worktree. VoiceOver was not run; everything I say about it comes from reading the markup.

## Rendered
- Luna's shots in `/private/tmp/claude-501/-Users-ascend-Documents-GitHub-a-paradigm/b939ec34-6e15-4898-bd0d-7d90659b14bc/scratchpad/session-panel/shots/`.
- My bottom-row probe: a rail of 18 rows, with the sheet opened from row 11 and from row 18.
  - Generator: `/private/tmp/claude-501/-Users-ascend-Documents-GitHub-a-paradigm/b939ec34-6e15-4898-bd0d-7d90659b14bc/scratchpad/mika-panel/build.mjs`
  - Shots: `/private/tmp/claude-501/-Users-ascend-Documents-GitHub-a-paradigm/b939ec34-6e15-4898-bd0d-7d90659b14bc/scratchpad/mika-panel/shots/m-x{6,13}-{1024,1280}-{day,night}.png`
  - Close crops of the tab: `.../mika-panel/shots/tab-{day,night}.png`

## Fixes, worst for the user first

**1. Q1 fails: at 1024 the sheet covers the send key.**
- Measured: sheet 270–614 by 211–760, send key 600–650 by 715–743. Any row lower than about y 255 pushes the sheet over it.
- At 1280 the send key stays clear, but the sheet still covers the composer field.
- Fix, before → after:
  - Before: the sheet's bottom is clamped to the bottom of the desk.
  - After: the sheet's bottom is clamped to the composer's top minus 8px, and `.sopt-body` scrolls.
  - This follows the board precedent: the composer is never under a leaf.
- If the row itself sits below that line, scroll the rail list first so the row is within reach. Give the list a temporary bottom padding while the sheet is open so it can always scroll that far.
- Also cap the width at `min(344px, centre.right − sheet.left − 10px)`, so the sheet never covers stack cards (principle 6). Decide at 1024 leaves the centre about 300px wide; I did not render that.

**2. The words for Stop and remove promise the wrong undo.**
- The shipped line after a stop-and-remove reads "Stopped and removed · Show again" (rule B3). The run itself is not undone.
- Before: "ends the run, then takes it out of the sidebar · Undo for 8 s"
- After: "ends the run, then takes it out of the sidebar · you can show it again"
- Apply this to both the live variant and the starting variant.

**3. Q4: a press outside the sheet must close it and do nothing else.**
- With no scrim, an Allow key in the stack sits unguarded beside a sheet that claims to be modal.
- Fix:
  - A pointerdown listener in the capture phase on `document`, for anything outside `.sopt`, closes the sheet.
  - It calls `preventDefault` and `stopPropagation` on that pointerdown, and suppresses the click that follows. This matches how a macOS menu dismisses.
  - A press on the same `⋯` closes the sheet. A press on another row's `⋯` closes this one only; it takes a second press to open the other.
  - Ignore a click with `detail > 1` on `⋯`.

**4. Q4: return focus by session id, never by the element.**
- `paintSessions` clears and rebuilds the rail, so a stored element is dead after a repaint.
- Fix:
  - Store the session's hsid.
  - On close, look up `.srow-opt[data-opt="<hsid>"]` again. If that row is gone, use the B4 fallback: the next row, else the one before.
  - Paint `.opts-open` and `aria-expanded` from that state.
  - Re-place the sheet and tab after every paint and on every rail scroll.
- If the row leaves the visible rail (it ended into a collapsed Past), keep the sheet open, hide the tab, and update its readout and actions live.
- If the focused action disappears (Stop and remove becomes Remove when the session ends), move focus to the action that replaces it.

**5. Q3, VoiceOver: the rule that a live row never stops from one key on the row still holds.**
- Delete opens the sheet, and a second Delete or Enter acts. This is still two presses, and `isRemoveKey` already drops a held, repeating key.
- What it sounds like today: each action's button text is the name, the kbd and the note run together. VoiceOver would say roughly "Stop and remove Delete ends the run, then … button".
- Fix:
  - `aria-label` = the action's name only.
  - The note goes in `aria-describedby`.
  - The `<kbd>` gets `aria-hidden` plus `aria-keyshortcuts="Delete"`.
  - The dialog gets `aria-describedby` pointing at `.sopt-state`, so it reads "a-paradigm · 9FC0, idle, dialog".
- Delete inside the sheet only moves focus to the remove action. It never acts from another item.
- I would call this technically conformant pending a real VoiceOver run, not accessible.
- **Ended rows:** Luna's states board shows Delete on an ended row opening the sheet on Remove. That changes the accepted B1 rule, under which an ended row is removed at once and can be undone. My recommendation is to keep the shipped behaviour and use the sheet only for live rows.

**6. The row's `⋯` key, every one is named the same.**
- Every row's key is named "Session options", so the rotor lists 20 identical buttons.
- After: `aria-label` "Options for <title>", matching the remove key's naming.
- The title: ⇧F10 is a Windows habit. On the Mac, after: "Session options (Control-click)". Keep ⇧F10 working anyway.

**7. Q2: no brackets at night.**
- At night only + New session carries brackets (styles.css:1268–1270). The chat head's `⋯` has none.
- Delete line 6 of `panel.css` (the night `width:auto; padding:0 2px`), so the key stays 28×28 in both themes.
- Size the glyph like the chat head's `.more-btn`, `--fs-reading`. At `--fs-control` it reads as a speck.

**8. The copy key is the wrong height.**
- `panel.css:40` sets it to 24px. Principle 2 says every key is `--key-h`.
- Before: `min-height:24px; height:24px` → after: `var(--key-h)`.

**9. While stopping, the head still says "idle".**
- In the stopping state the head reads "idle" above "Stopping…".
- After: the head reads `◐ stopping`.

**10. Q9: the tab is not yet crafted.**
- The 8px stub floats in the 22px gap and is crossed by the rail's border, so it reads as a stray tick.
- After: one hairline from the `⋯` key's right edge to the sheet, drawn above the rail's border, which makes it a real tether.
- The tab is never mistaken for the active-row marker; `.sess` rows have no left bar.
- What can be confused is the open row's `--fold` fill with the night active row's `--sheet` fill: 1.15:1 apart, so the two read alike in grayscale.
- After: the open row keeps its own fill. The open state is carried by the pressed `⋯` (aria-expanded, `--fold` on the key) and by the tether.

**11. The orphan sentence has no next step (principle 5, contractions rule).**
- After: "May still be running. Gnomon lost track of it when it restarted, so it couldn't stop it. next: <what the person can actually do>"
- The builder has to confirm what that next step is. If nothing can be done, say "nothing here can stop it".

**12. "Open board" does not say which board.**
- "this session's last dimension, or a new one" leaves the person guessing what will happen.
- After: the note names the result, "opens auth handoff › board" or "starts a new dimension".

## Answers that pass
- **Q5, contrast:**
  - `--sec` on `--sheet`: 6.55:1 by day, 5.78:1 at night.
  - `--sec` on `--fold`, under a focused action: 5.16:1 by day, 5.02:1 at night.
  - The warning sentence (`--warn-ink`): 7.52:1 by day, 10.8:1 at night.
  - The focus ring (`--key-edge`): 12:1 or better.
  - All pass.
- **Q6, Stop with a single press:** acceptable.
  - It takes two presses from the row and is never the default focus. It cannot sit under the pointer where `⋯` was.
  - The board's "stopping an agent is always one press" is the precedent.
  - Condition: Stop and Stop and remove take no press in the first 0.5 s after the sheet opens, the turn strip's rule.
- **Q7:** yes, the readout gutter avoids the tell. It is lower case, untracked and beside its values, which is the CLI's instrument voice. Spacing groups it: 2px inside a group, 8px between groups.
- **Q8:** yes, use one word in both places. Map it in `sessionNote` (store.ts:1700), which today prints the raw `open`, a word that collides with the verb "Open chat".
- **Grayscale:** states are told apart by word and dot glyph. I checked this by inspection and did not render a desaturated capture.
- **Targets:** all at least 28px once fix 8 is in.
- **Spacing:** on the 2px grid.

## For the founder
1. Delete on an ended row: remove at once (shipped B1, my recommendation) or open the sheet (Luna's states board).
2. The word for a session that has opened and not yet taken a turn: "starting" (Luna) or "new". "Starting" is false if the process is already up and waiting for you.
3. Whether the tab and tether is the sidebar's crafted device. That is a taste call for Luna and the founder, not a verdict.

The design-record amendment also has to supersede the 2026-11-28 `removable` / `stop-and-remove` states of `session-row`: the wide key, the 46% rule and the "Stop and remo…" ruling.
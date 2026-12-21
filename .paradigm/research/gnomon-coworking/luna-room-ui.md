[Luna (Design Director)] Location groups, the room and linked sessions: design, revision 3, 2026-12-15

Mock: `room-ui-mock.html` beside this file (phase 1b frames at 1440 and 1024, day and night, the enforce confirmation, a parts board; phase 2 frames last, marked LATER). Revised after Mika's vet, founder ruling R6, and the kernel rulings on leases, taint, pins and talk. Mika has not vetted revision 3.

## 1. Today

- **The list is flat.** `paintSessions` (`packages/gnomon-gui/src/ui/app.ts:1215`) draws "Active n", one line per session, then "▸ Past n" (`app.ts:1151`: "no heading rows").
- `GuiStore.groups()` (`src/core/store.ts:517`) already groups by repo; the group survives only as the swatch hue (`store.ts:1783`).
- A row is swatch, title, state note (`app.ts:1186`) and one quiet `⋯` key (`app.ts:1183`) for the session sheet, the only place lane and branch show (`src/core/session-options.ts:203`).
- **Launch is global.** `+ New session` / ⌘N (`static/index.html:28`) opens a centred modal (`index.html:71`) preselected to the centre session's folder (`app.ts:2865`). Open sends `session.open {cwd, model, attended}` (`app.ts:2814`).
- Voice attaches from the header pill (`app.ts:1153`).

## 2. The design (phase 1b)

**(a) Location groups.** Each location is a group: a header, then its rows, set apart by one rule and spacing, never a box.
- Header: caret, project swatch, name, count, and a `+` key (always edged). A repo's swatch is filled; a plain folder's is dashed and hollow, named by its `~` path (cut in the middle), with no lanes and no room.
- The header is always one line: "3 · 1 hidden"; collapsed, "12 · 3 working"; with something for you, "2 · 1 card ◆" in the warning ink, full words in its title and name.
- Order: alphabetical, repos then folders; rows in open order. Nothing moves under the pointer.
- Lanes, for worktrees an agent made: each a short ruled column headed "main checkout · on main" or "worktree fix-rounding".
- **Pins.** A location leaves the rail when its last session ends unless it is pinned. The pin is a quiet key on the header (the board's pin: a hollow ring, filled with its short shadow when pinned). Unpinned, it shows on hover and focus over the count, never over the name, as `⋯` does on a row; pinned, it stays, pressed. Names: "Pin billing" / "Unpin billing". A pinned, empty location is one line with no caret: swatch, name, "none live", pin, `+`. Unpinning an empty one leaves "Unpinned warpline · Undo" for 8 seconds.

**(b) Starting from a group.** `+` then Enter. The sheet hangs from the header: the location, its remembered model, Open focused. A second session starts in the same checkout, so there is no choice, only one fact line: "billing-ui is working here too · same checkout".

**(c) The session row.** One line: name, marks, state word (new, working, idle 12m, "1 card", ✕ failed). Marks are shapes: a staple (holds a lease: filled when enforced, thin when advisory, solid for a shared resource in force, dashed when stale), ◌ (tainted). A loop session shows "↻ a loop · working" only. A hidden session is not a row: its lane says "1 hidden · holds git". The row keeps one key, `⋯`.

**(d) The room.** A leaf over the centre column, as Loops is, opened from the group's room key ("room · 4 leases · 1 enforced ▸"). Left, 372px: Sessions by lane, then Leases. Right: Notices. Under 600px of leaf width it is one column and a segment key switches the three.

**(e) Whose words.** Kernel sentences use a session's human-set name, or "session 4f2a" when it has none; never its derived title. Branch and worktree names are dash-underlined. Status, notes and paths appear only inside a quoted region with a dashed rule and a kernel lead ("it says", "it asked for", "its note"), or quoted and dash-underlined inside a notice. No key sits in or beside such a region, and nothing in it can be pressed.

**(f) Roster row.** Seal, name, state. Then, if so, "◌ tainted: it has read outside text" in ink at weight 500. Then the status, quoted: "it says", or "it says, from a tainted session". Then "opus · ask · edited 3 files" with `talk` and `open`. `talk` uses the existing voice attach; the attached row reads "● talking", pressed, and the header pill names it. It is also in the session sheet, not on the rail row.

**(g) Lease rows.** Line 1: staple, kind in kernel words, holder, then keys. Line 2: the state, always in words. Line 3, for paths and unknown names: "it asked for “src/routes/**”", then "its note “…”" when there is one.

| State | Staple | Line 1 | Line 2 | Keys |
|---|---|---|---|---|
| Advisory path | thin | "a folder · billing-api" ("one file", "a top-level folder", "the whole repo") | "advisory: warns only · asked 13:58" | `enforce` `release` |
| Enforced path | filled | "a folder · billing-ui" | "**enforced by you until 14:45** · not extendable" | `release` |
| Shared resource in force | solid | "git · hidden session" | "a shared resource · **in force until 14:24**" | `release` |
| Shared resource, advisory | thin | "tests-full · billing-docs" | "a shared resource · advisory: warns only, because ◌ the holder is tainted" (or "because the holder runs in manual mode") | `release` |
| Unknown resource | thin | "a resource Gnomon doesn't know · billing-api" | "advisory: warns only · it can't be enforced" | `release` |
| Stale | dashed | as its kind | its state, then "idle 12m" | as its kind |

A tainted holder adds "◌ holder is tainted" to line 2 and "from a tainted session" to its note's lead. An enforced lease never shows "renewed": its time is the one you saw when you enforced. `release` is one press everywhere, no confirm, no undo; the holder is told. There is no "enforce all".

**(h) Enforce.** `enforce` opens a 420px sheet hung from its lease row: modal focus, no scrim, focus on `cancel`.

Title: "Enforce this lease?" Then a readout, every value composed by the kernel:

```
path    it asked for “docs/”                      (quoted region, escaped)
covers  one file | a whole folder | a whole folder at the top of the repo | the whole repo
lane    the main checkout | worktree fix-rounding
holder  billing-docs · not tainted | billing-docs · ◌ tainted: it has read outside text
ends    14:52 · the holder can't extend it
blocks  billing-ui and 1 hidden session, the other sessions in this lane | nobody else is in this lane now
```

Then: "Enforcing denies their edits there, with no approval card, and holds approved landings that touch it."

- **Normal form.** Foot: `cancel` · `Enforce until 14:52`.
- **Two-step form**, when the holder is tainted or the path is a top-level folder (or the whole repo). Step 1, an amber band in place of the foot: "Two steps, because the holder is tainted and the path is a top-level folder." (one reason when only one holds) with `cancel` (focused) and a quiet `Continue…`. Step 2, a new band below "Step 1 of 2 done": "Step 2 of 2. A session that has read outside text would block billing-ui and 1 hidden session across a top-level folder until 14:52." with `back` (focused) and `Enforce until 14:52`, a plain key that is never the default, sits where Continue did not, and takes no press in its first half second. Enter never enforces in this form.
- After: the row turns to the enforced state, a notice is written, and a toast says "Enforced until 14:52 · release is one press".

**(i) After a kernel restart.** A missing status reads "no status since the kernel restarted at 14:01 · it shows again when the session next sets one" (dotted rule, not a quote). A footprint reads "no edits since 14:01 · earlier edits aren't listed". A missing lease note: "its note is missing since the restart at 14:01". The leaf's sub-line says "the kernel restarted at 14:01" until every session has reported.

**(j) Notices in 1b**, oldest first, ⊙ for a fact, ◆ in the warning ink when something collided:
- ⊙ "billing-docs joined, in the main checkout beside billing-ui" (and "left")
- ⊙ "billing-api made a worktree, fix-rounding, after the card you allowed"
- ⊙ "billing-ui took “src/totals/**” for 45m" / "…'s lease on tests-full expired" / "You released …"
- ● "You enforced billing-ui's lease on “src/totals/**” until 14:45"
- ◆ "billing-docs's edit to “src/totals/round.ts” was denied: billing-ui's lease there is enforced. No card was raised."
- ◆ "billing-ui edited “docs/billing.md”, inside billing-docs's advisory lease. The edit went ahead." (the same for another session's files)
- ◆ "billing-ui's git commit was refused: a hidden session holds git until 14:24"
- ⊙ "the main checkout changed branch: “main” to “fix/rounding-once”"

## 3. States

| Component | Empty | One | Many, long | Loading, error, disconnected |
|---|---|---|---|---|
| Rail | "No sessions yet"; pinned locations still show | header and one row | of 12, working, waiting and lease-holding rows show, the rest fold under a quiet key, "▸ 7 idle" | a kernel without rooms: groups draw, no marks or room key; link down: rows held still, keys off |
| Launch sheet | nobody there: no fact line | the fact line names the session | "3 sessions are working here too" | "reading billing…", Open off; a refusal shows in place |
| Room leaf | "Only billing-ui is here." | roster only | columns scroll apart | "opening the room…"; "Kernel link is down · showing 14:21 · leases may have changed" |
| Leases | "No leases" | one row | grouped by holder past eight | a refused enforce or release says why, then next: |
| Enforce sheet | "blocks: nobody else is in this lane now" | one name | "billing-ui and 4 others", all named on focus | "reading the lease…", Enforce off; if the lease ended meanwhile: "This lease ended at 14:40. Nothing was enforced." |

## 4. The two decisions

**Where the room lives:** inline in the 260px rail (no room for notices), a hung sheet (a keyhole), or a leaf over the centre. Pick: the leaf; the rail carries the standing facts.

**How linking is expressed (phase 2):** a verb and a chooser sheet, drag row onto row, or "Allow and link" on the handoff card. Pick: the chooser, which is keyboard-complete and shows every why-not; the card as a second door only if Aegis accepts it.

## 5. Keyboard and accessibility

- Rail: plain disclosure buttons in Tab order, as today: header, pin, `+`, each row and its `⋯`, "▸ 7 idle", the room key. Headers carry `aria-expanded`, named in full.
- Leaf: Esc folds it, focus returns to the room key. Each `enforce` and `release` is named with kernel words only: "Enforce the lease on a folder held by billing-api", never the path.
- Enforce sheet: Tab stays inside; Esc cancels; the dialog is described by the readout, so a screen reader hears holder, taint and who is blocked before any key.
- No state rests on colour: staples, ◌, ◆, ✕, dashed rules and underlines are shapes, each with its word.

## 6. Phases

- **1b (next):** all of section 2.
- **2 (later, unchanged):** posts in the log, the note field, linking (tie mark, words, one-press `Unlink`, capped per hour, paused when a session is tainted), handoff rows, the unlinked handoff card.
- **3:** guest rows: dashed edge, empty dashed seal, the word "guest", no keys.

## 7. Answers to arky-draft section 8

1. Group by room with a rule and spacing; lanes as a quiet line.
2. A staple drawn in ink, in four forms, always with its words in the room.
3. The card line, a notice, the lease row, the collapsed header. Advisory never blocks; enforced denies with no card and says so in a notice.
4. Two columns inside a leaf.
5. By hand: you a solid pin, a session a sealed ring and quoted text, a guest a dashed ring, the kernel ⊙.
6. Release, enforce and post in the room; open and talk on the roster row and the session sheet.
7. None at launch (R6).
8. Sidebar only for now.
9. As phase 3 above.
10. Same list, dashed staple, "idle 12m".
11. Out of the attention counts.

## 8. Open questions

1. May the unlinked handoff card carry "Allow and link" (phase 2)? Recommend yes, only when every condition holds.
2. Do your own notes to the room ship in phase 2? Recommend yes; they never start a turn.
3. New: should an enforced lease near its end warn you ("ends in 2m") so you can enforce again? Recommend a notice only, no card.

## Revision 4 (proposed, 2026-12-21): answers to Mika's D1 to D6 and the lease-ending notice

Status: **proposed**. The founder has not seen it. Revision 3 above stands unchanged until he has. Held to Mika's final review of slice 15 (commit 5df94273) and the built code. "Mine" is a design call inside the rulings; "founder" changes what the human can do or where.

| # | Decision | Whose |
|---|---|---|
| D1 | The difference is right. An unnamed session's roster row also quotes the rail's title. | mine (Aegis reads the build) |
| D2 | "Hidden" means a session you took out of the sidebar. The row says so. | mine |
| D2 key | `show again` on the hidden row. | **founder** |
| D3 | Leases keep their place. A foot key in the left column takes you to them. | mine |
| D4 | It is a system rule: `hung-sheet-is-tied-to-its-row`. | mine to word, Mika codifies |
| D5 | Under 600px the sub-line keeps only what the segment key doesn't say. | mine |
| D6 | Not safe as built. Wider gap, and `release` takes no press for half a second after the list changes. | mine |
| Notice | One ⊙ line, five minutes before the end, composed by the page. | mine (the founder ruled notice only) |

### D1. The name in the room and the title in the rail

- **Decision.** Keep both. A kernel sentence never uses a derived title (2e, Aegis block 5), and the rail keeps the title because it is what you recognise. What is missing is the tie, for a session you have not named.
- **Why.** "session PDA5" and "Fix rounding in the tot…" share nothing a reader can match. A session with a human name needs no tie: both places show that name.
- **Build.** In `rosterRow` (core/room-panel.ts), when the session has no human name and has a first message, add one quoted region under line 1, before the status: lead `the rail lists it as`, text the rail's title (`sessionTitle`, as cut for the rail). It is a `.say` region like the status: dashed rule, nothing in it presses. `SessionFacts` gains `railTitle: string | null`. Nothing else changes: notices, the alone line, the enforce sheet and every key name keep "session PDA5".
- A session with no first message already reads "billing · PDA5" in the rail, so it gets no extra line.

### D2. What "hidden" means

- **Decision.** Hidden means one thing: a session you took out of the sidebar (Remove, or Stop and remove). The kernel lists it at `lane-leases` for you and counts it in `hidden.n`, at read time (wiring plan, slice 12; `kernel/room/service.ts` `#viewOf`). Nothing else hides a session today: "sensitive" (R7) has no source in the kernel. A session whose flag the kernel cannot read is also listed this way, so it shows less, not more.
- **Why.** The preview fixture misled the review: its hidden participant is not one of the fixture's removed sessions, which the kernel cannot produce.
- **Build, mine.**
  1. The hidden row gains a second quiet line under "1 hidden session · holds git": `you took it out of the sidebar · it shows its lane and leases only` ("them", "their lanes" for more than one). When the page does not hold the session as removed (`store.isHidden` is false), the line is `the kernel lists it as hidden · it shows its lane and leases only`.
  2. Fix the fixture: add the `rooms` fixture's hidden participant (`room billing-hidden`) to `REMOVED_HSIDS` in `preview/fixtures.ts`.
- **Build, needs the founder: the `show again` key.** Recommend yes. It is the sidebar's existing Restore, at the place where you learn a hidden session is in your way ("a hidden session holds git until 14:24"). It needs him because section 7.6 lists the verbs the room carries and this adds one.
  - A quiet key at the right end of the hidden row, drawn only when the page holds every hidden session of that lane as removed. Words: `show again`; for more than one, `show 2 again`. Name: "Show the hidden session again" / "Show the 2 hidden sessions again".
  - One trusted press calls the existing `restoreSession` for each. The kernel re-joins them at `full`, so they become roster rows. Focus goes to the first new row's `talk` key. The live line says "1 session is shown again. It is back in the sidebar."
  - No new kernel request. If he says no: build 1 and 2 only, and the second line ends `· Restore it under Removed in the sidebar`.

### D3. Leases below the fold in a big room

- **Decision.** Keep the order (sessions, then leases). Do not fold roster rows: the roster is where you read each session's status. Give leases their own way up.
- **Why.** The order follows how you read a room (who is here, then what they hold), and the sub-line already says "4 leases, 1 enforced". What a big room loses is the reach.
- **Build.** Two columns only (leaf 600px or wider), and only when there is at least one lease and the Leases heading is below the left column's visible foot: a foot key pinned to the bottom of `.lcol`.
  - Shape: the column's full width, 28px (`--key-h`), a 1px `--rule` line above it, the column's ground behind it, text left-aligned at the column's inset. Not a floating chip.
  - Words: `Leases 4 · 1 enforced ▾` (the `· n enforced` part only when there is one). Name: "Go to the leases".
  - Press: scroll `.lcol` so the Leases heading is at its top, and focus the heading (`.rp-h-leases` already takes focus).
  - It leaves when the heading is in view. In the DOM it sits between the roster and the leases, so Tab reaches it after the last roster key.

### D4. The sheet's tab

- **Decision.** It is a system rule. Two sheets now hang from a row (the session sheet, the enforce sheet) and tie to it the same way.
- **In this record (2h, added to "opens a 420px sheet hung from its lease row"):** "The sheet's tab sits level with its row and is exactly as tall as the row. The row carries a 2px ink bar on its left edge and the fold tint while its sheet is open. Under 600px the sheet docks at the leaf's foot with no tab; the row keeps its bar."
- **For Mika to codify (I have not edited either file):**
  - `design-system.yaml`, under `rules:`:
    ```yaml
    - id: hung-sheet-is-tied-to-its-row
      status: proposed
      rule: "A sheet hung from a row carries a 2px --key-edge tab on the edge that faces the row, level with the row's top and exactly the row's height, and the row is marked while the sheet is open: a 2px --key-edge bar on its leading edge, or its own pressed key with one 1px --key-edge hairline to the sheet when the row sits in another zone. The tab follows the row as it scrolls and hides when the row is out of view. A sheet docked at a leaf's foot has no tab; its row keeps the bar."
      from: { record: ".paradigm/research/gnomon-coworking/luna-room-ui.md revision 4 D4", date: 2026-12-21, by: luna, decided_by: none, extends: "components.session-options.device" }
    ```
  - `DESIGN.md`, in the sessions paragraph, after "tie the sheet to its row; the row keeps its own fill.": "The room's enforce sheet ties to its lease row the same way: the tab level with the row and as tall as it, and a 2px ink bar on the row."
- **Build.** No build change (B2 already does this).
- Note for Mika: the room leaf has only its column token in `design-system.yaml` (`space.room-leaf.column`); it has no component entry yet.

### D5. The sub-line under 600px

- **Decision.** Under 600px the segment key already says "sessions 4 · leases 4 · notices 9", so the sub-line drops the session and lease counts and the lane count (the lane headings show it). It keeps, in this order: enforced, tainted, hidden, the kernel restart.
- **Why.** At 423px the full line wraps to two or three lines that mostly repeat the key under it.
- **Build.** `leafHead` returns a second string, `subNarrow`; the DOM writes both and the 600px container query shows one (the other is `display: none`, so it is read once).
  - Words, joined by " · ", each only when not zero: `1 lease enforced` (`2 leases enforced`), `1 session tainted`, `1 hidden`, `the kernel restarted at 14:01`.
  - With none of them there is no text line: the segment key stands alone.
  - Unchanged at every width, never shortened, wrapping in full: the link-down line, "opening the room…", and the alone line.

### D6. `enforce` beside `release`

- **Decision.** The targets pass (39 by 28px or more) but the pair is not safe as built. `enforce` opens a sheet you can cancel; `release` acts at once and cannot be taken back. Two real slips: pressing `release` when you meant `enforce`, and a second press landing on the next row's `release` when the released row leaves and the rows move up under the pointer (a double click, or a held Enter).
- **Why not a confirm or an undo.** Release is one press by ruling, and an undo would lie: the kernel has released it and told the holder.
- **Build.**
  1. `.rp-leaf .lease .ks`: gap 6px to 16px. `release` stays last, so it is in the same place on every row.
  2. When a paint draws a different list of lease ids, or the same ids in a different order, than the paint before, every `release` key takes no press for 500ms and shows it: `aria-disabled` and the quiet ink, as the step-2 Enforce key does (`ENFORCE_ARM_MS`; the session sheet's Stop keys follow the same rule). A status read that changes no row arms nothing.
  3. The second press of a double click on `release` is ignored (`event.detail > 1`).
- It is still one press. Nothing is added to the row.

### The lease-ending notice (section 8, question 3; the founder ruled notice only)

- **What the kernel allows.** A path lease in the enforced state was enforced by the human; no agent act can produce one (G-ROOM-13). Its end is the one you saw: the holder's renew changes nothing and writes no row (`leases.ts:523`), and it cannot be enforced a second time (`fold.ts:277`). So there is no "enforce again" before the end. What you can do is enforce the next lease the holder takes.
- **The sentence**, one ⊙ line (a fact: nothing collided, and it is not your action):

  ⊙ "billing-ui’s lease on “src/totals/”, which you enforced, ends at 14:45 and can’t be extended. After that, other sessions’ edits there go ahead until a new lease is taken and you enforce it."

  Parts: the holder's said name (the human's name, "session 4f2a", or "a hidden session"), the path as a quoted part, fixed words, the kernel's `expiresAt` as a clock time. No status, no note, no agent text outside the quoted path. Screen-reader lead "Gnomon: ", as for every ⊙.
- **When.** Five minutes before the end (`LEASE_ENDING_LEAD_MS = 300000`). Five is the shortest path lease, and two minutes is too short to get a session to take a new one. Its time column shows the moment it became true (the end less five minutes), so it reads the same after a reload.
- **Which leases.** Path leases in the enforced state only. Never a shared resource "in force": you did not enforce it.
- **Once.** One line per lease, in time order among the other notices. Skip it when the page holds that lease's `lease.enforced` row and the row's time is inside the last five minutes: "You enforced … until 14:45" just said it.
- **Released, renewed, enforced again, expired.**
  - Released before the end (by you, or the holder left): the line is removed; the kernel's release notice follows.
  - Renewed: cannot change an enforced lease, so nothing happens.
  - Enforced again: cannot happen to the same lease. A new lease has a new id and gets its own line in its turn.
  - Expired: the line is removed; "billing-ui’s lease on “src/totals/” expired" follows from the kernel's row.
- **Counts.** Out of every attention count: it does not enter `RoomState.conflict`, the group header, the rail's room key or the staple. No toast, no card. It is counted in "notices n" (the heading and the segment key), which count lines, not attention. The consequence to know: with the leaf folded, nothing tells you a lease is about to end.
- **No kernel row.** The page composes it from what it holds: `status.rooms[].leases[]` (`target`, `state`, `expiresAt`, `holder`) and the clock.
  - `noticeLines` takes `now` and derives the line; it is never stored in `RoomState.notices`, so it does not use up the 20 kept rows and needs no clean-up.
  - While the leaf is open, one timer runs to the next moment a line is due and repaints the leaf; it is cleared on fold. Without it the line would wait for the next status read.
  - When a line first appears with the leaf open, the live region says once per lease: "The enforced lease on a folder held by billing-ui ends at 14:45." (kernel words only, no path, as `releasedLine`).
- **Limit.** "which you enforced" follows the row's own "enforced by you": status does not say which of your devices enforced it.

### Follow-ups from Mika, 2026-12-21

Proposed, like the rest of revision 4. Both are mine: neither changes what the human can do.

**Q2. The paused preset row in the voice ladder: a mark on its radio? Yes.** (mine; Mika codifies the state)

- **Why the weight is not enough.** The radio column is what you scan, and there the paused row looks the same as a row you never chose. A sending preset you chose is off: that is a state, and here a state is a word and a shape. The ink2 weight-600 line stays as the word.
- **The mark.** Pause bars drawn inside the ring. The ring stays hollow, because the row is not checked (Dictate is). Never a half fill: it would read as a second, partly-on choice.
- **Build.** The paused rung takes a class (`is-paused`). In its `.rung-r` (12px ring, 10px inside the 1px edge): two bars in `--ink`, each 2px wide and 4px tall, 2px apart, centred (at 2px and 6px from the inner left, 3px from the inner top). Drawn in CSS, no glyph, no hue, the same by day and night. `.rung-r` stays `aria-hidden`; the line already says "paused". Hover and the focus ring do not change it.
- **For Mika:** `components.voice-ladder.states` gains `paused`: "hollow ring with pause bars; the line in ink2 at 600; aria-checked false".
- Not verified: I read `core/voice-ladder.ts` and the `.rung` styles, not the row's DOM in `ui/voice-settings.ts`, and nothing was rendered.

**Q3. Under 600px: facts and the alone line as one paragraph? Yes.** (mine)

- **Why.** After D5 the narrow facts are short or absent, so a row of its own for the alone line is two thin rows where one sentence will do. When alone, "1 hidden" cannot apply; only "1 lease enforced", "1 session tainted" and the restart can come before it.
- **Build (with D5).** Under 600px the sub-line is one wrapping paragraph: `subNarrow`, then the alone sentence, in one `.txt` (the alone words keep their ink2). The " · " between them is written only when a fact comes before it; with no facts the paragraph is the alone sentence. With neither, no text line. The segment key keeps its own line below. Nothing is cut; it wraps.
- **The stray "· ".** Hiding the join under 600px is right for today's layout, where the alone line has its own row. It does not fit once D5 lands: in one paragraph the join is needed after a fact. So D5's build moves the join out of the `.alone` span's text and into the composed line, at every width (two columns always have facts before it, so the join stays there). That also ends the double space Mika noted, and the CSS that hides the join goes.

### Build items from revision 4, smallest first

1. D2: add the hidden participant to `REMOVED_HSIDS` in the preview fixture.
2. D6.1: the keys' gap, 6px to 16px.
3. D6.3: ignore the second press of a double click on `release`.
4. D2: the second line on the hidden row.
5. D5 with Q3: `subNarrow`, the container-query swap, the one-paragraph narrow line and the join moved into the composed line.
6. D1: `railTitle` and the "the rail lists it as" region.
7. D6.2: the 500ms hold on `release` after the lease list changes.
8. D3: the foot key to the leases.
9. The lease-ending notice: the derived line, the timer, the live line.
10. After the founder's yes only: the `show again` key (D2).

Outside the room leaf: Q2, the pause bars on the paused rung's radio (small; goes with the builder's weight change).

Not a build item: D4 (Mika codifies the rule).

### Not verified

- Nothing here was rendered; I read the code and Mika's measurements. Mika vets the built result as usual.
- D1: whether a `.say` region under line 1 keeps the roster row readable at 372px with a taint line and a status too. One more line per unnamed session.
- D2 key: that `restoreSession` leads the kernel to re-join the session at `full` in the same room is read from `kernel/room/service.ts` and its `.purpose`, not run.
- Notice: that every enforced path lease in `status.rooms` was enforced by the human is read from `leases.ts:683` (G-ROOM-13), not from a field in status.

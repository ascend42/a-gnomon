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

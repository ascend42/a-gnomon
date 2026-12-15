[Luna (Design Director)] Location groups, the room and linked sessions: design, 2026-12-15

Mock: `room-ui-mock.html` beside this file (phase 1b and phase 2 frames, 1440 and 1024, day and night, parts). Nothing is built. Revised after Mika's vet (approved-with-fixes) and founder ruling R6.

## 1. Today

- **The list is flat.** `paintSessions` (`packages/gnomon-gui/src/ui/app.ts:1215`) draws "Active n", one line per session, then "▸ Past n" (`app.ts:1151`: "no heading rows").
- `GuiStore.groups()` (`src/core/store.ts:517`) already groups by repo; the group survives only as the swatch hue (`store.ts:1783`).
- A row is swatch, title, state note (`app.ts:1186`) and one quiet `⋯` key for the session sheet (`app.ts:1183`), the only place lane and branch show (`src/core/session-options.ts:203`).
- **Launch is global.** `+ New session` / ⌘N (`static/index.html:28`) opens a centred modal (`index.html:71`) with the folder field preselected to the centre session's folder (`app.ts:2865`) and a model select. Open sends `session.open {cwd, model, attended}` (`app.ts:2814`). A worktree is made only when an agent asks, behind a card (`src/preview/fixtures.ts:852`).
- Voice attaches from the header pill (`app.ts:1153`).

## 2. The design

**(a) Location groups.** Each location with a live session is a group: a header, then its rows, set apart by one rule and spacing, never a box.
- Header: caret, project swatch, name, count and a `+` key. A repo's swatch is filled; a plain folder's is dashed and hollow, named by its `~` path, with no lanes and no room.
- The header is always one line: the count ("3 · 1 hidden"); collapsed, "12 · 3 working"; with something for you, the summary joins the line in the warning ink ("2 · 1 card ◆", full words in its title and name). A landing card never pushes rows.
- Order: alphabetical, repos then folders; rows in open order. Nothing moves under the pointer. Collapse is kept per location.
- A single-session location keeps its header and `+` and drops the lane line.
- Lanes stay, for worktrees an agent made later. With two or more, each is a short ruled column (the board rail's graduated edge) headed "main checkout · on main" or "worktree fix-rounding"; a worktree's branch shows only when it is not the kernel's own. Long folder paths are cut in the middle.
- **Names a session can write** (branch, worktree, session title) carry a dashed underline in every kernel sentence and are never bold there.

**(b) Starting from a group.** `+` then Enter. `+` (always edged) opens a 344px sheet hung from the header, Open focused.
- Prefilled: the location and its remembered model.
- R6: a second session starts in the same checkout. No lane choice, one plain fact line: "billing-ui is working here too · same checkout". A worktree is settled by talking with the agent; its existing card stays the only consent.
- ⌘N keeps the full sheet for a new location.

**(c) The session row.** One line, as today, without its swatch (the header has it): name, marks, state word.
- States are words: new, working, idle 12m, "1 card" (warning ink, as now), ✕ failed.
- Marks are shapes: the **staple** (holds a lease; dashed and hollow when its holder is idle), the **tie** (two pins: linked), ◌ (has read outside text, the existing mark), a filled dot (voice).
- A loop session's row shows lane and state only: "↻ a loop · working".
- The `⋯` sheet gains Talk, Link with… and Unlink.

**(d) The room view.** A leaf over the centre column, as Loops is; the stack and header stay in view. It opens from the group's room key (a quiet key: "room · 4 leases · 1 link · 2 new ▸"), tethered to the leaf.
- Left, 372px: Sessions by lane (seal, name, state; the status quoted behind a dashed rule and "it says"; model, run mode, edited count; `open`). Then Link, then Leases (target, holder, time left, `release`; a whole-repo or top-level lease reads "advisory, not enforced" with `enforce`).
- Right: the log, oldest first, filtered by all / posts / notices / the link. Kernel notices are ⊙ sentences in plain ink. Posts read as a conversation: seal, "billing-api → billing-ui · question", the text quoted. A handoff is the one row ruled above and below, its seals joined by a thread, the kernel's delivery line under it.
- Phase 2 foot: "Note to the room…", posted as you.
- Under about 600px of leaf width (a 1024 window leaves 424) it is one column, and a segment key switches sessions, leases and log.

**(e) Linking.**
- Gesture: "Link with…" (the session sheet, or `Link two…` in the room) lists the room's other sessions. Choose one, press Link. The sheet states the grant: a notice instead of a card, capped per hour, one hop.
- Why-not rows are listed, disabled, with reason and next step: "can't be linked: it has read outside text · next: start a fresh session for it". A run-mode gap is "one way", not a refusal.
- Persistent: the tie mark on both rows, and the pair named in words in both chat heads and the room, each with `Unlink`. These carry the link. A short gutter thread joins the rows only when they are adjacent and the group has one link. A one-way link draws the tie with an arrowhead and says "one way".
- `Unlink` is one press, a quiet key.
- A link that stops qualifying is paused, never silently dead: dashed amber tie and "billing-api read outside text 14:31 · handoffs raise a card again". The hourly cap reads the same way.
- Linked handoff: a log row, a toast, and the receiver's turn opens with the kernel notice. Unlinked: a stack card, text quoted, Allow once / Deny, and why no link applies.

**(f) Talk.** `talk` on each roster row and in the session sheet, using the existing voice attach. The attached row reads "● talking", its rail row shows a filled dot, the header pill names it. Not in the 1b frame; see question 3.

**(g) Guests and hidden.** A guest row has a dashed edge, a dashed empty seal and the word "guest"; no keys, its text always quoted. A hidden or sensitive session is not a row: its lane says "1 hidden · holds build"; the roster shows its leases and `show again`.

## 3. States

| Component | Empty | One | Many, long | Error, disconnected |
|---|---|---|---|---|
| Rail | "No sessions yet" | header and one row | names cut with …; of 12, working, waiting, linked and lease-holding rows show, the rest fold under a quiet key, "▸ 7 idle" | a kernel without rooms: groups still draw, no marks or room key; link down: rows held still, keys off |
| Launch sheet | nobody there: no fact line | the fact line names the one session | "3 sessions are working here too" | loading: "reading billing…", Open off; a refusal shows in place and the sheet stays |
| Room leaf | "Only billing-ui is here." | roster only | columns scroll apart; long targets wrap | loading: "opening the room…"; "Kernel link is down · showing 14:21 · leases may have changed" |
| Leases, log, link | "No leases", "Nothing posted yet", `Link two…` | one row | leases group by holder past eight; the log is windowed; past one link, marks and words only | a refused release says why, then next: |

## 4. The two decisions

**How linking is expressed**
1. A verb and a chooser sheet. Keyboard-complete, shows every why-not, states the grant. Two presses and a choice.
2. Drag one row onto another. Fast, pointer-only, cannot explain a refusal.
3. "Allow and link" on the handoff card. There when wanted, but a standing grant decided while reading agent text.

Pick: 1, and add 3 as a second door only if Aegis accepts it.

**Where the room lives**
1. Inline in the 260px rail. Always visible; no room for a log.
2. A hung 344px sheet. Fine for roster and leases; a log in it is a keyhole.
3. A leaf over the centre. Room for a conversation; the stack stays; the chat is hidden meanwhile.

Pick: 3. The rail carries the standing facts; the leaf is for reading and acting.

## 5. Keyboard and accessibility

- Rail: plain disclosure buttons in Tab order, as today; no arrow-key tree, no new letters. Header (Enter or Space folds it), its `+`, each row and its `⋯`, "▸ 7 idle", the room key. Headers carry `aria-expanded`, named in full: "gnomon-web, 2 sessions, 1 card, lease conflict, collapsed".
- Leaf: Esc folds it, focus returns to the room key. Tab order: head, roster, link, leases, log filter, log, note field. Each `release` names its target and holder.
- Sheets: modal focus, no scrim; disabled rows stay focusable.
- No state rests on colour: staple, tie, dashed edge and underline, ◌, ◆ and ✕ are shapes, each with its word.

## 6. Phases

- **1b:** groups, collapse, the per-group launch sheet, lane lines, staples, the room key and leaf (roster, leases, release, enforce, kernel notices), hidden and loop lines. The mock's first frame is this.
- **2:** posts in the log, the note field, linking, the tie and thread, handoff rows, the unlinked card, paused and capped states, `talk` (unless ruled into 1b).
- **3:** guest rows and seals.

## 7. Answers to arky-draft section 8

1. Group by room with a rule and spacing; lane and branch as a quiet line.
2. A staple drawn in ink beside the name; the word in the room.
3. The card line, a room notice, the lease row and the collapsed header. Never a block.
4. Two columns inside a leaf; not beside the transcript.
5. By hand, as on the board: you a solid pin, a session a sealed ring and quoted text, a guest a dashed empty ring, the kernel ⊙.
6. Release and post in the room; open, talk and link on the row or its sheet. Release is immediate, with no undo; the holder is told. "A worktree instead" belongs to the conversation with the agent.
7. None at launch (R6): one fact line, no choice.
8. Sidebar only for now; it keeps `modAbiId` still.
9. Dashed edge, empty dashed seal, the word "guest", no keys.
10. Same list, hollow dashed staple, "idle 12m".
11. Out of the attention counts; the room key says "2 new", quietly.

## 8. Open questions

1. May the handoff card carry "Allow and link"? Recommend yes, only when every condition holds.
2. Should a location stay in the rail with no live session? Recommend only when you pin it.
3. Where does `talk` sit, and does it ship in 1b? Recommend the roster row and the session sheet, not the rail row (it keeps one key), in phase 2.
4. Do your own notes to the room ship in phase 2? Recommend yes; they never start a turn.

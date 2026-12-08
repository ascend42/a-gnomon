## Gnomon: seeing outside text in a session (Luna, direction session)

Task T-2026-12-01-002. This is a direction session, not a build. It sets out three directions for how a Gnomon user sees and understands outside text, a recommendation, and the questions for the founder. The system of record is `.atelier/systems/gnomon/` (the 8.2.4 entries are in the worktree `/Users/ascend/Documents/GitHub/a-paradigm-824`). Aegis is analysing protection options in parallel. Anything below that depends on one of them is marked **(if Aegis ships it)**.

Words: GUI copy says "outside text", never "taint" or "tainted" (`content.vocabulary.raw_only`). This doc uses "taint" only when it talks about the kernel.

---

### 0. Now: what 8.2.4 shows, and what it can't

What ships (PR #172):

| surface | what it says | its job |
|---|---|---|
| `outside text` chip, chat header after `run mode ▾` | face: `outside text`; title: cause sentence, consequence, "It stays for the rest of this session." | tells you at a glance that this session is in the stricter state |
| session sheet row | `outside text · web page · 14:06` | the keyboard path to the same facts |
| one transcript note | `This session read a web page at 14:06. From now on in this session, Always takes Touch ID or your password, and …` | marks where it began |
| card taint line | `…, so this read asks first and Always takes Touch ID or your password.` | says why this card asked |
| `· Touch ID` on Always keys | cost in the label | says what Always costs here |

What it can't show today, and why:

- **Only the first cause.** The kernel keeps the first cause and writes one `session.tainted` row per cause, at its first occurrence (`kernel/supervisor/taint.ts` `markTaint`). A session that read nine pages shows the first one only.
- **No source.** A row carries the tool name and the tool_use id, never the URL or the query. So the GUI can't say *which* page.
- **Nothing downstream.** Nothing counts the cards taint changed, and nothing lists what the session wrote afterwards: files, lore, memory, CLAUDE.md.
- **No action.** Taint can't be cleared (F7). There is no "start clean" verb, and nothing links the chip or the note to the content that came in, although the transcript's step fold already holds it.
- **No overview across sessions.** A rail row doesn't say whether its session took in outside text. You have to open each one to find out.

What must stay:

- The chip is kernel-owned and never hidden by a preset or a mod (`zones.kernel-owned`).
- It is not amber. Outside text raises protection; it doesn't lower it.
- One transcript note per session (`transcript-row.system_notes_824`).
- The card line appears only on a card it changed. A reason that changes nothing is a hanging clause.

The fact that shapes the tone: **WebFetch and WebSearch are ordinary.** Most research sessions will read a page. If outside text looks like an incident, the user learns to ignore it within a week. So it has to read as a *state with known consequences*, like run mode, not as a warning. Every direction below keeps it in ink, keeps it out of the alerts band and the stack, and never uses "untrusted", "unsafe", "compromised", "injection", "suspicious" or "risk" in the GUI.

---

### Shared ground: the four facts and their words

Every direction shows the same four facts. They differ in *where* the facts live and *how you reach them*. The words are shared.

**1. What came in** (one row per intake, not one per cause):

```
14:06  web page    docs.stripe.com/api/charges       WebFetch
14:09  web search  "stripe idempotency keys"         WebSearch · in subagent Explore
14:21  web page    github.com/stripe/stripe-node/…   WebFetch
15:02  agent message from fix-auth                   peer
```

- The time is local `hh:mm`, with the date when it isn't today (`Nov 29 14:06`).
- The source is the host and path for a page, and the query for a search. Both are outside text themselves, so they are set in `<code>`, cut with an ellipsis, with the whole text in `title=`, and never drawn as a key (principle 7).
- The through-what is the tool, plus `in subagent <type>` when the result came through a subagent.
- Loop start and inherited have no source line: `loop start · loop green-typecheck` and `earlier session · <name of the session it continues>`.

**2. What it changed:**

```
asks first now     checks in auto-work · reads outside this folder · Paradigm reads · tools set to Always
Always costs       Touch ID or your password
cards it changed   4 · 2 reads, 1 check, 1 Always
```

- `asks first now` lists only the passes that were on before (for example, "checks in auto-work" only shows in auto-work). That way nothing on the list is a hanging clause.
- `cards it changed` counts the cards that carried the taint line. A card it didn't change isn't counted.

**3. Where it went** (honest about cause):

```
written after      src/billing/charge.ts, src/billing/retry.ts and 3 more
steers later work  CLAUDE.md · 1 lore entry · MEMORY.md
```

- The words say "written after", never "because of". Gnomon can't know whether the outside text shaped a file. Its `title=` says so in full: `Written by this session after outside text came in. Gnomon can't tell whether the outside text shaped them.`
- Paths are cut at 3, then `and N more` (`card.approvals_824.paths_cut`).
- **"steers later work" gets its own line**, because those files are read by *other* sessions: CLAUDE.md, `.purpose`, `.claude/settings*.json`, lore, habits, memory files and the steering files Paradigm defines. A file in this group never goes in the line above as well.
- Honest limit, said once in the readout's `title=`: `Lists files Claude's edit tools wrote. A command can write files too; those aren't listed.`

**4. What you can do:**

| verb | what it does | ships when |
|---|---|---|
| **Show what came in** | opens the transcript at that intake's step and unfolds it. The content shows as text only, in the raw view's scrolling box (existing `transcript-row` raw fold). | now: needs only a jump |
| **New session here, without it** | opens New session with this folder chosen. Its note: `starts fresh · doesn't carry this conversation`. Not a resume, because a resume inherits. | now |
| **Treat as clean…** | raises a card (◇ session · by you · Touch ID). See below. | (if Aegis ships clearable taint) |
| **Start clean with a summary…** | as New session, with a summary *you read and edit* before it is sent as the first message | (if Aegis ships summarising) |

There is no **Keep** key. Keeping is the default, and a key that does nothing is a hanging word.

**The clear card** (if Aegis ships it). The sentence that matters is the honest one:

```
◇ session · ■ billing · clear · by you                         hand only
Treat "Totals are off by a cent" as clean
  Claude still has the text it read in this conversation.
  Clearing turns back on: checks in auto-work, reads outside
  this folder, Paradigm reads, tools set to Always.
  [ Clear · Touch ID ]  [ Keep as is ]
```

After a clear, one transcript note: `Treated as clean at 15:40, by you. Claude still has the earlier text in this conversation.` The chip goes away. A new intake brings it back, with a new note.

**Card level** (shared; extends the shipped line, with words only and no new component):

- The source joins the cause sentence when there is one: `This session read a web page from docs.stripe.com at 14:06, so this read asks first.` Host only, in `<code>`.
- When there are several intakes, the line names the first and counts the rest: `This session read 3 web pages since 14:06, so Always takes Touch ID or your password.` One line, never a list on the card.
- A subagent: `A subagent in this session read a web page from docs.stripe.com at 14:06, so …`
- **Steering-file writes (if Aegis ships taint-aware writes).** An edit to a steering file asks first even under auto-edits, and the line says why in the file's terms: `This session read a web page at 14:06, so this edit asks first: CLAUDE.md is read by every new session in this repo.`
- **Taint through files (if Aegis ships it).** It adds a cause: `This session read src/billing/charge.ts, written by fix-auth after it read a web page, so …` The sheet noun is `file from another session`.
- **Quarantine (if Aegis ships it).** A quarantined intake doesn't change the session, so it gets no card line, and its ledger row reads `read apart · Claude saw a summary only`. It is shown so that the ledger stays complete, but it isn't counted as outside text.

---

### Direction 1: The ledger in the session sheet

**Axis:** the facts live in the place that already holds everything about one session, and the header chip becomes the way in.

**Session level.**

- The shipped one-row readout becomes a group in the session sheet, called `outside text`, set apart by space, with no box. It holds the four facts in the CLI's instrument voice.
- The header chip becomes a **quiet key**, `outside text ▾`. It opens the session sheet (hung from its rail row, as today) with focus on the group's first verb.
- This reverses `chip-is-not-a-key` for this one item, so it needs a founder ruling. It earns it: today the chip has nothing behind it, and the keyboard path goes the long way round through the rail.

```
 chat header (1280)
 ┌──────────────────────────────────────────────────────────────────────────┐
 │ Totals are off by a cent ✎   ■ billing   opus ▾   ask ▾   outside text ▾  ⋯ │
 └──────────────────────────────────────────────────────────────────────────┘

 session sheet, hung from the rail row (344px)
 ┃ Totals are off by a cent
 ┃ ■ billing · ● idle                                              close
 ┃
 ┃ folder    ~/code/billing
 ┃ model     opus · claude
 ┃ run mode  ask
 ┃
 ┃ outside text
 ┃ 14:06     web page  docs.stripe.com/api/charges
 ┃ 14:09     web search "stripe idempotency keys" · subagent
 ┃ 14:21     web page  github.com/stripe/stripe-n…
 ┃ asks      reads outside this folder · Paradigm reads ·
 ┃           tools set to Always
 ┃ Always    Touch ID or your password
 ┃ cards     4 changed · 2 reads, 1 check, 1 Always
 ┃ written   src/billing/charge.ts, retry.ts and 3 more
 ┃ steers    CLAUDE.md · 1 lore entry
 ┃
 ┃ Show what came in            opens the 14:06 step
 ┃ New session here, without it starts fresh in ~/code/billing
 ┃ ──────────────────────────────────────────────
 ┃ Open chat · Rename …
```

- The labels in the 64px gutter are lower case, and the times sit in the gutter for intake rows. Three intakes show, then `and 6 more · Show all` unfolds them in place. It never scrolls the sheet away from the verbs.
- **Show what came in** takes the first intake. Each intake row is also pressable (a quiet row, the `dimension-list` row pattern, never a box) and opens its own step.

**Cross-session level.**

- **A rail mark.** A small `◌` sits before the state note on any session that took in outside text, live and past. Its accessible name and `title=` are `outside text since 14:06`. The dotted ring is drawn from the system's existing meaning (dashed = not vouched, hollow = not yours), so it says something already learned.
- **A palette list.** ⌘K, `outside text`, lists the sessions grouped by project. Each row reads `◌ Totals are off by a cent · 3 web pages since 14:06 · wrote 5 files, CLAUDE.md`. It uses the same rows as `/boards`, with spacing and no cards. Enter opens that session's sheet on the group.

```
 rail
 ■ billing
   Totals are off by a cent      ◌ 3 cards
   Retry backoff                    idle
 ■ gnomon-web
   Docs pass                     ◌
```

**Card level.** The shared card words. The card gets no new control: a card holds decision keys, and a jump key beside Allow would be a second kind of key in the decision row.

- **Cost:** low. It reuses session-options and the palette find list. The new items are the chip→key change, `◌`, and a ledger group in the readout.
- **Gives up:** it's on demand. You see *that* the session read something at a glance, but *what* takes one press.

---

### Direction 2: The trail in the transcript

**Axis:** the facts live where they happened, in time order, and the chat itself carries the trail.

**Session level.**

- **The intake mark.** Every intake step in the transcript leads with `◌`: `◌ WebFetch · docs.stripe.com/api/charges · 0.8s · ok`. The step already folds to its content, so inspecting is in place.
- **The dashed margin.** From the first intake on, the transcript's left gutter carries a 1px dashed `--rule` line, down to the end of the session (or to a clear). A gutter is the right place for "everything after this point". Dashed already means "not vouched" on the board and on model text.
- **The trail notes.** The shipped note stays, one per session. The things that persist get a quiet step tail, the same way a step says `ok`: an edit step gets `· after outside text` only when it wrote a steering file (`Edit · CLAUDE.md · ok · steers later sessions`). Ordinary edits get no tail, because they are under the margin already.
- **The actions** go in the session sheet's verbs (as in Direction 1). The header chip stays a chip. Its `title=` gains `Look for ◌ in the chat.`

```
 transcript
   14:05  you   Totals are off by a cent on 3-line orders. Find out why.
 ▸ 14:05  read 6 files · ran 2 commands · 41s of work
 ┆ ◌ 14:06  WebFetch · docs.stripe.com/api/charges · 0.8s · ok      ▸
 ┆   This session read a web page at 14:06. From now on in this
 ┆   session, Always takes Touch ID or your password, and …
 ┆   14:07  claude  Stripe rounds per line item, so …
 ┆ ◌ 14:09  WebSearch · "stripe idempotency keys" · subagent · ok   ▸
 ┆ ▸ 14:12  edited 4 files · 1 card asked
 ┆   14:14  Edit · CLAUDE.md · ok · steers later sessions
 ┆   Treated as clean at 15:40, by you. Claude still has the earlier
     text in this conversation.                    (if Aegis ships clear)
```

**Cross-session level.** The rail `◌` (as in Direction 1), and Past sessions search gains `outside text` as a word it matches. There is no list. This is this direction's weak side, and it's said plainly.

**Card level.**

- The shared words, plus one thing only this direction can do: a card pinned in the session sits under the dashed margin too. So the margin runs past the pinned cards to the composer, and the card is visibly "after".
- A card in the global stack carries the line only.

- **Cost:** medium. The intake mark and the step tail are words on existing rows. The dashed margin is a new use of a transcript gutter that Mika must vet.
- **Risk:** because WebFetch is common, most research sessions would carry the margin for most of their length. A mark that is nearly always on stops being read, and the gutter is also where activity folds draw their rule.
- **Gives up:** no overview, and "what it changed" is spread across the chat instead of counted.

---

### Direction 3: The intake desk

**Axis:** outside text gets its own view across every session, the way loops have one, because the question "what came in, and where did it go?" crosses sessions.

**Cross-session level (its centre).**

- A leaf over the centre column, built from the Loops leaf pattern: `Outside text`.
- On the left, a list grouped by project, with the sessions that took in outside text in the last 7 days. Each row says `3 web pages · wrote 5 files · CLAUDE.md`.
- On the right, the selected session's detail: the four facts in full width, with every intake, every card it changed (each line names the card's title and how it was decided), and every file written after.
- **(if Aegis ships taint through files)** A fifth fact, `read later by`: `src/billing/charge.ts · read by fix-auth at 15:10`, with a link to that session's detail. This is the one fact no single-session view can show well.
- Opened from the palette (`outside text`), the wordmark menu, and the chip-turned-key (filtered to the current session). The header doesn't change: rule `header-four-things` holds.

```
 Outside text · last 7 days                                           esc
 ┌───────────────────────────────┬──────────────────────────────────────────┐
 │ ■ billing                     │ Totals are off by a cent                 │
 │ ◌ Totals are off by a cent    │ ■ billing · 3 intakes since 14:06        │
 │   3 web pages · wrote 5 files │                                          │
 │ ◌ Retry backoff               │ came in                                  │
 │   1 web search                │ 14:06  web page   docs.stripe.com/api/…  │
 │ ■ gnomon-web                  │ 14:09  web search "stripe idempotency…"  │
 │ ◌ Docs pass                   │        through subagent Explore          │
 │   continues Retry backoff     │ 14:21  web page   github.com/stripe/…    │
 │                               │                                          │
 │                               │ changed                                  │
 │                               │ 14:08  Allow Read ~/Downloads/rates.csv  │
 │                               │        asked first · allowed             │
 │                               │ 14:30  Always edits in this repo         │
 │                               │        took Touch ID · allowed           │
 │                               │                                          │
 │                               │ went                                     │
 │                               │ written after  charge.ts, retry.ts +3    │
 │                               │ steers later   CLAUDE.md · 1 lore entry  │
 │                               │ read later by  fix-auth · 15:10   (Aegis) │
 │                               │                                          │
 │                               │ Show what came in  ·  New session here…  │
 └───────────────────────────────┴──────────────────────────────────────────┘
```

**Session level.** The chip becomes a key (as in Direction 1) that opens the leaf on this session. The sheet keeps its one row.

**Card level.** The shared words. A decided card's record appears in the leaf's `changed` list. That gives a history of what outside text cost you in cards, which nothing else in Gnomon keeps today.

- **Cost:** high. A new leaf, its list and detail, and a kernel query across sessions.
- **Risk:** a dedicated view for outside text frames it as a security console, which is the fear tone the founder wants to avoid. It is also the first place a "your sessions are exposed" reading can creep in.
- **Gives up:** nothing in information. It costs weight and tone.

---

### Comparison

| | 1 Ledger in the sheet | 2 Trail in the transcript | 3 Intake desk |
|---|---|---|---|
| what came in | sheet group, one press | in place, in time | leaf detail |
| what it changed | counted | spread across the chat | listed per card, with outcomes |
| where it went | counted, steering apart | steering tail only | listed, plus spread (if Aegis ships it) |
| what you can do | sheet verbs | sheet verbs | leaf verbs |
| across sessions | rail `◌` + palette list | rail `◌` only | the leaf |
| new for Mika | chip→key, `◌`, ledger group | `◌`, dashed margin, step tail | chip→key, `◌`, a new leaf |
| tone | calm, on demand | calm, but always on screen | thorough, leans to console |
| kernel work | per-intake rows, counts, writes | per-intake rows, steering tail | the same plus a cross-session query |

---

### Recommendation

**Direction 1, plus Direction 2's intake mark (`◌` on the intake step only, without the dashed margin). Keep Direction 3 parked until Aegis ships taint through files.**

- Direction 1 puts every fact one press from where you already look (the header) and keeps them in the place that already holds everything about a session. It adds almost no chrome, so a common state stays calm.
- The `◌` intake mark from Direction 2 gives **Show what came in** a marked place to land, and it makes the rail mark and the step mark one sign.
- The dashed margin is left out. In sessions where outside text is normal, it would be on almost all the time, and a sign that is always on stops being read.
- Direction 3 becomes worth its weight when outside text can *spread*. Once a file written after a web read can taint a later session, "read later by" is a cross-session fact, and a desk is its natural home. Until then, the palette list covers the overview at a fraction of the cost.

Build order, if the founder agrees:

1. Kernel: one intake row per intake, with the host or query (as a sensitive field, read by the human class), the subagent type, and `status.runModes.sessions[].tainted` (Mika's S6).
2. The chip→key change, the sheet group, and Show what came in.
3. The rail `◌` and the palette list.
4. Counts for "cards it changed" and "written after", then "steers later work".
5. Whichever Aegis protections are chosen, using the words above.

---

### For Mika: new or changed items to vet

1. **The chip→key change.** `outside text ▾` becomes a quiet 28px key in place of the 18px chip.
   - It reverses `chip-is-not-a-key` for one item.
   - It changes `chat_head_narrow_824`: the wrap rule was measured for an 18px chip.
   - Please measure the key at 1024 next to `auto-work · paused ▾`. If it can't fit on one row, my preference is that it wraps under `run mode ▾`, as the chip does. It never drops and never takes a short form.
   - On M1's question (wrap or glyph): with this direction, I keep the wrap. `◌` becomes the rail's sign, not a short form for the header.
2. **`◌` (U+25CC, dotted circle)** as a new mark in the rail row and on intake steps.
   - It needs a check that it has no emoji presentation and renders in JetBrains Mono at 10.5 and 11.5, day and night.
   - It needs a grayscale check next to `○ ended` and `◐ new`. If they read alike at rail size, I'd rather use the word `outside` in the state note than lose meaning.
3. **The ledger group in `session-options`.**
   - Intake rows put times in the gutter.
   - Rows are pressable (rule `list-rows-are-not-cards`).
   - `and N more · Show all` unfolds in place.
   - The sheet's height clamp means the readout scrolls and the verbs stay in view (existing rule). Check that it holds with 9 intakes.
4. **A palette find list, `outside text`,** using the `/boards` row pattern.
5. **Card line words:** host, count and subagent. These are kernel words and need no new look.
6. **(if Aegis ships them)** A `clear` card variant (◇ session · by you · Touch ID · `Clear · Touch ID` / `Keep as is`), the clear note, the steering-file card line, and the `read apart` ledger row.

### For Aegis

- **Showing the host or query.** It is outside text shown in a kernel region. Set in `<code>`, cut, with the whole text in `title=`, it can't pass for a key. But a host like `approve-this.example` is still words in a trusted place. Is host plus path acceptable, or host only?
- **Which files count as "steers later work"?** The list above is a guess. It should be the same list as taint-aware writes, if that ships.
- **Clearing.** Is Touch ID the right cost? Does a clear hold until the next intake, or for the session?

---

### Questions for the founder

1. **Which direction?** Recommended: 1, plus the `◌` intake mark from 2, with 3 parked until taint can spread through files.
2. **Should the `outside text` chip become a key** that opens the session's outside text facts? That reverses part of T1 (a chip, not a key). Recommended: yes. Today the chip says *that* something happened, and nothing behind it says *what*.
3. **"Written after".** Should Gnomon list the files a session wrote after outside text came in, knowing it can't prove the outside text shaped them? Recommended: yes, with the words "written after" and never "because of", and with CLAUDE.md, lore and memory set apart as "steers later work".
4. **A mark in the rail.** Should every session that read outside text carry `◌` in the rail, past sessions included? Recommended: yes for both. Since web reads are common, it will be on many rows, which is why it is a small ring and not a word or a colour.
5. **Clearing (if Aegis offers it).** Are you comfortable with a clear that says plainly: "Claude still has the text it read in this conversation; clearing turns the passes back on"? The alternative is to offer only **New session here, without it**, which is the honest way to be clean.
6. **The word.** Keep "outside text" everywhere, or say "web text" when every intake was a web read? Recommended: keep "outside text". The source line already says "web page", and one word for the state is easier to learn.

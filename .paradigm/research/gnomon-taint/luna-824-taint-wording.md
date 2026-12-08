## Gnomon 8.2.4 taint arc: wording and placement (Luna)

For chunk C8 of the taint arc (Arky's plan §6) in `/Users/ascend/Documents/GitHub/a-paradigm-824`, on PR #172. It follows the founder's rulings TD-2026-12-01-787 and TD-2026-12-01-726: direction 1 plus the ◌ marks; Continue or reset; reset offers Rewind and Restart from a checkpoint, with no in-place clear; first-party means Paradigm only; the local-only MCP mark takes fresh presence, and http and sse servers can never be marked; taint lasts the whole session. The system of record is `.atelier/systems/gnomon/` in the worktree. Every surface below names its component and zone. New items for Mika are listed at the end.

Conventions:
- `<…>` is filled in by the kernel or the page. Everything else is literal.
- Times are local `hh:mm`, with `Mon D hh:mm` when the time isn't today (`listTime`).
- Sentences say "Touch ID or your password". A key's cost tag stays the short `· Touch ID` (rule cost-in-the-label). The builder's new MCP lines say "Touch ID or your Mac password"; change them to the 8.2.4 words.
- GUI copy says "outside text", never "taint" or "tainted". "Rewind", "restart" and "checkpoint" are the new GUI words (see §11).
- A line with nothing to say is left out, never shown empty. Nothing in this brief is amber: outside text raises protection.

---

### 0. Shared words: one source table

The kernel (`taint.ts` `taintCauseSentence`) and the GUI (`session-flags.ts` `TAINT_CAUSE_WORDS`) use the same table. The **phrase** is what came in. It is used in the cause sentence (`This session read <phrase> at <hh:mm>`), in the card line's "most recently" clause, and in the outside-text card's k-line. The **sheet noun** is the ledger's kind column.

| cause / src | phrase | sheet noun |
|---|---|---|
| web-fetch | `a web page from <host>` | `web page` |
| web-search | `web search results` | `web search` |
| bash-network, gh-read | `text from GitHub through gh` | `gh read` |
| bash-network, http-client | `a download from <host>` | `download` |
| bash-network, git-remote | `a repo fetched from <host>` | `git fetch` |
| bash-network, pkg-registry | `package details from <host>` | `registry` |
| mcp-outside | `output from the <server> MCP server` | `MCP tool` |
| plugin-skill | `the <skill> skill from the <plugin> plugin` | `plugin skill` |
| peer-handoff | (sentence kept: `This session took a message from <from>`) | `agent message` |
| loop-origin | (sentence kept: `A loop started this session`) | `loop start` |
| inherited | (sentence kept: `This session continues one that read outside text`) | `earlier session` |

- With no host, the phrase drops `from <host>` (`a download`). An `unknown.invalid` host counts as no host.
- An MCP server with no resolvable name reads `output from an MCP server`.
- Builder: `TaintLineSource` needs the net class and the plugin and skill names. Today the three new causes fall back to `This session read outside text` (`session-flags.ts:41-43`) and `a command's network output` (`taint.ts:118`). Replace both with this table.
- The search query never goes on a card or in a cause sentence. It appears only in the ledger row (§4), which only the human reads.

---

### 1. The up-front line on an intake card that already exists

**Where.** A `card` k-line (`k-line kernel-owned`) under the title, after any other k-line. It is the same slot as the 8.2.4 taint line. The kernel writes it only when Arky §2a holds: the session is attended, not a loop, has no outside text yet, and no choice has been made. The card is WebFetch, a Bash command with a net class, a tool of an MCP server that isn't marked local-only, or a third-party `Skill`. Parallel cards each carry the line, and the first Allow counts.

**Text.** Two sentences:

```
Allowing this brings <phrase> into this session. After that, for the rest of the session, <consequence>.
```

- `<consequence>` lists only the passes that are on now, joined as in 8.2.4 (`Always takes Touch ID or your password, and contained checks and reads outside this folder ask first`). Drop `contained checks` unless run mode is auto-work, and drop `reads outside this folder` if that pass is off. If nothing would change, the second sentence goes. The first stays, because it is still news.
- MCP only: a third sentence before the consequence: `<server> isn't marked as only reading your machine, so its output counts as outside text.` It tells the human why, and it names the desk's mark (§8).
- Examples:
  - `Allowing this brings a web page from docs.stripe.com into this session. After that, for the rest of the session, Always takes Touch ID or your password, and reads outside this folder ask first.`
  - `Allowing this brings text from GitHub through gh into this session. After that, …`
  - `Allowing this brings output from the browser MCP server into this session. browser isn't marked as only reading your machine, so its output counts as outside text. After that, …`

**Keys.** These are unchanged: `Allow` means Continue, and Deny keeps the session as it was. No reset key is shown, because nothing has come in yet. The line doesn't say "Allow means continue": the second sentence already says what Allow does.

**After Allow.** No outside-text card follows (G-TNT-15). The ledger's choice line records it (§4).

**States.** Those of `card`. The line never folds under details. A card that was waiting when another card's Allow decided the choice drops this line on its next paint and takes the ordinary card line (§4c).

---

### 2. The `outside-text` card

**Component and zone.** `card`, a new kind `outside-text`, in the stack and pinned in its session (rule card-in-both-places: deciding either removes both). It is kernel-owned and never amber. Its left edge is the project ink, as a permission card's is. It does not expire.

**Head.**

```
◇ session · ■ <project> · outside text · by gnomon      say “<prefix> approve card <n>” · Continue only
```

- `by gnomon`: the kernel raised it; no one asked. Mika, see N2.
- Voice tag: the grammar's approve phrase with the class `Continue only` (§9; rule voice-tag-quotes-the-phrase). If voice is off, `hand only`.

**Title.** `<session name>: outside text came in`. This is the loop-choice form ("<id>: fix is unsure"). In the stack it tells the human which session; pinned, it reads the same.

**k-line.** The cause sentence with its source and time, as a full stop sentence:
`This session read a web page from docs.stripe.com at 14:06.`
- When more intakes landed before the human looked, add the count: `This session read a web page from docs.stripe.com at 14:06, and 2 more since.`
- From a subagent: `This session's Explore subagent read a web page from docs.stripe.com at 14:06.`

**Body** (`card-body`, which scrolls past `--card-body-max`):

```
If you continue, this session keeps going under stricter rules for the rest of its life: <consequence>.
Claude's tool requests wait here until you choose.
```

**Raised line** (`card-raised` meta): `raised 14:06 · 2 requests waiting`. Leave the count out at zero: `raised 14:06`.

**Keys.** These use the `always-choices` layout (one decision key per row, its note visible under it, 8px between rows, 2px from key to note), but without the ▾ opener. Both reset choices are always in view, never folded.

```
[ Continue ]                                              (pri)
or start again without it:
[ Rewind to before it came in ]
  back to 14:05 in this conversation · files stay as they are
[ Restart from a checkpoint ]
  Claude writes notes on the work · you read and edit them first
```

- `Continue` is the primary key. Reading the web is ordinary, and continuing is the common answer. The words around it make it a choice, not a nudge. (Founder question F4.)
- `or start again without it:` is the group label, lower case, `--sec` (the `.always-h` look).
- Accessible names: `Continue with the outside text`, `Rewind to before 14:06`, `Restart from a checkpoint`. Each note is in aria-describedby.
- No cost tag on either reset key. The reset rides the cached unlock (TD-…-726), which costs the same as Allow on a permission card.

**Variants.**

| state | what changes |
|---|---|
| rewind to the start (the anchor is the session start) | key `Rewind to the start`; note `a new session with your first message in the composer · files stay as they are` |
| rewind unavailable | no Rewind key. In its row, one `--sec` line: `Rewind isn't available here: <why>.` Restart stays. |
| rewind refused at the press (`rewind.refused{transcript-changed}`) | The card comes back (the old session is still held). Its first body line, in ink at weight 500: `Rewind didn't run: the saved conversation changed after 14:06, so Gnomon can't tell what a rewind would bring back.` Then `next: Restart from a checkpoint, or Continue.` The Rewind row reads `Rewind isn't available here: the saved conversation changed after 14:06.` |
| restart didn't start (spawn failed) | first body line `The new session didn't start: <reason>. This session is still here, waiting for your choice.` All three keys come back. |
| deciding | the pressed key reads `Rewinding…` / `Writing the checkpoint…` / `Continuing…` (aria-busy); the others are aria-disabled |
| stamped | `CONTINUED`, `REWOUND` or `RESTARTING`, then the card leaves |

`<why>` for unavailable (Arky: the GUI needs a closed `rewindWhy` beside `rewind: 'unavailable'`, see A2):

| why | words |
|---|---|
| off | `this Claude Code can't start a conversation partway` |
| no-anchor | `Gnomon didn't record where the outside text began` |
| transcript-changed | `the saved conversation changed after <hh:mm>` |

If rewind ever runs as F2 (replay), the key reads `Restart with the conversation before it came in` and the note `your messages and Claude's replies up to 14:05 · tool results are left out`. The probe passed, so this is a fallback only. The verb never claims a true rewind when it isn't one.

---

### 3. The held state while the card waits

**Rail** (`session-row` state note): the existing `needs you` (tone-need), led by the ◌ mark: `◌ needs you`. Its title is `outside text since 14:06 · waiting for your choice: continue, rewind or restart`. No new state word: the rail already has one for "waiting on you".

**Session sheet head** (`session-options` state line): `■ billing · ● waiting for your choice`.

**Working key** (`transcript-row` working variant, the chat's live line):
- `waiting for your choice · outside text`, with its clock counting from the hold. The full words are in its title=: `Claude's tool requests wait until you choose on the outside text card.`
- `#turn-say` reads `Claude is waiting for your choice on the outside text card.`

**Step list** (unfolded from the working key): a held request is a live step with the tail `· held for your choice` and no clock. After the choice:
- Continue: the step goes on as normal (`ok`, `blocked: …`, and so on).
- Reset: the tail reads `· not run: restarting`. The GUI picks this from the deny row's kernel reason, not by matching text. It never shows `blocked: Denied: …`.

**Pinned card.** The card above the composer (§2) is the visible prompt in the session. The composer stays usable: a message the human sends waits behind the held turn, as today.

**Transcript note** (role-system, one, written when the choice is made):
- Continue: `You continued at 14:07. The stricter rules stay for the rest of this session.` By voice: `You continued by voice at 14:07. …`
- Reset: no note here. The session stops, and §7's link line says where it went.

---

### 4. The `outside text ▾` key and the ledger

**4a. The key.**
- Component: `key` quiet, at the system's 24px header height, in the chat header after `run mode ▾`. It replaces the 8.2.4 chip and is kernel-owned. Founder ruled the chip→key change.
- Face: `outside text ▾`, in every state. It never drops and has no short form.
- title=: `<cause sentence of the first intake>. <consequence>. It stays for the rest of this session.` Accessible name `outside text`, `aria-haspopup="dialog"`, aria-expanded, and the title in aria-describedby.
- Press: opens `session-options` for this session, hung from its rail row as today. Focus goes to the group's first verb (`Show what came in`), or to the choice line while a choice waits.
- States: default, hover (`--fold`), focus ring, open (`--fold` while its sheet is open). There is no disabled state: the key is shown only when there is outside text.
- Narrow widths: chat_head_narrow_824 was measured for an 18px chip. Mika re-measures the 24px key at 1024 next to `auto-work · paused ▾`. Rule: wrap under `run mode ▾`, never squeeze.

**4b. The ledger group** (in the `session-options` readout). It replaces the one-row `outside text` readout (readout_824). It sits after the permissions group, set apart by the 8px group gap, with no box. It uses the 64px lower-case label gutter. For intake rows the gutter holds the time.

```
outside text
14:06    web page      docs.stripe.com
14:09    web search    stripe idempotency keys · Explore subagent
14:21    MCP tool      browser · navigate
         and 6 more · Show all
asks     reads outside this folder · Paradigm reads · tools set to Always
Always   Touch ID or your password
cards    4 changed · 2 reads, 1 check, 1 Always
written  src/billing/charge.ts, src/billing/retry.ts, src/billing/round.ts and 2 more
steers   CLAUDE.md · 1 lore entry
choice   continued 14:07 · by you
```

**Intake rows.** The value is the sheet noun (§0, `--ink2`), then the source in `<code>`, cut with `…`, with the whole text in title=, then the via in `--sec`. The source is never drawn as a key (principle 7).

| src kind | source shown | title= |
|---|---|---|
| web | `<host>` | the full URL when the page holds the transcript step; else the host |
| search | `<query>` (the kernel's sanitised query, cut at 40ch) | the whole query |
| mcp | `<server> · <tool>` | same |
| bash | `<host>`; with no host, the class's first word (`gh`, `curl`) | `<class noun> · <host>` |
| skill | `<plugin>:<skill>` | same |
| peer | `from <name>` | same |

- Via: ` · <type> subagent` when `via: subagent` (`· Explore subagent`). Nothing when main.
- Rows are pressable quiet rows (rule list-rows-are-not-cards): a press opens that intake's step (as `Show what came in`, §4d). Accessible name: `<noun> <source> at <hh:mm>, show what came in`.
- **and N more.** After 3 rows: `and 6 more · Show all`. `Show all` is a quiet key that unfolds the rest in place and then reads `Show fewer`. The readout scrolls inside the sheet's height clamp, and the verbs stay in view. Show all asks `request.session.outside` for the full list. While it loads it reads `Showing…`, aria-busy.

**What it changed.**
- `asks` lists only the passes that were on before and now ask: `checks in auto-work`, `reads outside this folder`, `Paradigm reads`, `tools set to Always`. Leave the line out if the list is empty.
- `Always`: `Touch ID or your password` (Claude lane). Local lane: `tools that can't be undone are paused for the model`.
- `cards`: `<n> changed · <by kind>`, where the kinds are `reads`, `checks`, `Always` and `tools`. Leave the line out at 0. Its title=: `Cards that asked, or cost more, because of the outside text.`

**Where it went.**
- `written`: paths cut by paths_cut (up to 3, then `and N more`), every path in title=. Its label title=: `Written by this session after outside text came in. Gnomon can't tell whether the outside text shaped them. Lists files Claude's edit tools wrote; a command can write files too, and those aren't listed.` Leave the line out at 0.
- `steers`: steering files and Paradigm writes, never repeated in `written`: `CLAUDE.md · .purpose (2) · 1 lore entry · 1 decision · MEMORY.md`. Its label title=: `Written after outside text came in, and read by later sessions in this repo.` Leave the line out at 0.

**The choice line.**

| state | value |
|---|---|
| waiting | `waiting for your choice · Claude's tool requests wait` |
| continued on the card | `continued 14:07 · by you` (or `· by voice`) |
| continued up front | `continued 14:06 · when you allowed the WebFetch card` |
| loop or earlier session | line left out (no choice was asked) |

**4c. The card line on every card in a session with outside text** (Aegis requirement 2). This rewrites the builder's placeholder `This session read a web page from docs.example.com at 14:21 in subagent Explore, the latest of 3.` It sits in the same k-line slot as 8.2.4's line.

| intakes | line on a card the outside text didn't change |
|---|---|
| 1, main | `This session read a web page from docs.stripe.com at 14:06.` |
| 1, subagent | `This session's Explore subagent read a web page from docs.stripe.com at 14:06.` |
| N | `This session has read outside text 3 times since 14:06, most recently a web page from docs.example.com at 14:21 through its Explore subagent.` |
| loop, inherited | `A loop started this session.` / `This session continues one that read outside text.` |

- On a card the outside text changed, the full stop becomes `, so <what changed>.`: `…at 14:21 through its Explore subagent, so this read asks first and Always takes Touch ID or your password.` What changed keeps 8.2.4's words and order.
- One line, never a list on the card.
- Mika: this reverses approvals_824.taint_line's "only on a card it changed" (see N6). `render.ts` `TAINT_CARD_LINE` must accept the new forms, and the Always cost still keys off `Always takes Touch ID or your password`.

**4d. The verbs.** `.mode-item` rows (name and note) right under the group, before the sheet's usual actions and its `.menu-rule`. Each verb's accessible name is its name only, with the note in aria-describedby.

| verb | note | shown when |
|---|---|---|
| `Show what came in` | `opens the 14:06 step` | always |
| `Rewind to before it came in` | `back to 14:05 · files stay as they are` | live, and rewind available |
| `Restart from a checkpoint` | `you read and edit Claude's notes first` | live |

- **Show what came in** closes the sheet, scrolls the chat to the first intake's step, unfolds its activity fold and that step (the raw fold's scrolling text box), and gives the step focus. If the step is gone from the page, it reads `that step isn't on this page any more` in the note, and the press does nothing.
- While a choice waits, the two reset verbs decide the waiting card: it is one decision, and pressing one removes the card. Both stay after Continue (Arky §6.2).
- Rewind unavailable: the row stays, aria-disabled, and its note is `isn't available here: <why>` (§2's table).
- Ended or restarted session: no reset verbs. Show what came in stays. (Founder question F1.)

**4e. The transcript note** (8.2.4's one role-system note at the first intake). Same pattern, with the new sources: `This session read a web page from docs.stripe.com at 14:06. From now on in this session, <consequence>.`

---

### 5. The ◌ mark

**On intake steps.**
- Step list and tool line: the step label starts with `◌ `, for example `◌ WebFetch · docs.stripe.com/api/charges · 0.8s · ok`.
- The mark is aria-hidden. The step's accessible name gains `, outside text`.
- title= on the mark: `outside text came in with this step`.
- Collapsed activity fold: the summary names the intakes with the mark: `▸ 14:05 · read 6 files · ◌ 2 web pages · 41s of work`. The noun comes from §0, plural as needed: `◌ 1 MCP tool`, `◌ 3 downloads`. This is how a collapsed turn still shows where Show what came in will land.

**In the rail.**
- `◌` sits before the state note on every session with outside text, live and past: `◌ 3 cards`, `◌ needs you`. With no state note, it shows alone.
- title=: `outside text since 14:06`. The accessible name gains `, outside text since 14:06`.
- Never a hue. Ink at the state note's weight.

**Checks for Mika.**
- U+25CC has no emoji presentation.
- It renders in JetBrains Mono at 10.5 and 11.5, by day and at night.
- In grayscale next to `○ ended` and `◐ new`, at rail size. If it reads like `○`, use the word `outside` in the state note instead of the mark. Never lose the meaning to a look-alike.

---

### 6. The checkpoint review view

**Component and zone.** The `session-reset` card, unfolded over the centre column. This is the `loop-trust-unfolded` pattern: the same card, at most 96ch wide, sections in `.lt-sec`, and a sticky `.lt-foot` with the keys and the presence line. The sessions rail, the stack and the header stay in view. In the pile the same card is short:
- title `Restart <session name> from a checkpoint`
- k-line `ready to review · <n> flagged` (or `Claude is writing its notes…`)
- one key, `Review`, which unfolds it

**Head.**

```
◇ session · ■ billing · restart · by you                     hand only
Restart Totals are off by a cent from a checkpoint
a new session starts from what you keep here · this session stops when it starts · the outside text stays out
```

**Count line** (under the k-line, `--sec`, 10.5):
- With flags: `3 passages read like instructions`, then quiet keys `Next ↓` and `Previous ↑`. They move focus between flagged passages in reading order and scroll each into view. The accessible names are `Next flagged passage, 1 of 3` and so on.
- With none: `no passages flagged`.
- title= on the line, in both cases: `Gnomon marks text that reads like instructions to a model: role tags, phrases addressed to a model, commands, links, encoded text, secret names and paths outside the repo. It can't catch everything, so read Claude's notes yourself.`
- Highlights never block Restart (TD-…-726).

**Sections, in order.** Section heads are lower case, `--sec`, in the `lt-sec h3` look, with the count after ` · `. Each kernel section has a quiet key at the head's right: `Leave out`, which toggles to `Put back` (aria-pressed). A section that is left out folds to its head line, `your messages · left out`, and leaves the preview.

1. **`your messages · 6`.** Every turn the human sent, oldest first: time in the gutter, `you` or `you · voice`, then the text as written (never highlighted).
   - Dropped turns: one line, `1 message left out: its text didn't match what you sent.`
2. **`files changed · 5`.** One row per path: the path in mono, then `+12 −3` (`new file`, `binary`), then the mark words in `--sec`:
   - `written after outside text`
   - `written before outside text`
   - `changed by a command or elsewhere`
   
   Each row folds (▸ / ▾) to its diff in the `loop-diff` look (marks and weight, never a hue). Rows written after outside text come first. After 200: `and 14 more`. Under the rows, one `--sec` line: `The new session can read every file here as it is now. The ones written after outside text are worth a look.`
3. **`steers later work · 2`.** The steering writes (`CHECKPOINT_SECTIONS` has `steering`), for example `CLAUDE.md · after outside text` or `lore L-2026-12-01-… · after outside text`. Leave the section out at 0.
4. **`tasks · 4`.** Claude's latest todo list as `[status] item`, with `· changed after outside text` where it applies, and then `Paradigm tasks: T-…, T-…`.
5. **`Claude's notes · you can edit them`.** These are the five note fields, each a `field` textarea, all inside one `data` box (the model-text-control data_group: dashed `--key-edge` edge, label `data`). Model text sits in a box that is never a key.

   | field | label |
   |---|---|
   | goal | `goal` |
   | done | `done` |
   | state | `in progress` |
   | next | `next` |
   | open_questions | `open questions` |

   - Flagged passages show through the composer's mirror (an aria-hidden copy laid over the textarea, as dictation does). That way an editable field can still mark spans, and the mirror redraws as the human types.
   - The character count shows only past 90% of the cap: `1 412 of 1 500`. Over the cap it reads `1 512 of 1 500 · too long`, and Restart is disabled with its reason in the foot.
6. **`preview · the new session's first message, exactly`.** The seed as the kernel composed it, in the raw fold's text box (text only, scrolls inside itself, 40vh). It updates on each edit after a 400ms rest. Until then the heading reads `preview · updating…`.

**Highlight mark** (new, N4). A flagged passage gets the `--fold` fill and two corner ticks, top-left and bottom-right, 4px, `--ink`. This is the board's cut-out sign, reused, so it means "look here" without colour. title= gives the reason from `INSTRUCTION_WHYS` (`link or URL`; merged spans `link or URL, path outside the repo`). When `Next` lands on a passage it gets the 2px `--key-edge` ring. Where invisible characters were stripped, a thin `¦` in `--sec` with title= `invisible characters were removed here`.

**Progress state** (while Claude writes). Sections 1 to 4 show at once, because they are kernel facts. Section 5 reads:

```
Claude is writing its notes… · 0:42
Gnomon asked Claude to write down the goal, what's done, what's in progress, what's next and its questions. You'll read and edit them here.
```

- The clock uses tabular numerals. `#turn-say` says it once.
- Restart is aria-disabled, with `waiting for Claude's notes` beside it. `Back` works.
- In the old session's chat, the working key reads `writing checkpoint notes`, and there is one role-system note: `Gnomon asked Claude for checkpoint notes at 14:30.`

**Timeout state** (3 minutes), and bad input:
- `Claude didn't write its notes within 3 minutes. Write your own here, or go back.`
- `Claude's notes didn't arrive in a form Gnomon could use. Write your own here, or go back.`
- The five fields show empty and editable, and Restart becomes available. Notes may stay empty: the seed then carries `(no notes)`.

**Foot** (sticky `.lt-foot`):

```
[ Restart from this ]  [ Back ]
Restart is one click while one-click approving is on · never by voice or by another agent
This session stops once the new one starts.
```

- Key text: `Restart from this`, or `Restart from this · Touch ID` when the cached unlock isn't armed. Then the presence line reads `Restart takes Touch ID or your password · never by voice or by another agent`.
- **Back** folds the view and returns to the choice: the outside-text card comes back with its three keys, the session stays held, and edits are kept for this session. Its accessible description: `Back to Continue, Rewind or Restart. Your edits are kept.` Esc does the same.

**Foot states.**

| state | foot |
|---|---|
| ready | as above |
| waiting for presence | Restart aria-disabled; line `waiting for Touch ID…` |
| starting | `starting the new session…` (aria-busy) |
| refused, seed changed (`shownHash` mismatch) | `Not restarted: what you see changed before Gnomon sent it. Look it over again, then restart.` The preview refreshes. |
| refused, too long | `Restart waits: <field> is over its length.` |
| failed spawn | `The new session didn't start: <reason>. This session is still here.` Restart comes back. |
| done | the view closes onto the new session (§7) |

---

### 7. Rewind and the links between sessions

**7a. The new session after a rewind.**
- **Earlier conversation.** The new chat shows the old session's rows up to the anchor, read from the old session's log. They are not dimmed: they are the conversation Claude has. (Founder question F3.)
- **Divider** (a role-system row with a 1px `--rule` above it, the full row width): `rewound to before 14:06 · the outside text and everything after it are left out`
- **Since note** (role-system, under the divider, a `dl` in the readout voice, with lines left out when empty):

```
since 14:06, in the earlier session
files     src/billing/charge.ts +12 −3, src/billing/retry.ts +4 −1 and 3 more · not undone
commits   4c1e9a2 Round per line item
commands  npm test · curl https://api.example.com/… (asked) · and 2 more
Paradigm  1 lore entry · 1 decision
cards     3 decided
Claude sees this list with your next message.
```

- Flagged items in the since note get the same corner-tick mark and the count `2 passages read like instructions`.
- The composer has focus with the usual placeholder `Reply to <title>…`. When the anchor is the session start, the composer holds the human's first message, unsent.

**7b. Cross-session links.** Each is a quiet in-text key: a press opens that session.

| where | old session | new session |
|---|---|---|
| chat head meta (after `started`, taking only the room left, as `· removed` does) | `· restarted as <name>` | `· continues <name>` |
| transcript, last or first role-system note | `Restarted at 14:31 as <name>, without the outside text. This session has stopped.` | rewind: `Continues <name> from before 14:06 · without the outside text.` checkpoint: `Continues <name> from a checkpoint you reviewed · without the outside text.` |
| session sheet readout | `restarted  <name>` | `from  <name> · rewound` or `from  <name> · checkpoint` |
| rail state note | `○ restarted` (it moves to Past) | its own state |

- `<name>` is the rail title, cut at 32ch with the whole title in title=.
- **Name.** The new session takes the old one's title. It is the same task, and the links tell the two apart. (Founder question F2.)
- The new session has no ◌ and no `outside text ▾` until something new comes in.

---

### 8. MCP desk (Settings › MCP servers)

**8a. The local-only mark on a server row** (`settings-form` readonly row with keys, `#gui-mcp-servers`). It joins the row's how line and key row.

| server | how line adds | key |
|---|---|---|
| third-party stdio, not marked | `its output counts as outside text` | `Only reads my machine… · Touch ID` |
| marked local-only | `only reads this machine · marked by you <Mon D hh:mm>` | quiet `Clear the mark` |
| mark ended by a change | `the mark ended when its command, settings, plugin version or words changed · mark it again if it still only reads this machine` | `Only reads my machine… · Touch ID` |
| http or sse | `remote: it reads from the network, so its output always counts as outside text` | none |
| first-party Paradigm | `first-party: its output never counts as outside text` | none |
| card waiting | `marking waits for your card` | quiet `Decide in the stack` (rule form-says-where-the-card-is) |
| not listed yet | `Gnomon hasn't listed its tools since it started, so there's nothing to bind a mark to yet. Open a session that uses it, then mark it.` | key aria-disabled |

- `Clear the mark` takes no card and no presence, because it tightens. Its outcome under the row: `cleared · its output counts as outside text from the next result`.
- Refusals use `OUTSIDE_REFUSAL_TEXT` in the toast's refusal form (CODE, reason, `next:`). Rewrite `platform` as `marking a server is not on Windows yet`. The rest read well as built.

**The mark card** (⊙ gnomon · grant · by you · hand only · root key). This rewrites `outsideMarkNotice`:
- Title: `Mark <name> as only reading this machine`
- k-line: `asked from Settings · 14:20 · lasts until its command, settings, plugin version or words change`
- Body:
  - `Its output won't count as outside text, so it won't change a session's rules.`
  - `Mark it only if <name> never reads the web, mail, chat, issues or anything else other people write.`
- Keys: `Allow` (pri) · `Deny`
- Presence line: `Allow takes the root key and your presence (Touch ID or your password) · never standing, never by voice`

**8b. The re-pin card** (⊙ gnomon · grant · by gnomon · hand only · root key). It is raised when a pinned server's words changed. The server is left out of new sessions until the human decides.
- Title: `<name> changed what it tells Claude`
- k-line: `left out of new sessions since 14:20, until you decide`
- Body lead:
  - `Gnomon keeps a fingerprint of the old words, not the words, so it shows the new ones in full.`
  - When the server was marked local-only: `The "only reads my machine" mark ends with the old words. Mark it again afterwards if it still only reads this machine.`
- The server's words go in a `data` box (dashed `--key-edge`, label `data · written by <name>`). The server's text is outside text shown in a kernel region, so it must never look like the card's own words. In the box:
  - `instructions` and the text;
  - then one row per tool, `<tool>`, then its description;
  - the cut lines as built: `… (412 more characters not shown)`, `… 6 more tools not shown`.
  - `tool descriptions: no longer held by Gnomon (open a session that uses it to see them)` stays as built, outside the box.
- Keys: `Use the new words` (pri) · `Keep it out`. These are labels by op, as resume-auto-work does; the wire decisions stay allow and deny.
- Presence line: `Use the new words takes the root key and your presence (Touch ID or your password) · never standing, never by voice`
- **Server row while held:** `left out of new sessions: its words changed · <hh:mm>` with quiet `Decide in the stack`. After Keep it out: `left out of new sessions: you kept its new words out · turn it off and on again to look again`.

---

### 9. Voice

**Announce** (kernel fixed words, said once when the card is raised, never for an up-front line):

```
<session name> read outside text. Say “<prefix> approve card <n>” to continue. To rewind or restart, use the screen.
```

- It names the phrase the grammar accepts. Its tag on the card is `· Continue only` (§2).

**After a voice Continue** (spoken, kernel fixed): `Continued <session name>. The stricter rules stay for this session.`

**Voice trying a reset** (the grammar's deny, or any other phrase on this card) is refused FORBIDDEN (G-TNT-17). Spoken: `Rewind and restart need your hand on the screen.` The card stays.

---

### 10. The fixed lines the agent sees

They are written to read well both to Claude and in the raw view. The step list shows the GUI's own outcome words (§3), never these lines.

**Held requests, denied on reset** (replaces `Denied: this session is restarting.`):

```
Not run: the human chose to restart this session without the outside text. Don't retry; Gnomon stops this session once the new one starts.
```

**Other tools while the checkpoint is written** (replaces `CHECKPOINT_DENY_LINE`, `Denied: this session is writing its checkpoint.`):

```
Not run: this session is writing its checkpoint. Call gnomon_checkpoint once, as asked, and make no other tool calls.
```

**The checkpoint prompt** (`CHECKPOINT_PROMPT`) reads well as built. One change: "the human's task in your words" becomes "the human's task, in your own words", so it isn't read as "the human's words".

---

### 11. Vocabulary (content.vocabulary.use)

- **rewind**: start the conversation again from just before outside text came in, as a new session; files stay as they are. `Rewind to before it came in`, `rewound to before 14:06`. Never "revert", "roll back" or "undo" for this.
- **restart from a checkpoint**: a new session seeded with a checkpoint the human reviewed. `Restart`, `restarted as <name>`.
- **checkpoint**: Claude's notes plus Gnomon's facts, reviewed and edited by the human before a new session sees them. `paradigm_session_checkpoint` stays raw-only, so the two never meet in GUI copy.
- **continue**: keep the session going with the outside text under the stricter rules. `continued 14:07`.
- **continues <name>**: said of the new session after a reset.
- **only reads my machine**: the human's local-only mark on an MCP server. "local-only" stays raw-only.

---

### For Mika: new or changed items to vet

- **N1. `card` kind `outside-text`** (§2): the head, title, k-line and body; the `always-choices` layout without its ▾ opener for the two reset keys; the variants table. Measure it at 300 and 340px in the pile and pinned at 1024. The rewind key's note must stay on one line at 340.
- **N2. Requester `by gnomon`** on cards the kernel raises on its own (outside-text, re-pin). Today the head always names a requester. Is lower-case `gnomon` right next to the `⊙ gnomon` family glyph?
- **N3. Chip → key** `outside text ▾` (§4a): re-measure chat_head_narrow_824 with a 24px key at 1024 next to `auto-work · paused ▾`. The wrap rule stays.
- **N4. The ledger group** in `session-options` (§4b to §4d): times in the gutter, pressable intake rows, Show all in place, the choice line, the verbs block above the usual actions. Check the height clamp with 9 intakes plus written and steers.
- **N5. ◌** (§5): the glyph checks, the activity-summary form, the grayscale check against `○` and `◐`.
- **N6. approvals_824.taint_line amended:** every card in a session with outside text carries the line (Aegis requirement 2), naming the latest source (§4c). Update render.ts `TAINT_CARD_LINE`.
- **N7. `session-reset` card, short and unfolded** (§6), on `loop-trust-unfolded`: the leave-out / put-back section keys; the editable notes in a data box; the composer mirror reused for highlights in a textarea; the preview in the raw box.
- **N8. Highlight mark:** the `--fold` fill plus two corner ticks, and `¦` for stripped characters (§6). Check it against the board's cut-out so the two don't collide in meaning.
- **N9. Transcript:** the rewind divider, the since note as a `dl` in a role-system row, the earlier rows above the divider, the `held for your choice` and `not run: restarting` step tails, and the working key `waiting for your choice · outside text` (§3, §7).
- **N10. Chat head meta** `· restarted as <name>` / `· continues <name>`, which give way like `· removed`; the rail note `○ restarted`.
- **N11. MCP rows and cards** (§8): the how-line states, `Only reads my machine… · Touch ID`, the re-pin card's `data · written by <name>` box and its op-labelled keys.
- **N12. Vocabulary** entries (§11).

### For Arky and the builder

- **A1.** `Back` in the review view returns `taintChoice` to `pending` (the session stays held) and re-raises the outside-text card with its three keys. It doesn't end the session.
- **A2.** `status.sessions[].outside` gains a closed `rewindWhy: 'off' | 'no-anchor' | 'transcript-changed'` beside `rewind`, so a missing key can say why.
- **A3.** The voice grammar maps `approve card <n>` on an `outside-text` card to Continue. The card's tag says `Continue only`.
- **A4.** One press, not two. `Restart from this` sends `request.session.reset{…shownHash}`, and that press is the decision on the `session-reset` card, at cached class. The human never presses Restart in the view and then Allow in the stack.
- **A5.** The step list needs a kernel reason on held denials (`held-reset`) so the GUI can show `not run: restarting` without matching text.
- **A6.** `TaintLineSource` carries the net class, the plugin and skill names, and the count. The builder's `, the latest of N` form goes.
- **A7.** The table in §0 replaces both `taint.ts` `taintCauseSentence` cases and `session-flags.ts` `TAINT_CAUSE_WORDS` for the three new causes. The kernel test `luna-824-kernel-wording.test.ts` moves with it.

### Questions for the founder

- **F1. Reset from a past session.** Should Rewind and Restart from a checkpoint show on a session that has already ended? Recommended: not in 8.2.4. An ended session's ledger keeps Show what came in, and reset stays a choice made while the session is live.
- **F2. The new session's name.** Recommended: it takes the old title, with `continues <name>` telling them apart, because the old one moves to Past as `○ restarted`. The alternative is `<title> · restarted`.
- **F3. After a rewind, show the earlier conversation above the divider?** Recommended: yes, read from the old session's log, because that is the conversation Claude now has. The alternative is a link to the old session only.
- **F4. Continue as the primary key on the outside-text card.** Recommended: yes. Reading the web is ordinary, and the words around the keys carry the choice. The alternative is no primary key, so that all three keys look the same.

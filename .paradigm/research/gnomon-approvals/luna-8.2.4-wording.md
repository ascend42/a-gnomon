## Gnomon 8.2.4 GUI chunk: wording and placement (Luna)

For the Group 3 GUI chunk (A2, B4, C4) in `/Users/ascend/Documents/GitHub/a-paradigm-824`. The system of record is `.atelier/systems/gnomon/`. Every surface uses an existing component in an existing zone; the few amendments this needs are listed at the end for Mika to codify. The wording is ready to build from, and Mika's rendered review comes before merge.

Conventions used below:
- `<cause>`, `<hh:mm>`, `<folder>` and `<paths>` are filled in by the kernel or the page; everything else is literal.
- Sentences say "Touch ID or your password", as the 8.2.3 click-approvals copy does. A key's cost tag stays the system's short `· Touch ID` (rule cost-in-the-label).
- "Protected files" is the GUI word for gate-class files, already used in auto-edits' menu line. "Gate-class" never appears in GUI copy.
- "Contained check" is the GUI noun for a `gnomon_check` run. The tool name appears only in the agent-facing steer and the raw view.

### Open choices for the founder (Luna recommends; build on the recommendation)

- **T1. A taint mark in the header reverses an earlier ruling.** In C6'b2-2 the founder put local-lane taint in "the drawer and one transcript note, not the header" (`core/slash-runs.ts:398`).
  - Recommended: a chip in the chat header, plus the one transcript note. Back then, taint only paused one class of Always rule for one tool kind. Now it changes most cards in the session (Always costs a password; checks and outside reads ask first), so the person needs to see it wherever they look at the session.
  - Alternative: the transcript note and a session sheet row only, with no header chip.
- **T2. Where "auto-work paused" shows.** The rules leave no room for a free banner: the alerts band is for kernel alerts only, and rule notices-by-kind forbids unstyled banners.
  - Recommended: on the run mode key itself (`auto-work · paused ▾`), with the paths and Resume in its menu, plus one transcript note. Run mode is kernel-owned and already the place for "what passes here".
  - Alternative: a ◇ session alert in the stack, with quiet keys Resume and Dismiss. This extends the loop-only `alert` component to sessions. Rule stuck-to-stack suits things that are stuck, and auto-work is not stuck: it falls back to cards.
- **T3. Auto-work when the folder rules it out, on macOS.** The brief says to hide the mode unless it is available.
  - Recommended: hide it off macOS. On macOS, in a folder above strictness L0 or in the home folder, show it disabled with its reason. A disabled control saying why is existing system voice, and it tells the founder why the mode is missing.
  - If he wants it hidden there too, drop the disabled rows below.

---

### 1. Session taint

**1a. Header mark.**
- Component and zone: `chip` (plain: --rule edge, --sec text, 18px, 10.5) in the centre zone's chat header, right after `run mode ▾`. It is kernel-owned: no preset or mod hides it.
- Not amber: taint raises protection, it doesn't lower it. That is the reverse of `Touch ID off`.
- Face, every cause: `outside text`.
- `title=` and an sr-only tail (hover parity, as `#risk` and `Touch ID off` have): `<cause sentence>. <consequence>. It stays for the rest of this session.`
- Narrow widths: the chip never drops and has no short form. The title gives way first, by the chat_head_narrow order. Mika measures it at 1024.
- States: present or absent. It is not a key, so it has no hover look, no focus and no disabled state. Keyboard users get the same facts from the session sheet row (1c).

Cause sentences (one table, used by the chip title, the card line and the transcript note):

| cause | sentence | sheet noun |
|---|---|---|
| web-fetch | This session read a web page at `<hh:mm>` | web page |
| web-search | This session read web search results at `<hh:mm>` | web search |
| peer-handoff | This session took a message from another agent at `<hh:mm>` | agent message |
| loop-origin | A loop started this session | loop start |
| inherited | This session continues one that read outside text | earlier session |
| local-tool-result | This session read a tool's output at `<hh:mm>` | tool output |
| skill-template | This session read a skill's text at `<hh:mm>` | skill text |

Consequence sentence, by lane:
- **Claude:** `Always takes Touch ID or your password, and contained checks and reads outside this folder ask first`
- **Local:** today's line without its cause clause, `Always rules for tools that can't be undone are paused for the model; your / runs are not affected`

**1b. The kernel-written card line.**
- Component: a `card` line in the `k-line kernel-owned` look, placed under the title (after any other k-line, such as git's).
- The kernel writes it, and only on a card that taint changed. A one-off card with no Always that would have asked anyway gets no line, because a reason that changes nothing on the card is a hanging clause.
- Pattern: `<cause sentence>, so <what changed>.`, where "what changed" is one or two of:
  - `Always takes Touch ID or your password` (the card offers Always)
  - `this read asks first` (an outside read or a Paradigm read that would have passed)
  - `this check asks first` (a contained check in auto-work)
- Two changes join with ` and `. Examples:
  - `This session read a web page at 14:06, so this read asks first and Always takes Touch ID or your password.`
  - `A loop started this session, so Always takes Touch ID or your password.`
- Always keys on a tainted card: each choice key adds the cost, `edits in this repo · Touch ID`, as a destructive tool's Always does today. Its accessible name becomes `Always: … · Touch ID`, and its note is unchanged.
- States: every state of `card` (arriving, buried, fanned, held, stamped, leaving, failed). The line is kernel text and never folds under details.

**1c. Session sheet readout.**
- Component: the `session-options` readout, in the permissions group after `run mode`.
- Label `outside text`; value `<sheet noun> · <hh:mm>` (`web page · 14:06`; `loop start`; `earlier session`). The value's `title=` is the full cause sentence.

**1d. Transcript note.**
- Component: `transcript-row` with the kernel's role-system look, which a repo hook can't forge. One note per session, where the taint first happened, for both lanes.
- Text: `<cause sentence>. From now on in this session, <consequence>.`
- For the local lane this replaces today's `TAINT_LINE` note, so a session never shows two notes.

---

### 2. Auto-work in the run mode menu

- Component and zone: `menu` (`.mode-item`: name and note) under `run mode ▾` in the chat header. It is the fourth entry, after auto-edits.
- It is not in the ⇧Tab cycle. That cycle stays manual → ask → auto-edits → manual, so a keystroke never lands on a mode that asks for a password.
- Name: `auto-work`. The header key reads `auto-work ▾`, the same length as `auto-edits ▾`.
- `MODE_HELP['auto-work']`: `as auto-edits, and tests, builds, lint and type checks run with no card · contained: no network, can't change package.json or other protected files`

| state | note shown |
|---|---|
| current | MODE_HELP (the menu's current look) |
| loosen | `<MODE_HELP> · needs Touch ID` |
| loosen, today's grant covers `mode.loosen:auto-work` for this folder | `<MODE_HELP> · today's grant covers it` |
| card pending | header key `auto-work · Touch ID pending ▾` (the existing pattern) |
| disabled, above L0 (T3) | `only at strictness L0 · this folder is at <L1>` |
| disabled, home folder (T3) | `off in your home folder` |
| hover / focus | the menu's --fold fill and inset ring |

Strictness card for entering the mode (`card`, kind strictness):
- Title: `Loosen <folder> to auto-work`.
- Line: `tests, builds, lint and type checks would run with no card, contained: no network, no changes to package.json or other protected files`.
- Keys: Allow · Deny, plus the existing presence line.

Palette (`core/commands.ts`):
- `Mode: auto-work (this folder) · checks run with no card`
- `Mode: auto-work (this session only)`

Folder field: auto-edits already has a home-folder warning (`homeRest`); add `auto-work` to it: `…and auto-edits and auto-work are off here.`

---

### 3. Contained-check card and the Bash steer

**3a. Card.**
- Component: `card`, session-family variant: `◇ session · ■ <project> · permission · by claude`, with the voice tag from the grammar, as for any permission card.
- Title: `Allow contained check <code>npm test</code>`. The code shows the argv the kernel built, so the pm is the lockfile's.
- k-line: `contained: no network, can't change protected files · in <folder-relative cwd>`.
- Why-it-asks line, the kernel's, in the `card-raised` meta line:
  - mode below auto-work: `asks because run mode is <ask>`
  - loop: `asks because a loop started this session`
  - paused: `asks because auto-work is paused: <first path> changed`
  - tainted: no meta line; the 1b line says it.
- Keys: `Allow` (pri) · `Deny`. There is no Always in 8.2.4, and nothing says so.
- States: arriving, buried, fanned, held, stamped, leaving, failed (`failed: the session ended`).
- Its run in the transcript:
  - working key: `contained check · npm test`
  - step-list outcomes: `ok`, `failed (exit N)`, `timed out`
  - refusals use plain words from `work.check{why}`: `busy` reads `another check is running in this folder`, `unavailable` reads `contained checks aren't available on this Mac`.

**3b. Steer line.** The kernel's deny text to the agent. It shows to the person as the step's `blocked: <first line>`, so the first line has to read well to both.
```
Use the gnomon_check tool for this: in auto-work it runs npm test contained, with no card. Bash was not used.
Call gnomon_check with {"command":"test"} instead, and don't run it through Bash again.
```
- The kernel fills in the command words and the JSON from `bashCheckOf`'s input, for example `{"command":"run","script":"lint"}`.
- The steer only applies in auto-work and never on a tainted session.

---

### 4. "Auto-work paused" (recommended form, T2)

**Run mode key** (chat header, kernel-owned): `auto-work · paused ▾`. Under 1040px it reads `auto-work ‖ ▾`, its words in `title=` and the accessible name, following the `edits by rule` narrow pattern.

**Its menu**, top row above the modes (`.mode-item`, name and note):
- name: `resume auto-work`
- note: `paused: <paths> changed · checks ask first until you resume · raises a card`
- for `why: gate-class-edit`, the note leads with `paused: an edit to <path> asked for a card`

Paths:
- repo-relative, in mono;
- up to 3, then `and N more`, for example `package.json, tsconfig.json and 2 more`;
- every path (up to 32) in the row's `title=`.

States:
- default, hover and focus as the menu's;
- `busy · card waiting` while its card is pending, aria-disabled and focusable;
- after Resume is allowed, the key reads `auto-work ▾` again.

**Transcript note** (role-system, one per pause):
- on pause: `auto-work paused: <paths> changed. Contained checks ask first until you resume (run mode menu).`
- on resume: `auto-work resumed. Checks pass with no card again.`

**Resume card** (`card`, ◇ session · permission, by you):
- Title: `Resume auto-work in <session>`.
- k-line: `paused <hh:mm> · <paths> changed`.
- Body: `Checks pass with no card again, against these files as they are now:`, then the paths one per line, cut the same way.
- Keys: `Resume` (pri) · `Keep paused`.
- States: those of `card`.

If the founder picks the stack alert (T2 alternative), the same words move onto the alert:
- head: `◇ session · ■ <project> · alert · <hh:mm>`
- title: `‖ auto-work paused in <session>`
- path line: `<paths> changed · checks ask first`
- quiet keys: `Resume…` and `Dismiss`

---

### 5. Settings › Permissions, click approvals

Component: the `settings-form` rows that already exist (`core/click-approvals.ts` `clickApprovalRows`, row id `click-armed`). Only the readonly and locked rows change.

| state | row |
|---|---|
| armed via `app-identity` | readonly · label `One-click approving` · value `on · signed Gnomon app checked` · how `Gnomon checks that this is the signed Gnomon app each time it starts, so approving is one click with no password. Locking the Mac pauses clicks; unlocking it resumes them.` |
| armed via password (fallback) | readonly · value `on until you quit Gnomon` · how `<UNLOCK_LASTS> Each launch asks for your password once: <reason>.` |
| locked (fallback) | action `One-click approving · locked` · note `Unlock with your password; lasts until you quit Gnomon · <reason>` |

`<reason>` from `wrapper.identity{why}`, with no code shown:

| why | reason |
|---|---|
| no-channel | Gnomon wasn't opened as the app |
| helper-old | the Gnomon helper is out of date · next: update Gnomon |
| dev-identifier | this is a dev build |
| ad-hoc, requirement-failed, runtime-flags, entitlements | this copy isn't the signed Gnomon app |
| pid-mismatch, orphaned, ppid-changed | the app that started Gnomon couldn't be confirmed |
| helper-error | the Gnomon helper didn't answer |

The header `Touch ID off` chip and the arming toast are unchanged. With app identity, no arming toast shows at all.

---

### Amendments for Mika to codify (all proposed; decided_by none until the founder accepts)

1. `card`:
   - a taint line in the k-line look, kernel-written, only when taint changed the card;
   - a tainted Always key carries `· Touch ID`;
   - a contained-check variant (3a);
   - a resume-auto-work variant (4).
2. Centre zone `holds`: the `outside text` chip after `run mode ▾` (T1), and the run mode key's paused state (T2).
3. `session-options` readout: the `outside text` row.
4. `transcript-row` role-system: the taint note (replaces `TAINT_LINE` for the local lane) and the auto-work paused and resumed notes.
5. `content.vocabulary`:
   - run mode adds `auto-work`;
   - new entries `outside text`, `contained check`, `protected files` (GUI for gate-class), and `paused` (auto-work);
   - `gnomon_check` and `gate-class` are raw view, CLI and logs only.
6. `settings-form`: the click-armed row's app-identity state and fallback reasons.

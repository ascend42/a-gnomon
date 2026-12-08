## Gnomon 8.2.5: the auto-work grant opt-in, and sign-off on Mika's 824 wording (Luna)

System: gnomon (`.atelier/systems/gnomon/`). Read-only pass. The only file written is this one. Everything below marked "proposed" waits on atelier-mika's rendered review, and on Aegis where noted.

Code read for this:
- `packages/gnomon-gui/src/core/standing.ts` (grantRequest, shouldOffer)
- `packages/gnomon-gui/src/ui/standing-feed.ts` (the offer toast)
- `packages/gnomon-gui/src/core/modes.ts` (menuEntries, autoWorkOffer, GRANT_COVERS)
- `packages/gnomon-gui/src/ui/app.ts` paintModeMenu
- `packages/gnomon-gui/src/core/settings.ts` (the Today's grant row)
- `packages/gnomon/src/kernel/broker/standing-grant.ts` (request, standingTupleOf, match, the card lines)
- `packages/gnomon-contracts/src/event.ts` (STANDING_TUPLES, STANDING_REPO_TUPLES)
- `packages/gnomon-gui/src/core/{outside,session-flags,net-guard}.ts`, `ui/checkpoint-review.ts`, `core/render.ts`
- Mika's review: `.paradigm/research/gnomon-taint/mika-824-taint-review.md`

---

# Part 1. Auto-work in today's grant (T-2026-12-01-001.1)

## 1.0 The facts the design stands on

- **One password mints a grant.** The grant card is fresh-class, so Allow on it is one presence. The kernel builds its lines (`standing-grant.ts` request).
- **The tuples are fixed when the request is made.** They sit inside the card's contentHash, so neither the card nor the GUI can toggle auto-work afterwards. The opt-in therefore has to happen at the request. The grant card can't carry it.
- **`mode.loosen:auto-work` is scoped to a repo** (STANDING_REPO_TUPLES). It covers a loosen only in a repo the grant names. Session-scope loosens carry `{repo, hsid}`, so they are covered too. A session with no repo is never covered.
- **Some things a grant never covers:**
  - Resume after a pause: the `auto-work.resume` permission card is not a standing tuple.
  - Run with network (`net.run`).
  - The outside-text choice, restarts and file review (NEVER_STANDING_KINDS).
  - Installs, re-pins and gate-class cards.
- **The saving.** Without the opt-in, each entry into auto-work costs a password. With it, the entry is free for the rest of the day. The biggest saving is when auto-work rides on the day's first password, the one the person already pays for the offer. On that path the opt-in costs **zero extra passwords**. That is why the main entry point is the daily offer, with the run mode menu as the one that is always there.
- **Founder and Aegis ruling (standing-feed.ts header):** a toast or menu never decides the grant card. The person decides it at the card, where its lines say what it covers. This design keeps that rule.

## 1.1 Where it is offered: two entry points, one request, one card

**A. The daily offer toast (main path, zero extra passwords).** Today's offer stays as it is: the text, `Make it standing`, and `Not today`. A second, quiet key appears **only when** the focused session's folder could run auto-work. That means all of these hold:
- `autoWorkAvailable(status)`;
- `autoWorkOffer(v).kind === 'shown'` (the folder is at L0 and not home-shaped);
- `v.repo` is set;
- `status.standing.built`.

Both keys file `request.grant.standing` and then focus the grant card in the stack. Neither key decides anything. The second key sends `grantRequest(repo, { autoWork: true })`.

Proposal to the system: the toast today allows **one** key, so this needs the variant `toast.variants.standing-offer` (diff in 1.6). It is not a one-off.

**B. The run mode menu (always there, for later in the day).** A secondary row goes directly under the `auto-work` row, in the existing `.mode-item.scope` look (the same look as `set for this session only instead…`, `stop edits by rule` and `Always rules…`). The menu's anatomy (name, note) and its key-handling rules stay unchanged. The row shows only when the auto-work row is **enabled and its note ends `· needs Touch ID`**. That is:
- auto-work is offered (`shown`);
- the step comes from auto-edits;
- no live grant covers `mode.loosen:auto-work` for this repo;
- `v.repo` is set;
- `status.standing.built`.

From manual or ask, the auto-work row is disabled with its existing reason (`from auto-edits only · choose auto-edits first`) and this row does not show. The daily offer covers that case, because the bundle covers the auto-edits step too.

The row's request depends on whether a grant is already live:
- **No live grant:** `grantRequest(repo, { autoWork: true })`, the whole bundle plus auto-work.
- **A grant is live without auto-work:** a request carrying **only** `mode.loosen:auto-work` and `[repo]`. Builder: add `{ autoWork: true, only: true }` to grantRequest or a sibling `autoWorkGrantRequest(repo)`. This avoids minting a second copy of the whole bundle.

**The grant card itself** (`⊙ gnomon · grant · by you`) stays kernel-composed and unchanged in form. Its words are covered in 1.3.

**Not offered in Settings.** Settings › Today's grant only reports it and says where to ask (string G14). That keeps the entry points to the two moments a person actually wants it.

## 1.2 States

| state | when | menu row (B) | toast key (A) | auto-work row note | Settings › Today's grant |
|---|---|---|---|---|---|
| offered | eligible (1.1), nothing pending | G4 or G5, enabled | G2, shown with the day's offer | `<MODE_HELP> · needs Touch ID` (as now) | off, or on without auto-work |
| asking | request in flight | G6, aria-disabled, still focusable | toast dismissed (as now) | unchanged | unchanged |
| card waiting | `status.standing.pendingCardId` | G7; a press focuses that card (sends no new request: the kernel answers with the same pending card anyway) | not shown | unchanged | `waiting on its card in the stack` (as now) |
| granted | a live grant on this device names `mode.loosen:auto-work` and this repo | **hidden** | not shown | `<MODE_HELP> · today’s grant covers it` (as now, GRANT_COVERS) | G12 |
| granted, one step away | as granted, and this scope's mode is auto-edits | hidden | G8 toast (persistent), one key G9 | as granted | G12 |
| ended | `grant.standing.revoked`, any reason, or past expiresAt | back to offered, if eligible | not until tomorrow's offer | back to `needs Touch ID` | G13 feed line; the row reads off |
| unavailable | not eligible | **hidden, never shown disabled** | not shown | the auto-work row carries the reason, as now: `off in your home folder` / `only at strictness L0 · this folder is at <L>` / `from auto-edits only · choose auto-edits first`; hidden off macOS | as now |
| unavailable, no grants | `status.standing.built` false | hidden | not shown | as now | `not offered by this kernel` |
| refused | the request call throws | row returns to offered | as now | unchanged | toast G11 (fail) |

**Why the row is hidden when unavailable, not disabled.** The auto-work row directly above it already says why auto-work is off. A disabled second row would repeat the reason, or worse, suggest that the grant is what's missing.

**Ended while a folder is in auto-work.** Nothing changes in the folder. The grant only spared the password to enter auto-work, and auto-work stays on. The feed line says so (G13). No copy anywhere may suggest that auto-work stopped.

**More than one live grant.** This can happen when the add-on was minted next to an existing grant. The page shows them as ONE "Today's grant":
- **covers:** the union of the grants' tuples, per repo;
- **uses:** the sum;
- **until:** the earliest expiresAt, which is honest because something ends then;
- **Revoke:** ends all of them in one press. It sends one `request.grant.standing.revoke` per grant, and each is a tighten that needs no presence.

Today `standing-feed.ts` and `settings.ts` read `active[0]` only. That has to change, or the add-on looks as if it replaced the morning's grant.

## 1.3 The words

`<folder>` is the session folder's last path segment, in mono, cut at 24 characters with `…`. The whole path goes in title=. It is the same rule as the loosen card's title. It is never a repo key and never an id fragment (the ruling from S14).

| id | where | final string |
|---|---|---|
| G1 | toast text | unchanged: `Let Gnomon handle today's approvals? One password now: mode switches, "always" rules, voice and same-build restarts then notify you instead of asking, until the screen locks` |
| G2 | toast second key (quiet) | `Also auto-work in <folder>` |
| G2n | its accessible name | `Make it standing, also auto-work in <folder>` |
| G3 | its title= / aria-describedby | `One password now, as Make it standing, and switching <folder> to auto-work then notifies you instead of asking, until the screen locks. It doesn’t switch it now. Auto-work stays contained: no network, no changes to package.json or other protected files.` |
| G4 | menu row, no grant live: name | `auto-work with today’s grant…` |
| G4n | its note | `one password now · switching this folder to auto-work, and the rest of today’s grant, then just notify you until the screen locks` |
| G5 | menu row, grant live without auto-work: name | `add auto-work to today’s grant…` |
| G5n | its note | `one password now · switching this folder to auto-work then just notifies you until the screen locks` |
| G6 | menu row, asking: note | `asking…` |
| G7 | menu row, card waiting: note | `card waiting in the stack` |
| G8 | toast after the grant is minted with auto-work, when this scope is one step away (persistent; it leaves once the folder reaches auto-work or the grant ends) | `Today’s grant is on, with auto-work in <folder>. Switching to it won’t ask for your password.` |
| G9 | its one key | `Switch to auto-work` (a trusted press sends `request.mode.set`; the grant covers it; the existing used toast confirms) |
| G10 | feed line, minted with auto-work (replaces the minted text in that case) | `Today's grant is on (<N> kinds, auto-work in <folder> included) until the screen locks` |
| G10u | feed and toast line on a use, for every repo tuple | `Gnomon switched <folder> to auto-work · no password: today's grant`. The repo maps to a folder name through `status.runModes.sessions[]` (repo → cwd). If it is unknown, `a folder`. Never `…<key>`, so the `in ${short(p.repo)}` in `feedItemOf` goes |
| G11 | toast (fail) when the request is refused | `today's grant was not requested; switching to auto-work still asks for your password` |
| G12 | Settings › Today's grant, covers line, auto-work item | `switched <folder> to auto-work` (one item per granted repo) |
| G13 | feed line on end, by reason | `Today's grant ended: <reason words>`, where `human` = `you revoked it`, `screen-lock` = `the screen locked`, `display-sleep` = `the display slept`, `system-sleep` = `the Mac slept`, `user-switch` = `you switched users`, `helper-exit` = `Gnomon's helper stopped`. When the grant held auto-work, add ` · auto-work stays on where it is; switching to it again asks for your password` |
| G14 | Settings › Today's grant, off state, how | `Offered as “Let Gnomon handle these today” at the first card of the day that needs your password. Auto-work is in it only when you ask: “Also auto-work in <folder>” on that offer, or run mode ▾ › auto-work with today’s grant.` |
| G15 | grant card line for the tuple (**kernel words**: builder with Aegis) | `· switch <folder> to auto-work (its checks stay contained: no network, no protected files)` |
| G16 | grant card scope line (**kernel words**) | `in <folder>[, <folder>…] · this device only`. The kernel can name a folder only if the GUI sends the folder's path, which it accepts and keys. If that can't land in 8.2.5, the card keeps its line as it is. The GUI never adds its own words to a kernel card (M4) |

## 1.4 What it must never say or suggest

- **That it turns auto-work on.** The grant only spares the password for switching. G3 says `It doesn’t switch it now`. Nothing switches until the person picks auto-work (or presses G9).
- **That it widens anything else.** It never extends to credentials, the network, protected files or other folders. Every string names the one folder. The only network wording is auto-work's own containment (`no network`). Never write `full access`, `unlimited`, `everything`, `all folders`, `trusted`, `permission` or `access`.
- **That it covers Resume.** After a pause, Resume still asks, and no grant string mentions resuming. The same holds for `Run with network`, the outside-text choice, restarts, file review, installs and re-pins.
- **That it lasts beyond today.** Every string ends with `until the screen locks`, or names the end.
- **That auto-work stopped when the grant ended** (G13).
- **That the toast or menu decides the card.** The card is always decided at the card.
- **That it is the default.** The auto-work key is never the toast's main key, and it is never preselected (Aegis 8.2.4 M5 / F2).

## 1.5 What a builder needs

1. **standing-feed.ts.** Add a second key when eligible (1.1 A). It sends `grantRequest(focusRepo(), { autoWork: true })`. The page needs the focused session's mode view for eligibility and `<folder>`.
2. **modes.ts / app.ts.** Add `autoWorkGrantRow(v, available, standing)`, which returns `hidden | offered(no-grant | add-on) | asking | waiting`. paintModeMenu appends it right after the `auto-work` entry. A press is a trusted event, and the card is focused, never decided.
3. **standing.ts.** Add the add-on request (only the auto-work tuple). Fold the live grants into one view (the union), and route the feed's repo names through the folder map.
4. **settings.ts.** Show the union, revoke all of them, and use the G12 and G14 strings.
5. **Kernel G15 and G16.** Aegis decides whether the GUI may send the folder path in `repos`, and whether the line names the folder. Optional for 8.2.5, wanted soon after.
6. **Tests:**
   - The auto-work key and row are hidden off macOS, in a home folder, above L0, with no repo, and with `standing.built` false.
   - The row is hidden from manual and ask.
   - The row is hidden once a grant covers it.
   - Revoke ends every live grant.
   - No string carries a repo key.
7. **Run `atelier check`** on the changed files, then get atelier-mika's rendered review: the toast at 1024 and 1440 with two keys, both themes; the menu with the row.

## 1.6 design-system.yaml additions (proposed)

```diff
@@ components.toast @@
-    anatomy: [tone edge (left, 3px), text, "next: line (refusals)", "one key (optional: Restart now, Make it standing)", "close (fail and persistent)"]
+    anatomy: [tone edge (left, 3px), text, "next: line (refusals)", "one key (optional: Restart now, Make it standing); two only in variant standing-offer", "close (fail and persistent)"]
@@ components.toast.variants (append) @@
+      standing-offer: "luna 825, proposed (decided_by: none; pending atelier-mika render). The day's offer of today's grant: persistent, ink edge. Text unchanged. Keys: 'Make it standing' (the one key as before), then, ONLY when the focused session's folder could run auto-work (status.autoWork.available, autoWorkOffer shown: L0 and not home-shaped, a repo, status.standing.built), a second QUIET key 'Also auto-work in <folder>' (folder = last segment, mono, 24ch cut, full path in title=; accessible name 'Make it standing, also auto-work in <folder>'; title= says one password, that it doesn't switch now, and that auto-work stays contained). Both keys file request.grant.standing and focus the grant card; neither decides it. Close reads 'Not today'. The second key is never the main key and never preselected (Aegis 8.2.4 M5). The only toast with two keys; a third is refused."
@@ components.menu.run_mode_824 (append) @@
+      auto_work_grant: "luna 825, proposed (decided_by: none). A secondary .mode-item.scope row directly under the auto-work row, shown ONLY while that row is enabled and its note ends '· needs Touch ID' (from auto-edits, a repo, status.standing.built, no live grant covering mode.loosen:auto-work here). Name 'auto-work with today’s grant…' (no grant live: requests the bundle plus auto-work for this repo) or 'add auto-work to today’s grant…' (a grant is live without it: requests that tuple only); note 'one password now · switching this folder to auto-work[, and the rest of today’s grant,] then just notify you until the screen locks'. States: asking ('asking…', aria-disabled, focusable); card waiting ('card waiting in the stack', a press focuses that card, no new request); granted (row hidden, the auto-work row reads 'today’s grant covers it'); unavailable (hidden, never disabled: the auto-work row above already says why). A press files the request and focuses the grant card; it never decides it. Never says the mode switches now, never names anything past this folder, never mentions resume."
+      grant_after: "luna 825, proposed. After a grant with auto-work is minted and this scope is in auto-edits: a persistent info toast 'Today’s grant is on, with auto-work in <folder>. Switching to it won’t ask for your password.' with one key 'Switch to auto-work' (a trusted press sends request.mode.set); it leaves when the folder reaches auto-work or the grant ends."
@@ components (new, beside toast) @@
+  standing-view:
+    role: "luna 825, proposed. How the page shows today's grant when the kernel holds more than one live grant for this device: ONE 'Today's grant'. covers = the union per repo, uses = the sum, until = the earliest expiresAt, Revoke ends all of them (one revoke request per grant, each a tighten with no presence). Repo keys never show: a repo is named by its folder (status.runModes.sessions[] repo → cwd), else 'a folder'. End lines name the reason in words ('the screen locked', 'you revoked it', …); a grant that held auto-work adds ' · auto-work stays on where it is; switching to it again asks for your password'."
+    status: proposed
@@ content.vocabulary.use (append after 'recent folders') @@
+      today's grant: "luna 825: the day's standing grant: one password, then the decisions it lists just notify you until the screen locks (or 12 h). 'auto-work in <folder>' is in it only when asked for. Never 'standing grant', 'tuple', 'access' or 'permission' in GUI copy ('standing' stays on the key 'Make it standing' and in the raw view)"
```

---

# Part 2. Sign-off on Mika's 824 review

Current state on main: S9 and S15 are built as Mika recommended (`ac4a1e4b2`). S6, S12 and S18 are still open. N11 is not codified.

## 2.1 S9: the rewind note on the card. Signed off, with two siblings brought in line

Mika's form fits at 300px and matches the sheet. Two siblings still break N1:
- the at-start note: `a new session with your first message in the composer · …`, 78 characters (outside.ts:554);
- the no-time fallback: `back to just before it · …`.

The whole thought moves into the accessible description, so the face line stays short.

| id | where | final string |
|---|---|---|
| S9a | outside-text card and failed-restart card, Rewind note, time known | `back to <hh:mm> · files stay as they are` (as built) |
| S9b | the same, no time known | `back to before it · files stay as they are` |
| S9c | the same, at the start | `back to the start · files stay as they are` |
| S9d | aria-describedby / title= for S9a–c | `Starts a new session from just before <hh:mm> (or: with your first message in the composer). Your files stay as they are.` |
| S9e | session sheet's rewind note | the same three face strings as S9a–c (one form in both places) |

Mika: measure S9b and S9c at 300px. They are 42 characters against the proven 38. If either wraps, drop the note's ` as they are` on that line only, never `back to`.

## 2.2 S15: a ledger row with no host. Signed off

With no host, the row shows the noun and nothing after it: `gh read`, `download`, `git fetch`. There is no trailing ` · ` and no empty value cell. The title= is the noun alone. Never show the command's first words: that is model-authored text, and the ledger only ever shows Gnomon's own words or kernel-cleaned names. Builder: check that the row with an empty `shown` doesn't render a dangling separator.

## 2.3 N11: content.vocabulary additions (I add them; diff below)

```diff
@@ content.vocabulary.use (append after 'paused') @@
+      no network: "luna 824 D9: a session restarted so its commands can't reach the network after outside text came in ('outside text · no network ▾'). Never 'guarded', 'sandboxed', 'offline'"
+      restarting without network: "luna 824 D9: the arming state ('outside text · restarting ▾'). Never 'arming', 'respawn'"
+      run with network: "luna 824 D9: one command a no-network session asks to run with network; the card 'Run with network', every time, never an Always"
+      written after outside text: "luna 824 D9: a file the session wrote after outside text came in, until reviewed; its count line '<N> files written after outside text aren’t reviewed'. Never 'marked', 'tainted file'"
+      not reviewed: "luna 824 D9: the state of a file written after outside text that no one has reviewed"
+      reviewed: "luna 824 D9: a person read the file's text and pressed Reviewed. Never 'cleared', 'retired', 'trusted'"
+      rewind: "luna 824 §11: start the conversation again from just before outside text came in, as a new session; files stay as they are ('Rewind to before it came in', 'rewound to before 14:06'). Never 'revert', 'roll back' or 'undo' for this"
+      restart from a checkpoint: "luna 824 §11: a new session seeded with a checkpoint the person reviewed ('Restart', 'restarted as <name>')"
+      checkpoint: "luna 824 §11: Claude's notes plus Gnomon's facts, read and edited by the person before a new session sees them"
+      continue: "luna 824 §11: keep the session going with the outside text under the stricter rules ('Continue', 'continued 14:07')"
+      continues <name>: "luna 824 §11: said of the new session after a rewind or restart, in the chat head meta"
+      only reads my machine: "luna 824 §8: the person's mark on an MCP server whose output then doesn't count as outside text ('Only reads my machine… · Touch ID')"
+      gnomon (requester): "luna 825 (S12): the requester word on every card the connected home's kernel raises on its own ('by gnomon', lower case); 'kernel' never shows in a card head"
@@ content.vocabulary.raw_only (append) @@
+      netguard: "GUI copy says 'no network' (and never 'guard' at all)"
+      gnomon_run: "GUI copy says 'run with network'"
+      local-only: "GUI copy says 'only reads my machine'"
+      paradigm_session_checkpoint: "GUI copy says 'checkpoint' (the two never meet in GUI copy)"
+      kernel (as a requester): "GUI copy says 'by gnomon'; the full principal stays in the card head's title= and details"
```

## 2.4 S6: the consequence follows the run mode. Rewritten (build it)

There is one function for the kernel and the GUI. Move `taintConsequence({ autoWork, outsideReads })` from `kernel/supervisor/taint.ts` into gnomon-contracts, and have `core/outside.ts` and `core/session-flags.ts` call it instead of `CONSEQUENCE.claude`. Then the two can't drift. The arguments are `autoWork = mode === 'auto-work'` (paused counts as auto-work) and `outsideReads = mode !== 'manual'`, as the kernel does at supervisor.ts:2886.

| id | run mode | final string |
|---|---|---|
| S6a | manual | `Always takes Touch ID or your password` |
| S6b | ask, auto-edits | `Always takes Touch ID or your password, and reads outside this folder ask first` |
| S6c | auto-work (also paused) | `Always takes Touch ID or your password, and contained checks and reads outside this folder ask first` |
| S6d | local causes (tool output, skill text) | unchanged: `Always rules for tools that can’t be undone are paused for the model; your / runs are not affected` |

Which mode to use:
- **Mode now** (they repaint on mode rows; MODE_ROW_KINDS already re-reads status): the key title=, the chip title=, the sheet row title= and the up-front line.
- **Mode when the outside text came in** (it is a record, frozen when written): the first-intake transcript note, `<cause>. From now on in this session, <consequence>.`

Also endorsed: when the `session.tainted` row has no src, the cause sentence takes the host from the first `session.intake`.

## 2.5 S12: "by kernel" vs "by gnomon". Ruled: `by gnomon`

The rule goes in the requester mark (`shortRequester`), not in each card. When `requestedBy === kernelPrincipalOf(local principal)`, the head reads `by gnomon`. The full principal stays in the head's title= and in details. That fixes the re-pin card and every future card the kernel raises, and the two hard-coded `'by gnomon'` strings in render.ts:1745 and :1795 can then go through the same path. Amend `card.outside_824.requester_gnomon`:

```diff
-      requester_gnomon: "Cards the kernel raises on its own (outside-text, netguard-resume, the MCP re-pin) say 'by gnomon' in the head, lower case like every requester, beside the ◇ or ⊙ family glyph."
+      requester_gnomon: "Any card whose requester is the connected home's kernel principal (kernelPrincipalOf) says 'by gnomon' in the head, lower case like every requester, beside its ◇ or ⊙ family glyph; decided in shortRequester, not per card (luna 825, S12). The full principal stays in the head's title= and in details. 'kernel' never shows as a requester."
```

| id | final string |
|---|---|
| S12 | card head requester for kernel-raised cards: `by gnomon` |

## 2.6 S18: the checkpoint review title. Rewritten

Mika's fix, using the rail title, is right. The sentence around it changes, though. A rail title is often the first message, and `Restart Totals are off by a cent… from a checkpoint` reads as one run-on sentence. The sibling cards already use the `<name>: <what>` form (`<name>: outside text came in`). This title follows it, and the verb then survives any cut.

| id | where | final string |
|---|---|---|
| S18a | checkpoint review card title (h2) | `<rail title>: restart from a checkpoint` |
| S18b | the rail title in it | the rail's own title, cut at 32ch with `…`; the whole title in the h2's title= |
| S18c | aria-label of the section | `Restart from a checkpoint: <whole title>` |
| S18d | no title known | `This session: restart from a checkpoint` |

Mika: render S18a with a 32-character title at 1024. The h2 should wrap, never ellipsize on `restart`.

---

# Final strings, keyed by Mika's ids

| id | final |
|---|---|
| S6 | S6a `Always takes Touch ID or your password` · S6b `Always takes Touch ID or your password, and reads outside this folder ask first` · S6c `Always takes Touch ID or your password, and contained checks and reads outside this folder ask first` · S6d local causes unchanged. Live mode for the key, chip, sheet and up-front line; mode at intake for the transcript note |
| S9 | `back to <hh:mm> · files stay as they are` · `back to before it · files stay as they are` · `back to the start · files stay as they are`; the long form in aria-describedby (S9d) |
| S12 | `by gnomon`, decided in shortRequester for the home's kernel principal |
| S15 | the noun alone (`gh read`), nothing after it, no separator |
| S18 | `<rail title>: restart from a checkpoint` (32ch cut, whole title in title=); aria-label `Restart from a checkpoint: <whole title>` |
| N11 | the thirteen `use` entries and five `raw_only` entries in 2.3 |

---

# Addendum: two strings after Mika's approval (a6c480134)

**Q1. The note follows the switch's scope** (`defaultScope(v)`). The grant itself is always for the folder's repo, because the kernel matches on the repo even for a session-scope loosen. Only the switch the note describes changes with the scope.

| id | scope | final note |
|---|---|---|
| G4n-folder | folder, no grant live | `one password now · switching this folder to auto-work, and the rest of today’s grant, then just notify you until the screen locks` |
| G4n-session | session has its own run mode, no grant live | `one password now · switching this session to auto-work, and the rest of today’s grant, then just notify you until the screen locks` |
| G5n-folder | folder, add-on | `one password now · switching this folder to auto-work then just notifies you until the screen locks` |
| G5n-session | session, add-on | `one password now · switching this session to auto-work then just notifies you until the screen locks` |

The row names (G4, G5), the toast (G2, G3, G8) and Settings (G12) are unchanged. They name the grant's folder, which is correct in both scopes. G9 `Switch to auto-work` switches whatever the menu's scope is.

**Q2. The `home-root` reason** (AUTO_WORK_OFF_HOME):

| id | final string |
|---|---|
| T3-home | `off in your home folder or above it` |

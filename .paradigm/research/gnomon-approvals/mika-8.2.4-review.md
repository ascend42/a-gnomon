## Gnomon 8.2.4 GUI chunk: Mika's rendered review

Branch `feat/gnomon-8.2.4-fixes` (worktree `/Users/ascend/Documents/GitHub/a-paradigm-824`). Commits reviewed: 8737ef1f (local times), c8c3e826 (kernel card words), 86023b71 and c1d58bc1 (GUI). System: `.atelier/systems/gnomon/` (`atelier system which` → gnomon).

What this verdict covers: the build against Luna's brief, the founder's rulings (T1, T2, T3 provisional, local reset time, "Touch ID or your password") and the system's heuristics, rendered. It does not show that a person in auto-work trusts what ran without a card. The cheapest check that would: the founder runs one real auto-work session (a test, a lint, then an edit to package.json) and says, from the transcript alone, which checks ran and why the next one asked.

## Verdict

**rework** (narrow). Six must-fixes; two are kernel words (M2, M6). The rest of the build holds up: the chip, the paused key, the menu notes, the taint line and Always costs, the sheet row, the transcript notes and the click-approval rows all match the brief and pass contrast in both themes.

## Files

- packages/gnomon-gui/src/core/{session-flags,modes,render,store,session-options,settings,click-approvals,commands,folder-field,clock,standing}.ts
- packages/gnomon-gui/src/ui/{app,slash-menu}.ts, packages/gnomon-gui/static/index.html
- packages/gnomon/src/kernel/supervisor/{taint,work-check-verb,supervisor}.ts, packages/gnomon/src/kernel/broker/run-mode.ts
- Siblings read: the chat head (title, ✎, ■ project, model key, ⋯), the run mode menu's existing rows, `edits by rule` narrow pattern, the Bash card's composed title, git verbs' k-line.

## Must-fix (ranked by cost to the person)

**M1. Chat header: the run mode key covers the model key from 1024 to about 1150.**
- Where: `static/index.html:33` (`#taint-chip` in `.head-right`), `ui/app.ts:3770` paintTaintChip, `static/styles.css` (no rule for the chip in a crowded head).
- Measured (left/right px): at 1024, paused and tainted, model key 398–478 and run mode key 423–529 (55px overlap). At 1100 it is 451 vs 478. At 1160 it clears. Tainted in `ask ▾` at 1024: model ends 478, run mode starts 477 (touching). The title is already at its floor ("Tota…", 57px).
- Rule broken: `zones.centre.chat_head_narrow` ("the model key and the run mode key always keep their whole words"). Two controls overlapping also puts one press target under another.
- Fix: the chip wraps, it doesn't squeeze. When the head can't hold the keys and the chip on one row, the chip goes on its own 18px line under the head's row, right-aligned under `run mode ▾`. Before: `.head-right` holds `mode-wrap · #taint-chip · more-wrap` on one row. After: a container query on the chat head moves `#taint-chip` to a second line and gives the head that row's height. It stays at one row when it fits (≥ about 1160 with the paused key, ≥ 1040 otherwise).
- This keeps every constraint Luna set (never drops, no short form). Codified as `chat_head_narrow_824`, status proposed, open to Luna. If she prefers a narrow glyph form instead, that is her call (see Questions).

**M2. Resume card title reads "Resume auto-work in session hsid:v1:".**
- Where: `packages/gnomon/src/kernel/supervisor/work-check-verb.ts:281` `` `session ${s.hsid.slice(0, 8)}` `` takes the hsid's prefix, which is the same for every session.
- Fix: name the session as the rail does. Before: `RESUME_LINES(\`session ${s.hsid.slice(0, 8)}\`, …)`. After: `RESUME_LINES(sessionName(s.hsid) ?? \`session ${s.hsid.slice(-8)}\`, …)`. The supervisor's SessionNames or the first-message title supplies the name. This rules on gap 3: the name, never an id fragment.

**M3. The contained-check and Resume cards fold their kernel lines under "details".**
- Where: `core/render.ts:1330` splitCardBlock puts everything after the title in the folded body, and `core/render.ts:1346` only lifts a k-line for gnomon-family, brokered and git-verb cards.
- Seen: the check card's face is "Allow contained check npm run lint", then raised, then Allow · Deny. "contained: no network, can't change protected files · in packages/…" and "asks because run mode is ask" are hidden. The Resume card's "paused 10:06 · package.json changed" is hidden too.
- Rule broken: Luna §3a and §4 (the k-line is on the face). It is also the git-verb precedent: the context of Allow is never folded.
- Fix: key both variants off the contentHash-verified `detail.op`.
  - `work.check`: k-line = the block line starting `contained: `.
  - `auto-work.resume`: k-line = the block line starting `paused `.
  - The why line (`asks because …`) goes into the raised meta: `raised 10:07 · waiting just now · asks because run mode is ask`.
  - Order on the face: title, contained k-line, taint line. The kernel emits the taint line before the k-line at `work-check-verb.ts:498`; the renderer orders them, so it shows after.

**M4. A contained check shows in the transcript as "1 other tool · running".**
- Where: the turn-steps tool naming (core/turn-steps.ts and core/store.ts). `mcp__gnomon__gnomon_check` falls through to "other tool". Seen in `check-step-1280.png`.
- Rule broken: Luna §3a "Its run in the transcript", and `functional-states-say-what-happened`. In auto-work a check runs with no card, so the transcript is the only place the person sees that it ran. This is gap 2, and it can't wait.
- Fix: map `mcp__gnomon__gnomon_check` to the working key `contained check · <words from command/script>`, with step outcomes `ok`, `failed (exit N)` and `timed out`. Refusal words come from `work.check{why}`. Before: `▸ 10:08 · 1 other tool · running`. After: `▸ 10:08 · contained check · npm run lint · running`.

**M5. From manual or ask, the menu offers auto-work as "· needs Touch ID", and the kernel then refuses it.**
- Where: `core/modes.ts:210` (menuEntries) and `core/settings.ts:332` (the Settings choice). The kernel refuses at `broker/run-mode.ts` autoWorkStepRefusal ("auto-work is entered from auto-edits only").
- Rule broken: disabled says why. A row the kernel always refuses is never offered as enabled. This is gap 7.
- Fix: when the effective mode (or repo mode, in Settings) is manual or ask, the auto-work row is disabled with the note `from auto-edits only · choose auto-edits first`. Before: `auto-work | … · needs Touch ID` (enabled). After: the same row disabled, with that note. Keep the T3 reasons first (home, level), since they hold whatever the mode. The palette entries can keep the kernel's refusal words, which say what to do.

**M6. The auto-work loosen card drops its scope line, and its title cuts the folder mid-word.**
- Where: `packages/gnomon/src/kernel/broker/run-mode.ts:526`.
  - The session scope puts the full absolute cwd in the title.
  - The folder scope puts `SHORT(scope.repo)` in the title ("…ode/billing"). Card titles ellipsize at the end, so in the 300px stack "to auto-work" is the part lost.
  - The `scope:` line is gone, so this-session and every-new-session-in-this-folder raise the same card. They ask for different consent behind a password.
- Fix: before: `[\`Loosen ${scope.hsid && sc ? sc.cwd : SHORT(scope.repo)} to auto-work\`, what, presence]`. After: `[\`Loosen ${basename(folder)} to auto-work\`, what, \`scope: ${scope.hsid ? 'this session only' : 'every new session in this folder'}\`, presence]`, with the full path kept in the card's detail and title=.

## Should-fix

- **S1.** `core/session-flags.ts:167`: the Resume row's note ends "· raises a card", which isn't true. The card already waits in the stack, and the row decides it. Before: `… · checks ask first until you resume · raises a card`. After: `… · checks ask first until you resume`. (`copy`: a note says what happens.)
- **S2.** Resume card keys read Allow · Deny, and the head says "by claude". Luna §4 asks for `Resume` (pri) · `Keep paused`, by you.
  - Label the keys by the verified `detail.op === 'auto-work.resume'` in `core/render.ts:1431`. The wire decisions stay allow / deny.
  - Raise the card with the human as requestedBy if the broker allows it (work-check-verb.ts:285). Otherwise leave "by claude" and tell me.
- **S3.** A plain Always key on a tainted card has no cost (gap 8). `core/render.ts:1431` renders `always` as "Always". When `alwaysCost` is true, render it as `Always · Touch ID` with aria-label `Always · Touch ID`. The scoped choices are already right ("edits in this repo · Touch ID", verified in `always-open-taint-1440.png`). Rule: cost-in-the-label.
- **S4.** The check card title has no `<code>` (gap 1). Compose it as the Bash card's title is composed: verb `Allow contained check` + `argEl(shown)`, keyed off `detail.op === 'work.check'` and `detail.argv`. This is consistency with the sibling card.
- **S5.** In the menu, the Resume row sits on top of "for this folder (…)" with no rule, so it reads as one of the folder's choices. Add the `.menu-rule` after it (`ui/app.ts:3816`). Rule: group-by-space-before-boxes.
- **S6.** `core/session-flags.ts:92` statusTaintOf reads `status.sessions[]` as an array. The human `status` sends `sessions: {n, list}`, and `supervisor.status()`'s `tainted` is not in the RPC at all, so this path never fires. The chip and the sheet row live on the `session.tainted` row being in `store.transcript(hsid)`. Confirm the transcript always holds a session's first rows (a long session read from its tail would lose the chip). The robust fix is for the kernel to put `tainted{cause, at}` on `status.runModes.sessions[]` and for the GUI to read it there.
- **S7.** Contracts mark `auto-work.suspended.paths` as `sensitive` (`gnomon-contracts/src/event.ts:439`). Confirm the GUI's view still carries the paths. If it doesn't, every pause reads "paused: protected files changed" and the Resume row's title= is empty.

## Builder gaps: rulings

1. `<code>` in the check card title: should-fix (S4).
2. Transcript words for contained-check runs: must-fix (M4).
3. Resume card name: must-fix (M2). Use the session's name, never an hsid fragment.
4. Path cut: **3**, then "and N more". Luna's rule says 3 and her example used 2; the rule wins, and the record now says 3 everywhere (`card.approvals_824.paths_cut`).
5. "busy · card waiting" only during the approve call: **accepted**. That call spans the Touch ID prompt, which is the window that matters. A Resume decided from the stack card clears the row through `auto-work.resumed`.
6. Home check reads the folder's shape in the page: **accepted for 8.2.4**, as words only. The kernel's refusal stays the boundary. Follow-up task: the kernel sends `autoWorkOff: 'home' | 'level' | null` per session, because the shape test calls `/Users/Shared` "your home folder" and misses a home outside `/Users`.
7. Auto-work from ask: must-fix (M5).
8. `· Touch ID` only under "Always ▾": should-fix (S3), for the plain Always key.
9. Measured at 1024. The chip fails (M1). The `‖` narrow key fits: 106px at 1024 and 1040, words in title= and the accessible name, the full form from 1041. The chip's text contrast is 5.83:1 by day and 6.26:1 at night.
10. Luna's amendments 1–6: codified, with my changes (see "Codified").

## Inventory

| element | zone | sibling |
|---|---|---|
| `outside text` chip | centre, chat head right, after run mode ▾ | `Touch ID off` chip, `edits by rule` |
| run mode key `auto-work · paused ▾` / `auto-work ‖ ▾` | chat head | `ask · edits by rule ▾` / `✓` |
| menu: auto-work row (4 notes, 2 disabled reasons), Resume row | run mode menu | manual / ask / auto-edits rows |
| card taint k-line, Always `· Touch ID` | card | git verb k-line, destructive Always cost |
| contained-check card, Resume card, loosen-to-auto-work card | stack and pinned | Bash permission card, strictness card |
| sheet row `outside text` | session-options readout | `run mode` row |
| transcript notes: taint, paused, resumed | transcript role-system | the old TAINT_LINE note |
| click-armed row: app identity and reasons | Settings › Permissions | the 8.2.3 click-approval rows |
| palette `Mode: auto-work …`, folder field home line | ⌘K, New session | existing mode commands, homeRest |
| local times: card raised, activity line, rate-limit reset, slash run rows | card, transcript | the session sheet's clock |

## Consistency

- The chip is the system's plain chip: 18px, 10.5, --rule edge, --sec text, not amber.
- The paused narrow form copies `edits by rule` exactly (mb-full / mb-narrow, sr-only words).
- The menu rows are `.mode-item` with name and note.
- The taint line reuses `.k-line.kernel-owned`.
- The card and Settings words match the brief.
- Off-pattern items: the check and Resume cards don't use the composed title or the k-line slot (M3, S4).

## Placement

- No duplicate entry point is added. Resume shows in two places by design (the stack card and the menu row, Luna §4), and both decide one card.
- Nothing loose in a toolbar, no free banner (rule notices-by-kind holds).
- Pre-existing, outside this batch: the menu's scope heading "for this folder (new sessions here start in it)" renders in a large proportional face. It is visible in every run mode menu shot; log it for a later pass.

## States

- **Taint:** present or absent. The chip has no focus by design; the keyboard path is the session sheet row.
- **Paused:** paused, busy (aria-disabled, focusable), resumed (the key returns to `auto-work ▾`, and the notes are one per pause and one per resume).
- **Interrupted path:** the person resumes from the stack card while the menu is open. The row disappears on the `auto-work.resumed` row, which is good. A refused approve gives the notice `auto-work stays paused: <refusal>`, and focus returns to the run mode key.
- **Menu auto-work:** current, loosen, grant covers, disabled home, disabled level all render correctly (probe output in the shots folder). The from-ask state is wrong (M5).
- **Click approvals:** app identity, password plus reason, and locked plus reason all render the brief's words.

## Copy

- **Vocabulary:** "outside text", "contained check" and "protected files" are used. "gate-class" and "gnomon_check" never appear in GUI copy, except through M4's fall-through.
- **Presence:** "Touch ID or your password" (founder ruling). The `presence` vocabulary entry is updated to match.
- **Wrong or missing:** S1, M2, M6.
- **Local time:** the card's raised line, the activity line, the rate-limit reset (no "UTC"), the slash run rows, the taint chip and the notes all read local time. 10:06 local = 14:06Z in the fixtures, and it matches the transcript's own times.

## Responsiveness

- 1024, 1280 and 1440 were captured; the head was also probed at 1040, 1041, 1100, 1160, 1200 and 1240.
- Only M1 fails. The menus at 1280 fit, and the paused-taint menu at 1024 hangs under its key.

## Accessibility

- **Contrast**, measured on the rendered page with opacity:
  - chip text 5.83 (day) / 6.26 (night);
  - taint k-line 6.55 / 5.78;
  - system notes 5.83 / 6.26;
  - the disabled auto-work reason 6.55 / 5.78: the reason stays readable, as it must.
  - The chip's 1.2:1 edge is decorative (a chip isn't a control; its text carries the fact).
- **Hover parity:** the chip's title is mirrored in the sr-only tail and in the sheet row. The paused narrow key's words are in its title= and its name.
- **Colour:** deutan, tritan and achromatopsia captures hold. Every new state is told apart by words or glyphs, never by hue (`grayscale-holds-hierarchy`).
- **Keyboard:** the Resume row is a focusable button, and it stays focusable while busy. I did not drive a full keyboard-only Resume pass with a trusted Enter (headless, no presence). The keyboard path is technically conformant from reading the code and the DOM, not from a full rendered pass.

## Rendered

`/Users/ascend/Documents/GitHub/a-paradigm/.paradigm/research/gnomon-approvals/mika-8.2.4-shots/`:
- Header and menu: `paused-taint-{1024,1440}-day.png`, `paused-taint-menu-1280-day.png`, `menu-aw-*-1280*.png`, and `hdr-*.png` (29 head crops at 1024–1440).
- Stack and transcript: `stack-*.png`, `always-open-taint-1440.png`, `check-step-1280.png`.
- Settings: `ck-*.png`.
- Contrast and vision: `c-*.png` (contrast probes), `vision-{deutan,gray,tritan}-*.png`.
- Rendered through the real GUI's fixture preview (`scripts/preview.mjs`) with added fixtures. The fixtures are in a scratch copy, not in your tree; the patch is `review-fixtures.patch` and the driver is `shoot.mjs`. The kernel's card lines in those fixtures are hand-written to match `checkCardLines` / `RESUME_LINES` / `taintCardLine`.

## Also asked

- **app.js at 1,585,104 / 1,600,000:** no action for this PR. The cap in `test/board-isolation.test.ts:131` exists to catch the board engine (1.2 MB+) leaking into app.js, not to budget page code, and it has been raised four times. Next time, swap the creeping number for what it guards: the engine's marker strings are absent from app.js, plus `app.length < shipped('board/board.js').length`. File it as a task.
- **live-turn.test.ts:** yes, make it timezone-robust now. I confirmed it: 4 fail on this Mac's zone, and all 22 pass with `TZ=UTC`. Build the fixture instants from local parts (`new Date(2026, 9, 20, 14, 5).toISOString()`) so "14:05" is right in every zone. Don't pin TZ=UTC in vitest: that would hide a regression back to the UTC slice, which is the bug this batch fixed.

## Codified (in the worktree's `.atelier/systems/gnomon/design-system.yaml`, so it ships with the PR; `atelier system lint` clean, copy-vocabulary test green)

- `components.card.approvals_824`:
  - taint_line;
  - tainted_always (plain Always too);
  - contained_check (k-line on the face, why in the raised meta, composed title);
  - contained_check_run (transcript words);
  - resume_auto_work (session name, Resume · Keep paused, by you);
  - loosen_auto_work (folder name plus the scope line);
  - paths_cut (3).
- `components.menu.run_mode_824`:
  - auto-work row and notes;
  - disabled reasons, including from-ask (T3 provisional);
  - the Resume row with its rule and without "raises a card".
- `zones.centre.holds`: the chip after run mode (T1) and the paused key (T2), both founder 2026-11-30. `zones.centre.chat_head_narrow_824`: proposed, open to Luna. `zones.kernel-owned.holds`: adds the chip and the paused state.
- `components.session-options.readout_824`, `components.transcript-row.system_notes_824`, `components.settings-form.click_armed_824`.
- `content.vocabulary`:
  - run mode adds auto-work;
  - new: auto-work, outside text, contained check, protected files, paused;
  - new `raw_only`: gnomon_check, gate-class, taint;
  - presence's long copy is now "Touch ID or your password".
- decided_by none except where a founder ruling is named. Each entry's status is accepted on review; the record states the design target, and M1–M6 bring the build to it.

## Questions (taste, not verdict)

- **Luna:** for M1, the chip wrapping to its own line (codified as proposed) vs. a narrow glyph form under about 1160. The wrap keeps your "never drops, no short form". A glyph would keep the head to one row, but it adds a new mark to the glyph vocabulary.

## Re-check (2026-11-30, fixes 486bc155..bfd6e000)

**Verdict: approve with nits.** Re-shot at 1024, 1160, 1280 and 1440, day and night, plus deutan, protan, tritan and achromatopsia at 1280. The shots are in `mika-8.2.4-shots/recheck/`, with `review-fixtures-recheck.patch` and `jobs.mjs`. The fixtures were built in a scratch copy, so nothing was applied to the worktree. `atelier check` on the 10 changed files gives 0 fail and 3 warn; all three warnings are pre-existing and outside the changed hunks (app.ts:639, app.ts:4250, styles.css:1915). Targeted tests are green: GUI 76/76, kernel 24/24.

- **M1 fixed.** At 1024 the chip wraps under `run mode ▾` and right-aligns with it, and the keys never overlap. Paused and tainted, the model key spans 433–513 and the run mode key 521–627. At 1160 and above it stays on one row (model ends at 503, run mode starts at 511). Ask plus tainted at 1024 wraps by day and fits on one row at night. That difference comes from the night title face, and it is measured, not guessed.
- **M2 fixed** in the kernel: the title uses `sessionNames.nameOf`, falling back to the last 8 characters. The fixture title is hand-written to match.
- **M3 fixed.** The `contained: …` and `paused …` k-lines show on the face. `asks because …` joins the raised meta. The taint line follows the contained line.
- **M4 fixed.** The transcript shows `contained check · run lint · running`. The outcomes are covered by tests (failed (exit N), timed out, not run: …), but not by a shot: my fixture's result row didn't close the step in the preview. The transcript says `run lint` and the card says `npm run lint`. That is acceptable, because the GUI can't know the program.
- **M5 fixed** in both the menu and Settings: `auto-work · from auto-edits only · choose auto-edits first`, disabled.
- **M6 half fixed.** The kernel lines are right, but the face is still the same for both scopes, and the verb can still be lost.
  - The `scope:` line folds under "details", so the this-session card and the every-new-session card are identical until you open them. That is the consent difference M6 was about.
  - A folder name over about 14 characters still cuts the verb in the 300px stack: `Loosen billing-reconciliation to …` (`re-loosen-1440-night.png`).
  - Remaining, should-fix before merge, both in `packages/gnomon-gui/src/core/render.ts`:
    - `:1381`: on a `strictness` card, make the `scope: ` line the k-line.
    - `:1392`: compose the title as `Loosen to auto-work` plus `<code>folder</code>`, so the ellipsis falls on the folder. The full path is already on the scope line. That means changing `run-mode.ts:116` to `Loosen to auto-work: <folder>`, or keying the composition off the title. The word order is Luna's call.
- **S1, S2 (keys), S3, S4, S5 and S6 fixed.** S5 has the rule after Resume. For S6, a status-only taint fixture shows the chip with no transcript row.
- **Accepted as noted:** S2 "by you" goes to Aegis. S7 needs no change, because the human class gets full rows.
- **Nit:** `packages/gnomon/src/kernel/supervisor/supervisor.ts:2893`. The new `taintOf` sits between `liveStateOf`'s JSDoc and `liveStateOf`, so that doc now describes `taintOf`. Move `taintOf` above the doc block.

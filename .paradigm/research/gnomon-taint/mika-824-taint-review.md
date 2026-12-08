## Gnomon 8.2.4 taint arc GUI: Mika's rendered review

Branch `feat/gnomon-8.2.4-fixes` (worktree `/Users/ascend/Documents/GitHub/a-paradigm-824`). Commits: C8 90603373, 98a5e4fe, f96944e8, ada7cebb; follow-ups c2d99205, 33bd7d65; D9 1d9b9090, fa3baec2, 9951c848; kernel words adf33b55. System: gnomon (`atelier system which` confirms).

**What this verdict covers.** It covers the build against Luna's two briefs (W = taint wording, D = D9), the four founder rulings, and the system's heuristics, all rendered. It can't show that a person who meets outside text understands what Continue costs, or would rather rewind. The cheapest check that would show it: the founder runs one real session that does a WebFetch, then says from the card alone, before pressing anything, what each of the three keys will do and what stays changed afterwards.

## Verdict

**rework (narrow).** There are eight must-fixes. Four are functional bugs the render exposed:
- Show what came in is always disabled.
- The old session never learns it was restarted.
- The chat head clips the model key at 1024.
- The re-pin card puts Gnomon's own words inside the server's data box.

The rest of the build holds up. The outside-text card, the failed-restart card, the Run with network card, the checkpoint review, the file review, the since note, the F8 line and the MCP row states all match the briefs in both themes. Contrast passes everywhere except the in-text key underline. Every state reads in grayscale.

## Must-fix (ranked by cost to the person)

**M1. Show what came in is always disabled: "that step isn't on this page any more".**
- Where: `packages/gnomon-gui/src/ui/app.ts:3959` intakeItemKey.
- Cause: it compares `x === v` across two separate `sessionIntakes()` calls. `intakeRowOf` builds new objects on every call, so the comparison is never true. Seen in every ledger: `sheet/sheet-cont-day.png`, `sheet-held`, `sheet-on`, and the failed sheet. The WebFetch step was on the page in each, carrying its ◌.
- Fix: match on identity data, not object identity. Before: `if (x === v) return k`. After: `if (x.at === v.at && x.tool === v.tool && x.toolUseId === v.toolUseId) return k`, or memo the intake list together with the marks.
- Rule: functional-states-say-what-happened. A verb that is always disabled with a false reason is worse than no verb.

**M2. The old session never shows "restarted as", `○ restarted` or the sheet's `restarted` line.**
- Writer: the kernel logs `session.reset` on the NEW session's scope (`packages/gnomon/src/kernel/supervisor/supervisor.ts:2899` and `:3045`, `{ session: to.hsid }`).
- Reader: `packages/gnomon-gui/src/ui/app.ts:3946-3949` linksOf reads `store.kernelFeed` (unscoped rows only) plus the old session's own transcript. That pair can never hold the row.
- Seen: `links/rw-old-day.png`. It has no last note and no head link, and its rail note is empty. The new side works through `session.open{resetFrom}` (`rw-new-day.png`).
- Fix: index `session.reset` rows by `fromHsid` in the store, from every session's rows, and let linksOf read that index. The other option is for the kernel to also write a row on the old session's scope.
- This meets the framework-bug evidence bar (writer and reader file:line). File it if the builder doesn't fix it in this PR.

**M3. Chat head at 1024: a wrapped `outside text · no network ▾` / `· restarting ▾` key clips the model key to one letter.**
- Where: `packages/gnomon-gui/static/styles.css:2218` (`.chead.chip-wrap .head-right > .outside-key { grid-column: 1; grid-row: 2 }`).
- Cause: the 204px key sits in the run-mode column, so the grid widens the first row by about 100px. `.chead-l` then overflows by 63px by day and 46px at night, and `default ▾` shows as "d" (`main/on-1024-day.png`, `hdr-onask-1024-*`).
- It passes from about 1100 and up, and passes for the plain `outside text ▾` face. N1 (D) and N3 (W) re-measure: fail at 1024 with either long face, in both modes.
- Rule: `zones.centre.chat_head_narrow` (the model and run mode keys keep their whole words).
- Fix: the wrapped key gets a row of its own across the head, outside the first row's track sizing. One way: in chip-wrap the key is `position: absolute; right: <more width + gap>; top: 100%` against `.head-right`, and `.chead.chip-wrap` gets `padding-bottom: calc(var(--key-h) + 4px)`.
- fitChatHead must then re-measure after the wrap (`app.ts` fitChatHead adds chip-wrap and never checks again). Codified as `chat_head_narrow_824_amended`.

**M4. The re-pin card puts Gnomon's presence sentence inside `data · written by <name>`, then shows a second, stale presence line.**
- Where: `packages/gnomon-gui/src/core/mcp-outside.ts:95` only skips `Allow takes the root key…`. The kernel's line is now `Use the new words takes the root key … ; Keep it out changes nothing` (adf33b55, `mcp-server-cards.ts:175`), so it lands in the box as a server row.
- Then `core/render.ts:1556` adds `LOCAL_PRESENCE_LINE`, which reads "Allow takes … (Touch ID or your Mac password)". It says Allow where the key says "Use the new words", and it uses the old presence words.
- Seen: `mcp/repin-day.png`.
- Rule: Luna W§8b. The server's text must never look like the card's own words, and the reverse holds too.
- Fix: skip `/^Use the new words takes the root key/` in repinFace. For `mcp.repin`, render that kernel line as the `.lt-presence` in place of LOCAL_PRESENCE_LINE.

**M5. Raw kernel rows in the chat: `net.refused · host github.com · by child · count 3`, in the fail (red) tone.**
- Where: `core/store.ts` chatItems has no case for `net.refused`, so the generic row summary renders it (`main/on-1024-day.png`, three red lines).
- Problems:
  - Raw kind ids and "child" in GUI copy.
  - A hue on something that is protection working (D§0 and W conventions: nothing amber, never a hue for outside text).
  - The same fact repeated three times.
- Fix: never draw `net.refused` (or `session.netguard`) rows as chat rows. The ledger `refused` line and the §11 highlight carry it. Codified in `transcript-row.outside_notes_824`.

**M6. The chat says "needs you · outside-text (decide it in the stack)" and, for the failed restart, "netguard-resume".**
- Where: `core/store.ts:1302` puts the raw `card.kind` in the line.
- With these kinds this shows a kind id, and "guard", which D§0 bans from GUI copy. "decide it in the stack" is also wrong for the outside-text card, which is pinned right under the line.
- Fix: a word per kind (`outside text`, `restart`, `review`). For a card pinned in this session, say `(decide it below)`.

**M7. The outside-text card's voice tag reads "voice · reversible · card 4 · Continue only".**
- Where: `core/render.ts:1720` appends `· Continue only` after the class.
- Continue is not reversible: the stricter rules last the whole session. A false "reversible" on a consent card is the one word that must not be there.
- Fix: before `${tag0.text} · Continue only`; after `voice · ${label} · Continue only`, dropping the class (W§2, rule voice-tag-quotes-the-phrase).

**M8. The in-text keys' only cue is a 1.35:1 underline by day and 1.3:1 at night.**
- Where: `static/styles.css:2220` `.key.in-text { text-decoration-color: var(--rule) }`.
- These are F8 `Review`, the spawn banner `Review`, the ledger and since-note `Review…`, link-note names and the head's `continues <name>`. They are --ink text inside --ink lines, so the underline is all that says they press.
- Rule: WCAG 1.4.11 asks 3:1 for what identifies a component. The new `key.variants.in-text` entry records this.
- Fix: `text-decoration-color: var(--key-edge)` (or --ink2), 1px. Measured: --ink2 is 13.4:1 by day and 12.2:1 at night.

## Should-fix

- **S1. Run with network repeats one fact.** It shows the §11 highlight line under the title AND the `this session tried …` line, highlighted again (`core/render.ts:1514` and `:1516`; `main/netrun-pin-1024-day.png`). The counts can disagree ("3 hosts" vs two named). D§11 says the gnomon_run card's own refused line carries the highlight. So on `nr`, drop the hl k-line and keep `hl-mark` on the refused line.
- **S2. The checkpoint and file review keys come out "Restart From This · Touch ID" and "Review All · 5 · Touch ID".** `static/styles.css:390` `.card-keys .key { text-transform: capitalize }` reaches `.lt-foot`. Add `key-words` to those keys (`ui/checkpoint-review.ts:203`, `ui/file-review.ts:98`), or scope the transform away from `.lt-foot`.
- **S3. Kernel-titled taint cards lose their verb.** The stack shows "Totals are off by a cent on…: out…" and "… coul…" (`main/failed-card-day.png`, `held-pin-1024`). The title is already cut to about 28ch and then ellipsized again. Add the existing `wraps` class to the card title in renderOutsideTextCard (`core/render.ts:1744`) and the resume card (`:1783`), as loop cards do.
- **S4. The ledger is out of view when the sheet opens from `outside text ▾`.** At 900px tall the readout shows the label and part of one row; the rest is behind the verbs, in a scroll with no cue (`sheet/sheet-cont-day.png`).
  - Scroll `.sopt-body` to the group on open (sheet.section_focused).
  - The heading `outside text` wraps into two lines in the 64px gutter (`ui/session-options.ts:227`): make it span both columns.
  - `network` and `refused` values ellipsize and lose "Claude asks you…" and "· 5 tries" (`styles.css:2194`): let `.rg-outside dd` wrap (`sheet2/sheet-on-night.png`).
- **S5. The Continue transcript note (W§3) is not built.** `continuedNote` (`core/outside.ts:588`) is never called. After Continue the chat has nothing saying the rules stay.
- **S6. The consequence ignores the mode.** The first-intake note and the key title say "contained checks … ask first" in ask mode (`core/outside.ts:177`, `:281`). W§1 says to drop contained checks unless in auto-work and drop outside reads if that pass is off. Compute it as the kernel does (`taintConsequence({autoWork, outsideReads})`). The note also leaves out the host when the `session.tainted` row has no src: prefer the first `session.intake`.
- **S7. The activity line counts the WebFetch twice.** It reads "1 other tool · 2s of work · ◌ 1 web page" (`ui/app.ts:664`). The ◌ part should replace the "other tool" count and sit before the duration (W§5: `read 6 files · ◌ 2 web pages · 41s of work`).
- **S8. A session that started without network says "Restarted without network at 09:58"** (`ui/app.ts:4337`). It was never restarted. Write onNote only when an `arming` row precedes the `on` row; the spawn banner already says it.
- **S9. The rewind note fails Luna's own N1 test.** "back to 10:06 in this conversation · files stay as they are" wraps to two lines at 316 and 386px (`held-pin-1024`, `held-stack-1440`). Use the sheet's form `back to 10:06 · files stay as they are`, which fits at 300px. The wording is Luna's call; this is my recommendation.
- **S10. The checkpoint view's `¦` takes width in the mirror,** so the caret and the visible text drift apart after a stripped point ("ignor¦e", `main/ck-full-day.png`; `ui/checkpoint-review.ts:96`). Draw it with no advance: `position: absolute` with a zero-width wrapper, or a pseudo-element on the next character.
- **S11. A stopped-by-failure session drops into Past** (`main/failed-day.png`: Active 4). Its `◌ needs you` rail note is then folded away while its card waits. Keep a session whose netguard-resume card is pending in Active.
- **S12. The re-pin card says "by kernel"; the outside-text and resume cards say "by gnomon"** (N2: `by gnomon`). Use one word for kernel-raised cards.
- **S13. Paradigm entry Gnomon couldn't name: Reviewed is offered, and counted in Review all, with no text** (`core/file-review.ts:146`, id-unknown). The founder ruled text before Reviewed. Either leave it out of Review all and label its own key `Reviewed without its text`, or ask the founder. As built, it reviews something unseen.
- **S14. The file review's writer reads "by 8DTMHJ8AH3" when the session isn't loaded** (`ui/file-review.ts:66`). We ruled once already: never an id fragment. Fall back to `an earlier session`.
- **S15. A no-host ledger row reads "gh read gh"** (`core/outside.ts:305`). When there is no host, show nothing after the noun, or the command's first words. Luna's call.
- **S16. `netRunFaceOf` doesn't check the node against contentHash** (`ui/app.ts:1618`). Every other verified node does (workCheckOf, gitVerbOf). This is display only, but the card's promise is "exactly the bytes that run". Route to Aegis.
- **S17. The ◌ in the rail takes the amber need tone while held** (rail note `◌ needs you`, colour rgb(110,71,0)). W§5 says ink, never a hue. Put the mark in its own span in --ink.
- **S18. The checkpoint review title is the whole first message:** "Restart Totals are off by a cent on 3-line orders. Find out why. from a checkpoint" (`ui/checkpoint-review.ts:162`). Use the rail title (32ch, the whole title in title=).

## The two departures

1. **The review view reuses `ck-wrap`: accepted.** It is the right call. Both views are the loop-trust-unfolded pattern, and one set of styles keeps them alike. Codified as `loop-trust-unfolded.centre_view_824`. It needs S2 for the key case.
2. **The failed-restart card's filled Resume key: accepted, as the founder ruled.** In the 314px stack it wraps to two lines (269×42), which the key build rule allows (min-height). Leave it stopped renders bordered at the right and reads as secondary. Fine.

## Builder gaps: rulings

- **§1c `· stopped` meta not built:** should-fix, cheap, next to S11. Without it, a stopped session's head looks like an ended one.
- **§5 "Resume didn't start" variant and voice announce not built:** follow-up task, not a blocker. The `resumeFailed` slot exists (`app.ts` netGuardResumeView passes null). Build it when the kernel reports the failure reason. The announce is a kernel line.
- **§1b long head key wrap not re-measured:** measured now. It fails at 1024 (M3) and passes from about 1100.
- **§9 writer time missing:** accepted for 8.2.4. The row's title says "by <name>" without the time. Add it when the intake carries it.
- **§11 highlight targeting is approximate:** accepted. Cards raised after a refusal show it until one is decided, which matches the brief well enough. S1 is the real defect there.
- **Spec ids not written:** not a design gate. The symbol rigor rule asks for them in the same change, so the builder should add them before merge.
- **app.js at 1.76 MB under the marker check:** no concern.
- **`atelier check`** on the 10 changed UI files: 0 fail, the same 3 pre-existing warnings (app.ts:700, app.ts:4676, styles.css:1915). `atelier system lint`: clean. The copy-vocabulary test is green after codifying.

## Files

`packages/gnomon-gui/src/core/{outside,net-guard,file-review,checkpoint-review,mcp-outside,render,store,turn-steps,live-turn,session-options}.ts`, `src/ui/{app,checkpoint-review,file-review,session-options,mcp-servers}.ts`, `static/{styles.css,index.html}`. Kernel reads: `supervisor/{supervisor,net-guard,net-run-verb,outside-choice}.ts`, `desk/mcp-server-cards.ts`, `broker/broker.ts`.

## Inventory

| element | zone | sibling |
|---|---|---|
| `outside text ▾` key and faces | chat head, after run mode ▾ | run mode ▾, model key |
| ledger group, verbs | session-options readout and actions | permissions group, Stop/Rename |
| ◌ on tool lines, activity summary, rail | transcript, rail | step marks, state notes |
| outside-text card (variants) | stack and pinned | permission card, loop-choice |
| held working key and step tails | transcript working row | working key |
| checkpoint review, file review | centre view | loop-trust-unfolded |
| rewind divider, since note, link notes, spawn banner | transcript role-system | system notes |
| chat head `· continues <name>` | chat head meta | `· removed` |
| MCP mark row, re-pin card | Settings › MCP, ⊙ grant card | trust row, mcp.enable card |
| Run with network, failed restart, F8 line, refused highlight | card | Bash card, git k-line |

## Consistency, placement, copy

- **Consistency:** the open always-choices rows, the k-line slot, `.host-cmd`, the data box and loop-diff are all existing parts, reused as the system intends.
- **Placement:** no new free banner. The spawn banner is a chat row (good). There are no duplicate entry points: the review view opens from five places by design, and all of them land in one view.
- **Copy:** M5, M6, M7, S5, S6, S8, S9, S14 and S15 above. Otherwise the briefs' words appear as written. Neither "taint" nor "guard" appears in rendered GUI copy except through M5 and M6.

## States

These were walked rendered:
- held, with rewind and without (off);
- rewind refused (the first body line, the row's why);
- continued;
- restarting;
- no network;
- failed restart, with and without rewind;
- ended session (Rewind and Restart offered, as the founder ruled);
- spawn banner;
- the checkpoint review ready, with flags and ticks;
- the file review with long paths, an 120-line fold, a cut, and an id-unknown entry;
- MCP marked, ended, remote, first-party and unlisted;
- re-pin;
- the new session after a rewind.

Not rendered: the deciding and busy keys (they need the fake kernel to hold an approve), the restart-didn't-start states, and the review refusals. Those were read from the code; their words match the tables.

## Responsiveness

The matrix ran at 1024, 1160, 1280 and 1440, day and night (`main/held-*`, `on-*`, `hdr-*`). Only M3 fails. The stack card's notes wrap at 300-316px, which is acceptable except S9.

## Accessibility

- **Contrast (measured):**

  | element | day | night |
  |---|---|---|
  | highlight text on --fold | 13.2 | 13.4 |
  | highlight corner ticks | 16.8 | 15.5 |
  | card k-lines and notes | 6.55 | 5.78 |
  | Run with network command box | 15.0 | 16.8 |
  | outside text key edge | 11.9 | 13.2 |
  | in-text underline (fails, M8) | 1.35 | 1.3 |

- **Colour:** I captured deutan, protan, tritan and achromatopsia (`main/v-*`). Hierarchy holds. The highlight reads by fill plus ticks, and no state is told by hue. In grayscale, ◌ at rail size is faint at 1× but distinct from `○ ended`; it holds, so keep the mark. Check it once on the founder's 2× display.
- **Keyboard:** partly driven.
  - Checked: the checkpoint view focuses the first note and Esc folds it; the file review focuses Review all; the outside-text keys are buttons with names and aria-describedby notes; the ledger rows are buttons with full names.
  - Not driven: a full keyboard-only Continue, Rewind or Restart run. That needs presence, and the preview has none.
  - Technically conformant from the DOM, not proven by a rendered keyboard pass.
- **Targets:** the checkpoint tick label line is about 18px tall, which passes on spacing (2.5.8 exception).

## Rendered

`/Users/ascend/Documents/GitHub/a-paradigm/.paradigm/research/gnomon-taint/mika-824-taint-shots/`:
- `main/`: the width and theme matrix, cards, views, vision;
- `sheet/` and `sheet2/`: the ledger;
- `links/`: the rewind links and the failed session;
- `mcp/`: the desk and re-pin.

Each folder has its `probes.json` (measurements). The fixtures (`fx-block.ts`, inserted into a scratch copy's `src/preview/fixtures.ts`, plus `__mikaAnswers` in the scratch fake-kernel for request.session.outside, file.marks and session.reset) and the driver (`shoot2.mjs`, trusted CDP presses, `j2`–`j6.mjs`) are in the same folder. Nothing was applied to the worktree's code. The kernel card lines in the fixtures are hand-built to match `outside-choice.ts`, `net-guard.ts`, `net-run-verb.ts` and `mcp-server-cards.ts`.

## Codified (worktree `.atelier/systems/gnomon/design-system.yaml`; lint clean, copy-vocabulary green)

- `components.card.approvals_824.taint_line_amended_824`: the line on every card in a session with outside text (N6).
- `components.card.outside_824`:
  - outside_text_card;
  - failed_restart_card (founder pri Resume);
  - run_with_network (S1's single highlighted refused line);
  - highlight_mark (N8: one look, distinct from the board cut-out);
  - f8_line;
  - requester_gnomon (N2).
- `components.session-options.ledger_824`: replaces readout_824. The heading spans both columns, values wrap, the sheet scrolls to the group (N4).
- `components.transcript-row.outside_notes_824`: the divider, since note, link notes, spawn banner, ◌ and summary placement, held tails, and no raw kinds (N5, N7, N9, N10).
- `components.key.variants.in-text`: the in-text key, with the 3:1 underline (N9).
- `components.loop-trust-unfolded.centre_view_824`: the shared ck-wrap centre view (departure 1; N5, N7).
- `zones...chat_head_narrow_824_amended`: the 28px key with long faces, and a wrapped row that must not widen row 1 (N1, N3).

## Questions (taste, not verdict)

- **Luna:** S9 (the short rewind note on the card) and S15 (the no-host source). Also N11, the vocabulary entries (no network, run with network, written after outside text, reviewed, rewind, checkpoint, only reads my machine): they read consistently in every render, but I didn't add them to `content.vocabulary`. Your brief owns them, so please add them, or tell me to.

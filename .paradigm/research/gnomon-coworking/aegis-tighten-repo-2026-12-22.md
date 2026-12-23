# Aegis: tightening a repo's mode can miss a session (T-2026-12-23-003), 2026-12-22

All cases are real from the code and are fixed in the linked-sessions release. No contract, card or log-field change.
Paths under `packages/gnomon/src/kernel/`; `run-mode.ts` and `strictness.ts` are in `broker/`.

## Cases

- A. A session opening with its own `runMode` is missed: its row is written (`supervisor.ts:1529`) before it is registered
  (`:1891`), so `live()` does not see it.
- B. A loosening being written lands after the brake: the effect (`run-mode.ts:590-602`) is outside `#queue`.
- C. A session that is not live keeps its own mode and resumes with it.
- D. A pending loosening card of a session with no own mode stays open (`:550` skips it).
- E. During the brake, a session's edits pass until its own row is written.
- F. The opening session's row can get a LATER number than the brake (admission is checked outside the queue).
- G. A pending card that loosens the repo itself is not withdrawn. Needs no rare timing, like D.
- H. Tightening one session does not withdraw that session's own pending card.
- I. The strictness level has fault B too (`strictness.ts:229-240`).
- J. If one session's row fails to write, the brake stops half way: `#changed()` and the loops brake never run.
- K. Verbs use a mode read when the call began: `gnomon_check` (`work-check-verb.ts:443`), `gnomon_git_init` and the
  worktree verbs (`git/kernel-verbs.ts:510`, `:819`).

## The fix

1. **In `view`.** A session's own mode looser than the repo's counts only if it comes from an `approval.mode.set` row
   (never `session.open`) AND that row's log sequence number is higher than the repo's last tightening. Otherwise the
   stricter of the two. A stricter own mode always stays.
2. **The loosening effect runs in the queue**, and is refused if the repo or that session was tightened after the card was
   raised (compare the tightening's number kept at raise time), or if the mode is no longer the card's `from`. The same
   in `strictness.ts`. Nothing inside the queue waits for a card's decision (deadlock).
3. **Withdraw** the repo's own card and every session card in the repo; on a session's tightening, that session's card. A
   card already being decided is stopped by 2, and does not stay open looking usable.
4. **Read the mode again** after the `approval.auto` row for EVERY automatic pass (edits, reads, read-only Bash, rules,
   mod tools, the verbs in K), with no `await` between that read and the send or spawn. Stricter now: the card, or a deny
   in manual. One shared "still allowed now?" check.
5. **The brake never stops half way.** Once the repo row is written, `#changed()`, the withdrawals and the loops brake all
   run, even if one fails. The per-session rows are a record, not the mechanism.

Before and after: the log sequence number, never a clock. `modeSet` returns it, `apply` takes it, and the book ignores a
row older than the one it holds. A repo row is a tightening when `to` is stricter than `from`; an unknown `from` counts as
one. Old logs hold all of this; a loosening that slipped in after an old brake cannot be told apart and stays.

The promise, for the spec: after `applied: true`, no NEW automatic pass uses the old mode. An edit already answered may
still finish.

Loosening one session again after a brake stays possible, with a card raised after it; a standing grant may cover that
card as today. A card from before the brake never works.

## Tests (injected delays, no sleeps)

1. A and F: the next edit gets a card. 2. B, both orders. 3. C: a real drain, tighten, resume, and across a kernel restart.
4. D, G, H: withdrawn; one being decided is refused and writes no row. 5. E: a held second row; its edits already ask.
6. I. 7. J: the others and the loops are still braked. 8. K and item 4: tighten between the `approval.auto` row and the
send, for an edit, read-only Bash, a rule in manual, `gnomon_check`, `gnomon_git_init`. 9. Loosen again, by touch and by
standing grant. 10. A stricter own mode survives; loosening the repo does not lower a looser session. 11. An old log
fixture gives the stricter result. 12. Folding from scratch equals the running book; an older row folded late changes
nothing. 13. No new friction with no tightening. 14. Falsifiers: each of the five parts off fails its own tests.

Later: a set to the mode the repo already has does nothing; a session in a subfolder or worktree is not reached. A local
session opened with `runMode: 'manual'` loses it (`supervisor/local-session.ts:1396`): now, if it is one line.

## After the build (same day): approved, no blockers

Accepted: a stopped pass is judged again from the start at the new mode; an `approval.auto` or an allow `session.inject`
row can stand for a line that was never sent (`file.written` says what was written; the room may then hint wrongly that a
file was changed, which passes and denies nothing); the order repo row, sessions told, loops braked, cards withdrawn,
session rows; a rule-passed push is stopped only by manual. No deadlock found.

To do before the gate:

- Mod tools: ask again after `host.admit` (`modhost/mcp-bridge.ts:596`).
- S1, older, found by reading: a reset or a rewind opens the new session without the old one's stricter own mode
  (`supervisor/supervisor.ts:3397`, `:3248`). Confirm with a test first.
- Low: the book's `apply` in its own `try` (`run-mode.ts:610`, `strictness.ts:203`); a repo card's current mode read with
  its folder (`run-mode.ts:716`); two comments.

## The follow-ups (same day): approved, no blockers

S1 was real on all four paths and is fixed; an equal own mode is carried too, never a looser one. Mod tools and local MCP
tools ask again right before the send. A rewind's since list and a checkpoint's labels go by log sequence, from the first
row the intake wrote. A preview left open across the upgrade may be refused once.

- L1, before the gate: a row with `tainted: true` always counts as after, whatever its number or time.
- T-2026-12-23-011 (work before the outside text's result is not in the since list) is an incomplete list, not a safety
  matter.

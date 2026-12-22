# Repo room: writes and branches the room cannot name (Arky, 2026-12-22)

The contract decision for items 4 and 5 of `aegis-gate-e-2026-12-22.md`. Written from reading; nothing was run.

# 1. DECISIONS

| | Question | Decision |
|---|---|---|
| D1 | `unnamed` in the footprint | **Not added.** `n` counts these writes; `paths` never lists them. |
| D2 | `room.overlap` for such a write | **Write the row with no `path`.** The missing path is the marker. |
| D3 | A branch the room cannot name | **Same class, and worse.** Add one fixed head value, `unnamed`. |
| D4 | GUI and CLI now | **GUI wording and kernel notice wording: yes. CLI: no.** |

`clientApiId` moves once, for D2 and D3 together.

## D1. `n` counts it, no new field
**Why**
- `n` already means "distinct paths written, at least those listed", so counting these writes makes the existing contract true.
- The GUI shows only `n`. The CLI shows `n`, the refs, and " …" when `n` is larger. An agent sees `n` above its refs.
- `unnamed` would have no reader that acts on it. The overlap row is what makes a trespass noticed.

**Counting distinct paths**
- Key: lane tag + `\0` + `\u0001` + sha256 hex of `pathKey(rel)`. A nameable path has no control character, so it can never equal this key.
- The key has a fixed size and the raw text is not kept.
- It shares the existing 4096 tracking cap.

**Essential source gap: rows cannot feed this**
- `file.written` is closed-validated at append, so a row with such a path is **refused**. `#markLog` swallows the refusal.
- A card-approved write has no `approval.auto` row. A standing-rule pass writes one without a path.
- Under auto-edits, control-character names always go to a card. Backslash names do leave an `approval.auto` path.
- So changing only the footprint fold would miss most cases. The supervisor must call the existing `room.wrote` port when no `file.written` row landed.

**Restart:** the footprint starts empty, as it does for every path (RM1). Nothing is rebuilt and no new row is added.

**Local lane:** it already calls `wrote`, and `#fileRefOf` passes odd names (it refuses NUL and network-style paths). Only the drop inside `Footprints.wrote` is wrong.

**Rejected:** Aegis's `unnamed: n`; leaving these writes out of `n`; counting events instead of distinct paths; raw text as the key.

## D2. `room.overlap` with no `path`
**Why:** `hsid`, `other`, `via` and `leaseId` already say who, whose and, through the lease, roughly where. A closed row with no path carries no agent text.

**Rate key**
- A pathless row is keyed on (`hsid`, `other`, `leaseId`, or `footprint` when there is none), once per 10 minutes. A write into one lease therefore cannot hide a write into another.
- Named and pathless rows never suppress each other.
- The room cap of 60 an hour is unchanged. Odd names add no new flood, because 60 plain names already fill it.
- Repeats inside 10 minutes write no row, but `n` still rises.

**Rejected**
- **Nearest nameable parent:** the parent may be uncarriable too, a folder in a file field misreads, and the agent gets to choose the key.
- **A marker field:** redundant with the missing path.
- **No row, count only:** the trespass stays unnoticed and is not tied to a lease.

**G-ROOM-06's falsifier becomes:** under an advisory lease, such a write gets the card line and exactly one `room.overlap` with no `path`. A denied write under an enforced lease still writes none.

## D3. The head value `unnamed`
**Why it is worse:** the fold keeps the **old** branch, so the room states something false ("on main"). Leaving an unnameable branch is invisible too, because its baseline is null.

**Who hits it:** ordinary users. Git allows `# @ = ! % & ' ( ) , ; < > { } | " $`, backtick, all non-ASCII, and names over 80 characters. `feature/#123` is enough.

**Contract**
- `ROOM_HEAD_UNNAMED = 'unnamed'` is valid in `from` and `to`. It is neither `refs/heads/…` nor hex, so a real branch called `unnamed` cannot collide with it.
- `branch` is absent when `to` is `unnamed`.
- The value is used only when HEAD is `ref: refs/heads/<name>` and git itself would accept the name. Anything else stays `bad-content`.
- A move between two unnameable branches writes no row. What the room says stays true.
- `room.joined` is unchanged (no `branch`).

**Rejected**
- **Commit id:** falsely says "detached", and means resolving an agent-named ref.
- **Hash of the name:** no reader.
- **Widening the branch pattern:** does not close the class. It could be a later comfort change.

## D4. Wording that must change now
Without it:
- the GUI puts an undefined path in the overlap sentence and quotes `unnamed` as if it were a branch;
- the agent notice says "to a detached commit".

It needs no new layout. The CLI prints neither notices nor HEAD.

# 2. BUILD BRIEF
All paths are under `/Users/ascend/Documents/GitHub/a-gnomon/`.

## Sub-phase 0: contracts
**`packages/gnomon-contracts/src/room.ts`**
- `ROOM_KIND_PAYLOAD_OPTIONAL['room.overlap'] = ['leaseId', 'path']`. The validator already checks `path` only when present. The `via`/`leaseId` rules stay.
- Export `ROOM_HEAD_UNNAMED`; `isRoomHead` accepts it.
- `room.lane` validator: refuse `branch` when `to` is `unnamed`.
- `ROOMS_DESCRIPTOR.head` gains `unnamed: ROOM_HEAD_UNNAMED`.
- Footprint comment: `n` includes writes whose path is not listed.

**`packages/gnomon-contracts/src/event.ts`**
- Update the comment near l.454 if it lists required keys. Labels do not change.

**Id re-pin, once**
- Current value: `sha256:83af06c9643eb5c84a5c3fcaa5debaa192ab7ce2511d6e0851e67c34c8146e12`.
- Regenerate `packages/gnomon-contracts/schemas/client-api.ids.json` (`scripts/write-schemas.mjs`) and `docs/specs/gnomon-client-api.md`.
- Then grep for both the full id and `83af06c9`: `docs/specs/gnomon.md` (about l.74), `packages/gnomon-contracts/.purpose` (about l.136), the contracts tests, and `packages/gnomon/test/{session-hide,voice-golden,voice-v2a}.test.ts`.
- `kitId` and `modAbiId` do not move.
- `test/linked-sessions-delta.ts` should need no edit, because it removes the room parts whole. If the inverse test fails, stop and report; do not re-pin the old id.
- The validators only loosen for real rows, so rows already logged on this branch stay valid.

## Sub-phase 1: kernel room (`packages/gnomon/src/kernel/room/`)
**`footprint.ts`**
- `footprintPlaceOf`, `observe` and `wrote` return `GatePlace` (with `nameable`) instead of null for an uncarriable path. Null now means only "not a write" or "under no root".
- `footprintPathOf` returns null when the path is not nameable, so no caller gets raw text.
- `FootprintFold`: use one key helper in both `add` and `has`. The map value is `string | null`, null for unnamed.
- The `footprint` getter filters nulls **before** taking the newest 64.
- The laneless `has` scan slices at the first `\0`, so the `\u0001` prefix is safe there.
- Remove "Nothing in the source reads this yet" from the `nameable` doc comment.

**`leases.ts` `overlapRows`**
- Stop returning `[]` for an uncarriable path. Emit the row without `path`, only when `!isRoomFilePath`.
- Apply the D2 rate key.

**`fold.ts`**
- `FoldOverlap` becomes `{hsid, other, path?, leaseId?, at}`.
- Rate state must come out the same from replay as live.
- Check that `roomsDigest` handles an absent path.

**`lanes.ts`**
- Add a pure `gitWouldAcceptBranch(name)`:
  - no component starts with `.` or ends with `.lock`;
  - no `..`, `@{`, control, DEL, space, or any of `~ ^ : ? * [ \`;
  - no leading, trailing or double slash; no trailing `.`; not `@`; no leading `-`.
- `parseHead` order: git rule fails → `bad-content`. Plain name → as today. Otherwise → `{ok: true, head: 'unnamed'}`.
- `branchOfHead('unnamed')` gives no branch.
- `laneBaseline` takes `unnamed` at join. The lane rate caps are unchanged.

**`identity.ts` `roomPlaceOf`**
- `head: 'unnamed'`, no `branch`.

**`service.ts` and `lines.ts`**
- `RoomNotice` overlap: `path?`.
- `RoomNotice` lane: add `head?: 'commit' | 'unnamed'`.
- Remove the `p.path as string` cast.
- In `#noticesOf`, a lane whose branch is withheld gets neither `branch` nor `head`.

| Case | Words |
|---|---|
| Overlap, no path | `wrote a file whose name Gnomon cannot show, which ‹other› also changed or leased.` |
| Lane, `unnamed` | `moved to a branch whose name Gnomon cannot show.` |
| Lane, commit | `moved to a detached commit.` |
| Lane, branch withheld | `moved.` |

The last row fixes a false statement today: `test/room-service.test.ts` l.740 expects "A worktree moved to a detached commit." for a branch move.

## Sub-phase 2: wiring and GUI
**`packages/gnomon/src/kernel/supervisor/supervisor.ts` `#recordWrite`**
- Rule: an accepted edit whose `file.written` row did **not** land calls `this.#o.room?.wrote?.(s.hsid, real)`. There are two places:
  1. `#markLog('file.written', …)` returned false: pass `place.abs`, but only when `rel !== null` (not the Claude memory folder).
  2. `place === null`: pass the file's realpath, only if realpath succeeds.
- `Footprints.wrote` places the path under the tracked roots and returns null outside them.
- This covers over-long paths, and a top-level name such as `..env`, which `#repoRel` skips today through `startsWith('..')`.
- `wrote` must not throw into the result path; guard the call.
- A backslash name under auto-edits reaches both `approval.auto` and `wrote`. It has the same key, so it counts once and writes one overlap.

**`packages/gnomon-gui/src/core/room-panel.ts`**
- Overlap with no path:
  - via lease: "‹B› edited a file whose name can't be shown, inside ‹A›'s lease on ‹target›. The edit went ahead."
  - lease no longer known: drop "on ‹target›".
  - via footprint: "‹B› edited a file whose name can't be shown, and ‹A› edited it too."
- `branchOf('unnamed')`: plain kernel words, "a branch whose name can't be shown", not quoted.
- Rebuild and re-embed the GUI bundle. Run `atelier system which` and `atelier check`, then the usual UI review.

## Spec: `docs/specs/gnomon.md` §3.10 (line numbers approximate)
- **l.1172 footprint:** "A path the room cannot carry in a row is counted in `n` and never listed." Delete the sentence saying `G-ROOM-02` does not hold.
- **l.1177 agent text and l.1179 Reading HEAD:** a branch git accepts but the room cannot name is recorded as `unnamed`.
- **l.1188-1189 rows table:** `path?` on `room.overlap`; the `unnamed` head on `room.lane`.
- **l.1196 caps:** the pathless rate key.
- **l.1218, l.1242, l.1270 (G-ROOM-06):** replace "no `room.overlap`" with "one `room.overlap` with no `path`", and name `wrote` as the source when no row carries the path.
- **l.1266 G-ROOM-02:** `n` counts every allowed file-tool write inside the roots, whatever its name.
- **l.1274 G-ROOM-10:** add main → unnameable → main as a falsifier.
- **`packages/gnomon/src/kernel/room/.purpose`:** the "G-ROOM-02 does not yet hold" text (l.218), the footprint source (l.214), the HEAD rule (l.201). Also the write paragraph in the supervisor `.purpose` and any affected contracts or GUI entries.

## Sub-phase 3: tests

| Test | Fails if |
|---|---|
| Fold: odd names count once, on rewrite and under darwin case folding, and once per lane; never in `paths`; 64 odd writes push out no named path | nulls are filtered after the slice, or the key is raw or per event |
| Session, in **ask mode**: a tab or newline name approved by card, and one passed by an Always rule: `n` +1, one pathless overlap, no `file.written` row | the `wrote` call is removed |
| Session: backslash name under auto-edits: `n` +1, one overlap | the two sources are keyed differently |
| Session: a top-level `..env` counts, and its overlap **has** a path | the trigger is "bad name" instead of "no row landed" |
| A write outside the roots or into the memory folder: nothing | the `wrote` call is too broad |
| Local lane: odd name gives the count and the overlap | `Footprints.wrote` still drops it |
| Restart: `n` is 0 | something was persisted |
| Two sessions write the same odd file: `via: footprint` | `has` does not hash |
| Two leases → two rows; repeat within 10 min → none; 61st in the hour → none; a pathless row does not suppress a named one | the rate key is wrong |
| The raw name is in no `room.*` row, `status.rooms`, tool result or notice | text leaks |
| Replay with pathless rows gives the same digest | the fold is impure |
| Contracts: absent path ok, malformed path refused; `unnamed` ok in `from` and `to`, refused with `branch` | the validator is too loose |
| Lanes: main → `feature/#1` → main gives two rows; the stale branch is gone from status and `gnomon_room`; join on an odd branch then leave gives a row; odd → odd gives none | the marker or baseline is missing |
| Git-invalid HEAD stays `bad-content` | `unnamed` became a catch-all |
| Notice and GUI sentences never contain `undefined`; `unnamed` is never quoted as a branch | wording was missed |

**Existing assertions that must change**
- `packages/gnomon/test/room-gate.test.ts` l.6-10 and l.194-214
- `packages/gnomon/test/room-leases.test.ts` l.483-494
- `packages/gnomon/test/room-lanes.test.ts` l.54-88: git-valid odd names become `unnamed`; git-invalid ones stay refused
- `packages/gnomon/test/room-service.test.ts` l.740
- `packages/gnomon-contracts/test/linked-sessions-contracts.test.ts`: head descriptor, plus new cases near l.305-319

`packages/gnomon/test/room-gate-session.test.ts` l.381 should stay as it is.

# 3. RISKS FOR AEGIS
1. **`wrote` placement.** It passes a realpath, while the gate judged the card's path. Check that a symlink swapped between the two cannot put the write in the wrong lane.
2. **Hiding.** Within 10 minutes, a second odd file in the same lease writes no row. I accept this because the reader is already told and `n` rises.
3. **Cap exhaustion.** Filling 60 an hour with plain names still hides later overlaps. This exists today and is unchanged.
4. **Spoofing.** An agent can write HEAD directly and make the lane read `unnamed`. It can already fake any plain branch, so it gains nothing new.
5. **Views.** Confirm a loop-only lane does not reveal `unnamed` or `commit`, and that the pathless overlap follows the same view rules as a named one.

**Side findings, not in this brief**
- **Likely security gap:** a **tainted** session's write to an uncarriable name also gets no file mark, because `#markLog` does not apply a mark whose row was refused. A later session reading that file would not be warned. Top-level `..name` files have the same gap, and they skip the taint counters too. This needs its own item in the taint work.
- **False GUI sentence:** "was denied… No card was raised" (`room-panel.ts` about l.427) shows for an overlap whose lease was enforced later, but a denied edit never writes an overlap. A GUI test asserts it (`room-panel.test.ts` about l.251). It is cheap to fix with the D4 wording.
- **Reftable repos:** from memory, these hold a stub HEAD of `refs/heads/.invalid`, which today's pattern would show as a real branch. The git-rule check would refuse it.

# 4. NOT VERIFIED
- No test, build, type check or id computation was run. That the inverse delta still holds is from reading it.
- That real Claude writes such a file after a card. The gate E run is the place to confirm it.
- That the tracked room roots always equal the supervisor's edit roots.
- Windows and Linux behaviour, and the reftable claim.
- Whether anything outside the kernel room and the GUI reads `room.lane` `from`/`to` or `room.overlap` `path`. My grep covered tests and some source folders, so the builder should grep all of `packages/`.
- Whether `event.v1.schema.json` itself changes when regenerated.
- Spec line numbers may have drifted, so match on the sentences.

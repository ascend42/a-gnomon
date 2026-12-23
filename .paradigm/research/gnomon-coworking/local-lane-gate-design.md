# Local-lane write gate: design and ruling, 2026-12-15

A local-model session writes files inside the `gnomon-local` child with no kernel permission request, so the room's edit gate (slice 11) cannot sit in the kernel for it. Aegis required the local lane to be gated before the linked-sessions arc merges. Arky designed "ASK" (the child asks the kernel before each write); Aegis ruled "build with these changes". Where the two differ, Aegis's ruling wins. Not built yet.

---

## Design: local-lane write gate (`#repo-room` x `#gnomon-local`)

Paradigm MCP tools were not available in this run, so there is no ripple, wisdom or fragility output; this rests on file reads only.

### Recommendation: B (ASK), alone. Closable in this arc.

**Why not the others**
- **A / C (push):** the gate's answer is not a function of rows alone. `inForce` reads the clock and live holder state (`room/leases.ts:664,693`), and the file's lane can differ from the session's (`room/gate.ts:109-112`). A pushed list goes stale with no row to trigger a re-push, and it puts a second copy of the lease logic in the child.
- **D:** the local child runs under the `session` profile, fixed at spawn (`local-session.ts:1532,1569`), which deliberately does not confine the worktree (`confine.ts:9-11`). The spec non-goal "No sandbox profile change per lease" (`docs/specs/gnomon.md:1152`) rules it out.
- **E:** not needed. Note that the working-tree spec already states the scope-out (`gnomon.md:1244`); that sentence must be rewritten.

### Wire (private to the two packages)
The JSONL protocol is defined in `packages/gnomon-local/src/rpc.ts:4-30`. Grep finds none of `tools_set`, `tool_request` or `gnomon-local-session` in `packages/gnomon-contracts/src`. No contract, client API id or mod ABI change, provided no new log kind is added (question 3).

- **Config** (`local.yaml`, `rpc.ts:50`): new optional `roomCheck: true`. The kernel sets it for attended, non-loop sessions at `local-session.ts:1505-1524`.
- **Child to kernel:** `{type:'write_check', id:'wc-<n>', toolCallId, tool:'write_file'|'edit', paths:[<abs lexical>, <abs resolveWrite target>]}`.
- **Kernel to child:** `{type:'write_verdict', id, allow:boolean, line?:string}`, closed fields, handled as a new case in `rpc.ts` `onLine` (`:204`).
- **Capability:** `model_capabilities` (`rpc.ts:180`) gains `writeCheck:true`.

### Child
- `ToolContext.leaseCheck?(paths)` in `confine.ts:86`, passed where the agent builds the context (`agent.ts:588`).
- Called at the top of `writeLocked` (`confine.ts:388`), inside the per-target lock and before `openWrite`. This covers both `write_file` and `edit` (`retrieval.ts:722-726`); the child has no other write tool (`tools.ts:95-156`, no bash).
- A deny throws with the kernel's `line` verbatim.
- No verdict within 5 s, or an abort: refused with one fixed child line (fail closed).
- The child does no lease canonicalisation. It sends absolute paths; `resolveWrite` already refuses a symlinked final component (`confine.ts:262`).

### Kernel
- Answer in `#wire`'s stdout handler, ahead of the serial queue, as `tool_cancel` is (`local-session.ts:1628-1633`).
- Call `room.gate({hsid, tool:'Write', input:{}, paths})`, where `paths` are the child's forms plus the kernel's own `writeForms` (`permission.ts:209`). The gate is synchronous (`service.ts:764`), and `relOf` plus `pathKey` do NFC, darwin folding and lane placement (`footprint.ts:69,219`).
- The deny line is `leasedDenyLine` or `ROOM_GATE_FAILED_LINE` (`lines.ts:51,59`), the same as the Claude lane (`supervisor.ts:3641-3644`).
- `write_check` lines are added to `hashOnly` (`local-session.ts:3028`) because they carry model-written paths.
- Deny row: `session.inject{why:'room-lease'|'room-lease-check-failed'}`, as the Claude lane writes at `supervisor.ts:3644,3907`.

### Skew
- The bundled child's tree hash is compiled in by tsup (`tsup.config.ts:36-39`) and verified at load (`local/bundled-runner.ts:10`), so the pin updates on build. I found no hand-pinned current hash, but I only grepped four test globs.
- A clone fallback exists (`tsup.config.ts:27`), so skew is possible.
- Old child, new kernel: capabilities lack `writeCheck`, and the kernel stops the session before its first turn.
- New child, old kernel: `roomCheck` is absent and the child never asks.

### Race
A mid-turn enforce needs no delivery; each write asks at write time. The window runs from the verdict to the open, truncate and write in the same process. It is the same kind as the Claude lane's allow-then-write window, and shorter. A write already past its verdict completes.

### Other enforcement points
- **Git verbs: covered (inferred).** `leased: room.gitGate` (`daemon.ts:1266`), and local calls reach `GitVerbs` through `kernelSdkTarget` (`tool-broker.ts:234`). I did not confirm that LocalLane receives that same instance.
- **Loop land: covered.** It is kernel-side (`service.ts:816`).
- **Footprint: a gap.** Footprints read only `approval.auto` and `file.written` (`footprint.ts:34`). The local lane writes neither; `#memoryTool` writes only the edit ledger (`local-session.ts:2745`). Local writes therefore produce no footprint and no `room.overlap`.
  - Fix in the same slice: on a successful edit end event, call a new `RoomService.wrote(hsid, abs)` that feeds `Footprints` and `#overlap` (`service.ts:463`).
  - Hoist that above the `!s.memory` return at `local-session.ts:2731`.

### Tests
- **gnomon-local:** `writeLocked` asks before open; deny leaves the bytes untouched and returns the line verbatim; timeout refuses; no asks without `roomCheck`; `edit` path; verdict parser is closed.
- **Kernel unit:** verdict from the gate; fail-closed line; hash-only row.
- **Lane test** (`test/room-local-lane.test.ts`, with `fakeOpenAI`):
  - the human enforces, a local `write_file` is refused and the file is unchanged;
  - release, then the write passes;
  - a symlinked parent into the lease is denied;
  - a footprint and overlap row follow a local write;
  - a child without `writeCheck` is stopped.
- New falsifier `G-ROOM-13`, the `gnomon.md:1244` rewrite, and both `.purpose` files.

### Size
One slice: about 250 source lines and 350 test lines.

### Not read
`client.ts`, `cli.ts`, `adapters/local/runner.ts` (the kernel-side parser, which needs the new event kind), and most of `agent.ts`.

### Questions for Aegis
1. Every local write now fails closed when the kernel gives no verdict in 5 s, even with no lease in the room. Accept?
2. An old child without `writeCheck`: stop the session (my recommendation), or open it and mark it unbound?
3. Deny row: I did not check that `session.inject`'s contract payload accepts these fields from the local lane. If it does not, the fallback is `tool.brokered{decision:'refused'}`. A new kind is forbidden because it would touch contracts.
4. Footprint feed: the in-memory `wrote()` (my recommendation), or real `file.written` rows? The rows would also feed file marks, checkpoints and the reset ledger, which is a wider blast radius.
5. Accept the verdict-to-write window as equal to the Claude lane's?
6. Brokered MCP tools that write files stay unbound, as on the Claude lane (`gnomon.md:1244`). Confirm that residual stays documented.

---

## Aegis ruling: local-lane write gate (option ASK)

VERDICT: build with these changes. ASK is the right design; do not scope the local lane out.

### Rulings

1. **Sound.** The only filesystem mutations in `packages/gnomon-local/src` are in `confine.ts`: `mkdir` :344, `open` :373/:378, unlink of a file this call created :397, `writeFile` :412. `write_file` (tools.ts:144) and `edit` (retrieval.ts:722) both reach `writeLocked` (:422, :435). No shell, rename, copy or extract; memory tools are kernel-brokered; the spill store is in memory. The model supplies arguments only, so it cannot skip a check in child code. Three gaps:
   - **Check A, write B.** `verifyHandle` (:283-288) proves only that the handle is inside the roots, not that it is the path that was checked. A parent symlink swapped after the verdict lands elsewhere in-root. The model cannot make symlinks, so the residual is no worse than the Claude lane's, but it closes cheaply (change 1).
   - **mkdir before the check.** `prepareTarget` (:344) runs before the lock, so a denied `write_file` still creates directories inside a leased tree. The Claude lane does not (change 2).
   - **Optional hook.** `leaseCheck?` skips silently if a context builder omits it (change 3).

2. **Accept fail closed at 5 s, always.** The verdict is synchronous and ahead of the queue, so the cost is one event-loop turn; a kernel that cannot answer in 5 s cannot serve the session anyway. A pushed "no lease" fact is the stale-list design you rejected. The fixed line must say "retry". Set `roomCheck` only when `room` exists.

3. **Stop.** A visible mark does not enforce a human's lease. `parseSessionConfig` (rpc.ts:81-133) ignores unknown keys, so an old child drops `roomCheck` silently: the capability is the only signal, and the kernel must see it before writing the first prompt (change 5).

4. **`session.inject`.** I found no closed key list or validator case for it in event.ts (only versioned fields at :591), and it is `sensitive` (:476); the Claude lane writes `why` the same way (supervisor.ts:3644). `tool.brokered` is wrong: its keys are closed with no `why` (:800) and it would record a native write as a brokered call. Fields: `{hsid, origin:'kernel', hash, bytes, why, toolUseId}`. Never in clear: any path, the repo-relative form, the verdict line. Add `write-check` to `hashOnly` (local-session.ts:3028).

5. **In-memory `wrote()` is acceptable.** A footprint never produces a deny (gate.ts:17-22). It does breach RM1 as written. Spec sentence: "Membership, lanes and leases are a fold of kernel-signed rows; replay rebuilds them. Footprints are live advisory state the kernel gathers from writes it allowed; they never cause a deny and start empty after a restart." Feed `wrote()` the kernel's form (`#fileRefOf`, :2761), only for a call that got an allow.

6. **Bounds** (change 4). Nothing is awaited before the queue, so it cannot stall; a flood costs only the child's own session.

7. **Git: confirmed.** One `GitVerbs` with `leased: room.gitGate` (daemon.ts:1259-1266), passed to `LocalLane` (supervisor.ts:1240), refused before run (kernel-verbs.ts:377-384). **MCP: accepted limit**; tool-broker.ts has no room gate. The comment at local-session.ts:1477 says local MCP servers are write-denied, which would make the limit narrower here.

8. **Other.** The mkdir gap above. Also check that the room's holder downgrade sees the local lane's own taint and manual state (`s.tainted` :2433, `#mode` :2663).

### Changes
1. Send `[lexical, p, realpath(parent)/basename]`; after open, `realpath(p)` must be one of the sent forms, else refuse (and unlink if created).
2. Ask before `mkdir`, or create no directory until allowed.
3. `roomCheck` true with no `leaseCheck` throws in `writeLocked`.
4. Kernel bounds on `write_check`:
   - line starts with `{"type":"write_check"` and is at most 32 KiB; closed keys;
   - `id` and `toolCallId` match `^[A-Za-z0-9_:-]{1,64}$`; `tool` is a closed enum;
   - `paths` has 1-3 entries, each absolute, at most 4096 bytes, no NUL, and lexically under a session root before any realpath;
   - one open check per `id`, at most 256 per turn; anything else gets a deny verdict, or no answer if there is no usable id;
   - `toolCallId` is a label, not validated against queued state.
5. Hold the first prompt until `writeCheck:true` is seen; otherwise stop.
6. Child accepts `write_verdict` as a closed command: unknown id refused, `line` at most 512 chars, control characters stripped.
7. A successful edit end with no allow verdict stops the session.
8. `session.inject` row as in 4; no `tool.brokered` fallback.
9. Spec sentence in 5; update `supervisor/.purpose:41`.

### Tests
- Real `gnomon-local` child plus the fake model: human-enforced lease gives deny line verbatim, file bytes unchanged, no directory created, `session.inject{why:'room-lease'}`, no path in any row.
- Same rig: no lease allows; kernel silent for 5 s refuses.
- Parent symlink swapped after the verdict is refused.
- Symlinked target under a lease is denied via the kernel's forms.
- Old child stopped before any prompt.
- Each bound in change 4.
- `edit` and `write_file` both ask.
- `wrote()` raises `room.overlap`; footprint empty after restart.
- A failing gate with and without a foreign enforced lease.

### Verified versus not
Verified by reading: confine.ts write sites and lock, rpc.ts, gate.ts, service.ts:764-776, the cited local-session.ts, daemon.ts, supervisor.ts and kernel-verbs.ts lines, event.ts key lists. Nothing was run.

Not verified: the kernel driver's handling of unknown child line types; `session.inject`'s validator beyond those greps; that every git verb passes :377; MCP write denial; the room's view of local taint; that a resumed Claude footprint starts empty; `writeForms` internals.

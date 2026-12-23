# Room wiring plan: slices 10, 11 and 12 (Arky, 2026-12-15)

Arky's review of the room core (slices 7-9, commit 73208a61) and the wiring plan for the three slices that connect it to the kernel. The 14 builder decisions are confirmed except 8 (overruled for human-enforced leases) and 13 (incomplete). Aegis reviews slices 10, 11 and 12 before each merges; one point Aegis must rule on in slice 11: the permission gate fails OPEN on its own error ("the lease is not a sandbox boundary").

## Design: #repo-room wiring (slices 10-12)

Read = file:line cited. Inferred = marked (I). All paths under /Users/ascend/Documents/GitHub/a-gnomon/packages/gnomon/src/kernel unless given.

### The 14 decisions
1. Confirm. fold.ts:268,277 needs it. Spec: "gen starts at 1 and rises only on lease.renewed; enforced and released rows carry the gen they acted on."
2. Confirm (leases.ts:256,292). Spec: "The 5 minutes run from the lease's end (expiry or earlier release)."
3. Confirm (room.ts:287 already says so). Spec: "bad-params and a malformed target write no row."
4. Confirm. Spec: "An unknown resource has lane scope and the 1..15 bounds."
5. Confirm; refusing would make a real file unleasable. Spec: "`*` is a literal character." Say "no globs" in the tool description.
6. Confirm; release-first is forced by the fold's cap check (fold.ts:259). Spec sentence: yes, as the builder wrote it.
7. Confirm (RM3). Spec: "A tainted holder's renew of a kernel-enforced lease releases it and retakes it advisory under a new leaseId."
8. OVERRULE for human-enforced leases. leases.ts:659-661 lets session B take a shared lease and then write through a human-enforced shared lease: B's own lease makes a write pass (RM4 breach, an agent undoes a human act). Fix in `inForce`: the shared exemption applies only when `l.enforcedBy === undefined`. Spec: "A human-enforced lease stops every session but its holder, whatever its mode."
9. Confirm; kernel worktrees are already name-checked (git/kernel-verbs.ts:851). Spec sentence: yes.
10. Confirm. Spec: "The first readable HEAD is the baseline and writes no row."
11. Confirm; no contract change this arc. No sentence.
12. Confirm. Spec: "n stops at 4096."
13. Confirm, but incomplete: checkWrite (leases.ts:690) filters the OTHER's view only. A non-full asker's write still yields `room.overlap{hsid, path}`. Skip overlaps when the asker's view is not `full`. Spec sentence for both directions.
14. Confirm (fold.ts:220,292). No sentence.

### The three flags
- In-memory inputs: acceptable. A restart sweeps or re-joins every session (fresh join time), and session cards expire at drain (supervisor/supervisor.ts:4283). Spec: "Hold-back marks last one kernel lifetime."
- Late taint: must change in slice 11, before the git choke point is live. The service watches commits for the row `#taintRow` writes (supervisor.ts:1821) and queues the same release-and-retake (I: row kind not read). No supervisor call.
- Folded lease key: acceptable; contracts are shipped. Spec: "A lease row's path is the comparison key (lower-cased on darwin)."

Also found: `taintOf` returns null for a session not in `#sessions` (supervisor.ts:4528-4531), so a local-lane session reads as untainted. The `tainted` port must return true for an unknown hsid.

### Shared shape (all slices)
New `room/service.ts` (`RoomService`): owns RoomEngine, Footprints, LaneRateState, the queue, one timer, the watchers. Built in lifecycle/daemon.ts beside GitVerbs (1250-1271; before the supervisor, late-bound names as daemon.ts:1268), seeded like configPrefs (daemon.ts:1777-1786), closed beside `gitVerbs.close()` (daemon.ts:778).
- Queue. The git queue is per checkout root (git/kernel-verbs.ts:208,329); main and a worktree differ, so it cannot serve. Use ONE kernel-wide promise chain in the service; a join can move a session between rooms (leases.ts:575), so per-room is wrong.
- Order per operation: refresh live inputs, call the engine, `await log.append` each row in order, answer. Observation happens ONLY in the service's `log.onCommit` listener, with seq (listeners run before release, daemon.ts:1553; (I) append resolves after them: assert it in a test). An append failure answers ENGINE and queues a release of leases already taken.
- Live inputs, pulled, not pushed: `setWorking` from `turnPermits.length > 0` (supervisor.ts:4278), `setPendingCards` from the broker's session-bound count (I: git-verb cards live outside `s.pending`, kernel-verbs.ts:362), through one read-only supervisor getter. `noteActivity`: the commit listener, on `turn.*`, `approval.auto`, `file.written` rows of a participant. `footprintHas`: Footprints, fed by the same listener; roots from `#editRoots` (supervisor.ts:2395) with prefix `relative(place.top, root)`. `noteBlocked`: inside the service's git and land gates.
- Timer: after each observed room row, `min(engine.nextDeadline, laneNextDeadline)`, one unref'd setTimeout (scheduler/scheduler.ts:142-143); never `holdIdle` (scheduler.ts:392).
- Lines: new pure `room/lines.ts`; holder = `sessionNames.nameOf` (human-set only; verify) else hsid tail.

### Slice 10: membership and tools
- Supervisor, three sites for four events: join after supervisor.ts:1824 (skip guard respawns; `resumed: r && !g`; view `lane-state` when `s.loopOrigin`); leave in `#onExit` after 1973, reason `s.drained ? 'drained' : 'exited'` (set at 4302); refused resume in a catch at 1400-1404. Boot: `orphanSweep(keep = resumable hsids)`.
- Local lane join/exit sites: not read; the builder finds them in supervisor/local-session.ts.
- Tools: new `room/verbs.ts` (KernelVerbSet, closed schemas). Compose at supervisor.ts:2298 (omit for loop sessions) and local-session.ts:1651; widen the server guards at 2298 and 1598. Permission: add ROOM_TOOLS to `kernelTool` at 3580; 3583-3592 then gives the `kernel-verb` row and the loop deny. The spec's `:3572` is stale. `call` also refuses `s.loop`.
- Caps in verbs.ts per hsid, before the queue, no row: 6/min, 30/min, 1 per 30 s.
- Fence: new pure `room/fence.ts`.
- Host line: `ROOM_GUIDANCE` in supervisor/host-guidance.ts:15-28, added when the session has a room. Check it does not change the resume layers hash (supervisor.ts:1682).

### Slice 11: where leases act
- Files: ONE call in `#onPermission` after 3594, `room.gate({hsid, tool, input})` returning `{deny?, cardLine?}`. Deny writes "Leased by X until T; the human enforced it." through `#write`, no card. `cardLine` is spliced at 3790 like `unreviewedLine` (Bash first-word rule included). `room.overlap` comes from the commit listener on footprint rows, so the pass is untouched and every allow route is covered.
- Git: git/kernel-verbs.ts `#run` after 371: `this.#o.leased?.(s)` then `#refuse(..., 'leased', line)` (reason exists, contracts event.ts:1422).
- Land: git/land.ts:449 beside `humanBusy`; plumb as humanBusy is (loops/land.ts:98,313; runner.ts:185,354; wire.ts:212). The waiting row is loops/land.ts:352.
- HEAD watcher in the service: `fs.watch` on HEAD's directory (I: git renames HEAD), unref'd, refcounted per lane, closed at last leave and at `close()`.
- Decision 8 and 13 fixes, taint downgrade.

### Slice 12: human surface
- socket/dispatch.ts: port beside `prefs` (510-513); `status.rooms` beside rules (726) behind the `rooms` feature (pattern 770); routes after 1155-1163, `connId: s.connId`. socket/log-append.ts:57-82 gains both kinds. daemon.ts:2088.
- Assembly: per-view shapes, `validateStatusRooms` before emit. Spec gap: `hidden:{n}` against view `lane-leases`. Ruling: a session this principal hid is listed at `lane-leases` and counted in `hidden.n`, at read time. Needs a sentence.
- CLI: new cli/room-cli.ts, registered as cli/gnomon.ts:25,60; connects as cli/rules-cli.ts:185-192; reads `status`.

### Tests (packages/gnomon/test)
- 06 room-write-gate; 07 room-requests; 08 room-git-gate (real git); 09 room-fence, room-lines, room-cli; 11 room-loop; 12 room-local-broker (digest equals replay); 13 room-card-count; room-two-sessions (daemon, fake Claude; process exits with a lease pending).
- Ship gate E (real Claude, real sandbox): two sessions in one checkout list and call the four tools; an Edit under a human-enforced lease shows the deny line; a `git checkout` in the sandbox produces `room.lane`.

### Riskiest call site
supervisor.ts ~3594: a gate ahead of every edit pass. A throw leaves a request unanswered; a bad path denies edits. Keep it to one total call that returns null on any error (fail open: the lease is not a sandbox boundary), and resolve the path with auto-edits' own resolver (supervisor/auto-edits.ts; not read in detail). Everything else reaches the room through commits, so the supervisor has one call per event: join, exit, refused resume, permission.

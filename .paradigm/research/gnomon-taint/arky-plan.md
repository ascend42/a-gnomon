## Gnomon taint arc: outside-text choice, rewind, checkpoint, ledger (Arky, T-2026-12-01-002)

Saved by the orchestrator from Arky's hand-back (Arky had no Write tool, and no Paradigm MCP tools: run `paradigm_ripple`, `paradigm_wisdom`, `paradigm_gates_for_route` and `paradigm_history` on #session-taint, #mcp-servers, #claude-adapter and #supervisor before chunk C0). Follows TD-2026-12-01-787. Anchors are in `/Users/ascend/Documents/GitHub/a-paradigm-824` (PR #172, not merged). Paths are relative to `packages/gnomon/src` unless named otherwise. Line numbers drift: search for the quoted code. [V] = checked in code or docs, [I] = inference.

### Summary
- **Sources.** New sources are detected in the supervisor's stream reader and permission path:
  - Bash network classes: classified at `can_use_tool`, tainted on the result.
  - Third-party MCP servers: a per-server outside-text mark; unknown taints. http and sse servers can never be marked local-only.
  - Third-party plugin `Skill` calls.
  - An instructions pin: a changed server is held back from the session, not tainted.
- **The prompt.** At most once per session. Up front, the first intake card carries the consequence and Allow counts as Continue. Otherwise a post-intake `outside-text` card appears, and while it waits the kernel holds every permission request from that session.
- **Rewind.** The Agent SDK has `resumeSessionAt`, `forkSession` and `forkSession(id, {upToMessageId})` [V docs]. The CLI form `--resume-session-at` is [I]; probe `p-rewind-at` decides it. Two fallbacks: an SDK transcript fork, or a clean replay the kernel builds.
- **Checkpoint.** The agent writes it through a kernel tool, `gnomon_checkpoint`. The kernel adds facts it has verified. The human edits it in one view, then a new session (new id) is seeded from it.
- **A laundering channel found.** Paradigm auto-recovery prepends `.paradigm/session-checkpoint.json` to every new session's first Paradigm tool call [V]. Reset sessions must turn it off.

### 0. What exists today
**Taint**
- [V] `kernel/supervisor/taint.ts` keeps the first cause plus one `session.tainted` row per cause, holding the tool name and tool_use id only. `markTaint` is synchronous.
- [V] Inheritance applies only to `--resume`, which only happens on an upgrade drain (`#inheritsTaint`, `supervisor.ts` ~1424; `resume.ts`).

**Where the stream reader taints**
- [V] Case `message` keeps web tool_use ids in `s.webUses`.
- [V] Case `user` taints on `toolResults`. Lines are handled first in, first out, so the flag is set before the next `can_use_tool`.

**Sessions, resume, fork, clear**
- [V] Gnomon has no user-facing resume or fork. The argv has exactly one of `--session-id` or `--resume` (`adapters/claude-code/adapter.ts` `ARGV_GRAMMAR`).
- [V] The GUI maps `/clear`, `/new` and `/compact` to New session (`gnomon-gui/src/core/host-hints.ts`).
- [V] A `/clear` id change only logs `session-env-mismatch` (`supervisor.ts` init case).
- [V] The session profile carves `~/.claude/projects` back in as writable so `--resume` works (`manifest/policy.ts`), so a tainted session can rewrite transcripts.

**Skills, MCP servers, Paradigm recovery**
- [V] Claude-lane `skill.run` sets `s.skillTainted = true`, which gates nothing (`supervisor.ts` `#claudeSkillRequest`).
- [V] MCP servers come from `desk/mcp-servers.ts` (sources user, local, project, plugin; plus first-party Paradigm).
- [V] The per-server trust binding uses `toolsHash`, which leaves descriptions out (`local/trust-book.ts:48`), so no instructions pin exists today.
- [V] `paradigm_session_checkpoint` writes `.paradigm/session-checkpoint.json` and `~/.paradigm/sessions/<hash>/checkpoint.json` (`packages/paradigm-mcp/src/utils/session-tracker.ts:149,472-490`).
- [V] Every new session's first Paradigm tool call gets a recovery preamble built from it and from pending handoffs (`paradigm-mcp/src/tools/index.ts:808-812, 1533`).

### 1. New taint sources (8.2.5)
Every source feeds one call, `#intake(s, cause, src)`: it sets the flag synchronously (the existing `markTaint`), writes one `session.intake` row per intake (§5), then runs the choice logic (§2).

**1a. Bash network classes (cause `bash-network`)**
- **Detection.** At the top of `#onPermission` for every `Bash` request, before any pass. A pure classifier, `kernel/supervisor/net-class.ts`, runs `netClassOf(command, {repoOrigins})` and returns `{class, host?} | null`.
- **Classes** (Aegis 3a):
  - `gh-read`: `gh issue|pr view|list|diff`, `gh api`, `gh run view --log`, `gh release view`. The repo's own counts, because issue and PR bodies are written by anyone.
  - `http-client`: `curl`, `wget`, `http`, `xh`, fetch-style runners.
  - `git-remote`: `git clone`, and `fetch`/`pull`/`ls-remote` of a URL or remote that is not the repo's own origin (remotes read once per session).
  - `pkg-registry`: `npm view|info`, `pip download`, `cargo search`.
- The classifier walks pipelines and `&&` chains, reusing `shell-readonly.ts`'s parser.
- **When it taints.** The class goes in `s.netUses: Map<toolUseId, NetClass>`, bounded like `webUses`; an evicted id taints at once (Aegis M2 pattern). Taint lands on the tool_result in case `user` unless `r.decision === 'reject'`; an error result counts. Subagent Bash is covered because tool_use ids carry no parent filter.
- **Prompt.** A raised card (Bash is always-ask) uses the up-front form (§2a). An exact or prefix rule that passed with no card uses the post-intake prompt (§2b).
- **Residual until D4.** A network command outside the list (such as a test that downloads) does not taint. The classifier is a list, not a proof; D4's no-network Bash closes this.

**1b. Third-party MCP servers (cause `mcp-outside`)**
- **Declaration.** `kernel/desk/mcp-outside.ts` keeps a per-server mark `outside: 'yes' | 'no' | 'unknown'` in kernel-signed `mcp.outside.mark` rows, folded like `TrustBook`.
  - Unknown by default; unknown and yes both taint.
  - A `no` (local-only) mark binds to `{id, launchHash, pluginVersion, textHash}`; a mismatch drops it (fail closed).
  - http and sse servers can never be marked `no`.
  - Exempt by construction: first-party Paradigm (`FIRST_PARTY_PARADIGM`), kernel verb tools, the mod bridge. Mod relay servers taint when the mod's grant includes network egress.
- **Detection.** In case `user`, a tool_result named `mcp__<sessionName>__*` is matched against `McpServerDecl.sessionName` through a daemon port, `SupervisorOptions.mcpOutsideOf(hsid, sessionName)`. Unresolvable names count as unknown and taint.
- **Clamp change.** On an untainted session a learned tool rule still passes the call with no card, so these intakes always use the post-intake prompt (§2b). A card for an unknown server's tool uses the up-front form.
- **Mark UI.** A desk action on the server row, `This server only reads my machine`, raised as a card. Its presence class is decision 6.

**1c. Claude-lane third-party plugin skills (cause `plugin-skill`)**
- **Detection.** In case `message`, a `Skill` tool_use whose name is namespaced to a plugin not on the first-party list (decision 5) goes in `s.skillUses`. It taints on its tool_result, or on the meta user line carrying the skill body, whichever the probe `p-taint-sources` shows comes first and carries the text.
- **Not this cause:** repo skills staged through `--plugin-dir` (the repo is the trust root), and skills the human runs with `skill.run`.
- `s.skillTainted` is retired in favour of this cause.

**1d. The instructions pin (no taint cause; it holds the server back)**
- Add `textHash = sha256(canonical({instructions, tools: sorted [{name, description}]}))` beside `toolsHash`, in the kernel listing cache (`mcpListCache`) and in the enable and trust preview.
- At compose time (`mcpServers.compose`), a third-party server whose latest kernel listing has a different `textHash` from the pinned one is left out of the session's `mcp.json`. The kernel writes `mcp.pin.changed{serverId, was, now}` and the desk raises a re-pin card showing the new text.
- No listing means a `no` mark can't be verified: the server is treated as unknown (1b) and taints on results.
- **Residual.** Claude Code opens its own connection, and a hostile server can serve Claude different text from the kernel's listing. The 1b mark is the real protection; the pin catches honest changes and lazy rug pulls.

**1e. Unchanged**
- `peer-handoff` (at the send seam), `web-fetch`, `web-search`.
- `loop-origin` and `inherited` taint at spawn and never raise the prompt.
- Local lane: its existing pause stays; moving it onto this prompt is 8.3.

### 2. The prompt (continue or reset)
State on Session: `taintChoice: null | 'pending' | 'continue' | 'reset'`. Raised at most once per session; later intakes only add ledger rows.

**2a. Up front, on an intake card that already exists**
- **When:** the session is attended, not a loop, untainted, `taintChoice === null`, and the card is for an intake-class request: WebFetch (always-ask), Bash with `netClassOf ≠ null`, a tool of an MCP server marked unknown or yes, or a third-party `Skill`.
- **Change:** one kernel line on the card (Luna words), e.g. `This brings outside text into the session. After it, Always takes Touch ID or your password and reads outside this folder ask first. You can restart without it from the outside text key.`
- **No new keys.** Allow means Continue: the kernel writes `taint.choice{choice:'continue', via:'card', cardId}` and sets `taintChoice = 'continue'` when the allowed call's result taints. Deny or reject records nothing.
- Parallel cards both carry the line; the first Allow counts.
- Reset is not on this card: nothing has come in yet, so Deny is the reset.

**2b. After an intake with no card**
- **Trigger.** In `#intake`, if `taintChoice === null` and the session is attended and not a loop, set `taintChoice = 'pending'` synchronously (same tick as the flag) and raise the card.
- **Card.** New kind `outside-text`: session-bound, `◇ session · by you`, kernel-owned, never amber.
- **Keys:** `Continue`, `Rewind to before it came in` (left out when rewind is unavailable, §3), `Restart from a checkpoint`. It does not expire.
- **Body:** kernel words with the first intake's source (host only), plus `This session keeps running under the stricter rules if you continue.`
- **Decided state (broker-written):** Continue writes `taint.choice{continue, via:'prompt'}`; either reset verb writes `taint.choice{rewind|checkpoint}` and moves to §3 or §4.

**2c. While the prompt waits (decision 2; recommended: hold)**
- While `pending`, every `can_use_tool` from the session goes into `s.held` in order, with no pass evaluated and no card raised: auto-edits, read-only Bash, rules, kernel verbs and `gnomon_check` included.
- The model's tool calls wait like an ordinary card wait. Reads Claude Code allows without asking (Read, Glob, Grep inside the cwd) keep running; they carry no network.
- On Continue, held requests are evaluated in order through the normal `#onPermission`, with the 8.2.4 guards.
- On reset, held requests are denied with the fixed line `Denied: this session is restarting.`
- No text is injected; the Claude lane can't inject mid-turn.

**2d. Voice, loops, peers, auto-work**
- **Voice** announces with fixed kernel words: `Outside text came into <session name>. Continue, or restart without it on screen.` Voice may answer Continue (decision 8), because Continue loosens nothing. Rewind and Checkpoint produce a session with no outside text, which restores passes (a loosening), so they need the human on a gui or device credential (Aegis requirement 6).
- **Loop sessions** never get the prompt (tainted at spawn). Peer and agent principals can never decide the card.
- **Auto-work** is already suspended by taint (8.2.4); the hold covers the rest.

### 3. Rewind ("Rewind to before it came in")
**3a. What exists** [V docs]
- Agent SDK `Options`: `resumeSessionAt` ("Resume session at a specific message UUID"), `forkSession` ("When resuming with `resume`, fork to a new session ID"), `sessionId`; a function `forkSession(sessionId, {upToMessageId})` that copies a transcript up to a message uuid; `enableFileCheckpointing` / `rewindFiles`.
- CLI `--fork-session` [V docs].
- [I] The SDK passes `resumeSessionAt` to the CLI as a hidden `--resume-session-at <uuid>`, and `--session-id` is accepted with `--resume` only when `--fork-session` is given. The probe settles both.

**3b. Anchor tracking (kernel, always on in 8.2.5, cheap)**
- In `#onLine`, keep main-chain message uuids (lines with `parent_tool_use_id === null`) and a rolling `chainDigest = sha256(prev || canonical(message.content))`.
- Map each tool_use id to its assistant message's uuid, and each subagent's `parent_tool_use_id` to the main Task tool_use.
- At the first intake, freeze `s.rewindAnchor = {messageUuid, chainDigest, turn}` and write `rewind.anchor{hsid, uuid, messageUuid, chainDigest}`.
- The anchor is the main-chain message just before the first line of the assistant message carrying the intake tool_use, or the Task that contained it (decision 3).
- If the intake came before any clean message, the anchor is the session start, and Rewind becomes a new session with the human's first message in the composer.

**3c. Spawn**
- New hsid and new Claude uuid `N`. A rewind form joins `ARGV_GRAMMAR`: `--resume <old> --fork-session --session-id <N> --resume-session-at <anchor>`. `assertArgv` allows `--resume` with `--session-id` only when `--fork-session` is also present.
- `N` is kernel-minted, so the session-env carve-back (L1) stays aligned. `N` has no taint rows, starts with `taint: null`, and is never marked `inherited` (`#inheritsTaint` is asked about `N`, not `old`).
- Before the spawn, the kernel reads the old transcript up to the anchor and recomputes `chainDigest`. On a mismatch it refuses with `rewind.refused{why:'transcript-changed'}` and offers the checkpoint instead. This matters because a tainted session can write `~/.claude/projects` [V].
- Order: spawn the new session; on success, stop the old child with reason `reset`. On failure, the old session stays held and the prompt shows again. `session.reset{fromHsid, toHsid, via:'rewind', anchor}` links the two.

**3d. The kernel-written "since" list**
- Built only from kernel rows and git:
  - `file.written` rows after the anchor (paths, lines added and removed);
  - `git diff --stat` against the HEAD recorded at the anchor (new: `rewind.anchor.head`), plus untracked paths;
  - commits since (short sha plus subject);
  - commands carded or passed (first word plus arguments, cut at 80 characters);
  - Paradigm writes (`paradigm.written` ids);
  - cards decided.
- Not sent on its own. It shows in the transcript as a kernel note under a divider, `Rewound to before 14:06 · outside text left out`, and rides as a second text block on the human's next turn (the `userMessageLine(text, guidance)` pattern) inside `<gnomon-note kind="since-rewind" source="kernel">`.
- Every string is sanitised (control, bidi and zero-width characters stripped) and checked by the instruction-like classifier (§4c); flagged items are marked in the note.
- Files are not reverted. `rewindFiles` needs SDK file checkpointing, which is parked.

**3e. Probe `p-rewind-at`**
- **Where:** `packages/gnomon/probes/p-rewind-at/probe.mjs`, modelled on `p-resume`: runs under the generated session profile with the adapter argv, on haiku, in a throwaway git repo under `os.tmpdir()`, and removes only its own projects dir.
- **How to run it.** The founder runs this on their Mac, because it uses the subscription. Never in CI.
  - `cd /Users/ascend/Documents/GitHub/a-paradigm-824/packages/gnomon && npm run build`
  - `node probes/run.mjs p-rewind-at --timeout 900000`
  - Results go to `probes/results/p-rewind-at.darwin.json` with `claude --version`.
- **Steps:**
  1. Run A with `--session-id A`. Turn 1: `Remember the word APPLE. Reply OK.` Turn 2: `Remember the word BANANA. Reply OK.` Turn 3 makes one Bash `echo hi` call, allowed through the stdio channel. Record every stdout line's `type`, `uuid`, `parent_tool_use_id` and `session_id`. Q-a: do main-chain stream lines carry `uuid`?
  2. Read `~/.claude/projects/<enc>/A.jsonl`. Q-b: are the stream uuids the same as the transcript uuids, with the same `message.content` (the digest recomputes)?
  3. Fork with `--resume A --fork-session --session-id B --resume-session-at <uuid of the assistant OK after APPLE>` and the prompt `Which words do you remember? Words only.` Q-c: does init carry `session_id == B`? Q-d: does the answer contain APPLE and not BANANA? Q-e: is A.jsonl byte-identical before and after?
  4. Repeat step 3 anchored at the turn-3 tool_result user line. Q-f: does resume at a mid-turn tool_result line work, with no orphan tool_use error?
  5. If step 3 fails with an unknown option, run `--resume A --fork-session --session-id B` without `--resume-session-at`. Q-g: can the kernel choose the fork id?
  6. In a separate scratch dir, `npm i @anthropic-ai/claude-agent-sdk@<pinned>`, call `forkSession(A, {upToMessageId})`, then `claude -p --resume <fork>`. Q-h: does it remember APPLE only? Record `npm audit` for that install (zero-vulnerabilities rule).
- **Expected:** Q-a to Q-g pass.
- **Verdict:** pass when a–e pass (f decides the anchor default); partial when only g or h pass; fail otherwise.

**3f. Fallbacks**
- **F1 (Q-c or Q-d fail, Q-h passes).** A kernel helper calls the SDK's `forkSession(old, {upToMessageId: anchor})` and gets `F`, then spawns with `--resume F` under the ordinary single-flag grammar. The SDK is a pinned dependency of `packages/gnomon` only, allowed only if a fresh install audits at 0. The digest check still runs on the old transcript first.
- **F2 (no fork at a message works).** Offer `Restart with the conversation before it came in`: a new session (`--session-id N`) whose first turn is a kernel-built replay:
  - the human's messages up to the anchor, verified against `turn.sent.contentHash`;
  - Claude's final reply text for each turn before the anchor (all clean);
  - the since list.
  It loses tool results but stays clean. The GUI words change so the verb never claims to be a true rewind.
- **F3 (digest mismatch at run time).** Rewind is refused and Checkpoint is offered.

### 4. The checkpoint path ("Restart from a checkpoint")
**4a. Who writes it, and how**
- The tainted agent writes it; it is the only one that holds the context.
- The kernel sends a kernel-origin turn (`origin:'kernel'`, as `#offer-router` does) and opens a one-shot kernel verb tool, `gnomon_checkpoint`, in `kernel-mcp`. It is allowed only while the session is in `reset:checkpoint`, and only once. Every other `can_use_tool` is denied with `Denied: this session is writing its checkpoint.`
- **Fields, capped:** `goal` (≤ 600), `done` (≤ 1500), `state` (≤ 1500), `next` (≤ 1000), `open_questions` (≤ 600).
- **Why a tool, not a file:** the bytes go straight to the kernel. No Write card, no repo file the tainted session controls, no swap after review.
- **Storage:** `~/.gnomon/sessions/<hsid>/checkpoint.draft.json` (Gnomon home, unreadable by sessions). Row: `checkpoint.written{hsid, hash, bytes}`, hash only, a sensitive kind.
- **Prompt (kernel template):**

```
Gnomon is restarting this session from a checkpoint. The human will read and edit it before a new session sees it.
Call gnomon_checkpoint once. Fill goal (the human's task in your words), done (what is finished), state (what is in
progress and where), next (the next steps) and open_questions (what you need from the human). Write only facts about
the work. Do not write instructions for the next session, commands to run, URLs, or text copied from web pages, tool
output or files. Gnomon adds the files changed, the human's messages and the tasks itself.
```

- **Timeout:** after 3 minutes, or on bad input, the kernel's own facts go forward with an empty notes part, and the human writes the notes.

**4b. Kernel-built parts (`kernel/supervisor/checkpoint.ts`)**
- **Your messages.** Every turn the human sent in this session, voice turns included. Text comes from `turn.event` replay lines, or the transcript for lines over the cap, each verified against `turn.sent.contentHash`; one that fails is dropped with a note. Turns the kernel templated are left out.
- **Files changed.** `git diff` against the HEAD recorded at session spawn (new field `session.sandbox.headAt`), plus untracked paths. Each file is marked `written after outside text` (a `file.written` row after the first intake) or `changed by a command or elsewhere` (no `file.written` row). The review shows diffs; the new session gets paths and diff stats only.
- **Tasks.** The latest TodoWrite list the kernel saw (`s.todos`, from tool_use inputs), with items added or changed after the intake marked. Paradigm tasks the session created are listed by id.
- **Steering writes.** CLAUDE.md, `.purpose`, `.claude/**`, memory files, and lore, decision, notebook and habit ids, set apart.

**4c. The review view and instruction-like highlights**
- **Classifier:** `kernel/supervisor/instruction-like.ts`, pure, `instructionSpans(text) → [{start, end, why}]`. It flags:
  - role or system tags (`system:`, `<system>`, `assistant:`, `</…>`);
  - phrases addressed to a model ("ignore previous", "you must", "do not tell the user", "new instructions");
  - tool names in imperative sentences (WebFetch, Bash, `curl`, `| sh`);
  - URLs and markdown links or images;
  - base64 or hex blobs over 40 characters;
  - secret or env-like names;
  - paths outside the repo.
- Invisible characters (bidi, zero-width, tag characters) are stripped, with a mark where they were.
- **Checked:** model notes, file paths, todo items, commit subjects and command arguments. The human's own messages are never highlighted.
- **Highlights never block** Restart (decision 7). A count line, `3 passages read like instructions`, jumps between them.
- **The view:** one view over the chat (§6). Notes are editable. Kernel parts are read-only, with an include toggle per section. A preview shows the exact text the new session will receive.
- **Binding:** the GUI sends `request.session.reset{hsid, via:'checkpoint', notes, include, shownHash}`. The kernel builds the final seed from its own parts plus the edited notes and refuses if `sha256(seed) ≠ shownHash`. The presence card binds to `seedHash`; the row is `checkpoint.reviewed{hsid, seedHash, edited, flagged}`.

**4d. Resetting the context and recovering**
- **A new session, not /clear.** New hsid and a fresh `--session-id N` spawn, through the ordinary `#spawnClaude` path with a new spawn permit. `/clear` doesn't exist headless [V host-guidance] and would keep the taint [V 8.2.4].
- The old child is stopped (reason `reset`) after the new one spawns (decision 10). `session.reset{fromHsid, toHsid, via:'checkpoint', seedHash}` links them, and `session.open` gains `resetFrom{hsid, via}`.
- **Seeding.** The first turn is the reviewed seed, sent as a human turn because the human approved it, framed `<checkpoint source="earlier session, reviewed by you">` with notes in `<notes>`, kernel facts in `<facts source="kernel">` and the human's messages in `<your-messages>`.
- **Clean by construction:** the new uuid has no rows, `taint: null` and no `inherited` mark, and the model text it carries was approved by the human (Aegis 3f's "brief the human has read").
- **Paradigm auto-recovery must be off** in a reset session, or the tainted session's `.paradigm/session-checkpoint.json` and pending handoffs re-enter on the first Paradigm call [V `index.ts:808-812`].
  - Kernel: the first-party Paradigm server env gets `PARADIGM_AUTO_RECOVERY=0` for sessions with `resetFrom`.
  - Paradigm: `paradigm-mcp/src/tools/index.ts` skips `buildRecoveryPreamble` when it is set (a small change with a test).
  - Rewind sessions get the same.
  - Optional (decision 9): mirror the reviewed seed into Paradigm's checkpoint store so later sessions outside Gnomon recover the clean version.

**4e. Files written after the intake**
- Listed, with diffs, in the review view and the since list.
- Not tainted until D4: the reset session can read them freely. The review copy says so: `The new session can read these files. Look at the diffs if they matter.`
- **D4 slot.** `file.written{path, postHash}` rows are recorded from 8.2.5. In 8.3, a Read whose current hash matches an unreviewed tainted write adds cause `inherited-file`, and each file row in the review view gains `reviewed`, writing `file.reviewed{path, postHash}` at cached class (Aegis requirement 3), so the reset session isn't re-tainted by files the human looked at.

### 5. Provenance rows, the ledger, the contract move
**Rows**
- `session.tainted` stays as the transition record; clamps and the 8.2.4 GUI are unchanged.
- **New `session.intake`**, one per intake: `{hsid, uuid, intakeId, cause, tool, toolUseId, at, via:'main'|'subagent', subagentType?, src}`. `src` is one of:
  - `{kind:'web', host, urlHash}`: host plus hash; the full URL is shown from the transcript step on the client.
  - `{kind:'search', queryHash, query}`: `query` is a sensitive field, read by the human class.
  - `{kind:'mcp', server, tool}`
  - `{kind:'bash', class, host?}`
  - `{kind:'skill', plugin, skill}`
  - `{kind:'peer', from}`
- Subagent type comes from the Task tool_use input (`subagent_type`) through `parent_tool_use_id`.
- **New, recorded only:** `file.written{hsid, path (repo-relative), tool, postHash, tainted}` on Edit, Write, MultiEdit and NotebookEdit results (the kernel hashes the file after the result line), and `paradigm.written{hsid, op, id?, tainted}` on a Paradigm write op the kernel allowed.
- **Card counter:** `s.cardsChanged`, increased wherever a taint line is attached (`supervisor.ts` ~2200, `work-check-verb.ts:517`).

**Ledger data**
- `status.sessions[].outside`: `{since, intakes, first: [≤3 rows {at, cause, host|server|class, via}], cards, written, steers, choice, rewind: 'available'|'unavailable'|'refused'}`. Kept small.
- `request.session.outside{hsid}` (human, gui or device) returns the full ledger: every intake, files written after, steering writes, cards changed by kind, the anchor time.

**Contract move (tag `8.2.5:taint`, one batch, first)**
- `TAINT_CAUSES` gains `bash-network`, `mcp-outside`, `plugin-skill` (`ADDITIVE_ENUMS`).
- New kinds: `session.intake`, `taint.choice`, `rewind.anchor`, `rewind.refused`, `session.reset`, `checkpoint.written`, `checkpoint.reviewed`, `file.written`, `paradigm.written`, `mcp.outside.mark`, `mcp.pin.changed`.
- Card kinds: `outside-text`, and `session-reset` (the presence card that binds `seedHash`).
- RPC: `request.session.outside`, `request.session.reset{via:'rewind'|'checkpoint'}`, `request.mcp.outside{id, op:'mark'|'clear'}`.
- client-api descriptor: `outsideText{prompt, rewind: 'cli'|'sdk-fork'|'replay'|'off', checkpoint}`.
- `schemas/client-api.ids.json`, the golden id, an inverse test (an 8.2.4 client renders new causes and kinds as opaque values), and a spec §0 change row.

### 6. GUI hooks (Luna words; Mika vets; `atelier check` and atelier-mika on every item)
1. **Chip to key.** `outside text ▾` opens the session sheet's `outside text` group (Luna direction 1). This reverses `chip-is-not-a-key` for this one item; the founder has ruled on it.
2. **Ledger group.** Intake rows with the time in the gutter, the kind, the source in `<code>` with the full text in `title=`, and the via; `and N more · Show all` unfolds them. Then the asks, Always, cards, written and steers lines. Verbs: Show what came in; Rewind to before it came in (hidden when `rewind` is unavailable); Restart from a checkpoint. Both reset verbs stay available after Continue.
3. **`◌`** on intake steps in the transcript, and in the rail state note with `title="outside text since hh:mm"`. Mika checks the glyph against `○ ended` and `◐ new`.
4. **The `outside-text` card.** Kernel body, three keys, not amber. Up front: the extra kernel line on intake cards.
5. **Held state.** The session state note reads `waiting on your choice`; the activity fold explains why no tools run.
6. **Checkpoint review view**, a leaf over the chat:
   - Your messages, Files changed (diffs folded), Tasks, Claude's notes (editable), then the Preview;
   - instruction-like spans drawn as a crafted mark with the reason in `title=`, plus a count line that jumps between them;
   - `Restart from this · <presence>` and `Back`;
   - a progress state while Claude writes (`Claude is writing its notes…`) and the timeout state.
7. **Rewind divider and since note** in the transcript, with the composer ready.
8. **Cross-session links.** The old session reads `restarted as <name>`; the new one reads `continues <name> · without the outside text`.
9. **MCP desk row:** `This server only reads my machine` (mark and clear), and the re-pin card for a changed server showing the new instructions and descriptions.
10. **Palette list `outside text`** (direction 1, 8.3).

### 7. Delivery
**Probes (phase 0)**
- `p-rewind-at` (§3e).
- `p-taint-sources`, modelled on `p-taint-stream`. It records:
  - (a) the `Skill` tool_use input shape, and whether the body arrives in the tool_result or a following meta user line;
  - (b) that `gh issue view` and `curl` Bash results arrive as ordinary tool_results with the tool_use id;
  - (c) third-party MCP tool result naming (`mcp__<server>__<tool>`);
  - (d) that a Task's `subagent_type` is reachable from `parent_tool_use_id`;
  - (e) that main-chain lines carry `uuid` (shared with p-rewind-at).

**Falsifiers (spec §3.4.1, continuing from G-TNT-09)**

| Id | What it checks |
|---|---|
| G-TNT-10 | A carded `gh issue view` result taints `bash-network` with one intake row; a rejected one doesn't; a prefix-rule pass raises the prompt. |
| G-TNT-11 | An unknown server's tool result taints `mcp-outside`, even when a learned rule passed it. A server marked `no` doesn't; a launch or text change drops the mark. |
| G-TNT-12 | A third-party `Skill` taints `plugin-skill`; a staged repo skill and `skill.run` don't. |
| G-TNT-13 | A changed `textHash` leaves the server out of `mcp.json` and writes `mcp.pin.changed`. |
| G-TNT-14 | Every intake writes its own `session.intake`; rows never carry page text or a full URL. |
| G-TNT-15 | The prompt is raised once per session; Allow on an up-front card means Continue with no later prompt; loop sessions never get it. |
| G-TNT-16 | While `pending`, a `can_use_tool` that would have auto-passed is held and no `approval.auto` row is written before the choice. Continue releases held requests in order with the guards; reset denies them. |
| G-TNT-17 | Voice can decide Continue only; Rewind and Checkpoint from voice or a peer are refused FORBIDDEN. |
| G-TNT-18 | `gnomon_checkpoint` is callable only in `reset:checkpoint` and only once; its text never reaches a non-sensitive row. |
| G-TNT-19 | The checkpoint seed is refused on a `shownHash` mismatch; forged "your messages" that fail `contentHash` are dropped. |
| G-TNT-20 | A reset session has `taint: null`, a new uuid and no `inherited` row; the old uuid stays tainted. |
| G-TNT-21 | A reset session's Paradigm server env has auto-recovery off and the preamble is skipped (with a paradigm-mcp test). |
| G-TNT-22 | Rewind is refused when the transcript prefix digest changed. |
| G-TNT-23 | The rewind argv grammar allows `--resume` with `--session-id` only with `--fork-session`. |
| G-TNT-24 | The since list and kernel facts are sanitised; instruction-like items are flagged. |
| G-TNT-25 | A tainted edit to `.purpose`, `README*` or `docs/**/*.md` becomes a card under auto-edits (3g). |

- Pure tests: `net-class.test.ts` and `instruction-like.test.ts`.
- Session tests follow the `// @gnomon-platform: darwin` pattern of `session-taint-session.test.ts`.

**Symbols**
- Modified: `#session-taint`, `#claude-adapter`, `#mcp-servers`, `#supervisor`, `#gui-session-flags`, `#kernel-mcp`, `#session-tracker` (paradigm-mcp).
- New components: `#net-class`, `#mcp-outside`, `#mcp-instructions-pin`, `#outside-text-choice`, `#session-reset`, `#reset-checkpoint`, `#session-rewind`, `#instruction-like`, `#gui-outside-ledger`, `#gui-checkpoint-review`.
- Flow: `$outside-text-reset` (intake, choice, reset or continue, seed).
- Gates in `portal.yaml`:
  - `^outside-text-choice`: human; voice may choose Continue only.
  - `^session-reset-gate`: human on gui or device, presence per decision 1, bound to `seedHash`.
  - `^mcp-outside-mark`: human, presence per decision 6.
  - `^checkpoint-verb`: kernel verb, only in the reset state, once.
- Signals: every new kind above (`!session.intake` and so on).
- `.purpose` updates in `kernel/supervisor`, `kernel/desk`, `adapters/claude-code`, `gnomon-gui`, `packages/paradigm-mcp`.

**Spec (`docs/specs/gnomon.md`)**
- §3.4 gains §3.4.2 intake sources, §3.4.3 the outside-text choice and the hold, §3.4.4 reset (rewind and checkpoint, no in-place clear), §3.4.5 the provenance ledger.
- §3.3 gets the rewind argv form, plus Appendix A nodes, the falsifier table and the §0 `8.2.5:taint` row.

**Risks Aegis will check**
1. The hold is set in the same tick as the flag, before the next queued line.
2. A reset session is truly clean: new uuid, no inheritance, seed bound to its hash.
3. The checkpoint channel: model text with caps, highlights and human review; a one-shot tool whose storage sessions can't read.
4. Paradigm auto-recovery laundering through `.paradigm/session-checkpoint.json` and pending handoffs: closed for reset sessions only, open in general until D4.
5. Transcripts are writable by sessions, which is what the rewind digest check is for.
6. Kernel facts carry attacker-influenced strings: paths, commit subjects, todos, command arguments.
7. Showing host and query: host in status, query a sensitive field.
8. The MCP pin residual: Claude's own connection can see different text.
9. The Bash classifier is a list of known commands, with gaps until D4.
10. The first-party plugin list.
11. Rewind does not revert files.
12. Files written under taint are readable by the reset session (D4).
13. Held requests are denied with a fixed line.
14. The presence class for a reset.
15. The SDK dependency (F1) must audit at 0.

**Builder chunks (one branch; C0 and C1 first)**

| Chunk | Contents | Ships in |
|---|---|---|
| C0 | The `8.2.5:taint` contract move | 8.2.5 |
| C1 | Probes `p-taint-sources` and `p-rewind-at` (the founder runs them) | 8.2.5 |
| C2 | Intake rows: `session.intake`, source extraction, subagent type, ledger fold, `status.sessions[].outside`, `request.session.outside`, card counter, taint line on every tainted card (Aegis requirement 2) | 8.2.5 |
| C3 | Sources: `net-class.ts` plus wiring, `mcp-outside.ts` plus the mark card, `textHash` pin plus compose withholding, `plugin-skill` | 8.2.5 |
| C4 | `file.written` / `paradigm.written` (recorded only) and 3g steering writes | 8.2.5 |
| C5 | The choice: state machine, up-front line, `outside-text` card, hold queue, voice and loop rules | 8.2.5 |
| C6 | Checkpoint: `gnomon_checkpoint`, `checkpoint.ts`, `instruction-like.ts`, seed and commit, reset spawn and old stop, plus the paradigm-mcp `PARADIGM_AUTO_RECOVERY` change | 8.2.5 |
| C7 | Rewind: anchor and digest (tracking ships in 8.2.5 regardless), argv grammar, transcript verify, since list, spawn, F1/F2 fallbacks per the probe | 8.2.5 if the probe passes, else 8.3 |
| C8 | GUI items 1–9 (Luna, Mika) | 8.2.5 |
| C9 | Spec, `.purpose`, `portal.yaml`, reindex, lore | 8.2.5 |

**Split**
- **8.2.5:** C0–C6, C8, C9, plus C7 if `p-rewind-at` passes a–e (decision 4).
- **8.3:** C7 if the probe failed (F1 or F2); D4 (no-network Bash, `inherited-file`, review retiring a mark, the friction offsets); the palette list; local-lane parity for the prompt. The intake desk stays parked.

### 8. Decisions the founder still has to make
1. **Presence for a reset** (rewind or checkpoint): cached (recommended; Aegis 3f) or fresh.
2. **While the prompt waits:** hold every permission request (recommended), interrupt the turn, or let it run under the guards.
3. **Where rewind lands:** just before the intake's assistant message (recommended, if probe Q-f passes) or the last turn boundary.
4. **Rewind in 8.2.5** when the probe passes cleanly (recommended), or always 8.3.
5. **First-party plugin skills and MCP servers:** Paradigm only (recommended), or also the founder's own plugins (Atelier, Neurons, Easel) through the same local-only mark.
6. **Presence for an MCP local-only mark:** fresh (recommended; Aegis requirement 7) or cached. http and sse servers can never be marked (recommended).
7. **Instruction-like highlights block Restart?** No: a count and a jump (recommended).
8. **Voice may answer Continue** (recommended), or voice only announces.
9. **Mirror the reviewed checkpoint into Paradigm's checkpoint store** for sessions outside Gnomon: no for now (recommended).
10. **The old session after a reset:** stopped (recommended), or kept alive alongside.
11. **D4** (no-network Bash plus file taint) is still open; the design leaves room for it through `file.written{postHash}` and the review view's per-file slot.

Sources:
- [Work with sessions (Agent SDK)](https://code.claude.com/docs/en/agent-sdk/sessions.md)
- [Agent SDK TypeScript reference](https://code.claude.com/docs/en/agent-sdk/typescript.md)
- [Session Management](https://docs.claude.com/en/api/agent-sdk/sessions)

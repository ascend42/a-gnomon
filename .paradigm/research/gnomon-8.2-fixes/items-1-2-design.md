## Design: 8.2-fixes items 1 and 2 (T-2026-11-28-001, T-2026-11-28-002), plus "Seamless as a rule"

Read-only pass on `feat/gnomon-8.2-fixes`. The Paradigm MCP tools (ripple, wisdom, gates) are not in my tool list this run, so the blast radius below comes from reading the code. Run `paradigm_ripple` on #mcp-passthrough, #mods-admin and #session-names before the builders start.

### Overview
**Item 1.** The kernel already reads every Claude Code server (`discoverMcpServers`, mcp-servers.ts:534). It already checks a mod launch override (`checkMcpOverride`, mcp-passthrough.ts:158). The fix joins the two:
- A kernel read pairs each unconfigured mod server with a matching Claude Code server.
- `status` shows the match by names only.
- One press sends a new dispatcher-only request. The kernel copies the values on its own side and raises one grouped root card.
- Values never travel to the GUI and back.

**Item 2.** Add a hide/unhide pair modelled on `session.rename`. It is folded in `SessionNames` and is display state only. It is the only item here that moves `clientApiId`.

### Symbols affected
- #mcp-passthrough (mod), #mods-admin (mod), #mcp-servers (read only), #manifest-loader (only if the optional field ships), #gui-mods (mod), #gui-mcp-servers (mod)
- #mcp-setup (new: kernel/desk/mcp-setup.ts), $mod-server-setup (new flow)
- #session-names (mod), #gui-session-hide (new), #event-registry / #client-api (mod, item 2 only)
- No new route. The requests are dispatcher-only, human-only, on gui/device connections, and decided by a root card. There are no portal.yaml changes, but Aegis rules on the card.

---

## Item 1: setting up a mod's MCP server from the Claude Code config

### What the code says today
- An unconfigured server is never added. `mergeDeskMcp` skips a non-absolute command as `needs-config` (mcp-passthrough.ts:270-275).
- That skip only reaches a daemon diagnostic, `daemon.desk mcp.needs-config` carrying UNCONFIGURED_HINT (daemon.ts:1246-1247). The GUI never sees it, because no GUI code reads `needs-config`.
- **Trap 0: reproduce before building.** A needs-config server is never in mcp.json, so "gm_gnomon_neurons closed the connection" cannot come from the needs-config path on the Claude lane. Possible sources:
  - (a) a local-lane `session.mcp{state:'failed'}` row (local-session.ts:2496);
  - (b) an override already set that launches and then exits;
  - (c) Claude's own words.
  Find out which one first. The error routing below covers both "unconfigured" and "configured but failed".
- **Bug.** `status.mods.installed[].mcp.command/args` shows the manifest's launch, not the effective one (mods-admin.ts:307-308). So the Configure form says "launches today: neurons mcp" (mods-panel.ts:97) even with an override set. Fix it in the same pass with `effectiveLaunch` (mcp-passthrough.ts:177).

### Manifest field: optional, and I recommend deferring it
- Neurons matches without a field. Its Claude Code key `neurons` equals the mod's name part (`gnomon.neurons`), so heuristic step 2 below finds it.
- **Option, if the founder wants it in 8.2.x:** `provides.mcp[0].match: { servers?: string[≤4], commands?: string[≤4] }`.
  - The validator's key list must accept it: `closed(o, ['command','args','config'])` at manifest.ts:588.
  - Leave it out of the widening `surface()` key at manifest.ts:862. It is a hint and runs nothing, so it must not raise an Update card on its own.
  - Contract impact: not in `CLIENT_API_DESCRIPTOR`, which publishes manifest formats only (client-api.ts:225-229), and not in mod-abi.ts. So no clientApiId or modAbiId move. The builder confirms this by running the id tests unchanged.
  - Cost: an 8.2.1 kernel refuses a manifest carrying `match` (closed schema), and neurons' manifestHash and packageHash change. That means `npm run repin:first-party`, a superseded pin so current installs keep their tier, and an Update card for everyone (README:31).
  - **Founder sign-off:** a first-party pin move for this field alone. My recommendation is to defer it. The heuristic covers both shipped first-party mods.

### Kernel read: `#mcp-setup` (new kernel/desk/mcp-setup.ts)
`setupCandidates({mods, decls, overrides, sessionPath, platform}) → Map<modId, Candidate[]>`:
- **Which mods:** every DeskMod whose effective launch fails `isAbsoluteCommand` (needs-config). Configured mods are offered nothing.
- **Which servers** come from `discoverMcpServers` (mcp-servers.ts:534):
  - user servers;
  - plugin servers;
  - local servers for live repos, flagged.
  - **Never project (.mcp.json) servers.** A repo would then pick the command that a global override runs in every repo.
- **Match order** (deterministic; the first rule that hits wins):
  1. the declared `match.servers` / `match.commands`, if that field ships;
  2. the server key equals the mod's name part or the mod id;
  3. the basename of the server's command or first non-flag arg (without .js/.exe) equals the manifest command's basename.
  - Several hits: all are listed, user ahead of plugin ahead of local, and the first is preselected.
- **What disqualifies a candidate.** A disqualified server is listed with its reason and never preselected:
  - any `declOf` problem (law-7, env-name, command not on PATH, args too long; mcp-servers.ts:342-406);
  - transport other than stdio;
  - `inline` (node -e);
  - a `${NAME}` ref in command, args or env (mod overrides have no loop-env path);
  - `shownArgs(args) !== args`. The config card prints args raw (launchCardLines, mcp-passthrough.ts:345-349), so a secret-looking arg would be shown. Refuse it as `secret-arg`.
- **Building the copy** (`McpUserConfig`, kernel side only):
  - Command: `d.resolved`. A bare `node` is resolved by `declOf` via `resolveOnPath` on the session PATH, never the daemon's (mcp-servers.ts:279, :377). Store the found path, as user servers do (not the realpath). The card shows both: `command /opt/homebrew/bin/node → /opt/homebrew/Cellar/node/…/bin/node`.
  - Args are copied as they are.
  - Env: only names in `config.env` minus `config.secret` (validateMcpUserConfig, manifest.ts:806-818). Other names go in `envDropped[]`; secret-marked names go in `envSecret[]` (still refused until a secret store exists).
  - The result is run through `checkMcpOverride` (mcp-passthrough.ts:158). If it throws, the candidate is disqualified with the reason.
- **Row in status** (names only): `status.mods.installed[].mcp` gains
  - `launch: 'ok' | 'needs-config'`;
  - `setup: Array<{declId, name, source, command, realCommand, args (shownArgs), envNames, envDropped, envSecret, problem: string|null, scopeNote: string|null}>`.
  - Status fields are not reserved in STATUS_RESERVED_FIELDS (rpc.ts:178), so there is no contract move.

### Request and grouped card (dispatcher-only, so no event kind and no contract move; mods-admin.ts:25-28)
`request.mod.setup{items:[{name, from: declId, command?, args?, env?}]}`, 1..8 items:
- **Who:** the human on a gui/device connection only (the `#human` pattern, mcp-server-cards.ts:627).
- **Values:** the kernel re-discovers and rebuilds each copy from `from`. A field the person edited overrides only that field. An env value is never sent by the GUI unless the person typed it.
- **Validate everything first**, like the MCP batch (mcp-server-cards.ts:654-670). Refuse the whole request, naming `items[i]`, if a mod is not needs-config, has a card pending, has a stale declId, or fails `checkMcpOverride`.
- **One `grant` card**, `detail.action 'mod.mcp.setup'`, `detail.mods[]`. It is root class, never standing and never voice:
  - one `fieldLines` block per mod (permission.ts), as in `mcpBatchCardLines` (mcp-server-cards.ts:301-309);
  - each block holds `launchCardLines` (mcp-passthrough.ts:344) plus a `from <SOURCE_TEXT>` line (mcp-server-cards.ts:231);
  - plus shell/fetches lines when they apply (reuse the fact lines at :270-273);
  - plus, for a local source: "was for folder X only; this applies to every repo".
- **On allow:** re-check each item's launch hash. A changed item is skipped and named. Then `writeMcpOverride` per mod (mcp-passthrough.ts:146).
- **On deny:** nothing changes.
- **Pending state:** `modCards` (gnomon-gui core/mods.ts:104-116) must map `mod.mcp.setup` to `configure` for each mod in `detail.mods[]`.
- **CLI parity:** `gnomon mod config <mod> --from-claude [<server>]` in desk-cli.ts:133 writes the same config through the existing request file. That is enough. The CLI stays the plain form.

### GUI flow (Seamless: detect, propose, one press)
- **Mods row:** when `launch === 'needs-config'` and a candidate exists, the main key is **"Set up from your Claude Code config"**.
  - One press sends `request.mod.setup` with the preselected candidate. The card in the stack is the review.
  - A quiet secondary key, **"Review first"**, opens the Configure form already filled: the resolved command with its realpath, the args, env names marked "copied from your ~/.claude.json, value not shown", dropped and secret names in plain words, and the source.
  - **Tension:** the brief said "opens the form". The founder said "one press". I recommend going straight to the card, because the card already shows everything and nothing runs without it, with the form one press away. Typing is the fallback.
  - Several candidates: a small chooser inside the form, with the first preselected.
- **No match:** Configure opens empty with plain fields (mods-panel.ts:94-105, unchanged).
- **Banner** at the top of the Mods panel and in Settings › MCP servers: "2 mod servers aren't set up. Both can be set up from your Claude Code config. **Set them up.**" One press sends every preselected mod on one grouped card. Settings › MCP servers lists mod servers that need setup and links to the Mods row. That is where the session's message wrongly sent the person.
- Run `atelier system which` and `atelier check`; Mika reviews. Use the existing `key`/`chip` devices, not a new stock-looking button.

### Error routing
- **In the session:** when the session's repo has a desk mod in `needs-config`, or a gm_ server row `session.mcp{state:'failed'}` (local lane), the transcript shows one kernel-voiced line. The text comes from GUI constants, never from the mod:
  - `gm_gnomon_neurons isn't set up, so this session doesn't have it · Set up from your Claude Code config` (the same action);
  - or `…failed to start · Review its setup`.
  - The GUI derives these from status and log rows, so no new kind is needed.
- **In Settings:** the same pointer, as above.
- **CLI hint:** UNCONFIGURED_HINT (mcp-passthrough.ts:229) gains `or press Set up in Mods`.

### Secrets and logging
- Values never leave the kernel. They go only to the overrides store (0600) and the session mcp.json, as today (mcp-servers.ts:27-28; mcp-passthrough.ts:151-153).
- Events are names only: `daemon.desk mcp.setup.offered{mod, declId, source}`, `mcp.setup.requested{mods, cardId}`, `mcp.setup.skipped{mod, why}`.
- The card shows env names, never values. That is already the rule (launchCardLines:350).

### Questions for Aegis
1. Copying a user-written command line from `~/.claude.json` or a plugin into a global mod override that "every new session in every repo starts" (mcp-passthrough.ts:354). Is user and plugin scope acceptable? Is local scope acceptable with the "was folder-only" line?
2. Is the rule "a project `.mcp.json` server is never a candidate" enough? Must a mod whose only match is a project server show nothing at all, not even a disabled row? I recommend showing a disabled row with its reason.
3. A bare `node` resolved on the session PATH at offer time. Store the PATH-found path (it keeps working across Homebrew upgrades, but what runs can change with no card) or the realpath (pinned, but breaks on upgrade)? I recommend the found path plus the realpath on the card. Should `sessionDenies` cover override commands as it covers `all` servers (mcp-server-cards.ts:410-430)? Today it does not.
4. Env values copied silently with names only on the card. Seamless and safe pull apart here: a vault path is useful to check by eye. May a declared, non-secret value that is an absolute path be shown on the card? I recommend no for 8.2: names only, and the "Review first" form lets the person retype.
5. Is it enough to refuse a candidate whose args look like a secret, or must `launchCardLines` start hiding args too?
6. Is a grouped card over several mods' launches, with one presence, acceptable under the TD-2026-10-23 batch-card precedent?
7. Duplicates: the same Neurons server may also be turned on as the user server `neurons` in Settings. The session then gets two copies of the same tools. Warn on the card, or refuse?

### Item 1 file plan
- **Sub-phase 0:** types in mcp-setup.ts (Candidate, MOD_SETUP_MAX=8, the closed list of setup refusals).
- **Sub-phase 1:**
  - mcp-setup.ts (setupCandidates);
  - mods-admin.ts (status `launch` and `setup`, effective launch, the `request.mod.setup` route);
  - mcp-passthrough.ts (grouped card helper, hint text);
  - desk-cli.ts (`--from-claude`).
- **Sub-phase 2:**
  - gnomon-gui core/mods.ts (parse `setup`, `setupRequest()`, modCards);
  - ui/mods-panel.ts (key, banner, prefilled form);
  - Settings › MCP section;
  - the session transcript line;
  - preview fixtures (fake-kernel.ts:349, fixtures.ts).
- **Sub-phase 3:** tests; neurons README:21-27; `.purpose` for desk, modhost and gnomon-gui; the spec row.

### Item 1 tests
- **Matching:** by name, by command, declared; several hits in order; project server refused.
- **Copy rules:** secret arg refused; `${}` refused; inline refused; undeclared and secret env dropped.
- **Command resolution:** `node` resolved on the session PATH not the daemon PATH; not on PATH gives no candidate.
- **Request:** a GUI-sent value overrides only its field; allow re-checks a changed item and skips it.
- **Values never appear:** a fixed value string is checked against card lines, `status` JSON and emitted events.
- **GUI:** one press equals one request; the no-match form opens empty.

---

## Item 2: removing a session from the sidebar

### Kinds (contracts)
- `request.session.hide{hsid, hidden: boolean}` and `session.hidden{hsid, hidden}`. `hidden:false` brings the session back. They are registered like rename:
  - EVENT_KINDS row (event.ts:190-191);
  - KIND_PAYLOADS (event.ts:567-568);
  - a `validateKindPayload` case (event.ts:1308-1311);
  - the kernel-log append check (kernel-log.ts:2248);
  - a descriptor entry `sessionHide: {request, row}` beside `sessionRename` (client-api.ts:176-177).
- **This moves clientApiId and needs founder sign-off.** Regenerate with scripts/write-schemas.mjs and `schemas/client-api.ids.json`. The GUI's server-sig check (gnomon-gui core/server-sig.ts) means the GUI and the kernel ship together.
- **Batching:** item 1 as designed moves no contract id (dispatcher-only request, unreserved status fields, manifest not in the descriptor). So there is one move, item 2's. If the founder wants the manifest `match` field, it still does not touch clientApiId; it only needs the first-party repin sign-off.

### Fold: extend `SessionNames` (session-names.ts)
- It already holds the owners. Add a `#hidden` Set.
- `SESSION_NAME_SEED_KINDS` gains `session.hidden` (session-names.ts:29). The boot seed and `onCommit` stay as they are (daemon.ts:1551-1566).
- `observe` accepts kernel-principal rows only, and the last row wins.
- `hide(asker, payload)` mirrors `rename` (:99-125):
  - human, gui/device only;
  - closed payload;
  - owner-only (otherwise NOT_FOUND);
  - writes the request row, then `session.hidden`;
  - returns `{hsid, hidden, changed}`;
  - idempotent: a repeat writes nothing and returns `changed:false`.
- Dispatch: one branch beside the rename branch (dispatch.ts:1039-1048).
- Header line: "a hidden flag is display state, not a capability".

### Status
`status.sessionsHidden: string[]` holds this principal's hidden hsids, next to `sessionNames` (dispatch.ts:657-658). The GUI store also folds the `session.hidden` rows, as it does `session.renamed` (store.ts:330-331, :1177).

### A running session: refuse
- The kernel refuses with CONFLICT `why:'live'` while the session is live, and never stops it on its own. A hidden session that keeps running, holding cards and spending tokens, is the unsafe case.
- The live row offers one key, **"Stop and remove"**. It sends the existing `session.stop` (port.ts:171-177), then hides the session when the store sees it end (store.ts:322).
- Ended, failed and orphaned sessions hide at once.

### What is not affected
- Board, dims, attachments, checkpoints and loops are untouched.
- A card raised by a hidden session still shows in the stack. **Never hide a decision.**
- Opening a hidden session from a dim ref, a card or a deep link works. Its header then says "Removed from the sidebar · Restore".
- The palette and sidebar search leave hidden sessions out unless "Show removed" is on.

### Sidebar (app.ts:1052, :1064; the rename keys at :4410-4417)
- **One press, no confirm dialog:**
  - a remove control on row hover or focus;
  - Delete or Backspace on a focused row;
  - a palette entry "Remove from sidebar".
- **Undo right there:** the row collapses into an in-place line, "Removed · Undo", for about 8 seconds. It is not a modal. Undo sends `hidden:false`.
- **"Show removed (N)"** at the bottom of each repo group, or in the footer when a group is empty. Removed rows show dimmed with **Restore**.
- `store.groups()` (store.ts:435-446) takes an `includeHidden` flag.
- Run `atelier check`; Mika reviews (no stock pill or × chip).

### Item 2 file plan and tests
- **Sub-phase 0:** contracts event.ts, client-api.ts, schemas, ids, plus the contracts tests (session-name.test.ts pattern).
- **Sub-phase 1:** session-names.ts, kernel-log.ts, dispatch.ts, daemon.ts, session-cli.ts (`gnomon session hide|unhide <hsid>`, as rename does at :221).
- **Sub-phase 2:** gnomon-gui store.ts, app.ts, a new core/hide.ts beside core/rename.ts, preview fixtures.
- **Sub-phase 3:** tests and docs.
  - Spec: a `8.2:session-hide` row next to docs/specs/gnomon.md:67, the §3.3 text, and the GUI paragraph after :1413.
  - `.purpose` for supervisor and gnomon-gui.
- **Tests:**
  - the fold survives a replay at boot;
  - another principal's session gives NOT_FOUND;
  - a live session is refused;
  - a repeat hide is a no-op;
  - a card of a hidden session is still in the stack;
  - Undo and Restore round trip;
  - the search filter;
  - the owner-cap edge (below).

---

## Pass plan
1. **P1, item 1 kernel** (one commit `fix(#mcp-setup)`). Reviewers: Aegis (trust list above), Jinx (edge cases).
2. **P2, item 1 GUI** (`fix(#gui-mods)`). Reviewers: Mika and atelier check. Use targeted tests: mods.test.ts, mcp-servers.test.ts.
3. **P3, item 2 contracts.** Only after founder sign-off on the id move. Reviewer: Rune (registry and ids).
4. **P4, item 2 kernel and GUI** (`feat(#session-names)`). Reviewers: Aegis (owner-only, live refusal) and Mika.
5. **P5:** docs, `.purpose`, lore and the CHANGELOG entry for 8.2.2.

P1–P2 and P3–P4 are independent and can run in parallel.

## Traps for the builder brief
- Trap 0 above: reproduce "closed the connection" before writing the error routing.
- Never send env values to the GUI, and never take them back from it unless typed. Rebuild from `declId` in the kernel. Check with a canary value that `status`, card lines and events never contain it.
- Resolve on the session PATH (`fuseCfg.sessions.path`, daemon.ts:1256), not `process.env.PATH`.
- Project `.mcp.json` servers are never candidates. Local ones need the scope line.
- The config card prints args raw. Refuse any candidate where `shownArgs` would hide something.
- Fix the status launch display to show the effective launch (mods-admin.ts:307).
- `modCards` must learn `mod.mcp.setup`, or the row will not say a card is waiting.
- Item 2 cap: `SESSION_NAMES_CAP` evicts old owners (session-names.ts:26, :53-57). A hidden session whose owner was evicted would come back. Cap the hidden set with the owners, and test it.
- A hidden session's cards stay in the stack. `visibleCards` must not filter by hidden.
- Item 2: the event kind, `validateKindPayload` and the kernel-log check land in one commit, and the ids file is regenerated in that commit.
- Windows CI traps (per memory): path separators in the resolved-command tests, and an `.exe` required for override commands on win32 (mcp-passthrough.ts:162).

## What to ask the founder
1. Sign off item 2's clientApiId move. It is the only contract move in this pair.
2. Ship the optional manifest `match` field now (it means a first-party neurons repin and an Update card), or defer it? I recommend deferring.
3. For the setup button: straight to the card, or form first? I recommend straight to the card, with "Review first" one press away.
4. A live session: refuse plus a "Stop and remove" key (recommended), or allow hiding a running session?
5. Should the duplicate case (the mod server and the same user server both on) be warned on the card or refused? Aegis rules first.

## Seamless as a rule: queue candidates (named, not designed)
1. **Settings › MCP servers:** preselect every problem-free user server you use in Claude Code and turn them on with one batch card (the batch exists; mcp-server-cards.ts:21-28).
2. **`~/.gnomon/loop-env`:** find the `${NAME}` values enabled servers need (mcp-servers.ts:276) and offer to fill them from where Claude Code gets them.
3. **First-party mods:** "Install all shipped mods" as one grouped install card from the Available list.
4. **Mod link and install folder field:** offer folders found under known repo roots that hold a `gnomon-manifest.json`.
5. **Session PATH:** spot `node`, `claude` or a server command found only outside `config.sessions.path` and offer to add the directory.
6. **Claude binary change (daemon.ts:1251, the repin path):** offer the repin with the new binary filled in.
7. **Linked-checkout Paradigm stage (mcp-server-cards.ts:537):** offer it when a new build is detected.
8. **Per-server trust (C5'a):** offer it right after the first local listing, instead of making the person look for it in Settings.
9. **Local-lane model endpoints:** detect running local servers (Ollama, LM Studio) and offer them filled in.
10. **Repo hook decisions:** offer a repo's undecided hooks together on one card.

Key files:
- /Users/ascend/Documents/GitHub/a-paradigm/packages/gnomon/src/kernel/desk/mcp-passthrough.ts
- /Users/ascend/Documents/GitHub/a-paradigm/packages/gnomon/src/kernel/desk/mcp-servers.ts
- /Users/ascend/Documents/GitHub/a-paradigm/packages/gnomon/src/kernel/desk/mcp-server-cards.ts
- /Users/ascend/Documents/GitHub/a-paradigm/packages/gnomon/src/kernel/modhost/mods-admin.ts
- /Users/ascend/Documents/GitHub/a-paradigm/packages/gnomon/src/kernel/manifest/manifest.ts
- /Users/ascend/Documents/GitHub/a-paradigm/packages/gnomon/src/kernel/lifecycle/daemon.ts
- /Users/ascend/Documents/GitHub/a-paradigm/packages/gnomon/src/cli/desk-cli.ts
- /Users/ascend/Documents/GitHub/a-paradigm/packages/gnomon-gui/src/core/mods.ts
- /Users/ascend/Documents/GitHub/a-paradigm/packages/gnomon-gui/src/ui/mods-panel.ts
- /Users/ascend/Documents/GitHub/a-paradigm/packages/gnomon/src/kernel/supervisor/session-names.ts
- /Users/ascend/Documents/GitHub/a-paradigm/packages/gnomon/src/kernel/socket/dispatch.ts
- /Users/ascend/Documents/GitHub/a-paradigm/packages/gnomon-contracts/src/event.ts
- /Users/ascend/Documents/GitHub/a-paradigm/packages/gnomon-contracts/src/client-api.ts
- /Users/ascend/Documents/GitHub/a-paradigm/packages/gnomon-gui/src/core/store.ts
- /Users/ascend/Documents/GitHub/a-paradigm/packages/gnomon-gui/src/ui/app.ts
- /Users/ascend/Documents/GitHub/a-paradigm/packages/gnomon-mods/neurons/README.md
- /Users/ascend/Documents/GitHub/a-paradigm/docs/specs/gnomon.md
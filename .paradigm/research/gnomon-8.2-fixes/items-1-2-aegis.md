## Aegis ruling: Gnomon 8.2 fixes, items 1 and 2 (design at `/Users/ascend/Documents/GitHub/a-paradigm/.paradigm/research/gnomon-8.2-fixes/items-1-2-design.md`)

**Item 1 (set up a mod server from the Claude Code config): accept with conditions.**
**Item 2 (hide a session): accept with conditions.**
Neither has a blocker. I worked read-only and changed nothing.

### Item 1: the seven questions

**Q1, which sources.**
- **User scope:** accepted. A session cannot write `~/.claude.json` (policy.ts:31, loop-check.ts:49), so these are the person's own words.
- **Plugin scope:** accepted with conditions.
  - The card's source line must say the plugin is third-party code. It must name the plugin id, version and install root (reuse mcpServerFactLines, mcp-server-cards.ts:265).
  - It must also say: "this copy stays on if you later disable, update or uninstall the plugin in Claude Code". The copied path points into a versioned cache folder (mcp-servers.ts:354).
- **Local scope:** not on the one-press path. ^mcp-server-enable rules that a per-folder entry is "for that one repo only, never for all" (portal.yaml:67; it is enforced at mcp-server-cards.ts:896). Copying it into a global mod override with one press goes around that rule.
  - A local candidate is never preselected and never part of the banner.
  - It may only pre-fill "Review first", and the card keeps the "was for folder X only; this applies to every repo" line.

**Q2, project `.mcp.json` servers.** Show a disabled row with its reason, but:
- no pre-fill;
- no copy action;
- never in "Review first".

Filter on `source === 'project'` by name in setupCandidates. `discoverMcpServers` does return them (mcp-servers.ts:552-555).

**Q3, bare `node`, and `sessionDenies`.**
- Store the path found on the session PATH, the same as user servers, and show both paths on the card. Homebrew drift is a residual we have already accepted.
- **Required:** `sessionDenies` must cover mod override launches. Every override's resolved command and its absolute-path args get write-denied, following the M3 rule for `all` servers (mcp-server-cards.ts:410-430).
  - Why it matters: copied launches will often point into a dev checkout (for example `node ~/neurons/dist/mcp.js`). Without the deny, a session could rewrite the script that every later session in every repo runs.
  - Keep the existing inside-roots skip and its log line. That residual is the same as first-party's.
  - This gap exists today, but this feature will create many more overrides, so it ships in P1.

**Q4, env values.** Names only for 8.2. Do not show absolute-path values. Retyping in "Review first" is the fallback.

**Q5, secret-looking args.** Refusing the candidate is enough. `launchCardLines` does not need to hide args. However, move the refusal into both request paths, not only `setupCandidates`:
- `request.mod.setup` with fields the person edited;
- `requestMcpConfig`, which the CLI and form use today (mcp-passthrough.ts:311).

Without that, a secret typed into args still prints raw on the card (:349). Do not put the refusal in `effectiveLaunch`/`checkMcpOverride`. A stored override would then silently stop launching.

**Q6, one grouped card.** Accepted under TD-2026-10-23, with these conditions:
- one `fieldLines` block per mod;
- at most 8 items;
- the card-size cap refuses rather than cuts;
- on allow, re-check each item's HMAC launch hash; skip a changed item and name it;
- the allow effect writes exactly the config whose hash the card showed. It must not rebuild a fresh copy at allow time.

**Q7, duplicates.** Warn, don't refuse. It is the person's own command. Detect the case by resolved command plus args against the enabled user servers. The card says "also on as your server X; sessions get both".

### Item 1: the other rulings

**One press goes straight to the card, "Review first" is secondary: accepted**, with conditions:
- **Card wording:** the card cannot reuse `launchCardLines` as it is.
  - Its line "requested by: a request file … (unverified)" (mcp-passthrough.ts:353) is wrong for a socket request. It needs a real requested-via line.
  - It must also carry every fact line from mcpServerFactLines: shell, fetches, inline, remote proxy, the sandbox line, and the plugin root (mcp-server-cards.ts:262-283). Today's config card has none of them.
- **Edited fields:** when the person edited a field, the card says "edited by you: command/args". The kernel recomputes shell, fetches and inline on the final merged launch, not on the source declaration.
- **Which mods get one press and the banner:** only first-party (verified-tier) mods in 8.2, and only candidates that are user-scope, or plugin-scope matched by command (rule 3) as well as name.
  - The risk without this: a third-party mod, or a plugin, squats a name such as `github`. One press then copies the person's server, including any token env the mod's manifest declares (manifest.ts:806-816), into every session's mcp.json.
  - Third-party mods and name-only plugin matches get the pre-filled "Review first" form only.

**Portal gate: needed.** I disagree with "no portal.yaml changes". `request.mod.setup` starts a command in every session, which is the same class as ^mcp-server-enable (portal.yaml:66-71). Add one gate, `^mod-mcp-config`, covering:
- `request.mod.config`;
- `request.mod.setup`;
- the request-file card (McpConfigCards).

Its check: human class plus a gui or device connection, a root-class grant card, the launch hash re-checked, never standing, never voice.

**New status fields:**
- `status.mods` admin data goes to the human class only (dispatch.ts:648), so `setup[]` adds nothing beyond what status.mcp already shows.
- Condition: the effective-launch fix at mods-admin.ts:307-308 must show args through `shownArgs`. Existing overrides typed through the CLI may hold raw secret-looking args.
- `realCommand` is fine.

**What Arky missed:**
1. **A plugin's `.mcp.json` passes as a user source.** `pluginServers` reads `<root>/.mcp.json` as `source:'plugin'` (mcp-servers.ts:501). It therefore passes the "never project" rule even though it is third-party code. It is safe from sessions, because the plugin cache is write-denied (mcp-servers.ts:17-18). The conditions are the plugin conditions above: third-party wording, the outlives-the-plugin line, and no name-only preselection.
2. **Logs and replies.**
   - `mcp.setup.skipped.why` comes from the closed refusal list, never from a thrown message.
   - A refusal names `items[i]` and field names, never values. The current messages comply (manifest.ts:790-814); keep it that way for typed env values.
   - Extend the canary test to refusal replies and to the dispatcher's request logging.
3. **The failed-server transcript line.** A failed `session.mcp` row may carry server stderr, which can echo env values. The line must show GUI constant text only and never render the row's detail.
4. **`mcp.setup.offered` noise.** Emit it only when the candidate set changes, not on every status read.
5. **The CLI `--from-claude` path.** It goes through the request-file card, which cannot verify the source. That card must not claim "from your Claude Code config".

### Item 2: rulings

- **Owner-only, with NOT_FOUND for anyone else: accepted.** It is the same as rename (session-names.ts:100-114).
- **Refuse while live, with "Stop and remove": accepted.**
  - The liveness check happens in the kernel, through a callback from the supervisor. Never trust the GUI's view of whether a session is live.
  - **New requirement:** in the fold, a later kernel `session.open` on that hsid clears hidden. This covers a drain-and-resume that reuses the hsid (event.ts:135, :405), a respawn, and the race between the live check and the append. Without it, a resumed session runs hidden.
- **Orphaned sessions may hide**, with one condition. If the orphan's row shows it may still be running (`probe` stale-boot or unattributable, `action:'none'`; children.ts:45-50), its row under "Show removed" says "may still be running".
- **A hidden session's cards still show: required.** `visibleCards` and the attention counts never filter by hidden.
- **The owner-cap eviction trap: accepted as designed.** Evict the hidden entry together with its owner. A session reappearing is the safe direction. The GUI treats `status.sessionsHidden` as the authority and its own folded rows as live updates only, so the GUI and the kernel can't disagree after an eviction.
- **Portal gate: none needed.** It is display state, as with rename, and is not a capability.
- **Kind leakage:**
  - `{hsid, hidden}` exposes nothing.
  - Do not add `session.hidden` to the mod feed (modhost/feed.ts:246). No mod needs it.
  - `sessionsHidden` goes to the human class only, filtered to the asker's own sessions, like `sessionNames` (dispatch.ts:658).
- **UX note for Jinx:** Delete or Backspace must not trigger while the rename input has focus.

### Conditions, collected
**Item 1**
1. Local servers: never preselected and never in the banner; "Review first" pre-fill only, with the scope line.
2. Plugin servers: third-party wording, the plugin's id, version and root, and the "stays on after you disable or update the plugin" line.
3. Project servers: a disabled row, with no pre-fill.
4. `sessionDenies` covers override commands and absolute-path args (in P1).
5. Refuse secret-looking args in both request paths, including the existing `requestMcpConfig`.
6. One press and the banner: first-party mods only, and user sources or plugin sources matched by command.
7. A new card line set: a real requested-via line, every fact line, "edited by you" markers, facts recomputed on the merged launch.
8. The allow effect writes the config that was hashed, re-checks each item, and skips and names a changed one.
9. Status shows the effective launch's args through `shownArgs`.
10. Add the `^mod-mcp-config` portal gate.
11. Duplicates: warn on the card.
12. Canary tests also cover refusal replies, dispatcher logs and the failed-server transcript line.

**Item 2**
1. The liveness check is done in the kernel.
2. A later `session.open` clears hidden in the fold (resume and race).
3. Cards and counts are never filtered by hidden.
4. The hidden entry is evicted with its owner, and status is the GUI's authority.
5. `session.hidden` stays out of the mod feed, and `sessionsHidden` is the human's own sessions only.
6. A hidden orphan that may still be running is marked so.

Key files: `/Users/ascend/Documents/GitHub/a-paradigm/packages/gnomon/src/kernel/desk/mcp-passthrough.ts`, `/Users/ascend/Documents/GitHub/a-paradigm/packages/gnomon/src/kernel/desk/mcp-server-cards.ts`, `/Users/ascend/Documents/GitHub/a-paradigm/packages/gnomon/src/kernel/desk/mcp-servers.ts`, `/Users/ascend/Documents/GitHub/a-paradigm/packages/gnomon/src/kernel/modhost/mods-admin.ts`, `/Users/ascend/Documents/GitHub/a-paradigm/packages/gnomon/src/kernel/supervisor/session-names.ts`, `/Users/ascend/Documents/GitHub/a-paradigm/portal.yaml`.

## Founder decisions
TD-2026-11-28-518 (seamless) and TD-2026-11-28-897: clientApiId move for item 2 approved; one press goes straight to the card; Stop and remove; the match field deferred.

## Design: approval friction, fewer cards and fewer passwords (Arky)

I could not query `~/.gnomon/kernel.db`: this agent has no shell. The diagnosis below comes from reading the code. The SQL at the end of section 1 confirms the three open points.

### Overview
Two separate problems.
- **Passwords:** the mitigation the founder remembers was decided but never wired on macOS. TD-2026-10-29-340 (terminal parity) and TD-2026-10-29-894 (the Touch ID switch: off means every approval is a click) have their helper half shipped in helper 1.11.x. The kernel and GUI half (slices S4 and S5) does not exist. The older F6 standing grant (TD-2026-10-20-086) has three gaps that make it fail silently. So every Always is a fresh password by design.
- **Cards:** Gnomon ignores the roughly 690 native allow rules in `.claude/settings.local.json` (P8-D97). Its policy forces `ask` on Bash. And its Always rules almost never match the next command.

### 1. Diagnosis

**Why each class of card appears**
- **Bash (9).** The policy forces ask on Bash, Edit, Write and others: `ALWAYS_ASK_TOOLS` at `kernel/manifest/policy.ts:690` and `:724`. In auto-edits, only commands proven read-only pass (`auto-edits.ts:140-158`, `supervisor.ts:1915`). Everything else is a card. An Always rule then rarely matches again, for three reasons:
  - It pins the exact command text (`permission.ts:284`, `rules.ts:16-26`).
  - Prefix rules are refused for npm, pnpm, node, tsc, vitest, python, any build tool, and git subcommands other than read ones. See `prefix-policy.ts:113-129` and `BUILD_TOOL_PREFIX_ALLOW` empty at `:127`.
  - A compound `cd x && …` gets no prefix offer at all (`simpleArgv`).
  - So "kept pressing Always" is expected: 9 rules were learned and they do not fire. The GUI toast at `gnomon-gui/src/ui/app.ts:1861` says "Always rule saved: no card next time", which is false for exact rules.
- **Bash, second cause: rules are keyed by the session's root set.** The key is `repoKeyOf([cwd, worktree])` (`supervisor.ts:1810/1837`, `repo-hooks.ts:77`). A rule learned in one worktree session does not apply to the next worktree session or to the main checkout. This is unconfirmed; the SQL below checks it.
- **Mod install or update (5).** `install` is root class (`broker/classes.ts:32`). Every first-party update (`mods-admin.ts:334`) is its own root card, and there is no "update all" path.
- **Read outside the roots (1).** Claude itself asks for a Read outside cwd and `--add-dir`. Gnomon has no auto-pass for Read, even though the session sandbox already denies the sensitive paths (`platform/darwin/session-sbpl.ts:9-14`, denyRead).
- **`mcp__paradigm__paradigm_session` (1).** No first-party MCP read pass exists. Natively the founder allows `mcp__paradigm__*` in `.claude/settings.local.json`, and Gnomon never loads that file (`adapter.ts:104-106`, P8-D97).
- **grant (1).** This is the F6 "Let Gnomon handle these today" card.
- **daemon-stop (1).** Fresh class (`classes.ts:52`). It is standing-coverable only when the binary is unchanged (`standing-grant.ts:173`).

**Why each one needed a fresh password**
- **The 14 Always decisions.** `always` is fresh class (`classes.ts:25`, `STANDING_DECISIONS` at `:75`, S25-C2, G-BRK-05, `broker.ts:22-23` and `:1235`). The only escape is a live standing grant (`broker.ts:949-962`), and it did not cover them, for one of three reasons:
  - **(a) It ended and was not offered again.** The grant ends at every screen lock, screensaver, display sleep or system sleep (`broker.ts:770-776`, helper `SessionWatch.swift:115-118,163`). The GUI offers it once per calendar day only (`gnomon-gui/src/core/standing.ts:116-121`, `offeredDay`). After the first display sleep of the day there is no grant and no offer.
  - **(b) Its repo was too narrow.** It covers only the repo of the session focused when it was made (`standing.ts:123-124`, `standing-feed.ts:118`). A key made from one path never equals a card's `repoKeyOf([cwd, worktree])` for a worktree session (`daemon.ts:1139` against `supervisor.ts:1992`).
  - **(c) No unlock was open.** Even a matching grant needs the device's cached unlock to sign (`broker.ts:952`), and the unlock dies at the same events.
- **Pressing Always never opens an unlock.** `keep = cls==='cached' || keepForGrant` (`broker.ts:1027`). Someone who answers mostly with Always never gets an unlock, so the next plain Allow costs a password too.
- **The 4 installs.** Root by design: one presence per install (TD-2026-10-20-514).
- **The 1 allow.** Either no unlock was live (the first card after a sleep or lock), or it was the grant card's own allow, which is fresh (`broker.ts:846`).
- **Anomaly to check:** 14 Always decisions against 9 `rule.learned` rows.

**Earlier mitigations and why they don't apply**
- **F4/F5 (TD-086), 12 h unlock bound to the device.** It still ends at display sleep and screensaver, and it never carries `always`.
- **F6 standing grant, and TD-2026-10-23-815 (standing forms rules).** It has gaps (a), (b) and (c) above.
- **F1 read-only Bash in ask mode.** It works: it accounts for most of the 32 auto passes. But only provably read-only commands qualify.
- **TD-2026-10-29-340 terminal profile.** It would load user, project and local settings and write Always into `settings.local.json`. Not built: there is no `terminal` profile anywhere in `packages/gnomon/src`.
- **TD-2026-10-29-894 / -746 S4, the Touch ID switch and click key.**
  - Helper side is shipped: `gnomon-helper/darwin/.../ClickKey.swift` (1.11.0/1.11.1), which allows click Always on reversible cards.
  - Kernel verifiers are shipped: `identity/decision-batch.ts:204-296`, `log/replay.ts:252`.
  - The broker never calls `click.open` or `click.sign`. Its only click path is the Windows `clickClass` key (`broker.ts:1014`), and that path covers cached-class decisions only, so not `always`.
  - There is no GUI switch: no "Touch ID off", `presence.mode` or "click-made" anywhere in `gnomon-gui/src`.
  - **This is the fix the founder believes shipped.**

**SQL to confirm** (kernel.db `chain(seq, kind, at, envelope)`; payload paths need a check):
- `SELECT seq,at,kind,json_extract(envelope,'$.payload.reason') FROM chain WHERE kind IN ('grant.standing','grant.standing.revoked','approval.unlock.dropped') AND at > datetime('now','-5 hours');` shows when the grant and unlock ended.
- `SELECT json_extract(envelope,'$.payload.repos') FROM chain WHERE kind='grant.standing' ORDER BY seq DESC LIMIT 1;` against `SELECT DISTINCT json_extract(envelope,'$.payload.repoKey') FROM chain WHERE kind='approval.rule.learned' AND at > datetime('now','-5 hours');` checks for the repo-key mismatch.
- `SELECT json_extract(envelope,'$.payload.tool_input.command') FROM chain WHERE kind='approval.request' AND json_extract(envelope,'$.payload.card.kind')='permission' AND at > datetime('now','-5 hours');` lists the 9 Bash commands, to size the auto-work families.

### 2. Options and recommendation

| Option | Cuts cards | Cuts passwords | Security delta | Verdict |
|---|---|---|---|---|
| A. **Always becomes cached class** on reversible cards: `classes.ts:25`, keep the unlock on always (`broker.ts:1027`), fold accepts `presence:'cached'` (`rules.ts:15`). Destructive or irreversible tool rules stay fresh plus root (`rules.ts:87-90`). | no | yes, about 14 to 0 per unlock | Barely changes: the threat (someone holding the GUI connection during an unlock) is the one §A.1(a) already accepts for allow. A standing grant needs that same unlock (`broker.ts:952`), so F6 adds a card, not a boundary. New: rules outlive the window. Mitigation: a "made without password" mark, the feed with Revoke, a daily digest. | **Ship in 8.2.3** |
| B. **Touch ID switch on macOS** (finish TD-894 S4): a `presence.mode` root card (one password to turn off), `click.open` when the GUI attaches, broker routes `CLICK_APPROVABLE_KINDS` to `click.sign`, a Settings toggle, a "click-made" mark in Rules. | no | yes, to 0 except root acts | Already ruled and accepted by the founder and Aegis (TD-894 rationale) | **8.2.4 headline**; already decided, helper ready |
| C. **Presence tiers / time box** (30-60 min) | no | partial | The 12 h unlock already exceeds this; it is the drop triggers that hurt | Fold into a helper change: stop dropping at display sleep and screensaver; still drop at a real screen lock (helper polls the lock state, never trusts a notification). Aegis Q2. |
| D. **Auto-work mode** (T-2026-11-29-009): safe Bash families pass inside the roots (below) | yes, Bash 9 to about 1-2 | yes | The sandbox is the boundary: denyWrite covers persistence, .git, .claude and gnomon home (`policy.ts:387-390,576`). Residual: repo scripts run repo-controlled code, and the session has network. | 8.3, needs a contract move |
| E. **Import native rules / terminal profile** (TD-340 S5): one card "Import N rules from Claude Code for this repo", through prefix-policy, listing the ones refused | yes, the most | — | Medium: `settings.local.json` is user-written but session-reachable. Read it kernel-side, show it on one card. | 8.3, or S5 directly |
| F. **First-party repin and updates without a password.** The claude repin passes when the signer team equals the expected one and the previous pin's, the version only goes up, with a notify row (`runner/repin-card.ts`). First-party mod updates "follow the signed bundle" when capability, egress and trust rows are unchanged. | yes | yes | Repin: downgrade risk, so require a version increase. Mods: a new grant shape (no root row per update). | Repin in 8.2.3. Mods: one batched "Update all N" card in 8.2.4 (TD-514's 10-signature cap needs raising). Follow-bundle in 8.3. |
| G. **Reads and first-party Paradigm MCP read tools auto-pass.** Read, Glob and Grep pass where the sandbox read policy already allows; an op-level read allowlist for the pinned first-party Paradigm MCP; Paradigm write ops pass under auto-edits as `.paradigm` edits. | yes, 2 | yes | Low for MCP. Read: cross-project confidentiality, which native Claude Code also asks about. Add a "reads under <dir>" rule later. | 8.2.3 (MCP, and Read inside the add-dir and memory sets); 8.3 for the read-dir rule |
| H. **Batching:** one card for N pending in a session, and multi-mod install | yes | only for root | none | Mods in 8.2.4; permission batching after S4 (clicks make it cheap) |
| I. **First-run defaults:** detect Touch ID unavailable or not enrolled and offer the switch; auto-edits default (F3 exists); auto-work default for non-home repos at L0 | — | — | — | With B and D |
| J. **Smarter rules:** strip a leading `cd <root> &&` before matching; offer `<pm> run <script>` and `<pm> test` prefixes only under auto-work; fix the toast and the repo-key mismatch so a rule binds to the repo, not the root set (`supervisor.ts:1810`) | yes | — | Repo-key change: check it with Aegis (worktree isolation) | 8.2.3 for the key fix and toast; prefixes in 8.3 |

**Auto-work families (D), deterministic, with no classifier.**
- **Pass**, only when every path stays inside the roots and touches no gate-class path:
  - pm run, test, build, lint, typecheck;
  - tsc, vitest, node scripts inside the roots;
  - local git writes (add, commit, switch, stash, restore inside the roots);
  - mkdir, cp, mv, rm.
- **Never pass:**
  - `dangerouslyDisableSandbox`;
  - git push, fetch, pull or remote;
  - publish, sudo, curl or wget to a host;
  - absolute paths outside the roots, `~` or `..`.

**Comparison with Claude Code.**
- **Claude Code:** never asks for a password, only a keypress. It accepts wildcard prefix rules such as `Bash(npm run build:*)` and `Bash(node:*)`, which Gnomon refuses as arbitrary code. It keeps project-local rules (690 here), has an acceptEdits mode, and has a sandbox mode that auto-allows Bash.
- **Gnomon can match it with:** B plus A (clicks), E (rules), D (sandbox auto-allow).
- **Gnomon beats it with:** a signed audit, a notify feed with Revoke (Claude Code has none), visible scoped rules, root acts that a same-user agent cannot forge, and batch cards.

**Recommendation:**
- **8.2.3:** A + J (key fix, toast) + F (repin) + G (MCP reads).
- **8.2.4:** B + batched mod updates.
- **8.3:** D + E + follow-bundle mods.

Projected passwords for the observed 3-4 h:
- today: 19;
- after 8.2.3: about 1 per unlock cycle (2-4) plus 4 installs;
- after 8.2.4 with Touch ID off: 1 (the batched install).

Cards: about 21 today, about 18 after 8.2.3 (Read and MCP gone), about 5 after 8.3.

### 3. Contract ids and spec decisions that move (founder sign-off)
- **A (no clientApiId move):** `'cached'` is already in `PRESENCE_VALUES` (`gnomon-contracts/src/card.ts:84`).
  - Supersedes S25-C2 (spec line 200), G-BRK-05 (line 778), B8 (`classes.ts:74`), §3.1 lines 413-414 and the §A.1(a) residual wording.
  - TD-2026-10-23-815 and the `permission:always` tuple of F6 become redundant.
- **B:**
  - `'click'` added to `PRESENCE_VALUES` (it is already written on Windows).
  - A `request.presence.mode` kind if the GUI requests it. Check that against the P8-D98-style batched move.
  - Spec text for TD-894; test G-HLP-04 already exists.
- **D (one batched clientApiId move, P8-D98 style):**
  - `RUN_MODES` gains `auto-work` (`card.ts:102`).
  - `STANDING_TUPLES` gains `mode.loosen:auto-work` (`event.ts:527`, `client-api.ts:169`).
  - New `approval.rule.learned.match` values for family and read-dir rules (P8-D98 F2 already amended).
  - Supersedes the prefix-policy decision with BUILD_TOOL_PREFIX_ALLOW empty (TD-2026-10-20-294, Aegis second BLOCK) inside auto-work only, and §3.4 D87.
- **E:** supersedes P8-D97's "repo permissions not loaded", which TD-340 already overrides on paper.
- **F:** supersedes TD-2026-10-19-063's repin card. Mod follow-bundle changes the grant model (a new grant row kind). Batch install raises TD-2026-10-20-514's 10-signature residual.
- **C:** a helper protocol and bounds change (`Protocol.swift:69-76`), so a new helper version.

### 4. Phased build
**8.2.3 (days), file plan**
- Sub-phase 0:
  - `kernel/broker/classes.ts` (permission always becomes cached; STANDING_DECISIONS comment);
  - the spec §3.1, §3.4, §A.1 edits and the decision record.
- Sub-phase 1:
  - `kernel/broker/broker.ts:1027` (keep the unlock on always), `:1235`;
  - `kernel/supervisor/rules.ts:15` fold;
  - the first-party MCP read allowlist (new `supervisor/first-party-reads.ts`);
  - `runner/repin-card.ts` auto path;
  - the repo-key fix (`supervisor.ts:1810/1837/1992`) behind an Aegis ruling.
- Sub-phase 2:
  - `supervisor.ts:1915` neighbourhood, new auto refs (`mode:ask:first-party-read`);
  - GUI `app.ts:1861` toast wording;
  - `render.ts` "made without password" mark in Rules.
- Sub-phase 3:
  - tests: rebaseline G-BRK-05 to "destructive always stays fresh";
  - a cached always learns the rule;
  - an irreversible card is refused under the unlock;
  - repin downgrade refused;
  - MCP write op still gets a card.

**8.2.4:** the S4 kernel and GUI slice (presence.mode card, click.open and click.sign wiring, Settings switch, click-made rules), batched first-party updates, and the helper display-sleep change shipped in the same helper release.

**8.3:** auto-work plus the batched contract move, import native rules or the S5 terminal profile, follow-bundle first-party mods, the read-dir rule.

### 5. Questions for Aegis
1. **A:** is a cached-class Always on reversible cards acceptable, given that the attacker model is the same as cached Allow and a standing grant already rides the same unlock? Is a "made without password" mark plus Revoke enough, or should cached-made rules lapse at the next lock unless kept (with no password needed to keep)?
2. **C:** can the helper keep an unlock across display sleep and screensaver when no screen lock follows, polling the lock state (CGSession) rather than trusting distributed notifications (which a same-user process can post)?
3. **Repo-key fix:** binding rules and grants to the repo (the git top-level) instead of the cwd plus worktree set: does that weaken worktree isolation for kernel worktrees?
4. **F repin:** is "same team as expected and as the previous pin, version strictly greater" enough to drop the card? What about a channel switch (stable to beta)?
5. **F mods:** can a first-party bundled mod update with an identical capability, egress and trust row set load under a "follows the signed bundle" grant with no new root row? And what bounds a multi-mod root batch given the 10-signature residual?
6. **G:** is the op-level read allowlist for the pinned first-party Paradigm MCP sound when tool annotations are per tool and not per op? Read outside the roots: is the sandbox's denyRead enough to skip the card for non-denied paths, or is cross-project confidentiality a must-ask?
7. **D:** does the sandbox (denyWrite persistence, .git, .claude) suffice for auto-work families, given that the session has network egress? Which families need a malicious-project-config falsifier first, as the prefix-policy header demands?
8. **B:** any new finding before the macOS click path is wired, given that Windows already writes `presence:'click'` while `PRESENCE_VALUES` lacks it?

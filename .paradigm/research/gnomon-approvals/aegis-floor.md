## Aegis: the security floor for cutting Gnomon's approval friction

### What the evidence shows
The friction does not come from one-off allows. Those are already cached-class (`packages/gnomon/src/kernel/broker/classes.ts:25`), carried by a device-scoped unlock that lasts up to 12 h or 512 signatures (`broker/unlock.ts:28-31`, `broker.ts:1060`). The passwords come from four places:
1. **"Always" is hard-wired to fresh presence.** See `classes.ts:25` and `:75`, and spec S25-C2 at `docs/specs/gnomon.md:200` and `:413-414`. The rule fold also refuses any rule whose `approval.decide` was cached (`supervisor/rules.ts:362-366`). That is 14 of your 19 fresh decisions.
2. **Install is root class** (`classes.ts:32`). That accounts for the 4 first-party repins.
3. **Every unlock ends at screen lock or sleep, and so does the standing grant** (`standing-grant.ts:21`). The grant (`standing-grant.ts:15`, tuple `permission:always`) should have absorbed the Always presses. Its covered repos and the screen lock are the likely reasons it didn't (see 3b).
4. **Rules are too narrow to be reused.** A Claude Code session's MCP tool only gets an exact-input Always (there is no `tool` scope outside the local lane). `npm`/`pnpm`/`yarn` can never be prefix rules (`supervisor/prefix-policy.ts:25-31`, `:62`). And `repoKey` hashes the session roots, worktree included (`supervisor.ts:1837`, `supervisor/repo-hooks.ts:77`). If sessions run in worktrees, each new worktree relearns every rule. Verify this by counting distinct `repoKey` values on `approval.rule.learned` rows.

Two checks before any code changes:
- **Helper version.** It must be at least 1.7.0. Below that, the unlock silently runs at 15 min idle, 60 min and 64 signatures (`unlock.ts:39`).
- **Repo strictness.** No repo should be at L2 or L3. At those levels cached decisions become fresh (spec `:51`).

### 1. Threat model
- **The agent forging an approval.** This is not a real threat on any class. The session cannot reach the endpoint port, the helper's XPC service or the approvals key. Those are hardware-bound and the helper checks its peer (spec `:2026`, `:408-413`). The rule and grant books fold kernel-signed rows only (`rules.ts:6-9`). The real agent threat is persuasion: getting the human to approve something broad. A typed password does nothing against that, and password fatigue makes it worse.
- **A compromised GUI or transport, or a same-user process.** D79 makes this one real: a session can start an unsandboxed app through a launcher it builds itself (spec `:116`).
  - For permission-class acts this risk already exists today. Such a process can ride the 12 h cached unlock for one-off allows.
  - What fresh presence adds over that is the helper's native prompt, the only display the GUI cannot fake, bound to the exact rows signed. That matters only when the effect is durable and broad, or when it widens authority.
- **A shoulder-surfer.** Screen lock ending the unlock covers the walk-away case.
  - Your typed password also unlocks the root key, so every extra prompt is another chance to observe the one secret that guards root-class acts. Fewer prompts make root-class safer, not weaker.

**Ruling:** fresh presence earns its cost only on root-class and authority-widening acts. That covers install and new mods, grants, mod config, push and gate-class acts, daemon-stop when it really stops, loop-trust, api-token, destructive tool Always rules, and mode or strictness loosening. For permission-class Bash and tool cards, fresh presence protects against nothing that the cached unlock and kernel-side scope limits don't already cover.

### 2. Time-boxed or session-scoped unlock
It already exists. The bounds are right; the gap is the re-arm.
- **Scope.** Keep it per GUI device (`broker.ts` `unlockKeyOf`). Never make it kernel-wide: a CLI or another device must not ride it. A CLI keeps prompting every time.
- **Length.** Keep 12 h absolute and 512 signatures. No separate idle limit.
- **What ends it.** Screen lock, sleep and user switch stay.
- **Re-arm (recommended).** When the OS unlocks, the helper re-opens the cached unlock for cached-class decisions only. Conditions:
  - it stays within the 12 h of the last real Gnomon presence;
  - the helper detects the unlock from WindowServer session state (`CGSessionCopyCurrentDictionary`), never from a distributed notification, which any process can post;
  - it is logged as `approval.unlock{cause:'os-unlock'}`.
  
  The reasoning: anyone who can unlock the Mac knows the same password. A second prompt adds nothing.
  
  Applying the same re-arm to the standing grant is optional; Arky can weigh it. This needs a helper probe first.
- **Taint.** Taint does not end the unlock (see 7).
- **Never covered:** root class, gate-class, install, fallback-cloud, the knot, verdict and tend decisions, a real daemon-stop, `repo-edits` Always, destructive tool Always, and any peer-flagged or irreversible card (`classes.ts:88`).

### 3. "Always" without fresh presence
**Ruling: allowed under the cached unlock** for:
- exact rules (this repo, exact command hash);
- prefix rules that pass the existing policy, which rules out interpreters, destructive programs, build tools and any git subcommand outside the read-ish list (`prefix-policy.ts:162-186`);
- `file` edit rules;
- a new per-tool rule for Claude Code MCP tools, limited to read operations (see 6).

**Still fresh:**
- `repo-edits` Always (it is auto-edits by another name);
- destructive tool Always (root class, `rules.ts:87-93`);
- any wildcard over network or delete (already impossible under `prefix-policy.ts:80-86`);
- any Always on a tainted, peer or loop session.

**Required changes:**
- Fold cached Always rows for those scope kinds only (`rules.ts:362-366`).
- Mark the learned row `presence:'cached'`.
- Amend S25-C2 and B8 in the spec.
- Show a toast for each learned rule with Revoke ("Rule learned: … · Revoke"), reusing the standing-grant feed.
- Rules list shows how each rule was made. Revoke takes no presence (it already doesn't).
- Rules made under cached presence that go unused for 30 days lapse.

**Risk if an agent talks you into a broad Always:** the kernel already enforces how wide a scope can be, at offer, accept, fold and match (`prefix-policy.ts:9-14`). The worst case is a 2-3 word, non-interpreter, non-destructive prefix in one repo, with arguments limited to the session roots. A password prompt did not make you read the scope; the visible toast and Revoke do more.

### 4. Auto-work mode
**"Tests and builds" is arbitrary code execution.** Test files are code the agent edits under auto-edits. `package.json` scripts are gate-class (spec `:2050`), but the tests themselves are not. No classifier can make `npm test` safe. The session profile "does not confine tools, worktree or other network" (spec `:2026`), so auto-passed code could:
- read `~/.ssh` and `~/.aws`;
- exfiltrate them over the network;
- escape the sandbox through D79;
- append an alias to `~/.zshrc`. The read-only classifier trusts the user's aliases (`shell-readonly.ts:144`), so later auto-passed `git status` calls would then run the attacker's code.

**Ruling: auto-work is acceptable only if containment is the boundary, not the classifier.**
- **Tier A (recommended, no presence to enter):**
  - Allowlisted test, build, lint and typecheck commands run under an oracle-like profile (spec `:2023`): no network, writes only to the roots plus a private TMPDIR, credential directories and shell rc files unreadable and unwritable, `open`/`osascript` exec denied.
  - The route is either a kernel test verb or the kernel rewriting the allowed command into a nested `sandbox-exec`. The nested path needs a probe.
  - Classifier rules:
    - one literal simple command (`simpleArgv`: no `;`, `&&`, pipes, substitution, `env`/`VAR=` prefixes or redirection);
    - argv0 resolved through PATH to a realpath outside the roots;
    - the command anchored so that aliases and functions are bypassed;
    - the session cwd anchored (K1);
    - arguments pass `prefixMatchRefusal`;
    - no `--` passthrough to a runner flag that executes;
    - suspended for the rest of the session once any gate-class file (scripts, test config, `.npmrc`, `.yarnrc.yml`, `.cargo/config.toml` and similar) changes, until a card is decided.
- **Tier B (uncontained, parity with Claude Code's `npm test:*`):**
  - Only as a per-repo opt-in decided with fresh presence, like `mode.loosen`.
  - Ends daily, off when tainted, never in loops.
  - `ALLOW_NPM_TEST_PREFIX` (`prefix-policy.ts:62`) stays off by default.

**Hardening, needed regardless of the mode (medium):** the session profile should deny writes to shell rc files (`~/.zshrc`, `~/.zshenv`, `~/.zprofile`, `~/.bashrc`, `~/.profile`) and to `~/.gitconfig`, `~/.config/git` and `~/.npmrc`.

### 5. First-party mod repin and update
**Ruling: yes, it can pass without a password, but not through the approvals key.** Install is root class because the root key signs the registry rows, and the root key has no cached form (spec `:400-402`, G-ID-09).
- **Mechanism:** one root-signed policy, taken with fresh presence once: "accept bundled first-party updates whose scope is unchanged". After that, each repin row is kernel-signed and cites the policy.
- **Conditions:**
  - the target hash is a CURRENT first-party pin baked into the signed kernel (`isCurrentFirstPartyPin`, `modhost/.purpose:113-114`, `mods-admin.ts:112`, `:139`). You already trusted that code when you installed the signed app;
  - publisher `gnomon`;
  - grants, effects, egress and read paths byte-identical;
  - no downgrade or retired pin (`manifest/install.ts:113-124`);
  - not a new mod.
- **Visibility:** a notify row plus one-click rollback.
- **Fresh presence stays for** any change in scope, a new mod, or a third-party mod.
- **Same reasoning for the claude-binary repin.** It is a gate-class fresh card today (`runner/repin-card.ts:17`). It can drop to cached class when the signer team is the expected one, matches the previous pin, and there is no `claim-mismatch`.

### 6. Reads outside the roots, and Paradigm MCP read tools
- **Read can auto-pass** for:
  - other registered Gnomon repo roots;
  - toolchain and system directories (`/usr`, `/opt/homebrew`, the global node prefix);
  - `~/.claude/plans`.
  
  It stays a card (cached-class allow) for anything under `$HOME` that is a dotfile or dot-directory, `.env*` files, keychains, `~/.ssh`, `~/.aws`, `~/.config/gh`, `~/.npmrc`, and anywhere else. Symlinks are resolved with realpath before the check. Never auto-pass on a tainted session.
- **Paradigm MCP** (`mcp__paradigm__*`):
  - Auto-pass a closed allowlist keyed on server identity, tool and `op`. The tools multiplex reads and writes through `op`, so the tool name alone is not enough.
  - Read operations that qualify: `status`, `navigate`, `search`, `wisdom.context`, `ripple`, `lore.search`/`get`, `session.recover`.
  - Write operations (`record`, `create`, `reindex`) take a card, or a new per-tool Always rule at cached class.
  - Their output is repo-controlled text, so treat it as tool output, not as human instruction.

### 7. Taint
- Taint belongs to the requesting session. The unlock belongs to your device. **A tainted session does not end the cached unlock.** Ending it would make one hostile web page cost you a password in every session.
- Instead, a tainted session:
  - offers no cached Always (fresh or none);
  - gets no Tier A or Tier B auto-work and no auto-passed outside reads;
  - still gets read-only Bash and one-off cached allows, since you see each card.
- Peer and irreversible flags already force fresh presence (`classes.ts:88`). The loop clamp is unchanged (`supervisor.ts:1843`).
- **Sibling sessions:** keep taint per session (`local-session.ts:2120`). The cross-session risk is files a tainted session writes, and Tier A's containment plus the gate-class suspension cover it.
- **Gap:** taint exists only in the local lane (`tool-broker.ts:599`, `:850`). Claude Code sessions need a narrow taint (WebFetch/WebSearch results, peer handoff, loop origin), or the rules in this section do not apply to them.

### 8. Safe to relax now, in order
1. Make Always cached-class for exact, prefix, file and non-destructive tool scopes (`classes.ts:25` and `:75`, `rules.ts:362-366`, spec `:200`/`:414`). This is the biggest single win: 14 of your 19 fresh decisions.
2. Key rules on the repo's git common directory instead of the worktree path (`supervisor.ts:1837`), keeping roots for matching. Do this once the worktree multiplier is confirmed.
3. Per-tool Always for Claude Code MCP tools, plus the Paradigm read-op allowlist.
4. A root-signed auto-update policy for bundled first-party mods with unchanged scope.
5. Re-arm the cached unlock at OS unlock (helper probe first).
6. Confirm the helper is at least 1.7.0.

Tier A auto-work and the rc-file hardening are the next arc, not today's.

### The floor
- **Must stay fresh presence (root class where it is today):**
  - install of a new or third-party mod, or a first-party update whose scope changed;
  - grants, including the standing grant;
  - mod config, push and gate-class acts;
  - api-token, peer-pair and loop-trust;
  - a real daemon stop;
  - destructive tool Always and `repo-edits` Always;
  - fallback-cloud, the knot, verdict and tend decisions;
  - mode, strictness and voice loosening;
  - any peer-flagged or irreversible card;
  - Tier B opt-in;
  - the first presence after a screen lock, unless the OS-unlock re-arm ships.
- **Can be cached (one password per unlock):**
  - permission allow and deny (as today);
  - Always on exact, prefix, file and non-destructive tool scopes;
  - ask-user and plan;
  - claude-binary repin with a matching signer;
  - reads outside the roots that fall in the sensitive set;
  - Paradigm write operations.
- **Can auto-pass:**
  - read-only Bash (today);
  - auto-edits (today);
  - learned rules;
  - first-party repins with unchanged scope under the root-signed policy;
  - allowlisted outside reads;
  - Paradigm read operations;
  - Tier A contained test and build commands, once containment is proven.

None of these auto-passes apply on a tainted or loop session, apart from the existing loop clamp.
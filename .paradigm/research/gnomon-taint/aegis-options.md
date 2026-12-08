## Aegis: Gnomon taint, options beyond the 8.2.4 floor (T-2026-12-01-002)

Saved by the orchestrator from Aegis's hand-back (Aegis had no Write tool). The founder chooses from these options; nothing here is built. [V] = checked in code on `feat/gnomon-8.2.4-fixes`. [I] = inference.

**Summary**
1. The biggest real gaps are sources that bring outside text in without tainting the session. Third-party MCP tools (browser, fetch, search servers) can even auto-pass on an untainted session through a learned tool rule. Bash network commands (`gh issue view`, `curl`, clone) and Claude-lane plugin skills also don't taint.
2. The second gap is laundering across sessions. A tainted session can still auto-edit files that are not gate-class (`.purpose`, docs, source), and a later, clean session reads them with no taint and keeps every auto-pass.
3. Taint can't be traced span by span through what the model writes: once the model has read outside text, everything it writes is suspect. Per-source tracking of what came in and per-file tracking of what was written are both cheap and worth doing.
4. The sound way to "clear" taint is a clean fork: a new session that starts from a brief the human has read. A time or step bound clears nothing, because the text is still in the model's context.
5. Gnomon's unique lever is that it controls exfiltration. Bash in a tainted session can run with no network, which lets us safely give back some auto-passes and offsets the extra friction from new sources.

### 1. Threat model refresh
What injected text can do in a tainted session today. Taint keeps auto-edits for files that are not gate-class, read-only Bash, exact, prefix and file rules, and one-off cards [V spec §3.4, `supervisor.ts:2116-2152`]. So injected text can:
- **Plant code or text in repo files.** The write lands with no card if the file is not gate-class. Gate-class covers `.claude/**`, `CLAUDE*.md`, `.paradigm/**`, `AGENTS.md`, `.cursorrules`, `portal.yaml`, package and pipeline files and similar [V `layers.ts:300-364`]. It does not cover `.purpose` files, `README.md` or `docs/**` [V].
- **Persuade the human on cards.** This is the main live residual.
- **Exfiltrate.** It only gets out through a card:
  - WebFetch is always-ask [V `policy.ts:704`].
  - Read-only Bash allows no network [I: an allowlist that fails closed].
  - Markdown-image beacons are blocked by the GUI CSP `img-src 'self' blob:` [V `preview.mjs:61`; I that the production CSP matches].

| Channel | Taints today? | Real or theoretical |
|---|---|---|
| WebFetch / WebSearch, subagents included | Yes [V] | Real; covered |
| Bash network command a card approved (`gh issue/pr view`, `gh api`, `curl`, clone or fetch of a foreign repo) | No [V spec (viii)] | **Real.** "Fix issue #123" is the classic injection path. |
| Third-party MCP web tools | No [V `TAINT_TOOLS`] | **Real, and the worst.** On an untainted session a learned tool rule passes them with no card at all. |
| MCP server instructions and tool descriptions (reach the model at turn 0) | No | **Real.** Third-party servers steer every session; a server can change them after approval (tool poisoning, "rug pull"). |
| First-party Paradigm reads (lore, `.purpose`, notebooks) | No; auto-pass when untainted [V] | **Real, as a second step.** It carries text a tainted session wrote. |
| Files a tainted session writes: `CLAUDE.md`, `.paradigm`, `.claude` | Card (gate-class) [V] | Mostly covered. The human approves a one-off card for text they may not read. |
| Files a tainted session writes: `.purpose`, docs, README, source | Auto-edit, no card [V] | **Real.** Later sessions and the human read them. |
| Memory files (`~/.claude/.../memory`) | Card (outside the roots) [I] | Covered |
| Paradigm MCP writes (lore, decision, notebook, habits) | Card when tainted; tool rules stop matching [V H3] | Covered. The card text is model-written. |
| READMEs in cloned repos or `node_modules` that Read opens | No | Real but opportunistic; the agent has to read them. |
| Text the human pastes | No (human principal) | Real and common. Low severity, because the human chose it. |
| Peer / handoff | Yes, in code [V `supervisor.ts:2517`] | Theoretical. No peer path exists yet. |
| Skills, Claude lane | Audit only, gates nothing [V `supervisor.ts:2778`] | Real for third-party plugin skills |
| Skills and `/` results, local lane | Yes [V] | Covered |

### 2. Detection and provenance
- **Per source (cheap, recommended).** Keep the one session bit, which the clamps read. Add a provenance list: every cause row, not only the first per cause. Each row holds the tool, the tool_use id, the URL host or MCP server or command class, and the time. Today rows are one per cause and hold names only [V `taint.ts:60-66`]. Page text never goes in the log. A full URL can carry secrets, so store host plus hash and show the full URL from the transcript.
- **Per span inside the transcript (not worth it).** After taint, every output depends on mixed context, so model output can't be split by span. Per-span marking only helps on input, as data marking (3c).
- **Through files, cheap version (recommended).**
  - On every Edit, Write or carded write by a tainted session, the kernel writes `file.written{path, postHash, hsid, tainted:true}`. The supervisor already sees the tool_use and result lines [V]. Bash writes are only seen as "the command was carded" [I].
  - Paradigm write ops record `provenance.tainted` on the lore, notebook or decision entry, and Paradigm read tools show a label on it.
  - A later session that Reads, or Paradigm-reads, a path whose current hash matches an unreviewed tainted write gets the new cause `inherited-file`.
  - Marks are content-addressed, so a human edit or a reviewed commit retires them.
- **Through files, expensive version.** A filesystem watcher, or tracking Bash-written files. Not worth it now.

### 3. Protection options
| Option | Protection | Friction | Cost | False positives | What only Gnomon can do |
|---|---|---|---|---|---|
| **a. Bash network class taint.** Taint on the result of a carded `curl`, `wget`, `gh issue/pr/api`, `git clone/fetch/pull` of a remote that is not the repo's own origin, `npm view`, etc. | Closes residual (viii) | None at the card (it was a card already); the session is tainted afterwards | Small: one classifier | `gh pr view` of your own PR | Claude Code has no taint state |
| **b. MCP outside-text declaration.** Each registered server is `outside-text: yes/no/unknown`. Unknown third-party servers taint (fail closed); the human marks a local-only server once. | Closes the worst gap | One mark per server, once | Small; the desk already registers servers [V `desk/mcp-servers.ts`] | Local-only servers until marked | The kernel owns the server list |
| **c. Mark outside text as data** | Weak: lowers the attack success rate, doesn't stop attacks | None | Done in the local lane [V `local-session.ts:3162`]; the Claude lane needs a kernel-owned fetch tool | n/a | Local lane only |
| **d. Quarantined fetch.** A kernel `gnomon_fetch` replaces WebFetch; a tool-less model extracts content to a schema. | Moderate. A summary can still carry instructions, so it must still taint. True dual-LLM breaks coding use. | Tokens, latency, lost fidelity | High | n/a | The kernel can deny WebFetch and offer its own tool |
| **e. No network for Bash in a tainted session.** A nested no-network profile reusing the work-check SBPL; a network command offers "run with network" on its card. | **Strong.** Cuts the exfiltration leg of the lethal trifecta. | Low; network Bash is carded already | Medium; needs a nested `sandbox-exec` probe | None | Only the kernel spawns the process |
| **f. Clean fork instead of a clear.** "Start clean from here" opens a new, untainted session that carries a brief the human has read. | Sound | One click (cached class) | Medium | n/a | The kernel owns spawn and the taint fold |
| **f'. In-place clear, or a time or step bound** | **None.** The text stays in context, and a compaction summary can carry it. | n/a | n/a | n/a | **Reject** |
| **g. Taint-aware steering writes.** On a tainted session, `.purpose`, `README*`, `docs/**/*.md` and skill dirs become cards. | Closes the laundering channel | Cards only on tainted doc edits | Trivial (a taint-conditional path set) | Legitimate doc edits | Path policy runs before the write |
| **h. Pin MCP instructions and tool descriptions.** Hash them like `layers.ts`; a change shows a notice or card. | Stops a server changing its text after approval | Rare | Small | Server upgrades | Extends layer hashing |
| **i. Trusted documentation domains that don't taint** | Negative: accepts risk | Large drop | Small | n/a | Founder decision only |

**Friction offsets** once (e) is in place:
- **Give the Paradigm read-op pass back on tainted sessions.** It reads the repo, as Read does, and fetches nothing [I]. Check cross-repo workspace reads first.
- **Allow Tier A contained checks on tainted sessions.** Containment is already the boundary: no network, writes only to the roots [V floor §4]. This needs the file marks, so the human knows the tests were written under taint.

### 4. What the human must be able to see and do (requirements only; Luna owns the UI)
1. For each session, the full provenance list: source, host, server or command, time, and a link to the transcript point.
2. Every card in a tainted session says so and names the latest source. Today the line appears only when taint changed the card [V `supervisor.ts:2199`]. Persuasion is the main residual, so this costs nothing and should always show.
3. A list of files written under taint, each with its diff and a "reviewed" action. Reviewing retires that file's mark at cached class, not fresh, because the human is looking at the diff.
4. Lore, notebook and decision entries written under taint are labelled wherever Paradigm shows them.
5. "Start clean from here" (3f). No in-place clear.
6. No agent, peer, voice or loop principal can clear, narrow or review taint. Only the human, on a GUI device, can.
7. Any standing loosening needs fresh presence once: a trusted domain, or marking an MCP server local-only. (Exception: if the founder picks cached class in D1, the local-only mark takes cached presence.)
8. An attempted network act in a tainted session is highlighted on its card.

### 5. Recommendation
**8.2.5** (little or no new friction):
- 3a, Bash network class taint.
- 3b, MCP declarations, failing closed on unknown servers.
- Taint from Claude-lane third-party plugin skills (first-party exempt).
- Requirement 2: the taint line on every card in a tainted session.
- Provenance rows with every source.
- `file.written{tainted}` rows and Paradigm `provenance.tainted`, recorded for now and not yet inherited.
- 3g, taint-aware steering writes.
- 3h, the instructions pin.

**8.3:**
- 3e, no-network Bash in tainted sessions (probe first).
- Then the friction offsets: Paradigm reads and Tier A back on tainted sessions.
- `inherited-file` taint, with review to retire a file's mark.
- 3f, the clean fork.

**Later:** 3d, quarantined fetch, as an opt-in experiment, and 3c in the Claude lane through the same kernel fetch tool.

**Founder decisions:**
- **D1. Unknown third-party MCP servers.** Should they taint until marked local-only? Recommended: yes. If so, does the mark take fresh presence (recommended) or cached?
- **D2. Trusted documentation domains (3i).** Should fetches from listed domains skip taint? Recommended: no, or only domains with no user-written content, and never GitHub or Stack Overflow.
- **D3. Clean fork only, with no in-place clear?** Recommended: yes.
- **D4. Should files written under taint carry taint into later sessions until reviewed (8.3), with no-network Bash as the trade that gives back Paradigm reads and Tier A on tainted sessions?** Recommended: yes.

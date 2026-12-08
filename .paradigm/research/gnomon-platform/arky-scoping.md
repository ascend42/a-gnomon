# Scoping: Gnomon as a sharing platform (repo layout and phasing)

Author: Arky (Architect). Date: 2026-12-05. Status: SCOPING for the founder. Nothing here is decided. Assumptions are marked `[A#]` and listed in §9.

Limits of this pass: read-only, files only. The Paradigm MCP tools (`paradigm_status`, `ripple`, `wisdom`, `history` fragility) and `neuron_search` were not available to me, so there is no ripple or fragility data here. Run them before any design brief.

## 0. One-screen summary

**The main finding.** Most of the cross-kernel half is already specified and none of it is built.
- `docs/specs/gnomon.md` §3.9 specifies pairing, the Noise crypto, `gnomon-link:v1` (10 frames, `linkApiId`), `brief:v1`, `cowork.msg:v1`, the egress filter and a blind relay.
- §18 already places the relay at `packages/gnomon-relay` (zero dependencies) and the transport child as a `gnomon-link` bin.
- In code there are only reservations (`packages/gnomon-contracts/src/principal.ts:16,106,122,153`; `event.ts:219`) and two probes (`packages/gnomon/probes/p14-link-outbound`, `p14b-link-fdpass`). There is no `packages/gnomon-relay`, no `packages/gnomon/src/kernel/link/`, no `gnomon-link` bin in `packages/gnomon/package.json`, and no `gnomon-mods/cowork`.

So the work is: build §3.9, and first settle where the ideation contradicts it (§5.1 below). Those contradictions are founder and Aegis decisions, not build tasks.

**Recommended repo layout.**

| Piece | Home |
|---|---|
| Wire contracts (envelopes, frames, ids) | `packages/gnomon-contracts` in a-paradigm. One source for kernel and server. |
| Kernel identity, link module, transport child, rooms | `packages/gnomon` (existing package) |
| Self-hosted server (the relay) | NEW `packages/gnomon-relay` in a-paradigm, zero deps, own semver, shipped as npm bin, Docker image and single binary |
| GUI surfaces | `packages/gnomon-gui` (existing) |
| Messaging-mod pattern and SDK support | `packages/gnomon` modhost + `packages/gnomon-mod-sdk` |
| Messaging mods themselves (Slack, Discord) | Their own repos, one per mod. Not in a-paradigm. |
| Shared-neurons model | `a-neurons` (it owns the model) |
| Shared-neurons view and offers | `packages/gnomon-mods/neurons` (existing mod) |
| Optional central directory and hosted relay | NEW separate repo, later. Follows the `a-paradigm-sentinel-cloud` precedent. |

**Recommended first three phases.**
1. **Phase 0, same-kernel rooms** (phase 1 of my `#repo-room` draft): awareness and leases. No server, no keys.
2. **Phase 1, posts and the local handoff unit** (draft phase 2 plus one kernel-served inbox): the message shapes that later cross kernels, proven on one kernel.
3. **Phase 2, the `self` link**: the founder's own two machines through `gnomon-relay`, briefs and drops to himself. This is the spec's M2.8 minus co-work.

Two tracks need no server and can run beside these: shared neurons over plain git (in a-neurons), and the messaging-mod pattern.

## 1. Work packages

Sizes are relative: S = one builder brief; M = a few briefs and one contract move; L = an arc with its own review rounds; XL = more than one arc.

| # | Package | What it is | Builds on | Size | Hard deps |
|---|---|---|---|---|---|
| W0 | Same-kernel rooms | `#repo-room`: roster, footprint, leases, then posts | `.paradigm/research/gnomon-coworking/arky-draft.md` §3, §10; `kernel/supervisor/kernel-mcp.ts`, `git/kernel-verbs.ts` | L | Aegis, Loid, Luna/Mika reviews of the draft |
| W1 | Wire contracts | `link.ts` in gnomon-contracts: `gnomon-link:v1` frames, `invite:v1`, `brief:v1`, `cowork.msg:v1`, `peer-envelope:v1`, `linkApiId`, fixtures, plus the small kernel-to-relay admission protocol | §3.9 text; `gnomon-contracts/src/{ids,conformance,principal,event}.ts` | M | Founder rulings in §5.1 |
| W2 | Kernel identity and keys for linking | Link key (X25519) custody, `link` registry row, `peers.jsonl`, `grant.peer`, pairing, kernel-key binding | §3.1, §15.2, §15.4; `kernel/identity/*`; `packages/gnomon-helper` (signed Swift helper) | L | Aegis; a helper release |
| W3 | Peer transport client | `kernel/link/`: Noise over `node:crypto`, frames, outbox and inbox, egress filter, limits; the `gnomon-link` child under the `link` profile | §3.9, §15.5 `link` row; the web transport child as the pattern (`src/transport/web-child.ts`, `kernel/sandbox/transport.ts`); `secret-rules.ts`; probes p14, p14b | XL | W1, W2 |
| W4 | The server (relay) | Blind courier: admission, forwarding, store-and-forward of ciphertext | §3.9 architecture paragraph, §18 row; nothing in code | M-L | W1 |
| W5 | Handoffs with receipts | Briefs end to end: draft, send, inbound card, accept into a session, `ack` receipts; payload kinds checkpoint, diff, lore, decision | `$handoff-brief` (§3.9); checkpoint seed machinery (`kernel/supervisor/checkpoint.ts`, §3.4.4); intake and ledger (§3.4.5) | L | W3; same-kernel half only needs W0 |
| W6 | Drops and the friend tier | A file or note, kernel to kernel, landing marked and reviewable; a third relationship beside `self` and `teammate` | File marks and review (§3.4.7, `kernel/supervisor/file-marks.ts`, `file-review.ts`); egress table (§3.9) | M | W5, Aegis |
| W7 | Cross-kernel presence | Rooms extended to peers: who, which agents, lane, files, leases | W0's fold and shapes | L | W0, W3; reverses a §3.9 rule (§5.1) |
| W8 | Shared adjudication | A teammate reviews another's agent work; the verdict travels as signed data | `review-finding:v1` (§4.11, `gnomon-contracts/src/review-finding.ts`) | M-L | W5; Aegis (decisions never cross, §3.9) |
| W9 | Messaging-mod pattern | How a community mod brings chat text in as outside text and sends out under a grant; one reference mod | Mod egress (`grant.egress`, `kernel/modhost/egress-proxy.ts`), mod MCP relay (§3.8.2), `#mcp-outside` (§3.4.2), tainted-session card for network mod tools (§3.4.8) | L (pattern M, reference mod M) | Aegis; likely a `modAbiId` move |
| W10 | Shared-neurons model | Subscribe, local copies that survive removal (detached), diffs, signed provenance, retention policy | `a-neurons/src/core/git-sync.ts` (own-vault sync only; I found no subscribe, share or signing concept) | L-XL | Founder call on model; Aegis |
| W11 | Shared-neurons transport and view | Git remotes first; link transport later; provenance shown in Gnomon | `gnomon-mods/neurons` manifest (`credentials:[git]`, `writeEnv`), §3.8.2 credential hosts | M, then L | W10 |
| W12 | GUI surfaces | People and servers, invites, inbox, review of received items, presence | `packages/gnomon-gui`; `.atelier/systems/gnomon/` | L | Each feature package |
| W13 | Directory and hosted relay | Optional discovery and a relay for people behind firewalls | Nothing | L-XL | W4; cost and abuse decisions |
| W14 | Builds for a second human | A teammate or friend needs a signed Gnomon install | §22 OPEN 18, OPEN 7; `scripts/publish-gnomon.mjs` | M, mostly non-code | Founder; Anthropic terms (OPEN 7) |

"Team memory" (feature e) has no package of its own yet. It is the least defined item. I read it as W10 plus shared lore and decisions, and recommend defining it only after W10 exists.

Notes that change the sizing:
- **Community mod tools do not reach agents through the mod bridge.** Its allowlist is first-party and excludes tools declaring `network` (§3.8.1). A community messaging mod reaches a session only as a relayed `provides.mcp` server, which is one instance per session and dies with it (§3.8.2). So there is no always-on listener for inbound chat today. W9 must propose that as a new system pattern (a kernel-served inbox fed by a mod), which fits my draft's "one inbox" recommendation (draft §3.5, R3).
- **A mod server with network already taints its reader** (`#mcp-outside` answers `yes`, §3.4.2). The inbound half of "messages are outside text" is existing behaviour.
- **"Kernel-held tokens" is not what exists.** Today a mod server's secrets are per-user overrides the kernel passes as env (§3.8.2); the server sees them. A proxy that injects a token the mod never sees cannot work through a CONNECT tunnel `[A1]`. Aegis question.

## 2. Repo placement and reasoning

| Package | Recommendation | Why |
|---|---|---|
| W0, W2, W3, W5-W8 | Inside `packages/gnomon` | Kernel state and enforcement. `G-KRN-02` import fence and zero-deps rule (`G-SEC-01`) apply. |
| W1 | Inside `packages/gnomon-contracts` | See "the wire contract" below. |
| W4 | New package `packages/gnomon-relay` in a-paradigm | See below. Matches §18. |
| W9 pattern | `packages/gnomon` modhost, `gnomon-mod-sdk` | It is ABI. |
| W9 mods | One repo per mod, outside a-paradigm | §12.1: "a cloned repo is the sharing unit". Their SDK dependencies (Slack, Discord clients) must never enter the root lock, which `scripts/audit-shipped.mjs --root` holds at zero. First-party mods' hashes are pinned in the kernel (`npm run repin:first-party`), so a bridge mod in-repo would tie kernel releases to a chat vendor's API. |
| W10 | `a-neurons` | Neurons owns the model. Its release cadence and stack (pnpm, 0.1.x, private) differ from the monorepo's. |
| W11 | `packages/gnomon-mods/neurons` | Gnomon is transport, identity and view. |
| W12 | `packages/gnomon-gui` | Governed by the Gnomon Atelier system. |
| W13 | New separate repo | It is the only piece with accounts, a database, abuse handling and a bill. `a-paradigm-sentinel-cloud` is the precedent: a pnpm workspace of `db`, `server`, `web` with express, ws, bullmq, ioredis and drizzle. Those dependencies inside a-paradigm would put every one of their advisories in front of a Paradigm release. |

**Why the relay stays in the monorepo.**
- **Contract coupling.** `gnomon-contracts` is `"private": true` and reaches the kernel as a tsup-bundled devDependency (`packages/gnomon/package.json`). A server in another repo cannot consume it without publishing it and then chasing versions. In-repo, kernel and relay build from one commit.
- **Zero-vulnerability and audit-shipped gates.** A zero-dependency relay adds nothing to the root lock's runtime tree, so the gates hold for free. This only works if the relay stays zero-deps, which §18 already requires.
- **Self-hosters never clone the monorepo.** That need is met by distribution, not by repo: an npm bin, a Docker image and a single binary (§3).
- **Licence.** The root, kernel and contracts are MIT. The relay should be MIT too, so a team can run and audit it.
- **CI cost, the one real downside.** `.github/workflows/gnomon.yml` triggers on `packages/gnomon*/**`, so a relay-only change would start the cross-OS matrix, including up to four scarce macOS jobs. The relay needs Linux tests only. Add a path filter (like the existing `browser` and `native` filters) so relay-only changes run a Linux job.
- **Release cadence, the one real constraint.** A team server must serve kernels of mixed versions. The relay must have its own semver and must not join the Gnomon version lockstep (`scripts/sync-gnomon-versions.mjs`) `[A2]`. It can, because it never parses a kernel-to-kernel frame.

**Where the wire contract lives, so kernel and server cannot drift.** There are two contracts, both in `packages/gnomon-contracts`:
1. **Kernel to kernel** (`gnomon-link:v1`, the envelope types, `linkApiId`). The relay never sees it in clear. Kernels of different versions negotiate through the `caps` frame (§3.9).
2. **Kernel to relay** (admission, member rows, queue rules). Small and slow-moving. I propose its own id (`relayApiId`) so a relay release is tied to that id alone. New id: founder sign-off.

Conformance fixtures (the Noise vectors of `G-LNK-13`, frame fixtures) ship in gnomon-contracts next to the existing `conformance.ts`, and CI runs them against both the kernel and the relay. Publish `@a-company/gnomon-contracts` to npm when the first out-of-repo consumer appears (the directory, or a-neurons signing). §18 already expects that.

## 3. Server shape

What follows from the constraints:

| Aspect | Shape | Status |
|---|---|---|
| Runtime | Node 24, `node:` built-ins only, zero dependencies | Follows from §18 and the audit gates |
| What it does | Admits a connection after a Noise `IK` handshake from a member key; forwards opaque frames; keeps a size-capped ciphertext queue for sleeping machines (1 GiB, 7 days in §3.9; §22 OPEN 16 calls those numbers guesses) | Specified |
| Storage | A members file and a directory of ciphertext blobs. No database. | Follows from "courier only" |
| Membership | The owner's key is pinned at setup; members are added by signed rows a member kernel submits (§3.9). Invite links carry the relay address, its static key and a single-use ticket. | Specified; delegation to admins is open |
| Distribution | (a) npm bin (`npx @a-company/gnomon-relay`); (b) a small official Docker image; (c) a single binary. The kernel is already built as a Node SEA (`packages/gnomon/scripts/build-sea.mjs`), so (c) reuses a known path for Linux x64 and arm64 `[A3]`. | Recommend all three; order a, b, c |
| Listener | §3.9 says plain TCP on a LAN address. Internet reach likely needs TLS on 443 or WebSocket to pass firewalls. | OPEN; Aegis (§A.5 requires re-review before internet reach) |
| Several servers per kernel | `grant.peer` already carries a `relay` field per peer (§15.4), so one kernel can hold peers on different relays `[A4]` | Looks free; verify |
| Groups | The spec is pairwise. Presence and team memory fan out to N members. Pairwise fan-out or a group protocol (MLS) is open. | OPEN; decide at W7, not before |

**What the server must never be able to do.**
- Read a payload, or hold any key that could.
- Parse a plaintext frame, or produce one. Only kernels speak `gnomon-link:v1`.
- Be a `gnomon-rpc:v1` client of any kernel, call a verb, or cause a turn, a card, a spend or a presence prompt (`G-LNK-04`, `G-LNK-07`).
- Hold tokens, run mods, or mark, taint or review anything. The receiving kernel does all of that.
- Vouch for identity. Keys are pinned from the invite, never from what the server says.

It does see metadata: key hashes, who talks to whom, when, sizes and IP addresses (§3.9 "honest scope"). Say so in the product.

**The optional central directory.** A lookup from a handle to a relay address, plus a hosted relay instance for people with no server (the same relay binary). It is a hint, never an authority. It is the zero-setup "friends" answer and the only hosted cost. The spec's name for this was the nevr.land relay (five mentions remain in `docs/specs/gnomon.md`). nevr.land was dropped in 8.0.2, so those lines are stale and the directory needs a new home and name.

## 4. Phasing

| Phase | Contents | Server? | What the founder dogfoods |
|---|---|---|---|
| 0 | W0 phase 1: roster, footprint, leases, worktree preselect | None | Two of his own sessions in one repo stop colliding |
| 1 | W0 phase 2 (posts) + one kernel-served inbox + the handoff unit between sessions on one kernel (W5 local half) + W1 shapes frozen as drafts | None | Handing a checkpoint or diff from one session to another, with a receipt |
| 2 | W1, W2, W3, W4, W5 for `self` only | Relay on his own always-on machine or a second Mac | Briefs and drops between his own machines `[A5]` |
| 3 | W14, W6, invite links, internet reach | Relay on a small VPS | The first other person: a drop and a handoff with a friend or teammate |
| 4 | W7, W8 | Same | Seeing a teammate's agents in a shared repo; reviewing their work |
| 5 | W13; W11 over the link | Directory and community relay | Zero-setup friends; neuron updates arriving as diffs |

Independent tracks, startable any time after phase 0, no server needed:
- **Track N (neurons):** W10, then W11 over plain git remotes. The neurons mod already has a git sign-in grant and a proxy that admits only its vault's remote (§3.8.2).
- **Track M (messaging):** the W9 pattern, then one reference mod. Solo dogfood: his own Slack or Discord into his own kernel.

**How my same-kernel draft fits.** Its phase 1 is phase 0 here. Its phase 2 is phase 1 here. Its phase 3 splits: guests stay with the room arc; "convergence with §3.9" becomes phases 2 and 4 here. The draft's rule that `room.post` reuses `cowork.msg:v1` field names (draft §3.5) is what lets phase 1 de-risk the cross-kernel shapes.

**Buildable with no server at all:** phases 0 and 1, track N on git, track M, and all of W1.

## 5. What changes in the spec

### 5.1 Where the ideation contradicts the spec as written (decide these first)

| # | Spec today | Ideation | Needs |
|---|---|---|---|
| D1 | Pairing needs root presence on both sides and a 6-word comparison; grants last 30 days and renew with root presence; every brief takes a fresh-presence card out and one in (§3.9) | Keys invisible, join by invite link, standing grants | Founder + Aegis. Biggest friction item (§7 R3). |
| D2 | "`status`, session lists, card stacks and presence are never shared" (§3.9 egress) | Presence across people | Founder + Aegis |
| D3 | "`approve` in every form and every decision" never crosses (§3.9) | Shared adjudication | Compatible only if a verdict is data, never a decision. Aegis. |
| D4 | Relationships are `self` and `teammate` | A lighter friend tier | New `grant.peer` value, egress row and taint value. Aegis. |
| D5 | LAN only; internet reach waits for an overlay or the nevr.land relay | Any team runs a server; optional directory | Founder. §A.5 re-review. |
| D6 | The kernel key is ephemeral, new at every start (§3.1, TD-2026-10-29-746). §3.9's binding pins `peerKernelKeyId`, and §15.2 still describes a stored kernel key. | "The same keypair signs handoffs, verdicts and mods" | As written these conflict: a pinned peer kernel key would change at every restart. The long-lived keys are the hardware P-256 root and the helper's `kernel-cert` key, not one Ed25519 device key. Aegis must re-specify the binding and say which key is the person's identity. |

### 5.2 Sections

- **Amend:** §3.9 (large), §3.1 and §15.2 (link key, D6), §15.4 (`grant.peer`), §15.1 and §A.5 (threats, internet reach), §15.5 (`link` profile), §15.6 (trust tiers), §9.1 and §9.3 (kinds, redaction rows), §12.1-12.3 (messaging-mod pattern), §8.10 (provenance of subscribed knowledge), §18 (packages; relay semver), §19.2 (M2.8 and M2.9 rescoped), §21 (several "8.1 for teams" items are pulled forward), §22 OPEN 16, 17, 18 and the nevr.land lines.
- **Add:** §3.10 `#repo-room` (from my draft); a contracts entry for the link shapes in §4.

### 5.3 Contract ids (each move needs founder sign-off)

| Id | Moves? |
|---|---|
| `clientApiId` | Yes, once per phase (rooms, posts, link status and requests) |
| `linkApiId` | First freeze, in phase 2 |
| `relayApiId` | New, proposed (§2) |
| `modAbiId` | Likely, for the W9 inbox pattern `[A6]` |
| `abiId` (12 verbs), `kitId` | No. A peer has no verb. |
| Session profile version | No change expected; `~/.gnomon/link/**` denies are already listed (§15.5) `[A7]` |
| `gnomon-contracts` semver | Bumps with any of the above |

### 5.4 Its own spec document?

Yes. `docs/specs/gnomon.md` is already near 2,900 lines. I recommend `docs/specs/gnomon-link.md` for linking, the relay and sharing, with §3.9 kept as the kernel-side summary. The CI filter `docs/specs/gnomon*.md` already covers the name. Check how the spec compiler (§7.1) treats a second file `[A8]`. Shared neurons gets its spec in a-neurons.

## 6. Review needs

**Aegis (security).**
1. D1: can receiving be presence-free because an item lands inert and marked, with the 8.2.4 intake, taint and net guard (§3.4.2-3.4.7) as the control at read time? §3.9 predates that machinery.
2. D6: the identity key, its storage, and the handshake binding with an ephemeral kernel key.
3. D4: what a friend tier may send and receive, and its taint value.
4. Relay threat model on the open internet: listener, flooding, metadata, queue theft (store-and-forward has no forward secrecy, §A.5 e).
5. Durable-memory injection through shared neurons: a subscribed neuron is read by every later session. Does it need a mark-until-reviewed rule like `#file-marks`, and per-neuron provenance rather than the per-server `#mcp-outside` mark?
6. Messaging mods: token custody `[A1]`, an always-on listener in the `mod` profile, standing outbound grants to declared destinations.
7. D2 and D3: what presence may reveal; a verdict as data.
8. Whether one key may sign handoffs, verdicts and mods, or each needs its own signature domain.
9. The 14 questions already in my draft §7.

**Loid (agent behaviour; mandatory).**
1. How an agent treats a received handoff, drop, verdict or chat message: data to report to the human, never a command.
2. When to read the inbox and how to cite a received item.
3. Notebook and habit entries for sending: what an agent may draft and what only a human sends.
4. How agents treat a subscribed neuron against the user's own, and a detached one.
5. Calibration signals: did an agent act on a received item without the human?
6. The nine questions in my draft §9.

**Luna and Mika (UI; `.atelier/systems/gnomon/`).**
1. Where people, servers and invites live in the console.
2. The inbox and the review of a received item, reusing the file-review surface.
3. How provenance and trust tier are drawn without pill badges.
4. Presence of other people's agents beside the user's own sessions.
5. Wording for D1 so a join reads as one step.
6. The 11 questions in my draft §8. Every GUI file runs `atelier system which` and `atelier check`, with an atelier-mika review. New patterns go to the system first.

## 7. Risks and open questions, with recommendations

**R1. Mac-only (Apple silicon, §18).** A platform needs other people's machines. Recommend: keep the kernel Mac-first, but make the relay Linux-first from day one, and accept that phase 3 friends must own an Apple-silicon Mac. Do not start Windows for this arc.

**R2. Hosted cost and the parked PM product.** The directory and community relay are the only running cost, and they overlap the parked PM idea (utility pricing, no per-seat or per-project fees). Recommend: self-host only through phase 4; treat the hosted relay as the first utility-priced service if the PM idea is revived; decide at phase 5, not now.

**R3. Approval friction (top priority; presence is a typed password for the founder).** As specified, one handoff costs a fresh-presence card on each side, co-work costs one per session and peer, and pairing renews every 30 days with root presence. That is worse than plain Claude Code. Recommend: make "arrives as data, inert until read" carry the safety, so receiving costs no presence, reading is the existing cached-class outside-text choice, and sending to `self` runs under a standing grant. Keep fresh presence for pairing and for declassifying to another person. This is D1 and needs Aegis.

**R4. iMessage has no official API.** A bridge would read the Messages database and send by AppleScript; both are things Gnomon's sandbox profiles deny on purpose (§15.5). Recommend: no first-party iMessage mod, and do not widen a profile for it. Slack or Discord is the reference mod.

**R5. A second human triggers existing revisit clauses.** §A.1, §A.5 and §22 OPEN 7 (Anthropic's terms for distributing the harness) and OPEN 18 (signing and updating a teammate's build) all gate the first other person. Recommend: open W14 in parallel with phase 2 so it does not block phase 3.

**R6. Scope.** This pulls much of §21 "8.1 for teams" forward. Recommend: commit only to phases 0-2 now; re-scope after the `self` link has been used for a few weeks. The spec's own kill test applies (`T-LNK-01`: if accepted briefs stay near zero for a month, the handoff thesis is false).

**R7. Relay version skew.** Recommend the separate `relayApiId` and own semver (§2).

**R8. Groups.** Recommend pairwise fan-out until W7 shows it does not hold; no MLS before then.

**R9. `.paradigm/` id collisions across kernels** (§22 OPEN 17, T-2026-10-14-001(d)). Still open and it blocks same-repo team work in phase 4. Recommend scheduling it before phase 4.

**R10. Two inboxes.** Recommend one kernel-served inbox for room posts, peer messages and mod-ingested chat (draft R3).

**R11. Neurons sharing without Gnomon.** Track N on git works for people who do not run Gnomon at all. Recommend that as a feature, not a problem: it keeps the model in a-neurons honest.

**Questions for the founder.**
1. Do you accept the repo layout in §0?
2. Do you accept phases 0-2 as the commitment, with tracks N and M optional?
3. D1-D6: which way do you lean before Aegis rules? D1 and D2 change the product most.
4. Do you have a second Mac or an always-on machine for phase 2 `[A5]`?
5. Is the relay MIT, and is the directory's licence a later question?

## 8. Records to make once decided

A `paradigm_decision` for the repo layout, the first three phases and each of D1-D6; lore when the arc opens; a note in the co-working draft pointing here; review files under `.paradigm/research/` saved by the caller.

## 9. Assumptions

- **[A1]** A kernel proxy cannot inject a credential into a mod's HTTPS traffic, because the egress proxy is CONNECT-only (`kernel/modhost/egress-proxy.ts`); so "kernel-held tokens" needs a different mechanism. Inferred, not tested.
- **[A2]** `scripts/sync-gnomon-versions.mjs` locks the Gnomon packages to one version and a new `gnomon-*` package would join it by default. I did not read the script.
- **[A3]** The SEA build path works for Linux targets. Only the darwin kernel SEA is evidenced.
- **[A4]** The per-peer `relay` field is enough for one kernel on several servers. §3.9 also says the kernel dials "a relay address in root-signed config", which may imply one.
- **[A5]** The founder has, or will set up, a second machine for the `self` link.
- **[A6]** A mod-fed inbox changes the mod ABI surface and so moves `modAbiId`.
- **[A7]** The built session profile already denies `~/.gnomon/link/**` as §15.5 says. Not checked in the SBPL generator.
- **[A8]** The contracts compiler reads only `docs/specs/gnomon.md`; a second spec file needs its own compile rule or a `compile: skip` stance.
- **[A9]** The same-kernel brief (`session.open{brief}`, §3.9 "on one kernel") is not built. I did not search for it.
- **[A10]** `a-paradigm-sentinel-cloud` shares no contract package with a-paradigm. I read only its README and `packages/server/package.json`.
- **[A11]** a-neurons has no sharing, subscription or signing concept. Based on its README and a keyword search of `src/`, where the hits were about the vault's own git upstream.

## Files read

- `/Users/ascend/Documents/GitHub/a-paradigm/.paradigm/research/gnomon-coworking/arky-draft.md`
- `/Users/ascend/Documents/GitHub/a-paradigm/docs/specs/gnomon.md` (§3.1, §3.4.2-3.4.8, §3.8-3.9, §4.3, §12.1-12.5, §15.2-15.7, §18, §21, §22, §A)
- `/Users/ascend/Documents/GitHub/a-paradigm/packages/gnomon/package.json`
- `/Users/ascend/Documents/GitHub/a-paradigm/packages/gnomon-contracts/src/principal.ts`
- `/Users/ascend/Documents/GitHub/a-paradigm/packages/gnomon-mods/neurons/gnomon-manifest.json` and `README.md`
- `/Users/ascend/Documents/GitHub/a-paradigm/packages/gnomon-mods/constellation/gnomon-manifest.json`
- `/Users/ascend/Documents/GitHub/a-paradigm/package.json`
- `/Users/ascend/Documents/GitHub/a-paradigm/.github/workflows/gnomon.yml` and `paradigm-ci.yml`
- `/Users/ascend/Documents/GitHub/a-paradigm/scripts/publish-gnomon.mjs` and `audit-shipped.mjs`
- `/Users/ascend/Documents/GitHub/a-neurons/README.md`, `package.json`, `src/core/git-sync.ts`
- `/Users/ascend/Documents/GitHub/a-paradigm-sentinel-cloud/README.md`, `packages/server/package.json`

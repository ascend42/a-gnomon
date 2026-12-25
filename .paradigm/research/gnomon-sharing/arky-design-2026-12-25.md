(Proposed; read with the amendments at the end, which win where they differ. Waits for the founder.)

**Status, 2026-12-25: leaves are not built.** They did not pass the comparison (`leaf-test/results.md`). The app key (section 2, amendments 5 and 6) goes ahead without them; the leaf parts below stay as a record.

# Leaves and the app key: one design

**Recommendation:** build both on one contract move, but first run Loid's comparison by hand. If leaves show no gain, sign only the app half. Normal use of leaves asks nothing. Pairing the app costs one password, once.

[code] and [spec] mean I read it there. [inferred] is my judgement. I ran nothing. Speed figures are targets, not measurements. K/ = `/Users/ascend/Documents/GitHub/a-gnomon/packages/gnomon/src/kernel/`, C/ = `/Users/ascend/Documents/GitHub/a-gnomon/packages/gnomon-contracts/src/`.

## Rulings

1. **References: Loid is right, with the founder's intent kept.** A forced second reference gets padded, which makes a wrong claim look stronger. Wording: "Every leaf gives its reason and all the references the sender really has. Several is the aim. One shows as 'one reference', none as 'no reference', and a leaf with none is never kept automatically."
2. **Lifetime: both hold.** Every leaf is still throwaway, but it ends when its own condition is met, or after 14 days, not when its session closes. A status ends with its session. Ending at session close would delete most leaves before a reader exists.
3. **A session that has read the web: pass the pointers, withhold the prose.**
   - Others see the kind, the basis word, commit ids, exit codes, and file and line references. A path shows only if it was already in the repo at the sender's starting commit (`headAt`, K/supervisor/supervisor.ts:1752 [code]). They can then read the source themselves.
   - Prompts: 0 for pointers, and 0 if the reader is already marked.
   - A clean reader opening the prose gets the existing outside-text card, asked at most once per session (supervisor.ts:3057-3065 [code]).
   - The mark is set when the leaf is sent, so findings sent before web reading stay clean.
   - This is looser than today's room, which hashes a marked session's lease paths (K/room/verbs.ts:249-252). **Aegis must confirm it.**
4. **Limits.**
   - 280 characters fits: every statement and reason in Loid's examples is under about 100. But today's fence cuts at 256 (K/room/fence.ts:34), so leaves need their own block.
   - 64 live per repo is too few once leaves last 14 days (about 4.6 a day). Use 256 per repo, 32 per session, and at most 64 marked. Refuse at the cap; never evict.
   - Keep Aegis's 4 KiB body, 12 references and 20 an hour.

## 1. Leaves

| Filled by | Fields |
|---|---|
| Kernel | `id, from, repo, branch, commit, at, marked`, and each reference's `state` |
| Sender, required | `kind` (finding, decision, question, status), `statement`, `reason`, `refs` (may be empty) |
| Sender, by kind | `basis {how: checked/read/inferred, note ≤200}` for findings and decisions; `by ≤80` for decisions |
| Sender, optional | `body`, `until`, `replaces`, `disputes`, `answers`, `to` (another repo) |

- **References:** `file {path, lines, commit}`, `commit`, `run` (a kernel-recorded check or command), `leaf`, `record` (such as a decision id), `url`, `measurement`. Each has `shows ≤120` and a repo.
- **Reference states:** `found`, `not-found`, `not-in-commit` ("may not last"), `not-checked`. Never "verified".
- **`until`:** session end, a date, a file changes, a file is committed, answered, or a note. A note is only displayed, so the 14 days apply.
- **Store:** `~/.gnomon/leaves/<repo>/<id>.json`, closed to sessions. The log gets ids, sizes, the mark and a salted digest, never text.
- **Tools:**
  - `gnomon_leaf` sends.
  - `gnomon_leaves` lists up to eight, or opens one. It can also return a reference's lines from git.
  - `gnomon_room_status` stays as the one-sentence short form.
- **Learning of a leaf:**
  - `gnomon_room` and `gnomon_lease` answers add matching ids.
  - A kernel-written count joins the human's next turn: at a session's first turn, then once per new match (guidance block, supervisor.ts:4478). It holds no sender text and never starts a turn.
- **Reading order:** kernel facts, basis and reference states, reason, statement, then any dispute.
- **Cleanup:** when the room empties, and daily. An ended leaf is kept if it is clean, has a found reference, is not replaced, and is a decision or was cited by another session. If a kept leaf is disputed, both are kept. Other text is deleted. The panel says "3 kept, 9 ended".
- **Keeping outside Gnomon:** opt in per repo, one file per leaf in `.gnomon/leaves/`. Paradigm can import that folder; the kernel never needs to know Paradigm.
- **Between repos:** the person links a-gnomon to the app once, one click per direction. Until then the leaf waits in the panel without a card. Two repos may belong to different clients, so I would not make this silent.
- **One format everywhere:** `gnomon-leaf:v1` replaces the planned `peer-envelope:v1`.
  - A brief becomes a leaf plus attachments, without `instructions`.
  - Co-work sends leaves, without the `request` kind.
  - A leaf from another machine always marks its reader.

## 2. App key and view

- **Principal:** kind `app`, on its own socket, which opens only while an app is paired or pairing. Every existing verb refuses it.
- **Protocol `gnomon-app:v1`:** `hello`, `auth`, `pair`, `view`, `show`, with its own id.
- **View row:** `{alias, project: {alias, label?}, title?, agent, branch?, state, changedAt}`. States are working, waiting, idle and ended. "Names off" drops label, title and branch. Hidden sessions are absent. Aliases are per app and survive re-pairing, so layouts hold.
- **`show {alias}`:** opens a small Gnomon window with no keyboard focus and no card selected. Input is ignored until a fresh press. It is rate-limited and refused during a password prompt.
- **Pairing:** starts in Gnomon ("Connect an app", open for two minutes), so no app can cause a prompt unasked. The card shows the verified team and app identifier. One password.
- **Grant:** `grant.app {appId, publicKey, binding, transport, scopes, names, until}`.
- **Each connection:** key signature plus code signature.
- **Development builds of the app:** the helper's current kernel rule requires Developer ID (`/Users/ascend/Documents/GitHub/a-gnomon/packages/gnomon-helper/darwin/Sources/gnomon-helper/Caller.swift:23`). The app rule should also accept a team-signed development build, labelled as one. Ad-hoc builds use recorded fixtures instead.
- **Revoke:** `request.app.revoke`, no prompt. The row is permanent and connections drop at once.
- **Reserved for the phone, refused until built:** `hardware-key`, `bridge`, expiry, `^bridge-paired`.

## 3. The one contract move (`8.4:sharing`)

| Where | Change |
|---|---|
| Principal kinds | `app` |
| Taint causes; intake sources | `leaf`; `leaf` |
| Ids and refs | `leaf:<ULID>`, `app:<ULID>` |
| Leaf rows | `leaf.sent, leaf.opened, leaf.ended, leaf.kept, leaf.linked, leaf.unlinked, leaf.store` |
| App rows | `grant.app, app.revoked, app.shown` |
| Human requests | `request.leaf.keep, .discard, .link, .unlink, .store`; `request.app.pair, .revoke` |
| Card | `app-pair` |
| Status, human only | `status.leaves`, `status.apps` |
| Hello features | `leaves`, `apps` |
| Room | add both leaf tools; retire the unserved `room.post`, `room.read`, `request.room.post` and their two tool names (C/room.ts:33-34) |

`gnomon-app:v1` freezes in the same release. For the app, publish only a small `@a-company/gnomon-app` package (types, checks, fixtures), not all of the contracts.

## 4. Speed

| Operation | Limit |
|---|---|
| Send a leaf | 100 ms typical; reference checks stop at 2 s and show `not-checked` |
| List or open | 10 ms, from memory or one file |
| Count on a turn | 1 ms, memory only |
| Cleanup | in slices, never while a permission request waits |
| App view | changes batched every 250 ms |
| App connect | 300 ms |

**Permission path:** no new wait, file read or card. The only edit is two more names in the kernel-tool lookup (supervisor.ts:3836). Two tests prove it: the permission code never calls leaf or app code, and its timing is unchanged with 256 leaves live.

## 5. Build order

| Step | Work and files | Unblocks |
|---|---|---|
| 0a | Refuse peer text to Claude sessions, as local ones do (supervisor.ts:4416, 4427) | Safe now, no contract move |
| 0b | The hand comparison | The signature |
| 1 | Contracts: new `C/leaf.ts`, `C/app.ts`; edit `event, principal, rpc, card, ids, room, client-api, index`; new `packages/gnomon-app` | Everything; the app can use fixtures |
| 2a | Leaves: new `K/leaves/{store,index,refs,fence,verbs,cleanup}.ts` | Leaves in one repo |
| 2b | App: new `K/identity/app-grant.ts`, `K/apps/{socket,view}.ts`; helper operation `app.verify` | the app's live view |
| 3 | Wiring, one owner: `supervisor.ts, host-guidance.ts, K/local/tool-broker.ts, K/room/verbs.ts, K/socket/dispatch.ts, K/lifecycle/daemon.ts` | Both usable |
| 4a | Leaves panel, repo links, file store (GUI) | a-gnomon to the app |
| 4b | Pairing screen and "show" window (GUI, wrapper) | "Show this session" |
| 5 | Briefs and co-work use leaves, when `#peer-link` is built | Other machines |

2a and 2b run in parallel, as do 4a and 4b. Nothing is thrown away. **The founder feels step 3 first:** a fresh session already knows what earlier ones found.

**Gates:** `^leaf-reader` (own or linked repo; marked prose taints), `^leaf-link` (human only), `^app-paired`, `^app-scope`.

**Risks:**
- Confident, cited, wrong leaves.
- Outside text the kernel missed.
- Agents writing too few or too many.
- `#supervisor`, `#socket` and `#identity` each reach 174 to 195 symbols (ripple).

## 6. Tests

**Yes, run the comparison before the store and before the signature.** Ten tasks, fresh sessions, three arms:
- nothing extra;
- lore, git and tasks as today;
- the same as the second, plus leaves as text files.

The second arm answers "lore already does this". Sessions must write the leaves at the time, not us afterwards. Run three tasks without Paradigm and plant two wrong leaves. Proceed if median tokens to the first correct action fall by 20% against the second arm, with no extra wrong actions. Ten tasks give a signal, not proof.

Then test:
- marked prose never reaches a clean session without the card, including after a restart or an edited file;
- a leaf that reads like a command changes no permission;
- an unlinked repo sees nothing;
- a wrong signature, a revoked key and every old verb are refused;
- stray keys do nothing after "show".

## 7. Options for leaves

| Option | Prompts | Result |
|---|---|---|
| **A. Local store, automatic keeping (my pick)** | 0 per leaf; 1 click per repo link; at most 1 card per clean session that opens marked prose; 1 to keep a marked leaf | Reaches later sessions and other repos |
| B. Live room only | 0 | Smallest; helps only when sessions overlap, about 2% of active windows |
| C. Straight to repo files or lore | 1 per repo; same marked card | No private store, but clutters repos and makes throwaway leaves permanent |

The outside-text card can need a password when no unlock is cached (`cached`, K/broker/classes.ts:73).

## 8. Spec and decision changes

In `/Users/ascend/Documents/GitHub/a-gnomon/docs/specs/gnomon.md`:
- **New §3.11 `#leaf`** and **§3.12 `#app-link`**, with falsifiers `G-LEAF-*` and `G-APP-*`.
- **:1093, :1099-1102:** `instructions` becomes a leaf; the human types the new session's task.
- **:1105:** remove "no taint"; a drafted brief carries its drafter's mark.
- **:1109-1111:** co-work carries leaves; drop `request`; rename the envelope.
- **:1153-1155, :1208, :1262:** the room carries leaves, and opening marked prose taints.
- **:1281:** replace the Phase 2 reservations.
- **§3.1, §4.9, §5, §9.3:** the app principal, socket, access column and redaction row.
- **§12.8:** the contracts package is private, not published.

**To record**
- Decisions: the leaf format and lifetime (extends TD-2026-12-23-954); pointers pass while prose is withheld (after Aegis); the app principal and its separate protocol.
- Components `#leaf`, `#app-link`; flows `$leaf-life`, `$app-pairing`; the four gates in `portal.yaml`.
- Close T-2026-12-23-024 and -025 once chosen. Step 0a covers the refusal half of -022.

## 9. Questions for the founder

1. Is one honest reference acceptable, shown as "one reference"? **Default: yes.**
2. May leaves outlive their session, up to 14 days, with cleanup keeping the useful ones without asking? **Default: yes.**
3. Is one click per linked repo pair right, rather than sharing across all your repos silently? **Default: one click.**

```
RECEIPT --
item c1 done section 1 and rulings 1-4; read K/room/verbs.ts:249-252, K/room/fence.ts:34, supervisor.ts:3057-3065,4478
item c2 done section 2; read K/socket/auth.ts, K/identity/read-token.ts, Caller.swift:23
item c3 done section 3, one move listed by field; exact payload checks are left to step 1
item c4 done section 4; limits are targets and nothing was measured
item c5 done section 5; ripple run on #repo-room #peer-link #supervisor #identity #socket #contract-repo-room #contract-principal #host-guidance
item c6 done section 6; comparison goes before the store and the signature
item c7 done section 7, three options with prompt counts
item c8 done section 8, by spec line
item c9 done section 9, three questions with defaults
flag other #leaf Aegis must confirm ruling 3 (pointers from marked sessions) and the repo link rule before the contract is signed
flag tool-missing paradigm_search fails with "l.toLowerCase is not a function"; used Grep and paradigm_ripple instead
flag ledger-missing #peer-link not a declared symbol, so ripple reports impact unknown
flag ledger-wrong docs/specs/gnomon.md section 12.8 calls the contracts package published; its package.json is private
END
```

# Amendments after Aegis's check (2026-12-25)

1. **Pointers from a marked session.** Show only the kind, exit codes, and references already in the repo at the conversation's first starting commit, carried across resumes. Commits must be that commit or its ancestors, never one the marked session made. File content must be unchanged since then and carry no live mark. Withhold everything else: basis word, `shows`, `by`, `replaces`, `disputes`, notes. When `gnomon_leaves` returns a reference's lines, it runs the same mark check as Read (supervisor.ts:2804-2807 does not cover the new tool).
2. **Mark at sending.** Before stamping, the kernel finishes all earlier output from that session; if an outside-text tool is still running, the leaf is marked. A sent leaf never changes; an edit is a new leaf.
3. **Repo links.** The link screen shows both real folders. Only clean leaves cross, with references as text; reference lines, marked leaves and marked pointers never cross. Links do not chain. A crossed leaf is never written into the receiving repo's files automatically.
4. **Automatic keeping.** `by` is shown as "the sender says"; citations from marked sessions do not count. Kept leaves need a limit too (to set in step 1).
5. **Development builds of the app** (replaces section 2's rule). Release Gnomon accepts only Developer ID builds with hardened runtime and no debug entitlement. Development builds pair only with a development Gnomon; until then the app uses recorded fixtures.
6. **App socket.** One pairing at a time; both signatures pass before any data; unauthenticated connections time out.
7. **Prompts.** Opening a marked leaf's prose in a clean session: one card, and up to one password when no unlock is cached.
8. **Defaults, not fixed values (founder, 2026-12-25).** Lifetimes, limits, keeping rules, link behaviour and notices are settings with defaults, global and per repo, built in the same step as the feature. A sent leaf is still corrected by a new leaf.

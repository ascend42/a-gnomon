# Aegis: review of the app-key design (2026-12-25)

**[Aegis (security)] App key: sign after listed changes**

Four high findings block the signature as written. All have small fixes, and none needs a redesign. I read code and ran nothing. "Inferred" marks what no probe or line shows.

K/ = packages/gnomon/src/kernel/, D/ = packages/gnomon/src/platform/darwin/, G/ = packages/gnomon-gui/src/, all under /Users/ascend/Documents/GitHub/a-gnomon. "Design L…" is the design file.

## Your two P1 questions

**Can the real app be the last socket user at A and B while the attacker supplies the bytes? Probably yes (inferred, not probed).**
- Your 18 attempts all swapped the process. A and B differ then, so they are caught.
- The open case has no swap:
  1. The attacker connects and keeps a copy of the descriptor.
  2. It starts the genuine app with that socket as stdin or stdout, and leaves it running.
  3. The attacker writes each message, and the app then touches the socket (reads stdin or prints a log line).
  4. A and B both see the same genuine pid and pid version.
- **Probe P1b before signing:** a parent keeps the descriptor and writes. A long-lived genuine child only reads stdin, then in a second run only prints. Run A and B after each parent write.
- **This alone does not pass `auth`,** which also needs the app's keychain key. It does break `pair`, where the attacker brings its own key (B1).
- **It also combines with a relay (M1).** The real app signs through an attacker's socket at the expected path, while the attacker borrows the app's identity on Gnomon's side.
- **Plugins and web helpers:**
  - A separate helper with its own identifier is refused.
  - A plugin inside the main process is the app, and Gnomon cannot tell them apart.
  - The same goes for a signed app that can be told to run other code, such as Electron's run-as-node or inspect switches. Strict validity does not catch that.

**Must B cover later `view` and `show` messages? No.**
- Another check is beaten by the same trick, and it cannot recall data already sent.
- Tie the data to the key instead (M1).
- Two rules to add now:
  - Between A and B, accept exactly one `auth` or `pair` frame. Any other byte closes the connection.
  - Nothing is sent until B passes.

## Blocking

**B1. High: another program can get its own key approved as a-space** (design L158-164, L451).
- **Attack:** during the pairing window, a program running as the person uses the trick above and sends `pair` with its own key. The card truthfully says "a-space, team X", and the person was expecting that card, so they accept. The real app only gets `busy`.
- **Fix:** a six-digit code shown in both a-space and the card. Section 9 point 7 is therefore no: team and identifier are not enough.
- The code must not be guessable by trying many keys:
  - `hello` carries only a hash of `clientNonce`, and `pair` or `auth` reveals it.
  - The server signature covers that hash.
  - The code comes from both nonces, the app key and the server key.
- The card says "Accept only if a-space shows this code". No extra password or press.

**B2. High: show can swap the session under the pointer** (design L201, L306).
- **Attack:** the small window is active on session A. As the person clicks, the app calls `show B`, and the click lands on Allow for B. With Touch ID off, permission allow, always and plan approval are one click there (K/broker/classes.ts:104-107).
- **Fix:**
  - Never swap a window that is active or holds a draft. Return a new refusal, `in-use`. The same applies when show targets the main window.
  - After every swap, ignore input until a new press. Swallow that press, then wait 500 ms, and refuse the second press of a double click.
  - The GUI already does this elsewhere (G/core/room-panel.ts:25, G/ui/board-turn.ts:288).

**B3. High: a disconnected app can come back by replay.**
- **Attack:** a root-signed grant stays valid forever. If the kernel follows its existing pattern, a second copy of the old grant row after `app.revoked` revives it. `StandingGrantBook.apply` deletes the revoked entry and inserts a fresh one (K/broker/standing-grant.ts:117-121). The attacker must be able to write an accepted log row. A sandboxed session cannot; a same-user program can on an unsealed home.
- **Fix:**
  - Revoked is final for that `appId`, whatever the row order.
  - Only the first grant row for an `appId` counts, and `cardId` is single use.
  - Test grant, revoke, same grant again, restart.
  - If the revoke row cannot be written (L221), keep retrying and keep showing it.

**B4. High: a hidden repo can silently reappear** (design L72, L221).
- **Failure, no attacker needed:** the person hides a client repo while Gnomon runs without a certificate. At the next certified start that row is ignored. K/log/narrowing.ts:4-8 describes this exact problem. The design covers `app.revoked` but not `app.settings`.
- **Fix:**
  - The settings book decides per value, as the strictness book does.
  - A row from a kernel key applies whole. A row from any other key in the chain applies only the values that narrow.
  - An unreadable or unknown value counts as off.

## 1. Section 9

| Point | Answer |
|---|---|
| 1 | Swap is settled by your probe. The borrowed descriptor is open (P1b). |
| 2 | Settled by your probe. Still to measure: the signature check on a real bundle, and the shipped Node. |
| 3 | Yes, by design. The deny is right; see below. |
| 4 | Settled for a bare app only. Step 4b must test the real wrapper. |
| 5 | Settled: signatures reach the effect as `ctx.rowSigs` (K/broker/broker.ts:1183, :1258). K/loops/trust.ts:391 is a working example. |
| 6 | Keep the app-bound token, but mark it "opened by an app" in the kernel's launch binding (K/web/endpoint.ts:352). See M2. |
| 7 | No. See B1. |

**The app.sock deny: one line in `sessionProfileSbpl` is enough.**

| Profile | app.sock |
|---|---|
| Session, un-guarded | **Open today** (`allow default`, D/session-sbpl.ts:412). Needs the line. |
| Session, guarded | Closed: denies all, then allows the proxy port and kernel socket (:212-214) |
| `gnomon_run` | Uses the un-guarded profile, so it needs the same line and gets it |
| Local lane | Same generator. It names only `gnomon.sock` today (K/supervisor/local-session.ts:1547) |
| loop-act | Closed (D/loop-act-sbpl.ts:78-80) |
| loop-check, network on | Closed: IP and DNS only (D/loop-check-sbpl.ts:78-85) |
| mod-mcp | Closed (D/mod-mcp-sbpl.ts:101) |
| mod, work-check, transport | Closed: default deny, no socket allow found |

- Put it after the guard lines (:455) and before the messaging lines (:463). mod-mcp checks that exact tail (D/mod-mcp-sbpl.ts:126-128).
- Render it always, even when no socket exists, or a session started before pairing stays open.
- It only holds inside Gnomon's sandbox. Other programs meet the two proofs.

## 2. Contract fields

**Can a forged settings row widen anything?** Never past the grant. Within it, yes: it can unhide a repo or turn names back on. It needs a key the kernel accepts, so on an unsealed home a same-user program could do it, and on a sealed one it should not. Clients cannot append it (K/socket/log-append.ts:117). With B4 fixed, I accept this without root signing.

**A forged `app.revoked`** can only cut access. Accepting any chain key is right.

**Change before signing:**

| Place | Change |
|---|---|
| Grant | Put `teamId`, `identifier` and `profile` inside `binding: {kind: 'code-signature', …}`. A phone has none of them, and this avoids a second schema. |
| Grant | Make `names` a list from `project`, `title`, `branch`. One switch is too coarse for client work. |
| New row `app.connected` | `{appId, cdhash, version}`: first connection per run, and when the build changes. L102 says connecting writes no row, while the floor at L263 says it is logged. |
| New row `app.refused` | `{appId, why}`, rate limited. A right key from the wrong program is the best sign of a stolen key. |
| `app-pair` card | Carries the code, identifier, team, profile, access and expiry. |
| Settings | Add "approve in a window an app opened" (M2) and the press delay (B2). |
| Protocol | Add `in-use`, the nonce hash and the code. |

- **Expiry:** compare with the later of the clock and the last log time (K/log/kernel-log.ts:745), so turning the clock back does not revive a grant.
- **Helper:** the code requirement must be built for the app's own team. The existing base is Gnomon's.
- `reason: human | replaced` is enough.

## 3. The nine floors

| Floor | Verdict |
|---|---|
| 1. One password to connect | **Fixed.** It creates the root signature that makes forged grants worthless. |
| 2. Both proofs, every connection | **Fixed.** |
| 3. No text, approvals or messages | **Fixed for v1.** It defines the product. |
| 4. Hidden sessions never appear | **Not a floor.** It is what the "show this repo" setting means. |
| 5. Show and the keyboard | **Split.** Refused during a password prompt: fixed. Taking the keyboard: can be a setting with a warning, once B2 is in. |
| 6. Disconnect at once, no password | **Fixed.** |
| 7. No development builds | **Setting with a warning,** default off. The dialog says "development build: other programs can control it". The release helper must then support it. |
| 8. Logging | **Split.** Connect, disconnect and settings: fixed. Shows and daily connections: can be a setting. |
| 9. Size limits | **Split.** 16 KiB: a protocol constant. Upper ends of the ranges: can be raised with a speed warning. |

## 4. Privacy

- **Typed names:** only the human can set them, and they are cleaned (K/supervisor/session-names.ts:199-214). They can still contain pasted text.
- **Branch and folder names: outside text does get through.** A tainted session or a cloned repo can choose them. Branches are limited to plain characters, 80 at most (room.ts:119 in contracts), but can still spell a message. Folder names have no stated rule: clean them and cap at 80. Tell a-space all three are untrusted plain text, never markup and never input to a model. (medium)
- **Removed sessions:** one the person removed from the sidebar would still show for 60 minutes. Leave it out. (medium)
- **Learning about hidden sessions:** possible unless these are stated (medium):
  - Filter before counting `maxSessions`, `truncated` and `rev`.
  - Send no project whose sessions are all hidden.
  - `gone` and `view.reset` never say why.
  - Hidden, foreign and made-up aliases get the same answer, rate cost and code path.
- **Aliases:** sound. A stable alias does let an app track a session's working hours, which is inherent in the view.

## 5. Other findings

- **M1. Medium: relay plus borrowed identity shows the view to another program.** Fix: both sides add a one-time key to the signed handshake and encrypt everything after it. Then a relay or a copied descriptor gets nothing. Do it before the protocol freezes, or record it as accepted. That attacker, running outside the sandbox, can already read Claude's own transcripts.
- **M2. Medium: covering the window.** An app can call show, then draw its own picture over Gnomon's Allow button. Gnomon cannot reliably detect that. Default: a window opened by an app shows cards with "Open in Gnomon" instead of Allow. That is one more press and no password. The kernel enforces it, and the person can turn it off.
- **M3. Medium: the App Sandbox advice (L405) is backwards.** Without it, a taken-over a-space can read files directly. Recommend the sandbox with an exception for this one path. Whether that works needs a test.
- **M4. Medium: a-space's own duties.** Turn off run-as-node, inspect and similar switches. Keep plugins out of the main process. Never use stdin or stdout when they are sockets. Ignore the development socket path in release builds.

## 6. Prompts

One password to pair and zero afterwards is sound. Zero to pair is not: the grant would lose its root signature, and any accepted kernel row could create an app. Raising names later costs one password, which is right.

## Verdict: sign after listed changes

1. Run P1b. If the borrowed descriptor fails, B1 stays as cheap protection and M1 becomes optional.
2. Put B1, B2 and the section 2 changes into the contract and protocol.
3. Write B3 and B4 into the design as rules with tests.
4. The founder rules on floors 4, 5, 7, 8 and 9, and on M1 and M2.

After that I have no objection to the signature.

RECEIPT --
item c1 done section 9 settled where code can: D/session-sbpl.ts:412,455,463; D/loop-act-sbpl.ts:78-80; D/loop-check-sbpl.ts:78-85; D/mod-mcp-sbpl.ts:101,126-128; K/broker/broker.ts:1183,1258; point 7 answered no (B1)
item c2 done fields reviewed; forged settings can unhide within the grant only; K/log/narrowing.ts:4-8, K/broker/standing-grant.ts:117-121, K/socket/log-append.ts:117
item c3 done four fixed (1, 2, 3, 6), three split (5, 8, 9), one setting (7), one not a floor (4)
item c4 done K/supervisor/session-names.ts:199-214; gnomon-contracts/src/room.ts:119; folder names have no stated rule
item c5 done K/broker/classes.ts:104-107; design L201; G/core/room-panel.ts:25; G/ui/board-turn.ts:288
item c6 done one password then zero is sound; zero to pair is not
item c7 done P1 follow-up: borrowed descriptor likely passes A and B (inferred); no re-check after B, bind data to the key instead
flag cannot-observe LOCAL_PEERTOKEN the borrowed-descriptor case is reasoned, not measured; probe P1b would settle it
END

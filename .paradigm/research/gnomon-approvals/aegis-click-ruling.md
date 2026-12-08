## Aegis ruling: S4 on macOS (Touch ID off, click key), before the build

**Verdict:** the builder can start on the kernel pieces. `click.open` must not be wired to any connection until blocker B1 is closed. B2 and B3 go in the same slice, otherwise every click decision either fails replay or loses its scope binding.

**Paths used below:**
- `B` = /Users/ascend/Documents/GitHub/a-paradigm/packages/gnomon/src/kernel/broker/broker.ts
- `C` = .../kernel/broker/classes.ts
- `DB` = .../kernel/identity/decision-batch.ts
- `RP` = .../kernel/log/replay.ts
- `H` = /Users/ascend/Documents/GitHub/a-paradigm/packages/gnomon-helper/darwin/Sources/gnomon-helper/

### 1. What a click may sign on macOS
The helper allowlist (`H/ClickKey.swift:33`, mirrored at `DB:220`) is the outer bound. Keep it as it is, and add a narrower kernel table inside it.
- Shape: a new `MAC_CLICK_DECISIONS` in `C`, keyed by (kind, decision), not by kind alone.
- Do not widen the Windows `CLICK_KINDS` (`C:72`).
- Add a test asserting that every kind in the table is in `CLICK_APPROVABLE_KINDS`.

**Click is allowed for:**
- `permission`:
  - allow and deny;
  - always only when all of these hold:
    - the scope is exact, prefix, file, or a non-destructive tool scope;
    - the card has no `irreversible` or `peer` flag;
    - the session is not tainted and not a loop.
- `ask-user` answer.
- `plan` approve-plan and reject.
- `incident` accept and reject.
- `reconsider`, all decisions.
- `budget` resume and deny.
- `knot`, `tend`, `verdict` and `merge-conflict`, all decisions.
- `loop-choice` continue and stop.
- Deny-direction only: `gate-class` deny, `strictness` deny, `handoff` reject, `declassify` reject, `voice-share` deny, `fallback` deny, `daemon-stop` reject.
- A deny on a card flagged `irreversible` or `peer` is a click too.

**Never a click:**
- Any decision where `cls === 'root'` (`B:846`). This covers install, uninstall, grant (every action), api-token, peer-pair, loop-trust, presence.mode, kernel-custody, log.quarantine, repin, local.config, mod.mcp.config and voice.enrol.
- `voice-arm`.
- `gate-class` allow.
- `strictness` allow (mode.loosen, voice.widen).
- `handoff` accept, `declassify` accept, `voice-share` allow, `fallback-cloud`.
- `daemon-stop` accept.
- `repo-edits` Always.
- Any non-deny decision on an `irreversible` or `peer` card.
- Anything from the CLI (`isCli`).

**Needs founder sign-off:** this table is narrower than TD-2026-10-29-894, which made peer, declassify, cloud fallback, run-mode loosening and voice clicks too. Narrowing is the safe default, but it changes his ruling, so it needs a decision record that amends TD-894 and his sign-off.

The kernel picks the click path. The GUI never asks for it. If `click.sign` fails, the decision falls back to the normal presence path. It is never approved silently.

### 2. The `presence.mode` change
**Turning clicks on (Touch ID off):**
- It is a `grant` card with `detail.action:'presence.mode'`, root class, signed through `decision.sign` with one fresh password.
- Its rootRows are one `gnomon-presence-mode:v1 {mode:'off'}` row.
- Only the human on an app-bound GUI connection can raise it (the `guiHuman` pattern at `standing-grant.ts:210`). Agents, the CLI and loops cannot.
- Hide the toggle unless the helper is at least 1.11.1 and the kernel is the signed SEA. The helper already enforces the SEA part: `caller.require()` at `H/Server.swift:195`.
- **Defect to fix:** `clickKindOf` (`DB:273`) has no `presence.mode` mapping. As it stands, the helper refuses the row ("grant signs only its decision row", `H/Protocol.swift:389-391`) and `storedModeOf` (`H/Mode.swift:43`) never stores the mode.

**Turning Touch ID back on:**
- It is a narrowing, so no presence is needed.
- It calls `presence.mode.on` (`H/Server.swift:321-324`), which revokes every click key.
- The kernel logs it as a narrowing row (`log/narrowing.ts`), honoured from any key.
- Any human principal may do it, from the GUI or the CLI.

**Persistence:** yes. The mode lives in the helper's keychain item (`H/Mode.swift:10,33-38`), so it survives kernel restarts, helper restarts and reboots.
- At every kernel start, the kernel reads the helper's `presence.mode` (`H/Server.swift:314`) and looks for the root-signed row with that hash in its own log.
- If the row is missing or doesn't match (a quarantined or rotated log, or another home), it calls `presence.mode.on` and logs it. Fail closed.

**What ends it:** nothing automatic, so no daily check. The click key already dies at every lock, sleep and 12 h (section 3), and a daily check would bring back the very password the switch removes. Instead:
- the app shows a persistent "Touch ID off" mark;
- a log quarantine or a failed row lookup resets the mode to on.

### 3. The click key's bounds
**What the helper already enforces:**
- one key per connId, at most 8 keys;
- 12 h from opening, 512 signatures per key, 60 per minute across all keys (`H/ClickKey.swift:35-36,111-117,136`);
- a non-permanent Secure Enclave key that lives only in the helper process (`H/ClickKey.swift:49-61`);
- revoked on `conn.close`, on every session event (lock, screensaver, display or system sleep, user switch), when the mode goes back on, and when the helper exits (`H/ClickKey.swift:18-20`, `H/Server.swift:311,350-352,395`).

**Re-open after lock or sleep:** `click.open` needs no presence. It requires mode off, a matching row hash and `session.usable()` (`H/Server.swift:326-343`). This is accepted: whoever unlocked the Mac knows the password. Two consequences:
- the 12 h limit is not a real bound, so the docs should say so;
- the kernel re-opens the key only on the next decision, never in the background.

**Binding:**
- Pass the per-connection `ctx.connId` to `click.open` and `click.sign`. Never pass `unlockKeyOf` / `udev:`; the Windows path at `B:1019` passes `uk`, so don't copy that.
- Send `conn.close` when the GUI disconnects, so a reconnect needs a new key.

**Same-user processes:**
- They cannot reach the helper: it runs over stdio, spawned by the kernel, and `caller.require()` checks for the signed kernel (`H/Server.swift:327,346`).
- They cannot reach the key material either.
- **Their real way in is to get a `gui` connection** (B1).
- A session stays inside its sandbox: Gnomon home and keys are unreadable, the launchers are exec-denied (`packages/gnomon/src/platform/darwin/session-sbpl.ts:9-13,36-38`). It only gets in through a D79 escape, which turns it into a same-user process.

### 4. Adding `'click'` to `PRESENCE_VALUES`
Yes, it moves `clientApiId`:
- `gnomon-contracts/src/card.ts:84` feeds the card schema enum (`schemas.ts:344`);
- `CONTRACT_SCHEMAS` is part of the descriptor (`client-api.ts:151`);
- it is also in `ADDITIVE_ENUMS` (`rpc.ts:257`), so older clients render it opaquely.

Windows writes `'click'` today only through a cast (`B:1110`). Do one deliberate batched move covering:
- `'click'`;
- the `presence.mode` request;
- the `approval.click.opened` and `approval.click.revoked` event kinds (section 5).

### 5. Replay and audit
**`approval.decide`** carries:
- `presence:'click'`, `clickKeyId`, `cardKind` and `cardClass`. Replay checks kind and class against the logged card (`RP:252`).
- the signature over approve:v2. For an Always, field 7 holds the scopeDigest (B2).

**New kernel-signed rows:**
- `approval.click.opened {connId, deviceId, keyId, publicKey (X9.63 b64), modeRowHash, bounds}`;
- `approval.click.revoked {keyId, cause}`.

**Replay rules:**
- Replay calls `keyRing.addClick` only from an `opened` row that cites a live root-signed mode-off row.
- These are divergences:
  - a click decision before its key's `opened` row;
  - a click decision after its key's `revoked` row;
  - a click decision after a mode-on row;
  - a click decision whose (kind, decision) is outside the macOS table;
  - a non-deny click decision on a logged card flagged `peer`. Add this to `clickCardRefusal` (`DB:287`); it is kernel-only, so no helper change.

**Learned rule rows** carry `presence:'click'` and `clickKeyId`. That gives the "click-made" mark in the Rules view. Revoke stays free.

**Replace `click-beyond-class` (`B:1288`):** on macOS it would flag every legitimate click of a fresh-class decision. Make it `click-beyond-table`.

### 6. Taint
- A tainted session keeps clicks for one-offs (allow, deny, answer, plan): the human sees each card.
- An Always on a tainted session or a loop session is never a click. It goes to fresh presence (one password). This matches floor §7.
- **Gap (medium):** taint exists only in the local lane (`tool-broker.ts:599,850`). Claude Code sessions need a narrow taint (WebFetch/WebSearch results, peer handoff, loop origin) before this rule covers them.

### 7. Findings
**B1, critical, blocks wiring `click.open`: there is no app-bound connection.**
- The helper trusts the kernel's `appBound: true` (`H/Server.swift:329`).
- The kernel has no such concept: no `appBound` anywhere in `packages/gnomon/src`.
- Any process that holds `~/.gnomon/keys/device.key` (a 0600 file, `identity/device-key.ts:22`) can call `gui.open` and get a `gui` launch-token connection (`socket/gui-open.ts:59-64`, `B:461`).
- Under Touch ID on, such a connection only rides an unlock a human already opened (the accepted §A.1(a) residual).
- Under click mode it needs no human act at all, and it can mint Always rules that last.
- TD-2026-10-29-746 puts S3 (the gated CLI open, the wrapper launch) before S4.

The minimum before wiring:
- (a) app-bound means the launch token was minted on the wrapper channel (`cli/launch-tty.ts:233-345`) and loaded by the wrapper. Never `gui.open`, the terminal or a browser tab. While the mode is off, `gui.open` refuses and hands off to the app.
- (b) because the mode survives restarts, someone could start `gnomon up --wrapper` themselves while the kernel is down. So either:
  - verify the wrapper's code identity (audit token plus the Gnomon.app code requirement; the S0 LOCAL_PEERTOKEN probe), or
  - as an interim, arm click mode once per kernel start with one ordinary presence on the wrapper connection. That costs about one password per app launch.

**B2, high: a click Always does not bind its scope.**
- The approve:v2 message has no scope field (`DB:222-224`), and the replay click branch ignores `pl.scope` (`RP:256-257`).
- The password path does bind it (`RP:277-288`, TD-2026-10-20-294).
- Fix: put the scopeDigest in field 7 for always decisions. The helper accepts field 7 without reading it (`H/ClickKey.swift:157`), so no helper release is needed. Add a vector to `click-approve-vectors.json`.

**B3, high: click keys are never registered.** `addClick` is used only in tests, so replay answers `unknown-key` for every click decision (`RP:263-264`). It needs the rows in section 5.

**B4, medium:** the missing `presence.mode` mapping in `clickKindOf` (`DB:273`); see section 2.

**B5, medium:** the rule fold refuses any presence other than fresh, cli or standing (`supervisor/rules.ts:364`). Accept `'click'` only together with `clickKeyId` and the scope kinds in section 1. Coordinate with Slice A, which adds `'cached'` in the same place.

**Medium, defence in depth:** in click mode, an XSS in the GUI is approval authority with no presence. Confirm the GUI's CSP forbids inline and eval script before release.

**Low:** the comment at `H/Server.swift:349` says "approve:v1 only", but the code signs approve:v2 only. Fix the comment in the next helper release.

No helper release is needed for B1 to B5. The kernel and contracts changes plus one decision record (amending TD-894) cover them.
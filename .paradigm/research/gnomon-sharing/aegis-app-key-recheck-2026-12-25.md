# Aegis: re-check of the app-key design (2026-12-25)

**[Aegis (security)] App key re-check: sign after listed changes**

I found no practical way to break pairing or sign-in by relay, borrowed connection, offline key search or repeated tries. Five changes remain before the signature. All are small, and none adds a password. I read code and ran nothing.

K/ = packages/gnomon/src/kernel/, H/ = packages/gnomon-helper/darwin/Sources/gnomon-helper/, both under /Users/ascend/Documents/GitHub/a-gnomon. "L…" is a line in the design file.

## Blocking

**R1. High: any program running as you can widen settings or open pairing, even on a sealed home** (L112, L526).
- **Attack:** the requests accept a `device` connection. That key is a plain file (K/identity/device-key.ts:4). A program outside the sandbox signs in with it, turns on "approve in a window an app opened", then covers the Allow button. It can also open a pairing window nobody asked for.
- **Fix:** only Gnomon's own app window (app-bound, and not opened by another app) may widen a setting or open pairing. Any human connection may narrow, close or disconnect. The Touch ID switch already works this way (K/broker/click-mode.ts:469). A development home may accept a plain `gui` connection.

**R2. High: a "no names" choice for one app can be overruled** (L304).
- **Failure, no attacker needed:** the repo setting wins over the app setting. You set app Y to "no names", but repo X has names on, so Y gets X's names.
- **Fix:** for access settings, each of app and repo falls back to global when unset, and the narrower of the two applies. "Most specific wins" is fine for pace and window choices.

**R3. High: "Open in Gnomon" can lead straight into Allow** (L275).
- **Attack:** the app draws "double-click here" over the button. The first press opens the main window, and the second can land on Allow. Permission allow can be one click there. I found no double-click guard on card decisions in the parts of the GUI I searched.
- **Fix:** after `open-main`, the main window follows the same rule as after a swap: wait 500 ms and refuse the second press of a double click.

**R4. Medium, but it changes the signed row: the grant does not say which Gnomon it is for** (L65-76).
- **Attack:** a grant copied into another log under the same root would look new there, and a disconnect in the first log would not count. I did not confirm whether two homes can share a root.
- **Fix:** add `logId` to the root-signed grant. A replaced log then needs pairing again.

**R5. Medium, but it must be exact before the bytes freeze: the app's identity check is under-specified** (L141, L158).
- **Attack:** a fake Gnomon sends its own public key beside the real `serverKeyId`. An app that does not recompute the id accepts it. The development form `{publicKey}` is the most exposed.
- **Fix, stated as rules with bad-case vectors:**
  - `serverKeyId` must equal `gkey:v1:` plus the SHA-256 of the key text.
  - `serverSig` is checked with that same key, which is `pub` inside the certificate.
  - `pin` is computed from the certificate key's 65 raw bytes.
  - All base64 must be in its one canonical form. Node's decoder skips stray characters, so "any added byte closes it" (L463) is false without this.

## 1. Sections 2.2 and 2.3

| Attempt | Result |
|---|---|
| Relay during pairing | Fails. The app commits before seeing Gnomon's key, so the attacker fixes one side before learning the other. One in a million per try. |
| Offline key search | Fails. `commit` fixes both of the app side's keys first. |
| Repeated tries | At most 5 in a million per window. Tries on the app side need your press. |
| Borrowed connection, own key | Passes A and B; the code differs. |
| Borrowed connection plus relay on `auth` | Passes A and B, but the relay sees only ciphertext. |
| Mixing `auth` and `pair`, or an older protocol | Fails: different first lines, and `S` covers the offer. |

- **Arky's corrections to my B1 are right:** commit to the ephemeral key, derive the code from the shared secret, and never send it. This is better than my nonce version.
- **HKDF, nonces and no extra authenticated data:** sound. Keys are per connection and per direction, and the salt covers the whole handshake.
- **Would a standard pattern be safer at the same cost? No.**
  - Noise and TLS would still need the commitment for a six-digit code.
  - TLS adds certificates and an awkward fit with this socket.
  - This is the known signed key exchange plus the usual commit-then-compare code. Keep it, with the two independent implementations.

**Smaller fixes**
- **Stolen-key log misses the likeliest thief (medium).** A program that fails check A is stopped before it signs, so `app.refused` is never written for an unsigned program. That contradicts L469. On `auth`, let it reach step 3, verify the signature, log, then refuse.
- **False alarm (low).** A relay also triggers that row. Say "another program tried to use this app's connection", not "its key was used".
- **Do not erase on `not-paired` (low).** A genuine Gnomon started on another home gets a certificate under the same key and could answer `not-paired`. Keep the app's key and id until you reconnect.
- **Frame limit (low).** 2^32 frames of up to 4 MiB is too much for one AES-GCM key. Close and reconnect at 2^24 frames or 64 GiB.
- **Put the code in the card's hashed detail,** so what you accept is what was shown.

**For your Node and CryptoKit test,** include a shared secret whose first byte is zero, an off-curve point, and non-canonical base64.

## 2. Is B, as process id and version, enough?

**Yes.** A program swap changes the version, so an equal pair means the same program A checked. Two conditions:
- B must read the peer token again from the socket, never from a saved copy.
- A's result must match the grant's whole `binding`, profile included.

If the check cannot run at all, answer `UNAVAILABLE`, not `AUTH refused`.

## 3. Log rules

**B3 is closed,** with two clarifications:
- `grant.app` counts only from a kernel key and with a valid root signature. Say "first valid row", or a junk row could block the real one.
- `app.revoked` must be added to the anchor-at-once list as well as the narrowing list. They are separate (K/log/narrowing.ts:16, :33).

**B4 is closed except for `rev` (medium).** A row from an untrusted key with a huge `rev` could make your later choices look old and be ignored. Order rows by log position, and never let an untrusted row raise `rev`. "Narrower" must compare the effective value, because clearing a setting can widen it.

**May the two warned settings stay unsigned by root? Yes, with R1.**
- **Accept development builds:** forging it gains nothing alone. The app still needs a grant that says `development`, signed with your password.
- **Approve in a window an app opened:** with R1, turning it on takes a deliberate press in Gnomon's own window. That is the same strength as a click approval today.
- **What is left:** on an unsealed home, a same-user program could forge the row. It could forge an Always rule there too, so this adds no new power. The one-time seal closes it.

**Resume:** today's resume record has no field for the opened-by-an-app mark (K/web/resume.ts:41-53). Add it. A record without the field counts as opened by an app.

## 4. Certificate renewal

- **A second certificate in one run is allowed by the code.** The helper refuses only a different key (H/KernelCert.swift:194). P5 can confirm it, but no helper change should be needed.
- **The limit is 4 an hour, kept across restarts** (:12, :24). Renewing in the last hour with quick retries could use them up, and the next start would then have no certificate at all. **Fix:** renew when 6 hours remain, try at most every 30 minutes, and check again after sleep.
- Feed the new certificate into the custody status too, or it will still say "restart Gnomon to renew it" (K/identity/kernel-custody.ts:327).

**If the helper is down:**

| Situation | The app sees |
|---|---|
| Already connected | Nothing changes |
| New connection, certificate still valid | Works, if the short check process can start |
| New connection, certificate expired | Should be `UNAVAILABLE`, retry: "Gnomon cannot prove itself right now" |

L288 treats "no certificate" and "wrong pin" alike. Split them: the first is temporary and retries, the second stops. A new Mac or a lost certificate key gives a wrong pin, so the app must then offer to connect again.

## 5. Fixed list and warned settings

Nothing has to move between the lists. Three additions:
- **Add to the fixed list:** "Only Gnomon's own window can widen what an app may do" (R1).
- **"Show may take the keyboard":** Enter must also wait for a press, not only buttons. Otherwise a line typed in the app is sent to a session.
- **Pairing tries, 1 to 10:** fine, at most 10 in a million.

## Verdict: sign after listed changes

1. Put R1 to R5 into the design. R4 changes the signed row and R5 the frozen bytes, so both come before the signature.
2. Add the `rev` rule, the stolen-key logging, the frame limit and the renewal timing.
3. Finish P5 with the three extra vectors.

If those go in as written, I need no further review before the founder signs. I would review the channel code and its vectors before the protocol is published.

RECEIPT --
item c1 done sections 2.2 and 2.3 traced; no practical break found; R5 and frame limit to fix; Noise or TLS no safer at the same cost
item c2 done yes, with a fresh token read and the full binding compared
item c3 done B3 closed, B4 closed but for rev; both settings may stay unsigned with R1; K/identity/device-key.ts:4, K/broker/click-mode.ts:469, K/log/narrowing.ts:16,33, K/web/resume.ts:41-53
item c4 done H/KernelCert.swift:12,23-24,194; K/identity/kernel-custody.ts:327; renew at 6 hours, spaced retries
item c5 done nothing moves; one fixed item added, Enter waits for a press
flag cannot-observe P5 the exchange, the second certificate and check A's time are read or reasoned, not run by me
END

# Aegis (security), R8: app channel, helper 1.13.0, and the grant, settings and pairing books

**Verdict**
- **Sign the helper: no, not yet. Yes after H1, H2 and H3 below.** All three are small.
- **Channel cryptography: sound.** I found no way to forge, replay, downgrade or relay a handshake, or to match the pairing code beyond 1 in 1,000,000 per try.
- **Do not wire settings before S1, and do not publish the package before C1 and C2.**
- I read code only and ran nothing. "Not measured" marks anything that needs a run. I did not review `view.ts` or `alias.ts`.

Paths are under `packages/`. K = `gnomon/src/kernel`, H = `gnomon-helper/darwin/Sources/gnomon-helper`, SW = `gnomon-app/swift/Sources/GnomonAppChannel/AppChannel.swift`.

## Findings, ranked

### High

**S1. Any human connection can undo a global "off" by clearing it (breaks R1).** `K/apps/settings.ts:322-326`, `:367-375`, `:418`
- **Cause:** for scope `all`, `#fallback` returns the stored global value, not the default. So `widens({kind:'all'}, {connect:null})` compares "off" with "off" and answers false, and `plan` then deletes the key. The real new value is the default, "on".
- **Exploit:** a same-user program signs in with the 0600 device key and sends `set: {connect: null}` (also `repoShown`, `names`, `appShow`). Apps get back what the person turned off, without Gnomon's own window.
- **Fix:** when clearing scope `all`, compare against `row.default`. Test every key at every scope. The current clear test covers only the app scope (`gnomon/test/app-link-settings.test.ts:226-232`).

### Medium: helper

**H1. The `app-check` child answers every helper op, with no session watch.** `H/main.swift:123-125`, `H/Server.swift:93-95`, `:148-181`
- **Cause:** `app-check` runs the full request loop, but only `serve` starts `SessionWatch`. `sign` has no caller check.
- **Exploit:** a same-user program starts `gnomon-helper app-check` and sends `sign {approvals, fresh, keep:true}`. If the person answers that one prompt, the unlock is not dropped by Gnomon on lock or sleep. It can last up to 12 hours and 512 signatures. In `serve`, a lock ends it.
- **Fix:** at the top of `handle`, when `appCheck != nil`, refuse every op except `app.check.a` and `app.check.b`. Test it with `sign`, `decision.sign`, `arm.open` and `key.delete`.

**H2. One injection entitlement is missing.** `H/WrapperIdentity.swift:30-33`, used at `H/AppIdentity.swift:99`
- **Exploit:** a build with `com.apple.security.cs.disable-executable-page-protection` gives up code-signing protection of its memory, yet reports `developer-id`.
- **Fix:** give the app check its own list with that entitlement added, so such a build reports `development`. Leave `allow-jit` allowed, because Electron needs it.

**H4. "A modified app is refused" is claimed but not proven.** `H/AppIdentity.swift:216`, `:226`; test `AppIdentityTests.swift:124-128`
- **Cause:** the check is `SecCodeCheckValidity` on running code. As I understand Apple's code, that covers the executable, Info.plist and entitlements, but not resource files. The test sets a flag by hand and never uses a changed bundle. Not measured.
- **Exploit:** copy an Electron app, edit its `app.asar`, and run the copy. The signed main program still passes A and B, and may be able to use the app's keychain key.
- **Fix:** test a really altered copy, then correct the comments to match. A disk check would cost up to 0.7 s on a large bundle, and an attacker can restore the file after launch, so I do not require one. Instead, the README must tell Electron apps to turn on asar integrity and "only load app from asar".

### Medium: channel and package

**C1. The Swift app side can reuse encryption keys and nonces.** `SW:410-414`
- **Cause:** `hello()` has no state guard and sets `state = 1` every time. TypeScript guards this at `K/apps/channel.ts:531`.
- **Exploit:** an app reuses one `AppClient` to reconnect. A relay replays the earlier step 2. The commit, both ephemeral keys and `A` are unchanged, so the keys are the same and the counters restart at 0. Two different messages under one nonce let the relay learn about the plaintext and forge frames.
- **Fix:** `guard state == 0` in `hello()`, throwing `wrong-state`. Add the test to both languages, and say "one AppClient per connection" in the README.

**C2. An app cannot get the pin it must store.** `K/apps/channel.ts:536-544`, `:558`; `SW:372-373`; `gnomon-app/README.md:29`, `:62`
- **Cause:** both clients work out the pin and discard it. Neither exposes it.
- **Risk:** developers will derive it themselves from unchecked fields, or skip it. After pairing, the pin is the only thing that identifies Gnomon.
- **Fix:** expose a read-only `pin` once `respond()` succeeds. README: store it only after the encrypted `paired`.

**C3. A disconnected app can never receive the encrypted `not-paired`.** `K/apps/channel.ts:462-463`; `K/apps/grants.ts:299-302`
- **Cause:** the book returns only live grants, so `accept` throws `unknown-app` and there is no channel. The app gets only a plain error, which it is told to ignore.
- **Fix:** add `known(appId)` to the book, returning the key of any validly signed grant, whether revoked, expired or replaced. Verify with that key, open the channel, then send `notPaired`. A never-seen id still gets a plain refusal.

**S2. A forged "narrowing" row can later beat the person's own narrowing.** `K/apps/settings.ts:230-240`, `:346`
- **Exploit:** while global `appShow` is on, a row from an untrusted key stores `appShow: on` for the app. It is equal, so it passes. The person later turns global off, but the app's own "on" wins. A names subset does the same.
- **Fix:** keep untrusted values as a separate cap that is always combined with the result, never as the scope's own value. A trusted row for that scope clears the cap.

### Low

| # | Where | Problem | Fix |
|---|---|---|---|
| H3 | `H/ClickKey.swift:28-29` | `app-pair` is missing from the Swift root-kind list but present in TypeScript. The allowlist still refuses it, but the two give different reasons | Add it and a shared vector, before signing |
| H5 | `H/Server.swift:393`, `H/Caller.swift:120-133`, `:249-303`; `K/identity/app-identity.ts:33` | A and B each re-check the whole kernel on disk. B has a 1 s limit, so a busy Mac may refuse honest apps. Not measured | For B, check only that the parent and the stdin token are unchanged. At least measure it |
| H6 | `H/AppIdentity.swift:227-232` | Any failed read, or an app updated while running, becomes `requirement-failed`, so the person may see a false "another program" warning | Treat only signature and requirement failures as refusals; the rest is `unavailable` |
| C4 | `K/apps/channel.ts:421-423`, `SW:305` | Offered protocol names are unchecked, so a caller can put commas or newlines into text the kernel signs. I found no exploit: the extra lines can never equal an app's eight-line `S` | Accept only names like `gnomon-app:v1`, on both sides, with a vector |
| C5 | `K/apps/channel.ts:303-304`, `:500-508` | Keys are ordinary properties, so logging a channel or client object prints them | Use `#private` fields; drop the ephemeral key after use |
| C6 | `gnomon-app/README.md` | `allowKernelPin` is not mentioned | Say: never in a release build |
| C7 | `gnomon-app/scripts/make-vectors.ts:265-333` | No shared vector for a leading-zero secret, the exact expiry moment, a wrong pair commit or a successful development form. The first is tested only in TypeScript | Add them |
| C8 | `gnomon-contracts/src/app.ts:326` | The comment says the app forgets its id on `not-paired`; the agreed rule is that it keeps it | Correct the comment |
| C9 | `gnomon-app/src/replay.ts:77-83` | A symlink, or different letter case, gets past the `~/.gnomon` check | Resolve the parent's real path first |
| P1 | `K/apps/pairing.ts:248-251`, `:435-438` | A request `until` with an offset is copied as is, and the helper then refuses the card. It fails safely | Convert to UTC ISO in `open` |
| G1 | `K/apps/grants.ts:21-24` | A revoke whose write keeps failing is lost if Gnomon stops (the builder disclosed this) | See wiring rule 7 |

**Speed:** the channel encodes and checks base64 one character at a time in JavaScript (`gnomon-contracts/src/app.ts:398-433`), on views up to 4 MiB. Node's own encoder with the same compare rule would be faster.

**What holds in the helper:** team and identifier are pattern-checked before entering the requirement; it uses the app's team; B re-reads the token; the grant row is closed and bound to its card; `app-pair` needs the verified kernel; the dialog names app, team, access, expiry and "development".

## The builder's seven readings

1. **Signature over the bytes as sent:** correct. The same bytes are then parsed.
2. **No-certificate form only with opt-in:** correct. Document it (C6).
3. **Point check before commit check:** fine. Both run before any key is used.
4. **Expired at `now >= expiresAt`:** correct. It matches the helper's rule.
5. **64 GiB limit only in TypeScript:** acceptable, because Gnomon counts both directions and closes. Add it to Swift for equality.
6. **"Exactly one frame between A and B" left to the socket:** accepted only as a hard rule (2e rule 4). Better: `accept` returns a channel that cannot seal or open until the caller confirms B.
7. **`busy` before identification:** accepted. It reveals only that a pairing is running. But a ticket, and so a try, must be issued only after check A passes. Otherwise any unsigned program can burn all five tries.

## Rules for 2e (the socket)

1. **Order:** hello, check A, ticket (pair only), step 2, step 3, check B, step 4. Never send step 2 before A has finished.
2. **Check A refuses:** on `pair`, close with no ticket. On `auth`, continue to step 3, and write `app.refused` only if the app's signature is good. A check that could not run answers `UNAVAILABLE`.
3. **After B:** compare A's team, identifier and profile with the grant. Then read the grant and settings again, and only then seal step 4.
4. **One frame:** any byte after step 3 and before step 4 closes the connection. Check the buffer again just before sending.
5. **Certificate:** `AppServer` does not check its own expiry. Check it per connection and answer `UNAVAILABLE` if expired.
6. **Limits before sign-in:** cap waiting connections, and start a helper only after a valid hello. Enforce 16 KiB while reading, before a newline arrives. One sign-in deadline covers the whole handshake.
7. **Closing:** always end the check child too. It holds a copy of the socket, so the app would otherwise stay connected.
8. **Tickets and cards:** every failure or disconnect calls `drop`; after a card exists, `withdraw`. Pass `admit` only A's identity and the channel's key and code.
9. **Revoke and expiry:** end the connection at once, on a timer for expiry. Check the grant again before every send, including queued changes.
10. **Sealing:** seal only when handing a line to the socket, in order. Any channel error closes the connection.
11. **Socket reading:** attach the data listener before starting the check.
12. **Logs and errors:** never log a code, key, frame or channel object. A failed check A is always plain `AUTH refused`.
13. **Fresh objects:** one `AppServer` per connection, never with `ephemeralPrivateKey`; drop it after step 3.

## Rules for 3 (the wiring)

1. `widenAllowed` is true only for Gnomon's own app-bound window that no app opened. Opening pairing needs the same. A resume record without the mark counts as opened by an app.
2. Plan and append settings one at a time.
3. Put the exact `grantToSign` row in the card's prepared rows, and the code in its hashed detail. The kernel works out `sameTeam` itself.
4. Append `grant.app` before sending `paired`, reporting "connected" or revoking the older grant. `commit` marks the window connected before anything is written (`K/apps/pairing.ts:404`).
5. Fold rows in log order with the real kernel-key check, before the socket opens.
6. Open the socket only while a live grant or a pairing window exists. For C3, also keep it briefly after a revoke, or have the app treat a missing socket as "not connected".
7. On stop, retry pending revokes before exit. If they still fail, save a small "revoked" marker that the next start honours, and tell the person.
8. Renew the certificate at 6 hours left, at most every 30 minutes, and after sleep.
9. The permission path never calls `K/apps/`.

## Before signing the helper

- **Required:** H1, H2, H3.
- **Strongly advised in the same build:** H5, H6, and the altered-bundle test for H4.
- Then send me the helper diff. I will check only those lines.

## Review of the app socket (2e), 2026-12-25: HOLD, four medium and eight low

All twelve sent back to be fixed before commit. The four medium: a show did not re-read the grant and settings; a show could open a window with no `app.shown` row when the app left at once; refused programs could hold the handshake pool; the check child was verified synchronously (measured: about 8 ms per attempt, 30 ms cold, on the kernel's main thread).

### Rules for step 3 (wiring), added by this review

1. `show`: check the password prompt, the grant and `appShow` again just before the window opens. Enforce `showRate` per app. Always finish within a time limit.
2. Call `refresh()` right after folding any grant or setting, and after sleep.
3. Run a timer for the pairing window: a waiting pair connection has no deadline of its own. Send `notifyPairEnded` before any `refresh()`.
4. Pairing order: `commit`, write `grant.app`, fold it, revoke the replaced grant, then `notifyPaired`. If `notifyPaired` returns false, revoke the new grant.
5. Raise the card asynchronously: a decision made inside `onCard` is lost.
6. Limit repeated `app.connected` and `app.refused` rows, following the two record settings.
7. Start the socket only after the log is folded and pending revokes are loaded.
8. `server()` returns null with no valid certificate. `onEvent` never throws.
9. A `requirement-failed` refusal never revokes or unpairs an app (it may be updating): it tries again.

Not checked by this review: real check children on macOS, whether the largest view fits the line limit once encrypted, and the app-side client.

### Rule for step 3 from the wrapper review (coordinator)

10. An app is told `shown` only after the window really came forward. The wrapper answers every small-window `raise` on stdin with `{"v":1,"t":"raised","window":"small","showId":"<ULID>","ok":true|false}`; the kernel answers `shown` and writes `app.shown` on `ok:true`, and `no-window` on `ok:false` or after its wait. The step 3 owner adds this line to the wrapper (`main.rs` `raise_window`) and the kernel together.
11. One real check on a Mac before release: hide Gnomon with Cmd-H, have an app show a session, and see that the window appears and the app in use keeps the keyboard. The builder could not produce the hidden state in a probe.

### Second review of the app socket: PASS once two small fixes land (failed spawn, late check)

The hello cap (10 a second, all programs together) lets a same-user program keep new sign-ins at `busy`. Accepted: such a program can already stop Gnomon or the app, and signed-in apps, approvals and revokes do not use the cap.

More rules for step 3:

12. `onEvent` handles append failures itself, async rejections included, and reports a lost `app.shown`.
13. Pass the abort signal through to `AppCheck.startAsync`.
14. Status says "too many connection attempts" when the hello cap is refusing, so the person knows why an app cannot connect.

## Step 3, switched on: the final verdicts (2026-12-25)

| Review | Rounds | Verdict |
|---|---|---|
| Aegis, security (the wiring, clocks, not-delivered grants, listen retries) | 3 | PASS. The two lows of the last round are fixed with tests |
| Kernel, independent | 2 | Approved; every should-fix and minor item is fixed |
| App kit, independent | 5 | An outside developer may receive it |
| Page code, independent | 3 | Approved for merge |
| Mika, the screens | 4 | Approved in both themes |

What only the real kernel showed, after the page had passed against a stand-in:

- The page called a method that does not exist for its window answers, and never asked for the `apps` feature.
- The first show arrived before the page listened.
- `status.apps.settings` had no values, so a changed setting looked unchanged. The daemon test rig now holds every status it reads to the contract.

What the kit reviews found: after the handshake the client still took plain lines as Gnomon's (TypeScript, then a narrower case in Swift). Both now read one shared list of bad lines.

Not proved by any test here, and needed before a release:

1. A real signed app and the signed helper: pair, sign in, show. The tests stand in for the check of which app is calling, and for the password.
2. On a Mac window: hide Gnomon with Cmd-H, have an app show a session, and see the app in use keep the keyboard; then end the small window's page and show again.
3. A sandboxed app over a running Gnomon. The sandbox exception was tested against a plain socket only.

Open: one failure of the gate E rehearsal ("a model that changes its name") in a full run, never seen again, cause unknown (T-2026-12-25-003).

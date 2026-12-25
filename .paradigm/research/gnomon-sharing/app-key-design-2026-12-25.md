(Proposed 2026-12-25 by Arky. Waits for Aegis, then the founder's signature on step 1.)

# The app key: build design

**Goal.** A paired Mac app (first: a-space) sees Gnomon's sessions live and can ask Gnomon to show one. Nothing else: it cannot send text, approve, or read transcripts. Leaves are not built (TD-2026-12-25-085) and nothing here depends on them.

**Cost to the person.** One password to connect an app, once. None after that, including restarts and app updates.

**How to read this.**
- Based on the code on `feat/sharing` at 6fc2b9ce. I read code and ran nothing.
- "Unconfirmed" marks what I could not check. Section 9 lists those points for Aegis.
- C/ = `packages/gnomon-contracts/src/`, K/ = `packages/gnomon/src/kernel/`, H/ = `packages/gnomon-helper/darwin/Sources/gnomon-helper/`.

**What changed from round 4**

| Change | Why |
|---|---|
| `title` is only a name the person typed | The GUI's derived title is the session's first message (`packages/gnomon-gui/src/core/store.ts:95`, `:1802-1815`), which is message text |
| The code check runs before and after the app signs | See section 2.2 |
| The grant is a root-signed row the password dialog shows | A forged kernel row then cannot create an app |
| Expiry is built now, default "never" | The founder rule says every lifetime can be changed; round 4 had reserved it |
| Spec section is §3.11, not §3.12 | §3.11 was for leaves |
| Tag is `8.4:app-link`, not `8.4:sharing` | Only the app half remains |

## 1. The contract move (`8.4:app-link`)

This moves `clientApiId` once. `kitId` does not change. Check `modAbiId` when building: `C/mod-abi.ts` imports `client-api.ts`.

### 1.1 Edits to existing files

| Place | Change |
|---|---|
| `C/principal.ts:16` | Add kind `app` |
| `C/ids.ts:118-131` | Add prefix `app: 'app:'`, so ids are `app:<ULID>` |
| `C/rpc.ts:35-43`, `:46-103`, `:120-133` | Add access column `app`, `false` on all 15 verbs |
| `C/rpc.ts:178-199` | Reserve `status.apps` (human class only, §3.11) |
| `C/rpc.ts:211` | Add hello feature `apps` |
| `C/rpc.ts:274` | `principal.kind` gains `app` by itself (it spreads the list) |
| `C/card.ts:23-67` | Add card kind `app-pair`; decisions `accept` and `reject` already exist (`:76`) |
| `C/voice-allowlist.ts` | `app-pair` is hand-only: voice never decides it |
| `C/refusal.ts:169` | Add `app-not-client` (AUTH, transport) |
| `C/refusal.ts:320-335` | Add `APP_REFUSAL_REASONS` (section 1.4) |
| `C/event.ts:77` | Add the tag to `RESERVATION_TAGS` |
| `C/event.ts:165-472` | Add the rows of section 1.3 to the kind table |
| `C/event.ts:476`, `:508` | Sensitivity and field labels: `grant.app` and `app.settings` are sensitive |
| `C/event.ts:683-687`, `:855-862`, `:868`, `:904` | Payload keys and optional keys, spread from `C/app.ts` |
| `C/event.ts:1855` | Send app kinds to `C/app.ts`, as rooms do |
| `C/client-api.ts:414-417` | Add an `apps` block: row shapes, settings with ranges, reasons, the `gui.show` notification, and the name `gnomon-app:v1` |
| `C/index.ts`, `schemas/*`, `schemas/client-api.ids.json`, `docs/specs/gnomon-client-api.md` | Export and regenerate |

Three kernel edits must ship in the same step, or the build fails or a door opens:

| Place | Change |
|---|---|
| `K/broker/classes.ts:24` | `'app-pair': { accept: 'root', reject: 'cached' }` (the table must cover every kind) |
| `K/identity/registry.ts:101` | Refuse `app` beside `peer` and `kernel`. Without this, a device row could sign in as an app |
| `K/socket/auth.ts:351`, `dispatch.ts:213-224`, `methods.ts:31` | Refuse `app` with `app-not-client`; add its class, refused everywhere |

Also add `app-pair` to `NEVER_STANDING_KINDS` (`K/broker/standing-grant.ts:49`) and `CLICK_ROOT_KINDS` (`K/identity/decision-batch.ts:213`).

### 1.2 New file `C/app.ts`

It holds the row checks, the settings, and the whole `gnomon-app:v1` protocol. The protocol has its own id, `APP_API_ID`, hashed from `APP_API_DESCRIPTOR` and pinned in `schemas/app-api.ids.json`. It freezes in the same release, but later protocol changes do not move `clientApiId`.

### 1.3 Rows and requests

| Kind | Payload | Notes |
|---|---|---|
| `grant.app` | `{appId, grant, sig: {signer, sig}, by}` | `grant` is the exact root-signed row below |
| `app.revoked` | `{appId, reason, by}` | `reason`: `human` or `replaced`; `by` is null for `replaced` |
| `app.shown` | `{appId, hsid}` | One per successful show |
| `app.settings` | `{scope, rev, values, by}` | The whole object for that scope; the latest row wins |
| `request.app.pair` | `{op, names?, show?, until?}` | `op`: `open` or `close`; the others only with `open` |
| `request.app.revoke` | `{appId}` | |
| `request.app.settings` | `{scope, base, set}` | `base` is the current rev, as in `K/config/prefs.ts:211` |

The root-signed grant, schema `gnomon-app-grant:v1`, closed keys:

| Field | Value |
|---|---|
| `appId` | `app:<ULID>` |
| `publicKey` | P-256, X9.63, 65 bytes, base64 (88 characters) |
| `teamId` | `^[A-Z0-9]{10}$` |
| `identifier` | 1 to 128 of `[A-Za-z0-9.-]` |
| `profile` | `developer-id` or `development` |
| `transport` | `local` |
| `scopes` | `['view']` or `['show', 'view']` |
| `names` | true or false |
| `until` | ISO time, or null for never |
| `cardId`, `createdAt` | As in other root rows |

Reserved and refused until built: transport `bridge`, profile `hardware-key`. `^bridge-paired` stays a name only.

`app.settings.scope` is one of `{kind: 'all'}`, `{kind: 'app', teamId, identifier}` or `{kind: 'repo', repoKey}`. App settings are keyed by identity, so they survive re-pairing.

`status.apps` (human only):
- `available`, or `{available: false, why}` with `why` one of `helper-too-old`, `no-root`, `platform`
- `pairing`: `{until, cardId?}` or null
- `apps[]`: `{appId, teamId, identifier, profile, scopes, names, until, pairedAt, lastSeenAt?, connected}`
- `settings`: every stored scope with its rev

`lastSeenAt` covers this kernel run only, so connecting writes no log row.

### 1.4 Refusals on the human's side

| Reason | Code | When |
|---|---|---|
| `app-pairing-busy` | BAD_REQUEST | A pairing is already open |
| `app-limit` | BAD_REQUEST | The paired-app limit is reached |
| `app-above-grant` | FORBIDDEN | A setting would give more than the grant allows; pair again |
| `app-unavailable` | UNSUPPORTED | The helper is too old, or there is no root key |

Existing `bad-params`, `stale-base`, `not-found` and `matrix` cover the rest. All three requests take only a human on a `gui` or `device` connection, routed like `K/socket/dispatch.ts:1079-1084`.

### 1.5 Retire the unserved room names?

**Yes, in this move.** Remove `room.post`, `room.read`, `request.room.post`, `gnomon_room_post` and `gnomon_room_read`.
- Nothing serves or writes them, and they have no payload check (`linked-sessions-contracts.test.ts:418-430`).
- They were held for leaves, which are cancelled. The id moves now anyway; removing them later would need its own signature.
- Places: `C/event.ts:158`, `:471-472`; `C/room.ts:33-34`, `:456`; `linked-sessions-contracts.test.ts:50-51`, `:418-430`; `linked-sessions-delta.ts:12`, `:28`; `.purpose:149`, `:1120`; spec `:74`, `:1281`.
- `room-fold.test.ts:104` and the GUI's `room.test.ts:563` use `room.post` as a row to ignore. They should still pass, as an unknown kind.

If the founder would rather keep the names, nothing else here changes.

## 2. The protocol `gnomon-app:v1`

### 2.1 Transport

- **Socket:** `~/.gnomon/app.sock`, mode 0600 in the 0700 home, through the existing `listenSocket` (`K/socket/server.ts:262`). It exists only while an app is paired or a pairing is open.
- **Frames:** one JSON object per line, JSON-RPC 2.0 with `"rpc": "gnomon-app:v1"`. The parser in `K/socket/rpc.ts` must take the tag as an option.
- **Inbound cap:** 16 KiB, always. An app never needs more.
- **Slow readers:** if unsent bytes pass 256 KiB, Gnomon holds updates and later sends one merged change. It never queues history.

### 2.2 Connecting

Two things are proven: the app holds the paired key, and the process is the signed app. The order matters.

1. The app connects and sends `hello`.
2. Gnomon passes the connection to a short-lived helper process, which makes **check A**: who is this process?
3. If A passes, Gnomon answers `hello` with a fresh nonce and its own signature.
4. The app sends `auth` (or `pair`), signed over that nonce.
5. The same helper process makes **check B**. It must see the same process id, process version and identity as A.
6. Only then does Gnomon send anything about sessions.

**Why two checks.** From what I know of macOS, the system reports whoever used the socket last. A hostile process could sign, then replace itself with the real a-space before a single check. Replacing itself changes the process version, so A and B would differ. Unconfirmed: probe P1 must show this.

| Message | From | Fields |
|---|---|---|
| `hello` | app | `protocols: ['gnomon-app:v1']`, `clientNonce`, `app: {version}` |
| result | Gnomon | `protocol, nonce, clientNonce, serverKeyId, serverPublicKey, serverCert, serverSig` |
| `auth` | app | `appId, sig` |
| result | Gnomon | `appId, scopes, names, limits: {batchMs, showPerMinute, maxSessions}, gnomonVersion` |

**Signatures.** New domains `gnomon:app-server:v1`, `gnomon:app-auth:v1` and `gnomon:app-pair:v1`, so none can be replayed on the main socket. Each covers the nonce, client nonce, server key id, socket path and protocol, following `C/rpc.ts:400-421`. The app's messages add the app id (`auth`) or public key (`pair`). Nonces are single use and last 30 s.

**Knowing it is really Gnomon.** Gnomon's own key can change at a restart. At pairing the app stores the helper's certifying key id, then checks `serverCert` against it on every connect (`K/identity/kernel-custody.ts:43-59`). A home without a certificate cannot pair a release app. A development home pins its kernel key instead.

### 2.3 Pairing

1. The person presses "Connect an app". Gnomon opens the socket and a two-minute window.
2. a-space makes a P-256 key in its own keychain, then sends `hello` and `pair {publicKey, sig}`.
3. After both checks, Gnomon raises one `app-pair` card and answers `{state: 'waiting'}`.
4. The person accepts with one password. The macOS dialog also names the app, team and access.
5. Gnomon writes `grant.app`, sends `paired {appId, serverPin}` and closes. a-space reconnects with `auth`, so there is only one way to reach data.

- **One at a time.** A second app gets `busy`. Cancelling frees the slot at once.
- **No unasked prompts.** Outside the window, `pair` gets `pairing-closed` and no card appears.
- **Other endings:** `pair.ended {why}` with `declined`, `cancelled`, `expired` or `failed`.
- **Pairing the same app again** replaces the old grant (`reason: 'replaced'`). Its settings and aliases stay.

### 2.4 The view

`view {}` returns the whole view, then changes follow on that connection.

| Field | Meaning |
|---|---|
| `alias` | `s_` and 26 characters; stable for this app |
| `project` | `{alias, label?}`; the label is the repo folder's name |
| `title?` | Only a name the person typed. Absent if there is none |
| `agent` | `claude` or `local`; the app must accept unknown values |
| `branch?` | Only for a repo session with a plain branch name |
| `state` | `working`, `waiting`, `idle`, `ended` |
| `changedAt` | When the state last changed |

- **Snapshot:** `{rev, at, truncated, sessions[]}`.
- **Change:** `view.changed {base, rev, truncated, set[], gone[]}`. If `base` is not the app's current rev, it asks for `view` again.
- **Full replacement:** `view.reset`, after a names or visibility setting changes.
- **States:** `waiting` means a card is pending; `working` means a turn is running. Both come from the supervisor (`supervisor.ts:4840-4845`, `local-session.ts:3407-3412`). A session that is starting or stopping shows as working.
- **Not in a repo:** the session still appears, with its folder's name and no branch.
- **Hidden sessions** are absent. So are loop sessions, by default.
- **Names off:** `label`, `title` and `branch` are left out, not blanked.
- **Never sent:** paths, card details, whether a session read outside text, cost, model, real ids, tokens or any message text.

**Aliases** are a keyed hash (HMAC-SHA256) of the app's team and identifier plus the real id. The key is 32 random bytes in `~/.gnomon/keys/`, which sessions cannot read. There is no table to keep, and aliases survive restarts and re-pairing. A session restarted from a checkpoint is a new session, so it gets a new alias.

### 2.5 Show

`show {alias}` returns `{shown: true}`. Gnomon opens or reuses a small window on that session.
- The window does not take keyboard focus, and no card is selected.
- The page ignores all input until a new pointer press inside it.
- If the window is already open, it changes session without reloading.

Refusals: `not-found`, `not-allowed`, `rate-limited {retryAfterMs}`, `password-open`, `no-window` (Gnomon is running without its app).

### 2.6 What happens when

| Situation | Gnomon | The app should |
|---|---|---|
| Different protocol version | `UNSUPPORTED no-shared-protocol`, with the versions it speaks | Say which side needs updating |
| Gnomon stops | `bye {why: 'stopping'}`, then closes | Mark its view as old; retry at 1, 2, 5, then every 10 s |
| Gnomon restarts | `bye {why: 'restarting'}` | Reconnect; aliases are the same |
| Gnomon crashes | The socket closes with no `bye` | Treat as stopped |
| No `app.sock` | Gnomon is closed, or no app is paired | Say so, and offer to open Gnomon |
| App updated | Nothing changes: the grant binds team and identifier, not the build | Nothing |
| App reinstalled, key kept | Works | Nothing |
| Key lost | `not-paired` | Forget its app id and ask to connect again (one password) |
| App signed by another team | `identity-changed`; the old grant is untouched | Connect again as a new app |
| Disconnected in Gnomon | `bye {why: 'revoked'}`, connections drop at once, next `auth` gets `not-paired` | Forget its app id |
| Expired | `bye {why: 'expired'}`, then `not-paired` | Ask to connect again |

**Revoke order:** end it in memory, close the connections, then write the row. If the write fails, the person is told it holds only until Gnomon restarts and should try again. `app.revoked` also joins the rows in `K/log/narrowing.ts` that count from any kernel key in the chain.

**Error codes, closed:** `BAD_REQUEST`, `UNSUPPORTED`, `AUTH`, `FORBIDDEN`, `NOT_FOUND`, `RATE_LIMITED`, `UNAVAILABLE`. Each carries `reason` and `next` (`retry`, `pair`, `update-app`, `update-gnomon`, `none`). Before check A passes, every failure is just `AUTH refused`.

## 3. What the person can change

**Where settings live.** `config.prefs` cannot hold them: it is display state the kernel must never act on (`K/config/prefs.ts:37-41`). They get the `app.settings` row and ship in the same steps as the features.

**Which setting wins.** Repo, then app, then global. None can exceed what the password approved: the grant is a ceiling. The person can narrow it and restore it freely, with no prompt.

| Setting | Default | Range | Global | Per app | Per repo |
|---|---|---|---|---|---|
| Apps may connect | on | on, off | yes | yes | |
| Show this repo's sessions | on | on, off | yes (for new repos) | | yes |
| Send names (project, session, branch) | on | on, off | yes | yes | yes |
| Include loop sessions | off | on, off | yes | | yes |
| App may ask to show a session | on | on, off | yes | yes | |
| "Show" opens | small window | small or main window | yes | yes | |
| Show requests a minute | 6 | 1 to 30 | yes | yes | |
| Keep ended sessions in view | 60 minutes | 0 to 24 hours | yes | yes | yes |
| Update pace | 250 ms | 100 ms to 5 s | yes | yes | |
| Sessions sent at most | 256 | 16 to 1024 | yes | yes | |
| Pairing lasts | until disconnected | 1 day to never | yes (new pairings) | shorten only | |
| Pairing window | 2 minutes | 1 to 10 | yes | | |
| Paired apps at most | 8 | 1 to 32 | yes | | |
| Connections per app | 2 | 1 to 8 | yes | | |
| Time allowed to sign in | 5 s | 2 to 30 s | yes | | |
| Keep Gnomon running while an app is connected | off | on, off | yes | | |

Ended sessions come from this kernel run only. After a restart the list starts with live sessions.

**Safety floors I would not make settings, for the founder to rule on**

| Floor | Reason |
|---|---|
| Connecting an app takes one password | Otherwise any program running as you could add itself |
| Both proofs, on every connection | The key alone can be copied; the signature alone can be borrowed |
| An app can never send text, approve, or read messages | That would be a different product and a new protocol version |
| Hidden sessions never appear | Hiding is already the person's explicit choice |
| Show never takes the keyboard, and is refused during a password prompt | Keys typed in a-space could otherwise land in Gnomon, or a password in the wrong place |
| Disconnecting is immediate and needs no password | Turning access off must always be easy |
| Release Gnomon accepts only notarised-style builds (Developer ID, hardened runtime, no debug entitlement) | A debuggable app can be taken over. Development builds use a development Gnomon |
| Connecting, disconnecting, settings and shows are logged | It is the only record of what an app was allowed |
| 16 KiB inbound messages and the upper ends of the ranges | They protect Gnomon's speed. The person can move freely below them |

## 4. Screens (for Luna and Mika)

All of this lives in one Settings section, "Connected apps". Confirm the design system with `atelier system which` first.

**A. Nothing connected.** One sentence: "Let another app on this Mac see which sessions are running." One button: Connect an app. If the helper is too old: "Update Gnomon to connect apps", with no button.

**B. Connect an app.** Opens in place.
- Before anything starts, two choices, already on: "Include names of projects, sessions and branches" and "Let it ask Gnomon to show a session". Under the first: "Names can reveal client work. You can turn this off now or later."
- Then "Waiting for an app. In a-space, choose Connect to Gnomon", with the time left and Cancel.

**C. The card.** The person is deciding whether this is really their app.
- The app's identifier and signing team, both verified. "Signed by the same team as Gnomon" when true.
- Two short lists. "It can see": sessions, their state, and names if included. "It can never": read messages, send text, approve anything.
- Accept and Not now. The app's own claimed name is not shown, because nothing verifies it.

**D. Connected apps.** One row per app: identifier, connected now or last seen, and Disconnect. Disconnect acts at once, with no confirmation, and says "a-space is disconnected. Connecting it again takes your password."

**E. What an app can see.** Opened from the row.
- The live list exactly as that app receives it, built by the same kernel code, so it cannot drift.
- That app's settings, then projects with a "shown" and a "names" switch each.
- The limits from section 3, under "Limits and timing".

**F. The small session window.** One session, compact. Until a press it says "Click to use this window" and looks inactive. It then behaves as the normal session view.

**G. In each repo's settings.** "Shown in connected apps" and "Include names".

| Journey | Presses | Passwords |
|---|---|---|
| Connect an app | 3 (Connect in Gnomon, Connect in a-space, Accept) | 1 |
| Cancel, or let it time out | 1 or 0 | 0 |
| Press Not now on the card | 1 | 0 |
| Daily use, restarts, app updates | 0 | 0 |
| Show a session | 1 in a-space, 1 in Gnomon to start typing | 0 |
| Change any setting within the grant | 1 | 0 |
| Turn names on when paired without them | 3 | 1 |
| Disconnect | 1 | 0 |
| Connect again after a lost key or expiry | 3 | 1 |

**Not now** must send `request.app.pair {op: 'close'}`, which expires the card with no signature. A signed `reject` could cost a password when nothing is unlocked, because the helper never lets a click decide a root card.

**After "show":** approving something in the small window costs what it costs in the main one. Its launch token is app-bound, the same way (`K/web/endpoint.ts:338-352`).

## 5. Build steps

Every step leaves the suite green. Nothing reaches the person until step 3.

| Step | Work | Needs | Moves id / signature | New helper |
|---|---|---|---|---|
| 0 | Three probes | | | |
| 1 | Contracts and the three closed doors | 0 | **Moves `clientApiId`; founder signs** | |
| 2a | Helper 1.13.0 and its kernel mirror | 1 | | **Yes** |
| 2b | `packages/gnomon-app` | 1 | | |
| 2c | Grants and settings | 1 | | |
| 2d | The view | 1 | | |
| 2e | App socket and protocol | 1 | | |
| 2f | Sandbox deny | 1 | | |
| 3 | Wiring, one owner | 2a, 2c, 2d, 2e, 2f | | |
| 4a | Screens A to E and G | 3 | | |
| 4b | Small window | 3 | | |
| 5 | Signed release, then real pairing with a-space | all | Founder publishes | Ships 1.13.0 |

2a to 2f run in parallel, as do 4a and 4b. Step 2b alone unblocks a-space.

### Step 0: probes, before the signature

- **P1, helper check.** Can Node hand an accepted connection to a new process while keeping it usable itself? Do checks A and B catch the swap in section 2.2? How long does each take on the real a-space bundle? The connect target is 300 ms; nothing is measured.
- **P2, window.** Can the wrapper bring a window forward without taking the keyboard? The window library's normal "show" may take it, so a direct AppKit call may be needed.
- **P3, sandbox.** Can a session connect to a socket in `~/.gnomon` today?

If P1 fails, stop: the design needs another way to identify the app.

### File plan

| Step | Files |
|---|---|
| 1 | Section 1.1, new `C/app.ts`, new `test/app-link-contracts.test.ts` and `app-link-delta.ts`, `portal.yaml`, spec |
| 2a | New `H/AppIdentity.swift`; `H/main.swift`, `Server.swift`, `Protocol.swift` (`:54`, `:339`, `:640`); `K/identity/decision-batch.ts` (`:33`, `:64`, `:329`, `:450`); `K/identity/helper.ts:64`; shared vectors; new `K/identity/app-identity.ts` |
| 2b | New `packages/gnomon-app/*`; root build and test scripts |
| 2c | New `K/apps/grants.ts`, `settings.ts`, `pairing.ts`; `K/log/narrowing.ts` |
| 2d | New `K/apps/view.ts`, `alias.ts`; one read-only list method in `supervisor.ts` and `local-session.ts` |
| 2e | New `K/apps/socket.ts`, `protocol.ts`; `K/lifecycle/endpoint.ts`, `K/socket/rpc.ts`, `server.ts` |
| 2f | `packages/gnomon/src/platform/darwin/session-sbpl.ts` (new profile version) and its fixed outputs |
| 3 | `K/lifecycle/daemon.ts`, `K/socket/dispatch.ts`, `log-append.ts:57-85`, `K/broker/broker.ts` (one read: is a password prompt open), `K/socket/auth.ts:102` |
| 4a | New `packages/gnomon-gui/src/core/apps.ts`, `ui/apps-panel.ts`; `settings-sheet.ts`, `render.ts:711` and `:945`; bundle rebuild |
| 4b | `packages/gnomon-wrapper/src/main.rs`, `contract.rs`; `packages/gnomon/src/cli/launch-tty.ts:306`; `packages/gnomon-gui/src/core/launch.ts`; new `ui/session-window.ts` |

**Helper details (2a).**
- A new mode, `gnomon-helper app-check`, takes the connection as fd 3, answers check A, then check B, and exits. It never reads the connection.
- The long-lived helper cannot do this: it receives fd 3 only when it starts (`K/identity/helper.ts:387-395`).
- It answers only the verified kernel, using the existing caller check.
- It reuses the wrapper check's rules: strict validity, no ad-hoc signature, hardened runtime, no debug entitlement, no library-injection entitlements (`H/WrapperIdentity.swift:82-99`). The team comes from the signature, and the signer must be Developer ID.
- A development helper also accepts team-signed development builds. Ad-hoc is never accepted.
- The new row table signs exactly one `gnomon-app-grant:v1` row. The dialog reads, for example, "connect app com.example.app (team ABCDE12345): see sessions with names, ask to show".

**Showing a session (4b).** The kernel sends a new channel line, `{t: 'show', hsid, ...}`. It includes launch fields only when no small window is open. If one is, the kernel sends that page `gui.show {hsid}` and the wrapper only raises the window. An older wrapper ignores an unknown line safely (`main.rs:202`).

### Tests

| Step | Must prove |
|---|---|
| 1 | The id moves by exactly the listed names. A device row of kind `app` is refused. All 15 verbs refuse `app`. The retired names are gone |
| 2a | Refused: ad-hoc, wrong team, debug entitlement, no hardened runtime, injection entitlements, process swapped between A and B, dead process, caller that is not the kernel. A second or altered row is refused before any prompt. Swift and TypeScript agree on the shared vectors |
| 2b | Every fixture passes its schema; every bad fixture fails; the package has no dependencies |
| 2c | A forged or unsigned grant gives nothing. Revoke survives a restart. No setting exceeds the grant. Expiry works across a clock change |
| 2d | A session with a secret in its first message, path and card text leaks none of it. Hidden and loop sessions are absent. Names off removes all three fields. The same alias after a restart; different aliases for two apps |
| 2e | Hostile apps, below |
| 2f | A real session cannot connect to `app.sock`, guarded or not |
| 3 | The socket appears and disappears with pairing. Revoke drops a live connection. An app alone does not keep Gnomon running. The permission path never calls `K/apps/` |
| 4a | Prompt counts match section 4. Screen E equals the bytes the app received |
| 4b | Typing in another app during show reaches only that app. Enter does nothing before a press. Show is refused while a password dialog is open |

**Hostile apps (2e)**
- Asks to pair with no window open, or while another is pairing: no card.
- Has the right signature and wrong key, or the right key and wrong signature.
- Replays a recorded sign-in, or uses a main-socket signature here, and the reverse.
- Asks for `view` or `show` before signing in, or calls a main-socket verb.
- Connects and says nothing; opens many connections; floods; sends oversized or broken frames.
- Stops reading: memory stays flat, and it later gets one merged change.
- Guesses aliases, or uses another app's alias: both get the same `not-found`.
- Calls `show` in a loop.
- Is revoked with a request in flight: no data after the revoke.

## 6. What a-space needs first

`@a-company/gnomon-app` 1.0.0, from step 2b. It has its own version (not in the Gnomon lockstep) and no dependencies. Its content is generated from `C/app.ts`, because the contracts package is private. The founder publishes it; until then a-space can use a packed file.

| Part | Content |
|---|---|
| Types and checks | Every message, plus `validate` functions |
| JSON Schemas | For a-space's native code, whatever language it uses |
| Signing vectors | Fixed inputs and exact bytes for the three signatures, and one certificate check |
| Fixtures | Recorded conversations: first pairing; reconnect; ten sessions changing state; names off; show and each refusal; stop, restart and crash; revoked; expired; version mismatch; a missed change |
| `gnomon-app-replay` | Serves a fixture on a socket path you give it. It never uses `~/.gnomon` and holds no real key |

**What a-space must do**
- Connect from its main signed process, not a plugin or web helper. Those have other identities.
- Keep its key in the keychain, usable without a prompt.
- Take the socket path as a setting for development.
- Tolerate unknown `agent` values and extra fields.
- **Not use Apple's App Sandbox** without an exception for this path, or it cannot reach the socket. I have not checked a-space's setup.

a-space can build everything against fixtures. Real pairing needs step 5, or a development Gnomon with a development helper.

## 7. Questions for the founder

1. **Send names by default?** They make a-space useful but can reveal client work. The connect screen says so and offers off. **Default: on.**
2. **Should new repos appear in connected apps by themselves?** The alternative is a press for each new repo. **Default: yes.**
3. **Do you accept the safety floors in section 3 as fixed?** You asked for every limit to be changeable, so these are exceptions only you can allow. **Default: yes, all nine.**
4. **Retire the five unused room names in this move?** **Default: yes.**

## 8. Gates, speed and risks

**Gates**

| Gate | Check |
|---|---|
| `^app-paired` | A root-signed, unrevoked, unexpired grant; both signatures; checks A and B agree and match the grant |
| `^app-scope` | The grant holds the scope, and no setting has narrowed it away |

- `hello` needs check A. `pair` needs checks A and B and an open window. `view` and `show` need both gates.
- The three `request.app.*` requests need a human on a `gui` or `device` connection. Accepting the card also needs a password and the root key.

**Speed targets, none measured**

| Operation | Target |
|---|---|
| Connect | 300 ms |
| Change reaches the app | Within one 250 ms batch |
| Building the view | 5 ms for 256 sessions, from memory |
| Permission requests | No added work |

**Risks**
- P1 or P2 fails. That is why they come before the signature.
- a-space itself is taken over. The attacker then sees session names and states, and can open the small window. It cannot act.
- Wide reach. Direct and total dependents by ripple: `#gnomon-contracts` 130/204, `#supervisor` 37/174, `#identity` 35/195, `#approval-broker` 35/157, `#socket` 30/180. Step 1 needs the full suite.
- Step 1 freezes the protocol before a-space has used it. Building a-space's fixture view before the release would catch mistakes cheaply.

## 9. For Aegis: not confirmed

1. macOS reports the last user of a socket, and a program swap changes the process version (P1).
2. Node can share an accepted connection with a child process and keep using it (P1).
3. Sessions can reach `~/.gnomon` sockets today. The profile starts with "allow" and I found no rule for this path (`session-sbpl.ts:403-468`). If so, `gnomon.sock` deserves the same look.
4. A window can come forward without the keyboard (P2).
5. How the broker hands the extra row's signature to the card's effect. I saw it collected (`broker.ts:1085-1086`), not delivered.
6. Whether the app-bound token is right for a window another app can open. I chose it so approvals cost no more there.
7. Whether team and identifier on the card are enough, without a matching code in both apps. I left the code out because both values are verified.

# Probe results (2026-12-25, macOS 15.7.3)

**P1, peer identity: works, with one trap.** 24 connections through Node 26.0.0 and a small C check reading `LOCAL_PEERTOKEN` on fd 3.
- In all 18 swap attempts (exec, exec then write, fork then write) check B alone reported the genuine program, so one check at the end is fooled. A and B differed every time, in process id or process version. The 6 honest connections matched.
- Trap: after a `net.Socket` is passed in `stdio`, Node stops reading it in the parent. `socket.resume()` after the spawn restores it (12 of 12). Passing the descriptor number also works but uses a private field.
- Starting the check took 2 to 6 ms and the second check under 1 ms. **Not measured:** the code signature check itself, on a real a-space bundle, and the shipped Node version.

**P3, sessions and sockets: yes, by design.** Sessions reach `gnomon.sock` for the kernel's own tools (`session-sandbox.test.ts:161`; guarded sessions by `session-sbpl.ts:210-214`), and sign-in protects it. `app.sock` needs its own deny in the un-guarded profile.

**P2, a window without the keyboard: works in a bare test app.** `orderFrontRegardless` put the window on top of every normal window; the app in use stayed frontmost and kept the keyboard. `makeKeyAndOrderFront` left it behind another window. One run each. **Not tested:** the same call inside Gnomon's real wrapper and its window library; step 4b must test that.

**P1b, a borrowed connection: the attack works.** A hostile program connects, starts the genuine app with that socket as stdin and stdout, and writes every message itself. If the app reads, polls or prints there, checks A and B both name the genuine app with one process id and version: fooled in 9 of 9. Only an app that never touched the socket was told apart (3 of 3). So checks A and B do not prove who wrote the bytes. Aegis's B1 (a code shown in both apps) and M1 (encryption bound to the app's key) are both needed. Review: `aegis-app-key-2026-12-25.md`.

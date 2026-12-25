(Proposed 2026-12-25 by Arky, reviewed twice by Aegis. The section "Changes from Aegis's re-check" wins. Waits for the founder's approval of step 1.)

# The app key: build design

**Goal.** A paired Mac app (the first one is built elsewhere) sees Gnomon's sessions live and can ask Gnomon to show one. It cannot send text, approve, or read transcripts. Leaves are not built (TD-2026-12-25-085), and nothing here depends on them.

**Cost to the person.** One password to connect an app, once. None after that, including restarts and app updates.

**How to read this.**
- Based on the code on `feat/sharing`. I read code; the coordinator ran the probes at the end.
- "Unconfirmed" marks what nobody has checked yet.
- C/ = `packages/gnomon-contracts/src/`, K/ = `packages/gnomon/src/kernel/`, H/ = `packages/gnomon-helper/darwin/Sources/gnomon-helper/`.

## 1. The contract move (`8.4:app-link`)

This moves `clientApiId` once. `kitId` does not change. Check `modAbiId` when building, because `C/mod-abi.ts` imports `client-api.ts`. The spec section is §3.11 `#app-link`.

### 1.1 Edits to existing files

| Place | Change |
|---|---|
| `C/principal.ts:16` | Add kind `app` |
| `C/ids.ts:118-131` | Add prefix `app: 'app:'`, so ids are `app:<ULID>` |
| `C/rpc.ts:35-43`, `:46-103`, `:120-133` | Add access column `app`, `false` on all 15 verbs |
| `C/rpc.ts:178-199` | Reserve `status.apps` (human class only) |
| `C/rpc.ts:211` | Add hello feature `apps` |
| `C/card.ts:23-67` | Add card kind `app-pair` with the existing decisions `accept` and `reject` |
| `C/voice-allowlist.ts` | `app-pair` is hand-only |
| `C/refusal.ts:169`, `:320-335` | Add `app-not-client` (AUTH, transport) and `APP_REFUSAL_REASONS` (section 1.4) |
| `C/event.ts:77` | Add the tag to `RESERVATION_TAGS` |
| `C/event.ts:165-472`, `:683-687`, `:855-862`, `:868`, `:904` | Rows, payload keys and optional keys, spread from `C/app.ts` |
| `C/event.ts:476`, `:508` | `grant.app`, `app.settings` and `app.refused` are sensitive |
| `C/event.ts:1855` | Send app kinds to `C/app.ts`, as rooms do |
| `C/client-api.ts:414-417` | Add an `apps` block: rows, settings with both ranges, reasons, the `gui.show` notification, the name `gnomon-app:v1` |
| `C/index.ts`, `schemas/*`, `docs/specs/gnomon-client-api.md` | Export and regenerate |

These kernel edits ship in the same step, or the build fails or a door opens:

| Place | Change |
|---|---|
| `K/broker/classes.ts:24` | `'app-pair': { accept: 'root', reject: 'cached' }` |
| `K/broker/standing-grant.ts:49`, `K/identity/decision-batch.ts:213` | Add `app-pair` to `NEVER_STANDING_KINDS` and `CLICK_ROOT_KINDS` |
| `K/identity/registry.ts:101` | Refuse `app` beside `peer` and `kernel`, so a device row cannot sign in as an app |
| `K/socket/auth.ts:351`, `dispatch.ts:213-224`, `methods.ts:31` | Refuse `app` with `app-not-client` |

### 1.2 New file `C/app.ts`

It holds the row checks, the settings, and the messages and signed byte layouts of `gnomon-app:v1`. The protocol has its own id, `APP_API_ID`, hashed from `APP_API_DESCRIPTOR` and pinned in `schemas/app-api.ids.json`. Later protocol changes do not move `clientApiId`. The contracts package may not use `node:crypto` (`C/ids.ts:6`), so channel code lives elsewhere (section 2.4).

### 1.3 Rows and requests

| Kind | Payload | Notes |
|---|---|---|
| `grant.app` | `{appId, grant, sig: {signer, sig}, by}` | `grant` is the exact root-signed row below |
| `app.revoked` | `{appId, reason, by}` | `human` or `replaced`; `by` is null for `replaced` |
| `app.connected` | `{appId, cdhash, version?}` | First connection of each kernel run, and when the build changes. `version` comes from the signed bundle, not from the app's messages |
| `app.refused` | `{appId, why}` | Written only when the key's signature was valid. `wrong-program`, `program-changed` or `development`; at most one a minute per app |
| `app.shown` | `{appId, hsid}` | One per successful show |
| `app.settings` | `{scope, rev, values, by}` | The whole object for that scope |
| `request.app.pair` | `{op, names?, show?, until?}` | `op`: `open` or `close`; the others only with `open` |
| `request.app.revoke` | `{appId}` | |
| `request.app.settings` | `{scope, base, set}` | `base` is the current rev, as in `K/config/prefs.ts:211` |
| `request.app.window` | `{op, hsid, showId?}` | From a Gnomon page. `shown` or `in-use` answers a show; `open-main` is the "Open in Gnomon" press |

**The root-signed grant**, schema `gnomon-app-grant:v1`, closed keys:

| Field | Value |
|---|---|
| `appId` | `app:<ULID>` |
| `publicKey` | P-256, X9.63, 65 bytes, base64 (88 characters) |
| `binding` | `{kind: 'code-signature', teamId, identifier, profile}` |
| `transport` | `local` |
| `scopes` | `['view']` or `['show', 'view']` |
| `names` | Sorted subset of `['branch', 'project', 'title']`; `[]` sends no names |
| `until` | ISO time, or null for never |
| `cardId`, `createdAt` | As in other root rows |

- `teamId` is `^[A-Z0-9]{10}$`. `identifier` is 1 to 128 of `[A-Za-z0-9.-]`. `profile` is `developer-id` or `development`.
- Reserved and refused until built: binding kind `hardware-key`, transport `bridge`, and the gate name `^bridge-paired`.
- `app.settings.scope` is `{kind: 'all'}`, `{kind: 'app', teamId, identifier}` or `{kind: 'repo', repoKey}`. App settings follow the identity, so they survive pairing again.

**Rules for reading the log**

| Rule | Why |
|---|---|
| Only the first `grant.app` row for an `appId` counts, and each `cardId` works once | A copied row cannot make a second grant |
| Once revoked, an `appId` stays revoked, whatever the row order | The existing standing-grant book revives a repeated grant (`K/broker/standing-grant.ts:117-121`); this one must not |
| Only the newest grant for a team and identifier is live | Pairing again leaves one key |
| `app.revoked` counts from any key in the chain (`K/log/narrowing.ts`), and is anchored at once | A forged one can only cut access |
| `app.settings` from a kernel key applies whole. From any other key in the chain, only the values that narrow apply | A repo hidden during a run without a certificate stays hidden |
| An unreadable or unknown value counts as its narrowest value | |
| Expiry uses the later of the clock and the log's last time (`K/log/kernel-log.ts:745`) | Turning the clock back does not revive a grant |

"Narrower" means less access, a smaller number, a slower pace, a longer press delay, or logging on.

**`status.apps`** (human only)
- `available`, or `{available: false, why}` with `helper-too-old`, `no-root`, `no-certificate` or `platform`
- `pairing`: `{until, triesLeft, cardId?}` or null
- `apps[]`: `{appId, binding, scopes, names, until, pairedAt, lastSeenAt?, connected, lastRefused?, revokePending?}`
- `settings`: every stored scope with its rev

### 1.4 Refusals on the human's side

| Reason | Code | When |
|---|---|---|
| `app-pairing-busy` | BAD_REQUEST | A pairing is already open |
| `app-limit` | BAD_REQUEST | The paired-app limit is reached |
| `app-above-grant` | FORBIDDEN | A setting would give more than the grant allows; pair again |
| `app-unavailable` | UNSUPPORTED | See `status.apps.why` |
| `app-window` | FORBIDDEN | A page an app opened tried to approve or change something |

`bad-params`, `stale-base`, `not-found` and `matrix` cover the rest. All four requests take only a human on a `gui` or `device` connection, routed like `K/socket/dispatch.ts:1079-1084`.

### 1.5 Retired names

The same move removes `room.post`, `room.read`, `request.room.post`, `gnomon_room_post` and `gnomon_room_read`. They were held for leaves, and nothing serves or writes them.
- Places: `C/event.ts:158`, `:471-472`; `C/room.ts:33-34`, `:456`; `linked-sessions-contracts.test.ts:50-51`, `:418-430`; `linked-sessions-delta.ts:12`, `:28`; `.purpose:149`, `:1120`; spec `:74`, `:1281`.
- `room-fold.test.ts:104` and the GUI's `room.test.ts:563` use `room.post` as a row to ignore, and should still pass.

## 2. The protocol `gnomon-app:v1`

### 2.1 Transport

- **Socket:** `~/.gnomon/app.sock`, mode 0600 in the 0700 home, through `listenSocket` (`K/socket/server.ts:262`). It exists only while an app is paired or a pairing is open.
- **Handshake frames:** one JSON-RPC 2.0 object per line, tagged `"rpc": "gnomon-app:v1"`. The parser in `K/socket/rpc.ts` takes the tag as an option.
- **After the handshake:** each line is one encrypted frame (section 2.3) holding the same JSON.
- **Line limits, as sent:** 16 KiB to Gnomon, 4 MiB to the app. Gnomon shortens the view to fit and sets `truncated`.
- **Slow readers:** past 256 KiB unsent, Gnomon holds updates and later sends one merged change. It encrypts a frame only when it hands it to the socket, so the counters stay in order.

### 2.2 The handshake

`hello`, then check A, then Gnomon's signed answer, then the app's signed answer, then check B. Nothing about sessions is sent before B passes. All base64 is standard, with padding.

| Step | Message | Fields |
|---|---|---|
| 1 | app: `hello` | `protocols: ['gnomon-app:v1']`, `mode: 'auth' or 'pair'`, `commit` |
| 2 | Gnomon: result | `protocol, serverEphemeral, serverKeyId, server, serverSig` |
| 3 | app: `auth` or `pair` | `clientEphemeral, sig`, and `appId` (auth) or `publicKey` (pair) |
| 4 | Gnomon: result, encrypted | auth: `{appId, scopes, names, limits: {batchMs, showPerMinute, maxSessions}, gnomonVersion}`; pair: `{state: 'waiting'}` |

`server` is `{cert, sig, certKey}` from the kernel's certificate, or `{publicKey}` in a development home without one.

**Exact values.** Lines are joined with `\n`, UTF-8, with no final newline. Every field is checked against its pattern first, so none can contain a newline.

| Name | Definition |
|---|---|
| Ephemeral keys | One new P-256 key pair per side per connection; public half X9.63, base64 |
| `subject` | `appId` for auth, the base64 `publicKey` for pair |
| `commit` | base64 SHA-256 of: `gnomon:app-commit:v1`, mode, clientEphemeral, subject |
| `pin` | `cert:sha256:<hex of certKey>`, or `kernel:<serverKeyId>` without a certificate |
| `S` | `gnomon:app-server:v1`, protocol, offered protocols joined by `,`, mode, commit, serverEphemeral, serverKeyId, pin |
| `serverSig` | Ed25519 by the kernel key over `S` |
| `A` | `gnomon:app-auth:v1` or `gnomon:app-pair:v1`, hex SHA-256 of `S`, clientEphemeral, subject |
| `sig` | ECDSA P-256 with SHA-256, DER, by the app's key over `A` |

**What each side checks**
- **Gnomon, after step 3:** the commit matches, the ephemeral key is a valid point, and the signature is good. Between A and B it accepts exactly one frame; any other byte closes the connection.
- **The app, before step 3:** the certificate is signed by `certKey`, names `serverKeyId`, and has not expired; `serverSig` is good; and `pin` equals the one stored at pairing.
- **Each handshake** is used once and must finish within the sign-in time.
- The socket path is not signed. The stored pin already names the Gnomon, and a relay at another path learns nothing.

**The certificate must be renewed.** It lasts 24 hours (`H/KernelCert.swift:23`), and the only request I found is at start (`K/lifecycle/daemon.ts:600`). The app link asks the helper for a new one when under an hour remains, and keeps it in memory. Unconfirmed: that the helper grants a second one in a run (probe P5).

### 2.3 The encrypted channel

It uses only P-256, Ed25519, SHA-256, HKDF and AES-256-GCM. Node's `crypto` and Apple's CryptoKit both provide all five.

| Part | Definition |
|---|---|
| Shared secret | P-256 ECDH of the two ephemeral keys; the 32-byte x coordinate |
| Salt | SHA-256 of `A` |
| Keys | HKDF-SHA256, 32 bytes each, info `gnomon:app-keys:v1\napp-to-gnomon` and `gnomon:app-keys:v1\ngnomon-to-app` |
| Pairing code | HKDF-SHA256, 8 bytes, info `gnomon:app-keys:v1\ncode`; read as a big-endian number, modulo 1,000,000, shown as six digits |
| Frame | base64 of ciphertext then 16-byte tag, then a newline; no extra authenticated data |
| Nonce | Four zero bytes, then an 8-byte big-endian counter from 0, one counter per direction; never sent |
| Failure | A frame that does not open closes the connection. So does reaching 2^32 frames |

| Attack | What stops it |
|---|---|
| Borrowed connection on `auth`: the attacker writes while the real app holds the socket | It has no app key, so no valid `sig` |
| Borrowed connection on `pair`, with the attacker's own key | The code. The card shows a code the app does not |
| Trying keys until the code matches | `commit` fixes the ephemeral key and the app key before Gnomon answers |
| Reconnecting until the code matches | Five tries per window: at most a 5 in 1,000,000 chance |
| Relay during pairing, or a fake Gnomon | The code covers both ephemeral keys, both identities and the pin |
| Relay after pairing | The app checks the pin; both signatures cover the ephemeral keys; the relay sees only ciphertext |
| Keeping a copy of the connection to read or inject | Encryption; an injected or changed frame closes it |
| Replaying, reordering or dropping frames | The counters |
| Replaying a whole sign-in | New ephemeral keys each time |
| Offering an older protocol | `S` covers what the app offered |
| Using a signature from the main socket here, or the reverse | Different first lines |
| Stealing a long-term key later to read old traffic | The ephemeral keys are gone |

**Not stopped:**
- A relay can block traffic and see message sizes and timing.
- A program can draw a fake window of the app showing its own code.
- A person can accept without comparing.
- Code running inside the app is the app.

**Errors.** Until step 4, errors are plain and prove nothing. The app may show them but never changes stored state because of one. From step 4 they are encrypted. The app forgets its id only on an encrypted `not-paired`.

### 2.4 One channel, two implementations

- `K/apps/channel.ts` uses only `node:crypto` and the layouts in `C/app.ts`. The npm package ships the same file.
- `AppChannel.swift` uses only CryptoKit. It is the independent check: both must match the same fixed vectors, byte for byte.

### 2.5 Which program is it? Checks A and B

**Keep both, with B reduced to a comparison.**

| Check | When | What it does | Cost |
|---|---|---|---|
| A | After `hello` | Full code-signature check; returns process id and version, team, identifier, profile, build | 2 to 6 ms to start; signature check not measured |
| B | After step 3 | Reads process id and version again; both must equal A's | Under 1 ms |

- **What they give:** the verified name and team on the card, and refusal of a stolen key used from another program.
- **What they do not give:** proof of who wrote the bytes. The channel does that.
- **Why not one check?** A single check at the end was fooled by every swap (18 of 18), and the app cannot prevent that. With both, only the borrowed connection remains, and it fails if the app never touches an inherited socket (3 of 3).
- **Why not none?** A copied key would then work from any program, and the card would have no verified name.
- After step 3, Gnomon compares A's result with the grant's `binding`.

### 2.6 Pairing

1. The person presses "Connect an app". Gnomon opens the socket and a two-minute window.
2. The app makes a P-256 key in its keychain and runs the handshake in `pair` mode.
3. After check B, Gnomon raises one `app-pair` card and answers `waiting`. Both sides work out the code themselves; it is never sent.
4. The app shows the code. The card shows the code, identifier, team, profile, access and expiry.
5. The person accepts with one password. The macOS dialog names the app, team and access.
6. Gnomon writes `grant.app`, sends `paired {appId}` and closes. The app stores the app id and the pin, then reconnects with `auth`.

- **Tries:** each `pair` hello Gnomon answers uses one. At the limit the window closes and says something else may be trying to connect.
- **One card at a time.** A second app gets `busy` and shows no code. Cancelling frees the slot at once.
- **One attempt per press.** The app never retries pairing by itself.
- **Outside the window,** `pair` gets `pairing-closed` and no card appears.
- **Other endings:** `pair.ended {why}` with `declined`, `cancelled`, `expired` or `failed`.
- **Pairing the same app again** replaces the old grant. Its settings and aliases stay.
- **A development home without a certificate** pins the kernel key, so a changed key means pairing again.

### 2.7 The view

`view {}` returns the whole view, then changes follow on that connection.

| Field | Meaning |
|---|---|
| `alias` | `s_` and 26 characters; stable for this app |
| `project` | `{alias, label?}`; the label is the repo folder's name |
| `title?` | Only a name the person typed. The GUI's derived title is the first message, so it is never sent (`packages/gnomon-gui/src/core/store.ts:95`) |
| `agent` | `claude` or `local`; the app must accept unknown values |
| `branch?` | Only a plain branch name (`C/room.ts:119`) |
| `state` | `working`, `waiting`, `idle`, `ended` |
| `changedAt` | When the state last changed |

- **Snapshot:** `{rev, at, truncated, sessions[]}`. **Change:** `view.changed {base, rev, truncated, set[], gone[]}`. If `base` is not the app's rev, it asks again. **Replacement:** `view.reset`.
- **States:** `waiting` means a card is pending; `working` means a turn is running, or the session is starting or stopping (`supervisor.ts:4840-4845`, `local-session.ts:3407-3412`).
- **Not in a repo:** the session appears with its folder's name and no branch.
- **Left out by default:** hidden repos, loop sessions, and sessions removed from the sidebar.
- **Names turned off** are missing, not blank.
- **Folder names** are cleaned of control and direction characters and cut to 80. Titles, labels and branches are untrusted text: another program or a cloned repo can choose some of them.
- **Never sent:** paths, card details, whether a session read outside text, cost, model, real ids, tokens or message text.

**A hidden session leaves no trace**
- Filtering comes before `rev`, `truncated` and the session limit.
- A project whose sessions are all hidden is not sent.
- `gone` and `view.reset` never say why.
- Hidden, foreign and made-up aliases get the same answer, by the same code path and at the same rate cost.

**Aliases** are HMAC-SHA256 of the app's team, identifier and the real id. The key is 32 random bytes in `~/.gnomon/keys/`, which sessions cannot read. They survive restarts and pairing again. A session restarted from a checkpoint gets a new one.

### 2.8 Show

`show {alias}` returns `{shown: true}`. Gnomon opens or reuses a small window on that session.

- **No keyboard focus,** and no card selected.
- **Never swapped under the person.** A window that is active or holds a draft stays as it is, and the app gets `in-use`. The page decides, so there is no gap between the check and the swap. This also applies to the main window.
- **After every swap** input is ignored until a new press. That press is swallowed, then nothing counts for 500 ms, and the second press of a double click is refused.
- **Cards say "Open in Gnomon" instead of Allow.** An app could draw its own picture over an Allow button, and Gnomon cannot detect that. This button works on the first press, because it only brings up the main window.
- **The kernel enforces it.** The launch is marked "opened by an app" (`K/web/endpoint.ts:352`), and the mark survives a page resume. Such a page can show its session, send text to it, stop it and deny. Any other card decision or request gets `app-window`.

Refusals: `not-found`, `not-allowed`, `in-use`, `rate-limited {retryAfterMs}`, `password-open`, `no-window` (no Gnomon app, or no answer from the page in 2 s).

### 2.9 What happens when

| Situation | Gnomon | The app should |
|---|---|---|
| Different protocol version | `UNSUPPORTED no-shared-protocol`, with the versions it speaks | Say which side needs updating |
| Gnomon stops or restarts | `bye {why: 'stopping'}` or `'restarting'` | Mark its view as old; retry at 1, 2, 5, then every 10 s |
| Gnomon crashes, or a relay cuts in | The connection closes with no `bye` | Same |
| No `app.sock` | Gnomon is closed, or no app is paired | Say so, and offer to open Gnomon |
| Pin does not match, or no certificate | Not applicable | Send nothing more; say it cannot confirm this is Gnomon |
| App updated, or reinstalled with its key | Works | Nothing |
| Key lost | Not applicable | Ask to connect again |
| App signed by another team | `identity-changed`; the grant is untouched | Connect again as a new app |
| Development build while those are off | `development-off` | Say so |
| Disconnected in Gnomon | `bye {why: 'revoked'}`; the next `auth` gets `not-paired` | Forget its id |
| Expired | `bye {why: 'expired'}`, then `not-paired` | Ask to connect again |

**Revoke order:** end it in memory, close the connections, write the row. If the write fails, Gnomon keeps retrying and the app's row says "Disconnected, not saved yet" until it succeeds.

**Error codes, closed:** `BAD_REQUEST`, `UNSUPPORTED`, `AUTH`, `FORBIDDEN`, `NOT_FOUND`, `RATE_LIMITED`, `UNAVAILABLE`. Each carries `reason` and `next` (`retry`, `pair`, `update-app`, `update-gnomon`, `none`). A failed check A is always just `AUTH refused`.

## 3. What the person can change

**Where settings live.** In the `app.settings` row. `config.prefs` is display state the kernel must never act on (`K/config/prefs.ts:37-41`).

**Which setting wins.** Repo, then app, then global. The grant is a ceiling: the person can narrow and restore freely below it, with no prompt.

**Warned values.** Past the normal range, or where marked "warned", the screen states the risk and asks for one more press. No password.

| Setting | Default | Normal range | Warned | Global | App | Repo |
|---|---|---|---|---|---|---|
| Apps may connect | on | on, off | | yes | yes | |
| Show this repo's sessions | on | on, off | | yes (new repos) | | yes |
| Names sent | project, title, branch | any of the three | | yes | yes | yes |
| Include loop sessions | off | on, off | | yes | | yes |
| Include sessions removed from the sidebar | off | on, off | | yes | yes | |
| App may ask to show a session | on | on, off | | yes | yes | |
| "Show" opens | small window | small | main window: Allow works there | yes | yes | |
| "Show" may take the keyboard | off | off | on: keys typed elsewhere can land in Gnomon | yes | yes | |
| Approve in a window an app opened | off | off | on: an app could cover the button | yes | yes | |
| Wait after a show before presses count | 500 ms | 500 ms to 3 s | down to 200 ms | yes | | |
| Show requests a minute | 6 | 1 to 30 | to 600 | yes | yes | |
| Keep ended sessions in view | 60 minutes | 0 to 24 hours | to 7 days | yes | yes | yes |
| Update pace | 250 ms | 100 ms to 5 s | down to 16 ms | yes | yes | |
| Sessions sent at most | 256 | 16 to 1,024 | to 4,096 | yes | yes | |
| Pairing lasts | until disconnected | 1 day to never | | new pairings | shorten only | |
| Pairing window | 2 minutes | 1 to 10 | to 60 | yes | | |
| Pairing tries per window | 5 | 1 to 10 | | yes | | |
| Paired apps at most | 8 | 1 to 32 | to 256 | yes | | |
| Connections per app | 2 | 1 to 8 | to 64 | yes | | |
| Time allowed to sign in | 5 s | 2 to 30 s | to 120 s | yes | | |
| Keep Gnomon running while an app is connected | off | on, off | | yes | | |
| Accept development builds | off | off | on: other programs can control such an app | yes | | |
| Record each show | on | on | off: no record of what was opened | yes | | |
| Record daily connections | on | on | off: no record of when apps connected | yes | | |

Ended sessions come from this kernel run only. After a restart the list starts with live sessions. Even with "take the keyboard" on, buttons still wait for a fresh press.

**What stays fixed**

| Fixed | Reason |
|---|---|
| One password and a matching code to connect | They stop another program from adding itself |
| The key and the program are both checked every time, and everything after is encrypted | Each part alone can be fooled |
| An app never sends text, approves, or reads messages | That would be a different product |
| Show is refused during a password prompt | A password could go to the wrong place |
| Disconnecting is immediate, with no password | Turning access off must be easy |
| Pairing, disconnecting, settings changes and refused keys are recorded | It is the only record of what was allowed |
| 16 KiB messages to Gnomon | Part of the protocol; no message needs more |

Programs with no signing team can never connect, because there is no identity to record.

## 4. Screens (for Luna and Mika)

One Settings section, "Connected apps". Confirm the design system with `atelier system which` first.

**A. Nothing connected.** "Let another app on this Mac see which sessions are running." One button: Connect an app. If Gnomon cannot offer it, one sentence says why, with no button.

**B. Connect an app.** Opens in place.
- Two choices, already on: "Include names" and "Let it ask Gnomon to show a session". Names opens to project, session and branch. Under it: "Names can reveal client work. You can turn this off now or later."
- Then "Waiting for an app. In the app, choose Connect to Gnomon", with the time left and Cancel.

**C. The card.**
- The code, large: "Accept only if the app shows this code."
- The verified identifier and signing team, and "Signed by the same team as Gnomon" when true. A development build says "Development build: other programs can control it."
- "It can see": sessions, their state, and the names included. "It can never": read messages, send text, approve anything.
- When it expires, if it does. Accept and Not now. The app's own claimed name is not shown.

**D. Connected apps.** One row per app: identifier, connected now or last seen, Disconnect. If its key was used by another program, the row says so and when. Disconnect acts at once: "The app is disconnected. Connecting it again takes your password."

**E. What an app can see.** The live list exactly as that app receives it, built by the same kernel code. Then its settings, then projects with "shown" and "names" each. Limits sit under "Limits and timing".

**F. The small session window.** Until a press it looks inactive and says "Click to use this window". Cards offer "Open in Gnomon" and Deny.

**G. In each repo's settings.** "Shown in connected apps" and "Include names".

| Journey | Presses | Passwords |
|---|---|---|
| Connect an app | 3 (Connect in Gnomon, Connect in the app, Accept) and a glance at the code | 1 |
| Cancel, or let it time out | 1 or 0 | 0 |
| Not now on the card | 1 | 0 |
| Daily use, restarts, app updates | 0 | 0 |
| Show a session and type in it | 2 (the app, then the window) | 0 |
| Show a session and allow something | 3 (the app, Open in Gnomon, Allow) | What Allow costs today |
| Change a setting within the grant | 1 | 0 |
| Change a warned setting | 2 | 0 |
| Send names when paired without them | 3 | 1 |
| Disconnect | 1 | 0 |
| Connect again after a lost key or expiry | 3 | 1 |

- Turning on "Approve in a window an app opened" saves no press: the first press there is swallowed anyway. The safer default costs nothing.
- **Not now** sends `request.app.pair {op: 'close'}`, which ends the card with no signature. A signed `reject` could cost a password.

## 5. Build steps

Every step leaves the suite green. Nothing reaches the person until step 3.

| Step | Work | Needs | Signature or release |
|---|---|---|---|
| 0 | Probe P5, and Aegis's re-check | | |
| 1 | Contracts and the closed doors | 0 | **Moves `clientApiId`; founder signs** |
| 2a | Helper 1.13.0 and its kernel mirror | 1 | **New helper** |
| 2b | Channel code and `packages/gnomon-app` | 1 | |
| 2c | Grants, settings, pairing | 1 | |
| 2d | The view | 1 | |
| 2e | App socket and protocol | 2b's `channel.ts` | |
| 2f | Sandbox deny | 1 | |
| 3 | Wiring, one owner | 2a to 2f | |
| 4a | Screens A to E and G | 3 | |
| 4b | Small window | 3 | |
| 5 | Signed release, then real pairing with the app | all | Founder publishes |

2a, 2b, 2c, 2d and 2f run in parallel; 2e starts once `channel.ts` passes its vectors. 4a and 4b run in parallel. Step 2b alone unblocks the app.

**P5, before the signature:**
- One full handshake and channel between the shipped Node and CryptoKit, both ways, with the bytes saved as the first vectors.
- A second `kernel.cert` in one run.
- The time of check A on the real the app bundle.

### File plan

| Step | Files |
|---|---|
| 1 | Section 1; new `C/app.ts`, `test/app-link-contracts.test.ts`, `app-link-delta.ts`; `portal.yaml`; spec |
| 2a | New `H/AppIdentity.swift`; `H/main.swift`, `Server.swift`, `Protocol.swift` (`:54`, `:339`, `:640`); `K/identity/decision-batch.ts` (`:33`, `:64`, `:329`, `:450`), `helper.ts:64`; new `K/identity/app-identity.ts`; shared vectors |
| 2b | New `K/apps/channel.ts`; new `packages/gnomon-app/*` with `AppChannel.swift`; root build and test scripts |
| 2c | New `K/apps/grants.ts`, `settings.ts`, `pairing.ts`; `K/log/narrowing.ts` |
| 2d | New `K/apps/view.ts`, `alias.ts`; one read-only list method in `supervisor.ts` and `local-session.ts` |
| 2e | New `K/apps/socket.ts`, `protocol.ts`; `K/lifecycle/endpoint.ts`, `K/socket/rpc.ts`, `server.ts` (tag, line codec and limits as options) |
| 2f | `packages/gnomon/src/platform/darwin/session-sbpl.ts` (new profile version) and its fixed outputs |
| 3 | `K/lifecycle/daemon.ts`; `K/socket/dispatch.ts`, `auth.ts:102`, `log-append.ts:57-85`; `K/broker/broker.ts` (one read: is a password prompt open); `K/web/launch.ts:54`, `endpoint.ts:352` and `:1128`, `resume.ts` (the opened-by-an-app mark) |
| 4a | New `packages/gnomon-gui/src/core/apps.ts`, `ui/apps-panel.ts`; `settings-sheet.ts`, `render.ts:711` and `:945`; bundle rebuild |
| 4b | `packages/gnomon-wrapper/src/main.rs`, `contract.rs`; `packages/gnomon/src/cli/launch-tty.ts:306`; `packages/gnomon-gui/src/core/launch.ts`; new `ui/session-window.ts` |

**Helper (2a).**
- A new mode, `gnomon-helper app-check`, takes the connection as fd 3, answers A, then B, and exits. It never reads the connection. The long-lived helper cannot do this, because it gets fd 3 only when it starts (`K/identity/helper.ts:387-395`).
- After passing the socket in `stdio`, Node must call `socket.resume()`.
- It answers only the verified kernel. It builds the code requirement for the app's own team, not Gnomon's.
- For `developer-id` it reuses the wrapper's rules (`H/WrapperIdentity.swift:82-99`): strict validity, hardened runtime, no debug or library-injection entitlements. A team-signed build that fails only those is reported as `development`, and the kernel applies the setting.
- The dialog signs exactly one `gnomon-app-grant:v1` row, for example "connect app com.example.app (team ABCDE12345): see sessions with names, ask to show".
- The row's signature reaches the card's effect as `ctx.rowSigs` (`K/broker/broker.ts:1183`, `:1258`).

**Sandbox (2f).** One deny line for `app.sock` in `sessionProfileSbpl`, after the guard lines (`:455`) and before the messaging lines (`:463`). Always write it, even when no socket exists. The other profiles are already closed.

**Small window (4b).** The kernel sends a channel line `{t: 'show', window, hsid, ...}`, with launch fields only when that window is not open. If it is, the page gets `gui.show {showId, hsid}` and the wrapper raises the window only after the page answers `shown`. An older wrapper ignores the line (`main.rs:202`).

### Tests

| Step | Must prove |
|---|---|
| 1 | The id moves by exactly the listed names. A device row of kind `app` is refused. All 15 verbs refuse `app`. The retired names are gone |
| 2a | Refused: ad-hoc, wrong team, injection entitlements, dead process, a caller that is not the kernel. Debug builds report `development`. An altered row is refused before any prompt |
| 2b | TypeScript and Swift give the same bytes for every vector, and each talks to the other. Refused: a changed bit anywhere, wrong commit, bad point, expired certificate, wrong pin, reused or skipped counter. The package has no dependencies |
| 2c | Grant, revoke, same grant again, restart: still revoked. A second grant row or reused `cardId` gives nothing. A repo hidden without a certificate stays hidden after a certified start; one unhidden that way stays hidden too. A failed revoke write is retried. Expiry holds when the clock goes back. No setting exceeds the grant |
| 2d | A secret in the first message, path or card text never appears. Hiding sessions changes no `rev`, count or `truncated`. Each name can be left out alone. Same alias after a restart; different for two apps |
| 2e | Hostile apps, below |
| 2f | A real session cannot connect to `app.sock`, guarded or not, including one started before pairing |
| 3 | The socket comes and goes with pairing. Revoke drops a live connection. The link works after 25 hours. A page an app opened cannot allow, also after a resume. The permission path never calls `K/apps/` |
| 4a | Prompt counts match section 4. Screen E equals what the app received |
| 4b | In the real wrapper: typing elsewhere during a show reaches only that app; an active window or draft is never swapped; the first press, a press within 500 ms and a double click do nothing; show is refused during a password prompt |

**The permanent hostile-app test (P1b).** A hostile program starts a genuine child with its socket as stdin and stdout, and writes every message itself. CI uses small fixture programs and a stand-in signature result; step 5 repeats it with real signed apps. It must show:
- A and B still name the genuine child. This records the fact: if macOS changes, the test says so.
- `pair` with the hostile key: the genuine app shows no code, or a different one.
- `auth` relayed through the hostile program: it reads only ciphertext, and any byte it adds closes the connection.
- A child that never touches the socket is told apart.

**Other hostile apps (2e)**
- Pairs with no window open, or while another is pairing: no card.
- Restarts `hello` to look for a matching code: the window closes after five.
- Has the right signature and wrong key, or the right key in the wrong program (one `app.refused` row).
- Replays a sign-in, or uses a main-socket signature here, and the reverse.
- Sends two frames between A and B, asks for data before signing in, or calls a main-socket verb.
- Says nothing, opens many connections, floods, or sends oversized or broken frames.
- Stops reading: memory stays flat, and it later gets one merged change.
- Guesses aliases, uses another app's, or a hidden one: identical `not-found`.
- Is revoked with a request in flight: no data after the revoke.
- A fake Gnomon sends a plain `not-paired`: the client keeps its id.

## 6. What the app needs first

`@a-company/gnomon-app` 1.0.0, from step 2b. It has its own version and no dependencies. The founder publishes it; until then the app can use a packed file.

**Types alone are no longer enough.** The package ships the whole client side of the handshake and channel, working. The app supplies only two things: a function that signs with its keychain key, and the socket.

| Part | Content | Working code? |
|---|---|---|
| Channel and handshake, TypeScript | Commit, certificate and pin checks, keys, code, sealing and opening, the order of steps. Uses only `node:crypto` | **Yes** |
| `AppChannel.swift` | The same, using only CryptoKit | **Yes** |
| `gnomon-app-replay` | Plays a fixture over the real encrypted handshake, with throwaway keys, on a path you give it. Never uses `~/.gnomon` | **Yes** |
| Message checks | `validate` functions | **Yes** |
| Types and JSON Schemas | Every message, generated from `C/app.ts` | No |
| Vectors | Fixed keys and exact bytes for every value in sections 2.2 and 2.3, and bad cases | No |
| Fixtures | Pairing; reconnect; ten sessions changing; names off; show and each refusal; stop, restart, crash; revoked; expired; version mismatch; a missed change | No |

An app in another language writes its own channel and must pass the vectors.

**What the app must do**
- Use the package's channel code rather than its own, if its language allows.
- Connect from its main signed process, and keep plugins out of that process.
- Turn off switches that let it run other code, such as Electron's run-as-node and inspect.
- At start, before anything prints, point stdin, stdout and stderr at `/dev/null` if any is a socket.
- Keep its key in the keychain, usable without a prompt, and store the pin beside it.
- Show the code only after an encrypted `waiting`, and make one pairing attempt per press.
- Treat titles, labels and branches as plain text: never markup, never input to a model.
- Ignore the development socket path in release builds.
- Tolerate unknown `agent` values and extra fields.
- **Use Apple's App Sandbox,** with an exception for this one path. Without it, a taken-over app can read files directly. Tested 2026-12-25 on macOS 15.7.3: a file exception does not allow the connection; an sbpl exception for network-outbound to the one path does. The kit's README has it.

The app can build everything against fixtures. Real pairing needs step 5, or a development Gnomon with a development helper.

## 7. Questions for the founder

1. **Send names by default?** They make the app useful but can reveal client work. The connect screen says so and offers off. **Default: on.**
2. **Should new repos appear in connected apps by themselves?** The alternative is a press for each new repo. **Default: yes.**

Signing step 1 also approves the contract move, the fixed list in section 3 and the retired names in section 1.5.

## 8. Gates, speed and risks

| Gate | Check |
|---|---|
| `^app-paired` | A root-signed, unrevoked, unexpired grant; both signatures; A and B agree and match the grant; the channel is open |
| `^app-scope` | The grant holds the scope, and no setting has narrowed it away |
| `^app-window` | A page an app opened may not approve or change settings, unless the person allowed it |

- `hello` needs check A. `pair` needs A, B and an open window. `view` and `show` need the first two gates.
- The `request.app.*` requests need a human on a `gui` or `device` connection. Accepting the card also needs a password and the root key.

| Speed target, none measured | |
|---|---|
| Connect, including encryption | 300 ms |
| Change reaches the app | Within one 250 ms batch |
| Building and encrypting the view | 5 ms for 256 sessions |
| Permission requests | No added work |

**Risks**
- **The channel is our own combination of standard parts.** Aegis re-checks section 2 before the freeze, and two independent implementations must agree.
- **P5 fails.** A second certificate may need a helper change, which 1.13.0 can carry.
- **The app is taken over.** The attacker sees names and states, and can open the small window. It cannot approve.
- **Settings are not root-signed.** On a home without a seal, a program running as the person could forge one and widen access within the grant, including the warned settings.
- **Wide reach.** Direct and total dependents: `#gnomon-contracts` 130/204, `#supervisor` 37/174, `#identity` 35/195, `#approval-broker` 35/157, `#socket` 30/180. Step 1 needs the full suite.
- **The protocol freezes before the app has used it.** Building the app's fixture view before the release would catch mistakes cheaply.

# Changes from Aegis's re-check (these win over the text above)

Source: `aegis-app-key-recheck-2026-12-25.md`. Verdict: sign once these are in; review the channel code and vectors before publishing.

**Before the signature**
1. **R1, who may widen.** Only Gnomon's own app window (app-bound, not opened by another app) may widen a setting or open pairing. Any human connection may narrow, close or disconnect. A development home may accept a plain `gui` connection. This joins the fixed list.
2. **R2, which setting wins.** For access settings, app and repo each fall back to global when unset, and the narrower of the two applies. For pace and window choices the most specific wins.
3. **R3, "Open in Gnomon".** After `open-main` the main window ignores presses for 500 ms (the same setting) and refuses the second press of a double click.
4. **R4, the grant** gains `logId`. A grant for another log is refused; a replaced log needs pairing again.
5. **R5, the app's check of Gnomon, exact.** `serverKeyId` equals `gkey:v1:` plus the SHA-256 of the key text; `serverSig` is checked with that key, which is `pub` in the certificate; `pin` comes from the certificate key's 65 raw bytes; all base64 must be canonical (decode, encode again, compare). Each rule has bad-case vectors.

**Rules**
- `app.settings` rows are ordered by log position, and a row from an untrusted key never raises `rev`. "Narrower" compares the effective value.
- The first **valid** `grant.app` row counts: a kernel key and a good root signature. `app.revoked` joins both the narrowing list and the anchor-at-once list.
- On `auth`, a program that fails check A still reaches step 3; if the key's signature is good, write `app.refused`, then refuse. Wording: "another program tried to use this app's connection".
- Check B reads the peer token again from the socket. A's result must match the whole `binding`. If the check cannot run, answer `UNAVAILABLE`.
- The app keeps its key and id after `not-paired` until the person reconnects.
- Reconnect at 2^24 frames or 64 GiB, not 2^32 frames.
- The code is in the card's hashed detail.
- Certificate: renew when 6 hours remain, at most one try every 30 minutes, check again after sleep, and update the custody status. An expired one answers `UNAVAILABLE`, which the app retries; a wrong pin stops and offers to connect again.
- The page-resume record carries the opened-by-an-app mark; a record without it counts as opened by an app.
- With "Show may take the keyboard" on, Enter also waits for a press.

# Probe results (2026-12-25, macOS 15.7.3)

**P1, peer identity: works, with one trap.** 24 connections through Node 26.0.0 and a small C check reading `LOCAL_PEERTOKEN` on fd 3.
- In all 18 swap attempts (exec, exec then write, fork then write) check B alone reported the genuine program, so one check at the end is fooled. A and B differed every time, in process id or process version. The 6 honest connections matched.
- Trap: after a `net.Socket` is passed in `stdio`, Node stops reading it in the parent. `socket.resume()` after the spawn restores it (12 of 12). Passing the descriptor number also works but uses a private field.
- Starting the check took 2 to 6 ms and the second check under 1 ms. **Not measured:** the code signature check itself, on a real app bundle, and the shipped Node version.

**P3, sessions and sockets: yes, by design.** Sessions reach `gnomon.sock` for the kernel's own tools (`session-sandbox.test.ts:161`; guarded sessions by `session-sbpl.ts:210-214`), and sign-in protects it. `app.sock` needs its own deny in the un-guarded profile.

**P2, a window without the keyboard: works in a bare test app.** `orderFrontRegardless` put the window on top of every normal window; the app in use stayed frontmost and kept the keyboard. `makeKeyAndOrderFront` left it behind another window. One run each. **Not tested:** the same call inside Gnomon's real wrapper and its window library; step 4b must test that.

**P1b, a borrowed connection: the attack works.** A hostile program connects, starts the genuine app with that socket as stdin and stdout, and writes every message itself. If the app reads, polls or prints there, checks A and B both name the genuine app with one process id and version: fooled in 9 of 9. Only an app that never touched the socket was told apart (3 of 3). So checks A and B do not prove who wrote the bytes. Aegis's B1 (a code shown in both apps) and M1 (encryption bound to the app's key) are both needed. Review: `aegis-app-key-2026-12-25.md`.

**P5, the encrypted channel: works between Node and CryptoKit.** Node v24.22.1 from the installed Gnomon.app against a Swift app side using only CryptoKit, following sections 2.2 and 2.3 (code: `app-channel-probe/`).
- 300 of 300 connections with fresh keys, half `pair` and half `auth`: commitment, both signatures, pairing code and frames both ways all agreed. A bad server signature, a changed bit and a wrong counter were refused.
- A handshake after start took 7 ms (33 ms the first time), both sides together. Encrypting a made-up 256-session view (58 KB) took 0.4 ms.
- A strict `codesign` check took 0.2 to 0.7 s on Gnomon.app (308 MB) and 0.01 to 0.02 s on the app's current small app. **So check A may miss the 300 ms target if the app ships a large bundle.** The helper checks running code through another call, which was not timed.
- **Certificate renewal, by reading only:** the helper issues `kernel.cert` with no presence, for one kernel key per helper process, at most 4 per boot-hour (`KernelCert.swift:14-15`, `Server.swift:375-378`). Its own header plans for renewal within a run. No second certificate was requested on a live Gnomon.

**P5, edge cases** (`app-channel-probe/edge.*`). Shared secrets starting with a zero byte: 5 of 5 agree. A point off the curve: both refuse. Non-canonical base64: Node accepted all four bad forms and Swift accepted one, so R5's decode, encode and compare rule is needed; it refused all four.

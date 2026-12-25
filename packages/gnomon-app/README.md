# @a-company/gnomon-app

The app side of `gnomon-app:v1`: the protocol a local Mac app uses to see the live sessions of a paired Gnomon and to ask Gnomon to show one. An app can read the list and ask for a window. It cannot send text, approve anything or read transcripts.

This package gives you, for building an app:

- a client (TypeScript, zero runtime dependencies) that pairs, signs in, keeps the list current, shows a session and says when to reconnect;
- the same channel in Swift, using only CryptoKit (`swift/`);
- the channel and the handshake as text, for any other language, with the byte layouts below and the vectors that check them;
- TypeScript types and JSON Schemas for every message, generated from the contracts;
- recorded fixtures for each situation an app meets, and `gnomon-app-replay`, which plays one to your app over the real encrypted handshake.

The package has its own version and is not part of the Gnomon version set.

## Install

The package is not published from here yet. Pack it and install the tarball into your app's project:

```sh
cd packages/gnomon-app && npm run build && npm pack
npm install /path/to/a-company-gnomon-app-1.0.0.tgz
```

Node 24 or later. Nothing else is installed.

## Quick start

Two steps: pair the app once, then sign in each time it starts. The examples are complete TypeScript programs, written as ES modules (top-level `await`; set `"type": "module"` in your `package.json`, or name the file `.mts`). The key here is a stand-in: a real app signs with its key in the keychain, and never has the private key in its memory as a string.

### Pair

Pairing shows a six-digit code in Gnomon, and the same code on your app. The person compares them and accepts in Gnomon. Show the code only once `onCode` runs.

```ts
// snippet: pair
import { createECDH, createPrivateKey, sign as nodeSign } from 'node:crypto';
import { homedir } from 'node:os';
import { GnomonApp } from '@a-company/gnomon-app';

// The app's key. A real app keeps a P-256 key in its keychain and signs there; this example derives one from a test key.
function appKey(hex: string): { publicKey: string; sign: (message: Uint8Array) => Uint8Array } {
  const d = Buffer.from(hex, 'hex');
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(d);
  const pub = ecdh.getPublicKey(); // X9.63: 65 bytes, 0x04 first
  const key = createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', d: d.toString('base64url'), x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') },
    format: 'jwk',
  });
  return { publicKey: pub.toString('base64'), sign: (message) => nodeSign('sha256', message, key) };
}

const key = appKey(process.env.GNOMON_APP_TEST_KEY!);
const socketPath = process.env.GNOMON_APP_SOCKET ?? `${homedir()}/.gnomon/app.sock`;

const paired = await GnomonApp.pair({
  socketPath,
  publicKey: key.publicKey,
  sign: key.sign,
  onCode: (code) => console.log(`Compare this code with the one Gnomon shows: ${code}`),
});

// Store both now, after paired: the app id and the pin, beside the key in the keychain.
console.log(`paired ${paired.appId}`);
console.log(`pin ${paired.pin}`);
```

`pair` resolves only after the encrypted `paired` notification. Store the app id and the pin then, and never before. The pin is the proof of which Gnomon you paired with. A pairing that is cancelled, or lost, may still show in Gnomon as connected: the person can disconnect that app there, and the app must not assume it has no id.

### Sign in, keep the list, show

```ts
// snippet: sign-in
import { createECDH, createPrivateKey, sign as nodeSign } from 'node:crypto';
import { homedir } from 'node:os';
import { GnomonApp } from '@a-company/gnomon-app';

// As in the pairing example: a stand-in for the keychain key.
function appKey(hex: string): { publicKey: string; sign: (message: Uint8Array) => Uint8Array } {
  const d = Buffer.from(hex, 'hex');
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(d);
  const pub = ecdh.getPublicKey();
  const key = createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', d: d.toString('base64url'), x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') },
    format: 'jwk',
  });
  return { publicKey: pub.toString('base64'), sign: (message) => nodeSign('sha256', message, key) };
}

const key = appKey(process.env.GNOMON_APP_TEST_KEY!);
const app = await GnomonApp.signIn({
  socketPath: process.env.GNOMON_APP_SOCKET ?? `${homedir()}/.gnomon/app.sock`,
  appId: process.env.GNOMON_APP_ID!, // stored at pairing
  pin: process.env.GNOMON_APP_PIN!, // stored at pairing
  sign: key.sign,
});
console.log(`signed in, ${app.sessions().length} sessions in view`);
app.onChange(() => console.log(`the list now has ${app.sessions().length} sessions`));
app.onEnd((end) => console.log(`ended: ${JSON.stringify(end)}`));

const first = app.sessions()[0];
if (first !== undefined) {
  const outcome = await app.show(first.alias);
  console.log('shown' in outcome ? 'shown: true' : `show refused: ${outcome.error.reason}`);
}
app.close();
```

`signIn` resolves once the first list has arrived. A listener added with `onChange` is called on the next tick with the list as it is, and then after each change; `onEnd` reports how the connection ended. From then on the client keeps the list right (see "The list").

### Keep signed in

`keepSignedIn` is the whole reconnect loop. It signs in, hands you each signed-in app, waits as the table in "Ends and reconnecting" says, and connects again. It resolves with the end that needs the person, or `cancelled` when its `signal` aborts.

```ts
// snippet: keep-signed-in
import { createECDH, createPrivateKey, sign as nodeSign } from 'node:crypto';
import { homedir } from 'node:os';
import { keepSignedIn, type GnomonApp } from '@a-company/gnomon-app';

// As in the pairing example: a stand-in for the keychain key.
function appKey(hex: string): { publicKey: string; sign: (message: Uint8Array) => Uint8Array } {
  const d = Buffer.from(hex, 'hex');
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(d);
  const pub = ecdh.getPublicKey();
  const key = createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', d: d.toString('base64url'), x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') },
    format: 'jwk',
  });
  return { publicKey: pub.toString('base64'), sign: (message) => nodeSign('sha256', message, key) };
}

const key = appKey(process.env.GNOMON_APP_TEST_KEY!);
const end = await keepSignedIn({
  socketPath: process.env.GNOMON_APP_SOCKET ?? `${homedir()}/.gnomon/app.sock`,
  appId: process.env.GNOMON_APP_ID!, // stored at pairing
  pin: process.env.GNOMON_APP_PIN!, // stored at pairing
  sign: key.sign,
  onSignedIn: (app: GnomonApp) => {
    console.log(`signed in, ${app.sessions().length} sessions in view`);
    app.onChange(() => console.log(`the list now has ${app.sessions().length} sessions`));
  },
  onRetry: (waitMs) => console.log(`connecting again in ${waitMs} ms`),
});
console.log(`stopped ${JSON.stringify(end)}`);
```

`onSignedIn` gets the app, so the list and the shows are yours. `keepSignedIn` never pairs: a pairing that times out or is cancelled is not retried by it, and the app asks the person to pair again. A connection that stays up for `stableMs` (a minute by default) starts the ladder again; one that drops at once keeps climbing it. Your own `onRetry` sees each wait before it happens.

### Running the examples against the replay

`gnomon-app-replay` plays a recorded Gnomon on a socket you choose, so the examples run without a real Gnomon. Start it with the fixture the example needs, and set the environment the example reads:

```sh
gnomon-app-replay --socket /tmp/example-app.sock --fixture fixtures/pairing.json --seed example
# it prints: listening on ..., then "pin cert:sha256:..." and "app app:01HZ..."
GNOMON_APP_SOCKET=/tmp/example-app.sock GNOMON_APP_TEST_KEY=<appPrivateKey> npx tsx pair.ts
```

- The replay's app id is `inputs.appId` in `vectors/app-channel-v1.json`, and its key is `inputs.appPrivateKey` there: a fixed test key, not a secret. Only that key signs in to the replay. With your own key the replay refuses (it prints `refused: bad-client-sig`) and closes the connection, so the app sees a lost connection (`lost`, `closed`).
- The replay prints the pin it proves. Give that pin as `GNOMON_APP_PIN`. With `--seed`, the pin is the same every time you start it with that seed; without it, each start has a new pin.
- The examples read four variables: `GNOMON_APP_SOCKET` (the socket path), `GNOMON_APP_TEST_KEY` (the test key, hex), `GNOMON_APP_ID` and `GNOMON_APP_PIN` (for sign-in). A real app reads none of them: it keeps its key in the keychain and its id and pin beside it.
- To sign in, start the replay with `fixtures/show-and-refusals.json` and set `GNOMON_APP_ID` to the app id above and `GNOMON_APP_PIN` to the printed pin.
- The socket path must not exist yet, must not be inside `~/.gnomon`, and is removed when the replay exits. Wait for the `listening on` line before you connect: the socket file exists a moment before the replay listens.

## The client

| Call | What it does |
|---|---|
| `GnomonApp.pair({ socketPath, publicKey, sign, onCode, signal, limits, onListenerError })` | Pairs. Calls `onCode` with the six-digit code, then resolves `{ appId, pin }` on `paired`. Rejects with a `GnomonAppError` otherwise. |
| `GnomonApp.signIn({ socketPath, appId, pin, sign, signal, limits, onListenerError })` | Signs in and resolves once the first list has arrived. |
| `keepSignedIn({ ...signIn options, onSignedIn, onRetry, stableMs })` | The reconnect loop (see "Keep signed in"). Resolves with the end that needs the person, or `cancelled`. |
| `app.grant` | The grant Gnomon gave at sign-in: `appId`, `scopes`, `names`, `limits` (`batchMs`, `showPerMinute`, `maxSessions`) and `gnomonVersion`. It holds the values of sign-in: a pace or show rate that the person changes later is not sent to an open connection, so `grant` does not follow it. |
| `app.sessions()` | The sessions held now. |
| `app.truncated` | True when the list was cut at `maxSessions`. |
| `app.onChange(listener)` | Calls the listener on the next tick with the list as it is then, and after each change and each reset. Returns the function that removes the listener. |
| `app.onEnd(listener)` | Calls the listener once, with the end. A listener added after the end is called with it on the next tick. Returns the function that removes the listener. |
| `app.show(alias, { signal })` | Asks Gnomon to show a session in the list. Resolves `{ shown: true }` or `{ error }`. |
| `app.close()` | Ends the connection (`cancelled`). A show still waiting is rejected with `cancelled`. |
| `readGnomonLine(line, phase, channel?)` | The one reader for a line from Gnomon, in its phase (see "One reader for every line"). |
| `HeldView` | The list rules on their own (see "The list"). |
| `reconnectAfter(end, attempt)` | The wait before the next connection, or `stop` (see "Ends and reconnecting"). |

Every error the client throws is a `GnomonAppError`. It carries `reason` (a Gnomon reason, a bye's `why`, or a client reason), `end` (the connection's end when there was a connection; a local refusal such as `bad-alias`, `bad-limit`, `bad-socket-path` or an aborted call has none, and sends nothing), and `error` (`code`, `reason`, `next`, `retryAfterMs`, `protocols`) when Gnomon sent one.

**What a listener is told.** A call means "read the list now": the list is read with `app.sessions()`, and it may have changed more than once since the last call. A call can show an empty list: after a `view.reset`, the list is empty until the new snapshot arrives, and an empty list is not the same as "no sessions". A listener that throws, or returns a promise that rejects, is reported to `onListenerError` (when you give one) and stops nothing else; `onListenerError` itself is guarded. Nothing is called after the end.

**The limits.** All three are defaults; pass `limits` to change them, in milliseconds. `Infinity` means no timer. A value that is not a number, or is zero or less, is refused locally (`bad-limit`), and a value above the timer's maximum is clamped to it. An undefined value keeps the default.

| Limit | Default | What it covers |
|---|---|---|
| `handshakeMs` | 45 000 | From connecting to the first list (sign-in), or to `waiting` (pairing). Above the 30 seconds Gnomon's sign-in time can normally be set to. The person can set up to 120 seconds, with a warning: then raise this limit too. |
| `showMs` | 30 000 | From asking for a show to its answer. Above the 25 seconds Gnomon can take (see "Shows"). |
| `pairingMs` | 3 660 000 | From `waiting` to `paired`: the person's time to accept in Gnomon. Above the 60-minute pairing window (a warned setting). Gnomon ends the window itself with `pair.ended`; this limit only guards a silent Gnomon. |

A limit that passes ends the connection with `timeout`. `keepSignedIn` retries it on the ladder; a pairing is not retried, because the person starts it.

**Aborting.** The `signal` of `pair` and `signIn` ends the connection (`cancelled`): a pairing that is cancelled may still show in Gnomon, and the person can disconnect that app there. The `signal` of `show` rejects that one call (`cancelled`), and the link stays open. The show Gnomon holds keeps its place until Gnomon answers it or its limit passes, so a show asked meanwhile is answered `in-use` locally. A late answer to an aborted show is dropped, and the place is then free again. If Gnomon never answers, the limit passes after `showMs` counted from the original request, and **the whole connection ends** (`timeout`); `keepSignedIn` then connects again. `showMs: Infinity` means no limit: a show that Gnomon never answers then keeps its place for as long as the connection lives, and every later show is answered `in-use`. Use it only when something else ends the connection. An already aborted signal rejects the call before anything is sent.

### One reader for every line

Every line from Gnomon is read by `readGnomonLine(line, phase, channel?)`, and the phase says which lines may come:

- `hello` (the answer to step 1): a plain line only, a result or an error.
- `step` (the answer to step 3): a plain line only if it is an **error**, which is an unauthenticated refusal; or an encrypted line, read with the channel.
- `frames` (after step 4): an encrypted line only, read with the channel.

A plain line is one that starts with `{`. Any other combination is refused: the reader throws with `bad-frame`, and the connection that read it ends (`refused`, `bad-frame`). So a relay that passes the handshake and then writes a plain `paired`, a plain grant, a plain list, a plain `view.changed`, a plain `bye`, a plain `not-paired` or a plain show answer is refused, and no id, grant or list is stored or returned from it.

A plain error after step 3 (before check B) proves nothing about the pairing: it can be written by anyone who can reach the socket. Every error end carries the field `authenticated`: `false` for a plain error, `true` for an encrypted one. Swift's reader returns the same fact as `encrypted`. An app may do nothing with a plain error that it cannot undo, and it never deletes its key or its pairing because of one. A plain error's `retryAfterMs` is ignored (the app uses its ladder); an encrypted one's is used, capped at a minute. `keepSignedIn` and `reconnectAfter` follow this: a plain error retries only where its `next` is `retry` (a busy Gnomon, say), and stops otherwise. A plain `not-paired` (`next` `pair`) is the kernel's answer for an id Gnomon has never seen, sent before check B; the app stops, keeps its key and its id, and offers "Try again" with that id first and "Connect again" after it. Only an encrypted `not-paired`, after check B, means the grant is gone.

Check the `kind` at every step. A plain error can answer `hello` (for example `pairing-closed`) or step 3 (`not-paired`), and an encrypted answer to step 3 can be a grant, `waiting`, a `not-paired` notification, a `bye paused`, an `identity-changed` or `development-off` error, or a `busy` error. None of them is a result unless its phase allows it.

### The list

The list is what `view` and its changes describe. Keep it with these rules, which `HeldView` follows. A session's `alias` is `s_` and 26 characters: opaque, to be compared and never parsed.

1. After the grant, ask for a `view`. Its answer is the whole list: it replaces what you hold and sets your `rev`.
2. A `view.changed` carries `base` and `rev`. Apply it only when `base` equals the `rev` you hold: remove each alias in `gone`, put each session in `set` in place of the one with its alias, and set your `rev` to its `rev`. If `base` is not your `rev`, you missed one: ask for a `view`, and apply nothing from that change.
3. A `view.reset` empties the list. Ask for a `view` once. Nothing else arrives until its answer.
4. Only one `view` may be waiting. A second `view` while one waits closes the connection. While a view waits, ignore the changes: its snapshot replaces the list.
5. Changes come at most once per `batchMs` (the pace in milliseconds; 250 by default), and only when the socket can take them.
6. `truncated: true` means the list was cut at `maxSessions`. It is not an error, and `app.truncated` says so.

### Shows

A `show` names a session by its alias from the list. Send one show at a time and wait for its answer. A show sent while another waits is answered `in-use`, and the connection stays open. The same holds for every show refusal that says `retry`: send the request again after its wait, on the same connection. Reconnecting drops a working list, so do not reconnect for a show. A show whose alias does not have an alias's shape is refused locally (`bad-alias`): nothing is sent, and the connection stays open.

Gnomon's own bound for a show, from its launch steps, each one after the last:

- a show of a window that is not open: its launch, then the window's answer (`SHOW_OPEN_WINDOW_MS`, 8 seconds), then the raise (`SHOW_RAISE_ANSWER_MS`, 2 seconds): **10 seconds** after the launch;
- from a cold start, the launch can also wait for the web transport first (`WEB_READY_TIMEOUT_MS`, 10 seconds): **20 seconds**;
- a show held while the app's socket is backed up waits first (`heldShowMs`, 5 seconds): **25 seconds** at the very most;
- with a page already connected, or the main window: `SHOW_PAGE_ANSWER_MS` (2 seconds) and the raise (2 seconds): **4 seconds**.

There is no reconnect wait. The client's `showMs` default (30 seconds) is above the 25 seconds. A show that passes `showMs` ends the connection with `timeout`.

### Ends and reconnecting

A connection ends once, with one end. The table below is the one the client uses (`reconnectAfter`), and every reason in it is listed here, so a row a developer reads is the row the code runs.

| End | Reasons | What the app does |
|---|---|---|
| `bye` | `stopping`, `restarting` | Gnomon is coming back. Mark the list old, and connect again at 1, 2, 5, then every 10 seconds. |
| `bye` | `paused` | Turned off in Gnomon: the pairing stands. Keep the key and id. Say "Turned off in Gnomon", never ask to pair, and retry every minute (`APP_PAUSED_RETRY_MS`, one minute). |
| `bye` | `revoked` | The person disconnected this app in Gnomon. Stop, and ask the person to connect the app again. The app may not see this word: a bye can fail to arrive, and then the end is a lost connection; the next sign-in is answered `paused` or `not-paired`. |
| `bye` | `expired` | The grant ran out. Ask the person to connect again. Stop. |
| `not-paired` | `not-paired` | Encrypted, after check B: the app's key and id are no longer a grant. Keep the key and id until the person connects again, and stop retrying. |
| `error` | any Gnomon reason whose `next` is `retry` | Encrypted: wait `retryAfterMs` (at least 0.5 seconds, at most a minute), or the ladder, and connect again. Plain: the ladder, whatever `retryAfterMs` says. On an open connection (a show), send the request again instead. |
| `error` | any Gnomon reason whose `next` is `pair`, `update-app`, `update-gnomon` or `none` | Stop. See "When something goes wrong". |
| `refused` | `expired` | Gnomon's certificate has ended, and Gnomon renews it: connect again on the ladder. |
| `refused` | every other client refusal (below) | Stop, and tell the person. Store nothing. |
| `lost` | `no-gnomon`, `closed`, `socket-error`, `timeout`, `exhausted` | Connect again on the ladder (1, 2, 5, then every 10 seconds). `exhausted` means the frame limit was reached: connect again. |
| `cancelled` | `cancelled` | The app ended it (`close()` or its signal). Stop. |
| `pair-ended` | `declined`, `cancelled`, `expired`, `failed` | The pairing did not happen. Stop: pair again if the person wants. |

The reasons Gnomon sends (an error's `reason`), with their codes and `next` values, are the closed set in the protocol (see "When something goes wrong"). The client refusals are these, each an end of its own:

- `bad-message`, `bad-frame`, `sign-failed`, `no-shared-protocol`, `bad-point`, `no-certificate`, `bad-certificate`, `wrong-pin`, `bad-server-key-id`, `bad-server-sig`, `bad-commit`, `bad-client-sig`, `bad-identity`, `too-long`, `wrong-state`, `bad-json`, `bad-envelope`, `bad-tag`, `unknown-method`, `bad-result`, `bad-notification`, `bad-error`: stop, and tell the person (see the table in "Client refusals").
- `expired`: Gnomon's certificate has ended. It is the one refusal retried.

The ladder is the same everywhere: 1 second, 2 seconds, 5 seconds, then every 10 seconds. A bye's `paused` waits one minute.

### When something goes wrong: the `next` of an error

An error is a JSON-RPC error with `data.code`, `data.reason`, `data.next` and, where Gnomon sends them, `data.retryAfterMs` and `data.protocols`. Its `next` says what to do. A `retry` on an open connection (a show) means send the request again, after `retryAfterMs` if it is there (at most a minute). A `retry` before step 4 (a connection that ends) means connect again after the wait. Ignore `retryAfterMs` on a plain error: anyone who can reach the socket can write one.

| `next` | Do |
|---|---|
| `retry` | Encrypted: wait `retryAfterMs` if it is there (at most a minute), else a short delay. On an open connection, send the request again. Plain, before step 4: ignore `retryAfterMs`. The connection ends: connect again, at 1, 2, 5, then every 10 seconds. |
| `pair` | Encrypted: the app is no longer paired. Keep the key and id until the person connects again; then pair with a new client. Plain (unauthenticated, so not proof): offer "Try again" with the stored id first, and "Connect again" after that. Keep the stored id and pin until a new `paired` arrives. If a new pairing gives a pin that differs from the stored one, tell the person it is a different Gnomon, and ask before anything is replaced. |
| `update-app` | The app speaks a protocol Gnomon does not (`no-shared-protocol`). `protocols` names the one Gnomon speaks. Tell the person to update the app. |
| `update-gnomon` | Gnomon is older than the app needs. Tell the person to update Gnomon, and try again after they have. |
| `none` | Show `reason` as plain text. Change no stored state for a plain error, since it proves nothing before step 4. |

Before step 4 Gnomon sends a plain error for `hello`, and for step 3 in these cases: the request is refused; the id is unknown (`not-paired`, plain, sent before check B); the check fails; or the program is not allowed. Everything after check B is an encrypted answer to step 3: `not-paired` (a notification), `bye paused`, `identity-changed` and `development-off` (errors), and `busy` (sign-in); `development-off`, `app-limit`, `refused` (a bad parameter) and `pairing-closed` (pairing). A plain error is unauthenticated (see "One reader for every line"); an encrypted one is authenticated. The reasons, with their codes and `next` values:

| `reason` | Code and `next` | Meaning |
|---|---|---|
| `no-shared-protocol` | `UNSUPPORTED`, `update-app` or `update-gnomon` | No protocol in common (`protocols` names the one Gnomon speaks). |
| `not-paired` | `AUTH`, `pair` | The id is not known to Gnomon (plain, answer to step 3). Unauthenticated: see "One reader for every line". |
| `pairing-closed` | `FORBIDDEN`, `pair` | No pairing window is open. Open one in Gnomon. |
| `busy` | `UNAVAILABLE`, `retry` | Gnomon is busy with this app or with others. |
| `unavailable` | `UNAVAILABLE`, `retry` | Gnomon cannot answer now (its certificate, or a check). |
| `refused` | `BAD_REQUEST`, `none`, or `AUTH`, `none` | The request was refused. Not a retry: check the app. |
| `refused` | `AUTH`, `retry` | Only for an app whose own signature check failed during its update: Gnomon asks the app to try again. |
| `app-limit` | `BAD_REQUEST`, `none` | The paired-app limit is reached. Ask the person to remove an app in Gnomon. |
| `identity-changed` | `FORBIDDEN`, `pair` (encrypted, the answer to `auth`) | The app's program is not the one paired. Pair it again. |
| `development-off` | `FORBIDDEN`, `none` (encrypted, the answer to `auth`) | A development build, and development builds are off in Gnomon. |
| `expired` | (not sent as an error) | A grant that ran out is `bye expired` on an open connection. See "Ends and reconnecting". |

The show refusals, sent as encrypted errors (`code` and `next` as the contract gives them):

| `reason` | Code and `next` | Meaning |
|---|---|---|
| `not-found` | `NOT_FOUND`, `none` | No session with that alias in this app's list. |
| `not-allowed` | `FORBIDDEN`, `none` | Showing is off for this app. |
| `in-use` | `UNAVAILABLE`, `retry` | Another show is running. Send it again. |
| `rate-limited` | `RATE_LIMITED`, `retry` | More shows than `showPerMinute`. Send it again after `retryAfterMs`. |
| `password-open` | `UNAVAILABLE`, `retry` | A password prompt is open in Gnomon. Send it again. |
| `no-window` | `UNAVAILABLE`, `retry` | Gnomon could not open a window. Send it again. |

### Client refusals

The client checks Gnomon's answer, and each refusal ends the connection with `refused` and its reason. Store nothing, and act as shown:

| `reason` | Action |
|---|---|
| `no-certificate` | Gnomon has no certificate (a development Gnomon). Refuse. Only a development build may set `allowKernelPin`. |
| `bad-certificate` | The certificate is not Gnomon's or is damaged. Refuse, and tell the person. |
| `expired` | Gnomon's certificate has ended. Gnomon renews it: connect again on the ladder. |
| `wrong-pin` | A different Gnomon from the one paired. Stop, and offer to connect again. |
| `bad-server-key-id`, `bad-server-sig`, `bad-point`, `bad-commit`, `bad-client-sig`, `bad-identity`, `bad-message` | The answer is damaged or not signed as it should be. Refuse, and tell the person. |
| `no-shared-protocol` | Gnomon's answer names another protocol. Tell the person to update the app. |
| `sign-failed` | The app's keychain did not sign (locked, or the person cancelled), or the signer returned something that is not bytes. Nothing was sent. Ask the person to unlock or allow the app's key, then try again. |
| `bad-frame` | A line that the phase does not allow (a plain line after step 3, or an encrypted line at hello). Refuse. Tell the person only if it keeps happening. |
| `bad-json`, `bad-envelope`, `bad-tag`, `unknown-method`, `bad-result`, `bad-notification`, `bad-error` | A line that is not the protocol, or a payload that is not the contract's. Refuse. |
| `too-long` | A line over 4 MiB (or a frame over its limit). Refuse. |
| `wrong-state` | The object was used twice. Make a new client for each connection. |

The local refusals (no connection, nothing sent): `bad-alias`, `bad-limit` (a limit that is not a positive number or Infinity), `bad-socket-path` (empty, or too long for a Unix socket path), `cancelled` for a call whose signal was already aborted.

## Other languages: the protocol as text

Read this part if your app is not in TypeScript or Swift. Every line on the socket is one JSON-RPC 2.0 object with `"rpc": "gnomon-app:v1"`. Before step 4 each line is plain JSON. After step 4 each line is one encrypted frame: base64 of the sealed JSON, then a newline. A line from Gnomon has exactly one of `result`, `error` and `method` (a `null` counts as present), and `result` and `error` are objects: refuse any other line, and test your reader with `vectors/envelope-shapes.json`. After the answer to `hello`, the only plain line you may accept is an error that answers step 3. The whole handshake is below. The vectors in `vectors/app-channel-v1.json` give every value, and your implementation must reproduce them.

```ts
// snippet: low-level
import { AppClient, encodeRequest, readGnomonLine } from '@a-company/gnomon-app';

/** Signs in by hand, line by line. `write` sends one line, and `next` gives the next line from Gnomon. */
export async function signInByHand(
  write: (line: string) => void,
  next: () => Promise<string>,
  appId: string,
  pin: string,
  sign: (message: Uint8Array) => Uint8Array,
): Promise<AppClient> {
  const client = new AppClient({ mode: 'auth', appId, expectedPin: pin, sign });
  write(`${encodeRequest(1, 'hello', { ...client.hello() })}\n`);
  // the phase says what may come: at hello a plain line (a result, or an error); anything else is refused and ends the link
  const hello = readGnomonLine(await next(), 'hello');
  if (hello.kind !== 'result') throw new Error(`hello refused: ${JSON.stringify(hello)}`);
  const step = client.respond(hello.result); // checks Gnomon's identity, the pin and serverSig; nothing is sent before this
  write(`${encodeRequest(2, 'auth', { ...step })}\n`);
  // step 3's answer: a plain ERROR (unauthenticated), or an encrypted answer read with the channel
  const grant = readGnomonLine(await next(), 'step', client.channel);
  if (grant.kind !== 'result') throw new Error(`sign-in refused: ${JSON.stringify(grant)}`);
  write(client.channel!.seal(encodeRequest(3, 'view', {}))); // seal ends the line itself
  // after step 4 every line is encrypted; a change may come before the answer to id 3, and the list applies it (see "The list")
  for (;;) {
    const line = readGnomonLine(await next(), 'frames', client.channel);
    if (line.kind === 'result' && line.id === 3) return client;
    if (line.kind !== 'notification') throw new Error(`view refused: ${JSON.stringify(line)}`);
  }
}
```

### Sandboxed Mac apps

A sandboxed app needs one exception to reach Gnomon's socket. macOS treats the connection as network access to a path, so a
file exception (`temporary-exception.files.…`) does not allow it, and neither does `com.apple.security.network.client`: the
connection fails with `EPERM`. This one works, and it opens nothing but the socket:

```xml
<key>com.apple.security.temporary-exception.sbpl</key>
<array>
  <string>(allow network-outbound (literal (string-append (param "_HOME") "/.gnomon/app.sock")))</string>
</array>
```

- No app group, file access or network permission is needed for Gnomon.
- Find the socket in the account's home, not the app's: `NSHomeDirectory()` is the app's container in the sandbox. Use
  `getpwuid(getuid())` in Swift, as the quick start does, and `os.userInfo().homedir` in Node.
- Tested on macOS 15.7.3 with a sandboxed command-line program signed ad hoc, against a plain Unix socket. Not tested yet with a
  Developer ID signature, notarization or a running Gnomon. The key is a temporary exception, so do not expect the Mac App
  Store to accept it.
- Pairing needs a Developer ID signature. An app signed ad hoc is refused, with or without the sandbox.

### The socket, the limits and the deadlines

- **Socket:** `~/.gnomon/app.sock`, a Unix socket in Gnomon's home (the directory is owner-only). If there is no socket, or the connection is refused, Gnomon is not running with its app link: retry on the ladder.
- **Line limits:** a line you send is at most 16384 bytes (16 KiB); a line Gnomon sends is at most 4194304 bytes (4 MiB). A frame's limit counts its base64 characters, not counting the newline. A longer line closes the connection.
- **Unsent hold:** while 262144 bytes (256 KiB) of Gnomon's output are unsent to you, Gnomon holds view changes and sends one merged change later. You see fewer changes, never a wrong list.
- **Sign-in deadline:** from the connection to step 4 sealed, at most `signinTime` (5 seconds by default; 2 to 30 in the normal range, 120 with a warning). A refused `auth` connection has 1 second (`refusedStepMs`) to send step 3, and never more than `signinTime`.
- **Pairing window:** Gnomon's pairing window is open for `pairWindow` (2 minutes by default). When it runs out, `pair.ended` says `expired`.
- **Pace and shows:** `batchMs` (the pace in milliseconds; 250 by default) is the least time between changes. `showPerMinute` (6 by default) limits shows. `maxSessions` (256 by default) limits the list.
- **Frames:** each direction counts frames from 0, and at 2^24 frames or 64 GiB sealed in one direction the channel refuses with `exhausted`. Reconnect then.
- **Pairing connections send nothing after step 3.** A pairing connection has one request (`pair`) and then waits for `waiting` and `paired`. A line from the app after step 3 is a protocol error, and the connection closes. (For `auth`, one frame may follow step 3 before check B; Gnomon holds it and acts on it after check B. Send nothing else until step 4 arrives.)
- **Hello carries the v1 tag.** A `hello` with another tag is refused `refused`, not `no-shared-protocol`. `hello` offers protocol names, and `gnomon-app:v1` must be one of them.

### The handshake

Each side makes one new P-256 key per connection. The order is fixed.

1. **hello** (app, plain): `protocols: ["gnomon-app:v1"]`, `mode` (`auth` or `pair`), and `commit`: the base64 of the SHA-256 of the text `gnomon:app-commit:v1` `\n` mode `\n` clientEphemeral `\n` subject. The subject is the app id (`auth`) or the base64 public key (`pair`). `clientEphemeral` is the base64 of the app's new P-256 public key as X9.63: 65 bytes, 0x04 first.
2. **result** (Gnomon, plain): `protocol`, `serverEphemeral` (its P-256 key, X9.63 base64), `serverKeyId` (`gkey:v1:` and the hex SHA-256 of the UTF-8 of its Ed25519 public key in PEM, trailing newlines removed), `server` and `serverSig`. `serverSig` is Ed25519 over `S`, base64 of 64 bytes. `S` is the lines, joined with `\n` and no final newline: `gnomon:app-server:v1`, `gnomon-app:v1`, the offered protocols joined with `,`, the mode, the commit, `serverEphemeral`, `serverKeyId`, and the pin. Verify `serverSig` rather than comparing it: Ed25519 signing may be randomised.
   - `server` is either the **certificate** form, `{ cert, sig, certKey }`, or the development form, `{ publicKey }` (only with `allowKernelPin`). In the certificate form, `cert` is base64 of the bytes `gnomon:kernel-cert:v1` `\n` and a canonical JSON object (keys sorted, no spaces) of `boot`, `callerCdhash`, `expiresAt`, `issuedAt`, `kernelKeyId`, `logId`, `pid`, `pidVersion`, `pub`, `schemaVersion` (`gnomon-kernel-cert:v1`) and `startedAt`. `sig` is base64 of the DER ECDSA P-256 SHA-256 signature over those bytes by `certKey` (base64 X9.63). `pub` is Gnomon's Ed25519 key, and `expiresAt` must be later than the clock.
   - The **pin** is `cert:sha256:` and the hex SHA-256 of the 65 raw bytes of `certKey`. In the development form it is `kernel:` and the `serverKeyId`. Refuse a pin you did not store (`auth`).
3. **auth** or **pair** (app, plain): `clientEphemeral`, `sig`, and `appId` (`auth`) or `publicKey` (`pair`). `sig` is DER ECDSA P-256 SHA-256 over `A`: the domain (`gnomon:app-auth:v1` for `auth`, `gnomon:app-pair:v1` for `pair`), `\n`, the hex SHA-256 of `S`, `\n`, `clientEphemeral`, `\n`, and the subject. The app signs `A` with its key.
4. **result** (Gnomon, encrypted, after check B): `authed` (scopes, names, limits, `gnomonVersion`) or `waiting` (pair). Gnomon answers step 3 with a plain error or an encrypted notification when it refuses, as listed above.

Both sides then compute the same secret: ECDH P-256 gives 32 bytes (the x-coordinate). The salt is the SHA-256 of the UTF-8 of `A`. Then HKDF-SHA256 with that salt gives:

- the app-to-Gnomon key: 32 bytes, info `gnomon:app-keys:v1` `\n` `app-to-gnomon`;
- the Gnomon-to-app key: 32 bytes, info `gnomon:app-keys:v1` `\n` `gnomon-to-app`;
- the pairing code: 8 bytes, info `gnomon:app-keys:v1` `\n` `code`, read as a big-endian integer, taken mod 1000000 and written as six digits.

Frames are AES-256-GCM with no associated data. The 12-byte nonce is four zero bytes, then the frame counter as 8 big-endian bytes. The counter starts at 0 in each direction and advances by one for each successful frame. A frame is the sealed text (ciphertext, then the 16-byte tag), base64, and a newline. The app seals with the app-to-Gnomon key, and opens with the Gnomon-to-app key.

Gnomon checks check B (the program that connected is the one A checked) before it seals anything. A frame that fails to open closes the connection, and nothing more is read on it.

### Messages and methods

| Direction | Method | Kind | Plain or encrypted |
|---|---|---|---|
| app to Gnomon | `hello` | request | plain (step 1) |
| app to Gnomon | `auth`, `pair` | request | plain (step 3) |
| app to Gnomon | `view`, `show` | request | encrypted |
| Gnomon to app | result of `hello` | result | plain (step 2) |
| Gnomon to app | result of `auth`, `pair`, `view`, `show` | result | encrypted |
| Gnomon to app | `paired`, `pair.ended`, `view.changed`, `view.reset`, `bye`, `not-paired` | notification | encrypted |
| Gnomon to app | errors | error | plain before step 4, encrypted after |

The `pair.ended` reasons: `declined` (the person chose "Not now" on the card), `cancelled` (the person cancelled on the waiting screen, or the app disconnected), `expired` (the pairing window ran out), `failed` (the pairing failed in Gnomon). `paired` carries the app id.

The method names `paired`, `pair.ended`, `view.changed`, `view.reset`, `bye` and `not-paired` are this package's names for the contract's messages. An error's JSON-RPC `code` is `-32000`; the contract's named code is in `message` and `data.code`.

## Types, schemas and validation

`dist/index.d.ts` declares every type, with no import of any contract package: the message payloads (for example `ViewChangedPayload`, `HelloPayload`), the envelope types, `AppClient`, `AppServer`, `AppChannel`, `GnomonApp`, `HeldView`, and `readGnomonLine`. The JSON Schemas for the same payloads are in `schemas/`.

There are two readers of the same schemas, and you need the right one:

- `validateMessage(name, payload)` is **strict**. Use it for a message your app writes: it refuses an extra field, a non-canonical base64, a key or commit of the wrong length, and a malformed protocol name.
- `readIncoming(name, payload)` is **tolerant**. Use it for a message Gnomon sends. It ignores an extra field, because the protocol may add one. It still checks every field it reads, base64 included.

The `agent` of a session is open: `"claude" | "local" | (string & {})`, so a switch on it needs a default. Your app must tolerate unknown `agent` values and extra fields it does not read.

## What an app must do

- Use the package's client or channel code rather than its own, if its language allows. Otherwise write its own and pass the vectors (below).
- Connect from its main signed process, and keep plugins and helpers out of that process. Open the socket from the app's own process, and never hand the socket to a child: a child that reads an inherited socket can write every line itself.
- Turn off switches that let it run other code. For Electron, see the fuses below.
- At start, before anything prints, point stdin, stdout and stderr at `/dev/null` if any of them is a socket.
- Keep its key in the keychain, usable without a prompt, and store the pin beside it.
- Show the pairing code only after the encrypted `waiting` result, and make one pairing attempt per press.
- Treat titles, labels and branches as plain text: never markup, never input to a model.
- Never set `allowKernelPin` in a release build. It accepts a Gnomon with no certificate and pins its key, which only a development Gnomon can be.
- Use one client, or one channel, per connection. A reused one is refused (`wrong-state`).
- Use Apple's App Sandbox, with an exception for the one socket. See "Sandboxed Mac apps" below: the file exceptions do not work for it.
- Change no stored state because of a plain error. It proves nothing before step 4.
- Keep its key and id after `not-paired` until the person connects again.
- Renew nothing itself: the certificate is Gnomon's. Retry `UNAVAILABLE`, and stop and offer to connect again on a wrong pin.

### Electron apps

Set the fuses with `@electron/fuses` when you package the app, before you sign it: a fuse changed after signing breaks the signature. See <https://www.electronjs.org/docs/latest/tutorial/fuses>. Use exactly these options:

| Fuse | Value | Why |
|---|---|---|
| `RunAsNode` | off | Stops `ELECTRON_RUN_AS_NODE` from turning the app into a plain Node program. |
| `EnableNodeOptionsEnvironmentVariable` | off | Stops `NODE_OPTIONS` from loading code into the app. |
| `EnableNodeCliInspectArguments` | off | Stops `--inspect` and its relatives from opening a debugger. |
| `EnableEmbeddedAsarIntegrityValidation` | on | The app checks its asar archive against the hash in its signature. |
| `OnlyLoadAppFromAsar` | on | The app loads code only from the signed asar archive. |

With `RunAsNode` off, `child_process.fork` fails, because the child would start Electron rather than Node. Start the connection's helper code with Electron's Utility Processes (`utilityProcess.fork`) instead. Keep the connection in the main process, and do not expose the key to a renderer.

## Vectors

`vectors/app-channel-v1.json` holds fixed test keys (not secrets) and every value of the handshake and the frames, for an auth run and a pair run:

- the commit, the signed preimage `S`, the client preimage `A`, the salt, the shared secret, both channel keys and the pairing code;
- the four frame lines (both directions, both modes), each with its newline, which are JSON-RPC envelopes;
- 44 refusals, each with the reason it must give: a changed field, a bad point, a commit that does not match, an expired certificate, a wrong pin, a server key that does not match `serverKeyId`, the four non-canonical base64 forms on the result, the step and a frame, a reused, skipped or reflected frame, a newline inside a frame, and protocol names of the wrong form or a version Gnomon does not speak;
- 2 `accepted` outcomes (the certificate one tick before `expiresAt`, and a successful development form), a full pair handshake whose shared secret starts with a zero byte (`zeroSecret`), and a successful development handshake (`development`).

ECDSA signatures are randomised, so the recorded `sig` values are verified, not compared. Ed25519 `serverSig` is also verified rather than compared, where an implementation signs with randomised Ed25519 (CryptoKit does).

Regenerate with `npx tsx scripts/make-vectors.ts` (from the package folder) after a change to the contracts; the tests in the Gnomon kernel and in this package fail until the vectors agree with the code.

## Fixtures and the replay

`fixtures/` holds one recorded sequence per situation. Each step is a reply, a notification or an error in the protocol's own terms; the replay encodes every step with the protocol's encoders, so a fixture the encoders refuse is refused when it is written.

| Fixture | Situation |
|---|---|
| `pairing` | A new app pairs: `waiting`, then `paired`. |
| `pairing-closed` | A pairing when no window is open: a plain error to `hello`. |
| `reconnect` | A paired app signs in with `auth`, then asks for its view. |
| `reconnect-after-paused` | The person turns the app back on: the same id and pin sign in again. |
| `show-and-refusals` | One session in view; the show is `shown`, then each show refusal in turn. |
| `ten-sessions-changing` | Ten sessions, then changes in order on one connection. |
| `missed-change` | A change against a base the app does not hold: the app asks for a view, and the snapshot answers. |
| `names-off` | Names turned off: sessions carry no title, branch or label. |
| `stop`, `restart` | Gnomon stops or restarts: `bye` with `stopping` or `restarting`. |
| `paused`, `paused-on-sign-in` | Turned off in Gnomon: `bye paused` after the view, or as the answer to a sign-in. |
| `revoked`, `expired` | `bye revoked` or `bye expired` while connected. |
| `not-paired-on-sign-in` | A sign-in answered by an encrypted `not-paired`. |
| `unknown-app-on-sign-in` | A sign-in answered by a plain `not-paired` error, before step 4. |
| `identity-changed-on-sign-in`, `development-off-on-sign-in` | An encrypted refusal in answer to sign-in, after check B: `identity-changed` or `development-off`. |
| `view-reset` | The list is reset: the app asks for the view again, and the snapshot answers. |
| `truncated-list` | The list was cut at `maxSessions`: its snapshot says `truncated`. |
| `crash` | The connection ends with no bye. |
| `version-mismatch` | The app speaks another protocol: a plain error to `hello`. |

Play one to your app over the real encrypted handshake:

```sh
gnomon-app-replay --socket /tmp/example-app.sock --fixture fixtures/reconnect.json [--seed text]
```

The replay makes throwaway keys: an Ed25519 kernel key, a P-256 certificate key and a 24-hour certificate. It prints `listening on`, then its `pin` and the `app` id it accepts, and it listens on the socket path you give. It refuses any path inside the real Gnomon home, whatever its letter case or the symlinks on the way, and any path that already exists. It removes the socket on exit. Nothing it sends is signed by a real Gnomon. A fixture's first error to `hello` or `step` is a plain answer to that handshake message and ends the connection. `answer` is the encrypted form, in answer to step 3 (`identity-changed-on-sign-in`); it is also the first frame only.

## Swift

`swift/` is a Swift package (`GnomonAppChannel`, CryptoKit only) with the same channel, the same envelope helpers (`AppEnvelope`) and the same refusals, and a peer executable, `gnomon-app-peer`, used by the live tests. It runs on macOS. Run it with `node scripts/swift-test.mjs` (or `npm run test:swift`); on other platforms the script says so and exits cleanly.

The Swift channel matches the TypeScript one in its names and its bytes. Two details are the same as in TypeScript: `seal` returns its line with the trailing newline, and `open` takes a line without one. The client's channel is `client.channel`, as in TypeScript, and its type is `AppFrames`. `AppClient` is one connection too: `hello()` throws after the first call. `readGnomonLine(_:phase:channel:)` is the phase-checked reader that the example uses (a plain line is read only where the phase allows it); `AppEnvelope.parse` only parses and does not know the phase.

```swift
// snippet: swift-quick-start
import CryptoKit
import Darwin
import Foundation
import GnomonAppChannel

/// One Unix socket to Gnomon's app socket, with line reads. POSIX, so the example needs no package of its own.
final class LineSocket {
    private let fd: Int32
    private var buffered = Data()

    init(path: String) throws {
        fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { throw POSIXError(.EIO) }
        // a write to a socket that Gnomon has closed must fail with an error, not end this process with SIGPIPE
        var noSigPipe: Int32 = 1
        _ = setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))
        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let bytes = Array(path.utf8CString)
        guard bytes.count <= MemoryLayout.size(ofValue: addr.sun_path) else { throw POSIXError(.ENAMETOOLONG) }
        withUnsafeMutableBytes(of: &addr.sun_path) { raw in
            raw.copyBytes(from: bytes.map { UInt8(bitPattern: $0) })
        }
        let size = socklen_t(MemoryLayout<sockaddr_un>.size)
        let result = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, size) }
        }
        guard result == 0 else { throw POSIXError(.ECONNREFUSED) }
    }

    deinit { close(fd) }

    /// Writes exact bytes. A plain line needs its newline from the caller; a sealed line already has it.
    func write(_ text: String) throws {
        let data = Array(text.utf8)
        var sent = 0
        while sent < data.count {
            let n = data.withUnsafeBytes { Darwin.write(fd, $0.baseAddress! + sent, data.count - sent) }
            guard n > 0 else { throw POSIXError(.EIO) }
            sent += n
        }
    }

    /// Reads one line, without its newline.
    func readLine() throws -> String {
        while true {
            if let nl = buffered.firstIndex(of: 0x0A) {
                let line = buffered[buffered.startIndex ..< nl]
                buffered.removeSubrange(buffered.startIndex ... nl)
                return String(decoding: line, as: UTF8.self)
            }
            var chunk = [UInt8](repeating: 0, count: 4096)
            let n = read(fd, &chunk, chunk.count)
            guard n > 0 else { throw POSIXError(.ECONNRESET) }
            buffered.append(contentsOf: chunk[0 ..< n])
        }
    }
}

/// The answer to request `id`, read in the frames phase. A line with no id is a notification (a change the list is owed):
/// the real client applies it, and this example only skips it. Anything else is an error.
func answer(_ socket: LineSocket, _ channel: AppFrames, id: Int) throws -> [String: Any] {
    while true {
        let line = try readGnomonLine(try socket.readLine(), phase: .frames, channel: channel)
        if let got = line.envelope["id"] as? Int, got == id { return line.envelope }
        if line.envelope["method"] == nil { throw AppRefusal("unexpected line while waiting for request \(id)") }
    }
}

/// The account's home. In a sandboxed app, NSHomeDirectory() is the app's own container instead.
func realHome() -> String {
    guard let entry = getpwuid(getuid()) else { return NSHomeDirectory() }
    return String(cString: entry.pointee.pw_dir)
}

func signInExample() throws {
    let environment = ProcessInfo.processInfo.environment
    let socketPath = environment["GNOMON_APP_SOCKET"] ?? realHome() + "/.gnomon/app.sock"
    let appId = environment["GNOMON_APP_ID"] ?? ""
    let pin = environment["GNOMON_APP_PIN"] ?? ""
    // A stand-in for the keychain key: a real app signs with the key it keeps in the keychain.
    let key = try P256.Signing.PrivateKey(rawRepresentation: dataFromHex(environment["GNOMON_APP_TEST_KEY"] ?? ""))

    let client = try AppClient(mode: "auth", appId: appId, sign: { try key.signature(for: $0).derRepresentation }, expectedPin: pin)
    let socket = try LineSocket(path: socketPath)

    try socket.write(try AppEnvelope.line(AppEnvelope.request(id: 1, method: "hello", params: try client.hello())) + "\n")
    // at hello a plain line only: a result, or Gnomon's reason for the refusal
    let hello = try readGnomonLine(try socket.readLine(), phase: .hello, channel: nil).envelope
    guard let helloResult = hello["result"] as? [String: Any] else {
        let data = (hello["error"] as? [String: Any])?["data"] as? [String: Any]
        throw AppRefusal("hello refused: \(data?["reason"] ?? "unknown")")
    }

    let step = try client.respond(helloResult)
    try socket.write(try AppEnvelope.line(AppEnvelope.request(id: 2, method: "auth", params: step)) + "\n")
    // step 3's answer: a plain error (unauthenticated: .encrypted is false), or an encrypted answer read with the channel
    let answer2 = try readGnomonLine(try socket.readLine(), phase: .step, channel: client.channel)
    guard answer2.authenticated, answer2.envelope["result"] != nil else {
        let data = (answer2.envelope["error"] as? [String: Any])?["data"] as? [String: Any]
        throw AppRefusal("sign-in refused (\(answer2.encrypted ? "encrypted" : "plain")): \(data?["reason"] ?? "other")")
    }

    try socket.write(try client.channel!.seal(try AppEnvelope.line(AppEnvelope.request(id: 3, method: "view", params: [:]))))
    let list = try answer(socket, client.channel!, id: 3)
    guard let snapshot = list["result"] as? [String: Any] else {
        let data = (list["error"] as? [String: Any])?["data"] as? [String: Any]
        throw AppRefusal("view refused: \(data?["reason"] ?? "other")")
    }
    let sessions = snapshot["sessions"] as? [[String: Any]] ?? []
    print("signed in, \(sessions.count) sessions in view")

    if let alias = sessions.first?["alias"] as? String {
        try socket.write(try client.channel!.seal(try AppEnvelope.line(AppEnvelope.request(id: 4, method: "show", params: ["alias": alias]))))
        let reply = try answer(socket, client.channel!, id: 4)
        print(reply["result"] != nil ? "shown: true" : "show refused")
    }
}

do {
    try signInExample()
} catch {
    print("gnomon-app: \(error)")
}
```

In your app's `Package.swift`, add the package by its path. Its identity is the folder name, `swift`:

```swift
// snippet: swift-package
// dependencies: [.package(path: "path/to/gnomon-app/swift")]
// targets: [.executableTarget(name: "app", dependencies: [.product(name: "GnomonAppChannel", package: "swift")], path: "Sources/app")]
```

Swift has no equivalent of `GnomonApp`: the list rules above (the snapshot, `base` and `rev`, `gone`, one `view` at a time) are yours to keep, as in `HeldView`.

## Scripts

| Script | What it does |
|---|---|
| `npm run build` | Bundles `dist/` (the channel, the protocol, the client, the validators, the replay), writes `schemas/` and `src/generated/messages.ts`, and emits declarations |
| `npm test` | The TypeScript tests: fixtures, the replay through its bin link, the client over a real socket, the README's snippets compiled and run, the live handshake with the Swift peer, and the packed package (installed outside the repo, a strict consumer, the file allowlist) |
| `npm run test:swift` | Swift build and XCTest against the vectors (macOS only) |
| `npx tsx scripts/make-vectors.ts` | Rewrites `vectors/` from the channel |
| `npx tsx scripts/make-fixtures.ts` | Rewrites `fixtures/` and checks them by encoding |

## Packaging

The package ships `dist/`, `schemas/`, `vectors/`, `fixtures/`, the Swift package's manifest and sources, and this README. The Swift build output is not shipped. There are no runtime dependencies: the bundle uses only Node's `crypto`, `net`, `fs`, `os`, `path`, `readline` and `url` modules, and CryptoKit in Swift.

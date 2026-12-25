# @a-company/gnomon-app

The app side of `gnomon-app:v1`: the protocol a local macOS app uses to see the live sessions of a paired Gnomon and to ask Gnomon to show one. An app can read the list and ask for a window. It cannot send text, approve anything or read transcripts.

This package gives you, for building an app:

- the channel and the handshake (TypeScript, zero runtime dependencies, built from the same source the Gnomon kernel runs);
- the same channel in Swift, using only CryptoKit (`swift/`);
- the JSON-RPC 2.0 messages, their encoders and strict readers;
- TypeScript types and JSON Schemas for every message, generated from the contracts;
- vectors with fixed keys and exact bytes, which any implementation must reproduce;
- recorded fixtures for each situation an app meets;
- `gnomon-app-replay`, which plays a fixture to your app over the real encrypted handshake.

The package has its own version and is not part of the Gnomon version set.

## Quick start: pair an app, then reconnect

Every line on the socket is one JSON-RPC 2.0 object with `"rpc": "gnomon-app:v1"`. Before step 4 those lines are plain; after it, each line is one encrypted frame holding the same JSON. One `AppClient` serves one connection: make a new one each time you connect.

```ts
import { AppClient, encodeRequest, parseFromGnomon } from '@a-company/gnomon-app';

// 1. Pairing. The app makes a P-256 key in its keychain and gives the public half.
const client = new AppClient({
  mode: 'pair',
  publicKey: appPublicKeyBase64,        // X9.63, 65 bytes, base64
  sign: (message) => keychainSign(message), // P-256 ECDSA, SHA-256, DER
});

socket.write(encodeRequest(1, 'hello', client.hello()) + '\n');      // step 1
const result = parseFromGnomon(await readLine());                    // step 2, plain
const step = client.respond(result.result);                          // checks Gnomon; step 3
socket.write(encodeRequest(2, 'pair', step) + '\n');                 // step 3

const waiting = parseFromGnomon(client.channel!.open(await readLine())); // encrypted: { state: 'waiting' }
showPairingCode(client.pairingCode!);   // show the code only now, and compare it with the one Gnomon shows

const paired = parseFromGnomon(client.channel!.open(await readLine()));  // encrypted notification
// paired.kind === 'notification', paired.method === 'paired', paired.params.appId === 'app:01H...'
storeAppIdAndPin(paired.params.appId, client.pin!);  // store BOTH, now, after the encrypted paired
```

Store the app id and the pin only after the encrypted `paired` notification. `client.pin` is set once `respond()` has succeeded, and it is the proof of which Gnomon you paired with. Keep the pin with the key, in the keychain.

To reconnect later, use the stored id and pin. Do not pair again:

```ts
const client = new AppClient({
  mode: 'auth',
  appId: storedAppId,
  sign: (message) => keychainSign(message),
  expectedPin: storedPin,               // a different pin is refused: wrong-pin
});
socket.write(encodeRequest(1, 'hello', client.hello()) + '\n');
const step = client.respond(parseFromGnomon(await readLine()).result);
socket.write(encodeRequest(2, 'auth', step) + '\n');
const grant = parseFromGnomon(client.channel!.open(await readLine()));   // authed: scopes, names, limits
socket.write(client.channel!.seal(encodeRequest(3, 'view', {})));          // ask for the list
const view = parseFromGnomon(client.channel!.open(await readLine()));    // viewSnapshot
socket.write(client.channel!.seal(encodeRequest(4, 'show', { alias })));  // a show: showed, or an error
```

Frames arrive after the result: `view.changed`, `view.reset`, `bye` and `not-paired` are notifications; `view` and `show` are requests with results. `client.channel!.seal` already ends its line with a newline; `open` takes a line without one.

`AppClient` throws `AppChannelError` with a `reason` for every refusal. A refusal closes the object: start again with a new `AppClient`.

### When something goes wrong: the `next` of an error

An error is a JSON-RPC error with `data.code`, `data.reason`, `data.next` and, where the contract sends them, `data.retryAfterMs` and `data.protocols`. Do what `next` says:

| `next` | Do |
|---|---|
| `retry` | Wait `retryAfterMs` if it is there, otherwise a short delay, then connect again. For `UNAVAILABLE`, keep trying at 1, 2, 5, then every 10 seconds. |
| `pair` | The app is no longer paired (`not-paired`, or an expired grant). Forget nothing yet: ask the person to connect again, then pair with a new `AppClient`. |
| `update-app` | The app speaks a protocol Gnomon does not (`no-shared-protocol`). `data.protocols` names the one Gnomon speaks. The fault is in the app: tell the person to update the app. |
| `update-gnomon` | Gnomon is older than the app needs. The fault is in Gnomon: tell the person to update Gnomon, and retry after they have. |
| `none` | Show `data.reason` as plain text. Change no stored state for a plain error (one before step 4). `app-limit` is one of these: the paired-app limit is reached, so ask the person to remove an app in Gnomon; do not retry by yourself. |

Gnomon's `bye` notification says why it is leaving. Each reason has its own action:

| `bye` `why` | Do |
|---|---|
| `stopping` or `restarting` | Gnomon is coming back. Mark the view as old and reconnect at 1, 2, 5, then every 10 seconds. |
| `paused` | Turned off in Gnomon: the pairing stands. Keep the key and id. Say "Turned off in Gnomon", never ask to pair, and retry slowly (every minute or so, or when the person opens the app). |
| `revoked` | The person disconnected this app in Gnomon. Forget the connection and ask the person to connect again. |
| `expired` | The grant ran out. Ask the person to connect again. |

### Shows, one at a time

A `show` asks Gnomon to open one session. Send one show at a time, and wait for its answer before you ask again. A second show sent while one is pending is answered `in-use`: the connection stays open and nothing is disconnected, so the app simply waits and retries. The same holds for a show refused because a window is busy.

## The handshake

Each side makes one new P-256 key per connection. The order is fixed.

1. The app sends `hello`: `protocols: ['gnomon-app:v1']`, `mode`, and `commit`, the base64 SHA-256 of the domain `gnomon:app-commit:v1`, the mode, the app's ephemeral key and its subject (the app id, or the public key when pairing).
2. Gnomon answers with its result: its ephemeral key, `serverKeyId`, its `server` identity (a certificate, or the development key) and `serverSig`, an Ed25519 signature over `S`.
3. The app checks the identity, the pin, `serverKeyId` and `serverSig`, then sends `auth` or `pair` with `clientEphemeral`, `sig` and its `appId` or `publicKey`. `sig` is ECDSA over `A`.
4. Gnomon checks the commit, the point and `sig`, then sends its encrypted answer. Both sides derive the keys with ECDH and HKDF, and the pairing code from the same secret. Gnomon's side may seal nothing until the socket has done its own check (check B).

The exact byte layouts are in `@a-company/gnomon-contracts` (`app.ts`), and the vectors in `vectors/app-channel-v1.json` give every value.

## Protocol names and messages

Protocol names have the form `name:vN` (lower-case words, a colon, then `v` and a number). `gnomon-app:v1` is the one this package speaks. A hello that offers a name of another form is refused.

| Direction | Method | Kind | Plain or encrypted |
|---|---|---|---|
| app to Gnomon | `hello` | request | plain (step 1) |
| app to Gnomon | `auth`, `pair` | request | plain (step 3) |
| app to Gnomon | `view`, `show` | request | encrypted |
| Gnomon to app | result of `hello` | result | plain (step 2) |
| Gnomon to app | result of `auth`, `pair`, `view`, `show` | result | encrypted |
| Gnomon to app | `paired`, `pair.ended`, `view.changed`, `view.reset`, `bye`, `not-paired` | notification | encrypted |
| Gnomon to app | errors | error | plain before step 4, encrypted after |

The method names `paired`, `pair.ended`, `view.changed`, `view.reset`, `bye` and `not-paired` are this package's names for the contract's messages. An error's JSON-RPC `code` is `-32000`; the contract's named code is in `message` and `data.code`.

## Types and schemas

`dist/index.d.ts` declares every type, with no import of any contract package: the message payloads (for example `ViewChangedPayload`, `HelloPayload`), the envelope types, `AppClient`, `AppServer` and `AppChannel`. The JSON Schemas for the same payloads are in `schemas/`. `validateMessage(name, payload)` checks a payload against its schema and returns the problems found.

The generated `agent` type is open: `"claude" | "local" | (string & {})`, so a switch on it needs a default. Your app must tolerate unknown `agent` values and extra fields it does not read; `parseFromGnomon` accepts them.

## What an app must do

- Use the package's channel code rather than its own, if its language allows. Otherwise write its own and pass the vectors (below).
- Connect from its main signed process, and keep plugins and helpers out of that process. A borrowed socket is why: if another program started your app with the socket as its standard input or output, that program can write every line itself, and the app's checks would name the genuine app. Only an app that never reads from an inherited socket is told apart. So open the socket from the app's own process, and do not hand it to a child.
- Turn off switches that let it run other code. For Electron, see the fuses below.
- At start, before anything prints, point stdin, stdout and stderr at `/dev/null` if any of them is a socket.
- Keep its key in the keychain, usable without a prompt, and store the pin beside it.
- Show the pairing code only after the encrypted `waiting` result, and make one pairing attempt per press.
- Treat titles, labels and branches as plain text: never markup, never input to a model.
- Ignore the development socket path in release builds.
- Never set `allowKernelPin` in a release build. It accepts a Gnomon with no certificate and pins its key, which only a development Gnomon can be. A release app must refuse it.
- Use one `AppClient` per connection. A reused client is refused (`wrong-state`).
- Use Apple's App Sandbox, with an exception for the one socket path. Test that the exception allows the connection early.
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
- the exact frame lines in both directions, which are JSON-RPC envelopes;
- 44 refusals with the reason each must give: a changed field, a bad point, a commit that does not match, an expired certificate, a wrong pin, a server key that does not match `serverKeyId`, the four non-canonical base64 forms on the result, the step and a frame, a reused, skipped or reflected frame, a newline inside a frame, and protocol names of the wrong form or a version Gnomon does not speak.

Besides the refusals, the file holds 2 `accepted` outcomes (the certificate one tick before `expiresAt`, and a successful development form), a full pair handshake whose shared secret starts with a zero byte (`zeroSecret`), and a successful development handshake (`development`).

ECDSA signatures are randomised, so the recorded `sig` values are verified, not compared. Ed25519 `serverSig` is also verified rather than compared where an implementation signs with randomised Ed25519 (CryptoKit does).

Regenerate with `npx tsx scripts/make-vectors.ts` (from the package folder) after a change to the contracts; the tests in the Gnomon kernel and in this package fail until the vectors agree with the code.

## Fixtures and replay

`fixtures/` holds one recorded sequence per situation: `pairing`, `reconnect`, `ten-sessions-changing`, `names-off`, `show-and-refusals`, `stop`, `restart`, `paused`, `reconnect-after-paused`, `crash`, `revoked`, `expired`, `version-mismatch` and `missed-change`. Each step is a reply, a notification or an error in the protocol's own terms; the replay encodes every step with the protocol's encoders, so a fixture the encoders refuse is refused when it is written.

Play one to your app over the real encrypted handshake:

```sh
gnomon-app-replay --socket /tmp/example-app.sock --fixture fixtures/reconnect.json
```

The replay makes throwaway keys: an Ed25519 kernel key, a P-256 certificate key and a 24-hour certificate. It listens on the socket path you give. It refuses any path inside the real Gnomon home, whatever its letter case or the symlinks on the way, and any path that already exists. It removes the socket on exit. Nothing it sends is signed by a real Gnomon.

## Swift

`swift/` is a Swift package (`GnomonAppChannel`, CryptoKit only) with the same channel, the same envelope helpers (`AppEnvelope`) and the same refusals, and a peer executable, `gnomon-app-peer`, used by the live tests. It runs on macOS. Run it with `node scripts/swift-test.mjs` (or `npm run test:swift`); on other platforms the script says so and exits cleanly. A Swift `AppClient` is one connection too: `hello()` throws after the first call.

## Scripts

| Script | What it does |
|---|---|
| `npm run build` | Bundles `dist/` (the channel, the protocol, the validators, the replay), writes `schemas/` and `src/generated/messages.ts`, and emits declarations |
| `npm test` | The TypeScript tests: fixtures, the replay over a socket, the live handshake with the Swift peer, and the packed package (installed outside the repo, a strict consumer, the file allowlist) |
| `npm run test:swift` | Swift build and XCTest against the vectors (macOS only) |
| `npx tsx scripts/make-vectors.ts` | Rewrites `vectors/` from the channel |
| `npx tsx scripts/make-fixtures.ts` | Rewrites `fixtures/` and checks them by encoding |

## Packaging

The package ships `dist/`, `schemas/`, `vectors/`, `fixtures/`, the Swift package's manifest and sources, and this README. The Swift build output is not shipped. There are no runtime dependencies: the bundle uses only Node's `crypto`, `net`, `fs`, `os`, `path` and `readline` modules, and CryptoKit in Swift.

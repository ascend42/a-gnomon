# Launch look hint: design and ruling, 2026-12-15

Founder ruling: fix the start flash in the linked-sessions arc. Design by Arky, ruled by Aegis ("build with these changes", no critical or high finding). Not built yet.

## Problem

Slices 5-6 made the kernel hold display preferences and the page apply them from the auth result; the shell is held unpainted until then. But for about 90 ms the EMPTY ground is themed from the same-origin cache or, when the cache is empty, the OS colour scheme. The web port, so the origin, changes at every kernel start, so the cache is empty at start: a dark Mac with Day chosen shows a dark blank ground at every start.

## Design

- The kernel adds a closed look hint to the launch grant for a device whose stored theme is `day` or `night`. `auto`, no stored prefs, or an evicted device: nothing is sent, and boot.js keeps the OS guess (correct for `auto`).
- Fragment grammar, in this key order: `#launch=<t>&k=<spki>[&look=day|night][&cwd=…]` (the CLI appends `&cwd` after the kernel's URL: `cli/launch-tty.ts:130,140`, `bare-cli.ts:230`).
- Kernel read: a second named reader on the prefs fold, `ConfigPrefs.lookHint(deviceId): 'day' | 'night' | null`, handed by the daemon to WebEndpoint as the option `launchLook`, called once in `#mintLaunch` (`kernel/web/endpoint.ts:336-344`).
- Gnomon.app builds its own URL from channel-line fields (`cli/launch-tty.ts:334`, `gnomon-wrapper/src/contract.rs:24-26`): an optional `look` field on `gnomon-wrapper-channel:v1`, so the fix reaches the app with a new signed wrapper build. No version bump: the Rust parser reads by key and ignores unknown fields; old and new pairs both work.
- Rejected: a cookie (G-WEB-04 forbids cookies; every local web server on 127.0.0.1 could read and set it); the wrapper's own copy (a second store that drifts); a per-launch index.html (the bundle is pinned by hash).
- No pinned id moves: `gui.open` already returns `{url, expiresAt, cwdHint?}` (`socket/gui-open.ts:74`) and the fragment grammar is not in gnomon-contracts. Only the GUI bundle hash and the wrapper's compiled pin move.

## Aegis's required changes

1. Call `launchLook` BEFORE `access.mint` (`endpoint.ts:340-342`); wrap it so a throw yields no hint and never fails or refunds a mint.
2. Compose the URL from a fixed table, never by interpolating the value. Keep the look out of the launch binding, `status()` and every log row.
3. boot.js: one regex anchored on the whole `#launch=` grammar, `look` before the optional `cwd`; precedence look, then cache, then OS; it never writes the look to storage or the page. It alone stays tolerant: no match falls through.
4. `gnomon-gui/src/core/launch.ts`: admit only `look` in {day, night}; any other value, a duplicate, or `look` on a setup fragment returns null (not a fragment the kernel built). `parseSetupFragment` is unchanged.
5. Rust (`contract.rs`): `Option<Look>` as an enum; a present value that is not a string in the set is an `Err`; `url()` emits the static `&look=day` or `&look=night`, never the received string.
6. The auth result's preferences still win over the hint.

## The fence (test/config-prefs-fence.test.ts)

- The prototype is exactly `constructor, forDevice, lookHint, observe, request, seed`; the `#byDevice.get(` count goes from 3 to 4.
- `lookHint` returns only 'day' | 'night' | null and cannot throw.
- The daemon names `configPrefs.lookHint` once, on a line starting `launchLook:`.
- `launchLook` appears in endpoint.ts only, called once with `asker.deviceId`; `lookHint|launchLook` joins the forbidden-name scan, with endpoint.ts allowed for `launchLook` only.

## Spec sentences

- Section 11.3, replacing the last sentence of "Never in prefs": "The kernel never reads the prefs fold to decide anything. It has two readers: one fills the `auth` result, and one gives the launch grant of the device's own launch a look hint, `day`, `night` or nothing."
- Section 11.2 rule 2: "A launch fragment may carry `&look=day|night`: an unverified display hint for the first frame, never stored, replaced by the `auth` result."

## Required tests

- The fence edits above.
- Parser vectors: `look=dusk`, a duplicated `look`, `look` on a setup fragment, `look` without `k`: each null.
- Rust: `url()` exact for day, night and absent; `"look":"x"` and `"look":1` refused.
- `test/wrapper-channel.test.ts:104`: the pinned key set, with and without `look`.
- Endpoint: a throwing `launchLook` still mints; the look is in no log row.
- Real browser (`test/gui-prefs-browser-darwin.test.ts`, URL builder near :205): with dark OS emulation, an empty cache and stored `day`, `data-theme` is `day` at the FIRST frame, the hash is cleared, and boot wrote no theme entry to localStorage.
- `CLIENT_API_ID` unchanged.

## Worst case, stated

A local process that opens a crafted launch link can flip the empty ground between the two shipped themes for at most 800 ms. Nothing else.

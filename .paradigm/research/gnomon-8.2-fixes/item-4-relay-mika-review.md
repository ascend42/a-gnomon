## Mika review: mod relay wording (fix/gnomon-mod-relay)

**Verdict: approved with fixes.** The build and the styling are fine. The fixes are all wording, plus one line in the Mods row that contradicts the new one. This review covers visual fit and words only. It can't tell us whether someone who isn't an expert knows what to do when their drive is unplugged. The cheapest way to find out: show the founder the refused row with a real drive unplugged, then ask "what would you do now?"

### Checks
- `atelier system which packages/gnomon-gui/src/ui/mods-panel.ts` returns gnomon.
- `atelier check` on `mods-panel.ts` and `core/mods.ts`: 2 files, 0 fail, 0 warn.
- The new row reuses `.meta.mod-result.fail` with `role=status`, the same as its sibling `setupSkipped`. It wraps (`overflow-wrap: anywhere`), and the red reads in both themes.

### Rendered (1280×813, day and night)
No fixture existed for either state. I copied the GUI package into the scratchpad and added review-only fixtures there, so the builder's tree is untouched:
- `zz-relay-refused`: neurons with `relayRefused: "drive not connected"`
- `zz-relay-remount`: `relayRefused: "drive remounted: approve again"`
- `zz-relay-card`: the setup card with the `planGrant` lines, written by hand from the helpers. The card is isolated, expanded and scrolled to the new lines.

Screenshots are in `/private/tmp/claude-501/-Users-ascend-Documents-GitHub-a-paradigm/b939ec34-6e15-4898-bd0d-7d90659b14bc/scratchpad/relay/shots/`:
- `zz-relay-refused-day.png`, `zz-relay-refused-night.png`
- `zz-relay-remount-day.png`, `zz-relay-remount-night.png`
- `zz-relay-card-day.png`, `zz-relay-card-night.png`

**Fixture to add to the product:** a `mods-relay-refused` fixture. Use `modSetupStatus` with neurons set to `launch:'ok'`, `overridden:true` and `relayRefused`, plus a `mods-relay-card` stack card, so the next shot run covers both states.

### Findings, worst for the user first

1. **The row contradicts itself.** In `packages/gnomon-gui/src/core/mods.ts:527`, `mcpText` still says `gm_gnomon_neurons · passed to new sessions · your launch override` directly above `not started: …`. Rule: `functional-states-say-what-happened`. When `m.mcp.relayRefused` is set, the MCP line should read:
   - Before: `${server} · passed to new sessions`
   - After: `${server} · not passed to new sessions (see below)`
   - Or drop "passed to new sessions" and keep the refusal as the only status.

2. **The refused line names neither the drive nor the next step.** At `mods-panel.ts:168` the GUI prefix is fine (`not started: `). The kernel's reasons are where the fix belongs, in `packages/gnomon/src/kernel/desk/mcp-write-roots.ts`. Each should name the thing and the next step:
   - `:88` `drive not connected` → `drive ${name} isn't connected: connect it, and the next new session starts it` (take the name from `/Volumes/<name>`)
   - Remount path → `drive ${name} was reconnected: allow its card in the stack to start it again`
   - `:175` `the write root is no longer set: approve again` → `its folder setting (${env}) is gone: set it up again in Mods`
   - `:182` `the write root was swapped for a link or a file: approve again` → `its folder was replaced by a link or a file: allow its card in the stack after checking it`
   - `:187` `the write root does not resolve: approve again` → `its folder can't be found: allow its card in the stack once it's back`
   - `:189` `the write root now resolves elsewhere: approve again` → `its folder now points somewhere else: allow its card in the stack after checking it`

   "Write root" and "resolves" are jargon. "Approve again" doesn't say where.

3. **The setup card's lines put the risk last and use jargon** (`mcp-write-roots.ts:233-237`):
   - `writesLine`: `writes ${real} (from ${env})` → `can change files in ${real} (the folder ${env} names)`
   - `driveLine`: `on drive ${name} (${fstype}); re-approve after a remount` → `on drive ${name}: if you eject and reconnect it, you'll be asked to allow this again`. Drop `fstype`; it means nothing to most people.
   - `obsidianLine`: → `this server can change your Obsidian plugins (${root}/.obsidian/plugins), and Obsidian runs them as code; a git pull can update them`. This leads with the risk.
   - `WRITES_ONLY_LINE`: `only this server can write it; agents reach it through its tools` → `your sessions can't write these folders directly; only this server can, through its tools`. As written, "it" points back past the drive and Obsidian lines. It also repeats the end of the sandbox line (finding 4).
   - `credentialLine`: split into two lines:
     - `uses your git sign-in (ssh agent${keychain ? ', keychain' : ''}) to pull and push ${roots}`
     - `first-party mod: what runs is the command shown above` ("launch" is internal language)
   - `:295` (the "git sign-in not granted" line): `git sign-in not granted: remote X carries a sign-in in its URL` → `git sign-in not given: remote ${names} has a password or token in its URL; remove it there to allow sign-in`. I checked that `remoteUserinfo` puts only the remote's name in this line, never the secret.

4. **`RUNS_IN_TEXT['mod-mcp']`** (`mcp-server-cards.ts:250-253`):
   - `sandbox`: `outside the session, in its own mod-mcp sandbox: the session's folders and network, never the session's own files; agents reach it only through its tools` → `runs outside your sessions, in its own sandbox: the same folders and network a session can reach, but not a session's own files; agents use it only through its tools`. "mod-mcp" is jargon, and "folders… never the session's own files" reads as a contradiction.
   - `starts`: → `every new session in every repo starts this command as you, in its own sandbox outside the session`
   - `values`: fine as it is.

### Not covered
- Grayscale and colour-vision passes: the red line also carries the words "not started", so it doesn't rely on hue alone.
- Keyboard: there are no new controls, so I didn't walk it.
- The card in my fixture was written by hand from the helpers, not produced by `setupCardLines`. Check the real line order against the kernel test output.

Scratch copy with the fixtures: `/private/tmp/claude-501/-Users-ascend-Documents-GitHub-a-paradigm/b939ec34-6e15-4898-bd0d-7d90659b14bc/scratchpad/relay/packages/gnomon-gui/src/preview/fixtures.ts` (the `zz-relay-*` fixtures).
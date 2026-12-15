# Gnomon

Gnomon runs your Claude Code sessions for you on your Mac and asks before
anything that matters happens. It is a small local program, the **kernel**,
that starts Claude Code inside a sandbox and keeps a tamper-evident log of what
each session did. When a session needs your decision (a repo hook, a question,
a plan), it shows a **card**. You decide the card in a local web page, the
**GUI**, and every decision is signed after a Touch ID prompt from a helper that
keeps its keys in the Secure Enclave.

Installed from npm, `gnomon` opens Gnomon.app. Run from a clone, `gnomon` starts
the kernel in your terminal and opens the GUI in your browser.

The design is in `docs/specs/gnomon.md`. The longer walkthrough, including the
DEV ONLY path, is [docs/guides/gnomon-dogfood.md](../../docs/guides/gnomon-dogfood.md).

## What you need

- macOS 15 or later with SIP on, and Node 24 or later.
- Claude Code from the **native installer** (`~/.local/bin/claude`), logged in
  with your **subscription**. Gnomon refuses API billing (`BILLING_REFUSED`).
- `NODE_OPTIONS` **unset** in your shell. Gnomon refuses to run its kernel
  under it (see Troubleshooting).

## Install

```sh
npm install -g @a-company/paradigm
```

The `gnomon` command comes with `@a-company/paradigm`. Gnomon 8.x runs on Apple
silicon Macs only.

## First run (once)

```sh
gnomon
```

The first run installs a signed and notarized `Gnomon.app` into `/Applications`,
or into `~/Applications` if you can't write to `/Applications`, and opens it.
Setup asks for your name and for Touch ID or your password twice. After an
upgrade, quit and reopen Gnomon.

## Install from a clone (developers)

The rest of this page describes Gnomon run from a clone of `a-paradigm`, where
`gnomon` is the kernel CLI linked from your checkout and opens the GUI in your
browser. Use this path to work on Gnomon itself.

```sh
npm ci
npm run gnomon:install
```

This builds the Gnomon packages and links `gnomon` into the first writable
directory of `/opt/homebrew/bin` or `/usr/local/bin`. You can run it again
safely. It does not use sudo, and it never reads or writes `~/.gnomon` or any
key. It refuses to replace a `gnomon` that is not a symlink, or a link to a
different clone, and tells you what to remove if you mean to switch.
`--no-build` skips the build (`node packages/gnomon/scripts/install-darwin.mjs --no-build`).

Then, once:

```sh
node packages/gnomon-helper/scripts/build-darwin.mjs   # the signed Secure Enclave helper
gnomon identity init --name <you>                      # two Touch ID prompts; <you> is lowercase: a-z 0-9 . _ -
gnomon identity status
```

`identity init` asks for two Touch ID prompts. Each one ends with a short
digest that the terminal also prints. Check they match before you touch. If
you want to run the hardware test (`packages/gnomon-helper/README.md`), run it
**before** `identity init`.

## Daily use

```sh
cd ~/code/my-repo
gnomon
```

`gnomon` starts the kernel in this terminal and opens Gnomon in your default
browser. The terminal says `opened in your browser` and still prints the
one-time URL below it: if no tab appeared, open that URL yourself within 60
seconds. (`gnomon setup` and `gnomon up` open your browser the same way.
`--no-open`, or `GNOMON_NO_OPEN=1` in scripts, prints the URL only. The URL
reaches the browser on the standard input of `/usr/bin/osascript`, never on a
command line, so `ps` cannot read it.) The new-session form opens with this repo's
top folder filled in (or the current folder, if you are not in a git repo; it
says so). Check the path, then click **open**. Nothing opens until you click.
The path is only a suggestion from your terminal, so the page shows it in full,
and it does not fill in a path with unusual characters; you type that yourself.

In the terminal: **Enter** opens (and prints) a fresh URL, and **q** or
**Ctrl-C** stops the kernel and its sessions. The URL is opened and printed only
from an interactive terminal; Gnomon.app (`up --wrapper`) never opens a browser.

Other commands (`gnomon help` lists them all):

- `gnomon up` starts the kernel the same way, without a folder suggestion.
- `gnomon session repin-claude` re-pins the Claude Code binary after it updates.
- `gnomon rules list | revoke` shows or removes standing always-allow rules.
- `gnomon room ls` shows the sessions that share the current repository, their lanes and their leases.

**Gnomon.app** runs the same kernel without a terminal. Build it once with
`packages/gnomon-wrapper/README.md`, then double-click it. Use one or the other
at a time: only one kernel runs on your home.

## Updating

```sh
git pull
npm run gnomon:install                                  # rebuilds, keeps the link
node packages/gnomon-wrapper/scripts/build-darwin.mjs   # if you use Gnomon.app
```

Rebuild Gnomon.app after every update. At build time the app pins the node it
runs and a hash of the kernel build, so a new build, a `git pull` or
`brew upgrade node` makes it refuse with "Rebuild the app" until you do.

Claude Code updates itself. After it does, opening a session is refused with
`claude_binary_changed`. Stop Gnomon, run `gnomon session repin-claude`, type
the confirmation, and start again.

## Troubleshooting

| You see | Meaning | Do this |
|---|---|---|
| `REFUSED  GNOMON  unsafe-env` (or `UP`) | `NODE_OPTIONS` is set, or node was started with extra flags | `unset NODE_OPTIONS` (and remove it from your shell profile); run `gnomon` itself, whose first line passes the one flag it needs |
| `REFUSED  GNOMON  unprovisioned` | No identity on `~/.gnomon` yet | `gnomon identity init` |
| `REFUSED  GNOMON  already-running` (exit 3) | A kernel already runs on your home: Gnomon.app, another `gnomon`/`gnomon up`, or `gnomond`. The message names which one | Open a session for this folder in that window (**+ new**, or Cmd-N) and paste the path it prints. Or stop that instance and run `gnomon` again. A terminal command to open a folder in a running kernel (`gnomon open`) is planned, not built |
| `REFUSED  INSTALL  link` | A `gnomon` already exists in the bin directory and is not this clone's link | Remove it as the message says, then run the installer again |
| Gnomon.app says "Rebuild the app" | node or the kernel build changed since the app was built | `node packages/gnomon-wrapper/scripts/build-darwin.mjs` |
| `claude_binary_changed` when opening a session | Claude Code updated itself | `gnomon session repin-claude` |
| `gui  not started` | stdout is not a terminal (a pipe or a file), so no URL was made | Run `gnomon` in a terminal window |

## Where things live

- `~/.gnomon/`: your home. Keys (`keys/`), the hash-chained log, the Claude
  pin. Do not copy the keys anywhere.
- The kernel's log rows are in that home; `gnomon replay` checks the chain.
- Gnomon.app writes `~/Library/Logs/Gnomon/kernel.log`, which names the node
  and kernel it ran.
- Claude Code keeps its own transcripts under `~/.claude/` as usual.

## For developers

From the repo root:

- `npm run test:gnomon` builds the Gnomon packages and runs every Gnomon suite
  without a real browser. Real-Chrome tests skip here, locally and in CI's
  `test` job.
- `npm run test:browser` runs every real-Chrome test: the board, the GUI and
  the CSP engines (it sets `GNOMON_BROWSER_TESTS=1`, so a missing Chrome fails
  rather than skips). **Run it before a GUI, board or CSP PR.** CI runs the
  board files only when those paths change, and on every push to `main`.
- `npm run test:perf` runs the speed falsifiers (G-LOG-04, the dimension M3
  bound, the G-ABI-03 status bound) alone and serially. They are on demand
  only, outside CI and outside `test:gnomon`.

Package layout,
symbols and tests are described in `packages/gnomon/.purpose` (package-wide
entries, flows and gates) and in the `.purpose` file next to each area's code
(`src/kernel/<area>/.purpose`, `src/cli/.purpose`, `src/adapters/.purpose`, and
so on).

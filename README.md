# Gnomon

Gnomon runs your Claude Code sessions for you on your Mac and asks before anything that matters
happens. A small local program, the kernel, starts Claude Code inside a sandbox and keeps a
tamper-evident log of what each session did. When a session needs your decision (a repo hook, a
question, a plan), it shows a card. You decide the card in a local web page, the GUI, and every
decision is signed after a Touch ID prompt from a helper that keeps its keys in the Secure Enclave.
Pronounced NOH-mon.

## Install

Gnomon 8.x runs on Apple silicon Macs with macOS 15 or later, Node 24 or later, and Claude Code
from the native installer, logged in with a subscription.

```sh
npm i -g @a-company/paradigm
gnomon
```

The `gnomon` command comes with `@a-company/paradigm`. The first run installs the signed
`Gnomon.app` and opens it. The full guide is in
[packages/gnomon/README.md](packages/gnomon/README.md).

## Build and test from source

```sh
npm ci
npm run build:gnomon
npm run test:gnomon
npm run test:browser   # the real-Chrome tests; needs Chrome
```

`npm run gnomon:check-versions` checks that the published packages are in lockstep, and
`npm run gnomon:pack-roundtrip` packs `@a-company/gnomon` and checks what it ships.

The packages live under `packages/gnomon*`: the kernel (`gnomon`), its contracts, the mod SDK,
voice, the local lane, the GUI, the macOS helper and wrapper, first-party mods, and the
`gnomon-darwin-arm64` platform package.

## Paradigm

Gnomon was split out of Paradigm, which lives at
[ascend42/a-paradigm](https://github.com/ascend42/a-paradigm).

## Licence

MIT.

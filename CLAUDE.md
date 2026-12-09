# a-gnomon - Claude Context

Gnomon: the local agent kernel and desk for Claude Code sessions. This repo is an npm workspaces monorepo of
`packages/gnomon*` (kernel, contracts, mod SDK, voice, local lane, GUI, helper, wrapper, mods, and the
`gnomon-darwin-arm64` platform package). It was split out of ascend42/a-paradigm with full history; Paradigm itself
stays there.

## Quick Orientation

```
packages/gnomon*       → The Gnomon packages (each has its own .purpose)
.paradigm/config.yaml  → Project configuration
.paradigm/specs/       → Detailed specifications
.paradigm/docs/        → Commands, patterns, troubleshooting
docs/specs/            → Gnomon specs (client API, loops, mods)
portal.yaml            → Gnomon's gates (enforced in the kernel; no HTTP routes)
.paradigm/lore/        → Project timeline and history
.atelier/systems.yaml  → Atelier design system map (product: gnomon)
```

## Build and Test

Node 24.11 or later (`engines` in `package.json`). Gnomon runs on Apple silicon Macs; most of the suite also runs elsewhere.

```
npm ci                          install the workspaces
npm run build:gnomon            build contracts, mod SDK, voice, local, then the kernel
npm run test:gnomon             build, then every package suite (real Chrome skipped)
npm run test:browser            build, then the real-Chrome tests (a missing Chrome fails)
npm run typecheck               tsc on packages/gnomon
npm run gnomon:check-versions   fail if the lockstep package versions drifted
npm run gnomon:pack-roundtrip   pack @a-company/gnomon and check what ships
```

Launcher tests (`packages/gnomon/test/launcher.test.ts` and `packages/gnomon/test/launcher-install.test.ts`, for the launcher in `packages/gnomon/launcher/`):

```
npm test --workspace=@a-company/gnomon -- launcher
```

Launcher rules (carried from the a-paradigm shim): no postinstall, no sudo, and never run the kernel on the user's
Node. The launcher imports only `node:` built-ins and installs, verifies and opens the signed Gnomon.app.

Logging: `@a-company/gnomon` has zero runtime dependencies (G-SEC-01), so the kernel cannot use the Paradigm logger.
Kernel events are rows in `#kernel-log` (its own tamper-evident log), and CLI output is written to stdio directly. The
Paradigm logger rule in Conventions applies to code that may take dependencies.

## Design System (Atelier)

UI under `packages/gnomon-gui/src`, `packages/gnomon-gui/static`, `packages/gnomon-wrapper/static` and
`packages/gnomon-mods/workshop` belongs to the `gnomon` product in `.atelier/systems.yaml`; its system is
`.atelier/systems/gnomon/` (`.atelier/systems/gnomon/DESIGN.md`, `.atelier/systems/gnomon/design-system.yaml`). Before UI work, confirm the governing system with
`atelier system which <file>`, follow it, and run `atelier check <files>` (or `atelier check --product gnomon`)
before you commit.

## Symbol System

Use these prefixes in documentation and commits:

| Symbol | Meaning | Example |
|--------|---------|---------|
| `#` | Component | `#checkout` |
| `$` | Flow | `$checkout-flow` |
| `^` | Gate | `^authenticated` |
| `!` | Signal | `!login-success` |
| `~` | Aspect | `~audit-required` |

## Conventions

- Use kebab-case for all symbol IDs (feature-name, not featureName)
- Document flows when logic spans 3+ components
- Reference related items using symbol prefixes (# $ ^ ! ~)
- Add descriptions to all components and gates
- Update .purpose files when changing feature behavior
- Keep gates minimal - one responsibility per gate
- Use signals for side effects, not direct state mutations
- ALWAYS use Paradigm logger, NEVER raw console.log/print

## Commit Messages

Use v2 symbols in commits for history tracking:

### Format
```
type(#primary-symbol): short description

- Detail with #component references
- Gate changes: ^gate-name
- Signals emitted: !signal-name

Symbols: #symbol-a, #symbol-b, !signal-c
```

### Convention
- **Subject**: `type(#symbol): description` — primary symbol in parens
- **Body**: Reference affected symbols with prefixes (# $ ^ ! ~)
- **Trailer**: `Symbols: #a, #b, !c` — machine-readable list of ALL affected symbols
- The `Symbols:` trailer is parsed by the post-commit hook for automatic history capture

### Examples
```
feat(#payment-form): add Apple Pay support

- Add #apple-pay-button component
- Update $checkout-flow with new payment step
- Emit !payment-method-added signal
- Gate: ^authenticated required

Symbols: #payment-form, #apple-pay-button, $checkout-flow, !payment-method-added
```

## Cross-Repo References

A bare task, lore or decision id means this repo. A reference to the other repo carries its name:
`a-paradigm:T-…` or `a-gnomon:T-…`.

## Agent Onboarding

**First session:** Call `paradigm_status` → read `.paradigm/config.yaml` → check `portal.yaml`

**Before each task:** `paradigm_ripple` for impact, `paradigm_gates_for_route` for new endpoints

**Resuming:** Call `paradigm_session` (op `recover`)

## Before Implementing

0. Call `paradigm_protocol` (op `search`) — if a protocol matches, follow it
1. Complex task (3+ files)? → `paradigm_orchestrate_inline` mode="plan"
2. Affects symbols? → `paradigm_ripple`
3. Adds endpoints? → `paradigm_gates_for_route`

## Automatic Enforcement (Hooks)

Enforcement level: `none`. This level's stop-hook checks are **off**. Turn them on with `paradigm enforcement set <level>` (`minimal`, `balanced` or `strict`).

| Hook | Behavior |
|------|----------|
| **Stop** | This level's checks are off |
| **Pre-commit** | Auto-rebuilds index — never blocks |
| **Post-write** | Advisory reminder for .purpose coverage |

At any level: a `guard` remediation blocks until resolved or overridden (`paradigm override <id>`), and if the `paradigm` CLI cannot be found the hook cannot read this level, so it blocks and runs every check at its built-in default.

## Maintaining Paradigm Files

**You MUST update Paradigm files when making code changes:**

- Add feature → create `.purpose` in directory
- Add a gate → update `portal.yaml` (Gnomon's gates are kernel capabilities, not HTTP routes)
- Add signal/event → add to `.purpose`
- Add multi-step flow → document as `$flow`
- Rename/delete symbol → update all references
- Record lore via `paradigm_lore` (op `record`) for sessions modifying 3+ files
- Use Paradigm logger (`log.component()`, `log.gate()`, etc.) — never raw console.log (kernel code: `#kernel-log`, see Build and Test)

**Gates go in portal.yaml** when your code adds a role check, an ownership check, a presence or signing requirement, or another protected capability.

### Native Memory Hygiene

Do NOT dump durable facts into Claude Code's native auto-memory (the per-project memory index Claude Code keeps in your home folder, not in this repo). Route them to the typed store that owns them:

- **What happened** → lore via `paradigm_lore` (op `record`)
- **A rule / tip / preference** → the habits system via `paradigm_habits` (op `add`). It is an on-demand tool: if it is not listed, call `paradigm_tool_activate({feature:'habits'})` first
- **The "why" behind a choice** → `paradigm_decision` (op `record`)
- **Status / plans / next steps** → tasks

Native memory is for **ephemeral session scratch only**. The Steward (`paradigm memory review` / `paradigm memory sync`) keeps that memory index lean — dedup, demote stale entries, project durable knowledge back in.

## On-Demand Guidance

Detailed guidance is available via MCP resources — load only what you need:

| Topic | Resource |
|-------|----------|
| Logging rules & directory mapping | `paradigm://guidance/logging` |
| Portal protocol & gate patterns | `paradigm://guidance/portal` |
| MCP workflow & token budgets | `paradigm://guidance/mcp-workflow` |
| Flow-first development | `paradigm://guidance/flows` |
| Multi-agent orchestration | `paradigm://guidance/orchestration` |
| Workspaces (multi-project) | `paradigm://guidance/workspaces` |
| University (knowledge base) | `paradigm://guidance/university` |
| Confidence calibration | `paradigm://guidance/calibration` |
| Session checkpoints | `paradigm://guidance/checkpoints` |
| Navigation & task recipes | `paradigm://guidance/navigation` |
| Component types & hierarchy | `paradigm://guidance/component-types` |
| Troubleshooting | `paradigm://guidance/troubleshooting` |
| Docgen & the cache-aligner rule | `paradigm://guidance/docgen` |

## Directory Structure

`.purpose` files exist in:
- `packages/*` (one per package, more in the source folders below them)

<!-- paradigm:volatile-trailer -->

## Project Status & Metadata

**Gnomon** | **Repo:** [github.com/ascend42/a-gnomon](https://github.com/ascend42/a-gnomon) | **npm:** [@a-company/gnomon](https://www.npmjs.com/package/@a-company/gnomon) (installed with [@a-company/paradigm](https://www.npmjs.com/package/@a-company/paradigm)) | **Paradigm:** [github.com/ascend42/a-paradigm](https://github.com/ascend42/a-paradigm)

### Project Overview

This project uses Paradigm for structured AI-assisted development.
All context, symbols, and specifications live in the .paradigm/ directory.


---

*See `.paradigm/specs/` for specifications. Run `paradigm sync` to regenerate.*

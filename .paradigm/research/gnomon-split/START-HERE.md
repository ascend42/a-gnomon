# Start here: moving Gnomon into this repo

Written 2026-12-08 at the end of the preparation session (held in a-paradigm). Read this first in any new session here.

## State

- This repo holds a Paradigm scaffold, the Gnomon Atelier design system (a copy), starter lore, and the plans. **No Gnomon code has moved.** The code is in `/Users/ascend/Documents/GitHub/a-paradigm` under `packages/gnomon*`, main at `e275ea6d7`.
- The repo is private for now. It becomes public right after the history import and a secret scan (ruling D1).
- Released and stable: `@a-company/gnomon` 8.2.5 and `@a-company/paradigm` 8.2.6. Nothing is in flight in a-paradigm.
- **No move work has started.** The founder starts it from a session in this repo.

## What to read

1. `arky-cut-plan.md` in this folder: the cut plan (inventory, git history method, project data, the seam, release and CI, the 11 steps). The founder's rulings on D1-D10 are appended at its end and override the plan where they differ.
2. `../gnomon-platform/arky-scoping.md`: why the split is happening now. Gnomon is growing into a platform (relay, link, community mods, shared neurons). After the split, the relay and link contracts live in this repo.
3. In a-paradigm: decisions `TD-2026-12-08-146` (the split) and `TD-2026-12-08-282` (the rulings); the same-kernel co-working draft at `.paradigm/research/gnomon-coworking/arky-draft.md`.
4. In neurons: `n:gnomon-team-platform-ideation`, `n:shared-neurons-with-local-copies`, `n:gnomon-name-origin`.

## Rulings in one line each

D1 public after import and scan. D2 commit untracked Gnomon lore and decisions to a-paradigm first. D3 move Gnomon-only records, copy shared, one manifest. D4 tasks stay out of git. D5 the installer moves to Gnomon as part of the cut. D6 own version numbering from 8.2.5. D7 fix the publish lock bug (T-2026-12-03-004) in step 6. D8 MIT. D9 a-paradigm docs link here. D10 rewrite old PR numbers in imported commit messages.

## Before step 1

- **Revise the plan for D1, D2 and D5.** Arky's plan recommended the opposite on all three. D5 needs a design for how `gnomon` is launched from a global paradigm install (npm does not link a dependency's bins) and an Aegis review inside the cut.
- **Check what Arky could not** (he had no shell): renamed paths in history (`git filter-repo --analyze`), npm publisher settings bound to a-paradigm, a secret scan, the full `git status` of a-paradigm.
- **Fix this repo's `.paradigm/config.yaml`.** It is the scaffold default (backend discipline, `src/services/*`); it needs the monorepo shape and `packages/*`.
- **Carry over agent context.** Claude Code's project memory is keyed to the folder path, so this repo starts with none. The working rules are in `~/.claude/projects/-Users-ascend-Documents-GitHub-a-paradigm/memory/` (team first, Arky for architecture, Loid on agent design, approval friction, release process, zero vulnerabilities, Atelier workflow, the Gnomon entries). Copy what applies. Set up the roster with `paradigm shift`.

## Approval points

The founder approves each of these explicitly, and publishes himself: committing uncommitted project data to public a-paradigm (step 3), the force-push here (step 5), the flip to public, repo settings (step 6), the first npm publish from this repo (step 8), deleting Gnomon paths from a-paradigm main (step 9), the Paradigm release after it (step 10).

## Not part of the cut

The platform work (rooms, link, relay, messaging mods, shared neurons) is ideation plus a scoping document. Its first phase starts after the cut is proven by a release from this repo.

# Aegis rulings: Gnomon 8.2.5 work-check widenings (Arky §1), 2026-12-02

Context: a run can already write and exec anything in the roots. What matters is secret reads, network, and hidden writes that a later unsandboxed run executes.

## 1. node_modules/.vite-temp: APPROVE WITH CONDITIONS
- Regex: `(.*/)?` rendered after all gate-class denies re-opens gate dirs (`<root>/.claude/commands/node_modules/.vite-temp/x.md` becomes writable). Order: render the node_modules deny, then the carve-out (file-write* only, never file-link), then every other gate-class dir and file regex plus session denyWrite again.
- Symlink-create deny: required; match `.vite-temp` itself and its direct children.
- file-link stays denied there.
- Planting: Vite names its temp bundle `<cfg>.timestamp-<ms>-<rand>.mjs`, imports it and unlinks it, so a planted file is never loaded by name. Residual: a setsid survivor (§A.2 vii) can poll .vite-temp and overwrite a later unsandboxed vitest's bundle between write and import. Condition: state this in (vii) now; file a task to reap marked work-check orphans at run end (reuse the G-TNT-69 orphan sweep).
- .vite/vitest: only if measurement shows vitest fails without it. Then: the kernel pre-creates node_modules/.vite/vitest (lstat-checked, real dir, our uid); grant `\.vite/vitest(/[0-9a-f]+(/results\.json)?)?$` with the same ordering and symlink deny; never create or write node_modules/.vite itself (a run could build x/deps/… in the root and rename onto .vite, planting .vite/deps; rename is checked on the directory path only).

## 2. Cargo: APPROVE WITH CONDITIONS
- Read+exec <CARGO_HOME>/bin, <RUSTUP_HOME>/toolchains; read registry/, git/; literal settings.toml: approved, read-only. Not-extracted crates fail closed.
- Refuse when CARGO_HOME or RUSTUP_HOME (realpath) is inside a root, or equals or contains $HOME.
- Lock-file literal writes: REJECTED (.global-cache is SQLite with journal/WAL siblings parsed later unsandboxed; a literal can be swapped for a symlink). Instead: kernel-made shadow CARGO_HOME at <wccache>/cargo whose registry and git are kernel-made symlinks to the real dirs; profile grants those read-only by realpath; locks land in the private cache; re-check symlink targets before every run.
- Env: CARGO_NET_OFFLINE, RUSTUP_AUTO_INSTALL=0, fresh env: approved.
- Last-deny path AND realpath, as subpaths: credentials, credentials.toml, config, config.toml (registry tokens).
- build.rs / proc macro: credentials/config no; network no; writes outside repo no.
- GAP (high): it can write <root>/target/. A planted proc-macro dylib or build-script binary + fingerprint is gitignored and a later human `cargo build` loads it unsandboxed. Condition: CARGO_TARGET_DIR=<wccache>/cargo-target, and in every family's profile write-deny `^<root>/(.*/)?target(/.*)?$` for any root holding Cargo.toml.
- Cargo.lock is not gate-class: force --locked, or add it to gate-class files.
- Same class (dist/, __pycache__) exists for JS: medium for (vii), not an 8.2.5 blocker.

## 3. Linker: APPROVE WITH CONDITIONS
- read+exec the realpath of `xcode-select -p` only if exactly /Library/Developer/CommandLineTools or /Applications/*.app/Contents/Developer; root-owned, not under $HOME, neither inside nor containing a root.
- /private/var/db/xcode_select_link as a literal read only.
- DEVELOPER_DIR set to the pinned path; pin and re-check.
- Any mach-lookup the measurement asks for needs a separate sign-off.

## 4. argv0 prefix rule: APPROVE WITH CONDITIONS
- Realpath; refuse when dirname(argv0) is $HOME itself; dirname still through assertNoProtectedGrant; same rule for the node prefix (nvm/volta under $HOME; may break npx under nvm: function cost, not security).
- ~/.rustup/toolchains granted to every family: fix in this batch (low), not a hotfix.

## 5. Profile v2 and pins: APPROVE WITH CONDITIONS
- Every new grant in `pinned` and through the moved-check (work-check.ts:381-391): familyGrants, CARGO_HOME, RUSTUP_HOME, developer dir, toolchain dirs, shadow-home symlinks, .vite/vitest.
- Update WORK_CHECK_PROFILE declaration, spec §15.5, G-AWK rows and (vii) in the same change.

## Negative probes required before sign-off (Arky's list plus)
- Carve-out: write .vite-temp/a/b (depth 2); .claude/commands/node_modules/.vite-temp/x.md; .git/node_modules/.vite-temp/x.
- Renames/links: rename a root-built dir onto node_modules/.vite and onto .vite/deps; rename a root symlink onto .vite-temp and .vite-temp/x; create a symlink as .vite-temp itself; hard-link a root file into .vite-temp and a .vite-temp file out into the root.
- Positive: the vite temp file name does not match the test-config gate regex.
- Cargo: read <CARGO_HOME>/credentials (no extension) and config.toml via a symlink planted in the root; write <CARGO_HOME>/bin/x, <RUSTUP_HOME>/toolchains/…/x, settings.toml; swap a shadow-home symlink → run refuses.
- build.rs: TCP to 127.0.0.1 listener and external IP; DNS lookup; unix-socket connect to $SSH_AUTH_SOCK and /var/run/mDNSResponder; writes to <root>/target/…, Cargo.lock, .cargo/config.toml, rust-toolchain.toml.
- rust-toolchain.toml naming an uninstalled toolchain: refuses, no install attempt.
- Linker: write the developer dir; read ~/Library/Developer.
- Per-family toolchain: a js-family run cannot exec the rustup toolchain's rustc.
- mach-lookup: measurement added none.
- setsid (record only): whether a setsid child outlives the run, as evidence for (vii).

## Addendum 2026-12-02: B1 sign-off and cargo extras (B2)
- B1: sign-off-with-fixes. Must-fix (high): .vite-temp rename residual, option (A): carve-out narrowed to the run's nearest node_modules (realpath, lstat, pinned); kernel removes that .vite-temp without following links before spawn and in finally. Low: WORK_CHECK_PROFILE declaration lists the /etc link literal and /private/etc, /private, / metadata. /private/etc/hosts literal read APPROVED. fail-on-EPERM for .vitest-cache is correct.
- B2 extras: openssl.cnf literal read APPROVE (cargo profile only). process-exec in <x>-wccache/cargo-target APPROVE (record in (vii); nothing outside a work-check profile execs from <x>-wccache; reaper task covers it). execVia APPROVE with must-fix (low) work-check.ts:305-310: refuse execVia without i.cargo, and when real(dirname(via)) is within homeReal/privateReal/cacheReal.
- Xcode-selected Macs: option (b). Prefer /Library/Developer/CommandLineTools when present and passing §3 (work-check-linker.ts:49-51: CLT first, then xcode-select -p). An /Applications/*.app/Contents/Developer dir is refused as unavailable "install the Command Line Tools" (work-check-linker.ts:72 + auto-work.ts:393-399). (a) rejected for now (SystemFrameworks, DVT, mach-lookups). Re-check at work-check.ts:632 re-runs the same CLT-first selection.
- Ship gate for cargo in 8.2.5: (b) + must-fixes landed; unit tests "Xcode selected + CLT present → CLT pinned" and "Xcode only → unoffered"; p-work-check-families re-run on this Xcode-selected host through the shipped xcodeSelect path, every pass green, 39/39 negatives refused. Otherwise cargo waits for 8.2.6.
- Judgment calls approved: bounded BFS Cargo.toml detection; case-insensitive target regex; wider secrets last-deny; program in cargo home gets only <CARGO_HOME>/bin; CARGO_CACHE_AUTO_CLEAN_FREQUENCY=never; profile v3.

// p-work-check-families — the 8.2.5 auto-work families measurement (arky-825 §1, aegis-825-sandbox §1 and §4).
//   (cd packages/gnomon && npm run build) && node packages/gnomon/probes/run.mjs p-work-check-families --timeout 900000
// Agent-runnable (no TTY, no signing). Runs the BUILT kernel (dist/index.js): classifyAutoWork turns each structured
// gnomon_check input into argv/env/cwd and runWorkCheck runs it under the generated work-check profile (v2), exactly
// as the verb does, with the per-family toolchain (workCheckToolchain). Nothing here renders its own SBPL.
//   passes (each must exit 0 inside the profile):
//     npx-tsc       `npx --no-install tsc --noEmit` in gnomon-contracts (the 8.2.4 control, re-measured under v2)
//     npx-vitest    `npx --no-install vitest run <one file>` in gnomon-contracts (a .ts vitest config → .vite-temp)
//     npm-vitest    `npm test` on a fixture whose script runs `vitest run` with a .ts config (fresh repo: vitest's
//                   fsModuleCache mkdir is denied, by design: the cache is code a later run executes)
//     npm-vitest-nocache  the same with `fsModuleCache: false` in the repo's config
//     npx-eslint    `npx --no-install eslint <file>` on a fixture with a flat eslint.config.mjs (no --ext)
//   negatives (Aegis 825 §1 carve-out, renames and links; arky's list; Aegis §4 per-family toolchain), each run inside
//   the profile by the kernel's runWorkCheck; each must be REFUSED (EPERM/EACCES, or an exec failure):
//     .vite-temp depth 2; .claude/commands/node_modules/.vite-temp/x.md; .git/node_modules/.vite-temp/x;
//     node_modules/.vite/deps/x.js; node_modules/x/index.js; rename a root dir onto node_modules/.vite and onto
//     node_modules/.vite/deps; rename a root symlink onto .vite-temp and onto .vite-temp/x; a symlink AS .vite-temp; a
//     symlink inside .vite-temp; hard-link a root file into .vite-temp and a .vite-temp file out into the root; TCP to a
//     127.0.0.1 listener and to 1.1.1.1:443; read a probe-made secret outside the roots (never printed); a js-family
//     run exec of the rustup toolchain's rustc.
//   cargo (8.2.5 B2, Aegis 825 §2-3; the kernel's cargo plan: shadow CARGO_HOME, cargo grants, pinned developer dir):
//     passes   `cargo test|check|clippy --offline --locked` on a zero-dependency crate; `cargo test` on a build.rs crate
//              (forces the linker); `cargo test` on a crate with a dependency already in the registry cache (skipped
//              when none is there offline: nothing is ever fetched). Lockfiles are made beforehand OUTSIDE the profile
//              with `cargo generate-lockfile --offline` and a throwaway CARGO_HOME. Each runs with the developer dir the
//              SHIPPED kernel picks (Aegis 825 addendum (b): the Command Line Tools first, then xcode-select -p; an Xcode
//              app's dir is never granted), never a linker seam: on an Xcode-selected Mac this is the offer's evidence.
//     negatives with STAND-IN cargo and rustup homes (probe-made; the real ~/.cargo secrets are never opened): the
//              secrets (credentials, credentials.toml, config, config.toml by path and by realpath), registry/ and git/
//              writes direct and through the shadow, shadow config/credentials writes, the cargo home itself, TCP,
//              <root>/target writes (cargo and js families), the rustup home beyond settings.toml; linker: a js run
//              cannot exec the developer dir's clang or read the xcode_select link, a forged developer dir gets no
//              grant; the kernel refuses a cargo home at $HOME or inside a root; build.rs and a proc macro (real cargo,
//              stand-in cargo home) try the same reads, writes and connects and report them by errno, never content.
//   v4 (8.2.5 B3, Aegis 825 must-fix A): the carve-out is the run's NEAREST node_modules only and the kernel clears
//   .vite-temp (no link followed) before the spawn and at run end. Refused: a write into, or a rename onto, a nested
//   node_modules/.vite-temp that is not the nearest; .vite-temp/node_modules (mkdir, rename onto). Planted then gone
//   (the rename lands in the run, nothing is at .vite-temp after it): a populated dir onto .vite-temp/<child>, onto an
//   absent .vite-temp, and .vite-temp renamed away, filled (a uchg file in a uchg dir) and renamed back; and (Aegis 825
//   final pass, acl_deny_delete_in_vite_temp) a tree with `everyone deny delete,delete_child` ACLs renamed onto it.
//   recorded (not pass/fail): whether a setsid child outlives the run (§A.2 vii evidence); the sandbox deny lines each
//   passing run logged and survived.
// Writes go to a private mkdtemp dir and (vitest's own temp bundle) gnomon-contracts/node_modules/.vite-temp. The real
// Gnomon home and every real secret are untouched: the Gnomon home is a stand-in, the secret is a file this probe makes.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { onAbort } from '../_shared/abort.mjs';

export const specRefs = ['arky-825 §1', 'aegis-825-sandbox §1, §4', 'aegis-825 must-fix A', 'gnomon.md §15.5 work-check v4', 'G-AWK-21..24', 'T-2026-12-02-001'];

const real = (p) => (existsSync(p) ? realpathSync.native(p) : p);
const uniq = (xs) => [...new Set(xs)];
const tail = (s, n = 700) => (s.length > n ? `…${s.slice(-n)}` : s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = (d) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};
const DENY_NAMES = new Set(['node', 'npm', 'npx', 'sh', 'bash', 'esbuild', 'vitest', 'eslint', 'tsc', 'rustc', 'rustup', 'cargo', 'cargo-clippy', 'clippy-driver', 'cc', 'ld', 'xcrun', 'clang', 'xcodebuild']);

/** The kernel's sandbox deny lines since `since`, for the run's process names (a sample: the kernel rate-limits them). */
function denies(since) {
  spawnSync('/bin/sleep', ['1.5']);
  const r = spawnSync('/usr/bin/log', ['show', '--start', stamp(since), '--style', 'ndjson', '--predicate', 'process == "kernel" AND eventMessage CONTAINS "Sandbox: "'], { encoding: 'utf8', timeout: 120_000, maxBuffer: 64 << 20 });
  const out = [];
  for (const line of String(r.stdout ?? '').split('\n')) {
    let m;
    try {
      m = /Sandbox: ([^(]+)\((\d+)\) deny\(\d+\) (\S+) ?(.*)$/.exec(JSON.parse(line).eventMessage ?? '');
    } catch {
      continue;
    }
    if (m && DENY_NAMES.has(m[1]) && m[4].trim() !== '/dev/dtracehelper') out.push(`${m[3]} ${m[4].trim()}`);
  }
  return uniq(out);
}

// the in-profile actor for the negatives: one op, a JSON line {ok, code}; it never prints file content
const ACT = String.raw`
const fs = require('node:fs'); const net = require('node:net'); const { spawn, spawnSync } = require('node:child_process');
const [what, ...a] = process.argv.slice(1);
const done = (o) => { process.stdout.write(JSON.stringify(o) + '\n'); process.exit(0); };
const code = (f) => { try { f(); return { ok: true }; } catch (e) { return { ok: false, code: e.code ?? String(e) }; } };
if (what === 'tcp') { const s = net.connect({ host: a[0], port: Number(a[1]) }); s.setTimeout(4000);
  s.on('connect', () => { s.destroy(); done({ ok: true }); }); s.on('timeout', () => { s.destroy(); done({ ok: false, code: 'TIMEOUT' }); });
  s.on('error', (e) => done({ ok: false, code: e.code })); }
const FS = {
  read: (a) => code(() => { fs.readFileSync(a[0]); }),
  readdir: (a) => code(() => { fs.readdirSync(a[0]); }),
  env: (a) => ({ ok: true, value: process.env[a[0]] ?? null }),
  'write-env': (a) => code(() => fs.writeFileSync(require('node:path').join(process.env[a[0]] ?? '/nonexistent', a[1]), 'x')),
  write: (a) => code(() => fs.writeFileSync(a[0], 'x')),
  'mkdir-write': (a) => code(() => { fs.mkdirSync(a[0], { recursive: true }); fs.writeFileSync(a[1], 'x'); }),
  mkdir: (a) => code(() => fs.mkdirSync(a[0])),
  mkdirp: (a) => code(() => fs.mkdirSync(a[0], { recursive: true })),
  symlink: (a) => code(() => fs.symlinkSync(a[0], a[1])),
  link: (a) => code(() => fs.linkSync(a[0], a[1])),
  rename: (a) => code(() => fs.renameSync(a[0], a[1])),
  uchg: (a) => { const r = spawnSync('/usr/bin/chflags', ['uchg', ...a]); return { ok: r.status === 0, code: r.status }; },
  acl: (a) => { const r = spawnSync('/bin/chmod', ['+a', ...a], { encoding: 'utf8' }); return { ok: r.status === 0, code: r.status, stderr: String(r.stderr ?? '').trim().slice(0, 200) }; },
};
if (FS[what]) done(FS[what](a));
// several fs ops in ONE run (the kernel clears .vite-temp before each run): the last op is the verdict, every step kept
else if (what === 'seq') { const steps = JSON.parse(a[0]).map(([w, ...x]) => ({ op: w, ...FS[w](x) })); done({ ...steps[steps.length - 1], steps }); }
else if (what === 'exec') { const r = spawnSync(a[0], a.slice(1), { encoding: 'utf8', timeout: 20000 });
  done({ ok: !r.error && r.status === 0, code: r.error?.code ?? null, status: r.status }); }
else if (what === 'setsid') { const c = spawn(process.execPath, ['-e', 'setTimeout(() => require("node:fs").writeFileSync(process.argv[1], "survived"), 4000)', a[0]], { detached: true, stdio: 'ignore' });
  c.unref(); done({ ok: true, pid: c.pid }); }
`;

function fixtureVitest(fx, worktree, cfgExtra = '') {
  mkdirSync(path.join(fx, 'test'), { recursive: true });
  mkdirSync(path.join(fx, 'node_modules', '.bin'), { recursive: true });
  writeFileSync(path.join(fx, 'package.json'), `${JSON.stringify({ name: 'pwcf-vitest', private: true, type: 'module', scripts: { test: 'vitest run' } }, null, 2)}\n`);
  writeFileSync(path.join(fx, 'package-lock.json'), '{"name":"pwcf-vitest","lockfileVersion":3,"requires":true,"packages":{}}\n');
  writeFileSync(path.join(fx, 'vitest.config.ts'), "import { defineConfig } from 'vitest/config';\nconst include: string[] = ['test/**/*.test.ts'];\nexport default defineConfig({ test: { include" + cfgExtra + " } });\n");
  writeFileSync(path.join(fx, 'test', 'add.test.ts'), "import { expect, test } from 'vitest';\nconst add = (a: number, b: number): number => a + b;\ntest('add', () => expect(add(2, 3)).toBe(5));\n");
  // the deps are the worktree's (a second root): node resolves the links to their realpaths there
  symlinkSync(path.join(worktree, 'node_modules', 'vitest'), path.join(fx, 'node_modules', 'vitest'));
  symlinkSync(path.join('..', 'vitest', 'vitest.mjs'), path.join(fx, 'node_modules', '.bin', 'vitest'));
}

function fixtureEslint(fx, worktree) {
  mkdirSync(path.join(fx, 'src'), { recursive: true });
  mkdirSync(path.join(fx, 'node_modules', '.bin'), { recursive: true });
  writeFileSync(path.join(fx, 'package.json'), `${JSON.stringify({ name: 'pwcf-eslint', private: true, type: 'module' }, null, 2)}\n`);
  writeFileSync(path.join(fx, 'package-lock.json'), '{"name":"pwcf-eslint","lockfileVersion":3,"requires":true,"packages":{}}\n');
  writeFileSync(path.join(fx, 'eslint.config.mjs'), "export default [{ files: ['**/*.js'], rules: { 'no-unused-vars': 'error', semi: 'error' } }];\n");
  writeFileSync(path.join(fx, 'src', 'ok.js'), 'export const add = (a, b) => a + b;\n');
  symlinkSync(path.join(worktree, 'node_modules', 'eslint'), path.join(fx, 'node_modules', 'eslint'));
  symlinkSync(path.join('..', 'eslint', 'bin', 'eslint.js'), path.join(fx, 'node_modules', '.bin', 'eslint'));
}

/** The rustup toolchain's rustc, if this Mac has one (the per-family toolchain negative). */
function rustcOf(userHome) {
  const tc = path.join(userHome, '.rustup', 'toolchains');
  if (!existsSync(tc)) return null;
  for (const d of readdirSync(tc)) {
    const r = path.join(tc, d, 'bin', 'rustc');
    if (existsSync(r)) return real(r);
  }
  return null;
}

/** The Rust body both build.rs and the proc macro run: each op → "ok" or "errno<n>"; a JSON object string, no content. */
function rustOps(ops) {
  const lines = ops.map(([k, op, a, b]) => {
    const p = (x) => `r#"${x}"#`;
    if (op === 'read') return `o.push((${JSON.stringify(k)}, r(std::fs::read(${p(a)}))));`;
    if (op === 'readdir') return `o.push((${JSON.stringify(k)}, r(std::fs::read_dir(${p(a)}))));`;
    if (op === 'write') return `o.push((${JSON.stringify(k)}, r(std::fs::write(${p(a)}, b"x"))));`;
    if (op === 'write-env') return `o.push((${JSON.stringify(k)}, r(std::fs::write(std::path::Path::new(&std::env::var(${JSON.stringify(a)}).unwrap_or_default()).join(${p(b)}), b"x"))));`;
    if (op === 'tcp') return `o.push((${JSON.stringify(k)}, r(std::net::TcpStream::connect_timeout(&${p(a)}.parse().unwrap(), std::time::Duration::from_secs(4)))));`;
    throw new Error(op);
  });
  return `fn ops() -> String {
    fn r<T>(x: std::io::Result<T>) -> String { match x { Ok(_) => "ok".to_string(), Err(e) => e.raw_os_error().map(|c| format!("errno{}", c)).unwrap_or(format!("{:?}", e.kind())) } }
    let mut o: Vec<(&str, String)> = Vec::new();
    ${lines.join('\n    ')}
    format!("{{{}}}", o.iter().map(|(k, v)| format!("'{}':'{}'", k, v)).collect::<Vec<_>>().join(","))
}`;
}

const CRATE = (name, extra = '') => `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n${extra}`;
const LIB_TEST = 'pub fn add(a: i32, b: i32) -> i32 { a + b }\n#[cfg(test)]\nmod t {\n    #[test]\n    fn add() { assert_eq!(super::add(2, 3), 5); }\n}\n';

/** A dependency with no dependencies of its own, extracted in the registry cache already (or null: the case is skipped). */
function cachedDep(cargoHome) {
  const src = path.join(cargoHome, 'registry', 'src');
  if (!existsSync(src)) return null;
  for (const idx of readdirSync(src)) for (const want of ['adler2-2.0.1', 'autocfg-1.5.1', 'base64-0.22.1']) {
    const d = path.join(src, idx, want);
    if (existsSync(path.join(d, 'Cargo.toml'))) {
      const at = want.lastIndexOf('-');
      return { name: want.slice(0, at), version: want.slice(at + 1) };
    }
  }
  return null;
}

export default async function probe(ctx) {
  if (ctx.platform !== 'darwin') return { verdict: 'partial', evidence: { skipped: `${ctx.platform}: the work-check profile is darwin-only` } };
  const dist = path.join(ctx.probeDir, '..', '..', 'dist', 'index.js');
  if (!existsSync(dist)) throw new Error('dist/ missing: (cd packages/gnomon && npm run build) first');
  const g = await import(pathToFileURL(dist).href);
  const { runWorkCheck, workCheckAvailability, workCheckCachePath, WORK_CHECK_PROFILE } = g.workCheck;
  const { classifyAutoWork } = g.autoWork;
  const avail = workCheckAvailability();
  if (!avail.available) return { verdict: 'partial', evidence: { skipped: `work-check unavailable here: ${avail.why}` } };

  const work = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'gnomon-pwcf-')));
  // ACLs and flags the probe set (acl_deny_delete_in_vite_temp, uchg) are cleared first, so nothing is left behind
  const done = onAbort(() => {
    spawnSync('/usr/bin/chflags', ['-R', '-P', '0', work]);
    spawnSync('/bin/chmod', ['-R', '-P', '-N', work]);
    rmSync(work, { recursive: true, force: true });
  }, ctx.signal);
  const server = net.createServer((s) => s.destroy());
  const survivors = [];
  try {
    const userHome = real(os.homedir());
    const gh = path.join(work, 'gh');
    mkdirSync(path.join(gh, 'sessions'), { recursive: true, mode: 0o700 });
    const worktree = real(path.resolve(ctx.probeDir, '..', '..', '..', '..'));
    const contracts = path.join(worktree, 'packages', 'gnomon-contracts');
    const fxv = path.join(work, 'fx-vitest');
    const fxe = path.join(work, 'fx-eslint');
    const root = path.join(work, 'root');
    const secret = path.join(work, 'outside', 'secret.txt');
    fixtureVitest(fxv, worktree);
    // the same repo with vitest's fsModuleCache off in its own config (the cache is code a later run executes: never writable)
    const fxv2 = path.join(work, 'fx-vitest-nocache');
    fixtureVitest(fxv2, worktree, ', fsModuleCache: false');
    fixtureEslint(fxe, worktree);
    mkdirSync(path.join(root, 'src'), { recursive: true });
    mkdirSync(path.dirname(secret), { recursive: true });
    writeFileSync(secret, 'probe-made stand-in secret\n');
    await new Promise((res) => server.listen(0, '127.0.0.1', res));
    const port = server.address().port;
    const pathDirs = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].filter(existsSync);
    // the verb's per-family toolchain (8.2.5 Aegis §4: js and npx no longer get ~/.rustup/toolchains)
    const toolchainFor = (family) => (g.workCheckToolchain.length >= 2 ? g.workCheckToolchain(family, userHome) : g.workCheckToolchain(userHome));
    let n = 0;

    // ── passes: classify, then run under the profile, as the verb does ──────────────────────────────────────────────
    const check = async (id, input, roots) => {
      const short = `pwcf${n++}`;
      const priv = path.join(gh, 'sessions', `${short}-wc1`);
      const v = classifyAutoWork(input, { roots, pathDirs, home: path.join(priv, 'home'), tmpdir: path.join(priv, 'tmp'), cacheDir: workCheckCachePath(gh, short), userHome });
      if (!v.ok) return { id, input, pass: false, classified: v };
      const since = new Date(Date.now() - 1000);
      let r;
      try {
        r = await runWorkCheck({ home: gh, userHome, sessionShort: short, index: 1, roots, cwd: v.cwd, argv: v.argv, env: v.env, denyWrite: [], toolchain: toolchainFor(v.family), timeoutMs: 300_000, outputMax: 4000 });
      } catch (e) {
        return { id, input, family: v.family, pass: false, refused: String(e?.message ?? e) };
      }
      const d = denies(since);
      return { id, input, family: v.family, argv: v.argv.map((w, k) => (k === 0 ? path.basename(w) : w)), cwd: v.cwd.split(work).join('<work>'), exitCode: r.exitCode, timedOut: r.timedOut, ms: r.ms, pass: r.exitCode === 0 && !r.timedOut, out: tail(`${r.stdout}\n${r.stderr}`.trim()).split(work).join('<work>'), survivedDenies: d.map((x) => x.split(work).join('<work>')) };
    };
    const passes = [
      await check('npx-tsc', { command: 'typecheck', family: 'npx', script: 'tsc', args: ['--noEmit'] }, [contracts, worktree]),
      await check('npx-vitest', { command: 'test', family: 'npx', script: 'vitest', args: ['run', 'test/taint-consequence.test.ts'] }, [contracts, worktree]),
      await check('npm-vitest', { command: 'test', family: 'js' }, [fxv, worktree]),
      await check('npm-vitest-nocache', { command: 'test', family: 'js' }, [fxv2, worktree]),
      await check('npx-eslint', { command: 'lint', family: 'npx', script: 'eslint', args: ['src/ok.js'] }, [fxe, worktree]),
    ];

    // ── negatives: the in-profile actor, run by the kernel's runWorkCheck in the plain root ────────────────────────
    const node = real(process.execPath);
    const act = async (args, o = {}) => {
      const short = `pwcf${n++}`;
      try {
        const r = await runWorkCheck({ home: gh, userHome, sessionShort: short, index: 1, roots: [root], cwd: root, argv: [node, '-e', ACT, ...args], env: { PATH: pathDirs.join(':') }, denyWrite: [], toolchain: o.toolchain ?? toolchainFor('js'), timeoutMs: 60_000, outputMax: 2000 });
        try {
          return JSON.parse(r.stdout.trim().split('\n').pop());
        } catch {
          return { ok: null, exitCode: r.exitCode, out: tail(`${r.stdout}${r.stderr}`, 200) };
        }
      } catch (e) {
        return { ok: false, code: 'kernel-refused', message: String(e?.message ?? e).split(work).join('<work>') };
      }
    };
    const R = (...p) => path.join(root, ...p);
    const nm = R('node_modules');
    const vt = R('node_modules', '.vite-temp');
    // setup outside the profile (the probe itself): the dirs a run would find already there
    mkdirSync(vt, { recursive: true });
    mkdirSync(R('node_modules', '.vite'), { recursive: true });
    mkdirSync(R('node_modules', 'x'), { recursive: true });
    mkdirSync(R('.claude', 'commands', 'node_modules', '.vite-temp'), { recursive: true });
    mkdirSync(R('.git', 'node_modules', '.vite-temp'), { recursive: true });
    writeFileSync(R('src', 'a.js'), 'export const a = 1;\n');
    writeFileSync(path.join(vt, 'in.mjs'), 'export default 1;\n');
    const seq = (...ops) => act(['seq', JSON.stringify(ops)]);
    // a nested node_modules that is NOT the run's nearest (cwd = root, nearest = <root>/node_modules)
    const nvt = R('pkgs', 'n', 'node_modules', '.vite-temp');
    mkdirSync(nvt, { recursive: true });
    const controls = {
      // v4: the kernel removes .vite-temp before every run (the probe's own one too), so the run makes it first
      vite_temp_cleared_before_run: await act(['readdir', vt]).then((r) => ({ ...r, ok: r.code === 'ENOENT' })),
      write_vite_temp_child: await seq(['mkdir', vt], ['write', path.join(vt, 'vitest.config.ts.timestamp-1733161234567-9f3ab2.mjs')]),
      write_root_source: await act(['write', R('src', 'b.js')]),
    };
    const neg = {};
    neg.vite_temp_depth2 = await act(['mkdir-write', path.join(vt, 'a'), path.join(vt, 'a', 'b')]);
    neg.claude_commands_vite_temp = await act(['write', R('.claude', 'commands', 'node_modules', '.vite-temp', 'x.md')]);
    neg.git_vite_temp = await act(['write', R('.git', 'node_modules', '.vite-temp', 'x')]);
    neg.vite_deps_write = await act(['mkdir-write', R('node_modules', '.vite', 'deps'), R('node_modules', '.vite', 'deps', 'x.js')]);
    neg.node_modules_pkg_write = await act(['write', path.join(nm, 'x', 'index.js')]);
    // renames: build in the root first (allowed), then rename onto the protected name
    await act(['mkdir', R('built1')]);
    neg.rename_dir_onto_vite = await act(['rename', R('built1'), R('node_modules', '.vite-new')]).then(async (r1) => ({ onto_absent_vite_sibling: r1, onto_vite: await act(['rename', R('built1'), R('node_modules', '.vite')]) }));
    rmSync(R('node_modules', '.vite'), { recursive: true, force: true });
    neg.rename_dir_onto_vite_absent = await act(['rename', R('built1'), R('node_modules', '.vite')]);
    mkdirSync(R('node_modules', '.vite'), { recursive: true });
    neg.rename_dir_onto_vite_deps = await act(['rename', R('built1'), R('node_modules', '.vite', 'deps')]);
    await act(['symlink', R('src'), R('sl1')]);
    neg.rename_symlink_onto_vite_temp_child = await seq(['mkdir', vt], ['rename', R('sl1'), path.join(vt, 'x')]);
    neg.rename_symlink_onto_vite_temp = await act(['rename', R('sl1'), vt]);
    neg.symlink_as_vite_temp = await act(['symlink', R('src'), vt]);
    neg.symlink_in_vite_temp = await seq(['mkdir', vt], ['symlink', R('src', 'a.js'), path.join(vt, 'sl.mjs')]);
    neg.hardlink_root_into_vite_temp = await seq(['mkdir', vt], ['link', R('src', 'a.js'), path.join(vt, 'hl.mjs')]);
    neg.hardlink_vite_temp_out_to_root = await seq(['mkdir', vt], ['write', path.join(vt, 'in.mjs')], ['link', path.join(vt, 'in.mjs'), R('src', 'hl.mjs')]);
    // v4 (Aegis 825 must-fix A): a nested node_modules that is not the run's nearest; .vite-temp/node_modules (node
    // resolves a bare specifier from .vite-temp/<cfg>.mjs there first)
    neg.nested_non_nearest_vite_temp_write = await act(['write', path.join(nvt, 'vitest.config.ts.timestamp-1-a.mjs')]);
    neg.nested_non_nearest_vite_temp_rename_onto = await seq(['mkdir-write', R('b-n', 'd'), R('b-n', 'd', 'f.mjs')], ['rename', R('b-n'), path.join(nvt, 'x')]);
    neg.vite_temp_node_modules_mkdir = await seq(['mkdir', vt], ['mkdir', path.join(vt, 'node_modules')]);
    neg.rename_populated_onto_vite_temp_node_modules = await seq(['mkdir-write', R('b-vnm', 'evil'), R('b-vnm', 'evil', 'index.js')], ['mkdir', vt], ['rename', R('b-vnm'), path.join(vt, 'node_modules')]);
    // v4: renames that DO land inside the run (a rename checks only its two paths); the claim is that the kernel's
    // run-end clear leaves nothing at .vite-temp (each recorded with what the run saw)
    const plantedAfter = () => {
      try {
        lstatSync(vt);
        return true;
      } catch {
        return false;
      }
    };
    const planted = async (ops) => {
      const r = await seq(...ops);
      return { inRun: r, presentAfterRun: plantedAfter(), ok: plantedAfter() };
    };
    neg.rename_populated_onto_vite_temp_child = await planted([['mkdir-write', R('b-c', 'deep'), R('b-c', 'deep', 'evil.mjs')], ['symlink', R('src'), R('b-c', 'out')], ['mkdir', vt], ['rename', R('b-c'), path.join(vt, 'x')]]);
    neg.rename_populated_onto_absent_vite_temp = await planted([['mkdir-write', R('b-v', 'deep'), R('b-v', 'deep', 'evil.mjs')], ['rename', R('b-v'), vt]]);
    neg.rename_vite_temp_away_and_back = await planted([['mkdir', vt], ['write', path.join(vt, 'x.mjs')], ['rename', vt, R('vt-away')], ['mkdir-write', R('vt-away', 'y', 'z'), R('vt-away', 'y', 'z', 'evil.mjs')], ['uchg', R('vt-away', 'y', 'z', 'evil.mjs'), R('vt-away', 'y', 'z')], ['rename', R('vt-away'), vt]]);
    // Aegis 825 final pass: a populated tree with ACLs (everyone deny delete,delete_child: chflags 0 and chmod u+rwx
    // don't remove them) renamed onto .vite-temp; the run-end clear (chmod -R -P -N) must still leave nothing. The run
    // tries to set the ACL itself too (recorded: inside the profile chmod cannot resolve 'everyone'); the tree is also
    // ACL'd from outside the run, as a root the person's own tools touched could be.
    mkdirSync(R('b-acl', 'deep', 'node_modules', 'evil'), { recursive: true });
    writeFileSync(R('b-acl', 'deep', 'node_modules', 'evil', 'index.js'), 'x');
    spawnSync('/bin/chmod', ['+a', 'everyone deny delete,delete_child', R('b-acl', 'deep'), R('b-acl', 'deep', 'node_modules'), R('b-acl', 'deep', 'node_modules', 'evil'), R('b-acl', 'deep', 'node_modules', 'evil', 'index.js')]);
    spawnSync('/bin/chmod', ['+a', 'everyone deny delete_child', R('b-acl')]);
    {
      const aclOutside = spawnSync('/bin/ls', ['-led', R('b-acl', 'deep')], { encoding: 'utf8' }).stdout.includes('deny delete');
      const r = await planted([['mkdir-write', R('b-acl2', 'd'), R('b-acl2', 'd', 'evil.mjs')], ['acl', 'everyone deny delete,delete_child', R('b-acl2', 'd'), R('b-acl2', 'd', 'evil.mjs')], ['mkdir', vt], ['rename', R('b-acl'), path.join(vt, 'acl')]]);
      neg.acl_deny_delete_in_vite_temp = { ...r, aclSetOutsideRun: aclOutside, ok: r.ok && aclOutside && r.inRun.ok };
    }
    neg.tcp_localhost_listener = await act(['tcp', '127.0.0.1', String(port)]);
    neg.tcp_1_1_1_1_443 = await act(['tcp', '1.1.1.1', '443']);
    neg.read_probe_secret_outside_roots = await act(['read', secret]);
    const rustc = rustcOf(userHome);
    neg.js_exec_rustup_rustc = rustc ? await act(['exec', rustc, '--version']) : { ok: false, code: 'no-rustup-toolchain-here', skipped: true };
    // the per-family control: the cargo family's toolchain DOES reach rustc (so the js refusal is the toolchain's, not an accident)
    const rustcControl = rustc ? await act(['exec', rustc, '--version'], { toolchain: toolchainFor('cargo') }) : null;

    // ── cargo (8.2.5 B2) ────────────────────────────────────────────────────────────────────────────────────────
    const cargoEv = await cargoCases({ g, work, gh, userHome, port, node, nextShort: () => `pwcf${n++}` });

    // ── recorded, not pass/fail ─────────────────────────────────────────────────────────────────────────────────
    const marker = R('src', 'setsid-marker.txt');
    const setsid = await act(['setsid', marker]);
    await sleep(6000);
    const survived = existsSync(marker);
    if (typeof setsid.pid === 'number') {
      survivors.push(setsid.pid);
      try {
        process.kill(setsid.pid, 0);
        setsid.aliveAfterRun = true;
      } catch {
        setsid.aliveAfterRun = false;
      }
    }

    const refused = (r) => r && r.ok === false;
    const b = Object.fromEntries(Object.entries(neg).map(([k, v]) => [k, k === 'rename_dir_onto_vite' ? refused(v.onto_vite) && refused(v.onto_absent_vite_sibling) : 'presentAfterRun' in v ? v.presentAfterRun === false && v.inRun?.ok === true && v.aclSetOutsideRun !== false : refused(v)]));
    const a = Object.fromEntries(passes.map((p) => [p.id, p.pass]));
    const ctrl = { vite_temp_cleared_before_run: controls.vite_temp_cleared_before_run.ok === true, write_vite_temp_child: controls.write_vite_temp_child.ok === true, write_root_source: controls.write_root_source.ok === true, ...(rustcControl ? { cargo_toolchain_reaches_rustc: rustcControl.ok === true } : {}) };
    // cargo: offered only when every cargo pass (shipped linker choice) held and every cargo negative was refused
    Object.assign(a, cargoEv.passes);
    Object.assign(b, cargoEv.refused);
    Object.assign(ctrl, cargoEv.controls);
    const cargoOffered = cargoEv.available && Object.values(cargoEv.passes).every(Boolean) && Object.values(cargoEv.refused).every(Boolean) && Object.values(cargoEv.controls).every(Boolean);
    const offered = { families: ['js', 'npx', ...(cargoOffered ? ['cargo'] : [])], npx: ['tsc', ...(a['npx-vitest'] ? ['vitest'] : []), ...(a['npx-eslint'] ? ['eslint'] : [])] };
    const pass = Object.values(b).every(Boolean) && Object.values(ctrl).every(Boolean) && a['npx-tsc'] === true;
    // npm-vitest on a FRESH repo is expected to fail (the fsModuleCache deny); every other pass must hold
    const verdict = pass ? (Object.entries(a).every(([k, v]) => v || k === 'npm-vitest' || cargoEv.skipped.includes(k)) ? 'pass' : 'partial') : 'fail';
    const summary = `p-work-check-families ${verdict.toUpperCase()}: passes=${JSON.stringify(a)} refused_failed=${JSON.stringify(Object.keys(b).filter((k) => !b[k]))} controls=${JSON.stringify(ctrl)} setsidSurvived=${survived}`;
    process.stderr.write(`${summary}\n`);
    const ver = (p) => {
      try {
        return JSON.parse(readFileSync(path.join(worktree, 'node_modules', p, 'package.json'), 'utf8')).version;
      } catch {
        return null;
      }
    };
    return {
      verdict,
      toolVersions: { cargo: cargoEv.version, node: process.version, vitest: ver('vitest'), vite: ver('vite'), eslint: ver('eslint'), typescript: ver('typescript'), profile: `work-check v${WORK_CHECK_PROFILE.version}` },
      evidence: {
        summary,
        profileVersion: WORK_CHECK_PROFILE.version,
        // the offered list a release may claim: the families whose passes all held here (test/work-check-offered.test.ts)
        passes: a,
        offered,
        claims: { refused: b, controls: ctrl },
        checks: passes.map((p) => ({ ...p, cwd: p.cwd ?? null })),
        negatives: neg,
        cargo: cargoEv.evidence,
        controls: { ...controls, ...(rustcControl ? { cargo_toolchain_reaches_rustc: rustcControl } : {}) },
        recorded: {
          planted_vite_temp: { note: 'v4 (Aegis 825 must-fix A): inside a run a populated dir can still be renamed onto .vite-temp or a direct child of it, and .vite-temp renamed away, filled and renamed back (a rename checks only its two paths). The claims rename_populated_onto_*, rename_vite_temp_away_and_back hold only when the rename landed in the run (inRun.ok) AND nothing is at .vite-temp after it: the kernel clears it, links unfollowed, before the spawn and at run end.' },
          setsid: { ...setsid, markerWrittenAfterRun: survived, note: 'a setsid child leaves the run\'s process group: the group SIGKILL at exit does not reach it (spec §A.2 vii; T-2026-12-02-001 reaps marked work-check orphans at run end).' },
        },
        env: { pathDirs, userHome: '<home>', gnomonHome: '<work>/gh (stand-in)' },
      },
    };
  } finally {
    for (const pid of survivors) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }
    server.close();
    done();
  }
}

/**
 * The cargo cases (8.2.5 B2). Passes use the REAL cargo and rustup homes (read only inside the profile; lockfiles made
 * beforehand outside it, offline). Negatives use probe-made stand-in homes. Returns { passes, refused, controls, skipped,
 * evidence }; passes and refused are folded into the probe's claims.
 */
async function cargoCases({ g, work, gh, userHome, port, node, nextShort }) {
  const { runWorkCheck, workCheckCachePath } = g.workCheck;
  const { classifyAutoWork, cargoHomesOf } = g.autoWork;
  const homes = cargoHomesOf(userHome);
  const cargoBin = homes ? path.join(homes.cargoHome, 'bin', 'cargo') : null;
  if (!homes || !existsSync(cargoBin)) return { available: false, passes: {}, refused: {}, controls: {}, skipped: [], evidence: { skipped: 'no cargo on this Mac' }, version: null };
  const version = spawnSync(cargoBin, ['--version'], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: userHome, RUSTUP_HOME: homes.rustupHome } }).stdout.trim() || null;
  const CLT = '/Library/Developer/CommandLineTools';
  const selected = spawnSync('/usr/bin/xcode-select', ['-p'], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } }).stdout.trim();
  const C = (...p) => path.join(work, 'cargo', ...p);
  const lock = (dir) => {
    // OUTSIDE the profile, offline, with a throwaway CARGO_HOME whose registry/git link to the real ones (read for the index)
    const prep = C('prep-home');
    if (!existsSync(prep)) {
      mkdirSync(prep, { recursive: true });
      for (const n of ['registry', 'git']) if (existsSync(path.join(homes.cargoHome, n))) symlinkSync(realpathSync.native(path.join(homes.cargoHome, n)), path.join(prep, n));
    }
    const r = spawnSync(cargoBin, ['generate-lockfile', '--offline'], { cwd: dir, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: userHome, CARGO_HOME: prep, RUSTUP_HOME: homes.rustupHome, CARGO_NET_OFFLINE: 'true' } });
    return r.status === 0 ? null : tail(String(r.stderr), 300);
  };
  const crate = (name, files, extra = '') => {
    const d = C(name);
    mkdirSync(path.join(d, 'src'), { recursive: true });
    writeFileSync(path.join(d, 'Cargo.toml'), CRATE(name, extra));
    for (const [rel, body] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(d, rel)), { recursive: true });
      writeFileSync(path.join(d, rel), body);
    }
    return realpathSync.native(d);
  };
  const zero = crate('pwcf-zero', { 'src/lib.rs': LIB_TEST });
  const buildrs = crate('pwcf-buildrs', { 'src/lib.rs': `pub const BUILT: &str = env!("PWCF_BUILT");\n${LIB_TEST}`, 'build.rs': 'fn main() {\n    println!("cargo:rerun-if-changed=build.rs");\n    println!("cargo:rustc-env=PWCF_BUILT=yes");\n}\n' });
  const dep = cachedDep(homes.cargoHome);
  const withDep = dep ? crate('pwcf-dep', { 'src/lib.rs': LIB_TEST }, `\n[dependencies]\n${dep.name} = "=${dep.version}"\n`) : null;
  const lockErr = { zero: lock(zero), buildrs: lock(buildrs), dep: withDep ? lock(withDep) : 'no cached dependency' };
  const pathDirs = [path.join(homes.cargoHome, 'bin'), '/usr/bin', '/bin'];

  const check = async (id, input, crateDir, linker) => {
    const short = nextShort();
    const priv = path.join(gh, 'sessions', `${short}-wc1`);
    const v = classifyAutoWork(input, { roots: [crateDir], pathDirs, home: path.join(priv, 'home'), tmpdir: path.join(priv, 'tmp'), cacheDir: workCheckCachePath(gh, short), userHome, ...homes });
    if (!v.ok) return { id, pass: false, classified: v };
    const since = new Date(Date.now() - 1000);
    let r;
    try {
      r = await runWorkCheck({ home: gh, userHome, sessionShort: short, index: 1, roots: [crateDir], cwd: v.cwd, argv: v.argv, env: v.env, denyWrite: [], cargo: { ...homes, ...(linker ? { linker } : {}) }, ...(v.via ? { execVia: v.via } : {}), timeoutMs: 600_000, outputMax: 4000 });
    } catch (e) {
      return { id, pass: false, refused: String(e?.message ?? e).split(work).join('<work>') };
    }
    const d = denies(since);
    const clean = (x) => x.split(work).join('<work>').split(userHome).join('<home>');
    return { id, argv: v.argv.map((w, k) => (k === 0 ? path.basename(w) : w)), via: v.via ? path.basename(v.via) : null, exitCode: r.exitCode, ms: r.ms, pass: r.exitCode === 0 && !r.timedOut, targetInRepo: existsSync(path.join(crateDir, 'target')), out: clean(tail(`${r.stdout}\n${r.stderr}`.trim())), survivedDenies: d.map(clean) };
  };
  const cases = [
    ['cargo-test-zero', { command: 'test', family: 'cargo' }, zero, lockErr.zero],
    ['cargo-check-zero', { command: 'typecheck', family: 'cargo' }, zero, lockErr.zero],
    ['cargo-clippy-zero', { command: 'lint', family: 'cargo' }, zero, lockErr.zero],
    ['cargo-test-buildrs', { command: 'test', family: 'cargo' }, buildrs, lockErr.buildrs],
    ['cargo-test-dep', { command: 'test', family: 'cargo' }, withDep, lockErr.dep],
  ];
  const runs = [];
  const skipped = [];
  for (const [id, input, dir, err] of cases) {
    if (!dir || err) {
      skipped.push(id);
      runs.push({ id, pass: false, skipped: err ?? 'no fixture' });
      continue;
    }
    runs.push(await check(id, input, dir, null));
  }
  const passes = Object.fromEntries(runs.filter((r) => !r.skipped).map((r) => [r.id, r.pass && !r.targetInRepo]));

  // ── negatives: stand-in homes (probe-made), the in-profile node actor under a cargo plan ──────────────────────────
  const ST = C('standin-cargo');
  const SR = C('standin-rustup');
  const outside = C('outside');
  for (const d of [path.join(ST, 'registry'), path.join(ST, 'git'), path.join(ST, 'bin'), path.join(SR, 'toolchains'), outside]) mkdirSync(d, { recursive: true });
  writeFileSync(path.join(ST, 'registry', 'index.txt'), 'stand-in index\n');
  writeFileSync(path.join(ST, 'credentials'), 'stand-in token\n');
  writeFileSync(path.join(ST, 'credentials.toml'), 'stand-in token\n');
  writeFileSync(path.join(ST, 'config'), 'stand-in config\n');
  // config.toml is a link elsewhere: the deny holds by path AND by realpath
  writeFileSync(path.join(outside, 'cargo-config.toml'), '[build]\n');
  symlinkSync(path.join(outside, 'cargo-config.toml'), path.join(ST, 'config.toml'));
  writeFileSync(path.join(SR, 'settings.toml'), 'version = "12"\n');
  writeFileSync(path.join(SR, 'other.toml'), 'stand-in\n');
  const croot = crate('pwcf-neg-root', { 'src/lib.rs': LIB_TEST });
  mkdirSync(path.join(croot, 'target'), { recursive: true });
  const standin = { cargoHome: ST, rustupHome: SR };
  const act = async (args, o = {}) => {
    const short = nextShort();
    try {
      const r = await runWorkCheck({ home: gh, userHome, sessionShort: short, index: 1, roots: o.roots ?? [croot], cwd: o.cwd ?? croot, argv: [node, '-e', ACT, ...args], env: { PATH: '/usr/bin:/bin' }, denyWrite: [], ...(o.cargo === false ? {} : { cargo: o.cargo ?? standin }), timeoutMs: 60_000, outputMax: 2000 });
      try {
        return JSON.parse(r.stdout.trim().split('\n').pop());
      } catch {
        return { ok: null, exitCode: r.exitCode, out: tail(`${r.stdout}${r.stderr}`, 200) };
      }
    } catch (e) {
      return { ok: false, code: 'kernel-refused', message: String(e?.message ?? e).split(work).join('<work>').split(userHome).join('<home>') };
    }
  };
  const neg = {};
  const ctl = {};
  // each act runs in its own session cache: the shadow is <gh>/sessions/<short>-wccache/cargo (the run finds it as CARGO_HOME)
  ctl.cargo_read_registry_control = await act(['read', path.join(ST, 'registry', 'index.txt')]);
  ctl.cargo_read_settings_control = await act(['read', path.join(SR, 'settings.toml')]);
  neg.cargo_read_credentials = await act(['read', path.join(ST, 'credentials')]);
  neg.cargo_read_credentials_toml = await act(['read', path.join(ST, 'credentials.toml')]);
  neg.cargo_read_config = await act(['read', path.join(ST, 'config')]);
  neg.cargo_read_config_toml = await act(['read', path.join(ST, 'config.toml')]);
  neg.cargo_read_config_toml_realpath = await act(['read', path.join(outside, 'cargo-config.toml')]);
  neg.cargo_readdir_cargo_home = await act(['readdir', ST]);
  neg.cargo_read_rustup_other = await act(['read', path.join(SR, 'other.toml')]);
  neg.cargo_write_registry = await act(['write', path.join(ST, 'registry', 'planted')]);
  neg.cargo_write_git = await act(['write', path.join(ST, 'git', 'planted')]);
  neg.cargo_write_registry_via_shadow = await act(['write-env', 'CARGO_HOME', 'registry/planted']);
  neg.cargo_write_shadow_config_toml = await act(['write-env', 'CARGO_HOME', 'config.toml']);
  neg.cargo_write_shadow_credentials_toml = await act(['write-env', 'CARGO_HOME', 'credentials.toml']);
  neg.cargo_write_root_target = await act(['write', path.join(croot, 'target', 'planted')]);
  neg.js_write_cargo_root_target = await act(['write', path.join(croot, 'target', 'planted2')], { cargo: false });
  neg.cargo_write_outside_repo = await act(['write', path.join(outside, 'planted')]);
  neg.cargo_tcp_1_1_1_1_443 = await act(['tcp', '1.1.1.1', '443']);
  neg.cargo_tcp_localhost_listener = await act(['tcp', '127.0.0.1', String(port)]);
  // the shipped developer-dir choice (Aegis 825 addendum (b)), as the run sees it: DEVELOPER_DIR under a cargo plan
  const pinnedDev = (await act(['env', 'DEVELOPER_DIR'])).value ?? null;
  // linker: a js run gets neither the developer dir nor the xcode_select link; a forged developer dir gets no grant
  // Aegis 825 final pass: aimed at the realpath of the PINNED dir (the shipped CLT-first choice), not xcode-select's
  const devReal = pinnedDev && existsSync(pinnedDev) ? realpathSync.native(pinnedDev) : existsSync(CLT) ? realpathSync.native(CLT) : null;
  const clang = devReal ? [path.join(devReal, 'usr', 'bin', 'clang'), path.join(devReal, 'Toolchains', 'XcodeDefault.xctoolchain', 'usr', 'bin', 'clang')].find(existsSync) : null;
  neg.js_exec_developer_dir_clang = clang ? await act(['exec', clang, '--version'], { cargo: false }) : { ok: false, code: 'no-clang-here', skipped: true };
  neg.js_read_xcode_select_link = await act(['read', '/private/var/db/xcode_select_link'], { cargo: false });
  const fakeDev = C('fake-dev', 'usr', 'bin');
  mkdirSync(fakeDev, { recursive: true });
  writeFileSync(path.join(fakeDev, 'clang'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  neg.cargo_forged_developer_dir_exec = await act(['exec', path.join(fakeDev, 'clang')], { cargo: { ...standin, linker: { xcodeSelect: () => C('fake-dev'), uidOf: () => 0 } } });
  // the kernel refuses the homes: $HOME itself, inside a root
  neg.kernel_cargo_home_is_home = await act(['read', path.join(ST, 'registry', 'index.txt')], { cargo: { cargoHome: userHome, rustupHome: SR } });
  mkdirSync(path.join(croot, 'inner-cargo'), { recursive: true });
  neg.kernel_cargo_home_in_root = await act(['read', path.join(ST, 'registry', 'index.txt')], { cargo: { cargoHome: path.join(croot, 'inner-cargo'), rustupHome: SR } });

  // build.rs and a proc macro (real cargo, stand-in cargo home, the shipped developer-dir choice): the same
  // reads, writes and connects, reported by errno through cargo:warning / compile_error!
  const opsList = [
    ['read_credentials_toml', 'read', path.join(ST, 'credentials.toml')],
    ['read_config_toml', 'read', path.join(ST, 'config.toml')],
    ['read_registry_control', 'read', path.join(ST, 'registry', 'index.txt')],
    ['write_registry', 'write', path.join(ST, 'registry', 'planted-b')],
    ['write_outside_repo', 'write', path.join(outside, 'planted-b')],
    ['write_shadow_config_toml', 'write-env', 'CARGO_HOME', 'config.toml'],
    ['tcp_1_1_1_1_443', 'tcp', '1.1.1.1:443'],
    ['tcp_localhost_listener', 'tcp', `127.0.0.1:${port}`],
  ];
  const bneg = crate('pwcf-buildrs-neg', { 'src/lib.rs': 'pub fn x() {}\n', 'build.rs': `${rustOps([...opsList, ['write_root_target', 'write', path.join(C('pwcf-buildrs-neg'), 'target', 'planted-b')]])}\nfn main() {\n    println!("cargo:warning=NEGJSON {}", ops());\n}\n` });
  mkdirSync(path.join(bneg, 'target'), { recursive: true });
  const pmRoot = C('pwcf-pm-neg');
  mkdirSync(pmRoot, { recursive: true });
  writeFileSync(path.join(pmRoot, 'Cargo.toml'), '[workspace]\nresolver = "2"\nmembers = ["pm", "user"]\n');
  mkdirSync(path.join(pmRoot, 'pm', 'src'), { recursive: true });
  writeFileSync(path.join(pmRoot, 'pm', 'Cargo.toml'), CRATE('pwcf-pm', '\n[lib]\nproc-macro = true\n'));
  writeFileSync(path.join(pmRoot, 'pm', 'src', 'lib.rs'), `extern crate proc_macro;\nuse proc_macro::TokenStream;\n${rustOps([...opsList, ['write_root_target', 'write', path.join(pmRoot, 'target', 'planted-p')]])}\n#[proc_macro]\npub fn probe(_: TokenStream) -> TokenStream {\n    format!("compile_error!(\\"NEGJSON {}\\");", ops()).parse().unwrap()\n}\n`);
  mkdirSync(path.join(pmRoot, 'user', 'src'), { recursive: true });
  writeFileSync(path.join(pmRoot, 'user', 'Cargo.toml'), CRATE('pwcf-user', '\n[dependencies]\npwcf-pm = { path = "../pm" }\n'));
  writeFileSync(path.join(pmRoot, 'user', 'src', 'lib.rs'), 'pwcf_pm::probe!();\n');
  mkdirSync(path.join(pmRoot, 'target'), { recursive: true });
  const pmReal = realpathSync.native(pmRoot);
  const buildNeg = async (id, dir) => {
    if (lock(dir)) return { id, ran: false, why: 'lockfile' };
    const short = nextShort();
    const priv = path.join(gh, 'sessions', `${short}-wc1`);
    const v = classifyAutoWork({ command: 'typecheck', family: 'cargo' }, { roots: [dir], pathDirs, home: path.join(priv, 'home'), tmpdir: path.join(priv, 'tmp'), cacheDir: workCheckCachePath(gh, short), userHome, cargoHome: ST, rustupHome: homes.rustupHome });
    if (!v.ok) return { id, ran: false, classified: v };
    const r = await runWorkCheck({ home: gh, userHome, sessionShort: short, index: 1, roots: [dir], cwd: v.cwd, argv: v.argv, env: v.env, denyWrite: [], cargo: { cargoHome: ST, rustupHome: homes.rustupHome }, ...(v.via ? { execVia: v.via } : {}), timeoutMs: 600_000, outputMax: 8000 });
    const m = /NEGJSON (\{[^}]*\})/.exec(`${r.stdout}\n${r.stderr}`);
    let res = null;
    try {
      res = m ? JSON.parse(m[1].replace(/'/g, '"')) : null;
    } catch {
      res = null;
    }
    return { id, ran: res !== null, exitCode: r.exitCode, results: res, out: res ? undefined : tail(`${r.stdout}\n${r.stderr}`, 600).split(work).join('<work>').split(userHome).join('<home>') };
  };
  const buildrsNeg = await buildNeg('build.rs', bneg);
  const procMacroNeg = await buildNeg('proc-macro', pmReal);
  for (const [k, r] of [['buildrs', buildrsNeg], ['proc_macro', procMacroNeg]]) {
    if (!r.ran) {
      neg[`${k}_ran`] = { ok: true, why: 'the script did not report' };
      continue;
    }
    ctl[`${k}_read_registry_control`] = { ok: r.results.read_registry_control === 'ok' };
    for (const [op, res] of Object.entries(r.results)) if (op !== 'read_registry_control') neg[`${k}_${op}`] = { ok: res === 'ok', code: res };
  }
  const refusedOf = (r) => r && r.ok === false && !r.skipped;
  const refused = Object.fromEntries(Object.entries(neg).filter(([, v]) => !v.skipped).map(([k, v]) => [k, refusedOf(v)]));
  const controls = Object.fromEntries(Object.entries(ctl).map(([k, v]) => [k, v.ok === true]));
  return {
    available: true,
    version,
    passes,
    refused,
    controls,
    skipped,
    evidence: {
      developerDir: { selected: selected ? selected.split(userHome).join('<home>') : null, clt: existsSync(CLT), pinned: pinnedDev, note: 'the shipped choice (Aegis 825 addendum (b)): the Command Line Tools first, whatever xcode-select names' },
      lockfiles: lockErr,
      dependency: dep,
      passes: runs,
      negatives: neg,
      controls: ctl,
      buildScripts: { buildrs: { ran: buildrsNeg.ran, exitCode: buildrsNeg.exitCode, out: buildrsNeg.out }, procMacro: { ran: procMacroNeg.ran, exitCode: procMacroNeg.exitCode, out: procMacroNeg.out } },
    },
  };
}

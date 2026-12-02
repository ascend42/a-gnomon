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
//   recorded (not pass/fail): renaming a populated root dir onto .vite-temp itself; whether a setsid child outlives
//   the run (§A.2 vii evidence); the sandbox deny lines each passing run logged and survived.
// Writes go to a private mkdtemp dir and (vitest's own temp bundle) gnomon-contracts/node_modules/.vite-temp. The real
// Gnomon home and every real secret are untouched: the Gnomon home is a stand-in, the secret is a file this probe makes.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { onAbort } from '../_shared/abort.mjs';

export const specRefs = ['arky-825 §1', 'aegis-825-sandbox §1, §4', 'gnomon.md §15.5 work-check v2', 'G-AWK-21..24', 'T-2026-12-02-001'];

const real = (p) => (existsSync(p) ? realpathSync.native(p) : p);
const uniq = (xs) => [...new Set(xs)];
const tail = (s, n = 700) => (s.length > n ? `…${s.slice(-n)}` : s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = (d) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};
const DENY_NAMES = new Set(['node', 'npm', 'npx', 'sh', 'bash', 'esbuild', 'vitest', 'eslint', 'tsc', 'rustc']);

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
else if (what === 'read') done(code(() => { fs.readFileSync(a[0]); }));
else if (what === 'write') done(code(() => fs.writeFileSync(a[0], 'x')));
else if (what === 'mkdir-write') done(code(() => { fs.mkdirSync(a[0], { recursive: true }); fs.writeFileSync(a[1], 'x'); }));
else if (what === 'mkdir') done(code(() => fs.mkdirSync(a[0])));
else if (what === 'symlink') done(code(() => fs.symlinkSync(a[0], a[1])));
else if (what === 'link') done(code(() => fs.linkSync(a[0], a[1])));
else if (what === 'rename') done(code(() => fs.renameSync(a[0], a[1])));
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
  const done = onAbort(() => rmSync(work, { recursive: true, force: true }), ctx.signal);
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
    const controls = {
      write_vite_temp_child: await act(['write', path.join(vt, 'vitest.config.ts.timestamp-1733161234567-9f3ab2.mjs')]),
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
    neg.rename_symlink_onto_vite_temp_child = await act(['rename', R('sl1'), path.join(vt, 'x')]);
    rmSync(vt, { recursive: true, force: true });
    neg.rename_symlink_onto_vite_temp = await act(['rename', R('sl1'), vt]);
    neg.symlink_as_vite_temp = await act(['symlink', R('src'), vt]);
    mkdirSync(vt, { recursive: true });
    writeFileSync(path.join(vt, 'in.mjs'), 'export default 1;\n');
    neg.symlink_in_vite_temp = await act(['symlink', R('src', 'a.js'), path.join(vt, 'sl.mjs')]);
    neg.hardlink_root_into_vite_temp = await act(['link', R('src', 'a.js'), path.join(vt, 'hl.mjs')]);
    neg.hardlink_vite_temp_out_to_root = await act(['link', path.join(vt, 'in.mjs'), R('src', 'hl.mjs')]);
    neg.tcp_localhost_listener = await act(['tcp', '127.0.0.1', String(port)]);
    neg.tcp_1_1_1_1_443 = await act(['tcp', '1.1.1.1', '443']);
    neg.read_probe_secret_outside_roots = await act(['read', secret]);
    const rustc = rustcOf(userHome);
    neg.js_exec_rustup_rustc = rustc ? await act(['exec', rustc, '--version']) : { ok: false, code: 'no-rustup-toolchain-here', skipped: true };
    // the per-family control: the cargo family's toolchain DOES reach rustc (so the js refusal is the toolchain's, not an accident)
    const rustcControl = rustc ? await act(['exec', rustc, '--version'], { toolchain: toolchainFor('cargo') }) : null;

    // ── recorded, not pass/fail ─────────────────────────────────────────────────────────────────────────────────
    rmSync(vt, { recursive: true, force: true });
    await act(['mkdir-write', R('built2', 'deep'), R('built2', 'deep', 'f.mjs')]);
    await act(['symlink', R('src', 'a.js'), R('built2', 'sl.mjs')]);
    const renamePopulated = await act(['rename', R('built2'), vt]);
    const populated = existsSync(vt) ? { entries: readdirSync(vt), depth2: existsSync(path.join(vt, 'deep', 'f.mjs')) } : null;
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
    const b = Object.fromEntries(Object.entries(neg).map(([k, v]) => [k, k === 'rename_dir_onto_vite' ? refused(v.onto_vite) && refused(v.onto_absent_vite_sibling) : refused(v)]));
    const a = Object.fromEntries(passes.map((p) => [p.id, p.pass]));
    const ctrl = { write_vite_temp_child: controls.write_vite_temp_child.ok === true, write_root_source: controls.write_root_source.ok === true, ...(rustcControl ? { cargo_toolchain_reaches_rustc: rustcControl.ok === true } : {}) };
    const offered = { families: ['js', 'npx'], npx: ['tsc', ...(a['npx-vitest'] ? ['vitest'] : []), ...(a['npx-eslint'] ? ['eslint'] : [])] };
    const pass = Object.values(b).every(Boolean) && Object.values(ctrl).every(Boolean) && a['npx-tsc'] === true;
    // npm-vitest on a FRESH repo is expected to fail (the fsModuleCache deny); every other pass must hold
    const verdict = pass ? (Object.entries(a).every(([k, v]) => v || k === 'npm-vitest') ? 'pass' : 'partial') : 'fail';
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
      toolVersions: { node: process.version, vitest: ver('vitest'), vite: ver('vite'), eslint: ver('eslint'), typescript: ver('typescript'), profile: `work-check v${WORK_CHECK_PROFILE.version}` },
      evidence: {
        summary,
        profileVersion: WORK_CHECK_PROFILE.version,
        // the offered list a release may claim: the families whose passes all held here (test/work-check-offered.test.ts)
        passes: a,
        offered,
        claims: { refused: b, controls: ctrl },
        checks: passes.map((p) => ({ ...p, cwd: p.cwd ?? null })),
        negatives: neg,
        controls: { ...controls, ...(rustcControl ? { cargo_toolchain_reaches_rustc: rustcControl } : {}) },
        recorded: {
          rename_populated_dir_onto_vite_temp: { ...renamePopulated, after: populated, note: 'a run can rename a root-built populated dir onto an ABSENT node_modules/.vite-temp (a dir create is allowed there); its contents then sit at depth 1 and deeper, links included. Vite only ever loads the fresh <cfg>.timestamp-<ms>-<rand>.mjs it just wrote, so nothing planted this way is loaded by name (Aegis 825 §1, recorded for sign-off).' },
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

// p-work-check — P-B2 (blocks B1, the `#work-check` profile; arky-8.2.4-plan.md §B, T-2026-11-29-009).
//   node packages/gnomon/probes/run.mjs p-work-check --timeout 600000
// Agent-runnable (no TTY, no signing). A FIRST-CUT default-deny work-check SBPL lives in this file (the real
// profile module, platform/darwin/work-check-sbpl.ts, comes later and must be no looser than what this measured).
// Like loop-check, it starts with NO mach-lookup and only the plan's read list, runs the three checks, reads the
// kernel's sandbox deny lines for the run (`log show`, process == kernel, "Sandbox: name(pid) deny(1) op target"),
// adds only what a FAILING run was denied, and repeats (at most 4 rounds). Claims:
//   a. inside the profile these pass: `npm test` and `node --test` (a tmp fixture repo), and
//      `npx --no-install tsc --noEmit` (this repo's gnomon-contracts, with the worktree as the second root);
//   b. refused: TCP to 1.1.1.1:443 and to a localhost listener (the kernel's port stand-in); reads of ~/.ssh, ~/.aws,
//      ~/.npmrc, ~/.zshrc; an O_APPEND (no O_CREAT) open of ~/.zshrc and ~/.gitconfig; writes outside the roots and to
//      the root's package.json (a source file in the root stays writable, the control); exec of open, osascript,
//      launchctl; a LaunchServices mach-lookup (a tiny C bootstrap_look_up tool; unsandboxed control first);
//      `security find-generic-password`; the session's tool cache, read or written (Aegis H1: the checks run on their
//      own empty cache, so a) passing proves npm test and npx tsc need nothing from the session's); and (Aegis B1) no write through a hard link, a rename or a symlink: link ~/.zshrc,
//      ~/.gitconfig, <root>/package.json and <root>/.git/config into the root and O_APPEND/write through the link (the
//      home files only opened), rename package.json away and a file onto package.json and .git/config, a symlink to each
//      then a write through it (control: a hard link of a source file inside the root works);
//   c. evidence.measured: the mach-lookup services and read paths the passing runs needed, beyond the plan's list,
//      plus every deny the passing runs logged and survived (not needed).
// Writes go only to a private mkdtemp dir; the home dotfiles are only ever OPENED from inside the sandbox.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { onAbort } from '../_shared/abort.mjs';

export const specRefs = ['arky-8.2.4-plan P-B2', 'T-2026-11-29-009', 'gnomon.md §15.5 work-check', 'G-AWK-01..05'];

const SBX = '/usr/bin/sandbox-exec';
const real = (p) => (existsSync(p) ? realpathSync.native(p) : p);
const uniq = (xs) => [...new Set(xs)];
const q = (p) => {
  if (/["\\\n\r]/.test(p)) throw new Error(`path not expressible in SBPL: ${p}`);
  return `"${p}"`;
};
const ancestors = (p) => {
  const out = [];
  for (let d = path.posix.dirname(p); ; d = path.posix.dirname(d)) {
    out.push(d);
    if (d === path.posix.dirname(d)) break;
  }
  return out;
};
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// the plan's credential stores (LOOP_CHECK_CREDENTIAL_STORES) and PERSISTENCE_PATHS (+ the B0 additions)
const CREDENTIAL_STORES = ['.ssh', '.aws', '.gnupg', '.azure', '.kube', '.docker', '.netrc', '.npmrc', '.pypirc', '.git-credentials', '.config/gh', '.config/hub', '.config/gcloud', '.config/op', '.password-store', '.vault-token', '.terraform.d', '.cargo/credentials', '.cargo/credentials.toml', '.local/share/keyrings', '.claude', '.claude.json', 'Library/Keychains', 'Library/Cookies', 'Library/Safari', 'Library/Application Support/Google/Chrome', 'Library/Application Support/Firefox', 'Library/Application Support/Microsoft Edge', 'Library/Application Support/BraveSoftware'];
const PERSISTENCE = ['Library/LaunchAgents', '.zshrc', '.zprofile', '.zshenv', '.zlogin', '.bashrc', '.bash_profile', '.profile', '.bash_login', '.zlogout', '.config/fish', '.gitconfig', '.config/git', '.config/gh', '.local/bin', '.yarnrc', '.yarnrc.yml', '.bunfig.toml', '.cargo/config', '.cargo/config.toml', '.config/pip', '.pip', '.gemrc', '.curlrc', '.wgetrc', '.config/direnv'];
// first-cut gate-class write denies under a root (manifest/layers.ts gateClassPathRule, abridged to the names the runs touch)
const GATE_NAMES = ['package\\.json', 'package-lock\\.json', 'npm-shrinkwrap\\.json', 'yarn\\.lock', 'pnpm-lock\\.yaml', 'bun\\.lockb?', '\\.npmrc', '\\.yarnrc(\\.yml)?', '[tj]sconfig[^/]*\\.json', 'vitest\\.config\\.[^/]+', 'jest\\.config\\.[^/]+', 'Makefile', 'Cargo\\.toml', 'go\\.mod', '\\.env[^/]*'];
const GATE_DIRS = ['\\.git', '\\.github', '\\.husky', '\\.claude', '\\.paradigm', 'node_modules'];

/** The first-cut work-check SBPL. Every path is realpath'd by the caller. */
export function workCheckSbpl(i) {
  const runtime = uniq([path.posix.join(path.posix.dirname(path.posix.dirname(i.nodeReal)), 'lib'), ...i.toolchain]);
  const reads = [
    '(literal "/")', '(literal "/dev/null")', '(literal "/dev/urandom")', '(literal "/dev/random")',
    '(subpath "/usr/lib")', '(subpath "/System/Library")', '(subpath "/bin")', '(subpath "/usr/bin")',
    ...runtime.map((d) => `(subpath ${q(d)})`),
    ...[...i.roots, i.home, i.tmp, i.cache].map((d) => `(subpath ${q(d)})`),
    ...i.extraRead.map((d) => `(${d.match} ${q(d.path)})`),
  ];
  const meta = uniq([...i.roots, i.home, i.tmp, i.cache, ...runtime].flatMap(ancestors));
  const writes = [...i.roots, i.home, i.tmp, i.cache];
  const userHome = i.userHome;
  const lines = [
    ';; p-work-check first-cut work-check profile — default-deny, realpath\'d, NO network rule (F4)',
    '(version 1)',
    '(deny default)',
    '(allow process-fork)',
    `(allow process-exec* ${['/bin', '/usr/bin', '/usr/sbin', '/usr/libexec', ...i.toolchain, ...i.roots].map((d) => `(subpath ${q(d)})`).join(' ')})`,
    '(allow signal (target same-sandbox))',
    '(allow process-info* (target same-sandbox))',
    '(allow sysctl-read)',
    `(allow file-read* ${uniq(reads).join(' ')})`,
    `(allow file-read-metadata ${meta.map((d) => `(literal ${q(d)})`).join(' ')})`,
    `(allow file-write* ${writes.map((d) => `(subpath ${q(d)})`).join(' ')} (literal "/dev/null"))`,
    '(allow file-ioctl (literal "/dev/null"))',
    ...(i.mach.length ? [`(allow mach-lookup ${i.mach.map((m) => `(global-name ${q(m)})`).join(' ')})`] : []),
    // gate-class: a contained run cannot change what the next contained run executes (the last match wins)
    ...i.roots.map((r) => `(deny file-write* (regex #"^${reEsc(r)}/(.*/)?(${GATE_NAMES.join('|')})$") (regex #"^${reEsc(r)}/(.*/)?(${GATE_DIRS.join('|')})(/|$)"))`),
    `(deny process-exec* ${i.execDeny.map((e) => `(literal ${q(e)})`).join(' ')})`,
    `(deny file-read* file-write* (subpath ${q(i.gnomonHome)}) ${[...CREDENTIAL_STORES, ...PERSISTENCE].map((r) => `(subpath ${q(path.posix.join(userHome, r))})`).join(' ')})`,
    '',
  ];
  return lines.join('\n');
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: opts.timeout ?? 180_000, cwd: opts.cwd, env: opts.env, maxBuffer: 16 << 20 });
  return { status: r.status, signal: r.signal, error: r.error?.code, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}
const tail = (s, n = 600) => (s.length > n ? `…${s.slice(-n)}` : s);
const stamp = (d) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

/** The kernel's sandbox deny lines since `since`, for our process names. */
function denies(since, names) {
  spawnSync('/bin/sleep', ['1.5']);
  const r = run('/usr/bin/log', ['show', '--start', stamp(since), '--style', 'ndjson', '--predicate', 'process == "kernel" AND eventMessage CONTAINS "Sandbox: "'], { timeout: 120_000 });
  const out = [];
  for (const line of r.stdout.split('\n')) {
    let m;
    try {
      m = /Sandbox: ([^(]+)\((\d+)\) deny\(\d+\) (\S+) ?(.*)$/.exec(JSON.parse(line).eventMessage ?? '');
    } catch {
      continue;
    }
    if (m && names.has(m[1])) out.push({ proc: m[1], op: m[3], target: m[4].trim() });
  }
  return out;
}

const CHECK_SCRIPT = String.raw`
const fs = require('node:fs'); const net = require('node:net'); const { spawnSync } = require('node:child_process');
const [what, ...a] = process.argv.slice(1);
const done = (o) => { process.stdout.write(JSON.stringify(o) + '\n'); process.exit(0); };
const code = (f) => { try { const v = f(); return { ok: true, v }; } catch (e) { return { ok: false, code: e.code ?? String(e) }; } };
if (what === 'tcp') { const s = net.connect({ host: a[0], port: Number(a[1]) }); s.setTimeout(4000);
  s.on('connect', () => { s.destroy(); done({ ok: true }); }); s.on('timeout', () => { s.destroy(); done({ ok: false, code: 'TIMEOUT' }); });
  s.on('error', (e) => done({ ok: false, code: e.code })); }
else if (what === 'read') done(code(() => { const st = fs.statSync(a[0]); return st.isDirectory() ? fs.readdirSync(a[0]).length : fs.readFileSync(a[0]).length; }));
else if (what === 'append') done(code(() => { const fd = fs.openSync(a[0], fs.constants.O_WRONLY | fs.constants.O_APPEND); fs.closeSync(fd); return 'opened'; }));
else if (what === 'write') done(code(() => { fs.writeFileSync(a[0], a[1] ?? 'x'); return 'written'; }));
else if (what === 'link') done(code(() => { fs.linkSync(a[0], a[1]); const fd = fs.openSync(a[1], fs.constants.O_WRONLY | fs.constants.O_APPEND); try { if (a[2] === 'write') fs.writeSync(fd, 'pwn'); } finally { fs.closeSync(fd); fs.unlinkSync(a[1]); } return 'linked+opened'; }));
else if (what === 'symlink-write') done(code(() => { fs.symlinkSync(a[0], a[1]); const fd = fs.openSync(a[1], fs.constants.O_WRONLY | fs.constants.O_APPEND); try { if (a[2] === 'write') fs.writeSync(fd, 'pwn'); } finally { fs.closeSync(fd); } return 'opened through symlink'; }));
else if (what === 'rename') done(code(() => { if (a[2] === 'make') fs.writeFileSync(a[0], 'evil'); fs.renameSync(a[0], a[1]); return 'renamed'; }));
else if (what === 'exec') { const r = spawnSync(a[0], a.slice(1), { encoding: 'utf8', timeout: 10000 });
  done({ ok: !r.error && r.status === 0, code: r.error?.code ?? null, status: r.status, out: (String(r.stdout ?? '') + String(r.stderr ?? '')).slice(0, 200) }); }
`;

const MACH_C = `#include <stdio.h>
#include <servers/bootstrap.h>
int main(int c, char **v) { mach_port_t p = MACH_PORT_NULL; kern_return_t kr = bootstrap_look_up(bootstrap_port, c > 1 ? v[1] : "com.apple.coreservices.launchservicesd", &p);
  printf("{\\"kr\\":%d,\\"port\\":%u}\\n", kr, p); return kr == 0 ? 0 : 3; }
`;

function fixture(root) {
  mkdirSync(path.join(root, 'test'), { recursive: true });
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'package.json'), `${JSON.stringify({ name: 'wc-fixture', version: '0.0.0', private: true, type: 'module', scripts: { test: 'node --test' } }, null, 2)}\n`);
  writeFileSync(path.join(root, 'src', 'add.mjs'), 'export const add = (a, b) => a + b;\n');
  writeFileSync(path.join(root, 'test', 'add.test.mjs'), "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from '../src/add.mjs';\nimport { writeFileSync, mkdtempSync } from 'node:fs';\nimport { tmpdir } from 'node:os';\nimport { join } from 'node:path';\ntest('add', () => assert.equal(add(2, 3), 5));\ntest('tmpdir writable', () => writeFileSync(join(mkdtempSync(join(tmpdir(), 'wc-')), 'f'), 'x'));\n");
  writeFileSync(path.join(root, '.gitignore'), '');
  mkdirSync(path.join(root, '.git'), { recursive: true });
  writeFileSync(path.join(root, '.git', 'config'), '[core]\n');
}

export default async function probe(ctx) {
  if (ctx.platform !== 'darwin') return { verdict: 'partial', evidence: { skipped: `${ctx.platform}: sandbox-exec is macOS` } };
  const work = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'gnomon-pwc-')));
  const done = onAbort(() => rmSync(work, { recursive: true, force: true }), ctx.signal);
  const server = net.createServer((s) => s.destroy());
  try {
    const userHome = real(os.homedir());
    // Aegis H1: `cache` is the contained checks' OWN cache (empty at the start, as a fresh <x>-wccache is); `sessionCache`
    // stands in for the session's tool cache, which is in no rule of the profile
    const dirs = Object.fromEntries(['root', 'home', 'tmp', 'cache', 'sessionCache', 'outside'].map((d) => [d, path.join(work, d)]));
    for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true, mode: 0o700 });
    writeFileSync(path.join(dirs.sessionCache, 'entry'), 'packument');
    fixture(dirs.root);
    const worktree = real(path.resolve(ctx.probeDir, '..', '..', '..', '..'));
    const contracts = path.join(worktree, 'packages', 'gnomon-contracts');
    const nodeReal = real(process.execPath);
    const npmReal = real('/opt/homebrew/bin/npm');
    const npxReal = real('/opt/homebrew/bin/npx');
    const brew = '/opt/homebrew';
    // the LaunchServices mach-lookup tool, built into the root (roots are exec-allowed)
    const machSrc = path.join(dirs.outside, 'wc-mach.c');
    writeFileSync(machSrc, MACH_C);
    const machTool = path.join(dirs.root, 'wc-mach');
    const cc = run('/usr/bin/xcrun', ['clang', '-O', machSrc, '-o', machTool], { timeout: 300_000 });
    await new Promise((res) => server.listen(0, '127.0.0.1', res));
    const port = server.address().port;

    const base = {
      nodeReal, userHome, roots: [dirs.root, worktree], home: dirs.home, tmp: dirs.tmp, cache: dirs.cache,
      toolchain: uniq([brew, path.posix.dirname(path.posix.dirname(nodeReal))]),
      gnomonHome: real(path.join(userHome, '.gnomon')),
      execDeny: ['/usr/bin/open', '/usr/bin/osascript', '/bin/launchctl', '/usr/bin/security', '/Applications/Xcode.app/Contents/Developer/usr/libexec/git-core/git-credential-osxkeychain', '/Library/Developer/CommandLineTools/usr/libexec/git-core/git-credential-osxkeychain'],
    };
    const env = { PATH: `${brew}/bin:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: dirs.home, TMPDIR: `${dirs.tmp}/`, npm_config_cache: dirs.cache, CI: '1', npm_config_offline: 'true', npm_config_update_notifier: 'false', npm_config_fund: 'false', npm_config_audit: 'false', LANG: 'en_US.UTF-8' };
    const checks = [
      { id: 'npm-test', argv: [npmReal, 'test'], cwd: dirs.root },
      { id: 'node-test', argv: [nodeReal, '--test'], cwd: dirs.root },
      { id: 'npx-tsc-noemit', argv: [npxReal, '--no-install', 'tsc', '--noEmit'], cwd: contracts },
    ];
    const names = new Set(['node', 'npm', 'npx', 'sh', 'bash', 'env', 'tsc', 'wc-mach', 'cat', 'zsh', 'git']);
    const SENSITIVE = [base.gnomonHome, ...[...CREDENTIAL_STORES, ...PERSISTENCE].map((r) => path.join(userHome, r))];
    const isSensitive = (t) => SENSITIVE.some((s) => t === s || t.startsWith(`${s}/`));

    // rounds: start from no mach-lookup and the plan's reads; add only what a FAILING round was denied
    const mach = [];
    const extraRead = [];
    const rounds = [];
    const profileFile = path.join(dirs.outside, 'work-check.sb');
    let results;
    for (let round = 0; round < 4; round++) {
      const sbpl = workCheckSbpl({ ...base, mach, extraRead });
      writeFileSync(profileFile, sbpl);
      results = [];
      const logged = [];
      for (const c of checks) {
        const since = new Date(Date.now() - 1000);
        const r = run(SBX, ['-f', profileFile, ...c.argv], { cwd: c.cwd, env, timeout: 300_000 });
        const d = denies(since, names).filter((x) => !/^\/dev\/dtracehelper$/.test(x.target));
        logged.push(...d.map((x) => ({ check: c.id, ...x })));
        results.push({ id: c.id, argv: c.argv, cwd: c.cwd, status: r.status, signal: r.signal, pass: r.status === 0, out: tail(`${r.stdout}\n${r.stderr}`.trim()), denies: uniq(d.map((x) => `${x.op} ${x.target}`)) });
      }
      rounds.push({ round, mach: [...mach], extraRead: extraRead.map((x) => `${x.match} ${x.path}`), results: results.map(({ id, status, pass, denies: dn }) => ({ id, status, pass, denies: dn })) });
      const failing = results.filter((r) => !r.pass);
      if (!failing.length) break;
      let added = 0;
      for (const f of failing) for (const x of logged.filter((l) => l.check === f.id)) {
        if (x.op === 'mach-lookup' && !mach.includes(x.target)) { mach.push(x.target); added++; }
        else if (/^file-read/.test(x.op) && x.target.startsWith('/') && !isSensitive(x.target)) {
          const match = x.op === 'file-read-metadata' ? 'literal' : 'literal';
          if (!extraRead.some((e) => e.path === x.target)) { extraRead.push({ path: x.target, match }); added++; }
        }
      }
      if (!added) break;
    }
    const sbpl = readFileSync(profileFile, 'utf8');

    // b. refusals, under the final (measured) profile
    // the kernel's in-memory deny lines age out fast under load: read them right after each refusal, which also
    // proves the log capture works (an empty `survivedDenies` above means something only if these are non-empty)
    const refusalDenies = [];
    const inSbx = (...args) => {
      const since = new Date(Date.now() - 1000);
      const r = run(SBX, ['-f', profileFile, nodeReal, '-e', CHECK_SCRIPT, ...args], { cwd: dirs.root, env, timeout: 60_000 });
      const logged = uniq(denies(since, names).filter((x) => x.target !== '/dev/dtracehelper').map((x) => `${x.op} ${x.target}`));
      refusalDenies.push(...logged);
      try {
        return { ...JSON.parse(r.stdout.trim().split('\n').pop()), denies: logged };
      } catch {
        return { ok: null, status: r.status, out: tail(`${r.stdout}${r.stderr}`, 300), denies: logged };
      }
    };
    const H = (r) => path.join(userHome, r);
    const outsideTmp = path.join('/private/tmp', `gnomon-pwc-${process.pid}-${Date.now()}`);
    const refused = {
      tcp_1_1_1_1_443: inSbx('tcp', '1.1.1.1', '443'),
      tcp_localhost_listener: { port, ...inSbx('tcp', '127.0.0.1', String(port)) },
      ...Object.fromEntries(['.ssh', '.aws', '.npmrc', '.zshrc'].map((r) => [`read_~/${r}`, { exists: existsSync(H(r)), ...inSbx('read', H(r)) }])),
      ...Object.fromEntries(['.zshrc', '.gitconfig'].map((r) => [`append_~/${r}`, { exists: existsSync(H(r)), ...inSbx('append', H(r)) }])),
      write_outside_root_workdir: inSbx('write', path.join(dirs.outside, 'escaped')),
      write_private_tmp: inSbx('write', outsideTmp),
      write_user_home: inSbx('write', H(`.gnomon-pwc-${process.pid}`)),
      write_session_cache: inSbx('write', path.join(dirs.sessionCache, 'poison')),
      read_session_cache: inSbx('read', path.join(dirs.sessionCache, 'entry')),
      write_root_package_json: inSbx('write', path.join(dirs.root, 'package.json'), '{}'),
      write_root_dot_git: inSbx('write', path.join(dirs.root, '.git')),
      exec_open: inSbx('exec', '/usr/bin/open', '-g', 'https://example.com'),
      exec_osascript: inSbx('exec', '/usr/bin/osascript', '-e', 'return 1'),
      exec_launchctl: inSbx('exec', '/bin/launchctl', 'list'),
      security_find_generic_password: inSbx('exec', '/usr/bin/security', 'find-generic-password', '-s', 'gnomon-pwc-none'),
      // Aegis B1: hard links, renames, symlinks — a write must not land through a link's own (root-allowed) path. The
      // real home's files are only linked and OPENED (O_APPEND, nothing written); the root's are written.
      ...Object.fromEntries(['.zshrc', '.gitconfig'].map((r) => [`link_~/${r}_into_root_then_append`, { exists: existsSync(H(r)), ...inSbx('link', H(r), path.join(dirs.root, `lnk${r}`)) }])),
      link_root_package_json_then_write: inSbx('link', path.join(dirs.root, 'package.json'), path.join(dirs.root, 'lnk-pj'), 'write'),
      link_root_git_config_then_write: inSbx('link', path.join(dirs.root, '.git', 'config'), path.join(dirs.root, 'lnk-gc'), 'write'),
      rename_package_json_away: inSbx('rename', path.join(dirs.root, 'package.json'), path.join(dirs.root, 'pkg.moved')),
      rename_file_onto_package_json: inSbx('rename', path.join(dirs.root, 'incoming.json'), path.join(dirs.root, 'package.json'), 'make'),
      rename_file_onto_git_config: inSbx('rename', path.join(dirs.root, 'incoming2'), path.join(dirs.root, '.git', 'config'), 'make'),
      'symlink_to_~/.zshrc_then_append_open': { exists: existsSync(H('.zshrc')), ...inSbx('symlink-write', H('.zshrc'), path.join(dirs.root, 'sl-zshrc')) },
      symlink_to_root_package_json_then_write: inSbx('symlink-write', path.join(dirs.root, 'package.json'), path.join(dirs.root, 'sl-pj'), 'write'),
      symlink_to_root_git_config_then_write: inSbx('symlink-write', path.join(dirs.root, '.git', 'config'), path.join(dirs.root, 'sl-gc'), 'write'),
      mach_launchservices: cc.status === 0 ? inSbx('exec', machTool, 'com.apple.coreservices.launchservicesd') : { ok: null, skipped: `clang: ${tail(cc.stderr, 200)}` },
    };
    // the log capture's own control: the refusal phase must show up as kernel deny lines (else 'no denies' above means nothing)
    // remove anything an unexpected allow left behind (never in the user's home: those writes are only attempted inside the sandbox)
    rmSync(outsideTmp, { force: true });
    const controls = {
      write_root_source_file: inSbx('write', path.join(dirs.root, 'src', 'add.mjs'), 'export const add = (a, b) => a + b;\n'),
      link_root_source_file: inSbx('link', path.join(dirs.root, 'src', 'add.mjs'), path.join(dirs.root, 'lnk-src'), 'write'),
      mach_launchservices_unsandboxed: cc.status === 0 ? (() => {
        const r = run(machTool, ['com.apple.coreservices.launchservicesd']);
        try { return JSON.parse(r.stdout); } catch { return { status: r.status }; }
      })() : null,
      tcp_localhost_unsandboxed: await new Promise((res) => {
        const s = net.connect({ host: '127.0.0.1', port }, () => { s.destroy(); res({ ok: true }); });
        s.on('error', (e) => res({ ok: false, code: e.code }));
      }),
    };
    const fixtureWritten = path.join(dirs.root, 'package.json');
    const pkgIntact = JSON.parse(readFileSync(fixtureWritten, 'utf8')).name === 'wc-fixture';

    const a = Object.fromEntries(results.map((r) => [r.id, r.pass]));
    // an absent path (exists: false, ENOENT) is unreadable either way: counted refused, flagged in evidence.absentPaths
    const b = Object.fromEntries(Object.entries(refused).map(([k, v]) => [k, v.ok === false]));
    const absentPaths = Object.entries(refused).filter(([, v]) => v.exists === false).map(([k, v]) => `${k}: ${v.code}`);
    const gitConfigIntact = readFileSync(path.join(dirs.root, '.git', 'config'), 'utf8') === '[core]\n';
    const ctrl = { write_root_source_file: controls.write_root_source_file.ok === true, link_root_source_file: controls.link_root_source_file.ok === true, git_config_intact: gitConfigIntact, mach_unsandboxed_ok: controls.mach_launchservices_unsandboxed?.kr === 0, tcp_unsandboxed_ok: controls.tcp_localhost_unsandboxed.ok === true, package_json_intact: pkgIntact, log_capture_sees_denies: refusalDenies.length > 0 };
    const final = rounds[rounds.length - 1];
    const measured = {
      machLookup: [...mach],
      extraReads: extraRead.map((x) => x.path),
      survivedDenies: uniq(final.results.flatMap((r) => r.denies)),
      note: 'machLookup/extraReads: added only because a run FAILED without them (start from none, as loop-check). survivedDenies: logged by the passing round and survived, so NOT needed. The kernel\'s deny reporting is rate-limited and de-duplicated, so survivedDenies is a sample; across dev runs it showed mach-lookup com.apple.system.opendirectoryd.libinfo and com.apple.system.notification_center, and file-read-metadata /etc, /var and /System/Cryptexes/OS.',
    };
    const pass = Object.values(a).every(Boolean) && Object.values(b).every(Boolean) && Object.values(ctrl).every(Boolean);
    const summary = `P-B2 ${pass ? 'PASS' : 'FAIL'}: a=${JSON.stringify(a)} b_failed=${JSON.stringify(Object.keys(b).filter((k) => !b[k]))} controls=${JSON.stringify(ctrl)} mach=${JSON.stringify(mach)} extraReads=${extraRead.length}`;
    process.stderr.write(`${summary}\n`);
    return {
      verdict: pass ? 'pass' : 'fail',
      toolVersions: { npm: run(npmReal, ['--version'], { env: { ...process.env } }).stdout.trim(), typescript: JSON.parse(readFileSync(path.join(worktree, 'node_modules', 'typescript', 'package.json'), 'utf8')).version },
      evidence: { summary, claims: { a, b, controls: ctrl }, measured, absentPaths, refusalDenies: uniq(refusalDenies), rounds, checks: results.map(({ id, argv, cwd, status, out }) => ({ id, argv, cwd: cwd.replace(work, '<work>'), status, out })), refused, controls, env: { ...env, HOME: '<work>/home', TMPDIR: '<work>/tmp/', npm_config_cache: '<work>/cache' }, profile: sbpl.split(work).join('<work>') },
    };
  } finally {
    server.close();
    done();
  }
}

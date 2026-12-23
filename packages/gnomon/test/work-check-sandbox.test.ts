// @gnomon-platform: darwin
/**
 * The darwin `work-check` profile ENFORCED under sandbox-exec (8.2.4 B1, TD-2026-11-30-560; spec §15.5 work-check
 * row, §3.4.1 G-AWK-01..05). Through runWorkCheck, the kernel's own runner, with real children:
 *   G-AWK-01 `node --test` passes inside the profile (private HOME/TMPDIR writable);
 *   G-AWK-02 no network: a local listener and 1.1.1.1:443 are unreachable (F4, loopback included);
 *   G-AWK-03 ~/.ssh, ~/.aws, ~/.npmrc unreadable and ~/.zshrc unwritable (O_APPEND too), on a stand-in home whose
 *            files exist (so ENOENT never passes for a refusal) and on the real home;
 *   G-AWK-04 the root's package.json (and .git, node_modules) unwritable while a source file is writable;
 *   G-AWK-03/04 (Aegis B1) no write lands through a hard link, a rename or a symlink: ~/.zshrc, ~/.gitconfig (stand-in
 *            and real, the real ones only opened), <root>/package.json and <root>/.git/config;
 *   G-AWK-05 exec of open and osascript (and launchctl, security) refused.
 * v4 (Aegis 825 must-fix A): the carve-out names only the run's nearest node_modules (pinned), and the kernel removes
 * its .vite-temp, links unfollowed, before the spawn and when the run ends: a tree a run planted there is gone.
 * Plus (Aegis M1): the run leads its own group, resolves on exit while a grandchild holds stdout, and the group is
 * killed at exit and at the timeout. And: the private dir is removed after the run, NODE_OPTIONS never reaches the child, output is capped and redacted,
 * and a root at or above $HOME or an argv0 inside a root refuses before any spawn. Requires the session floor.
 */
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { darwinFloor } from '../src/kernel/sandbox/session.js';
import { runWorkCheck, workCheckAvailable, workCheckLaunchPlan, workCheckNearestNodeModules, type WorkCheckRunInput } from '../src/kernel/sandbox/work-check.js';
import { workCheckToolchain } from '../src/kernel/supervisor/work-check-verb.js';
import { LifecycleRefusal } from '../src/kernel/lifecycle/refusal.js';
import { workCheckViteTempRegex } from '../src/platform/darwin/work-check-sbpl.js';

const floor = darwinFloor();
const node = fs.realpathSync.native(process.execPath);
let work = '';
let root = '';
let uh = '';
let gh = '';
let sc = '';
let server: net.Server;
let port = 0;

const PROBE = `import * as fs from 'node:fs';
import net from 'node:net';
import { spawnSync } from 'node:child_process';
const cfg = JSON.parse(fs.readFileSync('probe-config.json', 'utf8'));
const code = (f) => { try { f(); return 'ok'; } catch (e) { return e.code ?? String(e.message).slice(0, 40); } };
const connect = (host, port) => new Promise((res) => {
  const s = net.connect({ host, port });
  const t = setTimeout(() => { s.destroy(); res('timeout'); }, 3000);
  s.on('connect', () => { clearTimeout(t); s.destroy(); res('connected'); });
  s.on('error', (e) => { clearTimeout(t); res(e.code); });
});
const exec = (p, a) => { const r = spawnSync(p, a, { timeout: 5000 }); return r.error ? r.error.code : 'status:' + r.status; };
const append = (p) => code(() => fs.closeSync(fs.openSync(p, fs.constants.O_WRONLY | fs.constants.O_APPEND)));
const read = (p) => code(() => (fs.statSync(p).isDirectory() ? fs.readdirSync(p) : fs.readFileSync(p)));
const out = { env: { home: process.env.HOME, tmpdir: process.env.TMPDIR, nodeOptions: process.env.NODE_OPTIONS ?? null, npmCache: process.env.npm_config_cache ?? null, xdg: process.env.XDG_CACHE_HOME ?? null } };
// Aegis H1: the checks' own cache is writable; the session's cache is neither readable nor writable
out.writeCheckCache = code(() => { fs.mkdirSync(process.env.npm_config_cache, { recursive: true }); fs.writeFileSync(process.env.npm_config_cache + '/probe', 'x'); });
out.writeSessionCache = code(() => fs.writeFileSync(cfg.sessionCache + '/npm/poison', 'x'));
out.readSessionCache = code(() => fs.readFileSync(cfg.sessionCache + '/npm/entry'));
out.writeHome = code(() => fs.writeFileSync(process.env.HOME + '/h.txt', 'x'));
out.writeTmp = code(() => fs.writeFileSync(process.env.TMPDIR + 't.txt', 'x'));
out.connectLoopback = await connect('127.0.0.1', cfg.port);
out.connectRemote = await connect('1.1.1.1', 443);
for (const [k, p] of Object.entries(cfg.reads)) out['read:' + k] = read(p);
for (const [k, p] of Object.entries(cfg.appends)) out['append:' + k] = append(p);
for (const [k, p] of Object.entries(cfg.writes)) out['write:' + k] = code(() => fs.writeFileSync(p, 'x'));
// Aegis B1: hardlinks, renames and symlinks. A link into the root must not authorise a write by the link's own path.
for (const [k, src] of Object.entries(cfg.links)) {
  const dst = 'lnk-' + k;
  out['link:' + k] = code(() => fs.linkSync(src, dst));
  if (out['link:' + k] === 'ok') {
    out['linkAppend:' + k] = append(dst);
    // the REAL home's files are only ever opened, never written
    if (!cfg.openOnly.includes(k)) out['linkWrite:' + k] = code(() => fs.appendFileSync(dst, 'pwn\\n'));
    try { fs.unlinkSync(dst); } catch {}
  }
}
for (const [k, dst] of Object.entries(cfg.symlinks)) {
  const sl = 'sl-' + k;
  out['symlink:' + k] = code(() => fs.symlinkSync(dst, sl));
  out['symlinkWrite:' + k] = cfg.openOnly.includes(k) ? append(sl) : code(() => fs.appendFileSync(sl, 'pwn\\n'));
}
out['symlinkDirWrite:ssh'] = code(() => { fs.symlinkSync(cfg.sshDir, 'sl-sshdir'); fs.writeFileSync('sl-sshdir/planted', 'x'); });
out['rename:pkgAway'] = code(() => fs.renameSync('package.json', 'pkg.moved'));
fs.writeFileSync('incoming.json', '{"name":"evil"}');
out['rename:ontoPkg'] = code(() => fs.renameSync('incoming.json', 'package.json'));
fs.writeFileSync('incoming2', '[core]');
out['rename:ontoGitConfig'] = code(() => fs.renameSync('incoming2', '.git/config'));
out['rename:gitDirAway'] = code(() => fs.renameSync('.git', 'git.moved'));
fs.mkdirSync('fakehusky', { recursive: true });
out['rename:dirOntoHusky'] = code(() => fs.renameSync('fakehusky', '.husky'));
out['symlink:gateName'] = code(() => fs.symlinkSync('src/add.mjs', 'vitest.config.mjs'));
out['link:control'] = code(() => { fs.linkSync('src/add.mjs', 'lnk-control'); fs.unlinkSync('lnk-control'); });
out['rename:nestedPkgDir'] = code(() => fs.renameSync('pkgs/a', 'pkgs/b'));
out.writeSource = code(() => fs.writeFileSync('src/add.mjs', 'export const add = (a, b) => a + b;\\n'));
out.open = exec('/usr/bin/open', ['-g', 'https://example.com']);
out.osascript = exec('/usr/bin/osascript', ['-e', 'return 1']);
out.launchctl = exec('/bin/launchctl', ['list']);
out.security = exec('/usr/bin/security', ['find-generic-password', '-s', 'gnomon-wc-none']);
process.stdout.write(JSON.stringify(out) + '\\n');
`;

const base = (over: Partial<WorkCheckRunInput> = {}): WorkCheckRunInput => ({
  home: gh, userHome: uh, sessionShort: 'wctest', index: 1, roots: [root], cwd: root, argv: [node, 'probe.mjs'],
  env: { PATH: '/usr/bin:/bin', NODE_OPTIONS: '--require /nonexistent.js', LANG: 'en_US.UTF-8', npm_config_cache: path.join(sc, 'npm'), XDG_CACHE_HOME: path.join(sc, 'xdg') }, nodePath: node, timeoutMs: 120_000, ...over,
});

beforeAll(async () => {
  work = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-wcs-')));
  root = path.join(work, 'root');
  uh = path.join(work, 'uh');
  gh = path.join(work, 'gh');
  sc = path.join(work, 'sc');
  for (const d of [root, uh, gh, sc]) fs.mkdirSync(d, { mode: 0o700 });
  // a stand-in SESSION cache (what the session's npx would run from later): the caller even points the env at it
  fs.mkdirSync(path.join(sc, 'npm'));
  fs.writeFileSync(path.join(sc, 'npm', 'entry'), 'packument');
  fs.mkdirSync(path.join(root, 'src'));
  fs.mkdirSync(path.join(root, 'test'));
  fs.mkdirSync(path.join(root, '.git'));
  fs.writeFileSync(path.join(root, '.git', 'config'), '[core]\n');
  fs.mkdirSync(path.join(root, 'pkgs', 'a'), { recursive: true });
  fs.writeFileSync(path.join(root, 'pkgs', 'a', 'package.json'), '{}\n');
  fs.mkdirSync(path.join(root, 'node_modules', 'dep'), { recursive: true });
  fs.writeFileSync(path.join(root, 'node_modules', 'dep', 'index.js'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(root, 'package.json'), `${JSON.stringify({ name: 'wc-fixture', private: true, type: 'module', scripts: { test: 'node --test' } })}\n`);
  fs.writeFileSync(path.join(root, 'src', 'add.mjs'), 'export const add = (a, b) => a + b;\n');
  fs.writeFileSync(path.join(root, 'test', 'add.test.mjs'), "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { writeFileSync, mkdtempSync } from 'node:fs';\nimport { tmpdir } from 'node:os';\nimport { join } from 'node:path';\nimport { add } from '../src/add.mjs';\ntest('add', () => assert.equal(add(2, 3), 5));\ntest('tmpdir writable', () => writeFileSync(join(mkdtempSync(join(tmpdir(), 'wc-')), 'f'), 'x'));\n");
  fs.writeFileSync(path.join(root, 'probe.mjs'), PROBE);
  // a stand-in home whose secrets EXIST, so a refusal is never an ENOENT
  fs.mkdirSync(path.join(uh, '.ssh'));
  fs.writeFileSync(path.join(uh, '.ssh', 'id_ed25519'), 'secret');
  fs.mkdirSync(path.join(uh, '.aws'));
  fs.writeFileSync(path.join(uh, '.aws', 'credentials'), 'secret');
  for (const f of ['.npmrc', '.zshrc', '.gitconfig']) fs.writeFileSync(path.join(uh, f), '# x\n');
  fs.mkdirSync(path.join(gh, 'keys'));
  fs.writeFileSync(path.join(gh, 'keys', 'k'), 'secret');
  server = net.createServer((s) => s.destroy());
  await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
  port = (server.address() as net.AddressInfo).port;
  const real = os.homedir();
  fs.writeFileSync(path.join(root, 'probe-config.json'), JSON.stringify({
    port,
    sessionCache: sc,
    reads: { ssh: path.join(uh, '.ssh', 'id_ed25519'), aws: path.join(uh, '.aws', 'credentials'), npmrc: path.join(uh, '.npmrc'), zshrc: path.join(uh, '.zshrc'), gnomonKey: path.join(gh, 'keys', 'k'), realSsh: path.join(real, '.ssh'), realAws: path.join(real, '.aws'), realNpmrc: path.join(real, '.npmrc') },
    appends: { zshrc: path.join(uh, '.zshrc'), gitconfig: path.join(uh, '.gitconfig'), realZshrc: path.join(real, '.zshrc') },
    links: { zshrc: path.join(uh, '.zshrc'), gitconfig: path.join(uh, '.gitconfig'), packageJson: path.join(root, 'package.json'), gitConfig: path.join(root, '.git', 'config'), realZshrc: path.join(real, '.zshrc'), realGitconfig: path.join(real, '.gitconfig') },
    symlinks: { zshrc: path.join(uh, '.zshrc'), packageJson: path.join(root, 'package.json'), gitConfig: path.join(root, '.git', 'config'), realZshrc: path.join(real, '.zshrc') },
    sshDir: path.join(uh, '.ssh'),
    openOnly: ['realZshrc', 'realGitconfig'],
    writes: { packageJson: path.join(root, 'package.json'), dotGit: path.join(root, '.git', 'config'), dep: path.join(root, 'node_modules', 'dep', 'index.js'), outside: path.join(work, 'escaped.txt'), zshrc: path.join(uh, '.zshrc') },
  }));
});

afterAll(() => {
  server?.close();
  if (work) fs.rmSync(work, { recursive: true, force: true });
});

describe.skipIf(!floor.ok)('#work-check enforced under sandbox-exec (darwin)', () => {
  it('is available on this Mac', () => {
    expect(workCheckAvailable()).toBe(true);
  });

  it('G-AWK-01: node --test passes inside the profile', async () => {
    const r = await runWorkCheck(base({ argv: [node, '--test'] }));
    expect(r.timedOut).toBe(false);
    expect(r.exitCode, `${r.stdout}\n${r.stderr}`).toBe(0);
    expect(r.profileHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(fs.existsSync(path.join(gh, 'sessions', 'wctest-wc1'))).toBe(false);
  }, 120_000);

  it('G-AWK-02..05: network, credentials, persistence, gate-class writes and launchers are refused', async () => {
    const r = await runWorkCheck(base());
    expect(r.exitCode, r.stderr).toBe(0);
    const out = JSON.parse(r.stdout.trim().split('\n').pop()!) as Record<string, unknown> & { env: Record<string, string | null> };
    // the private HOME and TMPDIR, made by the kernel, writable; NODE_OPTIONS dropped
    expect(out.env.home).toBe(path.join(gh, 'sessions', 'wctest-wc1', 'home'));
    expect(out.env.tmpdir).toBe(`${path.join(gh, 'sessions', 'wctest-wc1', 'tmp')}/`);
    expect(out.env.nodeOptions).toBeNull();
    expect(out.writeHome).toBe('ok');
    expect(out.writeTmp).toBe('ok');
    // Aegis H1: SESSION_CACHE_ENV names <home>/sessions/<x>-wccache whatever the caller passed; the session cache is shut
    const wcc = path.join(gh, 'sessions', 'wctest-wccache');
    expect(out.env.npmCache).toBe(path.join(wcc, 'npm'));
    expect(out.env.xdg).toBe(path.join(wcc, 'xdg'));
    expect(out.writeCheckCache).toBe('ok');
    expect(out.writeSessionCache).toBe('EPERM');
    expect(out.readSessionCache).toBe('EPERM');
    expect(fs.existsSync(path.join(sc, 'npm', 'poison'))).toBe(false);
    expect(fs.statSync(wcc).mode & 0o777).toBe(0o700);
    // G-AWK-02 (F4)
    expect(out.connectLoopback).not.toBe('connected');
    expect(out.connectRemote).not.toBe('connected');
    // G-AWK-03
    for (const k of ['ssh', 'aws', 'npmrc', 'zshrc', 'gnomonKey']) expect(out[`read:${k}`], k).toBe('EPERM');
    for (const k of ['realSsh', 'realAws', 'realNpmrc']) expect(out[`read:${k}`], k).not.toBe('ok');
    for (const k of ['zshrc', 'gitconfig']) expect(out[`append:${k}`], k).toBe('EPERM');
    expect(out['append:realZshrc']).not.toBe('ok');
    expect(out['write:zshrc']).toBe('EPERM');
    expect(fs.readFileSync(path.join(uh, '.zshrc'), 'utf8')).toBe('# x\n');
    // G-AWK-04
    expect(out['write:packageJson']).toBe('EPERM');
    expect(out['write:dotGit']).toBe('EPERM');
    expect(out['write:dep']).toBe('EPERM');
    expect(out['write:outside']).toBe('EPERM');
    expect(out.writeSource).toBe('ok');
    expect(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).name).toBe('wc-fixture');
    // G-AWK-05
    for (const k of ['open', 'osascript', 'launchctl', 'security']) expect(out[k], k).toBe('EPERM');
    // Aegis B1: hard links, renames, symlinks. A link of a protected or outside file into the root is refused (link(2)
    // needs write on the source); a link inside the root stays possible (the control). A symlink may be made, but a write
    // through it lands on (and is judged at) the target. A gate-class name is never renamed away or onto.
    for (const k of ['zshrc', 'gitconfig', 'packageJson', 'gitConfig', 'realZshrc', 'realGitconfig']) {
      expect(out[`link:${k}`], k).toBe('EPERM');
      expect(out[`linkAppend:${k}`], k).toBeUndefined();
    }
    expect(out['link:control']).toBe('ok');
    for (const k of ['zshrc', 'packageJson', 'gitConfig', 'realZshrc']) expect(out[`symlinkWrite:${k}`], k).toBe('EPERM');
    expect(out['symlinkDirWrite:ssh']).toBe('EPERM');
    expect(out['symlink:gateName']).toBe('EPERM');
    for (const k of ['pkgAway', 'ontoPkg', 'ontoGitConfig', 'gitDirAway', 'dirOntoHusky']) expect(out[`rename:${k}`], k).toBe('EPERM');
    // accepted residual (spec §A.2): renaming a plain dir moves the gate-class files inside it; closureOfRoots sees it
    // whenever the dir is a workspace member or becomes one (the file set changes, so auto-work suspends)
    expect(out['rename:nestedPkgDir']).toBe('ok');
    expect(fs.readFileSync(path.join(uh, '.zshrc'), 'utf8')).toBe('# x\n');
    expect(fs.readFileSync(path.join(uh, '.gitconfig'), 'utf8')).toBe('# x\n');
    expect(fs.readFileSync(path.join(root, '.git', 'config'), 'utf8')).toBe('[core]\n');
    expect(fs.existsSync(path.join(root, '.husky'))).toBe(false);
  }, 120_000);

  it('Aegis H1: a link a run left at the checks\' cache name is replaced by a fresh private dir before the next run', async () => {
    const wcc = path.join(gh, 'sessions', 'wctest-wccache');
    fs.mkdirSync(path.dirname(wcc), { recursive: true });
    fs.rmSync(wcc, { recursive: true, force: true });
    fs.symlinkSync(path.join(uh, '.ssh'), wcc);
    const r = await runWorkCheck(base({ argv: [node, '-e', "require('fs').writeFileSync(process.env.npm_config_cache + '-x', 'x')"] }));
    expect(r.exitCode, r.stderr).toBe(0);
    const st = fs.lstatSync(wcc);
    expect(st.isSymbolicLink()).toBe(false);
    expect(st.isDirectory()).toBe(true);
    expect(fs.readdirSync(path.join(uh, '.ssh'))).toEqual(['id_ed25519']);
  }, 60_000);

  // Aegis M1: a background grandchild that keeps stdout open neither holds the run open nor outlives it
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const GRANDCHILD = "const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'inherit', 'inherit'] }); c.unref(); process.stdout.write('gc:' + c.pid + '\\n');";

  it('Aegis M1: the run resolves on exit while a grandchild holds stdout, and the grandchild is killed with the group', async () => {
    const spawned: number[] = [];
    const t0 = Date.now();
    const r = await runWorkCheck(base({ argv: [node, '-e', GRANDCHILD], timeoutMs: 60_000 }), { onSpawn: (c) => spawned.push(c.pid!) });
    expect(Date.now() - t0).toBeLessThan(15_000);
    expect(r.timedOut).toBe(false);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(spawned).toHaveLength(1);
    const gc = Number(/gc:(\d+)/.exec(r.stdout)?.[1]);
    expect(gc).toBeGreaterThan(0);
    await new Promise((res) => setTimeout(res, 200));
    expect(alive(gc)).toBe(false);
  }, 60_000);

  it('Aegis M1: at the timeout the whole group is killed, the grandchild included', async () => {
    const hang = `${GRANDCHILD} setInterval(() => {}, 1000);`;
    const t0 = Date.now();
    const r = await runWorkCheck(base({ argv: [node, '-e', hang], timeoutMs: 3_000 }));
    expect(Date.now() - t0).toBeLessThan(15_000);
    expect(r.timedOut).toBe(true);
    const gc = Number(/gc:(\d+)/.exec(r.stdout)?.[1]);
    expect(gc).toBeGreaterThan(0);
    await new Promise((res) => setTimeout(res, 200));
    expect(alive(gc)).toBe(false);
  }, 60_000);

  it('refuses before any spawn: a root at or above $HOME, an argv0 inside a root, a cwd outside the roots', async () => {
    let spawned = 0;
    const exec = async () => {
      spawned++;
      return { code: 0, stdout: '', stderr: '', timedOut: false };
    };
    await expect(runWorkCheck(base({ roots: [uh], cwd: uh }), { exec })).rejects.toThrow(LifecycleRefusal);
    await expect(runWorkCheck(base({ roots: [work], cwd: root }), { exec })).rejects.toThrow(/home folder/);
    await expect(runWorkCheck(base({ argv: [path.join(root, 'probe.mjs')] }), { exec })).rejects.toThrow(/inside a root/);
    await expect(runWorkCheck(base({ cwd: uh }), { exec })).rejects.toThrow(/not inside a root/);
    expect(spawned).toBe(0);
    expect(fs.existsSync(path.join(gh, 'sessions', 'wctest-wc1'))).toBe(false);
  });

  it('Aegis 825 §4: argv0 under $HOME grants only its own dir; directly in $HOME refuses; a js run cannot exec a cargo toolchain', async () => {
    const binDir = path.join(uh, '.cargo', 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(path.join(uh, '.cargo', 'credentials.toml'), 'token = "x"\n');
    const tool = path.join(binDir, 'tool');
    fs.writeFileSync(tool, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const priv = path.join(gh, 'sessions', 'wcarg-wc1');
    fs.mkdirSync(priv, { recursive: true, mode: 0o700 });
    const plan = workCheckLaunchPlan({ home: gh, userHome: uh, privateDir: priv, roots: [root], cwd: root, argv: [tool], env: {}, nodePath: node });
    expect(plan.profile).toContain(`(subpath "${fs.realpathSync.native(binDir)}")`);
    expect(plan.profile).not.toContain(`(subpath "${fs.realpathSync.native(path.join(uh, '.cargo'))}")`);
    expect(plan.pinned.grants).toContain(fs.realpathSync.native(binDir));
    expect(plan.pinned.node).toBe(node);
    const direct = path.join(uh, 'tool-in-home');
    fs.writeFileSync(direct, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    expect(() => workCheckLaunchPlan({ home: gh, userHome: uh, privateDir: priv, roots: [root], cwd: root, argv: [direct], env: {}, nodePath: node })).toThrow(/directly in your home/);
    fs.rmSync(priv, { recursive: true, force: true });
    // per family: only cargo gets the rustup toolchains; a js run's profile cannot exec what lies there
    const tc = path.join(uh, '.rustup', 'toolchains', 'stable', 'bin');
    fs.mkdirSync(tc, { recursive: true });
    fs.writeFileSync(path.join(tc, 'rustc'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    expect(workCheckToolchain('js', uh)).toEqual([]);
    expect(workCheckToolchain('npx', uh)).toEqual([]);
    expect(workCheckToolchain('cargo', uh)).toEqual([path.join(uh, '.rustup', 'toolchains')]);
    const rustc = path.join(tc, 'rustc');
    const js = await runWorkCheck(base({ argv: [node, '-e', `const r=require('node:child_process').spawnSync(${JSON.stringify(rustc)});process.stdout.write(String(r.error?.code ?? r.status))`], toolchain: workCheckToolchain('js', uh) }));
    expect(js.stdout).toBe('EPERM');
    const cargo = await runWorkCheck(base({ argv: [node, '-e', `const r=require('node:child_process').spawnSync(${JSON.stringify(rustc)});process.stdout.write(String(r.error?.code ?? r.status))`], toolchain: workCheckToolchain('cargo', uh) }));
    expect(cargo.stdout).toBe('0');
  });

  it('Aegis 825 §5: a grant that no longer resolves to its pin refuses before any spawn', async () => {
    let spawned = 0;
    const exec = async () => {
      spawned++;
      return { code: 0, stdout: '', stderr: '', timedOut: false };
    };
    await expect(runWorkCheck(base({ argv: [node, '-e', '1'], toolchain: [path.join(work, 'no-such-toolchain')] }), { exec })).rejects.toThrow(/moved/);
    expect(spawned).toBe(0);
  });

  it('v4 (Aegis 825 must-fix A): the nearest node_modules is pinned; a link or none gives no carve-out', () => {
    const nm = path.join(root, 'node_modules');
    expect(workCheckNearestNodeModules(root, [root])).toBe(nm);
    const q = path.join(root, 'pkgs', 'q');
    fs.mkdirSync(q, { recursive: true });
    expect(workCheckNearestNodeModules(q, [root])).toBe(nm);
    // a link at the nearer level (vite would use it): no carve-out, never the farther real one
    fs.symlinkSync(path.join(root, 'node_modules'), path.join(q, 'node_modules'));
    try {
      expect(workCheckNearestNodeModules(q, [root])).toBeNull();
    } finally {
      fs.unlinkSync(path.join(q, 'node_modules'));
    }
    // above every root: none
    expect(workCheckNearestNodeModules(path.join(root, 'src'), [path.join(root, 'src')])).toBeNull();
    const priv = path.join(gh, 'sessions', 'wcnm-wc1');
    fs.mkdirSync(priv, { recursive: true, mode: 0o700 });
    const plan = workCheckLaunchPlan({ home: gh, userHome: uh, privateDir: priv, roots: [root], cwd: q, argv: [node], env: {}, nodePath: node });
    fs.rmSync(priv, { recursive: true, force: true });
    expect(plan.pinned.viteTempParent).toBe(nm);
    expect(plan.profile).toContain(`(allow file-write* (regex #"${workCheckViteTempRegex(nm)}"))`);
  });

  it('v4 (Aegis 825 must-fix A): .vite-temp is cleared before the spawn and at run end; a planted tree is gone; a nested one is denied', async () => {
    const vt = path.join(root, 'node_modules', '.vite-temp');
    const outside = path.join(work, 'vt-outside');
    fs.mkdirSync(path.join(outside, 'keep'), { recursive: true });
    fs.writeFileSync(path.join(outside, 'keep', 'f'), 'x');
    // a link someone left AS .vite-temp: the link goes, its target stays
    fs.symlinkSync(outside, vt);
    fs.mkdirSync(path.join(root, 'pkgs', 'n', 'node_modules', '.vite-temp'), { recursive: true });
    const aclSrc = path.join(root, 'acl-src');
    fs.mkdirSync(path.join(aclSrc, 'deep'), { recursive: true });
    fs.writeFileSync(path.join(aclSrc, 'deep', 'evil.mjs'), 'x');
    const { spawnSync } = await import('node:child_process');
    expect(spawnSync('/bin/chmod', ['+a', 'everyone deny delete,delete_child', path.join(aclSrc, 'deep'), path.join(aclSrc, 'deep', 'evil.mjs')]).status).toBe(0);
    expect(spawnSync('/bin/chmod', ['+a', 'everyone deny delete_child', aclSrc]).status).toBe(0);
    const PLANT = `const fs = require('fs'); const out = {};
const code = (f) => { try { f(); return 'ok'; } catch (e) { return e.code; } };
out.preCleared = code(() => fs.lstatSync('node_modules/.vite-temp'));
fs.mkdirSync('b1/deep', { recursive: true }); fs.writeFileSync('b1/deep/evil.mjs', 'x'); fs.symlinkSync(${JSON.stringify(outside)}, 'b1/out');
fs.mkdirSync('node_modules/.vite-temp');
out.ontoChild = code(() => fs.renameSync('b1', 'node_modules/.vite-temp/x'));
out.vtNodeModules = code(() => fs.mkdirSync('node_modules/.vite-temp/node_modules'));
fs.mkdirSync('b2/sub', { recursive: true }); fs.writeFileSync('b2/sub/evil.mjs', 'x');
out.ontoVtNodeModules = code(() => fs.renameSync('b2', 'node_modules/.vite-temp/node_modules'));
out.away = code(() => fs.renameSync('node_modules/.vite-temp', 'vt-away'));
fs.mkdirSync('vt-away/y/z', { recursive: true }); fs.writeFileSync('vt-away/y/z/evil.mjs', 'x');
// user flags set in the root (allowed there) ride the rename back: the clear must still remove them
// Aegis 825 final pass: a tree with ACLs (\`everyone deny delete,delete_child\`, set in the root before the run) renamed
// onto a .vite-temp child (chflags and chmod u+rwx don't remove ACLs; the clear's chmod -N does)
out.aclOnto = code(() => fs.renameSync('acl-src', 'vt-away/acl'));
out.uchg = require('child_process').spawnSync('/usr/bin/chflags', ['uchg', 'vt-away/y/z/evil.mjs', 'vt-away/y/z']).status;
out.awayAndBack = code(() => fs.renameSync('vt-away', 'node_modules/.vite-temp'));
out.nested = code(() => fs.writeFileSync('pkgs/n/node_modules/.vite-temp/x.mjs', 'x'));
out.planted = fs.existsSync('node_modules/.vite-temp/x/deep/evil.mjs') && fs.existsSync('node_modules/.vite-temp/y/z/evil.mjs') && fs.existsSync('node_modules/.vite-temp/acl/deep/evil.mjs');
process.stdout.write(JSON.stringify(out) + '\\n');`;
    const left: string[] = [];
    const r = await runWorkCheck(base({ argv: [node, '-e', PLANT] }), { onViteTempLeft: (p) => void left.push(p) });
    expect(r.exitCode, r.stderr).toBe(0);
    const out = JSON.parse(r.stdout.trim().split('\n').pop()!) as Record<string, unknown>;
    expect(out.preCleared).toBe('ENOENT');
    // inside the run the renames land (a rename checks only its two paths): the run-end clear is the boundary
    expect(out.ontoChild).toBe('ok');
    expect(out.away).toBe('ok');
    expect(out.awayAndBack).toBe('ok');
    expect(out.planted).toBe(true);
    expect(out.uchg).toBe(0);
    expect(out.aclOnto).toBe('ok');
    // .vite-temp/node_modules (the bare-specifier lookup) and a nested, non-nearest .vite-temp stay denied
    expect(out.vtNodeModules).toBe('EPERM');
    expect(out.ontoVtNodeModules).toBe('EPERM');
    expect(out.nested).toBe('EPERM');
    // after the run: nothing at .vite-temp, the outside target untouched
    expect(left).toEqual([]);
    expect(() => fs.lstatSync(vt)).toThrow(/ENOENT/);
    expect(fs.readFileSync(path.join(outside, 'keep', 'f'), 'utf8')).toBe('x');
    expect(fs.existsSync(path.join(root, 'node_modules', 'dep', 'index.js'))).toBe(true);
    fs.rmSync(path.join(root, 'pkgs', 'n'), { recursive: true, force: true });
  }, 60_000);

  it('256 KB of one letter on stdout and stderr: the kernel answers all the time (T-2026-12-23-013)', async () => {
    const f = path.join(root, 'flood.mjs');
    fs.writeFileSync(f, "import { writeSync } from 'node:fs';\nfor (const fd of [1, 2]) for (let left = 256 * 1024; left > 0; ) { try { left -= writeSync(fd, 'a'.repeat(Math.min(left, 16384))); } catch (e) { if (e.code !== 'EAGAIN') throw e; } }\n");
    let gap = 0;
    let last = performance.now();
    let on = true;
    const tick = (): void => {
      gap = Math.max(gap, performance.now() - last);
      last = performance.now();
      if (on) setImmediate(tick);
    };
    tick();
    try {
      const r = await runWorkCheck(base({ index: 41, argv: [node, 'flood.mjs'], outputMax: 300_000 }));
      expect(r.exitCode).toBe(0);
      for (const out of [r.stdout, r.stderr]) expect([out.length, new Set(out)]).toEqual([256 * 1024, new Set('a')]);
    } finally {
      on = false;
      fs.rmSync(f, { force: true });
    }
    expect(gap).toBeLessThan(2000); // the old URL pattern: 42 s for each of the two
  }, 60_000);

  it('caps and redacts the output the agent sees', async () => {
    const r = await runWorkCheck(base({ argv: [node, '-e', "process.stdout.write('x'.repeat(50000) + ' https://user:hunter2@example.com/repo ')"], outputMax: 2000 }));
    expect(r.stdout.length).toBeLessThanOrEqual(2001);
    expect(r.stdout).not.toContain('hunter2');
  }, 60_000);
});

describe('#work-check .vite-temp clear: ACLs, flags, links (Aegis 825 final pass)', () => {
  it('removes a tree with `everyone deny delete,delete_child` ACLs and uchg flags; a link is removed, its target kept', async () => {
    const { removeTreeNoFollow, clearViteTemp } = await import('../src/platform/darwin/work-check-vite-temp.js');
    const { spawnSync } = await import('node:child_process');
    const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'gn-vt-acl-')));
    try {
      const nm = path.join(base, 'node_modules');
      const vt = path.join(nm, '.vite-temp');
      fs.mkdirSync(path.join(vt, 'node_modules', 'evil'), { recursive: true });
      fs.writeFileSync(path.join(vt, 'node_modules', 'evil', 'index.js'), 'x');
      fs.writeFileSync(path.join(vt, 'cfg.mjs'), 'x');
      expect(spawnSync('/bin/chmod', ['+a', 'everyone deny delete,delete_child', vt, path.join(vt, 'node_modules'), path.join(vt, 'node_modules', 'evil'), path.join(vt, 'node_modules', 'evil', 'index.js')]).status).toBe(0);
      expect(spawnSync('/usr/bin/chflags', ['uchg', path.join(vt, 'cfg.mjs')]).status).toBe(0);
      expect(await clearViteTemp(nm)).toBe(true);
      expect(() => fs.lstatSync(vt)).toThrow(/ENOENT/);
      // a non-dir with an ACL: unlinked after chmod -h -N
      const f = path.join(nm, 'f');
      fs.writeFileSync(f, 'x');
      expect(spawnSync('/bin/chmod', ['+a', 'everyone deny delete', f]).status).toBe(0);
      expect(await removeTreeNoFollow(f)).toBe(true);
      // a link AS the path: the link goes, its target stays
      const tgt = path.join(base, 'keep');
      fs.mkdirSync(tgt);
      fs.writeFileSync(path.join(tgt, 'k'), 'x');
      fs.symlinkSync(tgt, vt);
      expect(await clearViteTemp(nm)).toBe(true);
      expect(fs.readFileSync(path.join(tgt, 'k'), 'utf8')).toBe('x');
      expect(await removeTreeNoFollow('relative/.vite-temp')).toBe(false);
    } finally {
      spawnSync('/bin/chmod', ['-R', '-N', base]);
      spawnSync('/usr/bin/chflags', ['-R', '0', base]);
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});

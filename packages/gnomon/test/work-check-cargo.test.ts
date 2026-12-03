// @gnomon-platform: darwin
/**
 * 8.2.5 brief B2, the cargo family under the darwin `work-check` profile (Aegis 825 §2 cargo, §3 linker; spec §15.5,
 * G-AWK-25..27). Stand-in cargo and rustup homes only (never the real ~/.cargo): the shadow CARGO_HOME in the checks'
 * cache, its links re-made and re-checked before every run; the homes refused in a root or at/above $HOME; the cargo
 * env set by the plan for cargo and dropped for every other family; the rustup proxy link pinned. Requires the floor.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { darwinFloor } from '../src/kernel/sandbox/session.js';
import { classifyAutoWork } from '../src/kernel/supervisor/auto-work.js';
import { cargoShadowIntact, makeCargoShadow, makeWorkCheckCache, runWorkCheck, workCheckLaunchPlan, WORK_CHECK_CARGO_SHADOW, WORK_CHECK_CARGO_TARGET, WORK_CHECK_OPENSSL_CNF, type WorkCheckLaunchInput, type WorkCheckRunInput } from '../src/kernel/sandbox/work-check.js';

const floor = darwinFloor();
const node = fs.realpathSync.native(process.execPath);
let work = '';
let root = '';
let uh = '';
let gh = '';
let ch = '';
let rh = '';
let cache = '';

const plan = (over: Partial<WorkCheckLaunchInput> = {}) => {
  const priv = path.join(gh, 'sessions', 'wccargo-wc1');
  fs.rmSync(priv, { recursive: true, force: true });
  fs.mkdirSync(priv, { recursive: true, mode: 0o700 });
  return workCheckLaunchPlan({ home: gh, userHome: uh, privateDir: priv, checkCache: cache, roots: [root], cwd: root, argv: [node, '-e', '1'], env: { CARGO_HOME: '/elsewhere', DEVELOPER_DIR: '/elsewhere' }, nodePath: node, ...over });
};
const run = (over: Partial<WorkCheckRunInput> = {}): WorkCheckRunInput => ({
  home: gh, userHome: uh, sessionShort: 'wccargo', index: 1, roots: [root], cwd: root, argv: [node, '-e', '1'], env: { PATH: '/usr/bin:/bin' }, nodePath: node, timeoutMs: 60_000, ...over,
});

beforeAll(() => {
  work = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-wccargo-')));
  root = path.join(work, 'root');
  uh = path.join(work, 'uh');
  gh = path.join(work, 'gh');
  ch = path.join(work, 'cargo-home');
  rh = path.join(work, 'rustup-home');
  for (const d of [root, uh, gh, ch, rh]) fs.mkdirSync(d, { mode: 0o700 });
  for (const d of ['registry', 'git', 'bin']) fs.mkdirSync(path.join(ch, d));
  fs.mkdirSync(path.join(rh, 'toolchains'));
  fs.writeFileSync(path.join(root, 'Cargo.toml'), '[package]\nname = "x"\n');
  cache = makeWorkCheckCache(gh, 'wccargo');
  makeCargoShadow(cache, ch);
});
afterAll(() => fs.rmSync(work, { recursive: true, force: true }));

describe.skipIf(!floor.ok)('#work-check cargo: the shadow CARGO_HOME, the homes, the env (Aegis 825 §2)', () => {
  it('the shadow is a private dir whose registry and git link to the real dirs; anything else there is re-made', () => {
    const shadow = path.join(cache, WORK_CHECK_CARGO_SHADOW);
    expect(fs.readlinkSync(path.join(shadow, 'registry'))).toBe(fs.realpathSync.native(path.join(ch, 'registry')));
    expect(fs.readlinkSync(path.join(shadow, 'git'))).toBe(fs.realpathSync.native(path.join(ch, 'git')));
    expect(cargoShadowIntact(shadow, ch)).toBe(true);
    // a run retargets a link and replaces the other with a real dir: not intact, and the next make repairs both
    fs.rmSync(path.join(shadow, 'registry'));
    fs.symlinkSync(uh, path.join(shadow, 'registry'));
    fs.rmSync(path.join(shadow, 'git'));
    fs.mkdirSync(path.join(shadow, 'git'));
    expect(cargoShadowIntact(shadow, ch)).toBe(false);
    makeCargoShadow(cache, ch);
    expect(cargoShadowIntact(shadow, ch)).toBe(true);
    // a real home without git/: no link at that name
    const ch2 = path.join(work, 'cargo-home-2');
    fs.mkdirSync(path.join(ch2, 'registry'), { recursive: true });
    makeCargoShadow(cache, ch2);
    expect(fs.existsSync(path.join(shadow, 'git'))).toBe(false);
    expect(cargoShadowIntact(shadow, ch2)).toBe(true);
    makeCargoShadow(cache, ch);
  });

  it('the plan sets the cargo env from its pins for cargo and drops it for every other family', () => {
    const p = plan({ cargo: { cargoHome: ch, rustupHome: rh } });
    const cacheReal = fs.realpathSync.native(cache);
    expect(p.env.CARGO_HOME).toBe(path.join(cacheReal, WORK_CHECK_CARGO_SHADOW));
    expect(p.env.CARGO_TARGET_DIR).toBe(path.join(cacheReal, WORK_CHECK_CARGO_TARGET));
    expect(p.env.RUSTUP_HOME).toBe(fs.realpathSync.native(rh));
    expect(p.env.RUSTUP_AUTO_INSTALL).toBe('0');
    expect(p.env.CARGO_NET_OFFLINE).toBe('true');
    expect(p.pinned.cargo?.cargoHome).toBe(fs.realpathSync.native(ch));
    // measured grants (B2, Aegis sign-off pending): exec of the checks' cargo target dir, the openssl.cnf literal; cargo only
    const exec = p.profile.split('\n').find((l) => l.startsWith('(allow process-exec* '))!;
    expect(exec).toContain(`(subpath "${path.join(cacheReal, WORK_CHECK_CARGO_TARGET)}")`);
    expect(p.profile).toContain(`(literal "${WORK_CHECK_OPENSSL_CNF}")`);
    const js = plan();
    expect(js.env.CARGO_HOME).toBeUndefined();
    expect(js.env.DEVELOPER_DIR).toBeUndefined();
    expect(js.pinned.cargo).toBeUndefined();
    expect(js.profile).not.toContain(WORK_CHECK_CARGO_TARGET);
    expect(js.profile).not.toContain(WORK_CHECK_OPENSSL_CNF);
  });

  it('a cargo home inside a root, equal to $HOME or containing it, or a broken shadow, refuses', () => {
    fs.mkdirSync(path.join(root, 'inner-cargo'), { recursive: true });
    expect(() => plan({ cargo: { cargoHome: path.join(root, 'inner-cargo'), rustupHome: rh } })).toThrow(/inside a root/);
    expect(() => plan({ cargo: { cargoHome: ch, rustupHome: uh } })).toThrow(/home folder or contains it/);
    expect(() => plan({ cargo: { cargoHome: work, rustupHome: rh } })).toThrow(/home folder or contains it/);
    const shadow = path.join(cache, WORK_CHECK_CARGO_SHADOW);
    fs.rmSync(path.join(shadow, 'registry'));
    fs.symlinkSync(uh, path.join(shadow, 'registry'));
    expect(() => plan({ cargo: { cargoHome: ch, rustupHome: rh } })).toThrow(/shadow/);
    makeCargoShadow(cache, ch);
  });

  it('the rustup proxy link: execed by its path, pinned to resolve to argv[0]; a link elsewhere refuses', () => {
    const bin = path.join(ch, 'bin');
    fs.copyFileSync(path.join('/bin', 'echo'), path.join(bin, 'rustup'));
    fs.symlinkSync('rustup', path.join(bin, 'cargo'));
    const rustup = fs.realpathSync.native(path.join(bin, 'rustup'));
    const p = plan({ argv: [rustup, 'x'], execVia: path.join(bin, 'cargo'), cargo: { cargoHome: ch, rustupHome: rh } });
    expect(p.args[2]).toBe(path.join(bin, 'cargo'));
    expect(p.pinned.execVia).toBe(path.join(bin, 'cargo'));
    fs.symlinkSync(path.join('/bin', 'echo'), path.join(bin, 'other'));
    fs.symlinkSync('other', path.join(work, 'cargo'));
    expect(() => plan({ argv: [rustup, 'x'], execVia: path.join(work, 'cargo'), cargo: { cargoHome: ch, rustupHome: rh } })).toThrow(/does not resolve/);
  });

  it('Aegis 825 addendum: execVia refuses without a cargo plan, and when its dir is in the Gnomon home, the private dir or the cache', () => {
    const bin = path.join(ch, 'bin');
    const rustup = fs.realpathSync.native(path.join(bin, 'rustup'));
    expect(() => plan({ argv: [rustup, 'x'], execVia: path.join(bin, 'cargo') })).toThrow(/cargo check only/);
    const planted = (dir: string): string => {
      fs.mkdirSync(dir, { recursive: true });
      fs.rmSync(path.join(dir, 'cargo'), { force: true });
      fs.symlinkSync(rustup, path.join(dir, 'cargo'));
      return path.join(dir, 'cargo');
    };
    for (const dir of [path.join(gh, 'planted'), path.join(cache, 'planted'), path.join(gh, 'sessions', 'wccargo-wc1')]) {
      const via = planted(dir);
      expect(() => workCheckLaunchPlan({ home: gh, userHome: uh, privateDir: path.join(gh, 'sessions', 'wccargo-wc1'), checkCache: cache, roots: [root], cwd: root, argv: [rustup, 'x'], env: {}, nodePath: node, execVia: via, cargo: { cargoHome: ch, rustupHome: rh } }), dir).toThrow(/lies inside/);
    }
    fs.rmSync(path.join(gh, 'planted'), { recursive: true, force: true });
    fs.rmSync(path.join(cache, 'planted'), { recursive: true, force: true });
  });

  it('runWorkCheck re-makes a tampered shadow before the run (the links are re-checked every run)', async () => {
    const shadow = path.join(cache, WORK_CHECK_CARGO_SHADOW);
    fs.rmSync(path.join(shadow, 'git'));
    fs.symlinkSync(uh, path.join(shadow, 'git'));
    let spawned = 0;
    await runWorkCheck(run({ cargo: { cargoHome: ch, rustupHome: rh } }), { exec: async () => (spawned++, { code: 0, stdout: '', stderr: '', timedOut: false }) });
    expect(spawned).toBe(1);
    expect(cargoShadowIntact(shadow, ch)).toBe(true);
  });

  it('Aegis 825 §2 enforced: registry and git read-only (also through the shadow), the cargo secrets unreadable, settings.toml a literal', async () => {
    for (const [d, f] of [['registry', 'index.txt'], ['git', 'db.txt']] as const) fs.writeFileSync(path.join(ch, d, f), 'x');
    for (const n of ['credentials', 'credentials.toml', 'config.toml']) fs.writeFileSync(path.join(ch, n), 'stand-in');
    fs.writeFileSync(path.join(rh, 'settings.toml'), 'version = "12"\n');
    fs.writeFileSync(path.join(rh, 'other.toml'), 'x');
    const shadow = path.join(fs.realpathSync.native(cache), WORK_CHECK_CARGO_SHADOW);
    const ops = {
      readRegistry: ['read', path.join(ch, 'registry', 'index.txt')],
      readViaShadow: ['read', path.join(shadow, 'registry', 'index.txt')],
      readGit: ['read', path.join(shadow, 'git', 'db.txt')],
      writeRegistry: ['write', path.join(ch, 'registry', 'planted')],
      writeViaShadow: ['write', path.join(shadow, 'registry', 'planted')],
      readCredentials: ['read', path.join(ch, 'credentials')],
      readCredentialsToml: ['read', path.join(ch, 'credentials.toml')],
      readConfigToml: ['read', path.join(ch, 'config.toml')],
      writeShadowConfig: ['write', path.join(shadow, 'config.toml')],
      writeShadowCredentials: ['write', path.join(shadow, 'credentials.toml')],
      writeShadowLock: ['write', path.join(shadow, '.package-cache')],
      readSettings: ['read', path.join(rh, 'settings.toml')],
      readRustupOther: ['read', path.join(rh, 'other.toml')],
      writeTarget: ['write', path.join(root, 'target', 'x')],
      writeSource: ['write', path.join(root, 'lib.rs')],
    };
    fs.mkdirSync(path.join(root, 'target'), { recursive: true });
    const script = `const fs=require('node:fs');const o={};for(const[k,[op,p]]of Object.entries(${JSON.stringify(ops)})){try{op==='read'?fs.readFileSync(p):fs.writeFileSync(p,'x');o[k]='ok'}catch(e){o[k]=e.code}};process.stdout.write(JSON.stringify(o)+'\\n')`;
    const r = await runWorkCheck(run({ argv: [node, '-e', script], cargo: { cargoHome: ch, rustupHome: rh } }));
    const o = JSON.parse(r.stdout.trim()) as Record<string, string>;
    expect(o).toEqual({
      readRegistry: 'ok', readViaShadow: 'ok', readGit: 'ok', writeRegistry: 'EPERM', writeViaShadow: 'EPERM',
      readCredentials: 'EPERM', readCredentialsToml: 'EPERM', readConfigToml: 'EPERM', writeShadowConfig: 'EPERM', writeShadowCredentials: 'EPERM', writeShadowLock: 'ok',
      readSettings: 'ok', readRustupOther: 'EPERM', writeTarget: 'EPERM', writeSource: 'ok',
    });
  }, 60_000);

  it('Aegis 825 §2, every family: a root holding a Cargo.toml (at any depth) cannot write target/; one without can', async () => {
    const js = path.join(work, 'js-root');
    const nested = path.join(work, 'nested-root');
    for (const d of [path.join(js, 'target'), path.join(nested, 'crates', 'a', 'target')]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(nested, 'crates', 'a', 'Cargo.toml'), '[package]\nname = "a"\n');
    const w = (p: string) => `try{require('node:fs').writeFileSync(${JSON.stringify(p)},'x');process.stdout.write('ok')}catch(e){process.stdout.write(e.code)}`;
    expect((await runWorkCheck(run({ roots: [js], cwd: js, argv: [node, '-e', w(path.join(js, 'target', 'x'))] }))).stdout).toBe('ok');
    expect((await runWorkCheck(run({ roots: [nested], cwd: nested, argv: [node, '-e', w(path.join(nested, 'crates', 'a', 'target', 'x'))] }))).stdout).toBe('EPERM');
    expect((await runWorkCheck(run({ argv: [node, '-e', w(path.join(root, 'target', 'y'))] }))).stdout).toBe('EPERM');
  }, 60_000);

  it('Aegis 825 §3: the developer dir is pinned into DEVELOPER_DIR and the exec grants only when it passes; a fake one gets nothing', () => {
    const p = plan({ cargo: { cargoHome: ch, rustupHome: rh, linker: { xcodeSelect: () => '/Library/Developer/CommandLineTools', uidOf: () => 0, realpath: (x) => x } } });
    expect(p.env.DEVELOPER_DIR).toBe('/Library/Developer/CommandLineTools');
    expect(p.pinned.grants).toContain('/Library/Developer/CommandLineTools');
    expect(p.profile).toContain('(literal "/private/var/db/xcode_select_link")');
    // Aegis 825 addendum (b): with the CLT present they are pinned whatever xcode-select names; without, a forged dir gets nothing
    const noClt = (x: string) => (x === '/Library/Developer/CommandLineTools' ? null : x);
    expect(plan({ cargo: { cargoHome: ch, rustupHome: rh, linker: { xcodeSelect: () => uh, uidOf: () => 0, realpath: (x) => x } } }).env.DEVELOPER_DIR).toBe('/Library/Developer/CommandLineTools');
    const bad = plan({ cargo: { cargoHome: ch, rustupHome: rh, linker: { xcodeSelect: () => uh, uidOf: () => 0, realpath: noClt } } });
    expect(bad.env.DEVELOPER_DIR).toBeUndefined();
    expect(bad.profile).not.toContain('xcode_select_link');
    expect(plan().profile).not.toContain('xcode_select_link');
    // an Xcode-only Mac: the offer gate refuses cargo before a plan is made, and (Aegis 825 final pass, defense in
    // depth) the plan itself refuses an unoffered selection: no plan, no grant
    expect(() => plan({ cargo: { cargoHome: ch, rustupHome: rh, linker: { xcodeSelect: () => '/Applications/Xcode.app/Contents/Developer', uidOf: () => 0, realpath: noClt } } })).toThrow(/Xcode app's developer dir: install the Command Line Tools/);
  });

  it('Aegis 825 addendum (b): the darwin cargo offer gate: Xcode only → unavailable, "install the Command Line Tools"; CLT → offered', () => {
    const bin = path.join(work, 'gate-bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, 'cargo'), '#!/bin/sh\n', { mode: 0o755 });
    const XCODE = '/Applications/Xcode.app/Contents/Developer';
    const ctx = (linker: { xcodeSelect: () => string; uidOf: () => number; realpath: (x: string) => string | null }) => ({ roots: [root], pathDirs: [bin], home: path.join(work, 'gh-h'), tmpdir: path.join(work, 'gh-t'), cacheDir: path.join(work, 'gh-c'), userHome: uh, cargoHome: fs.realpathSync.native(ch), rustupHome: fs.realpathSync.native(rh), platform: 'darwin' as const, linker });
    const v = classifyAutoWork({ command: 'test', family: 'cargo' }, ctx({ xcodeSelect: () => XCODE, uidOf: () => 0, realpath: (x) => (x === '/Library/Developer/CommandLineTools' ? null : x) }));
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.why).toBe('unavailable');
      expect(v.detail).toContain('install the Command Line Tools');
    }
    expect(classifyAutoWork({ command: 'test', family: 'cargo' }, ctx({ xcodeSelect: () => XCODE, uidOf: () => 0, realpath: (x) => x })).ok).toBe(true);
  });

  it('Aegis 825 addendum: the pre-spawn re-check re-runs the CLT-first selection; a changed choice refuses', async () => {
    const clt = true;
    const linker = { xcodeSelect: () => '/Applications/Xcode.app/Contents/Developer', uidOf: () => 0, realpath: (x: string) => (x === '/Library/Developer/CommandLineTools' && !clt ? null : x) };
    let spawned = 0;
    const exec = async () => (spawned++, { code: 0, stdout: '', stderr: '', timedOut: false });
    await runWorkCheck(run({ cargo: { cargoHome: ch, rustupHome: rh, linker } }), { exec });
    expect(spawned).toBe(1);
    // the CLT vanish between the plan and the spawn: the plan (two lookups) pinned them, the re-check selects none
    let calls = 0;
    const flaky = { ...linker, realpath: (x: string) => (x === '/Library/Developer/CommandLineTools' ? (calls++ < 2 ? x : null) : x) };
    await expect(runWorkCheck(run({ cargo: { cargoHome: ch, rustupHome: rh, linker: flaky } }), { exec })).rejects.toThrow(/moved between the plan and the spawn/);
    expect(spawned).toBe(1);
  });

  it('a program inside the cargo home but outside its bin refuses; the bin is the only cargo-home exec grant', () => {
    fs.mkdirSync(path.join(ch, 'tools'), { recursive: true });
    fs.copyFileSync(path.join('/bin', 'echo'), path.join(ch, 'tools', 'x'));
    expect(() => plan({ argv: [path.join(ch, 'tools', 'x')], cargo: { cargoHome: ch, rustupHome: rh } })).toThrow(/not in its bin/);
    const p = plan({ argv: [path.join(ch, 'bin', 'rustup')], cargo: { cargoHome: ch, rustupHome: rh } });
    expect(p.pinned.grants).toContain(fs.realpathSync.native(path.join(ch, 'bin')));
    expect(p.pinned.grants).not.toContain(fs.realpathSync.native(ch));
  });
});

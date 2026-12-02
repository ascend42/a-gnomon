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
import { cargoShadowIntact, makeCargoShadow, makeWorkCheckCache, runWorkCheck, workCheckLaunchPlan, WORK_CHECK_CARGO_SHADOW, WORK_CHECK_CARGO_TARGET, type WorkCheckLaunchInput, type WorkCheckRunInput } from '../src/kernel/sandbox/work-check.js';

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
    const js = plan();
    expect(js.env.CARGO_HOME).toBeUndefined();
    expect(js.env.DEVELOPER_DIR).toBeUndefined();
    expect(js.pinned.cargo).toBeUndefined();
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
    expect(() => plan({ argv: [rustup, 'x'], execVia: path.join(work, 'cargo') })).toThrow(/does not resolve/);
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
});

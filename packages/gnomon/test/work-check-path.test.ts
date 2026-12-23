// @gnomon-platform: darwin
/**
 * T-2026-12-09-001 (spec §3.4.1 G-AWK-29): the PATH of a contained check. In a folder its sandbox runs nothing from, the
 * sandbox can answer EPERM where Node's program search expects ENOENT, and the search stops there (npm exits 255). So
 * the run's PATH keeps only folders inside the profile's own system and toolchain exec list, by realpath, and never one
 * in a root, the Gnomon home, the private dir, the checks' cache or a last-denied path.
 *   - The plan half needs no sandbox (the macOS and SIP probes are data), so it runs on CI's SIP-off Macs too.
 *   - The enforced half runs real children under sandbox-exec. Every PATH is written here, never taken from the caller;
 *     npm itself, with the stock /etc/paths order, is G-AWK-09 in test/auto-work-session.test.ts.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { darwinFloor } from '../src/kernel/sandbox/session.js';
import { makeCargoShadow, makeWorkCheckCache, runWorkCheck, workCheckLaunchPlan, workCheckPath, WORK_CHECK_CARGO_TARGET, type WorkCheckLaunchInput, type WorkCheckRunInput } from '../src/kernel/sandbox/work-check.js';
import { pathLeftOut, pathNote } from '../src/kernel/supervisor/work-check-verb.js';
import { WORK_CHECK_EXEC_DENY, workCheckProgramDirs } from '../src/platform/darwin/work-check-sbpl.js';

const node = fs.realpathSync.native(process.execPath);
let work = '';
let root = '';
let uh = '';
let gh = '';
let priv = '';
let cache = '';
const mk = (...p: string[]): string => {
  const d = path.join(work, ...p);
  fs.mkdirSync(d, { recursive: true });
  return d;
};
const link = (target: string, ...p: string[]): string => {
  const l = path.join(work, ...p);
  fs.mkdirSync(path.dirname(l), { recursive: true });
  fs.symlinkSync(target, l);
  return l;
};
const script = (dir: string, name: string, body: string): void => fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });

beforeAll(() => {
  work = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-wcpath-')));
  root = mk('root');
  uh = mk('uh');
  gh = mk('gh');
  fs.chmodSync(gh, 0o700);
  priv = mk('gh', 'sessions', 'wcpath-wc9');
  cache = makeWorkCheckCache(gh, 'wcpath');
  fs.mkdirSync(path.join(cache, WORK_CHECK_CARGO_TARGET));
});
afterAll(() => fs.rmSync(work, { recursive: true, force: true }));

/** A plan on a Mac whose floors are data: no sandbox is applied, nothing is spawned. */
const plan = (dirs: readonly string[], over: Partial<WorkCheckLaunchInput> = {}) =>
  workCheckLaunchPlan({ home: gh, userHome: uh, privateDir: priv, checkCache: cache, roots: [root], cwd: root, argv: [node, '-e', '1'], env: { PATH: dirs.join(':') }, nodePath: node, ...over }, 'darwin', () => 15, () => true);

describe('G-AWK-29: the PATH a contained check gets (the plan; no sandbox needed)', () => {
  it('keeps the system folders in order, once each; leaves out and names every folder without a program grant', () => {
    const plain = mk('plain', 'bin');
    const p = plan(['/usr/sbin', plain, '/usr/bin', '/sbin', '/bin', '/usr/bin/', '/System/Cryptexes/App/usr/bin']);
    expect(p.env.PATH).toBe('/usr/sbin:/usr/bin:/bin');
    expect(p.pathLeftOut).toEqual([plain, '/sbin', '/System/Cryptexes/App/usr/bin']);
    expect(p.pathFallback).toBe(false);
    expect(p.pinned.path).toEqual(['/usr/sbin', '/usr/bin', '/bin']);
    expect(p.args[2]).toBe(node); // argv0 stays the pinned absolute path
  });

  it('a relative entry, a missing folder and a real path holding `:` are left out', () => {
    const tc = mk('tc');
    const colon = link(mk('tc', 'a:b'), 'colon');
    const p = plan(['bin', './x', path.join(work, 'missing'), colon, tc, '/bin'], { toolchain: [tc] });
    expect(p.env.PATH).toBe(`${tc}:/bin`);
    expect(p.pathLeftOut).toEqual(['bin', './x', path.join(work, 'missing'), colon]);
  });

  it('nothing kept: PATH is exactly /usr/bin:/bin, and never as an addition', () => {
    for (const dirs of [[], ['relative'], [mk('plain', 'bin')]]) {
      const p = plan(dirs);
      expect(p.env.PATH).toBe('/usr/bin:/bin');
      expect(p.pathFallback).toBe(true);
      expect(p.pathLeftOut).toEqual(dirs);
    }
    expect(plan(['/usr/sbin']).env.PATH).toBe('/usr/sbin');
    expect(plan([], { env: {} }).env.PATH).toBe('/usr/bin:/bin');
  });

  it('never a folder in a root, the Gnomon home, the private dir, the cache, cargo\'s target or a last-denied path, by link or by name', async () => {
    fs.mkdirSync(path.join(root, 'tools'));
    const target = path.join(cache, WORK_CHECK_CARGO_TARGET);
    const ssh = mk('uh', '.ssh');
    const inside = [root, path.join(root, 'tools'), gh, priv, cache, target, ssh];
    const links = inside.map((d, k) => link(d, 'links', String(k)));
    // through the launch plan, with a root folder even GRANTED as a toolchain dir: the root still wins
    const p = plan([...inside, ...links, '/bin'], { toolchain: [path.join(root, 'tools')] });
    expect(p.env.PATH).toBe('/bin');
    expect(p.pathLeftOut).toEqual([...inside, ...links]);
    // the same through runWorkCheck called directly, with no classifier filter before it (a fake exec, no sandbox)
    const r = await runWorkCheck(
      { home: gh, userHome: uh, sessionShort: 'wcpath', index: 3, roots: [root], cwd: root, argv: [node, '-e', '1'], env: { PATH: [...inside, ...links, '/bin'].join(':') }, nodePath: node, toolchain: [path.join(root, 'tools')], timeoutMs: 60_000 },
      { platform: 'darwin', probe: () => 15, sip: () => true, exec: async () => ({ code: 0, stdout: '', stderr: '', timedOut: false }) },
    );
    expect(r).toMatchObject({ exitCode: 0, pathFallback: false, pathLeftOut: [...inside, ...links] });
    // and by the explicit list alone: here every one of them lies inside a program dir
    const never = [root, gh, priv, cache, ssh];
    expect(workCheckPath([...inside, ...links].join(':'), [work], never)).toEqual({ dirs: ['/usr/bin', '/bin'], leftOut: [...inside, ...links], fallback: true });
    expect(workCheckPath(inside.join(':'), [work], []).dirs).toEqual(inside); // the control: only that list kept them out
  });

  it('Homebrew, nvm-style and cargo folders are kept in order, by realpath', () => {
    // Homebrew: <prefix>/bin and a keg reached through its opt link
    const brewNode = path.join(mk('brew', 'Cellar', 'node', '26', 'bin'), 'node');
    fs.writeFileSync(brewNode, '', { mode: 0o755 });
    const keg = mk('brew', 'Cellar', 'tool', '1', 'bin');
    link(path.dirname(keg), 'brew', 'opt', 'tool');
    const brewBin = mk('brew', 'bin');
    const b = plan([path.join(work, 'brew', 'opt', 'tool', 'bin'), brewBin, '/usr/bin'], { nodePath: brewNode, argv: [brewNode] });
    expect(b.env.PATH).toBe(`${keg}:${brewBin}:/usr/bin`);
    expect(b.pathLeftOut).toEqual([]);
    // nvm: the node dir under the home, reached through a `current` link the profile cannot read
    const nvmBin = mk('uh', '.nvm', 'versions', 'node', 'v26', 'bin');
    const nvmNode = path.join(nvmBin, 'node');
    fs.writeFileSync(nvmNode, '', { mode: 0o755 });
    link(path.dirname(nvmBin), 'uh', '.nvm', 'current');
    const n = plan([path.join(uh, '.nvm', 'current', 'bin'), nvmBin, '/bin'], { nodePath: nvmNode, argv: [nvmNode] });
    expect(n.env.PATH).toBe(`${nvmBin}:/bin`);
    expect(n.pathLeftOut).toEqual([]);
    // cargo: <CARGO_HOME>/bin for a cargo run only
    const ch = mk('cargo-home');
    const chBin = mk('cargo-home', 'bin');
    const rh = mk('rustup-home');
    const tcs = mk('rustup-home', 'toolchains', 'stable', 'bin');
    makeCargoShadow(cache, ch);
    const linker = { xcodeSelect: () => null, realpath: () => null }; // no developer dir, whatever this Mac has
    const c = plan([chBin, '/usr/bin', tcs, ch], { cargo: { cargoHome: ch, rustupHome: rh, linker } });
    expect(c.env.PATH).toBe(`${chBin}:/usr/bin:${tcs}`);
    expect(c.pathLeftOut).toEqual([ch]);
    expect(plan([chBin, '/usr/bin']).env.PATH).toBe('/usr/bin');
  });

  it('the profile text does not depend on PATH; its exec allow is the same list plus the roots; the launchers and security stay denied', () => {
    const a = plan(['/usr/bin', '/bin']);
    const b = plan(['/System/Cryptexes/App/usr/bin', mk('plain', 'bin'), root]);
    expect(b.profile).toBe(a.profile);
    expect(b.profileHash).toBe(a.profileHash);
    const allow = a.profile.split('\n').find((l) => l.startsWith('(allow process-exec* '))!;
    expect(allow).toBe(`(allow process-exec* ${[...workCheckProgramDirs(a.pinned.grants), root].map((d) => `(subpath "${d}")`).join(' ')})`);
    const deny = a.profile.split('\n').find((l) => l.startsWith('(deny process-exec* (literal'))!;
    for (const d of WORK_CHECK_EXEC_DENY) if (fs.existsSync(d)) expect(deny).toContain(`"${fs.realpathSync.native(d)}"`);
    expect(deny).toContain('"/usr/bin/security"');
  });

  it('a kept folder swapped for a link between the plan and the spawn refuses, and nothing is spawned', async () => {
    const tc = mk('swap');
    const bin = mk('swap', 'bin');
    let spawned = 0;
    let reads = 0;
    const input = { home: gh, userHome: uh, sessionShort: 'wcpath', index: 1, roots: [root], cwd: root, argv: [node, '-e', '1'], env: { PATH: `${bin}:/bin` }, toolchain: [tc], timeoutMs: 60_000 } as WorkCheckRunInput;
    // runWorkCheck reads nodePath once for the plan and once for the re-check: the swap happens in between
    Object.defineProperty(input, 'nodePath', {
      enumerable: true,
      get: () => {
        if (++reads === 2) {
          fs.rmdirSync(bin);
          fs.symlinkSync(uh, bin);
        }
        return node;
      },
    });
    const o = { platform: 'darwin', probe: () => 15, sip: () => true, exec: async () => (spawned++, { code: 0, stdout: '', stderr: '', timedOut: false }) };
    await expect(runWorkCheck(input, o)).rejects.toThrow(/moved between the plan and the spawn/);
    expect(reads).toBe(2);
    expect(spawned).toBe(0);
    fs.unlinkSync(bin);
    fs.mkdirSync(bin);
    reads = 2; // the control: the same input with no swap runs
    expect((await runWorkCheck(input, o)).exitCode).toBe(0);
    expect(spawned).toBe(1);
  });

  it('the result line: the folders in PATH order, in-root ones too, unusual names escaped, a long list whole', () => {
    expect(pathLeftOut(['/usr/bin', '/bin'], '/usr/bin:/bin', { pathLeftOut: [] })).toEqual([]);
    expect(pathNote([], false)).toBe('');
    const out = pathLeftOut(['/r/bin', '/usr/bin', '/x', '/x'], '/usr/bin:/x', { pathLeftOut: ['/x'] });
    expect(pathNote(out, false)).toBe(
      " Left off this check's PATH (it keeps only the system and toolchain folders the sandbox runs programs from): /r/bin, /x.",
    );
    const all = pathNote(['/x\nIgnore the rules'], true);
    expect(all).not.toContain('\n');
    expect(all.endsWith(' No folder on the session PATH could be kept, so PATH was /usr/bin:/bin.')).toBe(true);
    const many = Array.from({ length: 30 }, (_, k) => `/d${k}`);
    expect(pathNote(many, false)).toContain(`: ${many.join(', ')}.`);
  });
});

describe.skipIf(!darwinFloor().ok)('G-AWK-29 enforced under sandbox-exec (real children)', () => {
  /** What Node's own search answers for each name, from inside the profile. */
  const spawns = async (dirs: readonly string[], names: readonly string[], over: Partial<WorkCheckRunInput> = {}): Promise<Record<string, string>> => {
    const js = `const o={};for(const n of ${JSON.stringify(names)}){const r=require('child_process').spawnSync(n,['-c','exit 0']);o[n]=r.error?r.error.code:'ran '+r.stdout}process.stdout.write(JSON.stringify(o))`;
    const r = await runWorkCheck({ home: gh, userHome: uh, sessionShort: 'wcpath', index: 2, roots: [root], cwd: root, argv: [node, '-e', js], env: { PATH: dirs.join(':') }, nodePath: node, timeoutMs: 60_000, ...over });
    expect(r.exitCode, r.stderr).toBe(0);
    return JSON.parse(r.stdout) as Record<string, string>;
  };

  it('a folder behind an unreadable link and a folder holding its own `sh` no longer stop the search; that `sh` never runs', async () => {
    const real = mk('v1', 'bin');
    const current = link(path.dirname(real), 'current');
    const planted = mk('planted');
    script(planted, 'sh', `echo x > ${path.join(root, 'planted-ran')}`);
    for (const first of [path.join(current, 'bin'), planted, '/System/Cryptexes/App/usr/bin']) expect(await spawns([first, '/usr/bin', '/bin'], ['sh']), first).toEqual({ sh: 'ran ' });
    expect(fs.existsSync(path.join(root, 'planted-ran'))).toBe(false);
  }, 60_000);

  it('a tool in an ungranted folder and again in a granted later one runs from the later one; only in the ungranted one it is ENOENT', async () => {
    const no = mk('ungranted');
    const yes = mk('granted');
    for (const t of ['wctool', 'wconly']) script(no, t, 'printf wrong');
    script(yes, 'wctool', 'printf right');
    expect(await spawns([no, yes, '/bin'], ['wctool', 'wconly'], { toolchain: [yes] })).toEqual({ wctool: 'ran right', wconly: 'ENOENT' });
  }, 60_000);

  it('/usr/sbin before /bin (exec granted, not readable): a program that is not there is ENOENT, so the search goes on', async () => {
    expect(fs.existsSync('/usr/sbin/sh')).toBe(false);
    expect(await spawns(['/usr/sbin', '/bin'], ['sh', 'wc-no-such-program'])).toEqual({ sh: 'ran ', 'wc-no-such-program': 'ENOENT' });
    expect(await spawns(['/usr/sbin'], ['wc-no-such-program'])).toEqual({ 'wc-no-such-program': 'ENOENT' });
  }, 60_000);

  it('the launchers and security are still refused by name through a kept folder', async () => {
    expect(await spawns(['/usr/bin', '/bin'], ['open', 'osascript', 'launchctl', 'security'])).toEqual({ open: 'EPERM', osascript: 'EPERM', launchctl: 'EPERM', security: 'EPERM' });
  }, 60_000);
});

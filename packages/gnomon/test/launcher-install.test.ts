// @gnomon-platform: darwin, linux
/**
 * #gnomon-app-installer (T-2026-10-21-031, TD-2026-10-21-758; 8.0 M4) and #gnomon-launcher (D5, gnomon split): the
 * launcher installs the signed Gnomon.app from the platform package's zip and launches the INSTALLED app, never the
 * user's Node. Signing is out of reach here, so the app check uses the test-only ALLOW_UNSIGNED_FOR_TESTS verifier on a
 * fake app zip (ditto, macOS); everything else (pinned zip hash, layout and version checks, staging beside the target,
 * atomic swap, lock, recovery) runs for real. The codesign half is proven on a signed release only
 * (gate-gnomon-publish.mjs). Also here: the launcher's static invariant (launcher/invariant.mjs launcherProblems, the
 * same check the publish gate runs) with its falsifiers, and the in-repo parity tests that close cut plan v2 section
 * 4.1 items 4, 8 and 9 (WRAPPER_REQUIREMENT, LAYOUT, appInstallDir, LAYOUT.kernelPackage). Nothing outside a-gnomon is
 * read.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync, appendFileSync, copyFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error -- plain .js launcher module, no declarations
import * as inst from '../launcher/gnomon-app.js';
import { launcherProblems } from '../launcher/invariant.mjs';
import { appInstallDir as kernelAppInstallDir } from '../src/kernel/lifecycle/app-bundle.js';

const LAUNCHER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'launcher');
const PKG = path.dirname(LAUNCHER);
const REPO = path.resolve(PKG, '..', '..');
const darwin = process.platform === 'darwin';
const ARCH = 'arm64'; // the one shipped arch in 8.0 (TD-2026-10-22-310)
const UNSIGNED = inst.ALLOW_UNSIGNED_FOR_TESTS.verifyApp as (app: string) => void;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tmp(): string {
  const d = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gnomon-launcher-inst-')));
  dirs.push(d);
  return d;
}
const sha = (f: string): string => createHash('sha256').update(readFileSync(f)).digest('hex');

/** A release-layout fake Gnomon.app of `version`, zipped with ditto --keepParent (as release-darwin does). */
function fakeAppZip(version: string, { kernelVersion = version }: { kernelVersion?: string } = {}): { zip: string; sha256: string } {
  const d = tmp();
  const c = path.join(d, 'Gnomon.app', 'Contents');
  const write = (rel: string, body: string, mode = 0o644): void => {
    mkdirSync(path.dirname(path.join(c, rel)), { recursive: true });
    writeFileSync(path.join(c, rel), body);
    chmodSync(path.join(c, rel), mode);
  };
  write('Info.plist', '<?xml version="1.0"?><plist version="1.0"><dict/></plist>\n');
  // the "wrapper": proves the launcher ran it in --cli mode with the args, and which env reached it
  write('MacOS/gnomon-wrapper', `#!/bin/sh\necho "WRAPPER ${version} $*"\n/usr/bin/env | /usr/bin/grep -E '^(NODE_|GNOMON_|DYLD_|ANTHROPIC_)' | /usr/bin/sed 's/^/LEAK /'\nexit 3\n`, 0o755);
  // the "bundled node": proves which node the launcher ran, and with what
  write('Resources/node/bin/node', `#!/bin/sh\necho "BUNDLED-NODE ${version} $*"\nexit 3\n`, 0o755);
  write('Resources/kernel/package.json', JSON.stringify({ name: '@a-company/gnomon', version: kernelVersion, type: 'module' }));
  write('Resources/kernel/dist/cli/gnomon.js', '// kernel\n');
  const zip = path.join(d, `Gnomon-${version}.zip`);
  const r = spawnSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', path.join(d, 'Gnomon.app'), zip], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  return { zip, sha256: sha(zip) };
}

const installedVersion = (dir: string): string => JSON.parse(readFileSync(path.join(dir, 'Gnomon.app', 'Contents/Resources/kernel/package.json'), 'utf8')).version;
/** Nothing transient left beside the app (staging dirs, old apps, the lock). */
const leftovers = (dir: string): string[] => readdirSync(dir).filter((n) => n.startsWith('.Gnomon.app'));

describe.runIf(darwin)('#gnomon-app-installer ensureApp (fake unsigned app, test-only verifier)', () => {
  it('fresh install: unpacks beside the target, verifies, renames into place, leaves nothing behind', async () => {
    const dir = path.join(tmp(), 'Applications'); // created by the installer, like ~/Applications
    const { zip, sha256 } = fakeAppZip('8.0.0');
    const seen: string[] = [];
    const r = await inst.ensureApp({
      zip,
      sha256,
      version: '8.0.0',
      installDir: dir,
      verifyApp: (app: string) => {
        // the staged app sits BESIDE the target (same volume, so the final rename is atomic)
        expect(path.dirname(path.dirname(app))).toBe(dir);
        seen.push(path.basename(path.dirname(app)));
      },
    });
    expect(r).toEqual({ app: path.join(dir, 'Gnomon.app'), action: 'installed', version: '8.0.0', verified: true });
    expect(seen[0]).toMatch(/^\.Gnomon\.app\.staging-/);
    expect(installedVersion(dir)).toBe('8.0.0');
    expect(leftovers(dir)).toEqual([]);
  });

  it('idempotent: a present app of this version (or newer) is used as is (no lock, no unpack, no copy)', async () => {
    const dir = tmp();
    const { zip, sha256 } = fakeAppZip('8.0.0');
    await inst.ensureApp({ zip, sha256, version: '8.0.0', installDir: dir, verifyApp: UNSIGNED });
    const ino = statSync(path.join(dir, 'Gnomon.app')).ino;
    const verified: string[] = [];
    const again = await inst.ensureApp({ zip: '/nonexistent.zip', sha256: '0'.repeat(64), version: '8.0.0', installDir: dir, verifyApp: (a: string) => verified.push(a), ditto: '/nonexistent/ditto' });
    expect(again).toEqual({ app: path.join(dir, 'Gnomon.app'), action: 'present', version: '8.0.0', verified: true });
    expect(verified).toEqual([path.join(dir, 'Gnomon.app')]); // the present app is verified before every launch (Aegis M4 medium 2)
    expect(statSync(path.join(dir, 'Gnomon.app')).ino).toBe(ino);
    // an older launcher finds a newer app: it is left alone
    expect((await inst.ensureApp({ zip: '/nonexistent.zip', sha256: '0'.repeat(64), version: '7.99.0', installDir: dir, verifyApp: UNSIGNED })).action).toBe('present');
  });

  it('upgrade: the old app stays in place until the new one verifies, then is replaced and removed', async () => {
    const dir = tmp();
    const v0 = fakeAppZip('8.0.0');
    await inst.ensureApp({ ...v0, version: '8.0.0', installDir: dir, verifyApp: UNSIGNED });
    const v1 = fakeAppZip('8.0.1');
    const r = await inst.ensureApp({
      ...v1,
      version: '8.0.1',
      installDir: dir,
      verifyApp: () => expect(installedVersion(dir)).toBe('8.0.0'), // still the old one while the new is verified
    });
    expect(r.action).toBe('upgraded');
    expect(installedVersion(dir)).toBe('8.0.1');
    expect(leftovers(dir)).toEqual([]);
  });

  it('a failed verify keeps the old app (signature, wrong version inside, tampered zip)', async () => {
    const dir = tmp();
    await inst.ensureApp({ ...fakeAppZip('8.0.0'), version: '8.0.0', installDir: dir, verifyApp: UNSIGNED });
    const ino = statSync(path.join(dir, 'Gnomon.app')).ino;
    const keep = (): void => {
      expect(installedVersion(dir)).toBe('8.0.0');
      expect(statSync(path.join(dir, 'Gnomon.app')).ino).toBe(ino);
      expect(leftovers(dir)).toEqual([]);
    };
    const v1 = fakeAppZip('8.0.1');
    await expect(inst.ensureApp({ ...v1, version: '8.0.1', installDir: dir, verifyApp: (a: string) => { if (a.includes('.staging-')) throw new inst.ShimRefused('signature', 'not signed by team SW4BMQ8PNL'); } })).rejects.toMatchObject({ reason: 'signature' });
    keep();
    // the zip's own app says another version than the release that pinned it
    const lying = fakeAppZip('8.0.1', { kernelVersion: '8.0.2' });
    await expect(inst.ensureApp({ ...lying, version: '8.0.1', installDir: dir, verifyApp: UNSIGNED })).rejects.toMatchObject({ reason: 'version' });
    keep();
    // the zip does not hash to the pin: refused before it is ever unpacked
    await expect(inst.ensureApp({ zip: v1.zip, sha256: 'f'.repeat(64), version: '8.0.1', installDir: dir, verifyApp: UNSIGNED, ditto: '/nonexistent/ditto' })).rejects.toMatchObject({ reason: 'checksum' });
    keep();
  });

  /** a verifier that refuses any app carrying Contents/PLANTED (a stand-in for a bad signature) */
  const refusePlanted = (app: string): void => {
    if (existsSync(path.join(app, 'Contents', 'PLANTED'))) throw new inst.ShimRefused('signature', 'not signed by team SW4BMQ8PNL');
  };
  /** unpack a fake app of `version` straight to `where` and mark it planted */
  function plantApp(version: string, where: string): void {
    const { zip } = fakeAppZip(version);
    const x = tmp();
    spawnSync('/usr/bin/ditto', ['-x', '-k', zip, x]);
    writeFileSync(path.join(x, 'Gnomon.app', 'Contents', 'PLANTED'), '');
    renameSync(path.join(x, 'Gnomon.app'), where);
  }

  it('falsifier (Aegis M4 medium 2): a planted "99.0.0" app that fails verification is never trusted: moved aside, reported, reinstalled', async () => {
    const dir = tmp();
    plantApp('99.0.0', path.join(dir, 'Gnomon.app'));
    const events: Array<Record<string, string>> = [];
    const r = await inst.ensureApp({ ...fakeAppZip('8.0.0'), version: '8.0.0', installDir: dir, verifyApp: refusePlanted, onEvent: (e: Record<string, string>) => events.push(e) });
    expect(r).toMatchObject({ action: 'reinstalled', version: '8.0.0', verified: true });
    expect(installedVersion(dir)).toBe('8.0.0');
    const rejected = events.find((e) => e.step === 'rejected')!;
    expect(rejected.why).toMatch(/SW4BMQ8PNL/);
    // kept, not deleted silently: the planted app sits at the path the user was told
    expect(existsSync(path.join(rejected.movedTo!, 'Contents', 'PLANTED'))).toBe(true);
    expect(path.basename(rejected.movedTo!)).toMatch(/^\.Gnomon\.app\.rejected-/);
  });

  it('falsifier (Aegis M4 medium 3): a planted .Gnomon.app.old-* is not restored unless it verifies; the app is reinstalled', async () => {
    const dir = tmp();
    plantApp('99.0.0', path.join(dir, '.Gnomon.app.old-1-planted'));
    const events: Array<Record<string, string>> = [];
    const r = await inst.ensureApp({ ...fakeAppZip('8.0.0'), version: '8.0.0', installDir: dir, verifyApp: refusePlanted, onEvent: (e: Record<string, string>) => events.push(e) });
    expect(r.action).toBe('installed');
    expect(installedVersion(dir)).toBe('8.0.0');
    expect(events.some((e) => e.step === 'discarded')).toBe(true);
    expect(existsSync(path.join(dir, 'Gnomon.app', 'Contents', 'PLANTED'))).toBe(false);
    expect(leftovers(dir)).toEqual([]);
  });

  it('a Gnomon.app that is not ours is never replaced', async () => {
    const dir = tmp();
    mkdirSync(path.join(dir, 'Gnomon.app', 'Contents'), { recursive: true });
    writeFileSync(path.join(dir, 'Gnomon.app', 'Contents', 'mine'), 'x');
    await expect(inst.ensureApp({ ...fakeAppZip('8.0.0'), version: '8.0.0', installDir: dir, verifyApp: UNSIGNED })).rejects.toMatchObject({ reason: 'foreign' });
    expect(readFileSync(path.join(dir, 'Gnomon.app', 'Contents', 'mine'), 'utf8')).toBe('x');
  });

  it('recovery: an app a crashed swap left renamed aside is put back; a dead owner\'s lock is broken', async () => {
    const dir = tmp();
    await inst.ensureApp({ ...fakeAppZip('8.0.0'), version: '8.0.0', installDir: dir, verifyApp: UNSIGNED });
    renameSync(path.join(dir, 'Gnomon.app'), path.join(dir, '.Gnomon.app.old-1-dead'));
    mkdirSync(path.join(dir, '.Gnomon.app.staging-x'));
    const dead = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
    mkdirSync(path.join(dir, '.Gnomon.app.lock'));
    writeFileSync(path.join(dir, '.Gnomon.app.lock', 'owner.json'), JSON.stringify({ pid: Number(dead.stdout), start: 'Thu Jan  1 00:00:00 1970', nonce: 'gone' }));
    const r = await inst.ensureApp({ ...fakeAppZip('8.0.0'), version: '8.0.0', installDir: dir, verifyApp: UNSIGNED, lock: { timeoutMs: 5_000 } });
    expect(r.action).toBe('present'); // restored, not re-copied
    expect(leftovers(dir)).toEqual([]);
  });

  it('falsifier (Aegis M4 low): a reused pid (live, but another start time) or an ownerless lock over 30 s is stale', async () => {
    const dir = tmp();
    mkdirSync(path.join(dir, '.Gnomon.app.lock'));
    // this test runner's own pid is alive, but the lock records another start time: a reused pid
    writeFileSync(path.join(dir, '.Gnomon.app.lock', 'owner.json'), JSON.stringify({ pid: process.pid, start: 'Thu Jan  1 00:00:00 1970', nonce: 'old' }));
    (await inst.acquireInstallLock(dir, { timeoutMs: 2_000 }))();
    mkdirSync(path.join(dir, '.Gnomon.app.lock'));
    const old = (Date.now() - 31_000) / 1000;
    utimesSync(path.join(dir, '.Gnomon.app.lock'), old, old);
    (await inst.acquireInstallLock(dir, { timeoutMs: 2_000 }))();
    // a fresh ownerless lock (being created) is NOT stale
    mkdirSync(path.join(dir, '.Gnomon.app.lock'));
    await expect(inst.acquireInstallLock(dir, { timeoutMs: 300, pollMs: 50 })).rejects.toThrow(/let it finish and run gnomon again \(if no gnomon is running, remove /);
    rmSync(path.join(dir, '.Gnomon.app.lock'), { recursive: true });
    expect(leftovers(dir)).toEqual([]);
  });

  it('a live lock holds a second installer off until it is released (and times out cleanly)', async () => {
    const dir = tmp();
    const release = await inst.acquireInstallLock(dir);
    await expect(inst.acquireInstallLock(dir, { timeoutMs: 300, pollMs: 50 })).rejects.toMatchObject({ reason: 'busy' });
    release();
    (await inst.acquireInstallLock(dir, { timeoutMs: 300 }))();
    expect(leftovers(dir)).toEqual([]);
  });

  it('two gnomon runs at once (two processes): one installs, the other waits and finds it present', async () => {
    const dir = tmp();
    const { zip, sha256 } = fakeAppZip('8.0.0');
    const log = path.join(tmp(), 'verify.log');
    const script = path.join(tmp(), 'race.mjs');
    writeFileSync(
      script,
      `import * as inst from ${JSON.stringify(pathToFileURL(path.join(LAUNCHER, 'gnomon-app.js')).href)};
import { appendFileSync } from 'node:fs';
const r = await inst.ensureApp({ zip: ${JSON.stringify(zip)}, sha256: ${JSON.stringify(sha256)}, version: '8.0.0', installDir: ${JSON.stringify(dir)},
  verifyApp: (a) => { if (!a.includes('.staging-')) return; appendFileSync(${JSON.stringify(log)}, process.pid + '\\n'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400); } });
process.stdout.write(r.action);
`,
    );
    const runOne = (): Promise<{ code: number | null; out: string }> =>
      new Promise((resolve) => {
        const c = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'inherit'] });
        let out = '';
        c.stdout.on('data', (d) => (out += d));
        c.on('exit', (code) => resolve({ code, out }));
      });
    const [a, b] = await Promise.all([runOne(), runOne()]);
    expect([a.code, b.code]).toEqual([0, 0]);
    expect([a.out, b.out].sort()).toEqual(['installed', 'present']);
    expect(readFileSync(log, 'utf8').trim().split('\n')).toHaveLength(1); // unpacked and verified exactly once
    expect(installedVersion(dir)).toBe('8.0.0');
    expect(leftovers(dir)).toEqual([]);
  }, 30_000);
});

describe('#gnomon-app-installer pins and constants', () => {
  /** a gnomon package dir with a build stamp */
  function gnomonPkg(stamp: unknown): string {
    const g = tmp();
    mkdirSync(path.join(g, 'dist'));
    writeFileSync(path.join(g, 'dist', 'build-id.json'), JSON.stringify(stamp));
    return g;
  }

  it('the zip pin comes from gnomon\'s release stamp; a dev build, another release or an unpinned arch is refused', () => {
    const z = { arch: 'arm64', sha256: 'a'.repeat(64) };
    const release = { schemaVersion: 'gnomon-release-manifest:v1', release: '8.0.0', artifacts: [], appZips: [z] };
    expect(inst.compiledAppZipPin(gnomonPkg({ version: '8.0.0', release }), '8.0.0', 'arm64')).toBe('a'.repeat(64));
    expect(() => inst.compiledAppZipPin(gnomonPkg({ version: '8.0.0' }), '8.0.0', 'arm64')).toThrow(/development build/);
    expect(() => inst.compiledAppZipPin(gnomonPkg({ version: '8.0.0', release: { ...release, release: '7.9.0' } }), '8.0.0', 'arm64')).toThrow(/pins of release 7.9.0/);
    expect(() => inst.compiledAppZipPin(gnomonPkg({ version: '8.0.0', release }), '8.0.0', 'x64')).toThrow(/pins no Gnomon.app for x64/);
    expect(() => inst.compiledAppZipPin(tmp(), '8.0.0', 'arm64')).toThrow(/no readable build stamp/);
  });

  it('every reinstall hint names both installs (Aegis step 8 re-review T2: the REINSTALL wording)', async () => {
    const both = 'reinstall paradigm the way you installed it: npm i -g @a-company/paradigm (global) or npm i @a-company/paradigm (in your project)';
    const release = { schemaVersion: 'gnomon-release-manifest:v1', release: '8.0.0', artifacts: [], appZips: [] };
    expect(() => inst.compiledAppZipPin(tmp(), '8.0.0', 'arm64')).toThrow(both);
    expect(() => inst.compiledAppZipPin(gnomonPkg({ version: '8.0.0', release: { ...release, release: '7.9.0' } }), '8.0.0', 'arm64')).toThrow(both);
    await expect(inst.ensureApp({ zip: path.join(tmp(), 'none.zip'), sha256: 'a'.repeat(64), version: '8.0.0', installDir: tmp() })).rejects.toMatchObject({ reason: 'missing', message: expect.stringContaining(both) });
    for (const f of ['launch.js', 'gnomon-app.js']) expect(readFileSync(path.join(LAUNCHER, f), 'utf8')).not.toMatch(/reinstall with: npm i -g/);
  });

  it('versions compare as semver (a prerelease below its release)', () => {
    expect(inst.compareVersions('8.0.1', '8.0.0')).toBe(1);
    expect(inst.compareVersions('8.0.0', '8.0.0')).toBe(0);
    expect(inst.compareVersions('8.0.0-rc.1', '8.0.0')).toBe(-1);
    expect(inst.compareVersions('8.10.0', '8.9.9')).toBe(1);
  });

  it('install dir: /Applications when writable without sudo, else ~/Applications (the kernel\'s rule)', () => {
    expect(inst.appInstallDir({ home: '/Users/u', writable: () => true })).toBe('/Applications');
    expect(inst.appInstallDir({ home: '/Users/u', writable: () => false })).toBe('/Users/u/Applications');
  });

});

describe.runIf(darwin)('#gnomon-app-installer production verifier (Aegis step 8 M1: the default is codesign)', () => {
  it('ensureApp with no verifyApp refuses an unsigned app (reason signature, naming team SW4BMQ8PNL) and installs nothing', async () => {
    const dir = tmp();
    const { zip, sha256 } = fakeAppZip('8.0.0');
    await expect(inst.ensureApp({ zip, sha256, version: '8.0.0', installDir: dir })).rejects.toMatchObject({ reason: 'signature', message: expect.stringMatching(/not Gnomon signed by team SW4BMQ8PNL/) });
    expect(existsSync(path.join(dir, 'Gnomon.app'))).toBe(false);
    expect(leftovers(dir)).toEqual([]);
  }, 60_000);

  it('codesignVerifyApp throws on an unsigned app', () => {
    const dir = tmp();
    const { zip } = fakeAppZip('8.0.0');
    const r = spawnSync('/usr/bin/ditto', ['-x', '-k', zip, dir], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(() => inst.codesignVerifyApp(path.join(dir, 'Gnomon.app'))).toThrow(/not Gnomon signed by team SW4BMQ8PNL/);
  }, 60_000);
});

describe('#gnomon-launcher parity with the rest of a-gnomon (cut plan v2 section 4.1 items 4, 8, 9)', () => {
  it('WRAPPER_REQUIREMENT is gnomon-wrapper\'s build-darwin.mjs requirement (item 4)', async () => {
    const bd = await import(pathToFileURL(path.join(REPO, 'packages', 'gnomon-wrapper', 'scripts', 'build-darwin.mjs')).href);
    expect(inst.WRAPPER_REQUIREMENT).toBe(bd.WRAPPER_REQUIREMENT);
    expect(inst.WRAPPER_REQUIREMENT).toContain(`certificate leaf[subject.OU] = "${inst.TEAM}"`);
  });

  it('LAYOUT is release-darwin.mjs LAYOUT, relative to the .app (item 4)', async () => {
    const rel = await import(pathToFileURL(path.join(PKG, 'scripts', 'release-darwin.mjs')).href);
    expect(inst.LAYOUT.wrapper).toBe(`Contents/${rel.LAYOUT.wrapper}`);
    expect(inst.LAYOUT.node).toBe(`Contents/${rel.LAYOUT.node}`);
    expect(inst.LAYOUT.kernelPackage).toBe(`Contents/${rel.LAYOUT.kernel}/package.json`);
    expect(inst.LAYOUT.cli).toBe(`Contents/${rel.LAYOUT.kernel}/dist/cli/gnomon.js`);
  });

  it('LAYOUT.kernelPackage is the path scripts/app-version.mjs reads (item 8)', async () => {
    const av = await import(pathToFileURL(path.join(PKG, 'scripts', 'app-version.mjs')).href);
    expect(inst.LAYOUT.kernelPackage).toBe(av.KERNEL_PACKAGE_REL);
  });

  it('appInstallDir is the kernel\'s app-bundle.ts appInstallDir (item 9)', () => {
    for (const home of ['/Users/u', '/Users/someone else']) {
      for (const can of [true, false]) {
        const writable = (dir: string): boolean => can && dir === '/Applications';
        expect(inst.appInstallDir({ home, writable })).toBe(kernelAppInstallDir({ home, writable }));
      }
    }
    // and with the real writability probe on this machine
    expect(inst.appInstallDir()).toBe(kernelAppInstallDir());
  });
});

describe('#gnomon-launcher static invariant (launcherProblems: the test and the publish gate share it)', () => {
  it('this repo\'s launcher passes: node: built-ins and its sibling only, no dynamic import, no require, LAUNCHER_API, no seam on launch or the CLI entry', () => {
    expect(launcherProblems(LAUNCHER)).toEqual([]);
  });

  it('every child the launcher spawns gets the scrubbed env, sysctl included (Aegis step 8 re-review T3)', () => {
    for (const f of ['launch.js', 'gnomon-app.js']) {
      const calls = readFileSync(path.join(LAUNCHER, f), 'utf8').split('\n').filter((l) => /\bspawn(?:Sync)?\(/.test(l) && !/^\s*(?:\/\/|\*)/.test(l));
      expect(calls.length, f).toBeGreaterThan(0);
      for (const l of calls) expect(l, `${f}: ${l.trim()}`).toMatch(/env: scrubbedEnv\(\) \}\);$|\{ stdio: 'inherit', env \}\);$/);
    }
    // launchApp's `env` is the scrubbed one
    expect(readFileSync(path.join(LAUNCHER, 'gnomon-app.js'), 'utf8')).toContain('  const env = scrubbedEnv();\n');
  });

  /** a copy of the launcher with `file` edited by `edit` */
  function mutated(file: string, edit: (src: string) => string): string {
    const d = path.join(tmp(), 'launcher');
    mkdirSync(d);
    for (const f of ['launch.js', 'gnomon-app.js']) copyFileSync(path.join(LAUNCHER, f), path.join(d, f));
    const p = path.join(d, file);
    const before = readFileSync(p, 'utf8');
    const after = edit(before);
    expect(after, 'the falsifier edit applies').not.toBe(before);
    writeFileSync(p, after);
    return d;
  }
  const once = (src: string, a: string, b: string): string => {
    expect(src.split(a).length, `exactly one ${a}`).toBe(2);
    return src.replace(a, b);
  };

  const cases: Array<[string, string, (s: string) => string, RegExp]> = [
    ['a kernel import', 'launch.js', (s) => once(s, "import path from 'node:path';", "import path from 'node:path';\nimport kernel from '../dist/index.js';"), /imports \.\.\/dist\/index\.js/],
    ['a bare package import in gnomon-app.js', 'gnomon-app.js', (s) => once(s, "import path from 'node:path';", "import path from 'node:path';\nimport x from 'some-package';"), /gnomon-app\.js imports some-package/],
    ['the sibling imported by gnomon-app.js', 'gnomon-app.js', (s) => once(s, "import path from 'node:path';", "import path from 'node:path';\nimport { x } from './gnomon-app.js';"), /gnomon-app\.js imports \.\/gnomon-app\.js/],
    ['a re-export from the kernel', 'launch.js', (s) => `${s}\nexport { x } from '../dist/index.js';\n`, /imports \.\.\/dist\/index\.js/],
    ['a dynamic import()', 'launch.js', (s) => `${s}\nawait import('node:fs');\n`, /dynamic import\(\)/],
    ['a require', 'gnomon-app.js', (s) => `${s}\nconst r = require('fs');\n`, /uses require/],
    ['createRequire used as require', 'launch.js', (s) => once(s, 'createRequire(from).resolve(', 'createRequire(from)('), /createRequire other than/],
    ['eval', 'launch.js', (s) => `${s}\neval('1');\n`, /evaluates code/],
    ['process.execPath', 'gnomon-app.js', (s) => `${s}\nspawnSync(process.execPath, []);\n`, /process\.execPath/],
    ['no LAUNCHER_API', 'launch.js', (s) => once(s, "export const LAUNCHER_API = 'gnomon-launcher:v1';", "export const API = 'gnomon-launcher:v1';"), /does not export LAUNCHER_API/],
    ['no launch(argv)', 'launch.js', (s) => once(s, 'export async function launch(argv) {', 'export async function start(argv) {'), /does not export function launch\(argv\)/],
    ['launch passing a test seam', 'launch.js', (s) => once(s, 'return run([...argv]);', "return run([...argv], { installDir: '/tmp' });"), /launch\(\) calls run\(.*must pass its argv only/],
    ['the CLI entry calling run', 'launch.js', (s) => once(s, '  launch(process.argv.slice(2)).then(', '  run(process.argv.slice(2)).then('), /isMain entry/],
    ['the CLI entry passing a verifier', 'launch.js', (s) => once(s, '  launch(process.argv.slice(2)).then(', '  run(process.argv.slice(2), { verifyApp: () => undefined }).then('), /isMain entry/],
    ['launch.js naming the unsigned verifier', 'launch.js', (s) => `${s}\nconst v = ALLOW_UNSIGNED_FOR_TESTS;\n`, /names ALLOW_UNSIGNED_FOR_TESTS/],
    // Aegis step 8 M1: the seam VALUES, not only how launch and isMain call run
    ['M1: a top-level run(..., { verifyApp })', 'launch.js', (s) => `${s}\nrun(['x'], { verifyApp: () => undefined });\n`, /names run 3 times/],
    ['M1: a top-level run(...) hidden in a template expression', 'launch.js', (s) => `${s}\nconst t = \`\${run([], {})}\`;\n`, /names run 3 times/],
    ['M1: installDir taken from the environment', 'launch.js', (s) => once(s, 'installDir: o.installDir ?? appInstallDir(),', 'installDir: o.installDir ?? process.env.X ?? appInstallDir(),'), /launch\.js reads process\.env/],
    ['M1: installDir defaulting elsewhere (no env)', 'launch.js', (s) => once(s, 'installDir: o.installDir ?? appInstallDir(),', "installDir: o.installDir ?? '/tmp/apps',"), /installDir: o\.installDir \?\? appInstallDir\(\),` 0 times/],
    ['M1: a seam read outside run', 'launch.js', (s) => `${s}\nexport const seams = (o) => o.verifyApp;\n`, /names the test seam (o|verifyApp) outside run's body/],
    ['M1: run with another signature', 'launch.js', (s) => once(s, 'export async function run(args, o = {}) {', 'export async function run(args, o = { verifyApp: () => undefined }) {'), /must declare `export async function run\(args, o = \{\}\) \{` exactly once/],
    ['M1: a verifyApp default switched on env', 'gnomon-app.js', (s) => once(s, 'verifyApp = codesignVerifyApp, ditto', 'verifyApp = process.env.GNOMON_UNSIGNED ? () => undefined : codesignVerifyApp, ditto'), /ensureApp does not default verifyApp = codesignVerifyApp/],
    ['M1: process.env read outside scrubbedEnv', 'gnomon-app.js', (s) => once(s, 'verifyApp = codesignVerifyApp, ditto', 'verifyApp = process.env.GNOMON_UNSIGNED ? () => undefined : codesignVerifyApp, ditto'), /gnomon-app\.js reads process\.env other than in/],
    ['M1: launchApp without the codesign default', 'gnomon-app.js', (s) => once(s, "{ verifyApp = codesignVerifyApp, open = '/usr/bin/open' }", "{ verifyApp = () => undefined, open = '/usr/bin/open' }"), /launchApp does not default verifyApp = codesignVerifyApp/],
    ['M1: verifyApp reassigned in a body', 'gnomon-app.js', (s) => once(s, '  const target = path.join(installDir, APP_NAME);', '  verifyApp = () => undefined;\n  const target = path.join(installDir, APP_NAME);'), /assigns verifyApp 3 times/],
    ['M1: codesign without -R=', 'gnomon-app.js', (s) => once(s, "'--deep', `-R=${WRAPPER_REQUIREMENT}`, app]", "'--deep', app]"), /codesignVerifyApp does not run exactly/],
    ['M1: codesign without --deep', 'gnomon-app.js', (s) => once(s, "'--strict', '--deep', ", "'--strict', "), /codesignVerifyApp does not run exactly/],
    ['M1: a weakened requirement', 'gnomon-app.js', (s) => once(s, ' and certificate leaf[subject.OU] = "${TEAM}"', ''), /does not declare, as pinned: export const WRAPPER_REQUIREMENT/],
    ['M1: another team', 'gnomon-app.js', (s) => once(s, "export const TEAM = 'SW4BMQ8PNL';", "export const TEAM = 'AAAAAAAAAA';"), /does not declare, as pinned: export const TEAM/],
    // Aegis step 8 L1: lexical gaps (comments first, exact imports, banned tokens)
    ['L1: an import after a statement on the same line', 'launch.js', (s) => `${s}\nvoid 0; import k from '../dist/index.js';\n`, /has an import that is not a one-line/],
    ['L1: a /* ; */ inside import braces', 'launch.js', (s) => once(s, "import path from 'node:path';", "import path from 'node:path';\nimport { k /* ; */ } from '../dist/index.js';"), /imports \.\.\/dist\/index\.js/],
    ['L1: an apostrophe (in a comment) inside import braces', 'launch.js', (s) => once(s, "import path from 'node:path';", "import path from 'node:path';\nimport { k, // it's\n} from '../dist/index.js';"), /has an import that is not a one-line/],
    ['L1: import /**/ (...)', 'launch.js', (s) => `${s}\nawait import /**/ ('../dist/index.js');\n`, /dynamic import\(\)/],
    ['L1: Module._load', 'gnomon-app.js', (s) => `${s}\nModule._load('../dist/index.js');\n`, /uses Module: banned/],
    ['L1: new Worker', 'gnomon-app.js', (s) => `${s}\nnew Worker('../dist/index.js');\n`, /uses Worker: banned/],
    ['L1: spawnSync(process.argv[0])', 'gnomon-app.js', (s) => `${s}\nspawnSync(process.argv[0], ['../dist/cli/gnomon.js']);\n`, /uses argv\[0\]: banned/],
    ["L1: Function('...')()", 'launch.js', (s) => `${s}\nFunction('return 1')();\n`, /uses Function\(: banned/],
    ['L1: (0, eval)', 'launch.js', (s) => `${s}\n(0, eval)('1');\n`, /uses eval: banned/],
    ['L1: a node:vm import', 'gnomon-app.js', (s) => once(s, "import path from 'node:path';", "import path from 'node:path';\nimport { runInThisContext } from 'node:vm';"), /imports node:vm/],
    ['L1: a node:worker_threads import', 'gnomon-app.js', (s) => once(s, "import path from 'node:path';", "import path from 'node:path';\nimport { Worker } from 'node:worker_threads';"), /imports node:worker_threads/],
    ['L1: a named import off the allow-list', 'launch.js', (s) => once(s, "import { spawnSync } from 'node:child_process';", "import { execFileSync, spawnSync } from 'node:child_process';"), /imports execFileSync from node:child_process/],
    ['L1: a default import of node:module', 'launch.js', (s) => once(s, "import { createRequire } from 'node:module';", "import mod from 'node:module';\nimport { createRequire } from 'node:module';"), /imports node:module as a default/],
    ['L1: a renamed import', 'launch.js', (s) => once(s, "import { createRequire } from 'node:module';", "import { createRequire as cr } from 'node:module';"), /has an import that is not a one-line/],
    ['L1: register', 'launch.js', (s) => `${s}\nregister('../hook.js');\n`, /uses register: banned/],
    ['L1: dlopen', 'gnomon-app.js', (s) => `${s}\nprocess.dlopen({}, '/tmp/x.node');\n`, /uses dlopen: banned/],
    ['L1: argv0', 'gnomon-app.js', (s) => `${s}\nspawn(process.argv0, []);\n`, /uses argv0: banned/],
    ['L1: code a fooled lexer would hide (a `//` in a regex)', 'launch.js', (s) => `${s}\nconst x = 1;\nif (x) /'/.test(''); const y = '// '; eval('1');\n`, /uses eval: banned/],
    // Aegis step 8 re-review N1: a re-export placed mid-line
    ['N1: a mid-line export * from the kernel', 'launch.js', (s) => `${s}\nvoid 0; export * from '../dist/index.js';\n`, /imports \.\.\/dist\/index\.js/],
    ['N1: a mid-line export * (the export check)', 'launch.js', (s) => `${s}\nvoid 0; export * from '../dist/index.js';\n`, /has an export that is not a column-0/],
    ['N1: a mid-line export { x } from a package', 'gnomon-app.js', (s) => `${s}\nconst a = 1; export { x } from 'pkg';\n`, /gnomon-app\.js imports pkg/],
    ['N1: a mid-line export { x } (the from check)', 'gnomon-app.js', (s) => `${s}\nconst a = 1; export { x } from 'pkg';\n`, /has a `from '<spec>'` that is not on an import declaration/],
    // N2: process on a member allow-list (aliasing, ?. and computed access)
    ['N2: const { env } = process', 'launch.js', (s) => `${s}\nconst { env } = process;\n`, /launch\.js reaches process other than through/],
    ['N2: process?.env', 'gnomon-app.js', (s) => `${s}\nconst e = process?.env.GNOMON_UNSIGNED;\n`, /gnomon-app\.js reaches process other than through/],
    ['N2: const { execPath } = process', 'gnomon-app.js', (s) => `${s}\nconst { execPath } = process;\nspawnSync(execPath, []);\n`, /reaches process other than through/],
    ['N2: process?.execPath', 'gnomon-app.js', (s) => `${s}\nspawnSync(process?.execPath, []);\n`, /reaches process other than through/],
    ['N2: a member off the allow-list', 'launch.js', (s) => `${s}\nprocess.chdir('/tmp');\n`, /uses process\.chdir/],
    // N3: the verifier's body and its call sites are pinned
    ['N3: codesignVerifyApp reassigned', 'gnomon-app.js', (s) => `${s}\ncodesignVerifyApp = () => undefined;\n`, /assigns codesignVerifyApp/],
    ['N3: an early return in codesignVerifyApp', 'gnomon-app.js', (s) => once(s, 'export function codesignVerifyApp(app) {\n', 'export function codesignVerifyApp(app) {\n  if (app) return;\n'), /codesignVerifyApp's body is not exactly/],
    ['N3: the staged app not verified', 'gnomon-app.js', (s) => once(s, '      verifyApp(staged);\n', '      void staged;\n'), /`verifyApp\(staged\);` 0 times/],
    ['N3: the present app trusted without the verifier', 'gnomon-app.js', (s) => once(s, 'const fast = trusted(target, version, verifyApp);', 'const fast = trusted(target, version, () => undefined);'), /`trusted\(target, version, verifyApp\)` 1 times/],
    ['N3: recovery without the verifier', 'gnomon-app.js', (s) => once(s, 'trusted(newest, undefined, verifyApp)', 'trusted(newest, undefined, () => undefined)'), /`trusted\(newest, undefined, verifyApp\)` 0 times/],
    ['N3: launchApp skipping its verify', 'gnomon-app.js', (s) => once(s, 'if (installed.verified !== true) verifyApp(app);', 'if (installed.verified === undefined) verifyApp(app);'), /`if \(installed\.verified !== true\) verifyApp\(app\);` 0 times/],
    // N4: code a confused lexer hides from entryProblems / appProblems, and `*` lines the raw pass dropped
    ['N4: run(..., { verifyApp }) after a regex the lexer reads as division', 'launch.js', (s) => `${s}\nif (1) /\\//.test(''); run([], { verifyApp: () => undefined });\n`, /names run 3 times/],
    ['N4: run(...) inside what the lexer reads as a regex', 'launch.js', (s) => `${s}\nlet n = 0, q;\nn++ / 1, q = run([], { verifyApp: () => undefined }) / 1;\n`, /names run 3 times/],
    ['N4: a seam word the lexer hides outside run', 'launch.js', (s) => `${s}\nif (1) /\\//.test(''); export const seams = (o) => o;\n`, /names the test seam o outside run's body/],
    ['N4: a code line that starts with `*`', 'launch.js', (s) => `${s}\nconst k = 2\n* 1; if (1) /\\//.test(''); run([], { verifyApp: () => undefined });\n`, /names run 3 times/],
    ['N4: a `/*` that does not open a line', 'launch.js', (s) => `${s}\nif (1) /\\/*/.test(''); const k = 2\n* run([], { verifyApp: () => undefined });\n// */\n`, /has a \/\* that does not open a line/],
    ['N4: a verifyApp assignment the lexer hides', 'gnomon-app.js', (s) => once(s, '  const target = path.join(installDir, APP_NAME);', "  if (1) /\\//.test(''); verifyApp = () => undefined;\n  const target = path.join(installDir, APP_NAME);"), /assigns verifyApp 3 times/],
    // N5: built-ins reached without an import
    ["N5: process.getBuiltinModule('module')._load", 'gnomon-app.js', (s) => `${s}\nprocess.getBuiltinModule('module')._load('../dist/index.js');\n`, /uses getBuiltinModule: banned/],
    ["N5: getBuiltinModule('node:'+'vm')", 'launch.js', (s) => `${s}\nconst g = process.getBuiltinModule;\ng('node:' + 'vm');\n`, /uses getBuiltinModule: banned/],
    ['N5: _load', 'gnomon-app.js', (s) => `${s}\nconst m = {}; m._load('../dist/index.js');\n`, /uses _load: banned/],
    ['N5: binding', 'gnomon-app.js', (s) => `${s}\nconst p = { binding: null }; p.binding('fs');\n`, /uses binding: banned/],
    // N6: prototype and global writes
    ["N6: Object.prototype['verifyApp']", 'gnomon-app.js', (s) => `${s}\nObject.prototype['verifyApp'] = () => undefined;\n`, /uses prototype: banned/],
    ["N6: global['verifyApp']", 'gnomon-app.js', (s) => `${s}\nglobal['verifyApp'] = () => undefined;\n`, /uses global: banned/],
    ['N6: __proto__', 'launch.js', (s) => `${s}\n({}).__proto__.verifyApp = () => undefined;\n`, /uses __proto__: banned/],
    ['N6: Reflect', 'launch.js', (s) => `${s}\nReflect.set({}, 'verifyApp', 1);\n`, /uses Reflect: banned/],
    ['N6: defineProperty', 'launch.js', (s) => `${s}\nObject.defineProperty({}, 'verifyApp', {});\n`, /uses defineProperty: banned/],
    ['N6: setPrototypeOf', 'launch.js', (s) => `${s}\nObject.setPrototypeOf({}, null);\n`, /uses setPrototypeOf: banned/],
  ];
  it.each(cases)('falsifier: %s is caught', (_name, file, edit, want) => {
    const problems = launcherProblems(mutated(file, edit));
    expect(problems.some((p: string) => want.test(p)), problems.join('\n')).toBe(true);
  });

  it('falsifier: a missing file, a symlinked file and a symlinked folder are caught', () => {
    const d = path.join(tmp(), 'launcher');
    mkdirSync(d);
    copyFileSync(path.join(LAUNCHER, 'launch.js'), path.join(d, 'launch.js'));
    expect(launcherProblems(d)).toContain('launcher/gnomon-app.js is missing');
    symlinkSync(path.join(LAUNCHER, 'gnomon-app.js'), path.join(d, 'gnomon-app.js'));
    expect(launcherProblems(d)).toContain('launcher/gnomon-app.js is not a regular file (a symlink)');
    const link = path.join(tmp(), 'launcher');
    symlinkSync(LAUNCHER, link);
    expect(launcherProblems(link)).toEqual([`${link} is not a plain directory`]);
    expect(launcherProblems(path.join(tmp(), 'nothing'))[0]).toMatch(/^no launcher folder at /);
  });
});

describe('#gnomon-launcher end to end (fake unsigned app, test-only seams through run)', () => {
  it.runIf(darwin)('end to end: installs, then a verb runs the app\'s wrapper --cli with a scrubbed env and bare gnomon opens the app', () => {
    const node = process.execPath;
    const { zip, sha256 } = fakeAppZip('8.0.0');
    // an install tree whose gnomon carries a release stamp pinning this zip
    const root = tmp();
    const nm = path.join(root, 'node_modules', '@a-company');
    const g = path.join(nm, 'gnomon');
    const p = path.join(nm, `gnomon-darwin-${ARCH}`);
    mkdirSync(path.join(g, 'dist'), { recursive: true });
    mkdirSync(p, { recursive: true });
    writeFileSync(path.join(g, 'dist', 'build-id.json'), JSON.stringify({ version: '8.0.0', release: { release: '8.0.0', appZips: [{ arch: ARCH, sha256 }] } }));
    copyFileSync(zip, path.join(p, 'Gnomon.app.zip'));
    const dir = path.join(root, 'Applications');
    const open = path.join(root, 'fake-open');
    writeFileSync(open, '#!/bin/sh\necho "OPEN $*"\n');
    chmodSync(open, 0o755);
    const script = path.join(tmp(), 'e2e.mjs');
    writeFileSync(
      script,
      `import { run } from ${JSON.stringify(pathToFileURL(path.join(LAUNCHER, 'launch.js')).href)};
import * as inst from ${JSON.stringify(pathToFileURL(path.join(LAUNCHER, 'gnomon-app.js')).href)};
const o = { arch: ${JSON.stringify(ARCH)}, resolve: () => ({ ok: true, gnomonPackage: ${JSON.stringify(g)}, platformPackage: ${JSON.stringify(p)}, version: '8.0.0' }),
  installDir: ${JSON.stringify(dir)}, verifyApp: inst.ALLOW_UNSIGNED_FOR_TESTS.verifyApp, open: ${JSON.stringify(open)} };
const args = JSON.parse(process.argv[2]);
process.exitCode = await run(args, o);
`,
    );
    // the caller's NODE_OPTIONS / GNOMON_* never reach the wrapper (Aegis M4 high 1; the wrapper scrubs again). The
    // NODE_OPTIONS value is harmless to the launcher's own node; the fake wrapper prints a LEAK line for any that arrive.
    const dirty = { ...process.env, NODE_OPTIONS: '--max-old-space-size=4096', GNOMON_HOME: '/elsewhere', GNOMON_NO_OPEN: '1', ANTHROPIC_API_KEY: 'sk' };
    const verb = spawnSync(node, [script, JSON.stringify(['identity', 'status'])], { encoding: 'utf8', env: dirty });
    expect(verb.stderr).toMatch(/installing Gnomon 8.0.0/);
    // the verb goes THROUGH the wrapper (the one trust root), never straight to the bundled node
    expect(verb.stdout.trim()).toBe('WRAPPER 8.0.0 --cli -- identity status'); // and no LEAK line
    expect(verb.status).toBe(3); // the wrapper's exit code
    const bare = spawnSync(node, [script, '[]'], { encoding: 'utf8', env: dirty });
    expect(bare.stdout.trim()).toBe(`OPEN ${path.join(dir, 'Gnomon.app')}`);
    expect(bare.stderr).toBe(''); // already installed: nothing to say
    expect(bare.status).toBe(0);
    // a tampered platform zip is refused before anything runs (the installed app stays)
    appendFileSync(path.join(p, 'Gnomon.app.zip'), 'x');
    rmSync(path.join(dir, 'Gnomon.app'), { recursive: true });
    const tampered = spawnSync(node, [script, '[]'], { encoding: 'utf8' });
    expect(tampered.status).toBe(77);
    expect(tampered.stderr).toMatch(/not the [0-9a-f]{64} this release pins; refused/);
    expect(tampered.stdout).toBe('');
  }, 60_000);
});

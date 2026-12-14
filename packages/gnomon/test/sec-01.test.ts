/**
 * G-SEC-01 — the kernel's package.json declares no runtime dependencies
 * (spec §15.1 row 8, §18; research 29 §1). There is no `dependencies` key at
 * all; gnomon-contracts is a devDependency and tsup bundles it. Optional, peer
 * and bundled dependencies would also reach the kernel process at runtime, so
 * they are refused too.
 *
 * 8.0 M3 (T-2026-10-21-030, TD-2026-10-21-758): the ONE allowed optional dependency is the darwin platform
 * package, at exactly the kernel's version: @a-company/gnomon-darwin-arm64 only, since Gnomon 8.0 ships for Apple
 * silicon Macs only (TD-2026-10-22-310). They hold only a zipped Gnomon.app (plus a tiny index.js exporting its
 * path); the kernel never imports them (the G-KRN-02 fence and dist scan still allow only node:* and relative
 * imports), so no third-party code reaches the kernel process.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PKG_ROOT } from './helpers.js';
import { packEntries } from '../scripts/pack-roundtrip.mjs';
import { binProblems, installHookProblems, INSTALL_SCRIPTS, PACKAGE_BIN, packageExtrasProblems } from '../scripts/prepack.mjs';

const pkg = JSON.parse(readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8')) as Record<string, unknown>;

describe('G-SEC-01 kernel has zero runtime deps', () => {
  it('has no "dependencies" key', () => {
    expect(Object.hasOwn(pkg, 'dependencies')).toBe(false);
  });

  it('optionalDependencies are exactly the arm64 darwin platform package, pinned to this version (no x64 in 8.0)', () => {
    expect(pkg.optionalDependencies).toEqual({
      '@a-company/gnomon-darwin-arm64': pkg.version,
    });
  });

  it.each(['peerDependencies', 'bundleDependencies', 'bundledDependencies'])(
    'has no "%s" key',
    (key) => {
      expect(Object.hasOwn(pkg, key)).toBe(false);
    },
  );

  it('takes gnomon-contracts as a devDependency only', () => {
    const dev = pkg.devDependencies as Record<string, string>;
    expect(dev['@a-company/gnomon-contracts']).toBeDefined();
  });

  it('is published (not private; 8.0 M3) and requires Node >= 24', () => {
    expect(pkg.private).toBeUndefined();
    expect((pkg.engines as Record<string, string>).node).toBe('>=24.0.0');
  });

  // D5 (gnomon split): the launcher paradigm's trampoline imports in process ships UNBUNDLED beside dist, with the
  // seam facts, and passes the one static invariant (node: built-ins only, no dynamic import, no seam on its entries)
  it('the tarball carries launcher/ unbundled and seam.json, and the launcher passes its static invariant', () => {
    expect(pkg.files).toEqual(expect.arrayContaining(['launcher', 'seam.json']));
    expect((pkg.exports as Record<string, unknown>)['./launcher']).toBe('./launcher/launch.js');
    expect((pkg.exports as Record<string, unknown>)['./seam.json']).toBe('./seam.json');
    const r = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: PKG_ROOT, encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024 });
    expect(r.status, r.stderr).toBe(0);
    const files = (packEntries(r.stdout) as Array<{ files: Array<{ path: string }> }>)[0]!.files.map((f) => f.path);
    expect(files).toEqual(expect.arrayContaining(['launcher/launch.js', 'launcher/gnomon-app.js', 'seam.json']));
    // unbundled: tsup never emits the launcher into dist (the trampoline reads launcher/launch.js by path)
    expect(files.filter((f) => f.startsWith('dist/') && /(^|\/)(launch|gnomon-app)\.js$/.test(f))).toEqual([]);
    expect(packageExtrasProblems(PKG_ROOT)).toEqual([]);
  }, 60_000);

  it('the only command is gnomon, and it is the launcher, never the kernel in dist (T-2026-12-08-004)', () => {
    expect(pkg.bin).toEqual({ gnomon: 'launcher/launch.js' });
    expect(PACKAGE_BIN).toEqual({ gnomon: 'launcher/launch.js' });
    expect(binProblems(PKG_ROOT)).toEqual([]);
    // the launcher runs as a command: a shebang, and the exec bit in the repo (npm also sets it on install)
    const launch = path.join(PKG_ROOT, 'launcher', 'launch.js');
    expect(readFileSync(launch, 'utf8').startsWith('#!/usr/bin/env node\n')).toBe(true);
    if (process.platform !== 'win32') expect(statSync(launch).mode & 0o111).not.toBe(0);
    const bad = (bin: unknown) => binProblems(PKG_ROOT, { bin });
    // 8.2.6 and earlier: three commands into dist
    expect(bad({ gnomon: 'dist/cli/gnomon.js', gnomond: 'dist/cli/gnomond.js', 'gnomon-web': 'dist/transport/gnomon-web.js' })).toEqual([
      expect.stringContaining('bin "gnomon" is "dist/cli/gnomon.js", not launcher/launch.js'),
      expect.stringContaining('bin "gnomond" ("dist/cli/gnomond.js") is not allowed'),
      expect.stringContaining('bin "gnomon-web" ("dist/transport/gnomon-web.js") is not allowed'),
    ]);
    expect(bad({ gnomon: 'launcher/launch.js', gnomond: 'launcher/launch.js' })).toHaveLength(1); // no second name, whatever it runs
    expect(bad({ gnomon: './launcher/launch.js' })).toHaveLength(1); // spelled exactly
    expect(bad({ gnomon: 'launcher/../dist/cli/gnomon.js' })).toHaveLength(1);
    expect(bad('launcher/launch.js')).toHaveLength(1); // the string form names the command after the package
    expect(bad(undefined)).toHaveLength(1);
    expect(bad(null)).toHaveLength(1);
    expect(bad([])).toHaveLength(1);
    expect(bad({})).toEqual([expect.stringContaining('has no "gnomon"')]);
    expect(binProblems(path.join(PKG_ROOT, 'no-such-dir'))).toEqual([expect.stringContaining('package.json is missing or unreadable')]);
  });

  it('nothing of the package runs on the user\'s Node at install: no install script, directories.bin, gypfile or binding.gyp (Aegis T-2026-12-08-004 finding 1)', () => {
    expect(installHookProblems(PKG_ROOT)).toEqual([]);
    expect(INSTALL_SCRIPTS).toEqual(['preinstall', 'install', 'postinstall', 'prepare']);
    const bad = (p: Record<string, unknown>) => installHookProblems(PKG_ROOT, p);
    // the pack-time hooks this package does have are not install hooks
    expect(bad({ scripts: { prepack: 'x', postpack: 'x', prepublishOnly: 'x', build: 'x' } })).toEqual([]);
    for (const name of INSTALL_SCRIPTS) expect(bad({ scripts: { [name]: 'node dist/cli/gnomon.js' } })).toEqual([expect.stringContaining(`has a ${name} script`)]);
    expect(bad({ scripts: 'node x' })).toHaveLength(1);
    expect(bad({ directories: { bin: 'dist/cli' } })).toEqual([expect.stringContaining('directories.bin')]);
    expect(bad({ directories: { doc: 'docs' } })).toEqual([]);
    expect(bad({ gypfile: true })).toEqual([expect.stringContaining('gypfile')]);
    const dir = mkdtempSync(path.join(realpathSync(os.tmpdir()), 'gnomon-hooks-'));
    try {
      writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', bin: PACKAGE_BIN }));
      expect(installHookProblems(dir)).toEqual([]);
      writeFileSync(path.join(dir, 'binding.gyp'), '{}');
      expect(installHookProblems(dir)).toEqual([expect.stringContaining('binding.gyp')]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/**
 * G-SEC-01 for the darwin platform packages (T-2026-10-21-030; Aegis M3 medium 4). They reach every user who installs
 * paradigm on a Mac, so they carry NOTHING that runs at install or publish time and nothing but the app zip: no
 * scripts at all (publishing is gated by scripts/gate-gnomon-publish.mjs, a plain command), no dependency of any kind,
 * and `files` exactly index.js, the zip and its sha256.
 */
describe('G-SEC-01 darwin platform packages', () => {
  const ARCHES = ['arm64'] as const; // Apple silicon only in 8.0 (TD-2026-10-22-310)
  const dirOf = (arch: string) => path.join(PKG_ROOT, '..', `gnomon-darwin-${arch}`);
  const manifestOf = (arch: string) => JSON.parse(readFileSync(path.join(dirOf(arch), 'package.json'), 'utf8')) as Record<string, unknown>;

  it.each(ARCHES)('gnomon-darwin-%s: public, os/cpu pinned, no scripts, no dependencies, exact files', (arch) => {
    const p = manifestOf(arch);
    expect(p.name).toBe(`@a-company/gnomon-darwin-${arch}`);
    expect(p.private).toBeUndefined();
    expect((p.publishConfig as Record<string, string> | undefined)?.access).toBe('public');
    expect(p.os).toEqual(['darwin']);
    expect(p.cpu).toEqual([arch]);
    expect(Object.hasOwn(p, 'scripts')).toBe(false);
    for (const k of ['dependencies', 'optionalDependencies', 'peerDependencies', 'bundleDependencies', 'bundledDependencies', 'devDependencies']) expect(Object.hasOwn(p, k)).toBe(false);
    expect(p.files).toEqual(['index.js', 'Gnomon.app.zip', 'Gnomon.app.zip.sha256']);
    expect(p.version).toBe(pkg.version);
  });

  it.each(ARCHES)('gnomon-darwin-%s: npm pack --dry-run holds exactly package.json, README.md, index.js, the zip and its sha256 (placeholder zip)', (arch) => {
    const d = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gnomon-sec01-pack-')));
    try {
      for (const f of ['package.json', 'index.js', 'README.md', '.purpose']) copyFileSync(path.join(dirOf(arch), f), path.join(d, f));
      writeFileSync(path.join(d, 'Gnomon.app.zip'), 'placeholder zip');
      writeFileSync(path.join(d, 'Gnomon.app.zip.sha256'), `${'0'.repeat(64)}  Gnomon.app.zip\n`);
      writeFileSync(path.join(d, 'stray.js'), 'must not ship');
      const r = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: d, encoding: 'utf8', shell: true });
      expect(r.status, r.stderr).toBe(0);
      const files = (packEntries(r.stdout) as Array<{ files: Array<{ path: string }> }>)[0]!.files.map((f) => f.path).sort();
      expect(files).toEqual(['Gnomon.app.zip', 'Gnomon.app.zip.sha256', 'README.md', 'index.js', 'package.json']);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  }, 60_000);

  it('packEntries reads npm pack --json from npm 11 (array) and npm 12 (object keyed by name)', () => {
    const entry = { name: '@a-company/gnomon-darwin-arm64', filename: 'x.tgz', files: [{ path: 'index.js' }] };
    expect(packEntries(JSON.stringify([entry]))).toEqual([entry]);
    expect(packEntries(JSON.stringify({ [entry.name]: entry }))).toEqual([entry]);
    expect(() => packEntries('42')).toThrow(/neither an array nor an object/);
  });

  it.each(ARCHES)('gnomon-darwin-%s: index.js imports node built-ins only and never trusts the sidecar', (arch) => {
    const src = readFileSync(path.join(dirOf(arch), 'index.js'), 'utf8');
    for (const m of src.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)) expect(m[1]!.startsWith('node:')).toBe(true);
    expect(src).not.toMatch(/readFileSync\(sha256Path/);
  });
});

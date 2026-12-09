// @gnomon-platform: darwin, linux
/**
 * #gnomon-launcher (D5, gnomon split; from paradigm's #gnomon-shim, T-2026-10-21-030, TD-2026-10-21-758; 8.0 M3/M4):
 * launcher/launch.js works out its own package root (@a-company/gnomon) and resolves that package's platform package
 * inside its own allowed roots, at the same version; off macOS, or without the platform package npm installs on a
 * matching Mac, it prints one plain line and exits non-zero. Gnomon 8.0 ships for Apple silicon Macs only
 * (TD-2026-10-22-310): an Intel Mac gets UNSUPPORTED_INTEL (exit 69); an x64 Node under Rosetta on Apple silicon still
 * resolves the arm64 app. Every fixture tree is built in a temp dir from this repo's launcher; nothing outside a-gnomon
 * is read. The install-and-launch half, the static invariant and the parity tests are test/launcher-install.test.ts.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error -- plain .js launcher, no declarations
import { EXIT_REFUSED, EXIT_UNSUPPORTED, LAUNCHER_API, launch, macArch, REINSTALL, resolveGnomon, run, UNSUPPORTED, UNSUPPORTED_INTEL } from '../launcher/launch.js';

const LAUNCHER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'launcher');
/** The reinstall hint every launcher message gives (REINSTALL's wording: a global install and a local one). */
const BOTH_INSTALLS = 'reinstall paradigm the way you installed it: npm i -g @a-company/paradigm (global) or npm i @a-company/paradigm (in your project)';
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tmp(prefix = 'gnomon-launcher-'): string {
  const d = realpathSync(mkdtempSync(path.join(os.tmpdir(), prefix)));
  dirs.push(d);
  return d;
}

/** A @a-company/gnomon package at `g` carrying this repo's launcher and a fake package CLI. */
function plantGnomonPackage(g: string, { name = '@a-company/gnomon', version = '8.0.0' }: { name?: string; version?: string } = {}): string {
  mkdirSync(path.join(g, 'launcher'), { recursive: true });
  mkdirSync(path.join(g, 'dist', 'cli'), { recursive: true });
  writeFileSync(path.join(g, 'package.json'), JSON.stringify({ name, version, type: 'module', bin: { gnomon: 'dist/cli/gnomon.js' }, exports: { '.': './dist/index.js', './launcher': './launcher/launch.js', './package.json': './package.json' } }));
  // the package CLI would print its argv: the launcher must never run it
  writeFileSync(path.join(g, 'dist', 'cli', 'gnomon.js'), "process.stdout.write(JSON.stringify(process.argv.slice(2)));\nprocess.exitCode = 3;\n");
  for (const f of ['launch.js', 'gnomon-app.js']) copyFileSync(path.join(LAUNCHER, f), path.join(g, 'launcher', f));
  return path.join(g, 'launcher', 'launch.js');
}

function plantPlatform(nm: string, arch: string, { version = '8.0.0', name = `@a-company/gnomon-darwin-${arch}` }: { version?: string; name?: string } = {}): string {
  const p = path.join(nm, '@a-company', `gnomon-darwin-${arch}`);
  mkdirSync(p, { recursive: true });
  writeFileSync(path.join(p, 'package.json'), JSON.stringify({ name, version, type: 'module' }));
  return p;
}

/**
 * A global-install-shaped tree (npm i -g @a-company/paradigm): gnomon nested in paradigm's node_modules, its platform
 * package hoisted beside it (`hoisted`, the usual shape) or nested in gnomon's own node_modules.
 */
function installTree({ platformArch, nested = false }: { platformArch?: string; nested?: boolean } = {}): { root: string; gnomon: string; from: string; nm: string } {
  const root = tmp();
  const paradigm = path.join(root, 'lib', 'node_modules', '@a-company', 'paradigm');
  mkdirSync(paradigm, { recursive: true });
  writeFileSync(path.join(paradigm, 'package.json'), JSON.stringify({ name: '@a-company/paradigm', type: 'module' }));
  const nm = path.join(paradigm, 'node_modules');
  const gnomon = path.join(nm, '@a-company', 'gnomon');
  const from = plantGnomonPackage(gnomon);
  if (platformArch) plantPlatform(nested ? path.join(gnomon, 'node_modules') : nm, platformArch);
  return { root, gnomon, from, nm: nested ? path.join(gnomon, 'node_modules') : nm };
}

describe('#gnomon-launcher API', () => {
  it('exports LAUNCHER_API gnomon-launcher:v1 and launch(argv)', () => {
    expect(LAUNCHER_API).toBe('gnomon-launcher:v1');
    expect(typeof launch).toBe('function');
    expect(launch.length).toBe(1);
  });

  it('launch refuses an argv that is not an array of strings (exit 70), without resolving anything', async () => {
    const writes: string[] = [];
    const orig = process.stderr.write.bind(process.stderr);
    (process.stderr as { write: unknown }).write = (c: string) => (writes.push(String(c)), true);
    try {
      expect(await launch('up')).toBe(70);
      expect(await launch(['up', 3])).toBe(70);
    } finally {
      (process.stderr as { write: unknown }).write = orig;
    }
    expect(writes.every((w) => /launch\(argv\) takes an array of strings/.test(w))).toBe(true);
  });
});

describe('#gnomon-launcher resolveGnomon', () => {
  it('off macOS: the one plain line', () => {
    for (const platform of ['linux', 'win32']) expect(resolveGnomon({ platform, arch: 'x64' })).toEqual({ ok: false, message: UNSUPPORTED });
    expect(UNSUPPORTED).toBe('Gnomon runs on macOS only in 8.0; Windows and Linux are planned');
  });

  it('on macOS without the platform package (npm skipped it): the same line', () => {
    const { from } = installTree();
    // nodeArch pinned (T-2026-11-30-003): on an x64 host (CI's ubuntu) the default Node arch is x64 and the Rosetta line wins
    expect(resolveGnomon({ platform: 'darwin', arch: 'arm64', nodeArch: 'arm64', from })).toEqual({ ok: false, message: UNSUPPORTED });
  });

  it('on macOS with the platform package hoisted beside gnomon: its own package root, the platform package and the (matching) version', () => {
    const { gnomon, from, nm } = installTree({ platformArch: 'arm64' });
    const r = resolveGnomon({ platform: 'darwin', arch: 'arm64', nodeArch: 'arm64', from });
    expect(r).toEqual({ ok: true, gnomonPackage: gnomon, platformPackage: path.join(nm, '@a-company', 'gnomon-darwin-arm64'), version: '8.0.0' });
    // a platform package of another version (a half-finished upgrade) is refused
    plantPlatform(nm, 'arm64', { version: '7.9.9' });
    expect(resolveGnomon({ platform: 'darwin', arch: 'arm64', nodeArch: 'arm64', from }).message).toMatch(/do not match; reinstall/);
    // Aegis step 8 re-review T2: every reinstall hint names both installs
    expect(resolveGnomon({ platform: 'darwin', arch: 'arm64', nodeArch: 'arm64', from }).message).toContain(BOTH_INSTALLS);
  });

  it('the platform package nested in gnomon\'s own node_modules is accepted', () => {
    const { gnomon, from } = installTree({ platformArch: 'arm64', nested: true });
    expect(resolveGnomon({ platform: 'darwin', arch: 'arm64', nodeArch: 'arm64', from })).toMatchObject({ ok: true, gnomonPackage: gnomon, platformPackage: path.join(gnomon, 'node_modules', '@a-company', 'gnomon-darwin-arm64') });
  });

  it('an Intel Mac: the Apple-silicon-only line, even with an x64 platform package planted (TD-2026-10-22-310)', () => {
    const { from } = installTree({ platformArch: 'x64' });
    expect(resolveGnomon({ platform: 'darwin', arch: 'x64', from })).toEqual({ ok: false, message: UNSUPPORTED_INTEL });
    expect(UNSUPPORTED_INTEL).toBe('Gnomon 8.0 runs on Apple silicon Macs; Intel support is planned.');
  });

  it('an x64 Node under Rosetta on Apple silicon: resolves the arm64 app; says why when npm skipped it', () => {
    const { from } = installTree({ platformArch: 'arm64' });
    expect(resolveGnomon({ platform: 'darwin', arch: 'arm64', nodeArch: 'x64', from }).ok).toBe(true);
    const bare = installTree();
    expect(resolveGnomon({ platform: 'darwin', arch: 'arm64', nodeArch: 'x64', from: bare.from }).message).toMatch(/Rosetta.*install an arm64 Node/);
    expect(resolveGnomon({ platform: 'darwin', arch: 'arm64', nodeArch: 'x64', from: bare.from }).message).toContain(`install an arm64 Node, then ${BOTH_INSTALLS}`);
  });

  it('a launcher whose package root is not @a-company/gnomon: a reinstall hint (no package.json) or a refusal (another name)', () => {
    const root = tmp('gnomon-launcher-empty-');
    const r = resolveGnomon({ platform: 'darwin', arch: 'arm64', from: path.join(root, 'launcher', 'launch.js') });
    expect(r).toEqual({ ok: false, message: REINSTALL });
    // Aegis step 8 L5: right for a local install too, not only a global one
    expect(REINSTALL).toContain('npm i -g @a-company/paradigm (global)');
    expect(REINSTALL).toContain('npm i @a-company/paradigm (in your project)');
    expect(REINSTALL).toContain(BOTH_INSTALLS);
    expect(r.message).toMatch(/npm i -g @a-company\/paradigm/);
    const from = plantGnomonPackage(path.join(root, 'other'), { name: 'not-gnomon' });
    plantPlatform(path.join(root, 'other', 'node_modules'), 'arm64');
    expect(resolveGnomon({ platform: 'darwin', arch: 'arm64', nodeArch: 'arm64', from }).message).toMatch(/is not @a-company\/gnomon; refused/);
  });

  it('this repo\'s launcher resolves its own package (the workspace in dev) and never another gnomon', () => {
    const r = resolveGnomon({ platform: 'darwin', arch: 'arm64', nodeArch: 'arm64' });
    if (r.ok) expect(r.gnomonPackage).toBe(realpathSync(path.dirname(LAUNCHER)));
    else expect(r.message).toBe(UNSUPPORTED); // no registry platform package installed in this checkout
  });
});

describe('#gnomon-launcher macArch (the Mac, not Node)', () => {
  const sysctl = (vals: Record<string, string>) => (k: string) => vals[k] ?? '';
  it('arm64 Node is arm64 without asking sysctl', () => {
    expect(macArch({ arch: 'arm64', read: () => { throw new Error('not called'); } })).toBe('arm64');
  });
  it('x64 Node under Rosetta (proc_translated 1) or on Apple silicon hardware (hw.optional.arm64 1) is arm64', () => {
    expect(macArch({ arch: 'x64', read: sysctl({ 'sysctl.proc_translated': '1' }) })).toBe('arm64');
    expect(macArch({ arch: 'x64', read: sysctl({ 'sysctl.proc_translated': '0', 'hw.optional.arm64': '1' }) })).toBe('arm64');
  });
  it('x64 Node on an Intel Mac (no such keys) is x64', () => {
    expect(macArch({ arch: 'x64', read: sysctl({}) })).toBe('x64');
    expect(macArch({ arch: 'x64', read: sysctl({ 'sysctl.proc_translated': '0', 'hw.optional.arm64': '0' }) })).toBe('x64');
  });
  it.runIf(process.platform === 'darwin')('this Mac reads as arm64 through the real sysctl (8.0 CI and dev Macs are Apple silicon)', () => {
    expect(macArch({ arch: 'x64' })).toBe('arm64');
  });
});

describe('#gnomon-launcher run on an Intel Mac', () => {
  it('prints the one line and exits 69; Linux and Windows keep their line', async () => {
    const writes: string[] = [];
    const orig = process.stderr.write.bind(process.stderr);
    (process.stderr as { write: unknown }).write = (c: string) => (writes.push(String(c)), true);
    try {
      expect(await run([], { platform: 'darwin', arch: 'x64' })).toBe(EXIT_UNSUPPORTED);
      expect(await run([], { platform: 'linux', arch: 'x64' })).toBe(EXIT_UNSUPPORTED);
      expect(await run([], { platform: 'win32', arch: 'x64' })).toBe(EXIT_UNSUPPORTED);
    } finally {
      (process.stderr as { write: unknown }).write = orig;
    }
    expect(EXIT_UNSUPPORTED).toBe(69);
    expect(writes).toEqual([`${UNSUPPORTED_INTEL}\n`, `${UNSUPPORTED}\n`, `${UNSUPPORTED}\n`]);
  });
});

describe('#gnomon-launcher refuses a platform package outside its own install (Aegis M3 medium 3)', () => {
  /** gnomon installed at <root>/project/node_modules/@a-company/gnomon with NO platform package of its own */
  function bareGnomon(): { root: string; from: string } {
    const root = tmp('gnomon-launcher-plant-');
    const from = plantGnomonPackage(path.join(root, 'project', 'node_modules', '@a-company', 'gnomon'));
    return { root, from };
  }

  it('a platform package planted in a node_modules HIGHER in the path is refused', () => {
    const { root, from } = bareGnomon();
    plantPlatform(path.join(root, 'node_modules'), 'arm64');
    const r = resolveGnomon({ platform: 'darwin', arch: 'arm64', nodeArch: 'arm64', from });
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/outside this gnomon install; refused \(align the @a-company\/gnomon versions or run npm dedupe\)$/);
  });

  it('one hoisted beside gnomon (a local install) is accepted; one with the wrong name is refused', () => {
    const { root, from } = bareGnomon();
    const nm = path.join(root, 'project', 'node_modules');
    plantPlatform(nm, 'arm64');
    expect(resolveGnomon({ platform: 'darwin', arch: 'arm64', nodeArch: 'arm64', from }).ok).toBe(true);
    plantPlatform(nm, 'arm64', { name: 'not-the-platform-package' });
    expect(resolveGnomon({ platform: 'darwin', arch: 'arm64', nodeArch: 'arm64', from }).message).toMatch(/is not @a-company\/gnomon-darwin-arm64; refused/);
  });

  it('one reached only through NODE_PATH is refused (the launcher runs nothing of it)', () => {
    const { root, from } = bareGnomon();
    const elsewhere = path.join(root, 'elsewhere', 'node_modules');
    plantPlatform(elsewhere, 'arm64');
    const r = spawnSync(process.execPath, [from], { encoding: 'utf8', env: { ...process.env, NODE_PATH: elsewhere } });
    expect(r.stdout).toBe('');
    expect(r.status).toBe(EXIT_UNSUPPORTED);
    if (process.platform === 'darwin' && macArch() === 'arm64') expect(r.stderr).toMatch(/outside this gnomon install; refused/);
  });
});

describe('#gnomon-launcher as a CLI (through a symlink, as npm links bins)', () => {
  function linked(platformArch?: string): string {
    const { root, from } = installTree(platformArch ? { platformArch } : {});
    mkdirSync(path.join(root, 'bin'));
    symlinkSync(from, path.join(root, 'bin', 'gnomon-launch'));
    return path.join(root, 'bin', 'gnomon-launch');
  }

  it.runIf(process.platform === 'darwin')('never runs the gnomon package CLI on this node: a dev gnomon (no release pins) is refused', () => {
    const r = spawnSync(process.execPath, [linked('arm64'), 'up', '--no-open'], { encoding: 'utf8' });
    expect(r.stdout).toBe(''); // the fake package CLI would print its argv
    expect(r.status).toBe(EXIT_REFUSED);
    expect(r.stderr).toMatch(/no readable build stamp|development build/);
  });

  it('without a platform package (or off macOS) it prints one line and exits non-zero', () => {
    const r = spawnSync(process.execPath, [linked(), 'up'], { encoding: 'utf8' });
    expect(r.status).toBe(EXIT_UNSUPPORTED);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe(`${UNSUPPORTED}\n`);
  });

  it('imported (as paradigm\'s trampoline does), it does not run on its own', () => {
    const { from } = installTree();
    const script = path.join(tmp(), 'import-only.mjs');
    writeFileSync(script, `const m = await import(${JSON.stringify(`file://${from}`)});\nprocess.stdout.write(m.LAUNCHER_API);\n`);
    const r = spawnSync(process.execPath, [script, 'up'], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('gnomon-launcher:v1');
    expect(r.stderr).toBe('');
  });
});

// @gnomon-platform: darwin
/**
 * #gnomon-npm-packaging (T-2026-10-21-030; Aegis M3 high 1): scripts/gate-gnomon-publish.mjs, run first by
 * `npm run publish:gnomon`, refuses unsigned/unnotarized app zips, a dev dist, a dist whose compiled appZips do not
 * match the platform packages' zips, version drift, and (D5, gnomon split step 6) a tarball whose launcher/ is
 * missing, bundled or fails the launcher invariant. Aegis F2.2: every check runs on the ONE tarball the gate packs
 * (and publish-gnomon publishes): its dist, launcher, seam.json and gnomon-mods (current first-party pins); F2.5: a
 * tarball entry that is not a regular file or folder is refused; F2.7: the real pack + extract on a packable fixture.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error -- a plain .mjs script, no declarations
import { compiledReleasePins, extractPacked, GATE_AUDIT_MODES, GATED_RECORD, gateProblems, gateRelease, LAUNCHER_TESTS, launcherTestProblems, MODS_ROOT_FILES, packedLauncherProblems, packedModsProblems, packPackage, parseGateArgs, platformPackageProblems, publishedProblems, readJsString, stampProblems } from '../../../scripts/gate-gnomon-publish.mjs';
// @ts-expect-error -- a plain .mjs script, no declarations
import { sri512 } from '../../../scripts/fetch-paradigm.mjs';
// @ts-expect-error -- a plain .mjs script, no declarations
import { sealProblems } from '../scripts/seal-npm-release.mjs';
import { MIN_HELPER_VERSION } from '../src/kernel/identity/helper.js';
import { MIN_VOICE_IO_VERSION } from '../src/kernel/voice/voice-install.js';
import { PKG_ROOT } from './helpers.js';

const PACKAGES = path.resolve(PKG_ROOT, '..');
// the release under test follows the package's own version, so a version bump never strands this suite
const RELEASE = (JSON.parse(fs.readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8')) as { version: string }).version;
const ARCHES = ['arm64']; // Apple silicon only in 8.0 (TD-2026-10-22-310)
let root = '';
// the fixture is not a repo: the #audit-shipped step is injected (test/audit-shipped.test.ts), and the fixture packages
// are packed WITHOUT scripts (the fixture has no prepack to run; the real pack with scripts is packPackage's default)
const fixturePack = (dir: string, dest: string): string => packPackage(dir, dest, { scripts: false });
// and the fixture's version is on npm for real: the published-package check (Aegis F2.1) is injected too
const NO_NPM = async (): Promise<string[]> => [];
// and the launcher's behavioural tests (check 8) are this suite's siblings: injected too (launcherTestProblems is tested below)
const NO_TESTS = (): string[] => [];
const NO_AUDIT = { auditShipped: () => [], pack: fixturePack, published: NO_NPM, launcherTests: NO_TESTS };
const sha = (f: string): string => createHash('sha256').update(fs.readFileSync(f)).digest('hex');

/** A repo-shaped fixture: the two manifests, the arm64 platform package holding an UNSIGNED dry-run zip. */
beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-gate-')));
  for (const p of ['gnomon', 'gnomon-darwin-arm64']) {
    fs.mkdirSync(path.join(root, 'packages', p), { recursive: true });
    fs.copyFileSync(path.join(PACKAGES, p, 'package.json'), path.join(root, 'packages', p, 'package.json'));
  }
  const out = path.join(root, 'release');
  const r = spawnSync(process.execPath, [path.join(PKG_ROOT, 'scripts', 'release-darwin.mjs'), '--dry-run', '--unsigned', '--zip', '--out', out], { encoding: 'utf8', timeout: 120_000 });
  if (r.status !== 0) throw new Error(r.stderr);
  const zip = JSON.parse(r.stdout).zip as string;
  for (const a of ARCHES) fs.copyFileSync(zip, path.join(root, 'packages', `gnomon-darwin-${a}`, 'Gnomon.app.zip'));
}, 180_000);
afterAll(() => {
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

function buildDist(release: boolean): void {
  const dist = path.join(root, 'packages', 'gnomon', 'dist');
  fs.rmSync(dist, { recursive: true, force: true });
  if (!release) {
    fs.cpSync(path.join(PKG_ROOT, 'dist'), dist, { recursive: true });
    return;
  }
  const helper = path.join(root, 'gnomon-helper');
  fs.writeFileSync(helper, `#!/bin/sh\necho "gnomon-helper ${MIN_HELPER_VERSION}"\n`, { mode: 0o755 });
  const voice = path.join(root, 'gnomon-voice-io');
  fs.writeFileSync(voice, `#!/bin/sh\necho "gnomon-voice-io ${MIN_VOICE_IO_VERSION}"\n`, { mode: 0o755 });
  const zips = ARCHES.flatMap((a) => ['--app-zip', `${a}=${path.join(root, 'packages', `gnomon-darwin-${a}`, 'Gnomon.app.zip')}`]);
  const b = spawnSync(process.execPath, [path.join(PKG_ROOT, 'scripts', 'build-release.mjs'), '--out-dir', dist, '--helper', helper, '--voice-io', voice, '--arch', 'universal', '--no-codesign', '--release', RELEASE, ...zips], { encoding: 'utf8', cwd: PKG_ROOT });
  if (b.status !== 0) throw new Error(b.stderr);
}

describe('gate-gnomon-publish', () => {
  it('Aegis step 8 re-review residual 3: the gate runs the launcher behavioural tests and refuses when they fail', { timeout: 180_000 }, async () => {
    expect([...LAUNCHER_TESTS]).toEqual(['test/launcher.test.ts', 'test/launcher-install.test.ts', 'test/seam.test.ts']);
    const ran: Array<{ cmd: string; args: string[]; cwd: string }> = [];
    const fake = (status: number | null, error?: Error) => (cmd: string, args: string[], o: { cwd: string }) => (ran.push({ cmd, args, cwd: o.cwd }), { status, error, signal: null, stdout: 'FAIL test/launcher-install.test.ts', stderr: '' });
    expect(launcherTestProblems(root, { spawn: fake(0) })).toEqual([]);
    expect(ran[0]).toEqual({ cmd: process.platform === 'win32' ? 'npx.cmd' : 'npx', args: ['--no-install', 'vitest', 'run', 'test/launcher.test.ts', 'test/launcher-install.test.ts', 'test/seam.test.ts'], cwd: path.join(root, 'packages', 'gnomon') });
    expect(launcherTestProblems(root, { spawn: fake(1) })).toEqual([expect.stringMatching(/^launcher tests failed \(exit 1\): npx vitest run test\/launcher\.test\.ts .*FAIL test\/launcher-install\.test\.ts/)]);
    expect(launcherTestProblems(root, { spawn: fake(null, new Error('ENOENT')) })[0]).toMatch(/could not run vitest .*ENOENT/);
    // the gate's default is launcherTestProblems, on the gated root; a failure refuses the release
    let asked = '';
    const problems: string[] = await gateProblems(root, { ...NO_AUDIT, launcherTests: (r: string) => ((asked = r), ['launcher tests failed (exit 1)']) });
    expect(asked).toBe(root);
    expect(problems).toContain('launcher tests failed (exit 1)');
    expect(gateRelease.toString()).toContain('launcherTests = launcherTestProblems');
  });

  it('#audit-shipped: refuses a dirty tree (root, gui-bundle and installed audits run on the gated root)', { timeout: 180_000 }, async () => {
    expect([...GATE_AUDIT_MODES]).toEqual(['root', 'gui', 'installed']);
    let seen = '';
    const problems: string[] = await gateProblems(root, {
      pack: fixturePack,
      published: NO_NPM,
      launcherTests: NO_TESTS,
      auditShipped: (r: string) => ((seen = r), ['gui bundle inlines x@1.0.0 (node_modules/x): high: advisory']),
    });
    expect(seen).toBe(root);
    expect(problems).toContain('audit-shipped: gui bundle inlines x@1.0.0 (node_modules/x): high: advisory');
  });

  it('refuses a dev dist (plain npm run build)', { timeout: 180_000 }, async () => {
    buildDist(false);
    const problems: string[] = await gateProblems(root, NO_AUDIT);
    expect(problems.join('\n')).toMatch(/@a-company\/gnomon: dist is a dev build, not a release/);
  });

  it('a release dist pinning the zips passes the dist check, but unsigned, unstapled zips are refused per arch', { timeout: 180_000 }, async () => {
    buildDist(true);
    const problems: string[] = await gateProblems(root, NO_AUDIT);
    expect(problems.filter((p) => p.startsWith('@a-company/gnomon:'))).toEqual([]);
    for (const a of ARCHES) {
      const mine = problems.filter((p) => p.startsWith(`@a-company/gnomon-darwin-${a}:`)).join('\n');
      expect(mine).toMatch(/codesign --verify --deep --strict -R \(team SW4BMQ8PNL\) failed/);
      expect(mine).toMatch(/xcrun stapler validate failed/);
      expect(mine).toMatch(/spctl -a -t exec failed/);
    }
    // a zip swapped after sealing: the compiled pin no longer matches
    const zip = path.join(root, 'packages', 'gnomon-darwin-arm64', 'Gnomon.app.zip');
    const before = sha(zip);
    fs.appendFileSync(zip, 'x');
    const again: string[] = await gateProblems(root, NO_AUDIT);
    expect(again.join('\n')).toMatch(new RegExp(`dist pins arm64 zip ${before}, but the platform package's zip hashes to`));
    // ...and the packed stamp's pin (the one the launcher reads) no longer matches either (Aegis step 8 L4)
    expect(again.join('\n')).toMatch(new RegExp(`dist/build-id\\.json pins arm64 zip ${before}, but the platform package's zip hashes to`));
  });

  it('Aegis step 8 L4 (C1): a release dist whose packed stamp pins another zip than the compiled dist is refused', { timeout: 180_000 }, async () => {
    buildDist(true);
    const stampFile = path.join(root, 'packages', 'gnomon', 'dist', 'build-id.json');
    const stamp = JSON.parse(fs.readFileSync(stampFile, 'utf8'));
    expect(stamp.release.appZips.map((z: { arch: string }) => z.arch)).toEqual(ARCHES); // the release build stamps the pins
    const clean: string[] = await gateProblems(root, NO_AUDIT);
    expect(clean.filter((p) => p.includes('build-id.json'))).toEqual([]);
    fs.writeFileSync(stampFile, JSON.stringify({ ...stamp, release: { ...stamp.release, appZips: [{ arch: 'arm64', sha256: 'e'.repeat(64) }] } }));
    const problems: string[] = await gateProblems(root, NO_AUDIT);
    expect(problems.join('\n')).toMatch(/@a-company\/gnomon: dist\/build-id\.json release\.appZips .* is not the compiled appZips/);
    expect(problems.join('\n')).toMatch(new RegExp(`dist/build-id\\.json pins arm64 zip ${'e'.repeat(64)}, but the platform package's zip hashes to`));
    buildDist(true);
  });

  it('refuses version drift and a platform package that grew scripts', { timeout: 180_000 }, async () => {
    const f = path.join(root, 'packages', 'gnomon-darwin-arm64', 'package.json');
    const orig = fs.readFileSync(f, 'utf8');
    try {
      fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(orig), version: '7.0.0', scripts: { postinstall: 'echo hi' } }));
      const problems: string[] = await gateProblems(root, NO_AUDIT);
      expect(problems.join('\n')).toMatch(new RegExp(`lockstep: .*gnomon-darwin-arm64.* version is 7\\.0\\.0, want ${RELEASE.replace(/\./g, '\\.')}`));
      expect(problems.join('\n')).toMatch(/gnomon-darwin-arm64: has scripts \(postinstall\)/);
    } finally {
      fs.writeFileSync(f, orig);
    }
  });

  it('Apple silicon only (TD-2026-10-22-310): never gates or publishes x64, and refuses an x64 optional dependency', { timeout: 180_000 }, async () => {
    const problems: string[] = await gateProblems(root, NO_AUDIT);
    expect(problems.join('\n')).not.toMatch(/gnomon-darwin-x64/);
    const f = path.join(root, 'packages', 'gnomon', 'package.json');
    const orig = fs.readFileSync(f, 'utf8');
    try {
      const j = JSON.parse(orig);
      fs.writeFileSync(f, JSON.stringify({ ...j, optionalDependencies: { ...j.optionalDependencies, '@a-company/gnomon-darwin-x64': j.version } }));
      const again: string[] = await gateProblems(root, NO_AUDIT);
      expect(again.join('\n')).toMatch(new RegExp(`lockstep: .*optionalDependencies\\.@a-company/gnomon-darwin-x64 is ${RELEASE.replace(/\./g, '\\.')}, want \\(absent\\)`));
    } finally {
      fs.writeFileSync(f, orig);
    }
  });
  it('Aegis F2.2: the gnomon tarball\'s own problems refuse the publish (no launcher/, seam.json or gnomon-mods packed)', { timeout: 180_000 }, async () => {
    const problems: string[] = await gateProblems(root, NO_AUDIT);
    expect(problems).toContain('@a-company/gnomon tarball: has no launcher/ (add "launcher" to packages/gnomon/package.json files)');
    expect(problems.join('\n')).toMatch(/@a-company\/gnomon tarball: seam\.json is missing/);
    expect(problems).toContain("@a-company/gnomon tarball: has no gnomon-mods/ (gnomon's prepack copies it: pack with scripts, never --ignore-scripts)");
  });

  it('Aegis F2.2: a failed pack (prepack refused) is a problem, and the installed audit gets no gnomon tarball', { timeout: 180_000 }, async () => {
    let seen: { gnomon: string | null; platforms: string[] } | null = null;
    const problems: string[] = await gateProblems(root, {
      published: NO_NPM,
      launcherTests: NO_TESTS,
      pack: (dir: string, dest: string) => {
        if (path.basename(dir) === 'gnomon') throw new Error('npm pack failed (exit 1): gnomon prepack: refusing to pack a non-release dist');
        return fixturePack(dir, dest);
      },
      auditShipped: (_r: string, t: { gnomon: string | null; platforms: string[] }) => ((seen = t), []),
    });
    expect(problems).toContain('@a-company/gnomon: npm pack failed (exit 1): gnomon prepack: refusing to pack a non-release dist');
    expect(seen!.gnomon).toBeNull();
    expect(seen!.platforms.map((t) => path.basename(t))).toEqual([`a-company-gnomon-darwin-arm64-${RELEASE}.tgz`]);
  });
});

describe('Aegis F2.2: the gate gates the one tarball it packs, and records it for the publish', () => {
  const gnomonDir = (): string => path.join(root, 'packages', 'gnomon');
  /** What gnomon's prepack and the repo put beside dist: launcher/, seam.json, gnomon-mods/ (and the source mods). */
  function stageExtras(): void {
    fs.rmSync(path.join(gnomonDir(), 'launcher'), { recursive: true, force: true });
    fs.cpSync(path.join(PKG_ROOT, 'launcher'), path.join(gnomonDir(), 'launcher'), { recursive: true });
    fs.copyFileSync(path.join(PKG_ROOT, 'seam.json'), path.join(gnomonDir(), 'seam.json'));
    fs.rmSync(path.join(root, 'packages', 'gnomon-mods'), { recursive: true, force: true });
    fs.cpSync(path.join(PACKAGES, 'gnomon-mods'), path.join(root, 'packages', 'gnomon-mods'), { recursive: true });
    fs.rmSync(path.join(gnomonDir(), 'gnomon-mods'), { recursive: true, force: true });
    fs.cpSync(path.join(PACKAGES, 'gnomon-mods'), path.join(gnomonDir(), 'gnomon-mods'), { recursive: true });
  }

  it('a release dist with launcher, seam.json and current first-party mods: no gnomon problem; the record names the tarballs', { timeout: 240_000 }, async () => {
    buildDist(true);
    stageExtras();
    const out = path.join(root, 'gated');
    let audited: { gnomon: string | null; platforms: string[] } | null = null;
    let auditedBytes: Buffer | null = null;
    let auditedMode = 0;
    let asked: { version: string } | null = null;
    const { problems, gated, bytes } = await gateRelease(root, {
      pack: fixturePack,
      out,
      launcherTests: NO_TESTS,
      published: async (g: { version: string }) => ((asked = g), []),
      auditShipped: (_r: string, t: { gnomon: string | null; platforms: string[] }) => {
        audited = t;
        auditedBytes = fs.readFileSync(t.gnomon!);
        auditedMode = fs.statSync(t.gnomon!).mode & 0o777;
        return [];
      },
    });
    expect(problems.filter((p: string) => p.startsWith('@a-company/gnomon:') || p.startsWith('@a-company/gnomon tarball'))).toEqual([]);
    // the fixture zips are unsigned, so the gate refuses, and a refused gate writes no record
    expect(problems.some((p: string) => p.startsWith('@a-company/gnomon-darwin-arm64:'))).toBe(true);
    expect(fs.existsSync(path.join(out, GATED_RECORD))).toBe(false);
    expect(gated.packages.map((p: { name: string }) => p.name)).toEqual(['@a-company/gnomon-darwin-arm64', '@a-company/gnomon']);
    for (const p of gated.packages as Array<{ name: string; file: string; integrity: string; version: string }>) {
      expect(p.version).toBe(RELEASE);
      expect(sri512(fs.readFileSync(path.join(out, p.file)))).toBe(p.integrity);
      // Aegis re-review N1: the bytes handed back are the bytes the record's integrity is of
      expect(sri512(bytes[p.name])).toBe(p.integrity);
    }
    // the installed audit gets a private 0400 copy of those very bytes, outside the in-repo staging folder, removed after
    expect(path.basename(audited!.gnomon!)).toBe(path.basename(gated.packages[1].file));
    expect(sri512(auditedBytes!)).toBe(gated.packages[1].integrity);
    expect(auditedMode).toBe(0o400);
    expect(audited!.gnomon!.startsWith(out)).toBe(false);
    expect(fs.existsSync(audited!.gnomon!)).toBe(false);
    expect(gated.platformZips.arm64).toBe(sha(path.join(root, 'packages', 'gnomon-darwin-arm64', 'Gnomon.app.zip')));
    expect(gated.appZipPins.arm64).toBe(gated.platformZips.arm64);
    // the published-package check is asked about the very record
    expect(asked).toBe(gated);
    // no extracted trees are left beside the tarballs
    expect(fs.readdirSync(out).sort()).toEqual(['tarballs']);
  });

  it('refuses a tarball whose gnomon-mods is missing a mod, has a stranger, or holds a stale copy', { timeout: 120_000 }, async () => {
    stageExtras();
    const mods = path.join(gnomonDir(), 'gnomon-mods');
    fs.rmSync(path.join(mods, 'ledger'), { recursive: true });
    fs.mkdirSync(path.join(mods, 'stranger'));
    fs.writeFileSync(path.join(mods, 'stranger', 'x.mjs'), 'export {};\n');
    fs.appendFileSync(path.join(mods, 'workshop', 'model.mjs'), '\n// stale\n');
    try {
      const problems: string[] = await gateProblems(root, NO_AUDIT);
      expect(problems).toContain('@a-company/gnomon tarball: gnomon-mods/ledger is missing');
      expect(problems).toContain('@a-company/gnomon tarball: gnomon-mods/stranger is not a first-party mod in packages/gnomon-mods');
      expect(problems.join('\n')).toMatch(/@a-company\/gnomon tarball: gnomon-mods\/workshop hashes to sha256:[0-9a-f]+, not a current first-party pin/);
      expect(problems.join('\n')).not.toMatch(/gnomon-mods\/(neurons|dimension|constellation|paradigm-context) hashes/);
    } finally {
      stageExtras();
    }
  });

  it('Aegis re-review N3: a root entry of gnomon-mods/ that is not a mod folder is refused; .purpose only as the source', () => {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-gate-modsroot-')));
    try {
      const src = path.join(d, 'src');
      const mods = path.join(d, 'packed', 'gnomon-mods');
      fs.mkdirSync(path.join(src, 'a'), { recursive: true });
      fs.mkdirSync(path.join(mods, 'a'), { recursive: true });
      fs.writeFileSync(path.join(src, '.purpose'), 'purpose\n');
      fs.writeFileSync(path.join(mods, '.purpose'), 'purpose\n');
      expect([...MODS_ROOT_FILES]).toEqual(['.purpose']);
      expect(packedModsProblems(path.join(d, 'packed'), src, null)).toEqual([]);
      fs.writeFileSync(path.join(mods, 'evil.mjs'), 'export {};\n');
      fs.writeFileSync(path.join(mods, '.purpose'), 'changed\n');
      expect(packedModsProblems(path.join(d, 'packed'), src, null)).toEqual([
        '@a-company/gnomon tarball: gnomon-mods/.purpose differs from packages/gnomon-mods/.purpose',
        '@a-company/gnomon tarball: gnomon-mods/evil.mjs is not a first-party mod folder (only .purpose may sit beside the mods)',
      ]);
      // a .purpose the source does not have is refused too
      fs.rmSync(path.join(src, '.purpose'));
      fs.rmSync(path.join(mods, 'evil.mjs'));
      expect(packedModsProblems(path.join(d, 'packed'), src, null)).toEqual(['@a-company/gnomon tarball: gnomon-mods/.purpose differs from packages/gnomon-mods/.purpose']);
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('Aegis re-review N2: a published dist is read as data, never imported', { timeout: 60_000 }, async () => {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-gate-static-')));
    try {
      // the release dist built above, as the registry would serve it, with code that runs if anything imports it
      const pkg = path.join(d, 'pkg');
      fs.cpSync(path.join(root, 'packages', 'gnomon'), pkg, { recursive: true });
      const index = path.join(pkg, 'dist', 'index.js');
      const marker = path.join(d, 'ran');
      fs.writeFileSync(index, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'x');\n${fs.readFileSync(index, 'utf8')}`);
      const zipSha = sha(path.join(root, 'packages', 'gnomon-darwin-arm64', 'Gnomon.app.zip'));
      const pins = await compiledReleasePins(path.join(pkg, 'dist'));
      expect(pins.mode).toBe('release');
      expect(pins.manifest.release).toBe(RELEASE);
      expect(pins.manifest.appZips).toEqual([{ arch: 'arm64', sha256: zipSha }]);
      const g = { version: RELEASE, appZipPins: { arm64: zipSha }, platformZips: { arm64: zipSha } };
      expect(await publishedProblems(g, { hasVersion: (n: string) => n === '@a-company/gnomon', fetch: () => pkg })).toEqual([]);
      expect(fs.existsSync(marker)).toBe(false);
      // a dev dist, and shapes it cannot read, fail closed
      expect((await compiledReleasePins(path.join(PKG_ROOT, 'dist'))).mode).toBe('dev');
      const odd = path.join(d, 'odd');
      fs.mkdirSync(odd);
      for (const [src, why] of [
        ['', /no loadedReleasePins/],
        ['function loadedReleasePins() {\n  loaded ??= releasePinsFromCompiled(\n    true,\n    true ? `{}` : null\n  );\n}', /not a string literal/],
        ["function loadedReleasePins() {\n  loaded ??= releasePinsFromCompiled(true, true ? '{\"a\":1}' : null);\n}\nfunction loadedReleasePins() {}", /more than one/],
        ["function loadedReleasePins() {\n  loaded ??= releasePinsFromCompiled(true, true ? '{\"a\":1}' : null);\n}", /the compiled manifest is invalid/],
        ["function loadedReleasePins() {\n  loaded ??= releasePinsFromCompiled(true, true ? '{}' : other);\n}", /an unexpected releasePinsFromCompiled call/],
      ] as Array<[string, RegExp]>) {
        fs.writeFileSync(path.join(odd, 'index.js'), src);
        const r = await compiledReleasePins(odd);
        expect(r.mode, src).toBe('unreadable');
        expect(r.why, src).toMatch(why);
      }
      const bad: string[] = await publishedProblems(g, { hasVersion: (n: string) => n === '@a-company/gnomon', fetch: () => path.dirname(odd) });
      expect(bad.join('\n')).toMatch(/is already on npm, and its dist does not read as a release to compare with/);
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('readJsString decodes the escapes esbuild emits and refuses the rest', () => {
    expect(readJsString(`x = 'a\\\\b\\'c\\"d\\n\\x41\\u0042\\u{1F600}' ;`, 4)).toEqual({ value: 'a\\b\'c"d\nAB\u{1F600}', end: 37 });
    expect(readJsString(`"q'q"`, 0).value).toBe("q'q");
    expect(() => readJsString('`t`', 0)).toThrow(/not a string literal/);
    expect(() => readJsString("'a\\qb'", 0)).toThrow(/unsupported escape/);
    expect(() => readJsString("'a\nb'", 0)).toThrow(/line break/);
    expect(() => readJsString("'abc", 0)).toThrow(/unterminated/);
  });

  it('packedModsProblems: presence only when the dist did not load as a release; a dist without the predicate is refused', () => {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-gate-mods-')));
    try {
      fs.mkdirSync(path.join(d, 'src', 'a'), { recursive: true });
      fs.mkdirSync(path.join(d, 'packed', 'gnomon-mods', 'a'), { recursive: true });
      expect(packedModsProblems(path.join(d, 'packed'), path.join(d, 'src'), null)).toEqual([]);
      expect(packedModsProblems(path.join(d, 'packed'), path.join(d, 'src'), {})).toEqual(['@a-company/gnomon tarball: the packed dist exports no isCurrentFirstPartyPin / manifestLoader.hashSourceTree to check gnomon-mods with']);
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('Aegis F2.1: what is already on npm at this version must agree with what this run gated', { timeout: 180_000 }, async () => {
    // the release dist built above pins the fixture zip; the fixture packages stand in for the published ones
    const zipSha = sha(path.join(root, 'packages', 'gnomon-darwin-arm64', 'Gnomon.app.zip'));
    const other = 'f'.repeat(64);
    const fetched: string[] = [];
    const fetch = (name: string) => (fetched.push(name), path.join(root, 'packages', name === '@a-company/gnomon' ? 'gnomon' : 'gnomon-darwin-arm64'));
    const only = (n: string) => (name: string) => name === n;
    const gated = (pins: string, zip: string) => ({ version: RELEASE, appZipPins: { arm64: pins }, platformZips: { arm64: zip } });
    // the platform package is on npm (a re-run skips it): its zip must be the one the gnomon dist pins
    expect(await publishedProblems(gated(zipSha, zipSha), { hasVersion: only('@a-company/gnomon-darwin-arm64'), fetch })).toEqual([]);
    const platform: string[] = await publishedProblems(gated(other, zipSha), { hasVersion: only('@a-company/gnomon-darwin-arm64'), fetch });
    expect(platform).toEqual([`@a-company/gnomon-darwin-arm64@${RELEASE} is already on npm with a Gnomon.app.zip hashing to ${zipSha}, but the @a-company/gnomon dist this run would publish pins ${other}: gnomon would pin an app its platform package does not ship (publish a new version)`]);
    // gnomon is on npm: its dist must pin the platform zip this run publishes
    expect(await publishedProblems(gated(zipSha, zipSha), { hasVersion: only('@a-company/gnomon'), fetch })).toEqual([]);
    const gnomon: string[] = await publishedProblems(gated(zipSha, other), { hasVersion: only('@a-company/gnomon'), fetch });
    expect(gnomon).toEqual([`@a-company/gnomon@${RELEASE} is already on npm pinning the arm64 zip ${zipSha}, but the platform package this run would publish holds ${other}: the published gnomon would refuse it (publish a new version)`]);
    // nothing on npm: nothing fetched
    fetched.length = 0;
    expect(await publishedProblems(gated(zipSha, other), { hasVersion: () => false, fetch })).toEqual([]);
    expect(fetched).toEqual([]);
    // a side this run could not gate is not compared (its own problem is reported elsewhere)
    expect(await publishedProblems({ version: RELEASE, appZipPins: {}, platformZips: {} }, { hasVersion: () => true, fetch })).toEqual([]);
    expect(fetched).toEqual([]);
    // fail closed: a registry error, or a published package that cannot be read
    const err: string[] = await publishedProblems(gated(zipSha, zipSha), { hasVersion: () => { throw new Error('E503'); }, fetch });
    expect(err.length).toBe(2);
    expect(err.every((p) => p.includes('cannot tell whether it is already on npm (E503)'))).toBe(true);
    const unreadable: string[] = await publishedProblems(gated(zipSha, zipSha), { hasVersion: only('@a-company/gnomon'), fetch: () => { throw new Error('ETARGET'); } });
    expect(unreadable).toEqual([`@a-company/gnomon@${RELEASE} is on npm but cannot be read to compare with this run (ETARGET)`]);
  });

  it('parseGateArgs: nothing, or --out <dir>; anything else is refused', () => {
    expect(parseGateArgs([])).toEqual({ out: null });
    expect(parseGateArgs(['--out', 'x'])).toEqual({ out: path.resolve('x') });
    for (const bad of [['--out'], ['--out', '--dry-run'], ['--dry-run'], ['--out', 'a', 'b']]) expect(parseGateArgs(bad).error).toMatch(/unknown arguments/);
  });
});

describe('Aegis F2.5: a tarball entry that is not a regular file or folder is refused', () => {
  it('a symlink never extracts, and the gate reports it', { timeout: 180_000 }, async () => {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-gate-link-')));
    try {
      fs.mkdirSync(path.join(d, 'src', 'package'), { recursive: true });
      fs.writeFileSync(path.join(d, 'src', 'package', 'package.json'), '{}');
      fs.symlinkSync('../outside', path.join(d, 'src', 'package', 'seam.json'));
      const tgz = path.join(d, 'evil.tgz');
      // COPYFILE_DISABLE: macOS tar would add AppleDouble ._ entries (refused too, but for another reason)
      const t = spawnSync('tar', ['-czf', tgz, '-C', path.join(d, 'src'), 'package'], { encoding: 'utf8', env: { ...process.env, COPYFILE_DISABLE: '1' } });
      expect(t.status).toBe(0);
      expect(() => extractPacked(tgz, path.join(d, 'x'))).toThrow(/has type "2": only files and folders are allowed/);
      const problems: string[] = await gateProblems(root, { ...NO_AUDIT, pack: (dir: string, dest: string) => (path.basename(dir) === 'gnomon' ? tgz : fixturePack(dir, dest)) });
      expect(problems.join('\n')).toMatch(/@a-company\/gnomon: tarball entry "package\/seam\.json" has type "2"/);
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });
});

describe('D5: the tarball carries launcher/ unbundled and passing its invariant (packedLauncherProblems)', () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  });
  /** A source launcher dir and an extracted tarball package/ dir holding a copy of it. */
  function fixture(): { src: string; packed: string } {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-gate-launcher-')));
    dirs.push(d);
    const src = path.join(d, 'src', 'launcher');
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, 'launch.js'), 'export const LAUNCHER_API = "gnomon-launcher:v1";\n');
    fs.writeFileSync(path.join(src, 'gnomon-app.js'), 'export const APP_NAME = "Gnomon.app";\n');
    const packed = path.join(d, 'x', 'package');
    fs.mkdirSync(packed, { recursive: true });
    fs.cpSync(src, path.join(packed, 'launcher'), { recursive: true });
    return { src, packed };
  }
  const ok = () => [];

  it('passes a byte-for-byte copy whose invariant is clean, and asks the invariant about the PACKED launcher', () => {
    const { src, packed } = fixture();
    let asked = '';
    expect(packedLauncherProblems(packed, src, (dir: string) => ((asked = dir), []))).toEqual([]);
    expect(asked).toBe(path.join(packed, 'launcher'));
  });

  it('refuses a tarball without launcher/ (files does not list it)', () => {
    const { src, packed } = fixture();
    fs.rmSync(path.join(packed, 'launcher'), { recursive: true });
    expect(packedLauncherProblems(packed, src, ok)).toEqual(['@a-company/gnomon tarball: has no launcher/ (add "launcher" to packages/gnomon/package.json files)']);
  });

  it('refuses a missing, changed (bundled) or extra launcher file', () => {
    const { src, packed } = fixture();
    fs.rmSync(path.join(packed, 'launcher', 'gnomon-app.js'));
    fs.writeFileSync(path.join(packed, 'launcher', 'launch.js'), '/* bundled */ var a=1;\n');
    fs.writeFileSync(path.join(packed, 'launcher', 'chunk-x.js'), 'var b;\n');
    const problems: string[] = packedLauncherProblems(packed, src, ok);
    expect(problems).toContain('@a-company/gnomon tarball: launcher/gnomon-app.js is missing');
    expect(problems).toContain('@a-company/gnomon tarball: launcher/launch.js differs from packages/gnomon/launcher/launch.js (the launcher ships unbundled, as its source)');
    expect(problems).toContain('@a-company/gnomon tarball: launcher/chunk-x.js is not in packages/gnomon/launcher');
  });

  it('refuses a launcher the invariant rejects', () => {
    const { src, packed } = fixture();
    expect(packedLauncherProblems(packed, src, () => ['launch.js: imports a non-node: module'])).toEqual(['@a-company/gnomon tarball: launcher invariant: launch.js: imports a non-node: module']);
  });

  it('the default invariant is launcher/invariant.mjs launcherProblems, and the real launcher passes it', { timeout: 180_000 }, async () => {
    // @ts-expect-error -- a plain .mjs module, no declarations
    const { launcherProblems } = await import('../launcher/invariant.mjs');
    expect(launcherProblems(path.join(PKG_ROOT, 'launcher'))).toEqual([]);
    const { src, packed } = fixture();
    fs.rmSync(path.join(packed, 'launcher', 'launch.js'));
    fs.rmSync(path.join(src, 'launch.js'));
    expect(packedLauncherProblems(packed, src).join('\n')).toMatch(/launcher invariant: .*launch\.js/);
  });
});

describe('Aegis F2.7: the real pack and extract (packPackage, extractPacked) on a minimal packable fixture', () => {
  it('a package carrying the real launcher packs, extracts and passes packedLauncherProblems; .DS_Store is not reported', { timeout: 60_000 }, () => {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-gate-realpack-')));
    try {
      const pkg = path.join(d, 'pkg');
      fs.mkdirSync(pkg);
      fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'gnomon-gate-fixture', version: '1.0.0', files: ['launcher'] }));
      fs.cpSync(path.join(PKG_ROOT, 'launcher'), path.join(pkg, 'launcher'), { recursive: true });
      // Finder litter in the source: npm never packs it, and the comparison must not call it missing
      fs.writeFileSync(path.join(pkg, 'launcher', '.DS_Store'), 'finder');
      const tgz: string = packPackage(pkg, path.join(d, 'tarballs'));
      expect(path.basename(tgz)).toBe('gnomon-gate-fixture-1.0.0.tgz');
      const packed: string = extractPacked(tgz, path.join(d, 'x'));
      expect(fs.existsSync(path.join(packed, 'launcher', '.DS_Store'))).toBe(false);
      expect(packedLauncherProblems(packed, path.join(pkg, 'launcher'))).toEqual([]);
      // and a real difference is still found through the real pack
      fs.appendFileSync(path.join(pkg, 'launcher', 'launch.js'), '\n');
      expect(packedLauncherProblems(packed, path.join(pkg, 'launcher'))).toContain('@a-company/gnomon tarball: launcher/launch.js differs from packages/gnomon/launcher/launch.js (the launcher ships unbundled, as its source)');
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('packPackage runs the package\'s prepack by default (--ignore-scripts=false), and reports its refusal', { timeout: 60_000 }, () => {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-gate-scripts-')));
    try {
      const pkg = path.join(d, 'pkg');
      fs.mkdirSync(pkg);
      fs.writeFileSync(path.join(pkg, 'refuse.mjs'), "process.stderr.write('fixture prepack: refusing to pack\\n'); process.exit(1);\n");
      fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'gnomon-gate-fixture', version: '1.0.0', scripts: { prepack: 'node refuse.mjs' } }));
      expect(() => packPackage(pkg, path.join(d, 'a'))).toThrow(/npm pack failed \(exit 1\): fixture prepack: refusing to pack/);
      expect(path.basename(packPackage(pkg, path.join(d, 'b'), { scripts: false }))).toBe('gnomon-gate-fixture-1.0.0.tgz');
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });
});

/**
 * 8.2.1: 8.2.0's platform package carried a stale, genuinely notarized 8.0.0 app (kernel package.json 8.0.0, build
 * stamp commit e9fb52f9) and nothing checked its version. A fixture app zip with a chosen kernel version.
 */
function appZip(dir: string, kernel: string, stamp: string | null): string {
  const app = path.join(dir, 'build', 'Gnomon.app');
  fs.rmSync(path.join(dir, 'build'), { recursive: true, force: true });
  fs.mkdirSync(path.join(app, 'Contents', 'Resources', 'kernel', 'dist'), { recursive: true });
  fs.writeFileSync(path.join(app, 'Contents', 'Resources', 'kernel', 'package.json'), JSON.stringify({ name: '@a-company/gnomon', version: kernel }));
  if (stamp) fs.writeFileSync(path.join(app, 'Contents', 'Resources', 'kernel', 'dist', 'build-id.json'), JSON.stringify({ schemaVersion: 'gnomon-build:v1', version: stamp, commit: 'e9fb52f9' }));
  const zip = path.join(dir, 'Gnomon.app.zip');
  fs.rmSync(zip, { force: true });
  const z = spawnSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', app, zip], { encoding: 'utf8' });
  if (z.status !== 0) throw new Error(z.stderr);
  return zip;
}

describe('8.2.1: the app inside the platform package must be this version', () => {
  const versionProblems = (ps: string[]): string[] => ps.filter((p) => /packaged Gnomon\.app/.test(p));
  function platformDir(): string {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-gate-version-')));
    fs.mkdirSync(path.join(d, 'packages', 'gnomon-darwin-arm64'), { recursive: true });
    fs.copyFileSync(path.join(PACKAGES, 'gnomon-darwin-arm64', 'package.json'), path.join(d, 'packages', 'gnomon-darwin-arm64', 'package.json'));
    return d;
  }

  it('the gate refuses a stale app (the 8.2.0 incident) and a stale build stamp, and passes a matching one', () => {
    const d = platformDir();
    const pkg = path.join(d, 'packages', 'gnomon-darwin-arm64');
    try {
      appZip(pkg, '8.0.0', '8.0.0');
      const stale = versionProblems(platformPackageProblems(pkg, 'arm64', 'identifier "gnomon.wrapper"'));
      expect(stale).toContain(`@a-company/gnomon-darwin-arm64: the packaged Gnomon.app is 8.0.0, not ${RELEASE}: rebuild with release-darwin.mjs --notarize`);
      expect(stale.join('\n')).toMatch(new RegExp(`kernel build stamp .* is 8\\.0\\.0 from commit e9fb52f9, not ${RELEASE.replace(/\./g, '\\.')}`));
      appZip(pkg, RELEASE, '8.0.0');
      expect(versionProblems(platformPackageProblems(pkg, 'arm64', 'identifier "gnomon.wrapper"'))).toEqual([expect.stringMatching(/kernel build stamp .* is 8\.0\.0/)]);
      appZip(pkg, RELEASE, null);
      expect(versionProblems(platformPackageProblems(pkg, 'arm64', 'identifier "gnomon.wrapper"')).join('\n')).toMatch(/no readable Contents\/Resources\/kernel\/dist\/build-id\.json version/);
      appZip(pkg, RELEASE, RELEASE);
      expect(versionProblems(platformPackageProblems(pkg, 'arm64', 'identifier "gnomon.wrapper"'))).toEqual([]);
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('seal-npm-release refuses to seal a stale app, and seals a matching one', () => {
    const d = platformDir();
    const pkg = path.join(d, 'packages', 'gnomon-darwin-arm64');
    try {
      expect((sealProblems(path.join(d, 'packages'), RELEASE) as string[]).join('\n')).toMatch(/no .*Gnomon\.app\.zip; run release-darwin\.mjs --notarize/);
      appZip(pkg, '8.0.0', '8.0.0');
      expect((sealProblems(path.join(d, 'packages'), RELEASE) as string[]).join('\n')).toContain(`the packaged Gnomon.app is 8.0.0, not ${RELEASE}: rebuild with release-darwin.mjs --notarize`);
      appZip(pkg, RELEASE, RELEASE);
      expect(sealProblems(path.join(d, 'packages'), RELEASE)).toEqual([]);
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('the seal CLI exits 1 and seals nothing when it refuses (no build-release run)', () => {
    const zip = path.join(PACKAGES, 'gnomon-darwin-arm64', 'Gnomon.app.zip');
    if (fs.existsSync(zip)) return; // a release checkout holding a real zip: the function tests above cover it
    const r = spawnSync(process.execPath, [path.join(PKG_ROOT, 'scripts', 'seal-npm-release.mjs')], { encoding: 'utf8', timeout: 30_000 });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/seal-npm-release: REFUSED, nothing sealed/);
  });
});

describe('Aegis step 8 L4: stampProblems (the packed dist/build-id.json is the launcher\'s zip pin)', () => {
  const V = '8.9.0';
  const ZIPS = [{ arch: 'arm64', sha256: 'a'.repeat(64) }];
  const dirs: string[] = [];
  afterAll(() => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  });
  function pkgWith(stamp: unknown): string {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-gate-stamp-')));
    dirs.push(d);
    fs.mkdirSync(path.join(d, 'dist'));
    if (stamp !== undefined) fs.writeFileSync(path.join(d, 'dist', 'build-id.json'), typeof stamp === 'string' ? stamp : JSON.stringify(stamp));
    return d;
  }
  const good = { schemaVersion: 'gnomon-build:v1', version: V, release: { release: V, appZips: ZIPS } };

  it('passes a stamp whose version, release and appZips equal the compiled dist and the platform zip', () => {
    expect(stampProblems(pkgWith(good), V, ZIPS, { arm64: 'a'.repeat(64) })).toEqual([]);
  });

  it('refuses a missing or unreadable stamp, and a dev stamp', () => {
    expect(stampProblems(pkgWith(undefined), V, ZIPS)).toEqual(['@a-company/gnomon: dist/build-id.json is missing or not JSON (the launcher reads its zip pin there)']);
    expect(stampProblems(pkgWith('{nope'), V, ZIPS)[0]).toMatch(/missing or not JSON/);
    expect(stampProblems(pkgWith({ ...good, release: undefined }), V, ZIPS).join('\n')).toMatch(/carries no release \(a dev stamp\)/);
  });

  it('refuses another version, another release, other appZips, or a pin that is not the platform zip', () => {
    expect(stampProblems(pkgWith({ ...good, version: '8.8.0' }), V, ZIPS)).toEqual(['@a-company/gnomon: dist/build-id.json version is 8.8.0, not 8.9.0']);
    expect(stampProblems(pkgWith({ ...good, release: { ...good.release, release: '8.8.0' } }), V, ZIPS)).toEqual(['@a-company/gnomon: dist/build-id.json release.release is 8.8.0, not 8.9.0']);
    const other = [{ arch: 'arm64', sha256: 'b'.repeat(64) }];
    expect(stampProblems(pkgWith({ ...good, release: { ...good.release, appZips: other } }), V, ZIPS).join('\n')).toMatch(/release\.appZips .* is not the compiled appZips/);
    // an extra entry is a difference too (deep-equal, not "contains")
    expect(stampProblems(pkgWith({ ...good, release: { ...good.release, appZips: [...ZIPS, { arch: 'x64', sha256: 'c'.repeat(64) }] } }), V, ZIPS).join('\n')).toMatch(/is not the compiled appZips/);
    expect(stampProblems(pkgWith(good), V, ZIPS, { arm64: 'd'.repeat(64) })).toEqual([`@a-company/gnomon: dist/build-id.json pins arm64 zip ${'a'.repeat(64)}, but the platform package's zip hashes to ${'d'.repeat(64)}`]);
  });
});

/**
 * #audit-shipped (scripts/audit-shipped.mjs): the pure parts of the shipped-code guard, ported from a-paradigm's
 * suite at the split (the paradigm-only dist, vendored MCP bundle and tsup-record checks stayed there). 8.2.5 shipped
 * glob 14.0.3 and its minimatch inlined into a dist, and glob's package root is itself a prebuilt bundle with a frozen
 * minimatch 11.0.5; npm audit saw neither. The installed scan finds inlined copies by strings that survive
 * minification, and bare imports of a prebuilt-bundle entry; the GUI bundle check audits what gui-bundle.ts inlines.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  AUDITED_LOCKS,
  auditCounts,
  auditProblems,
  bundledSignatures,
  embeddedGuiHash,
  guiBundleProblems,
  fileProblems,
  installedDistProblems,
  installedProblems,
  forbiddenImports,
  PACKED_WORKSPACES,
  parseModes,
  shippedProblems,
  // @ts-expect-error untyped repo script
} from '../../../scripts/audit-shipped.mjs';
import { PKG_ROOT } from './helpers.js';

const REPO = path.resolve(PKG_ROOT, '..', '..');

describe('audit-shipped in a-gnomon: modes and scope', () => {
  it('modes are --root, --gui and --installed; no flag is --root --gui; anything else (the old --dist) is refused', () => {
    expect(parseModes([])).toEqual({ modes: ['root', 'gui'] });
    expect(parseModes(['--root', '--gui'])).toEqual({ modes: ['root', 'gui'] });
    expect(parseModes(['--installed'])).toEqual({ modes: ['installed'] });
    expect(parseModes(['--dist']).error).toContain('unknown argument --dist');
    expect(() => shippedProblems({ modes: ['dist'] })).toThrow(/unknown mode dist/);
  });

  it('audits only this repo: the root lock, and a fresh install of the packed gnomon (no paradigm package)', () => {
    expect([...AUDITED_LOCKS]).toEqual(['.']);
    expect([...PACKED_WORKSPACES]).toEqual(['packages/gnomon']);
    const src = readFileSync(path.join(REPO, 'scripts', 'audit-shipped.mjs'), 'utf8');
    expect(src).not.toMatch(/packages\/(paradigm|sentinel|warpline|premise|purpose|portal)\b/);
    expect(src).not.toMatch(/record-bundle-inputs/);
  });
});

describe('audit-shipped: bundled third-party signatures', () => {
  it('finds minimatch by its GLOBSTAR symbol and path-scurry by its error strings, minified or not', () => {
    expect(bundledSignatures('var Nn=Symbol("globstar **");so.GLOBSTAR=Nn;')).toEqual(['minimatch']);
    expect(bundledSignatures("export const GLOBSTAR = Symbol('globstar **');")).toEqual(['minimatch']);
    expect(bundledSignatures('dV=Symbol("PathScurry setAsCwd")')).toEqual(['path-scurry (glob)']);
    expect(bundledSignatures('throw new TypeError("must provide nocase setting to PathScurryBase ctor")')).toEqual(['path-scurry (glob)']);
  });

  it('ignores first-party code that merely mentions GLOBSTAR (a placeholder in a glob-to-regex helper)', () => {
    const own = 'let e=n.replace(/\\*\\*/g,"{{GLOBSTAR}}").replace(/\\{\\{GLOBSTAR\\}\\}/g,".*");import{minimatch}from"minimatch";';
    expect(bundledSignatures(own)).toEqual([]);
    expect(fileProblems('dist/chunk.js', own)).toEqual([]);
  });
});

describe('audit-shipped: forbidden imports', () => {
  it("flags glob's prebuilt root in static, dynamic, require and side-effect form", () => {
    for (const t of ['import{glob}from"glob";', "import { glob } from 'glob';", 'await import("glob")', "require('glob')", 'import"glob";', 'var g=__require("glob");', 'x=__require ( "glob" )']) {
      expect(forbiddenImports(t).map((f: { specifier: string }) => f.specifier), t).toEqual(['glob']);
    }
  });

  it('allows glob/raw and unrelated names', () => {
    for (const t of ['import{glob}from"glob/raw";', 'await import("glob/raw")', '__require("glob/raw")', 'import x from"globby";', 'const glob = "glob";', 'from"@x/glob"', 'myrequire("glob")']) {
      expect(forbiddenImports(t), t).toEqual([]);
    }
  });

  it('names the file and the fix', () => {
    expect(fileProblems('dist/a.js', 'import{glob}from"glob";Symbol("globstar **")')).toEqual([
      'dist/a.js: inlines minimatch; keep it external in tsup.config.ts and declare it as a dependency',
      "dist/a.js: imports 'glob', a prebuilt bundle npm audit can't see into; import 'glob/raw'",
    ]);
  });
});

describe('audit-shipped: npm audit output', () => {
  const meta = (v: Record<string, number>) => JSON.stringify({ metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, ...v } } });

  it('passes 0 and reports a count by severity otherwise', () => {
    expect(auditProblems('root', meta({ total: 0 }))).toEqual([]);
    expect(auditProblems('root', meta({ critical: 1, high: 3, moderate: 4, total: 8 }))).toEqual(['root: npm audit --omit=dev reports 8 (1 critical, 3 high, 4 moderate)']);
  });

  it('fails closed on output without counts', () => {
    expect(() => auditCounts('{"error":{"code":"ENOLOCK"}}')).toThrow(/metadata/);
  });
});

describe('audit-shipped: the Gnomon GUI bundle (dev-only lock entries, audited anyway)', () => {
  const PIN = `sha256:${'a'.repeat(64)}`;
  const record = {
    hash: PIN,
    packages: [
      { name: 'nanoid', version: '3.3.11', lockKey: 'node_modules/nanoid' },
      { name: 'react', version: '19.3.1', lockKey: 'packages/gnomon-gui/node_modules/react' },
    ],
  };
  const lock = { packages: { 'node_modules/nanoid': { version: '3.3.11', dev: true }, 'packages/gnomon-gui/node_modules/react': { version: '19.3.1', dev: true } } };
  const advisory = { source: 1, title: 'nanoid: loops with negative size', url: 'https://github.com/advisories/GHSA-28wg-ghj8-5hjv' };
  // the shape of a real `npm audit --json` entry
  const audit = (vulnerabilities: Record<string, unknown>) => ({ vulnerabilities, metadata: { vulnerabilities: { total: Object.keys(vulnerabilities).length } } });

  it('fails every direct advisory against an inlined package, dev or not', () => {
    const problems = guiBundleProblems({ record, embeddedHash: PIN, lock, audit: audit({ nanoid: { severity: 'high', via: [advisory], nodes: ['node_modules/nanoid'] } }) });
    expect(problems).toEqual(['gui bundle inlines nanoid@3.3.11 (node_modules/nanoid): high: nanoid: loops with negative size https://github.com/advisories/GHSA-28wg-ghj8-5hjv']);
  });

  it('ignores an advisory against a copy the bundle does not inline, and a package that only depends on a vulnerable one', () => {
    const v = audit({
      nanoid: { severity: 'high', via: [advisory], nodes: ['node_modules/postcss/node_modules/nanoid'] },
      react: { severity: 'moderate', via: ['scheduler'], nodes: ['packages/gnomon-gui/node_modules/react'] },
    });
    expect(guiBundleProblems({ record, embeddedHash: PIN, lock, audit: v })).toEqual([]);
  });

  it('fails a record that is not for the pinned bundle, an empty one, and a version the lock does not resolve', () => {
    const other = `sha256:${'d'.repeat(64)}`;
    expect(guiBundleProblems({ record, embeddedHash: other, lock, audit: audit({}) })[0]).toContain(`pins ${other}`);
    expect(guiBundleProblems({ record: { hash: 'x', packages: [] }, embeddedHash: 'x', lock, audit: audit({}) })[0]).toContain('no packages recorded');
    // no pin on either side is not a match
    for (const pin of [null, undefined, '', 'sha256:', 'sha256:xyz', `md5:${'a'.repeat(64)}`]) {
      expect(guiBundleProblems({ record: { ...record, hash: pin as unknown as string }, embeddedHash: pin, lock, audit: audit({}) })[0], String(pin)).toContain('no GUI_BUNDLE_HASH pin');
    }
    const stale = { packages: { ...lock.packages, 'node_modules/nanoid': { version: '3.3.20', dev: true } } };
    expect(guiBundleProblems({ record, embeddedHash: PIN, lock: stale, audit: audit({}) })[0]).toContain('package-lock.json has 3.3.20');
  });

  it('reads the pin from a generated gui-bundle.ts', () => {
    expect(embeddedGuiHash('export const GUI_BUNDLE_HASH = "sha256:0123";\n')).toBe('sha256:0123');
    expect(embeddedGuiHash('nothing here')).toBeNull();
  });
});

describe('Aegis F2.6: --installed audits what ships, in every shipped folder', () => {
  it('scans every folder of an installed @a-company package (dist, launcher, gnomon-mods), never nested node_modules', () => {
    const app = mkdtempSync(path.join(os.tmpdir(), 'audit-shipped-app-'));
    try {
      const pkg = path.join(app, 'node_modules', '@a-company', 'gnomon');
      const put = (rel: string, text: string): void => {
        mkdirSync(path.dirname(path.join(pkg, rel)), { recursive: true });
        writeFileSync(path.join(pkg, rel), text);
      };
      put('dist/index.js', 'export {};\n');
      put('launcher/launch.js', 'import{glob}from"glob";\n');
      put('gnomon-mods/workshop/model.mjs', 'const g=Symbol("globstar **");\n');
      put('seam.cjs', 'require("glob")\n');
      put('node_modules/dep/index.js', 'import{glob}from"glob";\n');
      const problems: string[] = installedDistProblems(app);
      expect(problems.some((p) => p.startsWith('installed node_modules/@a-company/gnomon/launcher/launch.js: imports \'glob\''))).toBe(true);
      expect(problems.some((p) => p.startsWith('installed node_modules/@a-company/gnomon/gnomon-mods/workshop/model.mjs: inlines minimatch'))).toBe(true);
      expect(problems.some((p) => p.startsWith('installed node_modules/@a-company/gnomon/seam.cjs'))).toBe(true);
      expect(problems.some((p) => p.includes('/node_modules/dep/'))).toBe(false);
      expect(problems.some((p) => p.includes('dist/index.js'))).toBe(false);
    } finally {
      rmSync(app, { recursive: true, force: true });
    }
  });

  it('from the gate, a failed gnomon pack is a problem: the audit never falls back to a pack the gate did not gate', () => {
    expect(installedProblems(REPO, { tarballs: { gnomon: null, platforms: [] } })).toEqual(['fresh-install audit: no gated @a-company/gnomon tarball to install (its pack failed; see above)']);
    expect(shippedProblems({ root: REPO, modes: ['installed'], tarballs: { gnomon: null, platforms: [] } })).toEqual(['fresh-install audit: no gated @a-company/gnomon tarball to install (its pack failed; see above)']);
  });
});

/**
 * #gnomon-npm-packaging (T-2026-10-21-030, TD-2026-10-21-758; 8.0 M3): the published Gnomon packages stay in
 * lockstep (scripts/sync-gnomon-versions.mjs), and the published manifests carry nothing unpublished.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error -- a plain .mjs script, no declarations
import * as sync from '../../../scripts/sync-gnomon-versions.mjs';
import { PKG_ROOT } from './helpers.js';

const REPO = path.resolve(PKG_ROOT, '..', '..');
const read = (rel: string): Record<string, any> => JSON.parse(readFileSync(path.join(REPO, rel), 'utf8'));
const ARCHES = ['arm64'] as const; // Apple silicon only in 8.0 (TD-2026-10-22-310)

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A copy of just the two package.json files the lockstep covers (paradigm's pin lives in a-paradigm since the split). */
function fixtureRepo(): string {
  const d = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gnomon-lockstep-')));
  dirs.push(d);
  for (const p of ['gnomon', 'gnomon-darwin-arm64']) {
    mkdirSync(path.join(d, 'packages', p), { recursive: true });
    cpSync(path.join(REPO, 'packages', p, 'package.json'), path.join(d, 'packages', p, 'package.json'));
  }
  return d;
}

describe('gnomon version lockstep', () => {
  it('the repo is in lockstep (run node scripts/sync-gnomon-versions.mjs to fix)', () => {
    expect(sync.gnomonVersionDrift()).toEqual([]);
  });

  it('a drifted platform version or optional dep fails, and the sync fixes both', () => {
    const d = fixtureRepo();
    const edit = (p: string, f: (j: Record<string, any>) => void): void => {
      const file = path.join(d, 'packages', p, 'package.json');
      const j = JSON.parse(readFileSync(file, 'utf8'));
      f(j);
      writeFileSync(file, JSON.stringify(j, null, 2));
    };
    edit('gnomon-darwin-arm64', (j) => (j.version = '7.9.9'));
    edit('gnomon', (j) => (j.optionalDependencies['@a-company/gnomon-darwin-arm64'] = '^8.0.0'));
    const drift = sync.gnomonVersionDrift(d).map((x: { field: string }) => x.field).sort();
    expect(drift).toEqual(['optionalDependencies.@a-company/gnomon-darwin-arm64', 'version']);
    expect(sync.syncGnomonVersions(d)).toHaveLength(2);
    expect(sync.gnomonVersionDrift(d)).toEqual([]);
    const want = read('packages/gnomon/package.json').version;
    expect(JSON.parse(readFileSync(path.join(d, 'packages', 'gnomon-darwin-arm64', 'package.json'), 'utf8')).version).toBe(want);
  });

  it('the lockstep reads no paradigm package (a-gnomon has none)', () => {
    expect(existsSync(path.join(REPO, 'packages', 'paradigm'))).toBe(false);
    expect(existsSync(path.join(REPO, 'packages', 'paradigm-mcp'))).toBe(false);
    expect(readFileSync(path.join(REPO, 'scripts', 'sync-gnomon-versions.mjs'), 'utf8')).not.toMatch(/'paradigm(-mcp)?'/);
  });
});

describe('Apple silicon only in 8.0 (TD-2026-10-22-310)', () => {
  it('the lockstep covers arm64 only, and there is no x64 platform package in the repo', () => {
    expect(sync.ARCHES).toEqual(['arm64']);
    expect(existsSync(path.join(REPO, 'packages', 'gnomon-darwin-x64'))).toBe(false);
  });

  it('an x64 optional dependency is drift, and the sync removes it', () => {
    const d = fixtureRepo();
    const file = path.join(d, 'packages', 'gnomon', 'package.json');
    const j = JSON.parse(readFileSync(file, 'utf8'));
    j.optionalDependencies['@a-company/gnomon-darwin-x64'] = j.version;
    writeFileSync(file, JSON.stringify(j, null, 2));
    expect(sync.gnomonVersionDrift(d)).toEqual([{ file, field: 'optionalDependencies.@a-company/gnomon-darwin-x64', have: j.version, want: undefined }]);
    sync.syncGnomonVersions(d);
    expect(JSON.parse(readFileSync(file, 'utf8')).optionalDependencies).toEqual({ '@a-company/gnomon-darwin-arm64': j.version });
    expect(sync.gnomonVersionDrift(d)).toEqual([]);
  });
});

describe('published manifests (no unpublished dependency reaches a user)', () => {
  const gnomon = read('packages/gnomon/package.json');

  it('@a-company/gnomon is public, its one bin is the launcher, ships dist, the first-party mods, the launcher and seam.json, and depends on nothing but the platform packages', () => {
    expect(gnomon.private).toBeUndefined();
    expect(gnomon.publishConfig?.access).toBe('public');
    expect(gnomon.bin).toEqual({ gnomon: 'launcher/launch.js' }); // the launcher, never the kernel (T-2026-12-08-004; sec-01.test.ts binProblems)
    expect(gnomon.files).toEqual(['dist', 'gnomon-mods', 'launcher', 'seam.json']);
    expect(gnomon.dependencies).toBeUndefined();
    expect(Object.keys(gnomon.optionalDependencies).sort()).toEqual(ARCHES.map((a) => `@a-company/gnomon-darwin-${a}`));
    // every workspace dep is a devDependency, bundled by tsup (fence.test.ts proves dist has no bare import)
    for (const k of Object.keys(gnomon.devDependencies ?? {})) if (k.startsWith('@a-company/')) expect(k).toBe('@a-company/gnomon-contracts');
  });

  // the platform packages' own manifest and tarball checks live in G-SEC-01 (test/sec-01.test.ts; Aegis M3 medium 4)

  it('the platform packages stay out of the root workspaces (os/cpu would make npm install fail on the other arch)', () => {
    expect(read('package.json').workspaces).toContain('!packages/gnomon-darwin-*');
  });
});

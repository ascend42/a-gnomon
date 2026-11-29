/**
 * #release-darwin step 11 and #release-temp-dirs (T-2026-11-29-004): the founder's rule that a new release keeps only
 * the exact previous build in packages/gnomon/release/, and that a release run leaves no $TMPDIR dir behind, on
 * success or failure. The prune decision is a pure function of the folder's names.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error -- a plain .mjs script, no declarations
import * as rel from '../scripts/release-darwin.mjs';
// @ts-expect-error -- a plain .mjs script, no declarations
import * as td from '../scripts/temp-dirs.mjs';

const TEMP_DIRS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'temp-dirs.mjs');
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tmp(): string {
  const d = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gnomon-prune-test-')));
  dirs.push(d);
  return d;
}
const pair = (v: string, arch = 'arm64'): string[] => [`Gnomon-${v}-darwin-${arch}.zip`, `Gnomon-${v}-darwin-${arch}.zip.sha256`];
const prune = (names: string[], version: string, arch = 'arm64'): string[] => rel.releaseZipsToPrune(names, { version, arch }) as string[];

describe('#release-darwin releaseZipsToPrune', () => {
  it('keeps the current and the exact previous version, deletes every older one with its .sha256', () => {
    const names = [...pair('8.0.0'), ...pair('8.1.0'), ...pair('8.2.1'), ...pair('8.2.2')];
    expect(prune(names, '8.2.2')).toEqual([...pair('8.0.0'), ...pair('8.1.0')].sort());
  });

  it('keeps everything when there is no older version than the previous one', () => {
    expect(prune([...pair('8.2.1'), ...pair('8.2.2')], '8.2.2')).toEqual([]);
    expect(prune(pair('8.2.2'), '8.2.2')).toEqual([]);
  });

  it('deletes an older .sha256 whose zip is already gone, and a zip whose .sha256 is gone', () => {
    const names = ['Gnomon-8.0.0-darwin-arm64.zip.sha256', 'Gnomon-8.1.0-darwin-arm64.zip', ...pair('8.2.1'), ...pair('8.2.2')];
    expect(prune(names, '8.2.2')).toEqual(['Gnomon-8.0.0-darwin-arm64.zip.sha256', 'Gnomon-8.1.0-darwin-arm64.zip']);
  });

  it('prunes only the released arch: other arches are left for their own run', () => {
    const names = [...pair('8.0.0'), ...pair('8.2.1'), ...pair('8.2.2'), ...pair('7.0.0', 'x64'), ...pair('8.0.0', 'x64'), ...pair('8.2.2', 'x64')];
    expect(prune(names, '8.2.2', 'arm64')).toEqual(pair('8.0.0'));
    expect(prune(names, '8.2.2', 'x64')).toEqual(pair('7.0.0', 'x64'));
  });

  it('orders by semver, not by string: 8.10.0 is newer than 8.9.0', () => {
    const names = [...pair('8.2.0'), ...pair('8.9.0'), ...pair('8.10.0')];
    expect(prune(names, '8.10.0')).toEqual(pair('8.2.0'));
    // the previous of 8.11.0 is 8.10.0, not 8.9.0 (a string sort would keep 8.9.0)
    expect(prune([...pair('8.9.0'), ...pair('8.10.0'), ...pair('8.11.0')], '8.11.0')).toEqual(pair('8.9.0'));
    expect(rel.compareSemver('8.10.0', '8.9.0')).toBe(1);
    expect(rel.compareSemver('8.9.0', '8.10.0')).toBe(-1);
    expect(rel.compareSemver('10.0.0', '9.99.99')).toBe(1);
    // a prerelease is below its release; numeric identifiers compare as numbers
    expect(rel.compareSemver('8.3.0-rc.2', '8.3.0')).toBe(-1);
    expect(rel.compareSemver('8.3.0-rc.10', '8.3.0-rc.2')).toBe(1);
    expect(prune([...pair('8.2.2'), ...pair('8.3.0-rc.1'), ...pair('8.3.0')], '8.3.0')).toEqual(pair('8.2.2'));
  });

  it('never deletes a version newer than the one released (an older version rebuilt)', () => {
    expect(prune([...pair('8.0.0'), ...pair('8.1.0'), ...pair('8.2.1'), ...pair('8.3.0')], '8.2.1')).toEqual(pair('8.0.0'));
  });

  it('leaves unrelated files alone', () => {
    const names = ['Gnomon.app', 'notes.txt', 'Gnomon-8.0.0-darwin-arm64.zip.bak', 'Gnomon-old-darwin-arm64.zip', 'gnomon-8.0.0-darwin-arm64.zip', 'Gnomon-8.0.0-linux-arm64.zip', ...pair('8.2.1'), ...pair('8.2.2')];
    expect(prune(names, '8.2.2')).toEqual([]);
  });

  it('pruneOldReleases deletes exactly the decided files, logs each, and skips a directory of the same name', () => {
    const d = tmp();
    for (const n of [...pair('8.0.0'), ...pair('8.2.1'), ...pair('8.2.2'), ...pair('8.0.0', 'x64'), 'notes.txt']) writeFileSync(path.join(d, n), 'x');
    const logged: string[] = [];
    const deleted = rel.pruneOldReleases(d, { version: '8.2.2', arch: 'arm64', log: (m: string) => logged.push(m) }) as string[];
    expect(deleted).toEqual(pair('8.0.0').map((n) => path.join(d, n)));
    expect(logged).toEqual(deleted.map((p) => `removed old build ${p}`));
    expect(readdirSync(d).sort()).toEqual([...pair('8.2.1'), ...pair('8.2.2'), ...pair('8.0.0', 'x64'), 'notes.txt'].sort());
  });
});

describe('#release-temp-dirs', () => {
  it('withTempDir removes its dir when the body throws', async () => {
    let seen = '';
    await expect(
      td.withTempDir('gnomon-prune-test-td-', (dir: string) => {
        seen = dir;
        writeFileSync(path.join(dir, 'f'), 'x');
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(seen).not.toBe('');
    expect(existsSync(seen)).toBe(false);
    expect(td.liveTempDirs()).not.toContain(seen);
  });

  it('a process that throws, or exits through process.exit (a fail() skips finally), leaves none of its dirs', () => {
    for (const end of ["throw new Error('boom')", 'process.exit(1)']) {
      const scratch = tmp();
      const code = `const t = await import(${JSON.stringify(pathToFileURL(TEMP_DIRS).href)}); const a = t.makeTempDir('gnomon-x-'); t.makeTempDir('gnomon-y-'); require('node:fs').writeFileSync(a + '/f', 'x'); process.stdout.write(a); ${end};`;
      // TMPDIR points os.tmpdir() at the scratch dir, so "nothing left" is checked on exactly this run's dirs
      const r = spawnSync(process.execPath, ['--input-type=commonjs', '-e', `(async () => { ${code} })().catch((e) => { process.exitCode = 1; throw e; })`], { encoding: 'utf8', env: { ...process.env, TMPDIR: scratch, TEMP: scratch, TMP: scratch } });
      expect(r.status, r.stderr).toBe(1);
      expect(r.stdout).toContain('gnomon-x-');
      expect(readdirSync(scratch)).toEqual([]);
    }
  });

  it('removes only the dirs it made, never a look-alike', () => {
    const scratch = tmp();
    const other = path.join(scratch, 'gnomon-build-sea-someone-else');
    writeFileSync(path.join(scratch, 'keep'), 'x');
    const code = `const t = await import(${JSON.stringify(pathToFileURL(TEMP_DIRS).href)}); require('node:fs').mkdirSync(${JSON.stringify(other)}); t.makeTempDir('gnomon-build-sea-');`;
    const r = spawnSync(process.execPath, ['--input-type=commonjs', '-e', `(async () => { ${code} })()`], { encoding: 'utf8', env: { ...process.env, TMPDIR: scratch, TEMP: scratch, TMP: scratch } });
    expect(r.status, r.stderr).toBe(0);
    expect(readdirSync(scratch).sort()).toEqual(['gnomon-build-sea-someone-else', 'keep']);
  });
});

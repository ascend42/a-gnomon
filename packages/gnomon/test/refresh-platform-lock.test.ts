/**
 * scripts/refresh-platform-lock.mjs (8.0.2): a versionless lock placeholder for a published platform package makes
 * every npm ci crash with "Invalid Version:". Only those placeholders are found; real entries and other packages stay.
 * 8.2.5: `--check --if-published` (checkPlatformLock / platformLockProblems) fails a placeholder or a stale version,
 * but only for a platform version already on npm (between a version bump and the publish the placeholder is
 * legitimate); a registry error fails.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { PKG_ROOT } from './helpers.js';
// @ts-expect-error untyped repo script
import { checkPlatformLock, platformPlaceholders } from '../../../scripts/refresh-platform-lock.mjs';
// @ts-expect-error untyped repo script
import { platformLockProblems } from '../../../scripts/release.mjs';

const NAME = '@a-company/gnomon-darwin-arm64';
const platforms = [{ name: NAME, version: '8.2.5' }];
const KEY = 'packages/gnomon/node_modules/@a-company/gnomon-darwin-arm64';
const lockWith = (entries: Record<string, unknown>) => ({ packages: { '': { name: 'paradigm' }, 'node_modules/fsevents': { optional: true }, ...entries } });
const RESOLVED = `https://registry.npmjs.org/${NAME}/-/gnomon-darwin-arm64-8.2.5.tgz`;
const INTEGRITY = `sha512-${'A'.repeat(86)}==`;
const entry = (o: Record<string, unknown> = {}) => ({ version: '8.2.5', resolved: RESOLVED, integrity: INTEGRITY, optional: true, ...o });
const good = lockWith({ [`node_modules/${NAME}`]: entry() });
const published = () => true;

describe('refresh-platform-lock', () => {
  it('finds versionless gnomon-darwin placeholders at any depth, nothing else', () => {
    const lock = {
      packages: {
        '': { name: 'paradigm' },
        'packages/gnomon/node_modules/@a-company/gnomon-darwin-arm64': { optional: true },
        'node_modules/@a-company/gnomon-darwin-x64': { optional: true },
        'node_modules/@a-company/gnomon-darwin-arm64': { version: '8.0.2', optional: true },
        'node_modules/fsevents': { optional: true },
        'node_modules/@a-company/gnomon': { link: true },
      },
    };
    expect(platformPlaceholders(lock).sort()).toEqual([
      'node_modules/@a-company/gnomon-darwin-x64',
      'packages/gnomon/node_modules/@a-company/gnomon-darwin-arm64',
    ]);
  });

  it('fails a stale version of a published platform package, and names the repair', () => {
    const problems: string[] = platformLockProblems({ lock: lockWith({ [`node_modules/${NAME}`]: entry({ version: '8.2.4' }) }), platforms, hasVersion: published });
    expect(problems.some((p) => p.includes('is 8.2.4, not 8.2.5'))).toBe(true);
    expect(problems.at(-1)).toContain('refresh-platform-lock.mjs');
  });

  it('fails a placeholder at any depth, and a published package with no lock entry', () => {
    const placeholder: string[] = platformLockProblems({ lock: lockWith({ [`node_modules/${NAME}`]: entry(), [KEY]: { optional: true } }), platforms, hasVersion: published });
    expect(placeholder.some((p) => p.includes(KEY) && p.includes('versionless placeholder'))).toBe(true);
    const missing: string[] = platformLockProblems({ lock: lockWith({}), platforms, hasVersion: published });
    expect(missing.some((p) => p.includes(`no entry for ${NAME}`))).toBe(true);
  });

  it('passes a lock at the platform version', () => {
    expect(platformLockProblems({ lock: good, platforms, hasVersion: published })).toEqual([]);
  });

  it('Aegis F2.3: fails an entry with no sha512 integrity, or resolved anywhere but the registry tarball path', () => {
    const at = (o: Record<string, unknown>): string[] => platformLockProblems({ lock: lockWith({ [`node_modules/${NAME}`]: entry(o) }), platforms, hasVersion: published });
    expect(at({ integrity: undefined }).join('\n')).toMatch(/integrity is \(missing\), not a sha512 SRI string/);
    expect(at({ integrity: 'sha1-abc' }).join('\n')).toMatch(/integrity is sha1-abc, not a sha512/);
    expect(at({ resolved: undefined }).join('\n')).toContain(`resolved is (missing), not ${RESOLVED}`);
    expect(at({})).toEqual([]);
    // Aegis re-review: pinned exactly, so another tarball under the package's own registry folder fails too
    expect(at({ resolved: `https://registry.npmjs.org/${NAME}/-/gnomon-darwin-arm64-8.2.4.tgz` }).join('\n')).toContain(`not ${RESOLVED}`);
    expect(at({ resolved: `https://registry.npmjs.org/${NAME}/-/evil.tgz` }).length).toBeGreaterThan(0);
    expect(at({ resolved: `${RESOLVED}?x=1` }).length).toBeGreaterThan(0);
    expect(at({ resolved: 'https://evil.example/@a-company/gnomon-darwin-arm64/-/x.tgz' }).length).toBeGreaterThan(0);
    expect(at({ resolved: 'https://registry.npmjs.org/@a-company/gnomon-darwin-x64/-/gnomon-darwin-x64-8.2.5.tgz' }).length).toBeGreaterThan(0);
  });

  it('Aegis F2.3: with integrityOf, the lock integrity must equal the registry dist.integrity; an error asking fails closed', () => {
    const asked: string[] = [];
    expect(platformLockProblems({ lock: good, platforms, hasVersion: published, integrityOf: (n: string, v: string) => (asked.push(`${n}@${v}`), INTEGRITY) })).toEqual([]);
    expect(asked).toEqual([`${NAME}@8.2.5`]);
    const other = `sha512-${'B'.repeat(86)}==`;
    expect(platformLockProblems({ lock: good, platforms, hasVersion: published, integrityOf: () => other }).join('\n')).toContain(`is not the registry's dist.integrity ${other}`);
    const failed: string[] = platformLockProblems({ lock: good, platforms, hasVersion: published, integrityOf: () => { throw new Error('E500'); } });
    expect(failed.some((p) => p.includes('cannot read its dist.integrity') && p.includes('E500'))).toBe(true);
  });

  describe('--if-published with a stubbed registry', () => {
    const stale = lockWith({ [`node_modules/${NAME}`]: { optional: true } });

    it('published: the placeholder fails', () => {
      const asked: string[] = [];
      const problems: string[] = platformLockProblems({ lock: stale, platforms, hasVersion: (n: string, v: string) => (asked.push(`${n}@${v}`), true) });
      expect(problems.length).toBeGreaterThan(0);
      expect(asked).toEqual([`${NAME}@8.2.5`]);
    });

    it('not published yet: the placeholder is legitimate (between bump and publish)', () => {
      expect(platformLockProblems({ lock: stale, platforms, hasVersion: () => false })).toEqual([]);
    });

    it('registry error: fails closed, even on a good lock', () => {
      const problems: string[] = platformLockProblems({
        lock: good,
        platforms,
        hasVersion: () => {
          throw new Error('ETIMEDOUT');
        },
      });
      expect(problems.some((p) => p.includes('cannot confirm') && p.includes('ETIMEDOUT'))).toBe(true);
    });

    it('without ifPublished the registry is never asked', () => {
      const problems: string[] = platformLockProblems({ lock: stale, platforms, ifPublished: false, hasVersion: () => { throw new Error('asked'); } });
      expect(problems.some((p) => p.includes('versionless placeholder'))).toBe(true);
    });

    it('checkPlatformLock reads this checkout (platform package.json version) and uses the stubbed registry', () => {
      // the committed lock is right for this checkout once its platform version is on npm
      expect(checkPlatformLock({ hasVersion: () => false })).toEqual([]);
      expect(checkPlatformLock({ lock: stale, hasVersion: published }).length).toBeGreaterThan(0);
    });
  });

  it('Aegis F2.4: CI runs the lock check before npm ci (a placeholder crashes the install), with no install needed', () => {
    const wf = readFileSync(path.join(PKG_ROOT, '..', '..', '.github', 'workflows', 'gnomon.yml'), 'utf8');
    const test = wf.slice(wf.indexOf('\n  test:\n'));
    const check = test.indexOf('run: node scripts/refresh-platform-lock.mjs --check --if-published');
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(test.indexOf('uses: ./.github/actions/install-deps'));
    expect(test.indexOf('uses: actions/setup-node@v4')).toBeLessThan(check);
    const imports = (f: string): string[] => [...readFileSync(path.join(PKG_ROOT, '..', '..', 'scripts', f), 'utf8').matchAll(/^import [^\n]* from '([^']+)';$/gm)].map((m) => m[1]);
    for (const f of ['refresh-platform-lock.mjs', 'release.mjs']) for (const spec of imports(f)) expect(spec === './release.mjs' || spec.startsWith('node:'), `${f} imports ${spec}`).toBe(true);
  });
});

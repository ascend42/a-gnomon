/**
 * scripts/refresh-platform-lock.mjs (8.0.2): a versionless lock placeholder for a published platform package makes
 * every npm ci crash with "Invalid Version:". Only those placeholders are found; real entries and other packages stay.
 * 8.2.5: `--check --if-published` (checkPlatformLock / platformLockProblems) fails a placeholder or a stale version,
 * but only for a platform version already on npm (between a version bump and the publish the placeholder is
 * legitimate); a registry error fails.
 */
import { describe, it, expect } from 'vitest';
// @ts-expect-error untyped repo script
import { checkPlatformLock, platformPlaceholders } from '../../../scripts/refresh-platform-lock.mjs';
// @ts-expect-error untyped repo script
import { platformLockProblems } from '../../../scripts/release.mjs';

const NAME = '@a-company/gnomon-darwin-arm64';
const platforms = [{ name: NAME, version: '8.2.5' }];
const KEY = 'packages/gnomon/node_modules/@a-company/gnomon-darwin-arm64';
const lockWith = (entries: Record<string, unknown>) => ({ packages: { '': { name: 'paradigm' }, 'node_modules/fsevents': { optional: true }, ...entries } });
const good = lockWith({ [`node_modules/${NAME}`]: { version: '8.2.5', optional: true } });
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
    const problems: string[] = platformLockProblems({ lock: lockWith({ [`node_modules/${NAME}`]: { version: '8.2.4', optional: true } }), platforms, hasVersion: published });
    expect(problems.some((p) => p.includes('is 8.2.4, not 8.2.5'))).toBe(true);
    expect(problems.at(-1)).toContain('refresh-platform-lock.mjs');
  });

  it('fails a placeholder at any depth, and a published package with no lock entry', () => {
    const placeholder: string[] = platformLockProblems({ lock: lockWith({ [`node_modules/${NAME}`]: { version: '8.2.5' }, [KEY]: { optional: true } }), platforms, hasVersion: published });
    expect(placeholder.some((p) => p.includes(KEY) && p.includes('versionless placeholder'))).toBe(true);
    const missing: string[] = platformLockProblems({ lock: lockWith({}), platforms, hasVersion: published });
    expect(missing.some((p) => p.includes(`no entry for ${NAME}`))).toBe(true);
  });

  it('passes a lock at the platform version', () => {
    expect(platformLockProblems({ lock: good, platforms, hasVersion: published })).toEqual([]);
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
});

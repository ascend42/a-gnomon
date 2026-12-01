/**
 * 8.2.4 chunk B0 (pure, every platform): PERSISTENCE_PATHS contains Aegis's whole list (rc files, ~/.gitconfig,
 * ~/.config/git, ~/.npmrc and the package-manager / fetch-tool configs) with the right match, and the session
 * profile version moved to 11 with it. Relative names only: no host path fixtures.
 */
import { describe, expect, it } from 'vitest';
import { PERSISTENCE_PATHS } from '../src/kernel/manifest/policy.js';
import { SESSION_PROFILE_VERSION } from '../src/platform/darwin/session-sbpl.js';
import { AEGIS_PERSISTENCE_LIST } from './persistence-list.js';

describe('PERSISTENCE_PATHS pins Aegis\'s list (8.2.4 B0)', () => {
  it('every entry of the list is write-denied with its match', () => {
    for (const want of AEGIS_PERSISTENCE_LIST) expect(PERSISTENCE_PATHS).toContainEqual(want);
  });
  it('entries are home-relative, unique and never the home itself', () => {
    const rels = PERSISTENCE_PATHS.map((p) => p.rel);
    expect(new Set(rels).size).toBe(rels.length);
    for (const r of rels) expect(r === '' || r.startsWith('/') || r.split('/').includes('..')).toBe(false);
  });
  it('the session profile moved to v11 with the list (v12 since: the 8.2.4 D4 guarded variant)', () => {
    expect(SESSION_PROFILE_VERSION).toBeGreaterThanOrEqual(11);
  });
});

/**
 * #app-link aliases (design §2.7, step 2d): the key file's posture, its single creation, the alias shape, and the
 * stability across a restart. Every test works in its own temporary home.
 */
// @gnomon-platform: darwin, linux
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { APP_ALIAS_PATTERN, APP_PROJECT_ALIAS_PATTERN } from '@a-company/gnomon-contracts';
import { AppAliasKeyError, AppAliases, APP_ALIAS_KEY_FILE, loadAppAliasKey } from '../src/kernel/apps/alias.js';

const homes: string[] = [];
function newHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-alias-'));
  fs.chmodSync(home, 0o700);
  homes.push(home);
  return home;
}
afterEach(() => {
  for (const h of homes.splice(0)) fs.rmSync(h, { recursive: true, force: true });
});

describe('#app-link alias key', () => {
  it('is created once, 32 bytes, 0600 in a 0700 keys directory, and a second load reads the same bytes', () => {
    const home = newHome();
    const first = loadAppAliasKey(home);
    expect(first.length).toBe(32);
    const file = path.join(home, 'keys', APP_ALIAS_KEY_FILE);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.join(home, 'keys')).mode & 0o777).toBe(0o700);
    const second = loadAppAliasKey(home);
    expect(second.equals(first)).toBe(true);
    expect(fs.readdirSync(path.join(home, 'keys')).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('refuses a key file that is open to others', () => {
    const home = newHome();
    loadAppAliasKey(home);
    const file = path.join(home, 'keys', APP_ALIAS_KEY_FILE);
    fs.chmodSync(file, 0o644);
    expect(() => loadAppAliasKey(home)).toThrow(AppAliasKeyError);
    try {
      loadAppAliasKey(home);
    } catch (e) {
      expect((e as AppAliasKeyError).reason).toBe('mode');
    }
  });

  it('refuses a key file of the wrong size, and never replaces it', () => {
    const home = newHome();
    loadAppAliasKey(home);
    const file = path.join(home, 'keys', APP_ALIAS_KEY_FILE);
    fs.writeFileSync(file, Buffer.alloc(16, 1));
    try {
      loadAppAliasKey(home);
      throw new Error('expected a refusal');
    } catch (e) {
      expect((e as AppAliasKeyError).reason).toBe('size');
    }
    expect(fs.readFileSync(file).length).toBe(16);
  });
});

describe('#app-link alias values', () => {
  const key = Buffer.alloc(32, 9);
  const app = () => new AppAliases(key, 'ABCDE12345', 'com.example.app');

  it('a session alias and a project alias match APP_ALIAS_PATTERN', () => {
    expect(app().sessionAlias('ses-1')).toMatch(APP_ALIAS_PATTERN);
    expect(app().projectAlias('repo-1')).toMatch(APP_PROJECT_ALIAS_PATTERN);
    expect(app().projectAlias('repo-1')).toMatch(/^p_/);
    expect(app().sessionAlias('ses-1')).toHaveLength(28);
  });

  it('is stable for one key, team and identifier, and differs for each of them', () => {
    expect(app().sessionAlias('ses-1')).toBe(app().sessionAlias('ses-1'));
    expect(app().sessionAlias('ses-1')).not.toBe(app().sessionAlias('ses-2'));
    expect(app().sessionAlias('ses-1')).not.toBe(new AppAliases(Buffer.alloc(32, 8), 'ABCDE12345', 'com.example.app').sessionAlias('ses-1'));
    expect(app().sessionAlias('ses-1')).not.toBe(new AppAliases(key, 'ZZZZZ99999', 'com.example.app').sessionAlias('ses-1'));
    expect(app().sessionAlias('ses-1')).not.toBe(new AppAliases(key, 'ABCDE12345', 'com.example.other').sessionAlias('ses-1'));
  });

  it('keeps the session and project namespaces apart for one real id', () => {
    expect(app().sessionAlias('same')).not.toBe(app().projectAlias('same'));
  });

  it('gives the same alias after a restart, which reads the key from disk again', () => {
    const home = newHome();
    const before = new AppAliases(loadAppAliasKey(home), 'ABCDE12345', 'com.example.app').sessionAlias('ses-9');
    const after = new AppAliases(loadAppAliasKey(home), 'ABCDE12345', 'com.example.app').sessionAlias('ses-9');
    expect(after).toBe(before);
  });

  it('refuses a key of the wrong length, a bad team and a bad identifier', () => {
    expect(() => new AppAliases(Buffer.alloc(31), 'ABCDE12345', 'com.example.app')).toThrow(TypeError);
    expect(() => new AppAliases(key, 'abcde12345', 'com.example.app')).toThrow(TypeError);
    expect(() => new AppAliases(key, 'ABCDE12345', 'bad identifier!')).toThrow(TypeError);
  });
});

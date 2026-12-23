/**
 * #manifest-loader path spellings (src/kernel/manifest/path-spelling.ts), the pure half: the darwin rules asked for by
 * name, so they run on every POSIX platform. The file system's own answers are in test/deny-spellings-darwin.test.ts and
 * test/room-path-spellings-darwin.test.ts.
 */
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALIAS_MAX, aliasForms, foldName, placeUnknown } from '../src/kernel/manifest/path-spelling.js';
import { Footprints, relUnderRoots } from '../src/kernel/room/footprint.js';
import { deniedWrite } from '../src/kernel/supervisor/permission.js';

const DATA = '/System/Volumes/Data';

describe('alias prefixes', () => {
  it('come off one at a time and every form is kept; another platform keeps the path as it is', () => {
    expect(aliasForms('/a/b', 'darwin')).toEqual({ forms: ['/a/b'], over: false });
    expect(aliasForms(`/.nofollow${DATA}/a/b`, 'darwin')).toEqual({ forms: [`/.nofollow${DATA}/a/b`, `${DATA}/a/b`, '/a/b'], over: false });
    expect(aliasForms(`/.resolve/1${DATA}/a`, 'darwin').forms).toEqual([`/.resolve/1${DATA}/a`, `${DATA}/a`, '/a']);
    // F9: a letter folds here as it does in a name
    expect(aliasForms('/\u017fystem/Volumes/Data/a', 'darwin').forms.at(-1)).toBe('/a');
    expect(aliasForms('/system/VOLUMES/data/a', 'darwin').forms.at(-1)).toBe('/a');
    // a name that only starts the same, or a prefix with nothing below it, is no alias
    for (const p of ['/System/Volumes/Data2/a', '/System/Volumes/Data', '/.nofollowed/a', '/x/.nofollow/a', '/.resolve/a']) expect(aliasForms(p, 'darwin').forms, p).toEqual([p]);
    for (const os of ['linux', 'win32']) expect(aliasForms(`${DATA}/a`, os)).toEqual({ forms: [`${DATA}/a`], over: false });
  });

  it('more than ALIAS_MAX of them, and a file by inode under any of them, is a place nobody can tell', () => {
    expect(placeUnknown(`${'/.nofollow'.repeat(ALIAS_MAX)}/a`, 'darwin')).toBe(false);
    expect(placeUnknown(`${'/.nofollow'.repeat(ALIAS_MAX + 1)}/a`, 'darwin')).toBe(true);
    for (const pre of ['', '/.nofollow', '/.resolve/1', DATA, `/.nofollow${DATA}`]) expect(placeUnknown(`${pre}/.vol/16777234/99/x`, 'darwin'), pre).toBe(true);
    expect(placeUnknown('/a/.vol/1/2', 'darwin')).toBe(false);
    expect(placeUnknown('/.vol/1/2', 'linux')).toBe(false);
  });

  it('F3: a prefix repeated a million times costs one short walk', () => {
    const p = `${'/.nofollow'.repeat(1_000_000)}/a`;
    const t = performance.now();
    expect(aliasForms(p, 'darwin')).toMatchObject({ over: true });
    expect(aliasForms(p, 'darwin').forms).toHaveLength(ALIAS_MAX + 1);
    expect(placeUnknown(p, 'darwin')).toBe(true);
    expect(performance.now() - t).toBeLessThan(1000);
  });
});

describe.skipIf(path.sep !== '/')('F2: a folder that stands under a prefix, with no plain twin (POSIX paths)', () => {
  const repo = `${DATA}/only-there/repo`;
  const roots = [{ root: repo, lane: { kind: 'main' as const } }];
  it('is found through a second prefix in front of it: the lease\'s place and the policy deny', () => {
    for (const pre of ['', '/.nofollow', '/.resolve/1']) expect(relUnderRoots(`${pre}${repo}/shared/x`, roots, 'darwin'), pre).toEqual({ rel: 'shared/x', lane: { kind: 'main' } });
    // the plain path is not that folder's, and is not said to be
    expect(relUnderRoots('/only-there/repo/shared/x', roots, 'darwin')).toBeNull();
    const deny = [{ path: `${repo}/.claude`, match: 'subpath' as const, class: 'settings' as const }];
    expect(deniedWrite(`/.nofollow${repo}/.claude/x`, deny, 'darwin')).toEqual(deny[0]);
    expect(deniedWrite(`/.nofollow${repo}/notes.md`, deny, 'darwin')).toBeNull();
  });
  it('the deepest root over all the forms wins', () => {
    const both = [{ root: '/', prefix: 'top' }, { root: '/u/repo' }];
    expect(relUnderRoots(`${DATA}/u/repo/a`, both, 'darwin')).toEqual({ rel: 'a' });
  });
  it('a path over the bound, or by inode, has no place: relOf throws, which the gate takes as a failed check', () => {
    const f = new Footprints({ kernelPrincipal: 'k', platform: 'darwin' });
    f.track('s', roots);
    expect(f.relOf('s', `/.nofollow${repo}/a`)).toMatchObject({ rel: 'a' });
    for (const p of [`${'/.nofollow'.repeat(ALIAS_MAX + 1)}${repo}/a`, '/.nofollow/.vol/1/2/a']) expect(() => f.relOf('s', p), p).toThrow(/no text says/);
  });
});

describe('names', () => {
  it('fold as APFS compares them, and a prefix of a name stays a prefix whatever accent follows it', () => {
    for (const [a, b] of [['\u017fsh', 'ssh'], ['\u00df', 'SS'], ['con\ufb01g', 'config'], ['caf\u00e9', 'CAFE\u0301'], ['\u212a', 'k'], ['\u03c2', '\u03a3']] as const) expect(foldName(a), a).toBe(foldName(b));
    for (const [a, b] of [['\u0131', 'i'], ['\u0130', 'i']] as const) expect(foldName(a), a).not.toBe(foldName(b));
    for (const x of ['CLAUDE\u0301.md', 'CLAUD\u00c9.md']) expect(foldName(x).startsWith(foldName('CLAUDE'))).toBe(true);
  });
});

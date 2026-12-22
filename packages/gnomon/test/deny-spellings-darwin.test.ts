// @gnomon-platform: darwin
/**
 * #supervisor `deniedWrite` against the REAL session policy (buildSessionPolicy) on the real macOS file system
 * (T-2026-12-22-007): a file the policy never lets a session write is denied under every spelling that opens it, and
 * its ordinary neighbour is not. Each spelling is first proven by a write through it, where one can be made.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildSessionPolicy, type PolicyPath } from '../src/kernel/manifest/policy.js';
import { composePermission, deniedWrite, writeForms } from '../src/kernel/supervisor/permission.js';
import { sessionWorld, type SessionWorld } from './session-helpers.js';

let w: SessionWorld;
let deny: readonly PolicyPath[];
let cwd = '';
let home = '';
let folds = false;
beforeAll(() => {
  w = sessionWorld();
  cwd = fs.realpathSync(w.cwd);
  home = fs.realpathSync(w.userHome);
  for (const d of [path.join(cwd, '.claude'), path.join(cwd, '.git'), path.join(cwd, 'sub'), path.join(cwd, '.gnomon', 'worktrees', 'w1')]) fs.mkdirSync(d, { recursive: true });
  deny = buildSessionPolicy({ home: w.home, cwd: w.cwd, userClaudeDir: path.join(w.userHome, '.claude'), userHome: w.userHome, managedSettingsPaths: [], linkedFolders: [], endpointPort: null, kernelWorktrees: true, memorySubtree: w.cwd }).denyWrite;
  fs.writeFileSync(path.join(cwd, 'sub', 'probe'), '');
  folds = fs.existsSync(path.join(cwd, 'sub', 'PROBE'));
});
afterAll(() => w?.cleanup());

const says = (p: string): string => (deniedWrite(p, deny) === null ? 'passes' : 'denied');
const inode = (p: string): string => {
  const st = fs.statSync(p, { bigint: true });
  return `/.vol/${st.dev}/${st.ino}`;
};
/** Does a write through `other` land in `plain`? Whatever was made is taken away again. */
function opens(plain: string, other: string): boolean {
  const made = fs.mkdirSync(path.dirname(plain), { recursive: true });
  fs.writeFileSync(plain, 'before');
  try {
    fs.writeFileSync(other, 'after');
  } catch {
    /* it opens nothing */
  }
  const hit = fs.readFileSync(plain, 'utf8') === 'after';
  fs.rmSync(plain);
  if (made !== undefined) fs.rmSync(made, { recursive: true });
  return hit;
}

describe('deniedWrite under another spelling (real session policy, real files)', () => {
  it('every alias of the repo: the settings file is denied, the note beside it passes as its plain path does', () => {
    const table: unknown[] = [];
    const roots: Array<[string, string]> = [
      ['plain', cwd],
      ['/System/Volumes/Data', `/System/Volumes/Data${cwd}`],
      ['long s in System', `/\u017fystem/Volumes/Data${cwd}`],
      ['/.nofollow', `/.nofollow${cwd}`],
      ['/.nofollow, then the data volume', `/.nofollow/System/Volumes/Data${cwd}`],
    ];
    for (const [what, root] of roots) table.push([what, opens(path.join(cwd, '.claude', 'settings.json'), path.join(root, '.claude', 'settings.json')), says(path.join(root, '.claude', 'settings.json')), says(path.join(root, 'sub', 'CLAUDE.md')), says(path.join(root, 'sub', '.git')), says(path.join(root, 'notes.md'))]);
    expect(table).toEqual(roots.map(([what]) => [what, true, 'denied', 'denied', 'denied', 'passes']));
    // a policy written over an alias root denies the plain path (both sides are taken apart)
    const viaData = deny.map((d) => ({ ...d, path: `/System/Volumes/Data${d.path}` }));
    expect(deniedWrite(path.join(cwd, '.claude', 'settings.json'), viaData)).not.toBeNull();
    expect(deniedWrite(path.join(cwd, 'notes.md'), viaData)).toBeNull();
  });

  it('a file by inode, one behind /.resolve and one behind more prefixes than the kernel takes off: denied outright, whatever it is', () => {
    const vol = inode(cwd);
    expect(opens(path.join(cwd, '.claude', 'settings.json'), `${vol}/.claude/settings.json`)).toBe(true);
    for (const root of [vol, `/.nofollow${vol}`, `/.resolve/1${vol}`, `/.resolve/1${cwd}`, `${'/.nofollow'.repeat(5)}${cwd}`]) for (const f of ['.claude/settings.json', 'notes.md']) expect([root, f, says(`${root}/${f}`)]).toEqual([root, f, 'denied']);
    // with no entry at all it is still a denial
    expect(deniedWrite(`${vol}/notes.md`, [])).toMatchObject({ class: 'settings' });
  });

  it('a link into an alias or to an inode is judged by what it names', () => {
    fs.symlinkSync(`/System/Volumes/Data${cwd}/.claude`, path.join(cwd, 'sub', 'to-claude'));
    fs.symlinkSync(`/System/Volumes/Data${cwd}/sub`, path.join(cwd, 'to-sub'));
    fs.symlinkSync(`${inode(cwd)}/x`, path.join(cwd, 'to-inode'));
    expect([says(path.join(cwd, 'sub', 'to-claude', 'settings.json')), says(path.join(cwd, 'to-sub', 'a.txt')), says(path.join(cwd, 'to-inode'))]).toEqual(['denied', 'passes', 'denied']);
    for (const l of ['sub/to-claude', 'to-sub', 'to-inode']) fs.rmSync(path.join(cwd, l));
  });

  it('a denied name in other letters, with no such file yet: denied, by its plain path and through the data volume', ({ skip }) => {
    if (!folds) skip('the temp folder is on a case-sensitive volume: there are no second spellings');
    const NAMES: ReadonlyArray<readonly [string, string, string]> = [
      [home, '.zshrc', '.z\u017fhrc'],
      [home, '.bash_profile', '.ba\u017fh_profile'],
      [home, '.ssh/config', '.\u017f\u017fh/config'],
      [home, '.ssh/config', '.\u00dfh/config'],
      [home, '.config/git/config', '.con\ufb01g/git/config'],
      [cwd, '.git/hooks/pre-commit', '.git/hook\u017f/pre-commit'],
      [cwd, '.git/config', '.git/con\ufb01g'],
      [cwd, '.claude/settings.json', '.claude/\u017fettings.json'],
      [cwd, '.gnomon/worktrees/w1/.mcp.json', '.gnomon/worktrees/w1/.mcp.j\u017fon'],
    ];
    const seen = NAMES.map(([root, name, other]) => {
      const absent = [says(path.join(root, other)), says(`/System/Volumes/Data${path.join(root, other)}`)];
      const made = fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
      const same = opens(path.join(root, name), path.join(root, other));
      if (made !== undefined) fs.rmSync(made, { recursive: true });
      return [other, same, ...absent];
    });
    expect(seen).toEqual(NAMES.map(([, , other]) => [other, true, 'denied', 'denied']));
  });

  it('ordinary neighbours still pass, by either path', () => {
    for (const [root, name] of [[cwd, 'notes.md'], [cwd, 'stra\u00dfe.md'], [cwd, '.gitignore2'], [cwd, 'sub/settings.json'], [cwd, '.gnomon/worktrees/w1/a.txt'], [cwd, 'cla\u0131de.md'], [home, '.zshrc2'], [home, '\u017fsh/config'], [home, 'notes/config']] as const) {
      for (const pre of ['', '/System/Volumes/Data', '/.nofollow']) expect([pre, name, says(`${pre}${path.join(root, name)}`)]).toEqual([pre, name, 'passes']);
    }
  });

  it('F2, F3: the room\'s forms hold every step between a path and its plainest, and stop at the bound', () => {
    const under = '/System/Volumes/Data/only-there/repo/shared/x';
    expect(writeForms('Write', { file_path: `/.nofollow${under}` }, '/')).toEqual(expect.arrayContaining([`/.nofollow${under}`, under, '/only-there/repo/shared/x']));
    const t = performance.now();
    expect(writeForms('Write', { file_path: `${'/.nofollow'.repeat(200_000)}/x` }, '/')!.length).toBeLessThan(20);
    expect(performance.now() - t).toBeLessThan(5000);
  });

  it('the request gets the outright deny, never a card', () => {
    const ask = (file: string) => composePermission({ requestId: 'r', toolName: 'Write', toolUseId: null, input: { file_path: file, content: 'x' } }, { repo: cwd, cwd, denyWrite: deny });
    for (const p of [`/System/Volumes/Data${cwd}/.claude/settings.json`, `/.nofollow${cwd}/.claude/settings.json`, `${inode(cwd)}/notes.md`, path.join(home, '.z\u017fhrc')]) expect(ask(p), p).toMatchObject({ kind: 'auto-deny', why: 'deny-write' });
    expect(ask(`/System/Volumes/Data${cwd}/notes.md`).kind).toBe('card');
  });
});

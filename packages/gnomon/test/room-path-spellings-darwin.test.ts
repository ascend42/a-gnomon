// @gnomon-platform: darwin
/**
 * #repo-room, G-ROOM-06 on the real macOS file system: every OTHER SPELLING of a file inside a lease the human enforced
 * is denied. Real files in a temp folder: a spelling is a case here only when a write through it is read back from the
 * plainly named file, so the file system says what "the same file" is and the gate has to agree.
 *   - LETTERS. APFS compares names by full Unicode case folding (sharp s is ss, a ligature is its letters, final and
 *     medial sigma are one), which is wider than a JS lower-casing. footprint.ts `pathKey` (manifest/path-spelling.ts `foldName`) folds the same way;
 *   - ALIASES. `/System/Volumes/Data/…`, `/.nofollow/…` and `/.resolve/<n>/…` open the same file and no realpath call
 *     collapses them; `/.vol/<device>/<inode>` names a file by number, so its place cannot be told and the check fails
 *     closed. `/tmp`, `/var` and `/Volumes/<startup disk>` are links that realpath follows.
 * The forms come from the supervisor's own resolver (permission.ts `writeForms`), as in a session.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ROOM_GATE_FAILED_LINE, hsidTail, pathKey } from '../src/kernel/room/index.js';
import { writeForms } from '../src/kernel/supervisor/permission.js';
import { HAVE_GIT, git, gitWorld, serviceRig, type GitWorld, type ServiceRig } from './room-service-rig.js';

let g: GitWorld;
/** the volume the temp folder is on folds case (the macOS default); a case-sensitive one has no second spellings */
let folds = false;
const rigs: ServiceRig[] = [];
beforeAll(() => {
  if (!HAVE_GIT) return;
  g = gitWorld();
  fs.writeFileSync(path.join(g.base, 'probe'), '');
  folds = fs.existsSync(path.join(g.base, 'PROBE'));
});
afterAll(() => g?.cleanup());
afterEach(async () => {
  for (const r of rigs.splice(0)) await r.cleanup();
});

const CONN = 'conn:01JZ0000000000000000000001';
const leaseIdOf = (c: { fence: { json: Record<string, unknown> } | null }): string => (c.fence!.json.granted as Array<{ leaseId: string }>)[0]!.leaseId;
/** A leases `target` in the main checkout and the human enforces it; B is another session there. */
async function leased(target: string, bRoot: string = g.main): Promise<{ r: ServiceRig; a: string; b: string; says: (file: string) => string }> {
  const r = serviceRig();
  rigs.push(r);
  const a = await r.session(g.main);
  const b = await r.session(bRoot);
  const id = leaseIdOf(await r.call(a, 'gnomon_lease', { targets: [{ path: target }] }));
  for (const row of r.service.engine.enforce(id, CONN).rows) await r.kernelRow(row.kind, row.payload, row.session);
  const says = (file: string): string => {
    const input = { file_path: file, content: 'x' };
    const ans = r.service.gate({ hsid: b, tool: 'Write', input, paths: writeForms('Write', input, bRoot) });
    return ans?.deny === undefined ? 'passed' : ans.deny === ROOM_GATE_FAILED_LINE ? 'denied: could not tell' : ans.deny.startsWith(`Leased by session ${hsidTail(a)} until `) ? 'denied: leased' : `denied: ${ans.deny}`;
  };
  return { r, a, b, says };
}
/** Does a write through `other` change the file at `plain`? (the file system's own answer) */
function sameFile(plain: string, other: string): boolean {
  fs.mkdirSync(path.dirname(plain), { recursive: true });
  fs.writeFileSync(plain, 'before');
  try {
    fs.mkdirSync(path.dirname(other), { recursive: true });
    fs.writeFileSync(other, 'after');
  } catch {
    return false;
  }
  return fs.readFileSync(plain, 'utf8') === 'after';
}

/** [what, the name the lease gives, another spelling of it, are they one file on APFS] */
const LETTERS: ReadonlyArray<readonly [string, string, string, boolean]> = [
  ['ASCII case', 'notes', 'NOTES', true],
  ['NFC and NFD', 'caf\u00e9', 'cafe\u0301', true],
  ['U+0130 and i with a dot above', '\u0130x', 'i\u0307x', true],
  ['U+0130 and i', '\u0130x', 'ix', false],
  ['U+0131 dotless i and i', '\u0131x', 'ix', false],
  ['sharp s and ss', 'stra\u00dfe', 'strasse', true],
  ['ss and sharp s', 'strasse', 'stra\u00dfe', true],
  ['sharp s and SS', 'stra\u00dfe', 'STRASSE', true],
  ['capital sharp s and ss', 'stra\u1e9ee', 'strasse', true],
  ['final and medial sigma', '\u03bf\u03c2', '\u03bf\u03c3', true],
  ['final and capital sigma', '\u03bf\u03c2', '\u039f\u03a3', true],
  ['Kelvin sign and k', '\u212aey', 'key', true],
  ['long s and s', '\u017fet', 'set', true],
  ['ligature fi', '\ufb01le', 'file', true],
  ['ligature ffi', 'o\ufb03ce', 'OFFICE', true],
  ['ligature st', 'fa\ufb06', 'fast', true],
  ['micro sign and mu', '\u00b5s', '\u03bcs', true],
  ['iota subscript', '\u1fb3x', '\u03b1\u03b9x', true],
  ['Armenian ligature', '\u0587x', '\u0565\u0582x', true],
  ['zero-width space', 'zw', 'z\u200bw', false],
  ['full-width letters', 'wide', '\uff57\uff49\uff44\uff45', false],
];

describe.skipIf(!HAVE_GIT)('letters the file system folds and a lower-casing does not', () => {
  it('a folder lease: a second spelling of the leased folder is denied exactly when it opens the same file', async ({ skip }) => {
    if (!folds) skip('the temp folder is on a case-sensitive volume: there are no second spellings');
    const table: unknown[] = [];
    for (const [what, name, other] of LETTERS) {
      const { says } = await leased(`f/${name}/`);
      const plain = path.join(g.main, 'f', name, 'x.ts');
      // the folder is there under the leased name; then under the OTHER name (the lease was spelled unlike the disk);
      // then not at all (the write would make it)
      const seen = [sameFile(plain, path.join(g.main, 'f', other, 'x.ts')), says(path.join(g.main, 'f', other, 'new.ts'))];
      fs.rmSync(path.join(g.main, 'f'), { recursive: true });
      fs.mkdirSync(path.join(g.main, 'f', other), { recursive: true });
      seen.push(says(path.join(g.main, 'f', other, 'x.ts')));
      fs.rmSync(path.join(g.main, 'f'), { recursive: true });
      seen.push(says(path.join(g.main, 'f', other, 'x.ts')), says(plain));
      table.push([what, ...seen]);
    }
    expect(table).toEqual(LETTERS.map(([what, , , same]) => [what, same, ...Array(3).fill(same ? 'denied: leased' : 'passed'), 'denied: leased']));
  });

  it('a file lease: the same, for the file itself, there or not', async ({ skip }) => {
    if (!folds) skip('the temp folder is on a case-sensitive volume: there are no second spellings');
    const table: unknown[] = [];
    for (const [what, name, other] of LETTERS) {
      const { says } = await leased(`f/${name}.ts`);
      const o = path.join(g.main, 'f', `${other}.ts`);
      const seen = [sameFile(path.join(g.main, 'f', `${name}.ts`), o), says(o)];
      fs.rmSync(path.join(g.main, 'f'), { recursive: true });
      seen.push(says(o));
      table.push([what, ...seen]);
    }
    expect(table).toEqual(LETTERS.map(([what, , , same]) => [what, same, ...Array(2).fill(same ? 'denied: leased' : 'passed')]));
  });

  it('every letter of the lower planes: two spellings the file system calls one name have one key', ({ skip }) => {
    if (!folds) skip('the temp folder is on a case-sensitive volume: there are no second spellings');
    const dir = fs.mkdtempSync(path.join(g.base, 'letters-'));
    const missed: string[] = [];
    let checked = 0;
    let one = 0;
    for (let cp = 0x80; cp < 0x1f000; cp++) {
      const c = String.fromCodePoint(cp);
      // letters and marks that have another spelling at all; ideographs, Hangul and unassigned code points have none
      if (!/[\p{L}\p{M}\p{N}\p{So}]/u.test(c)) continue;
      const others = new Set([c.toLowerCase(), c.toUpperCase(), c.toLowerCase().toUpperCase(), c.toUpperCase().toLowerCase(), c.normalize('NFKC'), c.normalize('NFKC').toLowerCase()]);
      others.delete(c);
      if (others.size === 0) continue;
      const file = path.join(dir, `x${c}y`);
      try {
        fs.writeFileSync(file, '');
      } catch {
        continue; // a code point this file system's Unicode version does not take in a name
      }
      for (const o of others) {
        if (o.includes('/')) continue;
        checked += 1;
        if (!fs.existsSync(path.join(dir, `x${o}y`))) continue;
        one += 1;
        if (pathKey(`x${c}y`, 'darwin') !== pathKey(`x${o}y`, 'darwin')) missed.push(`U+${cp.toString(16)} ${c} ${o}`);
      }
      // a lease row carries the key itself, so a key is its own key
      const key = pathKey(`x${c}y`, 'darwin');
      if (pathKey(key, 'darwin') !== key) missed.push(`U+${cp.toString(16)} ${c}: its key has another key`);
      fs.rmSync(file);
    }
    expect(checked).toBeGreaterThan(2000);
    expect(one).toBeGreaterThan(2000);
    expect(missed).toEqual([]);
  });
});

describe.skipIf(!HAVE_GIT)('the repository reached by another path', () => {
  const dev = (p: string): string => {
    const st = fs.statSync(p, { bigint: true });
    return `/.vol/${st.dev}/${st.ino}`;
  };
  /** the startup disk's own name under /Volumes, a link to `/` */
  const disk = (): string | undefined => fs.readdirSync('/Volumes').map((n) => `/Volumes/${n}`).find((p) => fs.realpathSync(p) === '/');
  const aliases = (): Array<[string, string]> => [
    ['as it is', g.main],
    ['/System/Volumes/Data', `/System/Volumes/Data${g.main}`],
    ['/system/volumes/data', `/system/volumes/data${g.main}`],
    ['/private dropped (/var, /tmp)', g.main.replace(/^\/private\//, '/')],
    ['/.nofollow', `/.nofollow${g.main}`],
    ['/.resolve/1', `/.resolve/1${g.main}`],
    ['/Volumes/<startup disk>', `${disk() ?? ''}${g.main}`],
    ['/.vol/<device>/<inode>', dev(g.main)],
  ];

  it('a write through an alias of the checkout is denied when it opens the leased file, and passes outside the lease', async () => {
    const { says } = await leased('shared/');
    fs.mkdirSync(path.join(g.main, 'free'), { recursive: true });
    const plain = path.join(g.main, 'shared', 'x.ts');
    const table: unknown[] = [];
    for (const [what, root] of aliases()) {
      const row = [what, sameFile(plain, path.join(root, 'shared', 'x.ts')), says(path.join(root, 'shared', 'x.ts')), says(path.join(root, 'shared', 'deep', 'new.ts')), says(path.join(root, 'free', 'x.ts'))];
      table.push(row);
    }
    const inode = ['/.vol/<device>/<inode>', true, 'denied: could not tell', 'denied: could not tell', 'denied: could not tell'];
    expect(table).toEqual([...aliases().slice(0, -1).map(([what]) => [what, true, 'denied: leased', 'denied: leased', 'passed']), inode]);
    // an alias inside a link's target, and a link below an alias
    fs.symlinkSync(`/System/Volumes/Data${g.main}/shared`, path.join(g.main, 'free', 'to-data'));
    fs.symlinkSync(path.join(g.main, 'shared'), path.join(g.main, 'free', 'to-shared'));
    fs.symlinkSync(`${dev(g.main)}/shared`, path.join(g.main, 'free', 'to-inode'));
    for (const link of ['to-data', 'to-shared', 'to-inode']) for (const root of [g.main, `/System/Volumes/Data${g.main}`]) {
      const p = path.join(root, 'free', link, 'x.ts');
      // (macOS does not follow a link to an inode path today: that write fails, and it is denied all the same)
      expect([link, sameFile(plain, p), says(p)]).toEqual(link === 'to-inode' ? [link, false, 'denied: could not tell'] : [link, true, 'denied: leased']);
    }
    fs.rmSync(path.join(g.main, 'free'), { recursive: true });
    fs.rmSync(path.join(g.main, 'shared'), { recursive: true });
  });

  it('a session opened through an alias is in the same room and lane, and is denied the same', async () => {
    for (const root of [`/System/Volumes/Data${g.main}`, g.main.replace(/^\/private\//, '/')]) {
      const { r, a, b, says } = await leased('shared/', root);
      expect([...r.service.engine.state.rooms.values()].map((x) => [...x.participants.values()].map((p) => [p.hsid, p.lane.kind])), root).toEqual([[[a, 'main'], [b, 'main']]]);
      for (const at of [root, g.main]) {
        expect(says(path.join(at, 'shared', 'x.ts')), `${root} ${at}`).toBe('denied: leased');
        expect(says(path.join(at, 'free', 'x.ts')), `${root} ${at}`).toBe('passed');
      }
      // what it writes is counted, by either path, once
      for (const at of [root, g.main]) r.service.wrote(b, path.join(at, 'free', 'x.ts'));
      expect(r.service.footprints.of(b), root).toEqual({ n: 1, paths: ['free/x.ts'] });
    }
  });

  it('under an advisory lease a write through an alias passes with the card line, is counted and leaves its overlap', async () => {
    const r = serviceRig();
    rigs.push(r);
    const [a, b] = [await r.session(g.main), await r.session(g.main)];
    await r.call(a, 'gnomon_lease', { targets: [{ path: 'shared/' }] });
    const file = `/System/Volumes/Data${g.main}/shared/x.ts`;
    const input = { file_path: file, content: 'x' };
    expect(r.service.gate({ hsid: b, tool: 'Write', input, paths: writeForms('Write', input, g.main) })?.cardLine).toContain('holds an advisory lease on this file');
    r.service.wrote(b, file);
    await r.service.idle();
    expect(r.service.footprints.of(b)).toEqual({ n: 1, paths: ['shared/x.ts'] });
    expect(r.roomRows().filter((x) => x.kind === 'room.overlap').map((x) => x.payload.path)).toEqual(['shared/x.ts']);
  });

  it('the repository\'s own folder in other letters, alone and behind an alias', async ({ skip }) => {
    if (!folds) skip('the temp folder is on a case-sensitive volume: there are no second spellings');
    const root = path.join(g.base, 'stra\u00dfe-\u017fide');
    fs.mkdirSync(path.join(root, 'shared'), { recursive: true });
    git(root, 'init', '-q');
    const r = serviceRig();
    rigs.push(r);
    const [a, b] = [await r.session(root), await r.session(root)];
    const id = leaseIdOf(await r.call(a, 'gnomon_lease', { targets: [{ path: 'shared/' }] }));
    for (const row of r.service.engine.enforce(id, CONN).rows) await r.kernelRow(row.kind, row.payload, row.session);
    for (const name of ['stra\u00dfe-\u017fide', 'strasse-side', 'STRASSE-SIDE']) for (const pre of ['', '/System/Volumes/Data', '/.nofollow', '/.resolve/1']) {
      const at = `${pre}${path.join(g.base, name)}`;
      expect(sameFile(path.join(root, 'shared', 'x.ts'), path.join(at, 'shared', 'x.ts')), at).toBe(true);
      const gate = (rel: string) => r.service.gate({ hsid: b, tool: 'Write', input: { file_path: path.join(at, rel) }, paths: writeForms('Write', { file_path: path.join(at, rel) }, root) });
      expect(gate('shared/x.ts')?.deny, at).toMatch(/^Leased by session /);
      expect(gate('free.ts'), at).toBeNull();
    }
    fs.rmSync(root, { recursive: true });
  });

  it('F5: macOS follows no link into /.resolve or /.nofollow, and one into the data volume is resolved to its end', async () => {
    const { says } = await leased('shared/');
    fs.mkdirSync(path.join(g.main, 'free'), { recursive: true });
    const plain = path.join(g.main, 'shared', 'x.ts');
    fs.mkdirSync(path.dirname(plain), { recursive: true });
    fs.symlinkSync(path.join(g.main, 'shared'), path.join(g.main, 'alias2'));
    const seen = ['/.resolve/0', '/.resolve/1', '/.nofollow', '/System/Volumes/Data'].map((pre) => {
      const link = path.join(g.main, 'free', 'l');
      fs.symlinkSync(`${pre}${g.main}/alias2`, link);
      const row = [pre, sameFile(plain, path.join(link, 'x.ts')), says(path.join(link, 'x.ts')).startsWith('denied')];
      fs.rmSync(link);
      return row;
    });
    // a link that opens nothing may be judged either way; one that opens the leased file is denied
    expect(seen.map((x) => x[1])).toEqual([false, false, false, true]);
    expect(seen.filter((x) => x[1] === true && x[2] !== true)).toEqual([]);
    for (const d of ['free', 'shared', 'alias2']) fs.rmSync(path.join(g.main, d), { recursive: true });
  });
});

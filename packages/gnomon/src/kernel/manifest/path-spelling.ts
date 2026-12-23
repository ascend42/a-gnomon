/**
 * @symbol #manifest-loader
 *
 * #manifest-loader path spellings: the other ways macOS lets a path be written for the same file. The one folding and
 * the one alias helper for every deny that compares paths: the session policy's (supervisor/permission.ts
 * `deniedWrite`) and the room's leases (room/footprint.ts, spec §3.10, G-ROOM-06).
 *
 * LETTERS. APFS compares names by full Unicode case folding, which is wider than a lower-casing (`foldName`).
 *
 * ALIASES. Paths that open a file by another name and that no realpath call collapses:
 *   /System/Volumes/Data/<path>   the data volume's own mount point: `/Users`, `/private` and the rest are firmlinks
 *                                 into it, which realpath does not follow back;
 *   /.nofollow/<path>, /.resolve/<n>/<path>   the file system's lookup flags, written as a path;
 *   /.vol/<device>/<inode>[/<path>]   a file by number: no text says where it is.
 * The first three are undone as text, ONE PREFIX AT A TIME (`aliasForms`), and every form in between is judged: a folder
 * can stand under a prefix with no plain twin. macOS itself opens at most two in a row (a lookup flag, then the data
 * volume). For the last, and for more prefixes than ALIAS_MAX, nobody can say which file it is (`placeUnknown`): a
 * check that asks has failed, and that is never "under no root".
 */
import * as fs from 'node:fs';

/** The most prefixes taken off one path. */
export const ALIAS_MAX = 4;
// sticky, so a path of any length is walked once; `u` so that a letter folds here as it does in a name (U+017F is s)
const PREFIX = /\/(?:System\/Volumes\/Data|\.nofollow|\.resolve\/[^/]+)(?=\/)/iuy;

/** An absolute path as given, then with each alias prefix taken off in turn. `over`: more were there than ALIAS_MAX. Pure; off darwin the path alone. */
export function aliasForms(abs: string, platform: string = process.platform): { forms: string[]; over: boolean } {
  const forms = [abs];
  if (platform !== 'darwin') return { forms, over: false };
  for (let at = 0; ; at = PREFIX.lastIndex) {
    if (at > 0) forms.push(abs.slice(at));
    PREFIX.lastIndex = at;
    if (!PREFIX.test(abs)) return { forms, over: false };
    if (forms.length > ALIAS_MAX) return { forms, over: true };
  }
}

/** Does no text say where this path is: a file named by inode number, or more alias prefixes than are taken off? */
export function placeUnknown(abs: string, platform: string = process.platform): boolean {
  const { forms, over } = aliasForms(abs, platform);
  return over || (platform === 'darwin' && /^\/\.vol\//iu.test(forms.at(-1)!));
}

/** The plainest alias form of a file or folder that exists, taken only when both paths are one file on the disk. Never throws. */
export function unaliasedReal(real: string, platform: string = process.platform): string {
  for (const p of aliasForms(real, platform).forms.slice(1).reverse()) {
    try {
      const [a, b] = [fs.statSync(real, { bigint: true }), fs.statSync(p, { bigint: true })];
      if (a.dev === b.dev && a.ino === b.ino) return p;
    } catch {
      /* nothing there without the prefix */
    }
  }
  return real;
}

/**
 * Unicode full case folding, decomposed (NFD), as APFS compares names: `\u00df` is `ss`, a ligature is its letters, final
 * and medial sigma are one. Lower-casing alone is narrower, so a second spelling of a denied name would open the denied
 * file. The way up and down again reaches every such letter; the first way down is for the capital sharp s, and dotless
 * i, which goes up to a plain I and which the file system keeps apart, is left out of it.
 */
export function foldName(s: string): string {
  return s
    .normalize('NFD')
    .split('\u0131')
    .map((x) => x.toLowerCase().toUpperCase().toLowerCase())
    .join('\u0131')
    .replaceAll('\u03c2', '\u03c3')
    .normalize('NFD');
}

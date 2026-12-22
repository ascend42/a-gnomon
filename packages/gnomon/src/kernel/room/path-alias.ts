/**
 * @symbol #repo-room
 *
 * #repo-room path aliases (spec §3.10 "Lease semantics", G-ROOM-06): the macOS paths that open a file by another name
 * and that no realpath call collapses.
 *   /System/Volumes/Data/<path>   the data volume's own mount point: `/Users`, `/private` and the rest are firmlinks
 *                                 into it, which realpath does not follow back;
 *   /.nofollow/<path>, /.resolve/<n>/<path>   the file system's lookup flags, written as a path;
 *   /.vol/<device>/<inode>[/<path>]   a file by number: no text says where it is.
 * The first three are undone as text (`unaliased`). For the last the room has no answer, and a gate that asks must
 * treat that as a failed check (`isByInode`), never as "under no root".
 */
import * as fs from 'node:fs';

const PREFIX = /^\/(?:System\/Volumes\/Data|\.nofollow|\.resolve\/[^/]+)(?=\/)/i;

/** The path with every alias prefix taken off, or the same string: pure, and always the same string off darwin. */
export function unaliased(abs: string, platform: string = process.platform): string {
  let p = abs;
  if (platform === 'darwin') while (PREFIX.test(p)) p = p.replace(PREFIX, '');
  return p;
}

/** Does the path name its file by inode number? */
export function isByInode(abs: string, platform: string = process.platform): boolean {
  return platform === 'darwin' && /^\/\.vol\//i.test(unaliased(abs, platform));
}

/** `unaliased` for a folder that exists: taken only when both paths are one folder on the disk. Never throws. */
export function unaliasedReal(real: string): string {
  const p = unaliased(real);
  if (p === real) return real;
  try {
    const [a, b] = [fs.statSync(real, { bigint: true }), fs.statSync(p, { bigint: true })];
    return a.dev === b.dev && a.ino === b.ino ? p : real;
  } catch {
    return real;
  }
}

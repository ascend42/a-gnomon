/**
 * @symbol #work-check
 *
 * The `.vite-temp` cleaner of the darwin work-check profile (8.2.5 B3, Aegis 825 must-fix A; spec §15.5 work-check v4,
 * G-AWK-21, §A.2 vii). The profile's carve-out lets a run write `<nearest node_modules>/.vite-temp` and its direct
 * children, and a rename can still carry a populated dir there (a rename checks only its two paths). Node resolves a
 * bare specifier from `.vite-temp/<cfg>.mjs` through `.vite-temp/node_modules/` first, so a LATER, unsandboxed vitest
 * could load what a run left. The kernel therefore removes that `.vite-temp` before the spawn and again when the run
 * ends; vite recreates it on every run.
 *
 * No link is ever followed: the entry is lstat'd; a symlink (or any non-dir) is unlinked itself; a directory goes to
 * `/bin/rm -rf` (BSD fts, physical walk: it verifies each dir after entering it, so a symlink swapped in mid-walk is
 * removed, never traversed), with `/usr/bin/chflags -R 0` and `/bin/chmod -R u+rwx` (physical too) and a second `rm` when user
 * flags (uchg) or stripped modes a run set would block it. Returns whether the path is gone.
 */
import { spawnSync } from 'node:child_process';
import { lstatSync, unlinkSync } from 'node:fs';
import * as path from 'node:path';
import { WORK_CHECK_VITE_TEMP } from './work-check-sbpl.js';

const CLEAN_ENV = Object.freeze({ PATH: '/usr/bin:/bin', LANG: 'C' });

function gone(p: string): boolean {
  try {
    lstatSync(p);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

/** Remove `p` without following any link (see the header). True when nothing is left at `p`. */
export function removeTreeNoFollow(p: string): boolean {
  if (!path.isAbsolute(p)) return false;
  let st;
  try {
    st = lstatSync(p);
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT';
  }
  if (!st.isDirectory()) {
    try {
      unlinkSync(p);
    } catch {
      // a uchg file: clear the link's own flags (-h), then retry once
      spawnSync('/usr/bin/chflags', ['-h', '0', p], { env: CLEAN_ENV, stdio: 'ignore', timeout: 30_000 });
      try {
        unlinkSync(p);
      } catch {
        /* reported by the return */
      }
    }
    return gone(p);
  }
  const rm = (): void => {
    spawnSync('/bin/rm', ['-rf', '--', p], { env: CLEAN_ENV, stdio: 'ignore', timeout: 120_000 });
  };
  rm();
  if (!gone(p)) {
    // a run may have set user flags (uchg) or stripped a dir's modes: clear both (physical walks, links untouched)
    spawnSync('/usr/bin/chflags', ['-R', '-P', '0', p], { env: CLEAN_ENV, stdio: 'ignore', timeout: 120_000 });
    spawnSync('/bin/chmod', ['-R', '-P', 'u+rwx', p], { env: CLEAN_ENV, stdio: 'ignore', timeout: 120_000 });
    rm();
  }
  return gone(p);
}

/** The run's `.vite-temp`: `<nodeModulesReal>/.vite-temp`, removed with no link followed. True when it is gone. */
export function clearViteTemp(nodeModulesReal: string): boolean {
  return removeTreeNoFollow(path.join(nodeModulesReal, WORK_CHECK_VITE_TEMP));
}

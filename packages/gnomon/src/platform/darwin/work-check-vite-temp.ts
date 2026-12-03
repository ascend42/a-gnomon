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
 * removed, never traversed). When a run left something rm cannot remove, `/usr/bin/chflags -R -P 0` (user flags, uchg),
 * `/bin/chmod -R -P -N` (ACLs, e.g. `everyone deny delete,delete_child`, Aegis 825 final pass) and `/bin/chmod -R -P
 * u+rwx` (stripped modes) run, all physical, then a second `rm`. A non-dir gets `chflags -h 0` and `chmod -h -N`.
 *
 * Aegis 825 final pass (low): every tool runs ASYNC (spawn, awaited; never a spawnSync that holds the kernel's event
 * loop), with a bounded time each, and with `cwd` = the pinned parent and the RELATIVE operand (`.vite-temp`), so an
 * ancestor renamed away mid-clear cannot redirect the walk. (`chmod -N` takes no `--`: BSD chmod reads it as a file
 * there; the operand is a fixed relative name, never a dash.) Returns whether the path is gone.
 */
import { spawn } from 'node:child_process';
import { lstatSync, unlinkSync } from 'node:fs';
import * as path from 'node:path';
import { WORK_CHECK_VITE_TEMP } from './work-check-sbpl.js';

const CLEAN_ENV = Object.freeze({ PATH: '/usr/bin:/bin', LANG: 'C' });
/** each tool's bound (a huge tree a run left is refused at the next run, not waited on for minutes) */
export const VITE_TEMP_TOOL_TIMEOUT_MS = 30_000;

function gone(p: string): boolean {
  try {
    lstatSync(p);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

/** one fixed tool, argv only, clean env, cwd = the pinned parent; resolves when it ends (any outcome) */
function tool(cmd: string, args: readonly string[], cwd: string): Promise<void> {
  return new Promise((resolve) => {
    let c;
    try {
      c = spawn(cmd, [...args], { cwd, env: CLEAN_ENV, stdio: 'ignore', timeout: VITE_TEMP_TOOL_TIMEOUT_MS, killSignal: 'SIGKILL' });
    } catch {
      resolve();
      return;
    }
    c.once('error', () => resolve());
    c.once('close', () => resolve());
  });
}

/** Remove `p` without following any link (see the header). True when nothing is left at `p`. */
export async function removeTreeNoFollow(p: string): Promise<boolean> {
  if (!path.isAbsolute(p)) return false;
  const parent = path.dirname(p);
  const name = path.basename(p);
  if (name.startsWith('-') || name === '.' || name === '..') return false;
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
      // a uchg or ACL-denied file: clear the link's own flags and ACL (-h), then retry once
      await tool('/usr/bin/chflags', ['-h', '0', name], parent);
      await tool('/bin/chmod', ['-h', '-N', name], parent);
      try {
        unlinkSync(p);
      } catch {
        /* reported by the return */
      }
    }
    return gone(p);
  }
  const rm = (): Promise<void> => tool('/bin/rm', ['-rf', '--', name], parent);
  await rm();
  if (!gone(p)) {
    // a run may have set user flags (uchg), ACLs or stripped a dir's modes: clear all three (physical walks, links untouched)
    await tool('/usr/bin/chflags', ['-R', '-P', '0', name], parent);
    await tool('/bin/chmod', ['-R', '-P', '-N', name], parent);
    await tool('/bin/chmod', ['-R', '-P', 'u+rwx', name], parent);
    await rm();
  }
  return gone(p);
}

/** The run's `.vite-temp`: `<nodeModulesReal>/.vite-temp`, removed with no link followed. True when it is gone. */
export function clearViteTemp(nodeModulesReal: string): Promise<boolean> {
  return removeTreeNoFollow(path.join(nodeModulesReal, WORK_CHECK_VITE_TEMP));
}

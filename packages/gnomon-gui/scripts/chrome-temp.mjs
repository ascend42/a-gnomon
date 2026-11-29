// #gui-chrome-temp (DEV ONLY): where every real Chrome the GUI test harness starts keeps its files (T-2026-11-27-007).
//
// A Chrome writes more than its profile: on a Mac its `scoped_dir*` folders (a component extension unpacked at start,
// CRX_INSTALL) go to the system temp folder, and nothing removes them when the browser is killed. About 2,300 had
// piled up (about 1.2 GB) and one full-suite run failed with ENOSPC. So each harness process owns ONE run folder,
// `$TMPDIR/gnomon-chrome-run-<pid>-<random>/`, holding a mark that says so; every launch gets its own profile and its
// own temp folder inside it (TMPDIR, and MAC_CHROMIUM_TMPDIR, which is what Chrome reads on a Mac instead of
// TMPDIR); the run folder is removed when the process exits. At start the harness sweeps the run folders of earlier
// runs whose process is gone: ONLY folders that carry its mark, never another app's temp files.
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const RUN_PREFIX = 'gnomon-chrome-run-';
export const RUN_MARK = '.gnomon-chrome-run';
/** the mark's `tool`: a folder is the harness's own only when its mark says exactly this */
export const RUN_TOOL = 'gnomon-gui chrome harness';

/** true when a process with this pid is still running (EPERM: it is, under another user) */
export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === 'EPERM';
  }
}

/**
 * The folder is one this harness made, and its process is gone: the name has the prefix, it is a real folder (not a
 * link) owned by this user, and it holds the mark naming this tool, its own path and a pid that no longer runs.
 * Anything else (no mark, a mark that does not parse, another tool, another path, a live pid) is left alone.
 */
export function isOwnLeftover(dir, { alive = pidAlive } = {}) {
  if (!path.basename(dir).startsWith(RUN_PREFIX)) return false;
  let st;
  try {
    st = lstatSync(dir);
  } catch {
    return false;
  }
  if (!st.isDirectory() || st.isSymbolicLink()) return false;
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) return false;
  let mark;
  try {
    mark = JSON.parse(readFileSync(path.join(dir, RUN_MARK), 'utf8'));
  } catch {
    return false;
  }
  if (!mark || mark.tool !== RUN_TOOL || mark.root !== dir || !Number.isInteger(mark.pid)) return false;
  return !alive(mark.pid);
}

/** Remove the run folders of earlier runs that are provably this harness's and whose process is gone. The paths removed. */
export function sweepChromeLeftovers({ base = os.tmpdir(), alive = pidAlive } = {}) {
  const removed = [];
  let names = [];
  try {
    names = readdirSync(base);
  } catch {
    return removed;
  }
  for (const name of names) {
    if (!name.startsWith(RUN_PREFIX)) continue;
    const dir = path.join(base, name);
    if (!isOwnLeftover(dir, { alive })) continue;
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      removed.push(dir);
    } catch {
      /* a Chrome helper still writing it: the next run sweeps it */
    }
  }
  return removed;
}

let run = null;
let live = 0;
let swept = false;
const removeRun = (root) => {
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch {
    /* the next run's sweep removes it */
  }
};
process.once('exit', () => run && removeRun(run));

/**
 * This process's run folder: made and marked on first use (the first use of the process also sweeps earlier runs'
 * leftovers); removed when its last launch is disposed and, failing that, when the process exits. (A vitest worker
 * is killed, not exited: measured, its `exit` never ran. So the folder goes with its last launch, and what a killed
 * process leaves the next run's sweep takes.)
 */
export function chromeRunRoot() {
  if (run) return run;
  const base = os.tmpdir();
  if (!swept) {
    swept = true;
    sweepChromeLeftovers({ base });
  }
  const root = mkdtempSync(path.join(base, `${RUN_PREFIX}${process.pid}-`));
  try {
    writeFileSync(path.join(root, RUN_MARK), JSON.stringify({ tool: RUN_TOOL, root, pid: process.pid, started: new Date().toISOString() }));
  } catch (err) {
    // (a full disk: an unmarked run folder could never be swept, so it goes now)
    removeRun(root);
    throw err;
  }
  run = root;
  return root;
}

/**
 * One launch's own folders inside the run folder: `profile` for --user-data-dir, `tmp` for everything else Chrome
 * writes, and `env` for spawn (TMPDIR, TMP, TEMP and MAC_CHROMIUM_TMPDIR all point at `tmp`). `dispose()` removes both.
 */
export function chromeLaunchDirs(prefix = 'launch-') {
  const dir = mkdtempSync(path.join(chromeRunRoot(), prefix));
  const profile = path.join(dir, 'profile');
  const tmp = path.join(dir, 'tmp');
  mkdirSync(profile);
  mkdirSync(tmp);
  const env = { ...process.env, TMPDIR: `${tmp}${path.sep}`, TMP: tmp, TEMP: tmp, MAC_CHROMIUM_TMPDIR: tmp };
  live++;
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    live--;
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } finally {
      if (live === 0 && run) {
        removeRun(run);
        run = null;
      }
    }
  };
  return { dir, profile, tmp, env, dispose };
}

/** Wait (bounded) for a spawned Chrome to exit after a kill; SIGKILL when it does not, so its folders can go. */
export async function stopChrome(proc, ms = 5_000) {
  // (never spawned, or already gone: nothing to wait for)
  if (proc.pid === undefined || proc.exitCode !== null || proc.signalCode !== null) return;
  const exited = new Promise((r) => proc.once('exit', () => r(true)));
  proc.kill();
  const ok = await Promise.race([exited, new Promise((r) => setTimeout(() => r(false), ms))]);
  if (!ok) {
    proc.kill('SIGKILL');
    await Promise.race([exited, new Promise((r) => setTimeout(r, 2_000))]);
  }
}

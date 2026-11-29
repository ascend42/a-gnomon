/**
 * @symbol #release-temp-dirs
 *
 * The $TMPDIR dirs a release run creates (T-2026-11-29-004). release-darwin.mjs and its helpers (app-version.mjs,
 * build-sea.mjs, the helper and voice-io builds, both notarize-darwin.mjs scripts) make their scratch dirs here, so
 * each one is removed when the run exits: on success, on a thrown failure, and on a `fail()` that calls process.exit
 * (which skips a `finally`). Only the exact dirs this process created are removed, never a glob.
 *
 *   makeTempDir(prefix)        mkdtemp under os.tmpdir(), registered for removal at exit; returns the path
 *   removeTempDir(dir)         remove one registered dir now (a try/finally calls it) and forget it
 *   withTempDir(prefix, fn)    run fn(dir) and remove dir after, whether fn returns, throws or rejects
 *   removeAllTempDirs()        remove every dir still registered (the exit and signal handlers call it)
 *   liveTempDirs()             the dirs still registered (tests)
 */
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const live = new Set();
let hooked = false;

function hook() {
  if (hooked) return;
  hooked = true;
  // 'exit' runs on a normal end, an uncaught throw and process.exit(); its handler must be synchronous (rmSync is)
  process.on('exit', removeAllTempDirs);
  // a signal's default action skips 'exit': remove the dirs, then re-raise it so the exit status stays the signal's
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    const onSignal = () => {
      removeAllTempDirs();
      process.removeListener(sig, onSignal);
      process.kill(process.pid, sig);
    };
    process.on(sig, onSignal);
  }
}

export function makeTempDir(prefix) {
  hook();
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  live.add(dir);
  return dir;
}

export function removeTempDir(dir) {
  rmSync(dir, { recursive: true, force: true });
  live.delete(dir);
}

export function removeAllTempDirs() {
  for (const dir of [...live]) {
    try {
      removeTempDir(dir);
    } catch {
      // best effort at exit: a dir that cannot be removed must not mask the run's own error
    }
  }
}

export async function withTempDir(prefix, fn) {
  const dir = makeTempDir(prefix);
  try {
    return await fn(dir);
  } finally {
    removeTempDir(dir);
  }
}

export const liveTempDirs = () => [...live];

/**
 * Counts the path-resolving file-system calls a synchronous function makes (an lstat per folder and a
 * readlink per link in realpathLoose and realpathFollow, then a realpath), so a test can assert that work is bounded without a wall time, which would flake on a slow runner.
 */
import * as fs from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';

const cjs = createRequire(import.meta.url)('node:fs') as typeof fs;

export function countResolves<T>(fn: () => T): { value: T; calls: number } {
  const native = cjs.realpathSync.native;
  const lstat = cjs.lstatSync;
  const readlink = cjs.readlinkSync;
  let calls = 0;
  const counted = <F extends (...a: never[]) => unknown>(f: F): F =>
    ((...a: never[]) => {
      calls += 1;
      return f(...a);
    }) as F;
  cjs.realpathSync.native = counted(native as never) as never;
  (cjs as { lstatSync: unknown }).lstatSync = counted(lstat as never);
  (cjs as { readlinkSync: unknown }).readlinkSync = counted(readlink as never);
  syncBuiltinESMExports();
  try {
    return { value: fn(), calls };
  } finally {
    cjs.realpathSync.native = native;
    (cjs as { lstatSync: unknown }).lstatSync = lstat;
    (cjs as { readlinkSync: unknown }).readlinkSync = readlink;
    syncBuiltinESMExports();
  }
}

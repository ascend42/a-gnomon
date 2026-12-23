/**
 * The resolvers as they were before T-2026-12-22-002 (policy.ts at ca4e6824), kept word for word as the reference of
 * the differential tests: one realpath per missing folder, no budget. A result that differs from these is a bug in
 * policy.ts (a path in a policy or a sandbox profile would move).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

export function oldRealpathLoose(p: string): string {
  const abs = path.resolve(p);
  const rest: string[] = [];
  let cur = abs;
  for (;;) {
    try {
      const real = fs.realpathSync.native(cur);
      return rest.length ? path.join(real, ...rest.reverse()) : real;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}

export function oldRealpathFollow(p: string): string {
  const abs = path.resolve(p);
  const { root } = path.parse(abs);
  const queue = abs.slice(root.length).split(path.sep).filter((x) => x !== '' && x !== '.');
  let cur = root;
  let hops = 0;
  let missing = false;
  while (queue.length) {
    const seg = queue.shift()!;
    if (seg === '..') {
      cur = path.dirname(cur);
      continue;
    }
    const next = path.join(cur, seg);
    if (missing) {
      cur = next;
      continue;
    }
    let st: fs.Stats;
    try {
      st = fs.lstatSync(next);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        missing = true;
        cur = next;
        continue;
      }
      throw new Error(`cannot lstat ${next}: ${code ?? 'error'}`);
    }
    if (!st.isSymbolicLink()) {
      cur = next;
      continue;
    }
    if (++hops > 40) throw new Error(`too many symlinks at ${next}`);
    let target: string;
    try {
      target = fs.readlinkSync(next);
    } catch (e) {
      throw new Error(`cannot readlink ${next}: ${(e as NodeJS.ErrnoException).code ?? 'error'}`);
    }
    const t = path.parse(target);
    if (t.root) cur = path.resolve(t.root);
    queue.unshift(...target.slice(t.root.length).split(path.sep === '/' ? '/' : /[\\/]+/).filter((x) => x !== '' && x !== '.'));
  }
  return cur;
}

/** A small seeded generator (mulberry32): a failing tree can be made again from its seed. */
export function seeded(seed: number): { int(n: number): number; pick<T>(xs: readonly T[]): T } {
  let a = seed >>> 0;
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number): number => Math.floor(next() * n);
  return { int, pick: (xs) => xs[int(xs.length)]! };
}

/** The answer, or what it threw. */
export const answer = (f: () => string): string => {
  try {
    return f();
  } catch (e) {
    return `threw: ${(e as Error).message}`;
  }
};

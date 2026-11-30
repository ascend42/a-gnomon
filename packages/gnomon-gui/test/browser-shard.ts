/**
 * #gui-board test harness (T-2026-11-30-003): split ONE real-Chrome test file across parallel CI jobs.
 *
 * `GNOMON_BROWSER_SHARD=i/n` (1-based) keeps every n-th test of the file, counted in registration order, and
 * registers the others as skipped, so each job runs a disjoint part and the n jobs together run every test exactly
 * once. Registration order is the file's source order, so the split is the same on every run. Unset: every test runs.
 * Nothing about a test changes: only which job runs it.
 */
import { it as vit } from 'vitest';

export function parseShard(v: string | undefined): { i: number; n: number } | null {
  if (v === undefined || v === '') return null;
  const m = /^(\d+)\/(\d+)$/.exec(v);
  if (!m) throw new Error(`GNOMON_BROWSER_SHARD must be i/n (1-based), got ${JSON.stringify(v)}`);
  const i = Number(m[1]);
  const n = Number(m[2]);
  if (n < 1 || i < 1 || i > n) throw new Error(`GNOMON_BROWSER_SHARD ${v}: need 1 <= i <= n`);
  return { i, n };
}

/** Whether the k-th registered test (0-based) belongs to this shard. */
export function shardTakes(k: number, shard: { i: number; n: number } | null): boolean {
  return !shard || k % shard.n === shard.i - 1;
}

/** An `it` that takes only this shard's tests. Supports `it(...)`, `it.each(cases)(...)` and `it.skipIf(c)(...)`. */
export function shardedIt(shardEnv = process.env.GNOMON_BROWSER_SHARD): typeof vit {
  const shard = parseShard(shardEnv);
  let k = 0;
  const mine = (): boolean => {
    const take = shardTakes(k, shard);
    k++;
    return take;
  };
  const base = ((name: string, ...rest: unknown[]) => (mine() ? (vit as (...a: unknown[]) => void)(name, ...rest) : (vit.skip as (...a: unknown[]) => void)(name, ...rest))) as unknown as typeof vit;
  const each = (cases: readonly unknown[]) => (name: string, ...rest: unknown[]) =>
    mine() ? (vit.each(cases as unknown[]) as (...a: unknown[]) => void)(name, ...rest) : (vit.skip.each(cases as unknown[]) as (...a: unknown[]) => void)(name, ...rest);
  const skipIf = (cond: unknown) => (name: string, ...rest: unknown[]) =>
    mine() ? (vit.skipIf(cond) as (...a: unknown[]) => void)(name, ...rest) : (vit.skip as (...a: unknown[]) => void)(name, ...rest);
  return Object.assign(base, { each, skipIf, skip: vit.skip, todo: vit.todo, only: vit.only, runIf: vit.runIf }) as unknown as typeof vit;
}

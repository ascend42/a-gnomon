/** Links that make a short path cost the kernel as much as a very long one (T-2026-12-22-002), for the tests of its step budgets. */
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * A folder near the OS limit below `t` with a chain of `links` links in it, each target the whole path of the next and
 * the last one `end` (default: a folder of its own). `short`, a link in `t`, is the way in: one walk of it takes about
 * `links` times 450 steps.
 */
export function chainWorld(t: string, links = 30, end?: string): { short: string; deep: string } {
  let deep = path.join(t, 'far');
  while (deep.length < 940) deep += '/a';
  fs.mkdirSync(path.join(deep, 'z'), { recursive: true });
  for (let i = 1; i <= links; i++) fs.symlinkSync(i === links ? (end ?? 'z') : `${deep}/k${i + 1}`, `${deep}/k${i}`);
  fs.symlinkSync(`${deep}/k1`, path.join(t, 'short'));
  return { short: path.join(t, 'short'), deep };
}

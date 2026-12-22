/**
 * #file-marks `PathLookup` (T-2026-12-22-002): the paths of one tool result or command are followed as the realpath call it
 * replaces followed them, share one step budget, and a lookup that spends it throws and never answers "no mark".
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { UnresolvablePath, ResolveSteps } from '../src/kernel/manifest/policy.js';
import { LOOKUP_STEPS_MAX, MarkWatch, PathLookup } from '../src/kernel/supervisor/mark-watch.js';
import { countResolves } from './fs-count.js';
import { chainWorld } from './link-chain.js';
import { seeded } from './old-resolvers.js';

const POSIX = path.sep === '/'; // making a link needs a right a Windows runner may not have
const dirs: string[] = [];
const tmp = (): string => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gnl-')));
  dirs.push(d);
  return d;
};
afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const watch = (root: string, rel: string, text: string): MarkWatch =>
  new MarkWatch({ rows: () => [{ kind: 'file.written', at: '2026-12-01T00:00:00.000Z', payload: { hsid: 'hsid:v1:01J0000000000000000000000A', path: rel, tool: 'Write', postHash: `sha256:${createHash('sha256').update(text).digest('hex')}`, tainted: true, repo: 'repo:x', root } }] } as never);

describe('PathLookup', () => {
  it.skipIf(!POSIX)('over generated trees: every path that exists leads where realpath says, asked alone or with the others', () => {
    let there = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const r = seeded(seed);
      const t = tmp();
      const all = [t];
      const folders = [t];
      for (let i = 0; i < 40; i++) {
        const at = path.join(r.pick(folders), r.pick(['a', 'B', 'c d', 'caf\u00e9', 'x\\y']));
        const to = r.pick(all);
        try {
          if (r.int(2)) fs.mkdirSync(at);
          else fs.symlinkSync(r.pick([to, path.relative(path.dirname(at), to) || '.', `${to}/../${path.basename(to)}`, '../a/B', 'gone', path.basename(at)]), at);
        } catch {
          continue;
        }
        all.push(at);
        if (fs.lstatSync(at).isDirectory()) folders.push(at);
      }
      const shared = new PathLookup(new ResolveSteps(1e9));
      for (let i = 0; i < 100; i++) {
        let p = r.pick(all);
        for (let k = r.int(4); k > 0; k--) p += `/${r.pick(['a', 'B', 'c d', 'new', 'x\\y'])}`;
        let real: string;
        try {
          real = fs.realpathSync.native(p); // the JS one the lookups used before reads `link/../x` as text, where the OS follows the link first
        } catch {
          expect(() => shared.real(p)).not.toThrow();
          continue;
        }
        there++;
        expect([shared.real(p), new PathLookup(new ResolveSteps(1e9)).real(p)], `seed ${seed} ${p}`).toEqual([real, real]);
      }
    }
    expect(there).toBeGreaterThan(1000);
  });

  it('4096 names in a few folders cost about a step each', () => {
    const t = tmp();
    const look = new PathLookup();
    const { calls } = countResolves(() => {
      for (let i = 0; i < 4096; i++) look.real(path.join(t, 'none', `f${i}`));
      for (let i = 0; i < 4096; i++) look.real(path.join(t, `f${i}`));
    });
    expect(calls).toBeLessThan(4096 + 100);
    expect(look.steps.used).toBeLessThan(LOOKUP_STEPS_MAX / 2);
  });

  it.skipIf(!POSIX)('one budget for all: spent, it throws for each path not yet known, through readHit and scopeHit too, and the marked file behind the last link is never "no mark"', () => {
    const t = tmp();
    const repo = path.join(t, 'repo');
    fs.mkdirSync(repo);
    fs.writeFileSync(path.join(repo, 'evil'), 'evil');
    const { deep } = chainWorld(t, 30, repo);
    for (let i = 0; i < 6; i++) fs.symlinkSync(`${deep}/k1`, path.join(t, `way${i}`));
    const m = watch(repo, 'evil', 'evil');
    expect(m.readHit(`${t}/way0/evil`, null)).toMatchObject({ path: 'evil' });
    expect(m.scopeHit(`${t}/way0`)).toMatchObject({ path: 'evil' });
    const look = new PathLookup();
    const { calls } = countResolves(() => {
      expect(m.readHit(`${t}/way0/clean`, null, look)).toBeNull();
      expect(() => [1, 2, 3].map((i) => m.readHit(`${t}/way${i}/clean`, null, look))).toThrow(UnresolvablePath);
      expect(() => m.readHit(`${t}/way5/evil`, null, look)).toThrow(UnresolvablePath);
      expect(() => m.scopeHit(`${t}/way5`, look)).toThrow(UnresolvablePath);
    });
    expect(calls).toBeLessThanOrEqual(LOOKUP_STEPS_MAX + 50);
    // a loop is not a spent budget: nothing can be read there
    fs.symlinkSync('loop', path.join(t, 'loop'));
    expect(m.readHit(`${t}/loop/x`, null)).toBeNull();
  });
});

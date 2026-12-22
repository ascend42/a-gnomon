/**
 * #manifest-loader `realpathLoose` and `realpathFollow` over WINDOWS paths, on every platform (T-2026-12-22-002): the
 * resolvers and the ones they replace run on `path.win32` and a small file system in memory, and must agree. It holds what a
 * walk of lstat and readlink cannot see through on Windows and realpath can: a volume mount point, whose link text is no
 * openable path, and a folder that cannot be looked at although one below it opens.
 */
import { describe, expect, it, vi } from 'vitest';

interface Node { name: string; kind: 'dir' | 'file' | 'link'; text?: string; to?: string; shut?: boolean }
const disk = vi.hoisted(() => ({ nodes: new Map<string, unknown>(), calls: 0 }));

vi.mock('node:path', async (orig) => {
  const real = (await orig()) as typeof import('node:path');
  return { ...real.win32, default: real.win32 };
});
vi.mock('node:fs', async (orig) => {
  const real = (await orig()) as typeof import('node:fs');
  const { win32 } = await import('node:path');
  const nodes = disk.nodes as Map<string, Node>;
  const fail = (code: string): never => {
    throw Object.assign(new Error(code), { code });
  };
  const at = (p: string): Node => nodes.get(p.toLowerCase()) ?? fail('ENOENT');
  /** as the OS resolves it: by where each link goes (`to`), not by its text */
  const native = (p: string): string => {
    disk.calls++;
    const { root } = win32.parse(p);
    if (!nodes.has(root.toLowerCase())) fail('ENOENT');
    let cur = at(root).name;
    const queue = p.slice(root.length).split('\\').filter(Boolean);
    let hops = 0;
    let n: Node = at(root);
    while (queue.length) {
      n = at(win32.join(cur, queue.shift()!));
      if (n.kind !== 'link') {
        cur = win32.join(cur, n.name);
        continue;
      }
      if (++hops > 63) fail('ELOOP');
      const r = win32.parse(n.to!).root;
      if (!nodes.has(r.toLowerCase())) fail('ENOENT');
      cur = at(r).name;
      queue.unshift(...n.to!.slice(r.length).split('\\').filter(Boolean));
      n = at(cur);
    }
    return n.shut ? fail('EPERM') : cur;
  };
  const lstatSync = (p: string): unknown => {
    disk.calls++;
    const n = at(p);
    return n.shut ? fail('EPERM') : { isSymbolicLink: () => n.kind === 'link' };
  };
  const readlinkSync = (p: string): string => (disk.calls++, at(p).text ?? fail('UNKNOWN'));
  const realpathSync = Object.assign(() => fail('ENOSYS'), { native });
  const mocked = { ...real, lstatSync, readlinkSync, realpathSync };
  return { ...mocked, default: mocked };
});

const { realpathFollow, realpathHost, realpathLoose, ResolveSteps, UnresolvablePath } = await import('../src/kernel/manifest/policy.js');
const { answer, oldRealpathFollow, oldRealpathLoose, seeded } = await import('./old-resolvers.js');
const path = (await import('node:path')) as typeof import('node:path');

const put = (p: string, n: Omit<Node, 'name'>): void => void disk.nodes.set(p.toLowerCase(), { name: path.basename(p) || p, ...n });
const ROOTS = ['C:\\', 'D:\\', '\\\\srv\\share\\'];
function fresh(): void {
  disk.nodes.clear();
  for (const r of ROOTS) disk.nodes.set(r.toLowerCase(), { name: r, kind: 'dir' });
}
function same(p: string, what: string): void {
  const old = answer(() => oldRealpathLoose(p));
  expect(answer(() => realpathHost(p)), `${what} ${p}`).toBe(old);
  expect(answer(() => realpathLoose(p, new ResolveSteps(1e9))), `${what} ${p}`).toBe(old);
  expect(answer(() => realpathFollow(p, new ResolveSteps(1e9))), `${what} follow ${p}`).toBe(answer(() => oldRealpathFollow(p)));
}

describe('the resolvers over win32 paths', () => {
  it('runs on win32 paths', () => {
    expect([path.sep, path.parse('C:\\a').root]).toEqual(['\\', 'C:\\']);
  });

  it('drive and UNC paths, a drive that is not there, a junction, a volume mount point, a folder that cannot be looked at', () => {
    fresh();
    for (const d of ['C:\\Repo', 'C:\\Repo\\Src', 'D:\\Data', 'D:\\Data\\in', '\\\\srv\\share\\Team', 'C:\\Shut\\open']) put(d, { kind: 'dir' });
    put('C:\\Shut', { kind: 'dir', shut: true });
    put('C:\\Repo\\junction', { kind: 'link', text: 'D:\\Data\\', to: 'D:\\Data' });
    put('C:\\Repo\\mount', { kind: 'link', text: '\\\\?\\Volume{0a}\\', to: 'D:\\' });
    put('C:\\Repo\\blind', { kind: 'link', to: 'D:\\Data' });
    put('C:\\Repo\\unc', { kind: 'link', text: '\\\\srv\\share\\team', to: '\\\\srv\\share\\team' });
    for (const p of ['C:\\', 'c:\\repo\\SRC', 'C:/Repo/Src/new/f.ts', 'C:\\Repo\\..\\repo\\x', 'E:\\none\\x', '\\\\srv\\share', '\\\\srv\\share\\team\\new', '\\\\other\\share\\x\\y', 'C:\\Repo\\junction\\IN\\new', 'C:\\Repo\\mount\\data\\in\\new\\f', 'C:\\Repo\\mount', 'C:\\Repo\\blind\\in\\new', 'C:\\Repo\\unc\\new', 'C:\\Shut\\open\\new\\f', 'C:\\Shut\\none']) same(p, 'case');
    // what they are for: the disk's own names, through links whose text says nothing
    expect(realpathLoose('c:\\repo\\mount\\data\\IN\\new\\f')).toBe('D:\\Data\\in\\new\\f');
    expect(realpathLoose('C:\\shut\\OPEN\\new')).toBe('C:\\Shut\\open\\new');
    expect(realpathLoose('\\\\srv\\share\\team\\x')).toBe('\\\\srv\\share\\Team\\x');
  });

  it('generated trees', () => {
    const NAMES = ['a', 'B', 'c d', 'e.ts', 'F'];
    for (let seed = 1; seed <= 150; seed++) {
      const r = seeded(seed);
      fresh();
      const all = [...ROOTS];
      const folders = [...ROOTS];
      for (let i = 0; i < 25; i++) {
        const at = path.join(r.pick(folders), r.pick(NAMES));
        if (disk.nodes.has(at.toLowerCase())) continue;
        const kind = r.int(10);
        if (kind < 6) {
          put(at, { kind: 'dir', ...(r.int(8) === 0 ? { shut: true } : {}) });
          folders.push(at);
        } else {
          const to = r.int(5) === 0 ? path.join(r.pick(all), 'gone') : r.pick(all);
          put(at, { kind: 'link', to, ...(r.pick([{ text: to }, { text: `${to}\\` }, { text: '\\\\?\\Volume{0a}\\' }, {}]) as { text?: string }) });
        }
        all.push(at);
      }
      for (let i = 0; i < 60; i++) {
        let p = r.pick([...all, 'E:\\x']);
        for (let k = r.int(5); k > 0; k--) p = path.join(p, r.pick([...NAMES, 'new']));
        same(r.int(3) === 0 ? p.toUpperCase() : p, `seed ${seed}`);
      }
    }
  });

  it('a missing tail costs one walk; behind a link, where only realpath can tell, the budget holds', () => {
    fresh();
    put('C:\\r', { kind: 'dir' });
    put('C:\\r\\l', { kind: 'link', text: 'D:\\', to: 'D:\\' });
    disk.calls = 0;
    expect(realpathLoose(`C:\\r${'\\b'.repeat(5000)}`)).toBe(`C:\\r${'\\b'.repeat(5000)}`);
    expect(disk.calls).toBe(3);
    expect(realpathLoose(`C:\\r\\l${'\\b'.repeat(60)}`)).toBe(`D:${'\\b'.repeat(60)}`);
    disk.calls = 0;
    expect(() => realpathLoose(`C:\\r\\l${'\\b'.repeat(5000)}`)).toThrow(UnresolvablePath);
    expect(disk.calls).toBeLessThan(10);
  });
});

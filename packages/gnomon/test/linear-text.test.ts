// @gnomon-platform: darwin, linux, win32
/**
 * Text that could freeze the kernel (T-2026-12-23-013; aegis-freezes-2026-12-22 rows 1, 2, 3 and 11): the glob test of
 * #shell-readonly, the workspace walk of the config closure (#loop-registry, G-AWK-18) and the dotenv parser of
 * #loop-env. Each reads text an agent can write, with no useful size limit. Every rewrite is compared with the code it
 * replaced (kept here as `old…`) on random text, then given text the old code did not finish.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vm from 'node:vm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closureOfRoots, WORKSPACE_MAX_DEPTH, WORKSPACE_MAX_DIRS, workspacePatterns } from '../src/kernel/loops/hash.js';
import { parseDotenv } from '../src/kernel/loops/loop-env.js';
import { globSegment } from '../src/kernel/supervisor/shell-readonly.js';

let work = '';
let n = 0;
beforeAll(() => void (work = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-lin-')))));
afterAll(() => fs.rmSync(work, { recursive: true, force: true }));
function repo(files: Record<string, string>): string {
  const r = path.join(work, `r${n++}`);
  fs.mkdirSync(r);
  for (const [f, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(r, f)), { recursive: true });
    fs.writeFileSync(path.join(r, f), body);
  }
  return r;
}
/** A fixed generator, so a failure repeats. */
function random(seed: number): { int: (n: number) => number; pick: <T>(of: readonly T[]) => T; text: (of: readonly string[], max: number) => string } {
  let x = seed;
  const int = (k: number): number => {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    return (x >>> 8) % k;
  };
  const pick = <T>(of: readonly T[]): T => of[int(of.length)]!;
  return { int, pick, text: (of, max) => Array.from({ length: int(max + 1) }, () => pick(of)).join('') };
}
const MB = 1024 * 1024;
const fill = (piece: string): string => piece.repeat(Math.ceil(MB / piece.length));
/** `f` under a fixed 2 s, stopped there: code that never ends (as the old code) fails the test and does not hang it. */
function fast<T>(f: () => T): T {
  const g = globalThis as { linearTextRun?: () => T };
  g.linearTextRun = f;
  try {
    return vm.runInThisContext('linearTextRun()', { timeout: 2000 }) as T;
  } finally {
    delete g.linearTextRun;
  }
}

describe('row 1: a Bash glob segment', () => {
  const oldSegment = (seg: string): RegExp => {
    let r = '';
    for (let i = 0; i < seg.length; i++) {
      const c = seg[i]!;
      if (c === '\\') r += (seg[++i] ?? '').replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
      else if (c === '*') {
        if (seg[i + 1] === '*') throw new Error('glob: **');
        r += '[^/]*';
      } else if (c === '?') r += '[^/]';
      else if (c === '[') {
        let j = i + 1;
        if (seg[j] === '!' || seg[j] === '^') j++;
        if (seg[j] === ']') j++;
        const k = seg.indexOf(']', j);
        if (k < 0) {
          r += '\\[';
          continue;
        }
        if (/[[\\/]/.test(seg.slice(i + 1, k))) throw new Error('glob: a bracket class with [ \\ or /');
        r += '[^/]';
        i = k;
      } else r += c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    }
    return new RegExp(`^${r}$`, 'iu');
  };
  const result = (f: () => boolean): boolean | string => {
    try {
      return f();
    } catch (e) {
      return (e as Error).message;
    }
  };
  // letters that are equal in another case only by the engine's own rule (Kelvin, long s, sharp s), pairs and halves of pairs
  const LETTERS = ['a', 'A', 'b', '.', '-', '{', '}', ',', '$', '+', '(', '\n', ' ', 'k', '\u212a', 's', '\u017f', '\u00df', '\u1e9e', '\u00e9', '\u00c9', '\u{1f600}', '\ud83d', '\ude00', '\u{10428}', '\u{10400}'];
  const SYNTAX = ['*', '*', '*', '?', '?', '[', ']', '[ab]', '[!a]', '[]a]', '\\', '\\*', '\\?', '/'];

  it('answers and refuses exactly as the regex did, on 40,000 random patterns and names', () => {
    const r = random(7);
    let matched = 0;
    let refused = 0;
    for (let i = 0; i < 40_000; i++) {
      const few = i % 2 ? ['a', 'b', 'A', '.'] : LETTERS;
      const pattern = r.text([...few, ...SYNTAX], 7);
      // half of the names are made from the pattern, so that many match
      const name = i % 4 < 2 ? r.text(few, 7) : pattern.replace(/\\/g, '').replace(/\*/g, () => r.text(few, 3)).replace(/\?|\[[^\]]*\]/g, () => r.pick(few));
      const was = result(() => oldSegment(pattern).test(name));
      if (was === true) matched++;
      if (typeof was === 'string') refused++;
      expect(result(() => globSegment(pattern)(name)), JSON.stringify([pattern, name])).toBe(was);
    }
    expect(matched).toBeGreaterThan(5000);
    expect(refused).toBeGreaterThan(1000);
  });

  it('a name of 250 letters and ten stars, and patterns of 1 MB', () => {
    const name = 'a'.repeat(250);
    fast(() => {
      expect(globSegment(`${'a*'.repeat(10)}b`)(name)).toBe(false);
      expect(globSegment(`${'a*'.repeat(10)}a`)(name)).toBe(true);
      for (const piece of ['a*', '?', 'a', '\\']) expect(globSegment(`*${fill(piece)}b`)(name)).toBe(false);
      expect(globSegment(fill('['))(name)).toBe(false);
      expect(globSegment('*a')(fill('ab'))).toBe(false);
    });
  });
});

describe('rows 2 and 3: the workspaces of the config closure', () => {
  const oldPatterns = (root: string): string[] => {
    const out: string[] = [];
    const read = (f: string): string => (fs.existsSync(path.join(root, f)) ? fs.readFileSync(path.join(root, f), 'utf8') : '');
    let inPk = false;
    for (const line of read('pnpm-workspace.yaml').split(/\r?\n/)) {
      if (/^packages\s*:/.test(line)) {
        inPk = true;
        continue;
      }
      if (inPk && /^\S/.test(line)) inPk = false;
      const m = inPk ? /^\s*-\s*['"]?([^'"#]+?)['"]?\s*(#.*)?$/.exec(line) : null;
      if (m) out.push(m[1]!);
    }
    const ws = /^\[workspace\][ \t]*$([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(read('Cargo.toml'));
    const m = ws ? /^\s*members\s*=\s*\[([^\]]*)\]/m.exec(ws[1]!) : null;
    if (m) for (const q of m[1]!.matchAll(/["']([^"']+)["']/g)) out.push(q[1]!);
    const gw = read('go.work');
    const block = /\buse\s*\(([^)]*)\)/s.exec(gw);
    for (const w of block ? block[1]!.split(/\s+/) : [...gw.matchAll(/^\s*use\s+(\S+)/gm)].map((x) => x[1]!)) if (w && !w.startsWith('//')) out.push(w);
    return out;
  };
  /** The folders one pattern named, by the old walk (its limits left out). */
  const oldExpand = (root: string, pattern: string): string[] => {
    const pat = pattern.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
    if (!pat || pat.startsWith('!') || pat.startsWith('/') || /^[A-Za-z]:/.test(pat)) return [];
    const segs = pat.split('/').filter((x) => x && x !== '.');
    if (segs.includes('..')) return [];
    const out: string[] = [];
    const subdirs = (d: string): string[] => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name) : []);
    const walk = (d: string, i: number): void => {
      if (i === segs.length) return void out.push(d);
      const seg = segs[i]!;
      if (seg === '**') {
        walk(d, i + 1);
        for (const x of subdirs(d)) walk(path.join(d, x), i);
      } else if (!/[*?]/.test(seg)) walk(path.join(d, seg), i + 1);
      else {
        const re = new RegExp(`^${seg.replace(/[.+^$(){}|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`);
        for (const x of subdirs(d)) if (re.test(x)) walk(path.join(d, x), i + 1);
      }
    };
    walk(root, 0);
    return out;
  };

  it('the declarations are read as before: 20,000 ordinary pnpm lines, 3,000 Cargo and go.work files', () => {
    const r = random(11);
    const pnpm = Array.from({ length: 20_000 }, () => {
      const q = r.pick(['', "'", '"']);
      return `${r.pick([' ', '  ', '\t', '    '])}-${r.pick([' ', '   '])}${q}${r.pick(['a', 'b-c', '.'])}${r.text(['a', '/', '*', '**', '.', '-', '?', '@', '{', '}', '[', ']', '!'], 6)}${q}${r.pick(['', '', ' ', '  # note', ' #'])}`;
    });
    const w = repo({ 'pnpm-workspace.yaml': `packages:\n${pnpm.join('\n')}\n` });
    const was = oldPatterns(w);
    expect(was).toHaveLength(20_000);
    let unread = 0;
    expect(workspacePatterns(w, () => void unread++)).toEqual(was);
    expect(unread).toBe(0);
    const TOML = ['[workspace]\n', '[workspace]\n', 'members', 'members = [', 'members = ["a"]', '=', '[', ']', '"b/*"', "'c'", ',', ' ', '\n', '\n', '[x]\n', '#'];
    const WORK = ['use', 'use (', 'use ./a', 'use', '(', ')', ' ', '\n', '\n', '\t', './b', '// c', 'go 1.22\n'];
    let named = 0;
    for (let i = 0; i < 3000; i++) {
      fs.writeFileSync(path.join(w, 'pnpm-workspace.yaml'), '');
      fs.writeFileSync(path.join(w, 'Cargo.toml'), r.text(TOML, 9));
      fs.writeFileSync(path.join(w, 'go.work'), r.text(WORK, 8));
      const old = oldPatterns(w);
      named += old.length ? 1 : 0;
      expect(workspacePatterns(w)).toEqual(old);
    }
    expect(named).toBeGreaterThan(500);
  });

  it('a pattern names the same folders as before: 700 random patterns on 120 folders', () => {
    const r = random(3);
    const CHARS = ['a', 'b', 'A', '.', '-', '+', '(', '$', '\n', '\u{1f600}'];
    const dirs = new Set<string>(['a', 'b', 'a/b', 'a/b/a']);
    while (dirs.size < 120) dirs.add(Array.from({ length: 1 + r.int(3) }, () => `${r.pick(['a', 'b', 'x'])}${r.text(CHARS, 3)}`).join('/'));
    const w = repo(Object.fromEntries([...dirs].map((d) => [`${d}/tsconfig.json`, '{}'])));
    let named = 0;
    for (let i = 0; i < 700; i++) {
      const pattern = Array.from({ length: 1 + r.int(4) }, () => r.pick(['**', '*', 'a', 'b', r.text([...CHARS, '*', '*', '?'], 5)])).join('/');
      fs.writeFileSync(path.join(w, 'package.json'), JSON.stringify({ workspaces: [pattern] }));
      const want = new Set<string>();
      for (const d of oldExpand(w, pattern).filter((x) => fs.existsSync(x)).map((x) => fs.realpathSync.native(x))) for (let at = d; at !== w; at = path.dirname(at)) if (fs.existsSync(path.join(at, 'tsconfig.json'))) want.add(`${path.relative(w, at)}/tsconfig.json`);
      const c = closureOfRoots([w]);
      expect(c.all.map((f) => f.rel).filter((x) => x !== 'package.json'), pattern).toEqual([...want].sort());
      expect(c.capped, pattern).toBe(!pattern.startsWith('/') && /[{[(]/.test(pattern) && !oldExpand(w, pattern).some((d) => fs.existsSync(d)));
      named += want.size ? 1 : 0;
    }
    expect(named).toBeGreaterThan(200);
  }, 60_000);

  it('hostile patterns end, and a walk that was cut says so', () => {
    const files: Record<string, string> = { [`${'a'.repeat(250)}/tsconfig.json`]: '{}' };
    for (let i = 0; i < 3 ** 6; i++) files[`${i.toString(3).padStart(6, '0').split('').join('/')}/x`] = '';
    const w = repo(files);
    const closure = (...workspaces: string[]) => {
      fs.writeFileSync(path.join(w, 'package.json'), JSON.stringify({ workspaces }));
      return fast(() => closureOfRoots([w]));
    };
    expect(closure(`${'a*'.repeat(10)}b`)).toMatchObject({ dirs: 1, capped: false });
    expect(closure(`${'a*'.repeat(10)}a`).all.map((f) => f.rel)).toContain(`${'a'.repeat(250)}/tsconfig.json`);
    expect(closure('**/'.repeat(12) + 'zz')).toMatchObject({ capped: false });
    expect(closure('**/*/'.repeat(12) + 'zz').dirs).toBe(1);
    expect(closure('**/*/'.repeat(5) + 'zz')).toMatchObject({ dirs: 1, capped: false }); // each folder once, not once per way to reach it
    for (const p of [fill('**/'), fill('**/*/'), fill('a*'), fill('*a?'), `a${fill('/')}a`, fill('0/')]) closure(p);
    // 1 MB of patterns that each match nothing: the looks are counted, not only the matches
    const many = closure(...Array.from({ length: 80_000 }, (_, i) => `**/z${i}`));
    expect(many).toMatchObject({ dirs: 1, capped: true });
  }, 60_000);

  it('a folder below the depth limit, and a declaration that cannot be read, are a cut closure; no workspaces is not', () => {
    const deep = (k: number) => repo({ 'package.json': '{"workspaces":["p/**"]}', [`p/${'d/'.repeat(k)}x`]: '' });
    expect(closureOfRoots([deep(20)]).capped).toBe(false); // source folders below `p/**` are no reason to ask
    expect(closureOfRoots([deep(WORKSPACE_MAX_DEPTH - 1)]).capped).toBe(false);
    expect(closureOfRoots([deep(WORKSPACE_MAX_DEPTH)]).capped).toBe(true);
    const w = repo({ 'package.json': '{}' });
    expect(closureOfRoots([w]).capped).toBe(false);
    fs.mkdirSync(path.join(w, 'go.work'));
    expect(closureOfRoots([w]).capped).toBe(true);
  });

  it('pnpm-workspace.yaml: every form is read, or the closure is cut', () => {
    const at = (yaml: string): { names: string[]; capped: boolean } => {
      const w = repo({ 'pnpm-workspace.yaml': yaml });
      return { names: workspacePatterns(w), capped: closureOfRoots([w]).capped };
    };
    const read: Array<[string, string[]]> = [
      ["packages:\n- 'a'\n- b/*\n", ['a', 'b/*']], // no indent
      ["packages:\n- a\n# note\n\n  # note\n- b\n", ['a', 'b']], // a comment and a blank line in the middle
      ['packages:\n  - a\ncatalog:\n  - x\n', ['a']], // a key after the list
      ['catalog:\n  - x\npackages:\n- a\nonlyBuilt:\n- y\n', ['a']],
      [`packages: ['a', "b/**", c, ] # note\ncatalog:\n  - x\n`, ['a', 'b/**', 'c']],
      ["packages: ['{a,b}/*']", ['{a,b}/*']],
      ['packages: []\n', []],
      ['\uFEFF"packages" : # note\r\n  - a # b\r\n  - a#b\r\n', ['a', 'a#b']],
      ["packages:\n  - 'a#b'\n  - '!**/test/**'\n", ['a#b', '!**/test/**']],
      ['catalog:\n  react: 1\n# packages: [a]\n', []],
      ['', []],
    ];
    for (const [yaml, names] of read) expect(at(yaml), yaml).toEqual({ names, capped: names.includes('{a,b}/*') });
    const unread: Array<[string, string[]]> = [
      ["packages:\n  - a\n  - 'it''s'\n  - b\n", ['a', 'b']],
      ['packages:\n  - "a\\x2fb"\n', []],
      ['packages:\n  -\n    a\n', []],
      ['packages:\n  - - a\n', []],
      ['packages:\n  - a: b\n', []],
      ['packages:\n  - !x a\n', []],
      ['packages:\n  - &x a\n  - *x\n', ['*x']],
      ['packages:\n  a\n', []],
      ["packages: [\n  'a'\n]\n", []],
      ['packages: [a, [b]]\n', []],
      ['packages: &x\n  - a\n', []],
      ['  packages:\n    - a\n', []],
      ["{ packages: ['a'] }\n", []],
    ];
    for (const [yaml, names] of unread) expect(at(yaml), yaml).toEqual({ names, capped: true });
  });

  it('a folder or a declaration that cannot be listed, and a brace or bracket pattern that names nothing, are a cut closure', () => {
    const w = repo({ 'package.json': '{"workspaces":["p/*/x"]}', 'p/a/x/tsconfig.json': '{}', 'q/tsconfig.json': '{}' });
    const capped = (workspaces: string[], locked?: string, dirs: string[] = []): boolean => {
      fs.writeFileSync(path.join(w, 'package.json'), JSON.stringify({ workspaces }));
      if (locked) fs.chmodSync(path.join(w, locked), 0);
      try {
        return closureOfRoots([w], { dirs }).capped;
      } finally {
        if (locked) fs.chmodSync(path.join(w, locked), 0o755);
      }
    };
    for (const p of ['p/*/x', 'none', 'none/*', 'q/tsconfig.json/*', 'q']) expect(capped([p]), p).toBe(false);
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      expect(capped(['p/**'], 'p/a'), 'a folder on the way').toBe(true);
      expect(capped(['p/a/x'], 'p/a'), 'a plain name below it').toBe(true);
      expect(capped(['q'], 'q'), 'a member').toBe(true);
      expect(capped([], 'q', [path.join(w, 'q')]), 'the folder of the check').toBe(true);
    }
    for (const p of ['p/{a,b}', '[pq]*', 'p/@(a|b)', '{p,q}/*']) expect(capped([p]), p).toBe(true);
    fs.mkdirSync(path.join(w, 'q/[id]'));
    expect(capped(['q/[id]'])).toBe(false); // a folder of that very name
  });

  it('a wide repo: at the folder limit it is read, one more is a cut', () => {
    const w = repo({ 'package.json': '{"workspaces":["p/*"]}' });
    for (let i = 0; i < WORKSPACE_MAX_DIRS; i++) fs.mkdirSync(path.join(w, 'p', String(i)), { recursive: true });
    fs.writeFileSync(path.join(w, 'p/7/tsconfig.json'), '{}');
    const at = closureOfRoots([w]);
    expect([at.capped, at.dirs]).toEqual([false, WORKSPACE_MAX_DIRS + 2]); // and p, and the root
    expect(at.all.map((f) => f.rel)).toContain('p/7/tsconfig.json');
    fs.mkdirSync(path.join(w, 'p/more'));
    expect(closureOfRoots([w]).capped).toBe(true);
  }, 60_000);

  it('files of 1 MB are read to the end: their last member is in the closure', () => {
    const line = (body: string): Record<string, string> => ({ 'pnpm-workspace.yaml': `packages:\n${body}\n  - 'last'\n` });
    const cases: Array<Record<string, string>> = [
      line(`  - ${fill(' ')}x "`), line(`  -${fill(' ')}`), line(`  - a${fill(' ')}b"c`), line(fill('  - #\n')),
      { 'Cargo.toml': `[workspace]\n${fill('\n')}members = ["last"]\n` },
      { 'Cargo.toml': `${fill('#\n')}[workspace]\n${fill('x = 1\n')}members = ["last"]\n` },
      { 'go.work': `${fill('\n')}use last\n` },
      { 'go.work': `${fill('// x\n')}use (\n${fill('\n')}last\n)\n` },
    ];
    for (const files of cases) {
      const w = repo({ ...files, 'last/tsconfig.json': '{}' });
      expect(fast(() => closureOfRoots([w])).all.map((f) => f.rel)).toContain('last/tsconfig.json');
    }
    // no member and nothing that closes: the whole file is looked at once
    for (const files of [{ 'Cargo.toml': `[workspace]\n${fill('members = [\n')}` }, { 'go.work': fill('use (\n') }, { 'Cargo.toml': `[workspace]\n${fill('\n')}x` }, { 'go.work': `${fill('\n')}x` }] as Array<Record<string, string>>) fast(() => workspacePatterns(repo(files)));
  }, 60_000);
});

describe('row 11: an env file', () => {
  const oldDotenv = (text: string): Map<string, string> => {
    const out = new Map<string, string>();
    const closing = (body: string, q: string): number => {
      for (let j = 0; j < body.length; j++) {
        if (q === '"' && body[j] === '\\') j++;
        else if (body[j] === q) return j;
      }
      return -1;
    };
    const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!.replace(/^\s+/, '');
      if (!line || line.startsWith('#')) continue;
      const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s?(.*)$/.exec(line);
      if (!m) continue;
      const rest = m[2]!.replace(/^\s+/, '');
      const q = rest[0];
      if (q === '"' || q === "'") {
        let body = rest.slice(1);
        let close = closing(body, q);
        while (close < 0 && i + 1 < lines.length) {
          body += `\n${lines[++i]!}`;
          close = closing(body, q);
        }
        if (close < 0) continue;
        const raw = body.slice(0, close);
        out.set(m[1]!, q === "'" ? raw : raw.replace(/\\([nrt"\\])/g, (_, c: string) => (c === 'n' ? '\n' : c === 'r' ? '\r' : c === 't' ? '\t' : c)));
      } else out.set(m[1]!, rest.replace(/\s+#.*$/, '').trim());
    }
    return out;
  };

  it('is read as before, on 40,000 random files', () => {
    const r = random(5);
    const PARTS = ['A=', 'B=', 'export C=', '"', "'", '\\', '\\"', '#', ' #', ' ', 'x', 'n', '\n', '\n', '\r\n', '\r', '\u2028', '\t', '='];
    let values = 0;
    for (let i = 0; i < 40_000; i++) {
      const text = `${r.pick(['A=', 'A="', "A='", ''])}${r.text(PARTS, 12)}`;
      const was = [...oldDotenv(text)];
      values += was.length;
      expect([...parseDotenv(text)], JSON.stringify(text)).toEqual(was);
    }
    expect(values).toBeGreaterThan(15_000);
  });

  it('1 MB of open quotes, comments and spaces', () => {
    for (const [text, last] of [[`A="${fill('x\n')}`, undefined], [`A='${fill('\n')}'\nB=1`, '1'], [`A="${fill('\\\n')}"\nB=1`, '1'], [`A=x${fill(' #')}\r\nB=1`, '1'], [`A=x${fill(' #')}\u2028y\nB=1`, '1'], [`A=x${fill(' ')}y\nB=1`, '1'], [fill('A="\n'), undefined]] as const) {
      expect(fast(() => parseDotenv(text)).get('B')).toBe(last);
    }
  });
});

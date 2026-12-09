/**
 * DRAFT (a-gnomon step 6g, for Aegis in step 8; lands in a-paradigm as packages/paradigm/tests/gnomon-trampoline.test.ts
 * in step 10). #gnomon-shim as a trampoline (D5, gnomon-split cut plan v2 section 4.2): the static test and the
 * behaviour on fixture install trees (a fake gnomon whose launcher records its argv).
 * The static test lexes the trampoline first (comments dropped, every string and template chunk replaced by a
 * placeholder), so a comment cannot satisfy or trip a check and a check cannot be dodged by a line break, a missing
 * semicolon or the other quote. It requires node: built-ins only; a single dynamic module load, of the checked launcher
 * path; a single call of the launcher's launch member, with argv only, plus one typeof guard, and no other use of it
 * (no bracket access, no aliasing, no destructuring); `found` only ever read as found.refused or found.launcher (no
 * reassignment of it or its members), with findLauncher returning a frozen object; no require, eval, Function, vm, worker_threads, child_process,
 * and no use of process.execPath, argv0 or argv[0]. Each evasion has a falsifier test.
 * It finds the trampoline at ../bin/gnomon.js (its a-paradigm home) or beside this file (the draft folder).
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRAMPOLINE = [path.resolve(HERE, '..', 'bin', 'gnomon.js'), path.join(HERE, 'gnomon.js')].find((p) => existsSync(p))!;
const SRC = readFileSync(TRAMPOLINE, 'utf8');
const PIN = '8.2.6';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/**
 * A small JS lexer: `code` is the source without comments, each string literal and each template chunk replaced by
 * `"S<n>"` (its content in `strs[n]`); template `${...}` expressions stay as code. Regex literals become `/R/`.
 */
export function lex(src: string): { code: string; strs: string[] } {
  let code = '';
  const strs: string[] = [];
  const opens: number[] = []; // brace depth at each open template `${`
  let depth = 0;
  let i = 0;
  const put = (s: string) => {
    strs.push(s);
    return `"S${strs.length - 1}"`;
  };
  const chunk = () => {
    let s = '';
    while (i < src.length) {
      const c = src[i]!;
      if (c === '\\') {
        s += src.slice(i, i + 2);
        i += 2;
      } else if (c === '`') {
        i++;
        code += `${put(s)}\``;
        return;
      } else if (c === '$' && src[i + 1] === '{') {
        i += 2;
        code += `${put(s)}\${`;
        opens.push(depth++);
        return;
      } else {
        s += c;
        i++;
      }
    }
    throw new Error('unterminated template');
  };
  const regexAllowed = () => {
    const t = code.trimEnd();
    return t === '' || '(,=:[!&|?{};+-*%<>~^'.includes(t[t.length - 1]!) || /\b(?:return|typeof|case|do|else|in|of|void|throw|new|delete|instanceof|yield|await)$/.test(t);
  };
  while (i < src.length) {
    const c = src[i]!;
    const n = src[i + 1];
    if (c === '/' && n === '/') {
      while (i < src.length && src[i] !== '\n') i++;
    } else if (c === '/' && n === '*') {
      const e = src.indexOf('*/', i + 2);
      if (e < 0) throw new Error('unterminated comment');
      i = e + 2;
      code += ' ';
    } else if (c === '"' || c === "'") {
      let s = '';
      i++;
      while (src[i] !== c) {
        if (i >= src.length || src[i] === '\n') throw new Error('unterminated string');
        if (src[i] === '\\') {
          s += src.slice(i, i + 2);
          i += 2;
        } else s += src[i++];
      }
      i++;
      code += put(s);
    } else if (c === '`') {
      i++;
      code += '`';
      chunk();
    } else if (c === '/' && regexAllowed()) {
      let inClass = false;
      i++;
      while (i < src.length && (inClass || src[i] !== '/')) {
        if (src[i] === '\n') throw new Error('unterminated regex');
        if (src[i] === '\\') i++;
        else if (src[i] === '[') inClass = true;
        else if (src[i] === ']') inClass = false;
        i++;
      }
      i++;
      while (i < src.length && /[a-z]/.test(src[i]!)) i++;
      code += '/R/';
    } else if (c === '}' && opens.length && opens[opens.length - 1] === depth - 1) {
      opens.pop();
      depth--;
      i++;
      code += '}';
      chunk();
    } else {
      if (c === '{') depth++;
      if (c === '}') depth--;
      code += c;
      i++;
    }
  }
  return { code, strs };
}

/** The balanced-paren argument text after `open` (the index of a `(`). */
function argAt(code: string, open: number): string {
  let d = 0;
  for (let k = open; k < code.length; k++) {
    if (code[k] === '(') d++;
    else if (code[k] === ')' && --d === 0) return code.slice(open + 1, k).trim();
  }
  return '<unbalanced>';
}

/** Every way `src` breaks the trampoline's static contract; [] when it keeps it. */
export function staticProblems(src: string): string[] {
  let lexed: { code: string; strs: string[] };
  try {
    lexed = lex(src);
  } catch (e) {
    return [`does not lex: ${(e as Error).message}`];
  }
  const { code, strs } = lexed;
  const s = (n: string) => strs[Number(n)]!;
  const out: string[] = [];

  // Static module specifiers: every `from "x"` and side-effect `import "x"`, wherever it sits.
  const specs = [...code.matchAll(/\bfrom\s*"S(\d+)"/g), ...code.matchAll(/\bimport\s*"S(\d+)"/g)].map((m) => s(m[1]!));
  if (specs.length === 0) out.push('no static imports found');
  for (const spec of specs) if (!spec.startsWith('node:')) out.push(`imports ${spec}, not a node: built-in`);
  // Every `import` keyword is a static import, import.meta, or the one dynamic import.
  for (const m of code.matchAll(/\bimport\b/g)) {
    const rest = code.slice(m.index);
    if (/^import\s*\(/.test(rest) || /^import\s*\.\s*meta\b/.test(rest) || /^import\s*"S\d+"/.test(rest)) continue;
    if (!/^import\s*[\w$\s{},*]+?\bfrom\s*"S\d+"/.test(rest)) out.push(`unrecognised import at ${m.index}`);
  }
  for (const m of code.matchAll(/\bimport\s*([\w$\s{},*]+?)\bfrom\s*"S(\d+)"/g)) {
    if (s(m[2]!) === 'node:module' && m[1]!.replace(/\s+/g, '') !== '{createRequire}') out.push(`takes ${m[1]!.trim()} from node:module, not just createRequire`);
  }

  // Exactly one dynamic import, of the checked launcher path.
  const dyn = [...code.matchAll(/\bimport\s*\(/g)];
  if (dyn.length !== 1) out.push(`${dyn.length} dynamic imports, not 1`);
  for (const m of dyn) {
    const arg = argAt(code, m.index + m[0].length - 1);
    if (arg !== 'pathToFileURL(found.launcher).href') out.push(`dynamic import of ${arg}`);
  }
  // found.launcher only ever comes from findLauncher, after its checks.
  if (!/\bconst found = findLauncher\(\);/.test(code)) out.push('found is not findLauncher()');
  if ([...code.matchAll(/\bfound\s*=(?!=)/g)].length !== 1) out.push('found is assigned more than once');
  if ([...code.matchAll(/\bfound\s*\.\s*\w+\s*=(?!=)/g)].length) out.push('a member of found is assigned');
  // Beyond its one declaration, found is only read, and only as found.refused or found.launcher.
  for (const m of code.matchAll(/\bfound\b/g)) {
    const before = code.slice(0, m.index);
    const rest = code.slice(m.index);
    if (/\bconst\s+$/.test(before) && /^found = findLauncher\(\);/.test(rest)) continue;
    const read = /^found\s*\.\s*(?:refused|launcher)\b(?!\s*(?:\+\+|--|(?:\*\*|<<|>>>?|&&|\|\||\?\?|[-+*/%&|^])?=(?!=)))/.test(rest);
    if (!read || /(?:\+\+|--|\bdelete)\s*$/.test(before)) out.push(`other use of found: ${rest.slice(0, 30)}`);
  }
  if (!/\breturn \{ launcher \};/.test(code)) out.push('findLauncher does not return { launcher }');
  if (!/\bexport function findLauncher\(from = fileURLToPath\(import\.meta\.url\)\) \{\s*return Object\.freeze\(checkLauncher\(from\)\);\s*\}/.test(code)) out.push('findLauncher does not return Object.freeze(checkLauncher(from))');

  // The launcher module `m`: read only as m.LAUNCHER_API, one typeof guard of m.launch, one argv-only call.
  for (const m of code.matchAll(/\bm\b/g)) {
    const rest = code.slice(m.index);
    if (!/^m(?:\.(?:LAUNCHER_API|launch)\b|\s*===\s*null\b|\s*=\s*(?:null\b|await\s+import\s*\())/.test(rest)) out.push(`other use of the launcher module: ${rest.slice(0, 30)}`);
  }
  if (strs.some((x) => x.trim() === 'launch')) out.push('launch named in a string (bracket or reflective access)');
  const uses = [...code.matchAll(/\blaunch\b/g)].length;
  const calls = [...code.matchAll(/\bm\.launch\(process\.argv\.slice\(2\)\)/g)].length;
  const guards = [...code.matchAll(/\btypeof m\.launch\s*!==\s*"S(\d+)"/g)].filter((m) => s(m[1]!) === 'function').length;
  if (calls !== 1) out.push(`${calls} argv-only launch calls, not 1`);
  if (guards > 1) out.push(`${guards} typeof guards of launch`);
  if (uses !== calls + guards) out.push(`launch used ${uses - calls - guards} other time(s): only the typeof guard and the argv-only call are allowed`);

  // Nothing else that loads or runs code, and no second Node.
  if (/\brequire\s*[(.]/.test(code)) out.push('uses require');
  const cr = [...code.matchAll(/\bcreateRequire\b/g)];
  const crCalls = cr.filter((m) => /^createRequire\s*\([^()]*\)\s*\.resolve\s*\(/.test(code.slice(m.index)));
  if (cr.length - crCalls.length > 1) out.push('createRequire used other than createRequire(x).resolve(');
  if (/\beval\b/.test(code)) out.push('uses eval');
  if (/\bFunction\s*\(/.test(code)) out.push('uses Function(');
  if (/\bprocess\s*\.\s*(?:execPath|argv0)\b|\bprocess\s*\.\s*argv\s*\[\s*0\s*\]/.test(code)) out.push('uses process.execPath, argv0 or argv[0]');
  for (const x of strs) if (/^(?:node:)?(?:vm|child_process|worker_threads)$/.test(x)) out.push(`names ${x}`);
  return out;
}

describe('#gnomon-shim trampoline: static', () => {
  it('the trampoline keeps the static contract', () => {
    expect(staticProblems(SRC)).toEqual([]);
  });

  it('the lexer drops comments and blanks strings, so neither counts', () => {
    const { code, strs } = lex("const a = 'import(x)'; // import(y)\n/* m['launch'] */ const b = `t ${a} import(z)`;\n");
    expect(code).not.toMatch(/import/);
    expect(strs).toEqual(['import(x)', 't ', ' import(z)']);
    expect(staticProblems(`${SRC}\n// import(x); m['launch'](x); require('y'); process.execPath\n/* eval(1) import 'evil' */\n`)).toEqual([]);
  });

  const mut = (from: string, to: string) => {
    expect(SRC).toContain(from);
    return SRC.replace(from, to);
  };
  const CALL = 'm.launch(process.argv.slice(2))';
  it.each([
    ['a second import() chained with .then', () => `${SRC}\nimport('node:fs').then(() => 0)\n`, /2 dynamic imports/],
    ['a second import() with no semicolon', () => `${SRC}\nvoid import(found.launcher)\n`, /2 dynamic imports/],
    ['import() of another path', () => mut('import(pathToFileURL(found.launcher).href)', 'import(pathToFileURL(process.env.X).href)'), /dynamic import of pathToFileURL\(process\.env\.X\)\.href/],
    ['a static import mid-line', () => `${SRC}\nconst q = 1; import z from 'evil-pkg'\n`, /imports evil-pkg/],
    ['a static import split over lines, double quotes', () => `${SRC}\nimport {\n  a,\n  b,\n} from\n  "evil-pkg"\n`, /imports evil-pkg/],
    ['a side-effect import mid-line', () => `${SRC}\n;import 'evil-side-effect'\n`, /imports evil-side-effect/],
    ['an export-from mid-line', () => `${SRC}\n; export * from 'evil-reexport'\n`, /imports evil-reexport/],
    ['more than createRequire from node:module', () => mut("import { createRequire } from 'node:module';", "import { createRequire, register } from 'node:module';"), /not just createRequire/],
    ['m[\'launch\'](argv)', () => mut(CALL, "m['launch'](process.argv.slice(2))"), /launch named in a string/],
    ['m["launch"](argv)', () => mut(CALL, 'm["launch"](process.argv.slice(2))'), /launch named in a string/],
    ['m[`launch`](argv)', () => mut(CALL, 'm[`launch`](process.argv.slice(2))'), /launch named in a string/],
    ['Reflect.get(m, \'launch\')', () => mut(CALL, "Reflect.get(m, 'launch')(process.argv.slice(2))"), /launch named in a string|other use of the launcher module/],
    ['const f = m.launch; f(argv, x)', () => mut(`const code = await ${CALL};`, 'const f = m.launch;\n        const code = await f(process.argv.slice(2), { run: true });'), /0 argv-only launch calls|launch used 1 other/],
    ['launch(argv, o)', () => mut(CALL, 'm.launch(process.argv.slice(2), { run: true })'), /0 argv-only launch calls/],
    ['a second launch call', () => mut(`const code = await ${CALL};`, `await ${CALL};\n        const code = await ${CALL};`), /2 argv-only launch calls/],
    ['destructured launch', () => mut('let m = null;', 'let m = null;\n    const { launch } = {};'), /launch used 1 other/],
    ['found.launcher reassigned before the import', () => mut('m = await import(', 'found.launcher = process.env.X;\n      m = await import('), /a member of found is assigned|other use of found/],
    ['found.launcher reassigned with no spaces or semicolon', () => mut('m = await import(', 'found.launcher=process.env.X\n      m = await import('), /a member of found is assigned/],
    ['found["launcher"] reassigned', () => mut('m = await import(', 'found["launcher"] = process.env.X;\n      m = await import('), /other use of found/],
    ['found.launcher += x', () => mut('m = await import(', 'found.launcher += process.env.X;\n      m = await import('), /other use of found/],
    ['found.launcher ??= x', () => mut('m = await import(', 'found.launcher ??= process.env.X;\n      m = await import('), /other use of found/],
    ['Object.assign(found, ...)', () => mut('m = await import(', 'Object.assign(found, { launcher: process.env.X });\n      m = await import('), /other use of found/],
    ['delete found.refused', () => mut('m = await import(', 'delete found.refused;\n      m = await import('), /other use of found/],
    ['found redeclared with let', () => mut('const found = findLauncher();', 'let found = findLauncher();'), /found is not findLauncher\(\)|other use of found/],
    ['findLauncher not frozen', () => mut('return Object.freeze(checkLauncher(from));', 'return checkLauncher(from);'), /does not return Object\.freeze/],
    ['m used whole', () => mut(`const code = await ${CALL};`, `const code = await Object.values(m)[0](process.argv.slice(2)) ?? ${CALL};`), /other use of the launcher module/],
    ['require', () => `${SRC}\nconst r = require('node:fs');\n`, /uses require/],
    ['createRequire aliased', () => `${SRC}\nconst cr = createRequire; cr(import.meta.url)('x');\n`, /createRequire used other than/],
    ['process.execPath', () => `${SRC}\nconst x = process.execPath;\n`, /process\.execPath, argv0/],
    ['process.argv0', () => `${SRC}\nconst x = process.argv0;\n`, /process\.execPath, argv0/],
    ['process.argv[0]', () => `${SRC}\nconst x = process.argv[ 0 ];\n`, /process\.execPath, argv0/],
    ['eval', () => `${SRC}\neval('1');\n`, /uses eval/],
    ['indirect eval', () => `${SRC}\n(0, eval)('1');\n`, /uses eval/],
    ['Function(', () => `${SRC}\nFunction('return 1')();\n`, /uses Function/],
    ['new Function(', () => `${SRC}\nnew Function('return 1')();\n`, /uses Function/],
    ['node:vm', () => `${SRC}\nimport vm from 'node:vm';\n`, /names node:vm/],
    ['node:worker_threads', () => `${SRC}\nimport { Worker } from "node:worker_threads";\n`, /names node:worker_threads/],
    ['node:child_process', () => `${SRC}\nimport { spawn } from 'node:child_process';\n`, /names node:child_process/],
  ] as const)('falsifier: %s is caught', (_n, make, want) => {
    const problems = staticProblems(make());
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.join('\n')).toMatch(want);
  });
});

type Tree = {
  pin?: string | null;
  gnomon?: string | null;
  /** raw text of gnomon's package.json, instead of a valid one */
  gnomonPkg?: string;
  api?: string;
  where?: 'nested' | 'hoisted' | 'higher';
  launcher?: 'file' | 'missing' | 'symlink-out' | 'dir-symlink';
  app?: 'file' | 'missing' | 'symlink-out';
  body?: string;
};
/** paradigm (pin) at <root>/lib/node_modules/@a-company/paradigm with this trampoline, and optionally a fake gnomon. */
function tree(o: Tree = {}): { root: string; bin: string; gnomon: string; trampoline: string } {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gnomon-trampoline-')));
  dirs.push(root);
  const nm = path.join(root, 'lib', 'node_modules');
  const paradigm = path.join(nm, '@a-company', 'paradigm');
  mkdirSync(path.join(paradigm, 'bin'), { recursive: true });
  const pin = o.pin === undefined ? PIN : o.pin;
  writeFileSync(path.join(paradigm, 'package.json'), JSON.stringify({ name: '@a-company/paradigm', type: 'module', ...(pin ? { dependencies: { '@a-company/gnomon': pin } } : {}) }));
  copyFileSync(TRAMPOLINE, path.join(paradigm, 'bin', 'gnomon.js'));
  const base = o.where === 'hoisted' ? nm : o.where === 'higher' ? path.join(root, 'node_modules') : path.join(paradigm, 'node_modules');
  const gnomon = path.join(base, '@a-company', 'gnomon');
  const version = o.gnomon === undefined ? PIN : o.gnomon;
  if (version !== null) {
    // with 'dir-symlink', the files live in gnomon/elsewhere/ and gnomon/launcher links to it (inside gnomon, still refused)
    const dir = path.join(gnomon, o.launcher === 'dir-symlink' ? 'elsewhere' : 'launcher');
    mkdirSync(dir, { recursive: true });
    if (o.launcher === 'dir-symlink') symlinkSync(dir, path.join(gnomon, 'launcher'));
    writeFileSync(path.join(gnomon, 'package.json'), o.gnomonPkg ?? JSON.stringify({ name: '@a-company/gnomon', version, type: 'module' }));
    const body =
      o.body ??
      `import './gnomon-app.js';\nexport const LAUNCHER_API = ${JSON.stringify(o.api ?? 'gnomon-launcher:v1')};\nexport async function launch(argv) { process.stdout.write(JSON.stringify({ argv, args: arguments.length })); return 5; }\n`;
    const app = 'export const APP = 1;\n';
    for (const [file, text, mode] of [
      ['launch.js', body, o.launcher],
      ['gnomon-app.js', app, o.app],
    ] as const) {
      if (mode === 'symlink-out') {
        const out = path.join(root, `elsewhere-${file}`);
        writeFileSync(out, text);
        symlinkSync(out, path.join(dir, file));
      } else if (mode !== 'missing') writeFileSync(path.join(dir, file), text);
    }
  }
  mkdirSync(path.join(root, 'bin'));
  symlinkSync(path.join(paradigm, 'bin', 'gnomon.js'), path.join(root, 'bin', 'gnomon'));
  return { root, bin: path.join(root, 'bin', 'gnomon'), gnomon, trampoline: path.join(paradigm, 'bin', 'gnomon.js') };
}
const runBin = (bin: string, args: string[] = []) => spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8' });
const API = "export const LAUNCHER_API = 'gnomon-launcher:v1';\n";

describe('#gnomon-shim trampoline: behaviour', () => {
  it('calls the pinned gnomon\'s launch(argv) in process and exits with its code (nested and hoisted)', () => {
    for (const where of ['nested', 'hoisted'] as const) {
      const r = runBin(tree({ where }).bin, ['identity', 'status']);
      expect(r.stderr).toBe('');
      expect(JSON.parse(r.stdout)).toEqual({ argv: ['identity', 'status'], args: 1 });
      expect(r.status).toBe(5);
    }
  });

  it('without gnomon: the REINSTALL line, exit 69', () => {
    const r = runBin(tree({ gnomon: null }).bin);
    expect(r.status).toBe(69);
    expect(r.stderr).toBe(
      'Gnomon is not installed beside paradigm; reinstall paradigm the way you installed it: npm i -g @a-company/paradigm (global) or npm i @a-company/paradigm (in your project)\n',
    );
  });

  it('findLauncher returns a frozen object, found or refused', async () => {
    const { findLauncher } = (await import(TRAMPOLINE)) as { findLauncher: (from: string) => { launcher?: string; refused?: string } };
    const ok = tree();
    const found = findLauncher(ok.trampoline);
    expect(found.launcher).toBe(path.join(ok.gnomon, 'launcher', 'launch.js'));
    expect(Object.isFrozen(found)).toBe(true);
    expect(() => {
      (found as { launcher?: string }).launcher = '/elsewhere.js'; // ES module code is strict, so this throws
    }).toThrow(TypeError);
    expect(found.launcher).toBe(path.join(ok.gnomon, 'launcher', 'launch.js'));
    for (const o of [{ gnomon: null }, { gnomon: '8.2.5' }, { where: 'higher' }, { gnomonPkg: 'null' }] as Tree[]) {
      const refused = findLauncher(tree(o).trampoline);
      expect(refused.refused).toEqual(expect.any(String));
      expect(Object.isFrozen(refused)).toBe(true);
    }
  });

  it.each([
    ['no pin', { pin: null }, /pins no exact @a-company\/gnomon version/],
    // Node 26's resolver rejects these itself (ERR_INVALID_PACKAGE_CONFIG), giving the REINSTALL line; a Node that
    // resolves them reaches resolveOwned's null-safe name check (null, a number) or its JSON check instead.
    ['a gnomon package.json that is JSON null', { gnomonPkg: 'null' }, /package\.json is not @a-company\/gnomon; refused$|^Gnomon is not installed beside paradigm; reinstall paradigm/],
    ['a gnomon package.json that is a JSON number', { gnomonPkg: '7' }, /package\.json is not @a-company\/gnomon; refused$|^Gnomon is not installed beside paradigm; reinstall paradigm/],
    ['a gnomon package.json that is not JSON', { gnomonPkg: '{' }, /package\.json is not readable JSON; refused$|^Gnomon is not installed beside paradigm; reinstall paradigm/],
    ['a range, not a pin', { pin: '^8.2.6' }, /pins no exact @a-company\/gnomon version/],
    ['another gnomon version', { gnomon: '8.2.5' }, /is 8\.2\.5, but this paradigm needs 8\.2\.6/],
    ['a gnomon planted higher in the path', { where: 'higher' }, /outside this paradigm install; refused/],
    ['no launcher (a gnomon from before 8.2.6)', { launcher: 'missing' }, /has no launcher\/launch\.js; reinstall paradigm the way you installed it: npm i -g @a-company\/paradigm \(global\) or npm i @a-company\/paradigm \(in your project\)$/],
    ['a launcher symlinked out of the package', { launcher: 'symlink-out' }, /launch\.js is not a regular file inside .*; refused/],
    ['a launcher/ folder symlinked to another folder inside gnomon (4e)', { launcher: 'dir-symlink' }, /launch\.js is not a regular file inside .*; refused/],
    ['no gnomon-app.js beside the launcher (5e)', { app: 'missing' }, /has no launcher\/gnomon-app\.js; reinstall paradigm the way you installed it: npm i -g @a-company\/paradigm \(global\) or npm i @a-company\/paradigm \(in your project\)$/],
    ['a gnomon-app.js symlinked out of the package', { app: 'symlink-out' }, /gnomon-app\.js is not a regular file inside .*; refused/],
    ['an unknown launcher API', { api: 'gnomon-launcher:v9' }, /speaks launcher API gnomon-launcher:v9, not one this paradigm accepts \(gnomon-launcher:v1\); update paradigm the way you installed it: npm i -g @a-company\/paradigm \(global\) or npm i @a-company\/paradigm \(in your project\)$/],
    ['a launcher that exports no launch function (5c)', { body: API }, /launch\.js exports no launch function; reinstall paradigm the way you installed it: npm i -g @a-company\/paradigm \(global\) or npm i @a-company\/paradigm \(in your project\)$/],
    ['a launcher that throws on load (5d)', { body: `${API}throw new Error('boom\\nsecond line');\n` }, /launch\.js failed to load \(Error: boom\); reinstall paradigm the way you installed it: npm i -g @a-company\/paradigm \(global\) or npm i @a-company\/paradigm \(in your project\)$/],
    ['a launcher whose own import is missing (5e, ERR_MODULE_NOT_FOUND)', { body: `import './nope.js';\n${API}export function launch() { return 0; }\n` }, /launch\.js failed to load \(Error: Cannot find module .*nope\.js.*\); reinstall paradigm the way you installed it: npm i -g @a-company\/paradigm \(global\) or npm i @a-company\/paradigm \(in your project\)$/],
    ['a launcher that is not valid JS', { body: `${API}export function launch( {\n` }, /launch\.js failed to load \(SyntaxError: .*\); reinstall paradigm the way you installed it: npm i -g @a-company\/paradigm \(global\) or npm i @a-company\/paradigm \(in your project\)$/],
  ] as const)('refuses %s: one line, exit 69, nothing launched', (_n, o, want) => {
    const r = runBin(tree(o as Tree).bin, ['up']);
    expect(r.status).toBe(69);
    expect(r.stdout).toBe('');
    expect(r.stderr.trim()).toMatch(want);
    expect(r.stderr).not.toMatch(/at .*:\d+:\d+/);
    expect(r.stderr).not.toMatch(/speaks launcher API gnomon-launcher:v1\b/);
    expect(r.stderr.trim().split('\n')).toHaveLength(1);
  });

  it.each([
    ['launch rejects (5f)', `export async function launch() { throw new Error('nope\\nmore'); }`, /^gnomon's launcher failed: Error: nope$/],
    ['launch throws synchronously', `export function launch() { throw new TypeError('bad'); }`, /^gnomon's launcher failed: TypeError: bad$/],
    ['launch throws a non-Error', `export function launch() { throw 'raw\\nline'; }`, /^gnomon's launcher failed: raw$/],
    ['launch resolves a string (5g)', `export async function launch() { return '0'; }`, /^gnomon's launcher returned string, not an exit code from 0 to 255$/],
    ['launch resolves a fraction', `export async function launch() { return 1.5; }`, /^gnomon's launcher returned 1\.5, not an exit code from 0 to 255$/],
    ['launch resolves NaN', `export async function launch() { return NaN; }`, /^gnomon's launcher returned NaN, not an exit code from 0 to 255$/],
    ['launch resolves -1', `export async function launch() { return -1; }`, /^gnomon's launcher returned -1, not an exit code from 0 to 255$/],
    ['launch resolves 256', `export async function launch() { return 256; }`, /^gnomon's launcher returned 256, not an exit code from 0 to 255$/],
    ['launch resolves 300', `export async function launch() { return 300; }`, /^gnomon's launcher returned 300, not an exit code from 0 to 255$/],
    ['launch resolves Infinity', `export async function launch() { return Infinity; }`, /^gnomon's launcher returned Infinity, not an exit code from 0 to 255$/],
    ['launch resolves nothing', `export async function launch() {}`, /^gnomon's launcher returned undefined, not an exit code from 0 to 255$/],
  ] as const)('%s: one line, exit 70', (_n, fn, want) => {
    const r = runBin(tree({ body: `${API}${fn}\n` }).bin, ['up']);
    expect(r.status).toBe(70);
    expect(r.stdout).toBe('');
    expect(r.stderr.trim().split('\n')).toHaveLength(1);
    expect(r.stderr.trim()).toMatch(want);
  });

  it.each([0, 1, 255])('launch resolving %i exits with it', (code) => {
    const r = runBin(tree({ body: `${API}export async function launch() { return ${code}; }\n` }).bin);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(code);
  });
});

// @symbol #gnomon-launcher
//
// The launcher's static invariant (D5, gnomon-split cut plan v2 §4.2 and §5.1): ONE check, used by
// test/launcher-install.test.ts on the source folder and by scripts/gate-gnomon-publish.mjs on the packed tarball's
// launcher/ folder. paradigm's trampoline imports launch.js into its own process, so what that file may load and run
// is the whole trust question:
//   - launch.js and gnomon-app.js are present and are regular files (not symlinks), in a folder that is not a symlink;
//   - every check reads the source with its comments blanked (lex: strings, templates and regex literals kept, offsets
//     unchanged), and the token bans also read the raw code lines, so a comment can neither split a pattern nor hide
//     code (Aegis step 8 L1);
//   - imports: every `import` token is `import.meta` or a column-0, one-line `import <default|{ names }> from '<spec>';`
//     declaration, and each one is in ALLOWED_IMPORTS (exact names per built-in) or, for launch.js only,
//     SIBLING_IMPORTS; no re-export, no dynamic import(), no require (createRequire is used only for `.resolve`);
//   - banned outright (BANNED): eval, Function(, .constructor, Module, register, dlopen, argv0, argv[0], Worker and
//     the worker_threads / vm / inspector / wasi built-ins, globalThis, process[...], fork(, process.execPath
//     (Gnomon never runs on the user's Node);
//   - process.env: never in launch.js; in gnomon-app.js only as `scrubbedEnv(from = process.env)`;
//   - launch.js exports LAUNCHER_API (a 'gnomon-launcher:v<n>' id) and `launch(argv)`, and its test seams cannot be
//     reached (Aegis step 8 M1): `run` is named exactly twice (`export async function run(args, o = {}) {` and the one
//     call in `launch`, with its argv only); `o` and the seam names appear only inside run's body, each in its pinned
//     expression (RUN_SEAMS); the isMain entry calls launch(process.argv.slice(2)); ALLOW_UNSIGNED_FOR_TESTS is never
//     named;
//   - gnomon-app.js: ensureApp and launchApp default `verifyApp = codesignVerifyApp` (nothing else assigns verifyApp),
//     and codesignVerifyApp runs exactly `/usr/bin/codesign --verify --strict --deep -R=${WRAPPER_REQUIREMENT} <app>`
//     with the pinned team requirement (PINNED_LINES).
//   Aegis step 8 re-review: every `export` is a column-0 declaration and every `from '<spec>'` is on an import
//   declaration (N1); `process` only as process.<PROCESS_MEMBERS> (N2); codesignVerifyApp's whole body is pinned, it
//   is never assigned, and the verifier's call sites are counted (N3: CODESIGN_BODY, VERIFY_CALLS); the run, seam,
//   assignment and call-site checks also read the raw code lines, a raw `*` line stays unless the lexer reads it as
//   comment, run's body ends at the first line that is just `}`, and every `/*` opens its line (N4);
//   getBuiltinModule, _load, binding (N5), prototype, __proto__, Reflect, defineProperty, setPrototypeOf and global
//   (N6) are BANNED.
// A lexical check: it falsifies the edits Aegis listed (test/launcher-install.test.ts), not every conceivable one.
// node: built-ins only, so the gate can run it against an extracted tarball.
import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const LAUNCHER_FILES = Object.freeze(['launch.js', 'gnomon-app.js']);
export const SIBLING = './gnomon-app.js';
export const LAUNCHER_API_RE = /^export const LAUNCHER_API = '(gnomon-launcher:v[1-9][0-9]*)';$/m;

/** Exact imports per built-in: `default` is the one local name a default import may take, `named` the names. */
export const ALLOWED_IMPORTS = Object.freeze({
  'node:child_process': Object.freeze({ named: Object.freeze(['spawn', 'spawnSync']) }),
  'node:crypto': Object.freeze({ named: Object.freeze(['createHash', 'randomBytes']) }),
  'node:fs': Object.freeze({ default: 'fs', named: Object.freeze(['existsSync', 'readFileSync', 'realpathSync']) }),
  'node:module': Object.freeze({ named: Object.freeze(['createRequire']) }),
  'node:os': Object.freeze({ default: 'os' }),
  'node:path': Object.freeze({ default: 'path' }),
  'node:url': Object.freeze({ named: Object.freeze(['fileURLToPath']) }),
});
/** What launch.js may import from its sibling (never ALLOW_UNSIGNED_FOR_TESTS). */
export const SIBLING_IMPORTS = Object.freeze(['appInstallDir', 'compiledAppZipPin', 'ensureApp', 'launchApp', 'scrubbedEnv', 'ShimRefused']);

/**
 * Tokens no launcher file may hold in code (comments aside): each evaluates code, loads code past the import
 * allow-list, reaches a global by name, or runs the user's Node.
 */
export const BANNED = Object.freeze([
  [/\beval\b/, 'eval'],
  [/\bFunction\s*\(/, 'Function('],
  [/\.\s*constructor\b/, '.constructor'],
  [/\bModule\b/, 'Module'],
  [/\bregister\b/, 'register'],
  [/\bdlopen\b/, 'dlopen'],
  [/\bargv0\b/, 'argv0'],
  [/\bargv\s*\[\s*0\s*\]/, 'argv[0]'],
  [/\bWorker\b|\bworker_threads\b/, 'Worker'],
  [/['"`](?:node:)?(?:worker_threads|vm|inspector|wasi)['"`]/, 'a worker_threads, vm, inspector or wasi built-in'],
  [/\bglobalThis\b/, 'globalThis'],
  [/\bprocess\s*\[/, 'process[...]'],
  [/\bfork\s*\(/, 'fork('],
  [/\bprocess\s*\.\s*execPath\b/, "process.execPath (Gnomon never runs on the user's Node)"],
  // Aegis step 8 re-review N5: built-ins and native bindings reached without an import
  [/\bgetBuiltinModule\b/, 'getBuiltinModule'],
  [/\b_load\b/, '_load'],
  [/\bbinding\b/, 'binding'],
  // N6: writes through a prototype or the global object
  [/\bprototype\b/, 'prototype'],
  [/\b__proto__\b/, '__proto__'],
  [/\bReflect\b/, 'Reflect'],
  [/\bdefineProperty\b/, 'defineProperty'],
  [/\bsetPrototypeOf\b/, 'setPrototypeOf'],
  [/\bglobal\b/, 'global'],
]);

/**
 * The reinstall hint's text that names `(global)`: never valid code (`npm i` is two identifiers, and `@` here is no
 * decorator), so it can only sit in a string or a comment; the token bans read past it.
 */
export const GLOBAL_HINT = 'npm i -g @a-company/paradigm (global)';

/**
 * The only members of `process` the launcher may touch (Aegis step 8 re-review N2): every `process` token is
 * `process.<one of these>` (argv never as argv[0]: BANNED), or gnomon-app.js's SCRUB_DECL. So no alias
 * (`const { env } = process`), no `?.`, no computed access and no other member (execPath, getBuiltinModule, binding).
 */
export const PROCESS_MEMBERS = Object.freeze(['platform', 'arch', 'argv', 'stderr', 'exitCode', 'pid', 'on', 'off']);

/** The one place gnomon-app.js may read process.env (the scrub's default source). */
export const SCRUB_DECL = 'export function scrubbedEnv(from = process.env) {';

/** run's body: every seam (`o.<name>`) appears only in these expressions, each exactly once. */
export const RUN_SEAMS = Object.freeze([
  'const platform = o.platform ?? process.platform;',
  "const arch = o.arch ?? (platform === 'darwin' ? macArch() : process.arch);",
  'const r = (o.resolve ?? resolveGnomon)({ platform, arch, ...(o.nodeArch ? { nodeArch: o.nodeArch } : {}), ...(o.from ? { from: o.from } : {}) });',
  'installDir: o.installDir ?? appInstallDir(),',
  'return await launchApp(installed, args, { ...(o.verifyApp ? { verifyApp: o.verifyApp } : {}), ...(o.open ? { open: o.open } : {}) });',
  '...(o.verifyApp ? { verifyApp: o.verifyApp } : {}),',
]);
export const RUN_DECL = 'export async function run(args, o = {}) {';

/** gnomon-app.js: the codesign call and its refusal, as written. */
export const CODESIGN_CALL = "spawnSync('/usr/bin/codesign', ['--verify', '--strict', '--deep', `-R=${WRAPPER_REQUIREMENT}`, app], ";
export const CODESIGN_REFUSAL = "if (r.status !== 0) throw new ShimRefused('signature', ";
export const CODESIGN_DECL = 'export function codesignVerifyApp(app) {';
/** codesignVerifyApp's whole body, statement by statement (Aegis step 8 re-review N3): nothing before, between or after. */
export const CODESIGN_BODY = Object.freeze([
  `const r = ${CODESIGN_CALL}{ encoding: 'utf8', timeout: 300_000, env: scrubbedEnv() });`,
  `${CODESIGN_REFUSAL}\`\${app} is not Gnomon signed by team \${TEAM}: \${String(r.stderr || r.error?.message || '').trim().slice(0, 300)}\`);`,
]);
/**
 * gnomon-app.js: each call of the verifier, and how many times it appears (N3). Every app ensureApp returns passed
 * one of these, and launchApp verifies whatever ensureApp did not.
 */
export const VERIFY_CALLS = Object.freeze([
  ['verifyApp(app);', 2], // trusted() and launchApp
  ['verifyApp(staged);', 1],
  ['trusted(target, version, verifyApp)', 2],
  ['trusted(newest, undefined, verifyApp)', 1],
  ['if (installed.verified !== true) verifyApp(app);', 1],
]);
/** gnomon-app.js: the team and the wrapper requirement codesign checks (a test keeps it equal to build-darwin.mjs). */
export const PINNED_LINES = Object.freeze([
  "export const TEAM = 'SW4BMQ8PNL';",
  "export const WRAPPER_IDENTIFIER = 'gnomon.wrapper';",
  'export const WRAPPER_REQUIREMENT = `anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "${TEAM}" and identifier "${WRAPPER_IDENTIFIER}"`;',
]);

const WORD = /[A-Za-z0-9_$]/;
const REGEX_AFTER_WORDS = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);
const blank = (c) => (c === '\n' ? '\n' : ' ');
const spaces = (s) => s.replace(/[^\n]/g, ' ');

/**
 * Lex `src` into two texts of its exact length (offsets and line numbers line up with `src`): `code` has every
 * comment blanked (strings, templates and regex literals kept); `bare` also blanks the text inside string, template
 * and regex literals (their delimiters and `${ }` expressions stay code).
 */
export function lex(src) {
  const code = [];
  const bare = [];
  const push = (c, keep = true) => {
    code.push(c);
    bare.push(keep ? c : blank(c));
  };
  const n = src.length;
  let i = 0;
  let prevSig = '';
  let prevWord = '';
  let depth = 0;
  const tpl = []; // the brace depth each open `${` closes at
  const escape = () => {
    push(src[i], false);
    if (i + 1 < n) push(src[i + 1], false);
    i += 2;
  };
  const templateText = () => {
    while (i < n) {
      const c = src[i];
      if (c === '\\') escape();
      else if (c === '`') {
        push(c);
        i++;
        prevSig = '"';
        prevWord = '';
        return;
      } else if (c === '$' && src[i + 1] === '{') {
        push('$');
        push('{');
        i += 2;
        tpl.push(++depth);
        prevSig = '{';
        prevWord = '';
        return;
      } else {
        push(c, false);
        i++;
      }
    }
  };
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      for (; i < n && src[i] !== '\n'; i++) push(' ');
    } else if (c === '/' && d === '*') {
      const end = src.indexOf('*/', i + 2);
      for (const stop = end < 0 ? n : end + 2; i < stop; i++) push(blank(src[i]));
    } else if (c === '"' || c === "'") {
      push(c);
      i++;
      while (i < n && src[i] !== '\n') {
        if (src[i] === '\\') {
          escape();
          continue;
        }
        const e = src[i++];
        push(e, e === c);
        if (e === c) break;
      }
      prevSig = '"';
      prevWord = '';
    } else if (c === '`') {
      push(c);
      i++;
      templateText();
    } else if (c === '}' && tpl.length && tpl[tpl.length - 1] === depth) {
      tpl.pop();
      depth--;
      push(c);
      i++;
      templateText();
    } else if (c === '/' && (prevSig === '' || '([{,;:=!&|?+-*%<>~^}'.includes(prevSig) || (prevSig === 'w' && REGEX_AFTER_WORDS.has(prevWord)))) {
      push(c);
      i++;
      let cls = false;
      while (i < n && src[i] !== '\n') {
        const e = src[i];
        if (e === '\\') {
          escape();
          continue;
        }
        i++;
        if (e === '/' && !cls) {
          push(e);
          break;
        }
        if (e === '[') cls = true;
        else if (e === ']') cls = false;
        push(e, false);
      }
      while (i < n && /[A-Za-z]/.test(src[i])) push(src[i++]);
      prevSig = '"';
      prevWord = '';
    } else if (WORD.test(c)) {
      let w = '';
      while (i < n && WORD.test(src[i])) {
        w += src[i];
        push(src[i++]);
      }
      prevSig = 'w';
      prevWord = w;
    } else {
      if (c === '{') depth++;
      else if (c === '}') depth--;
      push(c);
      i++;
      if (!/\s/.test(c)) {
        prevSig = c;
        prevWord = '';
      }
    }
  }
  return { code: code.join(''), bare: bare.join('') };
}

/** `src` with its comments blanked (same length; strings, templates and regex literals kept). */
export const stripComments = (src) => lex(src).code;

const lineAt = (text, idx) => {
  const start = text.lastIndexOf('\n', idx - 1) + 1;
  const end = text.indexOf('\n', idx);
  return { start, line: text.slice(start, end < 0 ? text.length : end) };
};

/**
 * The raw text (same length: offsets line up with `src`) with its comment lines blanked: a second read that does not
 * trust the lexer (a lexer fooled into seeing a comment still leaves the code on a raw line here). A line that starts
 * `//` is blanked; one that starts `/*` up to its first `*\/` (what follows stays); one that starts `*` only when the
 * lexer also reads that whole line as comment (Aegis step 8 re-review N4: `* 1; ...` continuing an expression is
 * code). Every `/*` must open a line (slashProblems), so a `/*` the lexer misreads mid-line cannot hide lines.
 */
export function rawCodeLines(src, code = lex(src).code) {
  const codeLines = code.split('\n');
  return src
    .split('\n')
    .map((l, i) => {
      if (/^\s*\/\//.test(l)) return spaces(l);
      if (/^\s*\/\*/.test(l)) {
        const end = l.indexOf('*/', l.indexOf('/*') + 2);
        return end < 0 ? spaces(l) : spaces(l.slice(0, end + 2)) + l.slice(end + 2);
      }
      if (/^\s*\*/.test(l) && !/\S/.test(codeLines[i] ?? '')) return spaces(l);
      return l;
    })
    .join('\n');
}

/** N4: every `/*` opens its line (only blanks before it), so a `/*` inside a misread regex or division is refused. */
function slashProblems(file, src) {
  for (const m of src.matchAll(/\/\*/g)) {
    const { start, line } = lineAt(src, m.index);
    if (/\S/.test(src.slice(start, m.index))) return [`${file} has a /* that does not open a line (block comments start their line): ${line.trim().slice(0, 120)}`];
  }
  return [];
}

/** Every statically imported (or re-exported) specifier in `src` (comments ignored), wherever it sits on its line. */
export function staticSpecifiers(src) {
  const code = stripComments(src);
  const out = [];
  // not anchored to a line start (Aegis step 8 re-review N1: `void 0; export * from '...'`)
  for (const m of code.matchAll(/\b(?:import|export)\b[^;'"`]*?\bfrom\s*['"]([^'"]+)['"]/g)) out.push(m[1]);
  for (const m of code.matchAll(/\bimport\s*['"]([^'"]+)['"]/g)) out.push(m[1]);
  return out;
}

const DECL = /^import (?:([A-Za-z_$][\w$]*)|\{ ?([A-Za-z_$][\w$]*(?:, ?[A-Za-z_$][\w$]*)*),? ?\}) from '([^'\\\n]+)';[ \t]*$/;

/** A launcher source's only exports: column-0 declarations (no re-export, no `export *`, no `export { }`). */
const EXPORT_DECL = /^export (?:const|let|function|async function|class) /;

/** N1: every `export` token is a column-0 declaration, and every `from '<spec>'` sits on an import declaration. */
function exportProblems(file, code, bare, rawCode) {
  const problems = [];
  for (const text of [code, rawCode]) {
    for (const m of text.matchAll(/\bexport\b/g)) {
      const { start, line } = lineAt(text, m.index);
      if (start === m.index && EXPORT_DECL.test(line)) continue;
      problems.push(`${file} has an export that is not a column-0 \`export const|let|function|async function|class\` declaration (a re-export?): ${line.trim().slice(0, 120)}`);
    }
  }
  for (const text of [bare, rawCode]) {
    for (const m of text.matchAll(/\bfrom\s*['"]/g)) {
      const { line } = lineAt(text === bare ? code : text, m.index);
      if (DECL.test(line)) continue;
      problems.push(`${file} has a \`from '<spec>'\` that is not on an import declaration: ${line.trim().slice(0, 120)}`);
    }
  }
  return problems;
}

/**
 * N2: every `process` token is `process.<PROCESS_MEMBERS>`, except gnomon-app.js's one SCRUB_DECL (the only
 * process.env). `texts`: the lexed `bare` text and the raw code lines.
 */
function processProblems(file, texts) {
  const problems = [];
  for (let text of texts) {
    if (file === 'gnomon-app.js' && text.split(SCRUB_DECL).length === 2) text = text.replace(SCRUB_DECL, spaces(SCRUB_DECL));
    for (const m of text.matchAll(/\bprocess\b/g)) {
      const member = /^process\.([A-Za-z_$][\w$]*)/.exec(text.slice(m.index))?.[1];
      if (member === undefined) problems.push(`${file} reaches process other than through process.<${PROCESS_MEMBERS.join('|')}> (no alias, ?. or computed access): ${lineAt(text, m.index).line.trim().slice(0, 120)}`);
      else if (member === 'env') problems.push(`${file} reads process.env${file === 'gnomon-app.js' ? ` other than in \`${SCRUB_DECL}\`` : ' (launch.js never may)'}`);
      else if (!PROCESS_MEMBERS.includes(member)) problems.push(`${file} uses process.${member}: only process.${PROCESS_MEMBERS.join(', process.')} are allowed`);
    }
  }
  return problems;
}

/** Problems with the `import` tokens of one launcher source (its comment-blanked `code` and its `rawCode` lines). */
function importProblems(file, code, rawCode) {
  const problems = [];
  for (const text of [code, rawCode]) {
    for (const m of text.matchAll(/\bimport\b/g)) {
      if (text.startsWith('import.meta', m.index)) continue;
      const { start, line } = lineAt(text, m.index);
      if (start === m.index && DECL.test(line)) continue;
      problems.push(`${file} has an import that is not a one-line \`import ... from '<spec>';\` declaration or import.meta: ${line.trim().slice(0, 120)}`);
    }
  }
  for (const line of code.split('\n')) {
    const m = DECL.exec(line);
    if (!m) continue;
    const [, def, names, spec] = m;
    const named = names ? names.split(',').map((s) => s.trim()) : [];
    if (spec === SIBLING && file === 'launch.js') {
      const off = def ? [def] : named.filter((x) => !SIBLING_IMPORTS.includes(x));
      if (off.length) problems.push(`${file} imports ${off.join(', ')} from ${SIBLING}: only ${SIBLING_IMPORTS.join(', ')} are allowed`);
      continue;
    }
    const allow = ALLOWED_IMPORTS[spec];
    if (!allow) continue; // reported by the specifier check
    if (def && def !== allow.default) problems.push(`${file} imports ${spec} as a default (${def}): ${allow.default ? `only \`import ${allow.default} from '${spec}'\`` : 'named imports only'}`);
    const off = named.filter((x) => !(allow.named ?? []).includes(x));
    if (off.length) problems.push(`${file} imports ${off.join(', ')} from ${spec}: only ${(allow.named ?? []).join(', ') || 'its default'} allowed`);
  }
  return problems;
}

/** Problems with one launcher source (empty = ok). `file` is its base name. */
export function sourceProblems(file, src) {
  const problems = [];
  const { code, bare } = lex(src);
  const rawCode = rawCodeLines(src, code);
  const bad = staticSpecifiers(src).filter((s) => !Object.hasOwn(ALLOWED_IMPORTS, s) && !(file === 'launch.js' && s === SIBLING));
  if (bad.length) problems.push(`${file} imports ${bad.join(', ')}: only the built-ins ${Object.keys(ALLOWED_IMPORTS).join(', ')}${file === 'launch.js' ? ` and ${SIBLING}` : ''} are allowed`);
  problems.push(...importProblems(file, code, rawCode));
  problems.push(...exportProblems(file, code, bare, rawCode));
  problems.push(...slashProblems(file, src));
  if (/\bexport\s*(?:\*|\{)/.test(code) || /\bexport\s*(?:\*|\{)/.test(rawCode)) problems.push(`${file} re-exports (export * / export { })`);
  if (/\bimport\s*\(/.test(code) || /\bimport\s*\(/.test(rawCode)) problems.push(`${file} has a dynamic import()`);
  if (/\brequire\s*[(.]/.test(code) || /\brequire\s*[(.]/.test(rawCode)) problems.push(`${file} uses require`);
  // every call must be `createRequire(<from>).resolve(`: its result is never called as require
  for (const m of code.matchAll(/\bcreateRequire\s*\(/g)) {
    if (!/^createRequire\s*\([^()]*\)\s*\.resolve\s*\(/.test(code.slice(m.index))) problems.push(`${file} uses createRequire other than createRequire(<from>).resolve(...)`);
  }
  const unhinted = (t) => t.split(GLOBAL_HINT).join(spaces(GLOBAL_HINT));
  for (const [re, what] of BANNED) {
    if (re.test(unhinted(code)) || re.test(unhinted(rawCode))) problems.push(`${file} uses ${what}: banned in the launcher (it evaluates code, loads code past the import allow-list, writes through a prototype or the global object, or runs the user's Node)`);
  }
  problems.push(...processProblems(file, [bare, rawCode]));
  return [...new Set(problems)];
}

/**
 * The `{ ... }` block that starts at the first `{` at or after `from` (brace-balanced): { body, start, end }, or
 * null. Run it on lexed `bare` text, so a brace inside a comment, string or regex never counts.
 */
function blockAt(src, from) {
  const open = src.indexOf('{', from);
  if (from < 0 || open < 0) return null;
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return { body: src.slice(open + 1, i), start: open + 1, end: i };
  }
  return null;
}

/** Problems with launch.js's API, its entries and its test seams (empty = ok). */
export function entryProblems(src) {
  const problems = [];
  const { code, bare } = lex(src);
  if (!LAUNCHER_API_RE.test(code)) problems.push("launch.js does not export LAUNCHER_API = 'gnomon-launcher:v<n>'");
  if (/ALLOW_UNSIGNED_FOR_TESTS/.test(code)) problems.push('launch.js names ALLOW_UNSIGNED_FOR_TESTS');
  // Aegis step 8 re-review N4: the same checks on the raw code lines, so a lexer misled by a regex or a division
  // (`if (1) /\//.test(''); run(...)`, `n++ / 1, q = run(...) / 1`) cannot hide a call or a seam
  const rawCode = rawCodeLines(src, code);
  for (const [text, re] of [
    [bare, /\brun\b/g],
    [rawCode, /\brun\s*\(/g],
  ]) {
    const runs = (text.match(re) ?? []).length;
    if (runs !== 2) {
      problems.push(`launch.js names run ${runs} times: only its declaration and the one call in launch() are allowed`);
      break;
    }
  }
  // run's seams: pinned expressions inside run's body, and nowhere else
  const decls = bare.split(RUN_DECL).length - 1;
  let outside = bare;
  let rawOutside = rawCode;
  if (decls !== 1 || rawCode.split(RUN_DECL).length !== 2) problems.push(`launch.js must declare \`${RUN_DECL}\` exactly once (found ${decls})`);
  else {
    const at = bare.indexOf(RUN_DECL);
    const blk = blockAt(bare, at + RUN_DECL.length - 1);
    // read raw, run's body ends at the first line that is just `}` (the lexer's brace count must agree)
    const close = /\n\}[ \t]*(?:\n|$)/.exec(src.slice(at));
    if (!blk) problems.push('launch.js: run has no body');
    else if (!close || blk.end !== at + close.index + 1 || rawCode.indexOf(RUN_DECL) !== at) problems.push("launch.js: run's body does not end at the first line that is just `}` after its declaration");
    else {
      const blankRun = (t) => t.slice(0, at) + spaces(t.slice(at, blk.end + 1)) + t.slice(blk.end + 1);
      outside = blankRun(bare);
      rawOutside = blankRun(rawCode);
      for (const [text, read] of [
        [blk.body, (seam) => lex(seam).bare],
        [rawCode.slice(blk.start, blk.end), (seam) => seam],
      ]) {
        let body = text;
        for (const seam of [...RUN_SEAMS].sort((a, b) => b.length - a.length)) {
          const s = read(seam);
          const n = body.split(s).length - 1;
          if (n !== 1) problems.push(`launch.js: run's body has \`${seam}\` ${n} times, not once (each test seam's value is pinned)`);
          body = body.split(s).join(spaces(s));
        }
        const left = body.match(/\b(?:o|verifyApp|installDir|ditto|open|resolve|from)\b/);
        if (left) problems.push(`launch.js: run's body uses ${left[0]} outside its pinned seam expressions`);
      }
    }
  }
  // `from`, `resolve` and `open` are ordinary words outside run (imports, path.resolve, resolveOwned's from): there
  // only their use as an object key is a seam
  for (const text of [outside, rawOutside]) {
    const leak = text.match(/\b(?:o|verifyApp|installDir|ditto)\b|\b(?:open|resolve|from)\s*:/);
    if (leak) problems.push(`launch.js names the test seam ${leak[0].replace(/\s+/g, '')} outside run's body`);
  }
  const decl = /^export (?:async )?function launch\((\w+)\)\s*\{/m.exec(bare);
  if (!decl) problems.push('launch.js does not export function launch(argv)');
  else {
    const body = blockAt(bare, decl.index + decl[0].length - 1)?.body ?? '';
    const calls = [...body.matchAll(/\brun\s*\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g)].map((m) => m[1].trim());
    if (calls.length !== 1) problems.push(`launch() calls run ${calls.length} times, not once`);
    else if (calls[0] !== decl[1] && calls[0] !== `[...${decl[1]}]`) problems.push(`launch() calls run(${calls[0]}): it must pass its argv only, no test seam`);
  }
  const main = /^if \(isMain\)\s*\{/m.exec(bare);
  if (!main) problems.push('launch.js has no `if (isMain) {` entry');
  else {
    const body = blockAt(bare, main.index + main[0].length - 1)?.body ?? '';
    if (!/\blaunch\(process\.argv\.slice\(2\)\)/.test(body)) problems.push('the isMain entry does not call launch(process.argv.slice(2))');
    if (/\brun\s*\(/.test(body)) problems.push('the isMain entry calls run (a test seam) instead of launch');
    if (/verifyApp|installDir|ALLOW_UNSIGNED|resolve\s*:|open\s*:|from\s*:/.test(body)) problems.push('the isMain entry passes a test seam');
  }
  if ((bare.match(/^if \(isMain\)/gm) ?? []).length > 1) problems.push('launch.js has more than one isMain entry');
  return [...new Set(problems)];
}

/** Problems with gnomon-app.js's verifier defaults and its codesign check (empty = ok). */
export function appProblems(src) {
  const problems = [];
  const { code, bare } = lex(src);
  const lines = new Set(code.split('\n').map((l) => l.trimEnd()));
  for (const want of PINNED_LINES) if (!lines.has(want)) problems.push(`gnomon-app.js does not declare, as pinned: ${want.slice(0, 48)}...`);
  if (!/^export async function ensureApp\(\{[^)]*?\bverifyApp = codesignVerifyApp\s*[,}]/m.test(code)) problems.push('gnomon-app.js: ensureApp does not default verifyApp = codesignVerifyApp');
  if (!/^export function launchApp\(installed, args, \{[^)]*?\bverifyApp = codesignVerifyApp\s*[,}]/m.test(code)) problems.push('gnomon-app.js: launchApp does not default verifyApp = codesignVerifyApp');
  // read lexed and raw (Aegis step 8 re-review N4: a misled lexer must not hide an assignment or a call site)
  const rawCode = rawCodeLines(src, code);
  for (const text of [bare, rawCode]) {
    const assigns = (text.match(/\bverifyApp\s*(?:=(?![=>])|\?\?=|\|\|=|&&=)/g) ?? []).length;
    if (assigns !== 2) problems.push(`gnomon-app.js assigns verifyApp ${assigns} times: only the ensureApp and launchApp defaults may`);
    // N3: the production verifier itself is never reassigned
    if (/\bcodesignVerifyApp\s*(?:=(?!=)|\?\?=|\|\|=|&&=)/.test(text)) problems.push('gnomon-app.js assigns codesignVerifyApp: the production verifier is never replaced');
  }
  // N3: each call of the verifier, as written, as many times as it is
  for (const text of [code, rawCode]) {
    for (const [call, want] of VERIFY_CALLS) {
      const n = text.split(call).length - 1;
      if (n !== want) problems.push(`gnomon-app.js has \`${call}\` ${n} times, not ${want} (the verifier's call sites are pinned)`);
    }
  }
  const at = bare.indexOf(CODESIGN_DECL);
  if (at < 0 || bare.indexOf(CODESIGN_DECL, at + 1) >= 0) problems.push(`gnomon-app.js must declare \`${CODESIGN_DECL}\` exactly once`);
  else {
    const blk = blockAt(bare, at + CODESIGN_DECL.length - 1);
    const body = blk ? code.slice(blk.start, blk.end) : '';
    if (body.split(CODESIGN_CALL).length !== 2) problems.push('gnomon-app.js: codesignVerifyApp does not run exactly /usr/bin/codesign --verify --strict --deep -R=${WRAPPER_REQUIREMENT} <app>');
    if (!body.includes(CODESIGN_REFUSAL)) problems.push("gnomon-app.js: codesignVerifyApp does not refuse ('signature') when codesign fails");
    // N3: the whole body, statement by statement, read lexed and raw
    const statements = (t) => t.split('\n').map((l) => l.trim()).filter(Boolean);
    const rawBody = blk ? rawCode.slice(blk.start, blk.end) : '';
    for (const b of [body, rawBody]) {
      const got = statements(b);
      if (got.length !== CODESIGN_BODY.length || got.some((l, i) => l !== CODESIGN_BODY[i])) {
        problems.push("gnomon-app.js: codesignVerifyApp's body is not exactly its two pinned statements (CODESIGN_BODY)");
        break;
      }
    }
  }
  return [...new Set(problems)];
}

/**
 * Problems with a launcher folder (empty = OK): the source folder, or an extracted tarball's `package/launcher`.
 * @param {string} dir
 * @returns {string[]}
 */
export function launcherProblems(dir) {
  const problems = [];
  try {
    const st = lstatSync(dir);
    if (st.isSymbolicLink() || !st.isDirectory()) return [`${dir} is not a plain directory`];
  } catch {
    return [`no launcher folder at ${dir}`];
  }
  const sources = {};
  for (const f of LAUNCHER_FILES) {
    const p = path.join(dir, f);
    let st;
    try {
      st = lstatSync(p);
    } catch {
      problems.push(`launcher/${f} is missing`);
      continue;
    }
    if (!st.isFile()) {
      problems.push(`launcher/${f} is not a regular file${st.isSymbolicLink() ? ' (a symlink)' : ''}`);
      continue;
    }
    sources[f] = readFileSync(p, 'utf8');
    problems.push(...sourceProblems(f, sources[f]).map((m) => `launcher/${m}`));
  }
  if (sources['launch.js'] !== undefined) problems.push(...entryProblems(sources['launch.js']).map((m) => `launcher/${m}`));
  if (sources['gnomon-app.js'] !== undefined) problems.push(...appProblems(sources['gnomon-app.js']).map((m) => `launcher/${m}`));
  return problems;
}

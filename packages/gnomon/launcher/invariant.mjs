// @symbol #gnomon-launcher
//
// The launcher's static invariant (D5, gnomon-split cut plan v2 §4.2 and §5.1): ONE check, used by
// test/launcher-install.test.ts on the source folder and by scripts/gate-gnomon-publish.mjs on the packed tarball's
// launcher/ folder. paradigm's trampoline imports launch.js into its own process, so what that file may load and run
// is the whole trust question:
//   - launch.js and gnomon-app.js are present and are regular files (not symlinks), in a folder that is not a symlink;
//   - every static import is a `node:` built-in, plus `./gnomon-app.js` from launch.js; no dynamic import(), no
//     require (createRequire is used only for `.resolve`), no eval / new Function / node:vm, no child_process fork,
//     no process.execPath (Gnomon never runs on the user's Node);
//   - launch.js exports LAUNCHER_API (a 'gnomon-launcher:v<n>' id) and `launch(argv)`;
//   - no test seam is reachable from `launch` or the `isMain` entry: `launch` calls run(<its argv>) with ONE argument,
//     the entry calls launch(process.argv.slice(2)) and nothing else of run, and launch.js never names the
//     ALLOW_UNSIGNED_FOR_TESTS verifier.
// node: built-ins only, so the gate can run it against an extracted tarball.
import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const LAUNCHER_FILES = Object.freeze(['launch.js', 'gnomon-app.js']);
export const SIBLING = './gnomon-app.js';
export const LAUNCHER_API_RE = /^export const LAUNCHER_API = '(gnomon-launcher:v[1-9][0-9]*)';$/m;

/** Every statically imported (or re-exported) specifier in `src`. */
export function staticSpecifiers(src) {
  const out = [];
  for (const m of src.matchAll(/^\s*(?:import|export)\b[^;'"`]*?\bfrom\s*['"]([^'"]+)['"]/gm)) out.push(m[1]);
  for (const m of src.matchAll(/^\s*import\s*['"]([^'"]+)['"]/gm)) out.push(m[1]);
  return out;
}

/** The text of the `{ ... }` block that starts at the first `{` at or after `from` (brace-balanced), or null. */
function blockAt(src, from) {
  const open = src.indexOf('{', from);
  if (from < 0 || open < 0) return null;
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(open + 1, i);
  }
  return null;
}

/** Problems with one launcher source (empty = ok). `file` is its base name. */
export function sourceProblems(file, src) {
  const problems = [];
  const bad = staticSpecifiers(src).filter((s) => !s.startsWith('node:') && !(file === 'launch.js' && s === SIBLING));
  if (bad.length) problems.push(`${file} imports ${bad.join(', ')}: only node: built-ins${file === 'launch.js' ? ` and ${SIBLING}` : ''} are allowed`);
  if (/\bimport\s*\(/.test(src)) problems.push(`${file} has a dynamic import()`);
  if (/\brequire\s*[(.]/.test(src)) problems.push(`${file} uses require`);
  // every call must be `createRequire(<from>).resolve(`: its result is never called as require (the import line
  // `import { createRequire } from 'node:module'` is not a call)
  for (const m of src.matchAll(/\bcreateRequire\s*\(/g)) {
    if (!/^createRequire\s*\([^()]*\)\s*\.resolve\s*\(/.test(src.slice(m.index))) problems.push(`${file} uses createRequire other than createRequire(<from>).resolve(...)`);
  }
  if (/\beval\s*\(/.test(src) || /\bnew\s+Function\s*\(/.test(src) || /['"]node:vm['"]/.test(src)) problems.push(`${file} evaluates code (eval, new Function or node:vm)`);
  if (/\bfork\s*\(/.test(src)) problems.push(`${file} forks a node process`);
  if (/process\.execPath/.test(src)) problems.push(`${file} names process.execPath (Gnomon never runs on the user's Node)`);
  return problems;
}

/** Problems with launch.js's API and its entries (empty = ok). */
export function entryProblems(src) {
  const problems = [];
  if (!LAUNCHER_API_RE.test(src)) problems.push("launch.js does not export LAUNCHER_API = 'gnomon-launcher:v<n>'");
  if (/ALLOW_UNSIGNED_FOR_TESTS/.test(src)) problems.push('launch.js names ALLOW_UNSIGNED_FOR_TESTS');
  const decl = /^export (?:async )?function launch\((\w+)\)\s*\{/m.exec(src);
  if (!decl) problems.push('launch.js does not export function launch(argv)');
  else {
    const body = blockAt(src, decl.index + decl[0].length - 1) ?? '';
    const calls = [...body.matchAll(/\brun\s*\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g)].map((m) => m[1].trim());
    if (calls.length !== 1) problems.push(`launch() calls run ${calls.length} times, not once`);
    else if (calls[0] !== decl[1] && calls[0] !== `[...${decl[1]}]`) problems.push(`launch() calls run(${calls[0]}): it must pass its argv only, no test seam`);
  }
  const main = /^if \(isMain\)\s*\{/m.exec(src);
  if (!main) problems.push('launch.js has no `if (isMain) {` entry');
  else {
    const body = blockAt(src, main.index + main[0].length - 1) ?? '';
    if (!/\blaunch\(process\.argv\.slice\(2\)\)/.test(body)) problems.push('the isMain entry does not call launch(process.argv.slice(2))');
    if (/\brun\s*\(/.test(body)) problems.push('the isMain entry calls run (a test seam) instead of launch');
    if (/verifyApp|installDir|ALLOW_UNSIGNED|resolve\s*:|open\s*:|from\s*:/.test(body)) problems.push('the isMain entry passes a test seam');
  }
  if ((src.match(/^if \(isMain\)/gm) ?? []).length > 1) problems.push('launch.js has more than one isMain entry');
  return problems;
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
  return problems;
}

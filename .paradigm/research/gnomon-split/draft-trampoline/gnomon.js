#!/usr/bin/env node
// @symbol #gnomon-shim
//
// DRAFT (a-gnomon step 6g, for Aegis in step 8; lands in a-paradigm as packages/paradigm/bin/gnomon.js in step 10).
// `gnomon` from @a-company/paradigm, a trampoline (D5, gnomon-split cut plan v2 section 4.2). npm does not link a
// dependency's bins on a global install, so paradigm keeps this bin; the installer and launcher live in
// @a-company/gnomon (launcher/launch.js and its sibling launcher/gnomon-app.js). node: built-ins only, and a single
// dynamic module load, of the checked launcher path:
//   1. read paradigm's exact pin on @a-company/gnomon from its own package.json;
//   2. resolve @a-company/gnomon inside THIS paradigm's install (allowedRoots / resolveOwned, Aegis M3 medium 3);
//   3. its version must equal the pin;
//   4. each of <realpath gnomon>/launcher/launch.js and launcher/gnomon-app.js must be a regular file (not a
//      symlink) whose realpath is exactly that path, so a launcher/ folder symlinked elsewhere, even to another
//      folder inside gnomon, is refused;
//   5. load launch.js; 6. its LAUNCHER_API must be an id this paradigm accepts, and it must export a launch function;
//   7. exit with launch(argv).
// The path checks in steps 2-4 are the trust boundary. The LAUNCHER_API check in step 6 is a compatibility check, not
// a security control: code that passed steps 2-4 can claim any id.
// findLauncher's result is frozen, so nothing between the checks and the load can repoint found.launcher.
// Missing gnomon: the REINSTALL line, exit 69. Any refusal, or a launcher that fails to load: one line, exit 69.
// launch throwing, rejecting, or resolving anything but an integer 0..255: one line, exit 70. No stack trace reaches
// the user.
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ACCEPTED_LAUNCHER_APIS = Object.freeze(['gnomon-launcher:v1']);
export const EXIT_UNSUPPORTED = 69; // EX_UNAVAILABLE
export const EXIT_SOFTWARE = 70; // EX_SOFTWARE: the launcher failed while running
const GNOMON = '@a-company/gnomon';
const HOW = 'the way you installed it: npm i -g @a-company/paradigm (global) or npm i @a-company/paradigm (in your project)';
const HINT = `reinstall paradigm ${HOW}`;
const REINSTALL = `Gnomon is not installed beside paradigm; ${HINT}`;
const LAUNCHER_FILES = Object.freeze(['launch.js', 'gnomon-app.js']);

const real = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};
const within = (file, root) => file.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

/** Where this paradigm's install may hold its dependencies (realpath'd): its node_modules, the one it is hoisted into, the workspace in dev. */
export function allowedRoots(paradigmRoot) {
  const roots = [path.join(paradigmRoot, 'node_modules')];
  const parent = path.dirname(paradigmRoot);
  const nm = path.basename(parent).startsWith('@') ? path.dirname(parent) : parent;
  if (path.basename(nm) === 'node_modules') roots.push(nm);
  if (path.basename(parent) === 'packages') {
    const repo = path.dirname(parent);
    try {
      const rootPkg = JSON.parse(readFileSync(path.join(repo, 'package.json'), 'utf8'));
      if (Array.isArray(rootPkg.workspaces) && existsSync(path.join(paradigmRoot, 'package.json'))) roots.push(path.join(repo, 'node_modules'), parent);
    } catch {
      /* not a workspace */
    }
  }
  return roots.map(real);
}

/** Resolve `name/package.json` from `from`, realpath it, and require it inside `roots` with that name; else null. */
function resolveOwned(name, from, roots) {
  let pj;
  try {
    pj = realpathSync(createRequire(from).resolve(`${name}/package.json`));
  } catch {
    return null;
  }
  if (!roots.some((r) => within(pj, r))) return { refused: `${name} resolved to ${path.dirname(pj)}, outside this paradigm install; refused` };
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(pj, 'utf8'));
  } catch {
    return { refused: `${pj} is not readable JSON; refused` };
  }
  if (pkg?.name !== name) return { refused: `${pj} is not ${name}; refused` };
  return { pj, pkg };
}

/** The checked launcher path, or { refused } (steps 1-4), frozen. `from` is this file (tests point it into a fixture tree). */
export function findLauncher(from = fileURLToPath(import.meta.url)) {
  return Object.freeze(checkLauncher(from));
}

function checkLauncher(from) {
  const paradigmRoot = real(path.resolve(path.dirname(from), '..'));
  let pin;
  try {
    pin = JSON.parse(readFileSync(path.join(paradigmRoot, 'package.json'), 'utf8')).dependencies?.[GNOMON];
  } catch {
    /* reported below */
  }
  if (typeof pin !== 'string' || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(pin)) return { refused: `paradigm's package.json pins no exact ${GNOMON} version; ${HINT}` };
  const g = resolveOwned(GNOMON, from, allowedRoots(paradigmRoot));
  if (!g) return { refused: REINSTALL };
  if (g.refused) return g;
  if (g.pkg.version !== pin) return { refused: `${GNOMON} is ${g.pkg.version}, but this paradigm needs ${pin}; ${HINT}` };
  const gnomonRoot = path.dirname(g.pj); // g.pj is realpath'd, so this is <realpath gnomon>
  for (const file of LAUNCHER_FILES) {
    const want = path.join(gnomonRoot, 'launcher', file);
    let st;
    try {
      st = lstatSync(want);
    } catch {
      return { refused: `${GNOMON} ${pin} has no launcher/${file}; ${HINT}` };
    }
    if (!st.isFile() || real(want) !== want) return { refused: `${want} is not a regular file inside ${gnomonRoot}; refused` };
  }
  const launcher = path.join(gnomonRoot, 'launcher', 'launch.js');
  return { launcher };
}

/** The first line of an error, for a one-line report. */
function firstLine(e) {
  let text;
  try {
    text = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  } catch {
    text = 'an unprintable error';
  }
  return String(text).split('\n')[0].trim() || 'an unknown error';
}

const isMain = (() => {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

const fail = (line, code) => {
  process.stderr.write(`${line}\n`);
  process.exitCode = code;
};

if (isMain) {
  const found = findLauncher();
  if (found.refused) fail(found.refused, EXIT_UNSUPPORTED);
  else {
    let m = null;
    try {
      m = await import(pathToFileURL(found.launcher).href);
    } catch (e) {
      fail(`${found.launcher} failed to load (${firstLine(e)}); ${HINT}`, EXIT_UNSUPPORTED);
    }
    if (m === null) {
      /* reported above */
    } else if (!ACCEPTED_LAUNCHER_APIS.includes(m.LAUNCHER_API)) {
      fail(`${found.launcher} speaks launcher API ${String(m.LAUNCHER_API)}, not one this paradigm accepts (${ACCEPTED_LAUNCHER_APIS.join(', ')}); update paradigm ${HOW}`, EXIT_UNSUPPORTED);
    } else if (typeof m.launch !== 'function') {
      fail(`${found.launcher} exports no launch function; ${HINT}`, EXIT_UNSUPPORTED);
    } else {
      try {
        const code = await m.launch(process.argv.slice(2));
        if (Number.isInteger(code) && code >= 0 && code <= 255) process.exitCode = code;
        else fail(`gnomon's launcher returned ${typeof code === 'number' ? String(code) : typeof code}, not an exit code from 0 to 255`, EXIT_SOFTWARE);
      } catch (e) {
        fail(`gnomon's launcher failed: ${firstLine(e)}`, EXIT_SOFTWARE);
      }
    }
  }
}

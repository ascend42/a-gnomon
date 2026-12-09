#!/usr/bin/env node
// @symbol #gnomon-shim
//
// DRAFT (a-gnomon step 6g, for Aegis in step 8; lands in a-paradigm as packages/paradigm/bin/gnomon.js in step 10).
// `gnomon` from @a-company/paradigm, a trampoline (D5, gnomon-split cut plan v2 section 4.2). npm does not link a
// dependency's bins on a global install, so paradigm keeps this bin; the installer and launcher live in
// @a-company/gnomon (launcher/launch.js). node: built-ins only, one dynamic import (the checked launcher path):
//   1. read paradigm's exact pin on @a-company/gnomon from its own package.json;
//   2. resolve @a-company/gnomon inside THIS paradigm's install (allowedRoots / resolveOwned, Aegis M3 medium 3);
//   3. its version must equal the pin;
//   4. <realpath gnomon>/launcher/launch.js must be a regular file (not a symlink) whose realpath is inside gnomon;
//   5. import it; 6. its LAUNCHER_API must be an id this paradigm accepts; 7. exit with launch(argv).
// Missing gnomon: the REINSTALL line, exit 69. Any refusal: one line, exit 69.
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ACCEPTED_LAUNCHER_APIS = Object.freeze(['gnomon-launcher:v1']);
export const EXIT_UNSUPPORTED = 69; // EX_UNAVAILABLE
const GNOMON = '@a-company/gnomon';
const REINSTALL = 'Gnomon is not installed beside paradigm; reinstall with: npm i -g @a-company/paradigm';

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
  if (pkg.name !== name) return { refused: `${pj} is not ${name}; refused` };
  return { pj, pkg };
}

/** The checked launcher path, or { refused } (steps 1-4). `from` is this file (tests point it into a fixture tree). */
export function findLauncher(from = fileURLToPath(import.meta.url)) {
  const paradigmRoot = real(path.resolve(path.dirname(from), '..'));
  let pin;
  try {
    pin = JSON.parse(readFileSync(path.join(paradigmRoot, 'package.json'), 'utf8')).dependencies?.[GNOMON];
  } catch {
    /* reported below */
  }
  if (typeof pin !== 'string' || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(pin)) return { refused: `paradigm's package.json pins no exact ${GNOMON} version; reinstall with: npm i -g @a-company/paradigm` };
  const g = resolveOwned(GNOMON, from, allowedRoots(paradigmRoot));
  if (!g) return { refused: REINSTALL };
  if (g.refused) return g;
  if (g.pkg.version !== pin) return { refused: `${GNOMON} is ${g.pkg.version}, but this paradigm needs ${pin}; reinstall with: npm i -g @a-company/paradigm` };
  const gnomonRoot = path.dirname(g.pj);
  const launcher = path.join(gnomonRoot, 'launcher', 'launch.js');
  let st;
  try {
    st = lstatSync(launcher);
  } catch {
    return { refused: `${GNOMON} ${pin} has no launcher/launch.js; reinstall with: npm i -g @a-company/paradigm` };
  }
  if (!st.isFile() || !within(real(launcher), gnomonRoot)) return { refused: `${launcher} is not a regular file inside ${gnomonRoot}; refused` };
  return { launcher };
}

const isMain = (() => {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) {
  const found = findLauncher();
  if (found.refused) {
    process.stderr.write(`${found.refused}\n`);
    process.exitCode = EXIT_UNSUPPORTED;
  } else {
    const m = await import(pathToFileURL(found.launcher).href);
    if (!ACCEPTED_LAUNCHER_APIS.includes(m.LAUNCHER_API) || typeof m.launch !== 'function') {
      process.stderr.write(`${found.launcher} speaks launcher API ${String(m.LAUNCHER_API)}, not one this paradigm accepts (${ACCEPTED_LAUNCHER_APIS.join(', ')}); update paradigm: npm i -g @a-company/paradigm\n`);
      process.exitCode = EXIT_UNSUPPORTED;
    } else process.exitCode = await m.launch(process.argv.slice(2));
  }
}

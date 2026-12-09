#!/usr/bin/env node
// @symbol #gnomon-launcher
//
// The Gnomon launcher (D5, gnomon-split cut plan v2 §4.2; from paradigm's `bin/gnomon.js` shim, T-2026-10-21-030 M3,
// T-2026-10-21-031 M4; TD-2026-10-21-758). @a-company/gnomon ships this file unbundled (`files: launcher`, export
// `./launcher`); paradigm's `gnomon` bin is a small trampoline that checks it and calls `launch(argv)` in process. It
// NEVER runs Gnomon on the user's Node: it works out its own package root (this file's `..`), resolves that package's
// @a-company/gnomon-darwin-<arch> platform package, installs (or upgrades) the signed Gnomon.app from that package's
// zip into /Applications or ~/Applications (gnomon-app.js ensureApp: pinned zip hash, codesign, atomic swap, a lock),
// then launches the INSTALLED app (gnomon-app.js launchApp). node: built-ins and the sibling gnomon-app.js only;
// nothing of the kernel (dist/) is ever imported here (Gnomon runs on the app's bundled Node). Off macOS, or when npm
// skipped the darwin platform package, it prints one plain line and exits non-zero: Gnomon runs on macOS only in 8.0.
// Gnomon 8.0 ships for Apple silicon Macs only (TD-2026-10-22-310): @a-company/gnomon-darwin-arm64 is the one platform
// package, and an Intel Mac gets UNSUPPORTED_INTEL. The arch is the MAC's, not Node's: an x64 Node under Rosetta on
// Apple silicon still gets the arm64 app (macArch).
// Aegis M3 medium 3: the platform package is realpath'd and must sit where THIS gnomon's install put it (gnomon's own
// node_modules, the node_modules gnomon sits in, or the workspace in dev) and carry the expected name; a package
// planted higher in the path or reached through NODE_PATH is refused. The static invariant (launcher/invariant.mjs
// launcherProblems) is checked by test/launcher-install.test.ts and by the publish gate.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appInstallDir, compiledAppZipPin, ensureApp, launchApp, scrubbedEnv, ShimRefused } from './gnomon-app.js';

/** The launcher API id. paradigm's trampoline accepts a set of ids; a breaking change to `launch` takes a new id. */
export const LAUNCHER_API = 'gnomon-launcher:v1';

export const UNSUPPORTED = 'Gnomon runs on macOS only in 8.0; Windows and Linux are planned';
export const UNSUPPORTED_INTEL = 'Gnomon 8.0 runs on Apple silicon Macs; Intel support is planned.';
export const EXIT_UNSUPPORTED = 69; // EX_UNAVAILABLE
export const EXIT_REFUSED = 77; // EX_NOPERM: the app could not be installed or verified
export const EXIT_SOFTWARE = 70; // EX_SOFTWARE: anything unexpected

export const REINSTALL = 'Gnomon is not installed beside paradigm; reinstall paradigm the way you installed it: npm i -g @a-company/paradigm (global) or npm i @a-company/paradigm (in your project)';
const GNOMON = '@a-company/gnomon';
/** How to reinstall, for a global install and a local one (Aegis step 8 L5, re-review T2). */
const REINSTALL_HOW = 'reinstall paradigm the way you installed it: npm i -g @a-company/paradigm (global) or npm i @a-company/paradigm (in your project)';

/** One sysctl value, '' when the key does not exist (an Intel Mac has no hw.optional.arm64) or sysctl fails. */
function sysctl(name) {
  try {
    const r = spawnSync('/usr/sbin/sysctl', ['-in', name], { encoding: 'utf8', timeout: 5000, env: scrubbedEnv() });
    return r.status === 0 ? String(r.stdout ?? '').trim() : '';
  } catch {
    return '';
  }
}

/**
 * The Mac's arch, which is not always Node's: an x64 Node running under Rosetta 2 on Apple silicon reports
 * process.arch 'x64', but the Mac is arm64 (sysctl.proc_translated is 1 for a translated process; hw.optional.arm64 is
 * 1 on Apple silicon hardware whatever the process). Only a genuine Intel Mac comes back 'x64'. `read` is for tests.
 */
export function macArch({ arch = process.arch, read = sysctl } = {}) {
  if (arch !== 'x64') return arch;
  return read('sysctl.proc_translated') === '1' || read('hw.optional.arm64') === '1' ? 'arm64' : 'x64';
}

const real = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};
const within = (file, root) => file.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

/**
 * The directories this gnomon's own install may hold its platform package in (all realpath'd): `<gnomon>/node_modules`
 * (nested), the node_modules gnomon itself sits in (hoisted beside it: a global paradigm install, a local install),
 * and in the a-gnomon workspace the workspace's node_modules and packages/ (dev).
 */
export function allowedRoots(gnomonRoot) {
  const roots = [path.join(gnomonRoot, 'node_modules')];
  const parent = path.dirname(gnomonRoot);
  const nm = path.basename(parent).startsWith('@') ? path.dirname(parent) : parent;
  if (path.basename(nm) === 'node_modules') roots.push(nm);
  if (path.basename(parent) === 'packages') {
    const repo = path.dirname(parent);
    try {
      const rootPkg = JSON.parse(readFileSync(path.join(repo, 'package.json'), 'utf8'));
      if (Array.isArray(rootPkg.workspaces) && existsSync(path.join(gnomonRoot, 'package.json'))) roots.push(path.join(repo, 'node_modules'), parent);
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
  if (!roots.some((r) => within(pj, r))) return { refused: `${name} resolved to ${path.dirname(pj)}, outside this gnomon install; refused (align the @a-company/gnomon versions or run npm dedupe)` };
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(pj, 'utf8'));
  } catch {
    return { refused: `${pj} is not readable JSON; refused` };
  }
  if (pkg.name !== name) return { refused: `${pj} is not ${name}; refused` };
  return { pj, pkg };
}

/**
 * Where this gnomon's packages are, or why Gnomon cannot run here. `from` is this launcher's file (tests point it
 * into a fixture tree); its package root (launcher/..) is the gnomon package, and bounds where the platform package
 * may live.
 * @returns {{ ok: true, gnomonPackage: string, platformPackage: string, version: string } | { ok: false, message: string }}
 */
export function resolveGnomon({ platform = process.platform, arch = platform === 'darwin' ? macArch() : process.arch, nodeArch = process.arch, from = fileURLToPath(import.meta.url) } = {}) {
  if (platform !== 'darwin') return { ok: false, message: UNSUPPORTED };
  if (arch === 'x64') return { ok: false, message: UNSUPPORTED_INTEL }; // Apple silicon only in 8.0 (TD-2026-10-22-310)
  if (arch !== 'arm64') return { ok: false, message: UNSUPPORTED };
  const gnomonRoot = real(path.resolve(path.dirname(from), '..'));
  const pkgJson = path.join(gnomonRoot, 'package.json');
  let own;
  try {
    own = JSON.parse(readFileSync(pkgJson, 'utf8'));
  } catch {
    return { ok: false, message: REINSTALL };
  }
  if (own?.name !== GNOMON) return { ok: false, message: `${pkgJson} is not ${GNOMON}; refused` };
  // resolved FROM the gnomon package: the platform package is its optional dependency
  const p = resolveOwned(`@a-company/gnomon-darwin-${arch}`, pkgJson, allowedRoots(gnomonRoot));
  if (!p) {
    // npm filters optional dependencies by NODE's arch, so an x64 Node under Rosetta skipped the arm64 package
    if (nodeArch !== arch) return { ok: false, message: `this Node is ${nodeArch} (Rosetta), so npm skipped @a-company/gnomon-darwin-${arch}; install an ${arch} Node, then ${REINSTALL_HOW}` };
    return { ok: false, message: UNSUPPORTED };
  }
  if (p.refused) return { ok: false, message: p.refused };
  const version = own.version;
  if (typeof version !== 'string' || p.pkg.version !== version) return { ok: false, message: `@a-company/gnomon ${version} and @a-company/gnomon-darwin-${arch} ${p.pkg.version} do not match; ${REINSTALL_HOW}` };
  return { ok: true, gnomonPackage: gnomonRoot, platformPackage: path.dirname(p.pj), version };
}

const say = (line) => process.stderr.write(`gnomon: ${line}\n`);

function report(e) {
  if (e.step === 'installing') say(`installing Gnomon ${e.to} in ${e.dir} ...`);
  else if (e.step === 'upgrading') say(`updating Gnomon ${e.from} to ${e.to} in ${e.dir} ...`);
  else if (e.step === 'upgraded') say(`Gnomon ${e.version} is installed. If Gnomon was open, quit it (Cmd-Q) and run gnomon again to use it.`);
  else if (e.step === 'rejected') say(`${e.app} failed verification (${e.why}); it was NOT opened and was moved to ${e.movedTo}. Reinstalling Gnomon from the verified package.`);
  else if (e.step === 'discarded') say(`discarded ${e.app}, an interrupted install's copy that failed verification (${e.why})`);
  else if (e.step === 'reinstalled') say(`Gnomon ${e.version} is reinstalled.`);
}

/**
 * TESTS ONLY: the whole `gnomon` command with its seams. Resolve, install or upgrade the app, launch it; resolves to
 * the exit code. `o` (platform, arch, nodeArch, from, resolve, installDir, verifyApp, open) exists for tests; `launch`
 * and the CLI entry below never pass it (launcherProblems falsifies that statically), so the codesign verifier, this
 * file's own package root and the real install dir always apply.
 */
export async function run(args, o = {}) {
  const platform = o.platform ?? process.platform;
  const arch = o.arch ?? (platform === 'darwin' ? macArch() : process.arch);
  const r = (o.resolve ?? resolveGnomon)({ platform, arch, ...(o.nodeArch ? { nodeArch: o.nodeArch } : {}), ...(o.from ? { from: o.from } : {}) });
  if (!r.ok) {
    process.stderr.write(`${r.message}\n`);
    return EXIT_UNSUPPORTED;
  }
  try {
    const sha256 = compiledAppZipPin(r.gnomonPackage, r.version, arch);
    const installed = await ensureApp({
      zip: path.join(r.platformPackage, 'Gnomon.app.zip'),
      sha256,
      version: r.version,
      installDir: o.installDir ?? appInstallDir(),
      onEvent: report,
      ...(o.verifyApp ? { verifyApp: o.verifyApp } : {}),
    });
    return await launchApp(installed, args, { ...(o.verifyApp ? { verifyApp: o.verifyApp } : {}), ...(o.open ? { open: o.open } : {}) });
  } catch (e) {
    if (e instanceof ShimRefused) {
      say(e.message);
      return EXIT_REFUSED;
    }
    say(e instanceof Error ? e.message : String(e));
    return EXIT_SOFTWARE;
  }
}

/**
 * The launcher API (LAUNCHER_API 'gnomon-launcher:v1'): run `gnomon <argv>` and resolve to the exit code. argv only;
 * it passes no test seam. Called in process by paradigm's trampoline and by the CLI entry below.
 */
export async function launch(argv) {
  if (!Array.isArray(argv) || argv.some((a) => typeof a !== 'string')) {
    say('launch(argv) takes an array of strings');
    return EXIT_SOFTWARE;
  }
  return run([...argv]);
}

const isMain = (() => {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) {
  launch(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}

#!/usr/bin/env node
/**
 * @symbol #gnomon-npm-packaging
 *
 * prepack / postpack for @a-company/gnomon (T-2026-10-21-030, TD-2026-10-21-758; 8.0 M3). The published tarball must
 * carry no unpublished dependency:
 *   - @a-company/gnomon-contracts is inlined into dist by tsup (noExternal; the G-KRN-02 dist scan proves no bare
 *     import survives), so it is a devDependency only;
 *   - the first-party mods (packages/gnomon-mods, plain .mjs + manifests, no package.json) are found at runtime as
 *     the nearest `gnomon-mods` folder above the kernel module (mods-admin.ts findFirstPartyRoot), so prepack copies
 *     them to packages/gnomon/gnomon-mods (gitignored, listed in `files`) byte for byte, which keeps their pinned
 *     packageHash (FIRST_PARTY_PACKAGE_HASHES);
 *   - gnomon-local SHIPS inside dist (TD-2026-10-22-769): the build copies its single-file cli.js to
 *     dist/gnomon-local/cli.js and compiles its tree hash into the kernel (tsup.config.ts), which verifies it at load;
 *     prepack refuses a dist without it. gnomon-mod-sdk and gnomon-gui are not imported by the kernel at runtime (the
 *     GUI is embedded in dist), so nothing of theirs ships;
 *   - the launcher (launcher/, #gnomon-launcher, D5) ships UNBUNDLED, as the plain JS files in the repo: paradigm's
 *     `gnomon` trampoline imports launcher/launch.js by path. prepack refuses a launcher that fails the static
 *     invariant (launcher/invariant.mjs launcherProblems) and a missing or malformed seam.json (the gnomon-seam:v1
 *     facts paradigm's tests compare against). packageExtrasProblems is that check;
 *   - the package's ONLY command is `gnomon`, and it is the launcher (T-2026-12-08-004, cut plan Q1): `bin` is exactly
 *     { gnomon: launcher/launch.js }. A bin into dist/ would run the kernel on the user's Node (in a project-local
 *     install npm links a dependency's bins into node_modules/.bin), so binProblems refuses any other entry.
 * prepack refuses an unbuilt dist, any symlink in the copied tree, and (Aegis M3 high 1) a dist that is not a RELEASE
 * build: dist/index.js must report compiled release pins (__GNOMON_RELEASE__ with a valid compiled manifest) for this
 * package's version, pinning the app zip of every darwin arch (appZips; scripts/seal-npm-release.mjs). A dev dist is
 * never packed. This is a lifecycle hook (--ignore-scripts skips it): the binding check is
 * scripts/gate-gnomon-publish.mjs, which `npm run publish:gnomon` runs first. `--clean` (postpack) removes the copy.
 */
import { cpSync, existsSync, lstatSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launcherProblems } from '../launcher/invariant.mjs';

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.resolve(PKG, '..', 'gnomon-mods');
const DST = path.join(PKG, 'gnomon-mods');
// the arches a publishable release must pin a Gnomon.app zip for: Apple silicon only in 8.0 (TD-2026-10-22-310). The
// release-manifest:v1 contract still admits x64 (gnomon-contracts APP_ZIP_ARCHES) for when it returns.
export const APP_ZIP_ARCHES = ['arm64'];

/** Problems with `dist` as a publishable release build of `version` (empty = ok). Imports dist/index.js. */
export async function releaseDistProblems(dist, version) {
  return (await checkReleaseDist(dist, version)).problems;
}

/** { problems, module }: the release check plus the dist module it loaded (for callers that read its pins). */
/**
 * `requireAppZips` (default true) is for the dist npm publishes: it must pin every darwin app zip. The kernel staged
 * INSIDE Gnomon.app passes false: it cannot pin the zip of the app that contains it (the zip is made from it), so the
 * release app checks mode, version and the loops gate, and the npm dist is sealed with the zips afterwards.
 */
export async function checkReleaseDist(dist, version, { requireAppZips = true } = {}) {
  const r = await releaseDistCheck(dist, version, requireAppZips);
  return Array.isArray(r) ? { problems: r, module: null } : r;
}

async function releaseDistCheck(dist, version, requireAppZips) {
  let m;
  try {
    // the mtime query keeps a re-built dist at the same path from being served from the ESM cache
    const index = path.join(dist, 'index.js');
    m = await import(`${pathToFileURL(index).href}?mtime=${statSync(index).mtimeMs}`);
  } catch (e) {
    return [`dist/index.js does not load (${e instanceof Error ? e.message : String(e)})`];
  }
  const pins = m.releasePins?.loadedReleasePins?.();
  if (!pins || pins.mode !== 'release') return [`dist is a ${pins?.mode ?? 'unknown'} build, not a release (${pins?.why ?? 'no release pins'}); run scripts/seal-npm-release.mjs`];
  const problems = [];
  if (pins.manifest.release !== version) problems.push(`dist pins release ${pins.manifest.release}, not ${version}`);
  if (requireAppZips) for (const arch of APP_ZIP_ARCHES) if (!pins.manifest.appZips?.some((z) => z.arch === arch)) problems.push(`dist pins no Gnomon.app zip for ${arch}`);
  return { problems, module: m };
}

/** The one command @a-company/gnomon publishes, and the file it runs (the launcher, never the kernel in dist/). */
export const PACKAGE_BIN = Object.freeze({ gnomon: 'launcher/launch.js' });

/**
 * Problems with `pkgDir`/package.json's `bin` (empty = ok; T-2026-12-08-004): it must be an object holding exactly
 * PACKAGE_BIN, each path spelled as there (no `./`, no `..`, nothing npm would normalise to another file). So no
 * command of this package can run the kernel on the user's Node: `gnomon` is the launcher, and gnomond and gnomon-web
 * (the kernel's own children, started by path from inside the app) are not commands. `pkg` is for tests.
 */
export function binProblems(pkgDir, pkg) {
  let own = pkg;
  if (own === undefined) {
    try {
      own = JSON.parse(readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
    } catch (e) {
      return [`package.json is missing or unreadable (${e instanceof Error ? e.message : String(e)})`];
    }
  }
  const bin = own?.bin;
  if (bin === null || typeof bin !== 'object' || Array.isArray(bin)) return [`package.json bin must be the object ${JSON.stringify(PACKAGE_BIN)} (have ${JSON.stringify(bin)})`];
  const problems = [];
  for (const [name, file] of Object.entries(bin)) {
    if (!Object.hasOwn(PACKAGE_BIN, name)) problems.push(`package.json bin "${name}" (${JSON.stringify(file)}) is not allowed: the only command is gnomon, the launcher (a bin into dist/ runs the kernel on the user's Node)`);
    else if (file !== PACKAGE_BIN[name]) problems.push(`package.json bin "${name}" is ${JSON.stringify(file)}, not ${PACKAGE_BIN[name]}`);
  }
  for (const name of Object.keys(PACKAGE_BIN)) if (!Object.hasOwn(bin, name)) problems.push(`package.json bin has no "${name}" (${PACKAGE_BIN[name]})`);
  return problems;
}

/** The lifecycle scripts npm runs on a USER's machine when the package is installed (as a dependency or globally). */
export const INSTALL_SCRIPTS = Object.freeze(['preinstall', 'install', 'postinstall', 'prepare']);

/**
 * Other ways `pkgDir`/package.json could run this package's code on the user's Node at install, or add a command
 * (empty = ok; Aegis T-2026-12-08-004 finding 1; the launcher rule "no postinstall"): no INSTALL_SCRIPTS entry, no
 * `directories.bin` (npm links every file of that folder as a command when `bin` is absent), no `gypfile`, and no
 * binding.gyp in the package (npm then runs an implicit `node-gyp rebuild` install script). `pkg` is for tests.
 */
export function installHookProblems(pkgDir, pkg) {
  let own = pkg;
  if (own === undefined) {
    try {
      own = JSON.parse(readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
    } catch (e) {
      return [`package.json is missing or unreadable (${e instanceof Error ? e.message : String(e)})`];
    }
  }
  const problems = [];
  const scripts = own?.scripts;
  if (scripts !== undefined && (scripts === null || typeof scripts !== 'object' || Array.isArray(scripts))) problems.push(`package.json scripts is not an object (have ${JSON.stringify(scripts)})`);
  else for (const name of INSTALL_SCRIPTS) if (scripts && Object.hasOwn(scripts, name)) problems.push(`package.json has a ${name} script: it would run on the user's Node at install (no install scripts, G-SEC-01)`);
  if (own?.directories && typeof own.directories === 'object' && Object.hasOwn(own.directories, 'bin')) problems.push('package.json has directories.bin: the only command is bin.gnomon, the launcher');
  if (own && Object.hasOwn(own, 'gypfile')) problems.push('package.json has gypfile: no native build at install');
  if (existsSync(path.join(pkgDir, 'binding.gyp'))) problems.push('the package carries binding.gyp: npm would run node-gyp rebuild at install');
  return problems;
}

/**
 * Problems with the unbundled files the tarball carries beside dist (empty = ok): `pkgDir`/launcher passes
 * launcherProblems, `pkgDir`/package.json's bin is exactly PACKAGE_BIN (binProblems) and it has no install-time
 * hook (installHookProblems), and `pkgDir`/seam.json is a gnomon-seam:v1 document whose launcherApi is the launcher's
 * LAUNCHER_API. `pkgDir` is packages/gnomon or an extracted tarball's package/.
 */
export function packageExtrasProblems(pkgDir) {
  const problems = [...launcherProblems(path.join(pkgDir, 'launcher')), ...binProblems(pkgDir), ...installHookProblems(pkgDir)];
  let seam;
  try {
    if (!lstatSync(path.join(pkgDir, 'seam.json')).isFile()) throw new Error('not a regular file');
    seam = JSON.parse(readFileSync(path.join(pkgDir, 'seam.json'), 'utf8'));
  } catch (e) {
    return [...problems, `seam.json is missing or unreadable (${e instanceof Error ? e.message : String(e)})`];
  }
  if (seam?.schema !== 'gnomon-seam:v1') problems.push(`seam.json schema is ${seam?.schema}, not gnomon-seam:v1`);
  let api;
  try {
    api = /^export const LAUNCHER_API = '([^']+)';$/m.exec(readFileSync(path.join(pkgDir, 'launcher', 'launch.js'), 'utf8'))?.[1];
  } catch {
    /* reported by launcherProblems */
  }
  if (api !== undefined && seam?.launcherApi !== api) problems.push(`seam.json launcherApi is ${seam?.launcherApi}, not the launcher's ${api}`);
  if (typeof seam?.repoId?.pattern !== 'string' || !Array.isArray(seam?.repoId?.vectors) || seam.repoId.vectors.length === 0) problems.push('seam.json repoId has no pattern or no vectors');
  return problems;
}

function assertPlain(dir) {
  const st = lstatSync(dir);
  if (st.isSymbolicLink()) throw new Error(`symlink in gnomon-mods: ${dir}`);
  if (st.isDirectory()) for (const n of readdirSync(dir)) assertPlain(path.join(dir, n));
  else if (!st.isFile()) throw new Error(`not a regular file in gnomon-mods: ${dir}`);
}

const isMain = !!process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) try {
  rmSync(DST, { recursive: true, force: true });
  if (!process.argv.includes('--clean')) {
    if (!existsSync(path.join(PKG, 'dist', 'cli', 'gnomon.js'))) throw new Error('dist is not built (npm run build:gnomon)');
    const version = JSON.parse(readFileSync(path.join(PKG, 'package.json'), 'utf8')).version;
    const problems = await releaseDistProblems(path.join(PKG, 'dist'), version);
    if (problems.length) throw new Error(`refusing to pack a non-release dist: ${problems.join('; ')}`);
    if (!existsSync(path.join(PKG, 'dist', 'gnomon-local', 'cli.js'))) throw new Error('dist carries no bundled gnomon-local (dist/gnomon-local/cli.js): build @a-company/gnomon-local, then the kernel');
    const extras = packageExtrasProblems(PKG);
    if (extras.length) throw new Error(`refusing to pack: ${extras.join('; ')}`);
    assertPlain(SRC);
    cpSync(SRC, DST, { recursive: true, dereference: false });
    process.stderr.write(`gnomon prepack: copied ${readdirSync(DST).length} first-party mods into gnomon-mods/\n`);
  }
} catch (e) {
  process.stderr.write(`gnomon prepack: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exitCode = 1;
}

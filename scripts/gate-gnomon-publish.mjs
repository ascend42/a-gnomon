#!/usr/bin/env node
/**
 * @symbol #gnomon-npm-packaging
 *
 * The publish gate for Gnomon (T-2026-10-21-030; Aegis M3 high 1). `npm run publish:gnomon` runs THIS first, as a
 * plain command (not an npm lifecycle hook: `--ignore-scripts` would skip one), and publishes nothing unless every
 * check passes.
 *
 * Aegis F2.2: the gate packs each package ONCE and gates THAT tarball. With `--out <dir>` it keeps the tarballs there
 * with a record, gated.json (each package's name, version, file and sri512 integrity; the dist's appZips pins; the
 * platform zips' sha256), and publish-gnomon.mjs publishes those files (`npm publish <file.tgz>`, which runs no
 * lifecycle script), never a second pack. Each pack runs WITH scripts (`--ignore-scripts=false`, overriding an
 * `ignore-scripts=true` npm config), so gnomon's prepack (packages/gnomon/scripts/prepack.mjs: the release-dist
 * refusal and the gnomon-mods copy) runs for the tarball that ships; check 5 refuses a tarball it did not run for.
 * Tarballs are extracted in-process by fetch-paradigm.mjs extractTarball (Aegis F2.5: regular files and folders
 * only, every path under package/, no .., no links). Aegis re-review N1: each packed .tgz is read from disk ONCE; that
 * buffer is what is extracted, hashed (sri512) and handed back to publish-gnomon.mjs (gateRelease's `bytes`), and the
 * extracted trees and the copies the installed audit reads live in a private mkdtemp folder under os.tmpdir(), never
 * in the in-repo staging folder. The checks:
 *   1. lockstep: scripts/sync-gnomon-versions.mjs finds no drift;
 *   2. each platform package's TARBALL (packages/gnomon-darwin-arm64; Apple silicon only in 8.0): exactly its files,
 *      no scripts, a Gnomon.app.zip that unpacks (ditto -x -k, into a fresh temp dir) to a Gnomon.app passing
 *        codesign --verify --deep --strict -R=<the wrapper requirement: Developer ID, team OU SW4BMQ8PNL>,
 *        xcrun stapler validate, and spctl -a -t exec -vv, and whose kernel (Contents/Resources/kernel/package.json, the
 *      path the shim reads, and dist/build-id.json) is THIS package's version (8.2.1: 8.2.0 shipped a stale, genuinely
 *      notarized 8.0.0 app because nothing checked it; packages/gnomon/scripts/app-version.mjs);
 *   3. the @a-company/gnomon TARBALL's dist is a RELEASE build (__GNOMON_RELEASE__ with a valid compiled manifest, for
 *      this version) whose compiled appZips sha256 equals each platform tarball's zip (scripts/seal-npm-release.mjs);
 *      and (Aegis step 8 L4) its dist/build-id.json, where the launcher reads the zip pin, has this version, a release
 *      of this version and release.appZips deep-equal to the compiled appZips and to each platform zip (stampProblems);
 *   4. the tarball's extras (D5, gnomon split step 6): launcher/ UNBUNDLED, every file of packages/gnomon/launcher byte
 *      for byte and nothing else (.DS_Store ignored), passing launcherProblems, and seam.json a gnomon-seam:v1 document
 *      for that launcher (prepack.mjs packageExtrasProblems). a-paradigm's `gnomon` trampoline imports
 *      launcher/launch.js from the installed package, so a tarball without it breaks every paradigm user's `gnomon`;
 *   5. the tarball's gnomon-mods/: exactly the first-party mods of packages/gnomon-mods, each hashing (the packed
 *      dist's own manifestLoader.hashSourceTree) to a CURRENT first-party pin of that dist (FIRST_PARTY_PACKAGE_HASHES,
 *      asked through isCurrentFirstPartyPin), so a pack that skipped prepack, or a stale copy, is refused; and (Aegis
 *      re-review N3) no other root entry, except MODS_ROOT_FILES (.purpose, which prepack copies), byte for byte;
 *   6. #audit-shipped (scripts/audit-shipped.mjs --root --gui --installed): the root lock audits 0, no advisory (dev
 *      or not) names a package the GUI bundle (gui-bundle.ts, inside @a-company/gnomon) inlines, and a fresh install
 *      of THESE tarballs audits 0 with no third-party code inlined into any shipped folder;
 *   7. a package already on npm at this version (publish-gnomon.mjs skips it on a re-run; Aegis F2.1) must agree with
 *      what this run publishes: `npm pack <name>@<version>` from the registry, then a published platform package's
 *      Gnomon.app.zip must hash to the appZips pin of the gnomon dist gated here, and a published gnomon's dist must
 *      pin the platform zip gated here, READ AS DATA (Aegis re-review N2: compiledReleasePins parses the compiled
 *      release manifest out of dist/index.js; registry code is never imported here). So gnomon@X can never pin a zip
 *      other than the one on npm. A registry error is
 *      a problem (fail closed);
 *   8. (Aegis step 8 re-review residual 3) the launcher's behavioural tests pass: in packages/gnomon,
 *      `npx --no-install vitest run test/launcher.test.ts test/launcher-install.test.ts test/seam.test.ts` exits 0
 *      (launcherTestProblems). The verifier's call sites and the codesign default are bound by darwin tests there,
 *      beyond what the static invariant reads.
 *
 *   node scripts/gate-gnomon-publish.mjs              exit 0 = publishable; 1 = refused (every problem printed)
 *   node scripts/gate-gnomon-publish.mjs --out <dir>  the same, keeping the gated tarballs and gated.json in <dir>
 *                                                     (emptied first; gated.json is written only when the gate passes)
 *   Any other argument exits 2. It never publishes: it is the check `npm run publish:gnomon` (and gnomon's
 *   prepublishOnly) runs first.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { launcherProblems } from '../packages/gnomon/launcher/invariant.mjs';
import { appVersionProblems } from '../packages/gnomon/scripts/app-version.mjs';
import { APP_ZIP_ARCHES, checkReleaseDist, packageExtrasProblems } from '../packages/gnomon/scripts/prepack.mjs';
import { shippedProblems } from './audit-shipped.mjs';
import { npmHasVersion } from './release.mjs';
import { extractTarball, sri512 } from './fetch-paradigm.mjs';
import { gnomonVersionDrift, REPO } from './sync-gnomon-versions.mjs';

// Apple silicon only in 8.0 (TD-2026-10-22-310); x64 is not published.
export const ARCHES = Object.freeze(['arm64']);
export const PLATFORM_FILES = Object.freeze(['index.js', 'Gnomon.app.zip', 'Gnomon.app.zip.sha256']);
export const TEAM = 'SW4BMQ8PNL';

const sha256File = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const tail = (r) => `${String(r.stdout ?? '')}${String(r.stderr ?? '')}`.trim().split('\n').slice(-2).join(' | ').slice(0, 300);
const message = (e) => (e instanceof Error ? e.message : String(e));
const npmBin = () => (process.platform === 'win32' ? 'npm.cmd' : 'npm');

/** The designated requirement the published app must meet (the wrapper's: Developer ID, team OU, bundle id). */
async function appRequirement() {
  const { WRAPPER_REQUIREMENT } = await import(pathToFileURL(path.join(REPO, 'packages', 'gnomon-wrapper', 'scripts', 'build-darwin.mjs')).href);
  if (!WRAPPER_REQUIREMENT.includes(`certificate leaf[subject.OU] = "${TEAM}"`)) throw new Error(`the wrapper requirement does not name team ${TEAM}`);
  return WRAPPER_REQUIREMENT;
}

/**
 * Problems with one platform package's zip and the app inside it (empty = shippable). `dir` is the extracted
 * tarball's package/ (or the package folder).
 */
export function platformPackageProblems(dir, arch, requirement) {
  const problems = [];
  const at = `@a-company/gnomon-darwin-${arch}`;
  const pj = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
  if (pj.scripts && Object.keys(pj.scripts).length) problems.push(`${at}: has scripts (${Object.keys(pj.scripts).join(', ')})`);
  if (JSON.stringify(pj.files) !== JSON.stringify(PLATFORM_FILES)) problems.push(`${at}: files must be exactly ${PLATFORM_FILES.join(', ')}`);
  const zip = path.join(dir, 'Gnomon.app.zip');
  if (!existsSync(zip)) return [...problems, `${at}: no Gnomon.app.zip (run release-darwin.mjs --notarize on a ${arch} Mac)`];
  if (process.platform !== 'darwin') return [...problems, `${at}: the app is verified on macOS only (codesign, stapler, spctl)`];
  const work = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gnomon-publish-gate-')));
  try {
    const x = spawnSync('/usr/bin/ditto', ['-x', '-k', zip, work], { encoding: 'utf8' });
    const app = path.join(work, 'Gnomon.app');
    if (x.status !== 0 || !existsSync(app)) return [...problems, `${at}: the zip does not unpack to Gnomon.app (${tail(x)})`];
    // 8.2.1: a signed, notarized, stapled app of ANOTHER version is still the wrong app (8.2.0 shipped 8.0.0's)
    problems.push(...appVersionProblems(app, pj.version).map((p) => `${at}: ${p}`));
    const cs = spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', `-R=${requirement}`, app], { encoding: 'utf8' });
    if (cs.status !== 0) problems.push(`${at}: codesign --verify --deep --strict -R (team ${TEAM}) failed: ${tail(cs)}`);
    const st = spawnSync('/usr/bin/xcrun', ['stapler', 'validate', app], { encoding: 'utf8' });
    if (st.status !== 0) problems.push(`${at}: xcrun stapler validate failed (not notarized and stapled): ${tail(st)}`);
    const sp = spawnSync('/usr/sbin/spctl', ['-a', '-t', 'exec', '-vv', app], { encoding: 'utf8' });
    if (sp.status !== 0) problems.push(`${at}: spctl -a -t exec failed: ${tail(sp)}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return problems;
}

/**
 * Problems with @a-company/gnomon's dist in `pkgDir` (an extracted tarball's package/, or packages/gnomon): a release
 * build of `version` pinning each platform zip. `zipShas` is { arch: sha256 } of the platform zips that exist (an
 * arch without one is reported by the platform check). Returns { problems, module (the loaded dist, or null),
 * appZipPins ({ arch: sha256 } as compiled) }.
 */
export async function gnomonDistProblems(pkgDir, version, zipShas = {}) {
  const checked = await checkReleaseDist(path.join(pkgDir, 'dist'), version);
  const problems = checked.problems.map((p) => `@a-company/gnomon: ${p}`);
  if (problems.length) return { problems, module: checked.module, appZipPins: {} };
  const m = checked.module; // the very module the release check just loaded
  const manifest = m.releasePins.loadedReleasePins().manifest;
  const appZipPins = Object.fromEntries((manifest.appZips ?? []).map((z) => [z.arch, z.sha256]));
  for (const arch of ARCHES) {
    const sha = zipShas[arch];
    if (!sha) continue; // reported by the platform check
    const pinned = appZipPins[arch];
    if (pinned !== sha) problems.push(`@a-company/gnomon: dist pins ${arch} zip ${pinned ?? '(none)'}, but the platform package's zip hashes to ${sha}; re-run scripts/seal-npm-release.mjs`);
  }
  problems.push(...stampProblems(pkgDir, version, manifest.appZips ?? [], zipShas));
  return { problems, module: m, appZipPins };
}

/**
 * Problems with the packed build stamp, `pkgDir`/dist/build-id.json (Aegis step 8 L4). The launcher
 * (launcher/gnomon-app.js compiledAppZipPin) and the old paradigm installer read the zip pin from the stamp's
 * `release.appZips`, not from the compiled manifest, so the stamp must say what the compiled dist says: `version` and
 * `release.release` are `version`, `release.appZips` deep-equals the compiled `appZips`, and each platform zip
 * (`zipShas`, { arch: sha256 }) is the stamp's pin for its arch.
 */
export function stampProblems(pkgDir, version, compiledAppZips, zipShas = {}) {
  const where = '@a-company/gnomon: dist/build-id.json';
  let stamp;
  try {
    stamp = JSON.parse(readFileSync(path.join(pkgDir, 'dist', 'build-id.json'), 'utf8'));
  } catch {
    return [`${where} is missing or not JSON (the launcher reads its zip pin there)`];
  }
  const problems = [];
  if (stamp?.version !== version) problems.push(`${where} version is ${stamp?.version ?? '(none)'}, not ${version}`);
  const rel = stamp?.release;
  if (!rel || typeof rel !== 'object') return [...problems, `${where} carries no release (a dev stamp): the launcher would refuse to install`];
  if (rel.release !== version) problems.push(`${where} release.release is ${rel.release ?? '(none)'}, not ${version}`);
  if (!isDeepStrictEqual(rel.appZips, compiledAppZips)) problems.push(`${where} release.appZips ${JSON.stringify(rel.appZips ?? null)} is not the compiled appZips ${JSON.stringify(compiledAppZips)}`);
  for (const arch of ARCHES) {
    const sha = zipShas[arch];
    if (!sha) continue; // reported by the platform check
    const pinned = Array.isArray(rel.appZips) ? rel.appZips.find((z) => z?.arch === arch)?.sha256 : undefined;
    if (pinned !== sha) problems.push(`${where} pins ${arch} zip ${pinned ?? '(none)'}, but the platform package's zip hashes to ${sha}`);
  }
  return problems;
}

/**
 * Reads one JS string literal (single or double quoted) starting at src[i], as DATA: the escapes esbuild emits are
 * decoded; anything else (a template literal, an unknown escape, a line break) throws. Returns { value, end }.
 */
export function readJsString(src, i) {
  const q = src[i];
  if (q !== "'" && q !== '"') throw new Error('not a string literal');
  const hex = (h) => {
    if (!/^[0-9a-fA-F]+$/.test(h)) throw new Error(`bad escape \\${h}`);
    return String.fromCodePoint(Number.parseInt(h, 16));
  };
  let out = '';
  for (let k = i + 1; k < src.length; ) {
    const c = src[k];
    if (c === q) return { value: out, end: k + 1 };
    if (c === '\n' || c === '\r') throw new Error('a line break inside the string literal');
    if (c !== '\\') {
      out += c;
      k++;
      continue;
    }
    const e = src[k + 1];
    k += 2;
    if (e === 'n') out += '\n';
    else if (e === 'r') out += '\r';
    else if (e === 't') out += '\t';
    else if (e === 'b') out += '\b';
    else if (e === 'f') out += '\f';
    else if (e === 'v') out += '\v';
    else if (e === '0' && !/[0-9]/.test(src[k] ?? '')) out += '\0';
    else if (e === '\\' || e === "'" || e === '"') out += e;
    else if (e === 'x') {
      out += hex(src.slice(k, k + 2));
      k += 2;
    } else if (e === 'u' && src[k] === '{') {
      const close = src.indexOf('}', k);
      if (close < 0) throw new Error('bad escape \\u{');
      out += hex(src.slice(k + 1, close));
      k = close + 1;
    } else if (e === 'u') {
      out += hex(src.slice(k, k + 4));
      k += 4;
    } else throw new Error(`unsupported escape \\${e ?? ''}`);
  }
  throw new Error('an unterminated string literal');
}

/**
 * The release pins compiled into `dist`/index.js, read as DATA (Aegis re-review N2): the text of release-pins.ts's
 * loadedReleasePins as esbuild emits it is parsed, never imported, so a dist fetched from the registry never runs on
 * the signing Mac. A release build reads `releasePinsFromCompiled(true, true ? '<manifest JSON>' : null)`; a dev build
 * keeps the `typeof __GNOMON_RELEASE__` test. Returns { mode: 'release', manifest } (valid per gnomon-contracts
 * validateReleaseManifestV1), { mode: 'dev', why } or { mode: 'unreadable', why }: any other shape (a second
 * loadedReleasePins, a template literal, an unknown escape) is unreadable, and callers fail closed on it.
 */
export async function compiledReleasePins(dist) {
  const unreadable = (why) => ({ mode: 'unreadable', why: `the compiled release pins in dist/index.js cannot be read as data (${why})` });
  let src;
  try {
    const index = path.join(dist, 'index.js');
    if (!lstatSync(index).isFile()) return unreadable('dist/index.js is not a regular file');
    src = readFileSync(index, 'utf8');
  } catch (e) {
    return unreadable(message(e));
  }
  const fn = 'function loadedReleasePins() {';
  const at = src.indexOf(fn);
  if (at < 0) return unreadable('no loadedReleasePins');
  if (src.indexOf(fn, at + 1) >= 0) return unreadable('more than one loadedReleasePins');
  const call = 'releasePinsFromCompiled(';
  let i = src.indexOf(call, at);
  if (i < 0 || i - at > 200) return unreadable('loadedReleasePins does not call releasePinsFromCompiled');
  i += call.length;
  const ws = () => {
    while (/\s/.test(src[i] ?? '')) i++;
  };
  const take = (tok) => {
    ws();
    if (!src.startsWith(tok, i)) return false;
    i += tok.length;
    return true;
  };
  ws();
  if (src.startsWith('typeof __GNOMON_RELEASE__', i)) return { mode: 'dev', why: 'no compiled release manifest' };
  if (!(take('true') && take(',') && take('true') && take('?'))) return unreadable('an unexpected releasePinsFromCompiled call');
  ws();
  let lit;
  try {
    lit = readJsString(src, i);
  } catch (e) {
    return unreadable(message(e));
  }
  i = lit.end;
  if (!(take(':') && take('null') && take(')'))) return unreadable('an unexpected releasePinsFromCompiled call');
  let manifest;
  try {
    manifest = JSON.parse(lit.value);
  } catch {
    return unreadable('the compiled manifest is not JSON');
  }
  const { validateReleaseManifestV1 } = await import('@a-company/gnomon-contracts');
  const errors = validateReleaseManifestV1(manifest);
  if (errors.length) return unreadable(`the compiled manifest is invalid: ${errors.slice(0, 3).join('; ')}`);
  return { mode: 'release', manifest };
}

/**
 * A PUBLISHED @a-company/gnomon's dist (`pkgDir` = its extracted package/) as a release of `version`, read as data
 * (compiledReleasePins; nothing is imported). Returns { problems, appZipPins ({ arch: sha256 }) }.
 */
export async function publishedDistPins(pkgDir, version) {
  const pins = await compiledReleasePins(path.join(pkgDir, 'dist'));
  if (pins.mode !== 'release') return { problems: [pins.mode === 'dev' ? `dist is a dev build, not a release (${pins.why})` : pins.why], appZipPins: {} };
  const problems = [];
  if (pins.manifest.release !== version) problems.push(`dist pins release ${pins.manifest.release}, not ${version}`);
  const appZipPins = Object.fromEntries((pins.manifest.appZips ?? []).map((z) => [z.arch, z.sha256]));
  for (const arch of APP_ZIP_ARCHES) if (!appZipPins[arch]) problems.push(`dist pins no Gnomon.app zip for ${arch}`);
  return { problems, appZipPins };
}

/** Finder litter: npm never packs it, so it is never a launcher file (Aegis F2.7). */
const IGNORED = new Set(['.DS_Store']);

/** Every file under `dir`, relative and with / separators, sorted ([] when `dir` is absent). .DS_Store is skipped. */
function filesUnder(dir, rel = '') {
  if (!existsSync(path.join(dir, rel))) return [];
  const out = [];
  for (const name of readdirSync(path.join(dir, rel))) {
    if (IGNORED.has(name)) continue;
    const r = rel ? `${rel}/${name}` : name;
    const st = lstatSync(path.join(dir, r));
    if (st.isDirectory()) out.push(...filesUnder(dir, r));
    else out.push(r);
  }
  return out.sort();
}

/**
 * The launcher in a packed @a-company/gnomon (`packed` = the tarball's extracted `package/` dir), against the source
 * launcher in `srcLauncher`. Unbundled means the tarball's launcher/ is the source, byte for byte: every source file
 * present and identical, no file the source does not have (.DS_Store is ignored on both sides: npm never packs it).
 * Then `check(packed launcher dir)` (launcherProblems) must be empty. Pure given the two directories.
 */
export function packedLauncherProblems(packed, srcLauncher, check = launcherProblems) {
  const at = '@a-company/gnomon tarball';
  const dir = path.join(packed, 'launcher');
  if (!existsSync(dir) || !lstatSync(dir).isDirectory()) return [`${at}: has no launcher/ (add "launcher" to packages/gnomon/package.json files)`];
  const problems = [];
  const src = filesUnder(srcLauncher);
  const shipped = filesUnder(dir);
  for (const f of src) {
    if (!shipped.includes(f)) problems.push(`${at}: launcher/${f} is missing`);
    else if (!readFileSync(path.join(dir, f)).equals(readFileSync(path.join(srcLauncher, f)))) problems.push(`${at}: launcher/${f} differs from packages/gnomon/launcher/${f} (the launcher ships unbundled, as its source)`);
  }
  for (const f of shipped) if (!src.includes(f)) problems.push(`${at}: launcher/${f} is not in packages/gnomon/launcher`);
  problems.push(...check(dir).map((p) => `${at}: launcher invariant: ${p}`));
  return problems;
}

const dirsIn = (dir) => readdirSync(dir).filter((n) => lstatSync(path.join(dir, n)).isDirectory()).sort();

/** The only non-folder entries gnomon-mods/ may hold at its root (prepack copies packages/gnomon-mods whole). */
export const MODS_ROOT_FILES = Object.freeze(['.purpose']);

/**
 * The first-party mods in a packed @a-company/gnomon (Aegis F2.2): `packed`/gnomon-mods must hold exactly the mod
 * folders of `srcMods` (packages/gnomon-mods), and each must hash, with the packed dist's own
 * manifestLoader.hashSourceTree, to a current first-party pin of that dist (`m.isCurrentFirstPartyPin`). `m` is the
 * packed dist module; null (a dist that is not a loadable release) checks presence only (the dist problem is
 * reported on its own).
 */
export function packedModsProblems(packed, srcMods, m) {
  const at = '@a-company/gnomon tarball';
  const dir = path.join(packed, 'gnomon-mods');
  if (!existsSync(dir) || !lstatSync(dir).isDirectory()) return [`${at}: has no gnomon-mods/ (gnomon's prepack copies it: pack with scripts, never --ignore-scripts)`];
  const want = dirsIn(srcMods);
  const have = dirsIn(dir);
  const problems = [];
  for (const n of want) if (!have.includes(n)) problems.push(`${at}: gnomon-mods/${n} is missing`);
  for (const n of have) if (!want.includes(n)) problems.push(`${at}: gnomon-mods/${n} is not a first-party mod in packages/gnomon-mods`);
  // Aegis re-review N3: a root entry that is not a mod folder would ship unchecked; only MODS_ROOT_FILES, as the source
  for (const n of readdirSync(dir).sort()) {
    if (have.includes(n)) continue;
    if (!MODS_ROOT_FILES.includes(n) || !lstatSync(path.join(dir, n)).isFile()) {
      problems.push(`${at}: gnomon-mods/${n} is not a first-party mod folder (only ${MODS_ROOT_FILES.join(', ')} may sit beside the mods)`);
      continue;
    }
    const src = path.join(srcMods, n);
    if (!existsSync(src) || !lstatSync(src).isFile() || !readFileSync(src).equals(readFileSync(path.join(dir, n)))) problems.push(`${at}: gnomon-mods/${n} differs from packages/gnomon-mods/${n}`);
  }
  if (!m) return problems;
  if (typeof m.isCurrentFirstPartyPin !== 'function' || typeof m.manifestLoader?.hashSourceTree !== 'function') return [...problems, `${at}: the packed dist exports no isCurrentFirstPartyPin / manifestLoader.hashSourceTree to check gnomon-mods with`];
  for (const n of have.filter((x) => want.includes(x))) {
    let hash;
    try {
      hash = m.manifestLoader.hashSourceTree(path.join(dir, n), `gnomon.${n}`, () => undefined).packageHash;
    } catch (e) {
      problems.push(`${at}: gnomon-mods/${n} cannot be hashed (${message(e)})`);
      continue;
    }
    if (!m.isCurrentFirstPartyPin(hash)) problems.push(`${at}: gnomon-mods/${n} hashes to ${hash}, not a current first-party pin of this dist (FIRST_PARTY_PACKAGE_HASHES): a stale copy, or an edit without a re-pin`);
  }
  return problems;
}

/**
 * `npm pack` of `pkgDir` into `dest` (created; must hold no other .tgz). `scripts` (default true) passes
 * `--ignore-scripts=false`, so the package's prepack / postpack run even under an `ignore-scripts=true` npm config
 * (Aegis F2.2); false (`--ignore-scripts`) is for test fixtures that cannot run their scripts. Returns the .tgz path;
 * throws with the reason (prepack's own refusal line when there is one).
 */
export function packPackage(pkgDir, dest, { scripts = true } = {}) {
  mkdirSync(dest, { recursive: true });
  const p = spawnSync(npmBin(), ['pack', scripts ? '--ignore-scripts=false' : '--ignore-scripts', '--pack-destination', dest], { cwd: pkgDir, encoding: 'utf8', shell: process.platform === 'win32', maxBuffer: 64 * 1024 * 1024 });
  const tgz = readdirSync(dest).filter((n) => n.endsWith('.tgz'));
  if (p.status !== 0 || tgz.length !== 1) {
    const prepack = String(p.stderr ?? '').split('\n').filter((l) => /prepack: /.test(l)).join(' | ');
    throw new Error(`npm pack failed (exit ${p.status ?? p.signal}): ${prepack || tail(p)}`);
  }
  return path.join(dest, tgz[0]);
}

/**
 * Extracts `tgz` (a path, or the tarball's bytes already read: Aegis re-review N1, the gate reads each .tgz once) into
 * `dest` with fetch-paradigm.mjs extractTarball (Aegis F2.5: an entry that is not a regular file or a folder, or whose
 * path leaves package/, is refused). Returns dest/package.
 */
export function extractPacked(tgz, dest) {
  mkdirSync(dest, { recursive: true });
  extractTarball(Buffer.isBuffer(tgz) ? tgz : readFileSync(tgz), dest);
  return path.join(dest, 'package');
}

/**
 * `npm pack <name>@<version>` from the registry into `dir` (--ignore-scripts, --prefer-online), extracted with
 * extractPacked. Returns the package/ dir; throws on any failure.
 */
export function fetchPublished(name, version, dir) {
  const dest = path.join(dir, 'tarball');
  mkdirSync(dest, { recursive: true });
  const p = spawnSync(npmBin(), ['pack', `${name}@${version}`, '--ignore-scripts', '--prefer-online', '--pack-destination', dest], { encoding: 'utf8', shell: process.platform === 'win32', maxBuffer: 64 * 1024 * 1024 });
  const tgz = readdirSync(dest).filter((n) => n.endsWith('.tgz'));
  if (p.status !== 0 || tgz.length !== 1) throw new Error(`npm pack ${name}@${version} failed (exit ${p.status ?? p.signal}): ${tail(p)}`);
  return extractPacked(path.join(dest, tgz[0]), path.join(dir, 'x'));
}

/**
 * Aegis F2.1: what is already on npm at `gated.version` must agree with what this run gated. For each package
 * `hasVersion` finds published: a platform package's published Gnomon.app.zip must hash to `gated.appZipPins[arch]`
 * (the gnomon dist gated here), and a published gnomon's dist must pin `gated.platformZips[arch]` (the platform zip
 * gated here). A side this run could not gate (its pack failed, or there is no local zip) is not compared: that is
 * already a problem of its own. A registry error, or a published package that cannot be read, is a problem.
 * `hasVersion` and `fetch(name, version, dir)` are injected in tests.
 */
export async function publishedProblems(gated, { hasVersion = npmHasVersion, fetch = fetchPublished } = {}) {
  const problems = [];
  const version = gated.version;
  const work = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gnomon-publish-gate-npm-')));
  try {
    const names = [...ARCHES.map((a) => ({ name: `@a-company/gnomon-darwin-${a}`, arch: a })), { name: '@a-company/gnomon', arch: null }];
    for (const { name, arch } of names) {
      let published;
      try {
        published = hasVersion(name, version);
      } catch (e) {
        problems.push(`${name}@${version}: cannot tell whether it is already on npm (${message(e)})`);
        continue;
      }
      if (!published) continue;
      const local = arch ? gated.appZipPins?.[arch] : ARCHES.some((a) => gated.platformZips?.[a]);
      if (!local) continue;
      let packed;
      try {
        packed = fetch(name, version, path.join(work, name.replace(/[@/]/g, '_')));
      } catch (e) {
        problems.push(`${name}@${version} is on npm but cannot be read to compare with this run (${message(e)})`);
        continue;
      }
      if (arch) {
        const zip = path.join(packed, 'Gnomon.app.zip');
        const sha = existsSync(zip) ? sha256File(zip) : null;
        if (sha !== gated.appZipPins[arch]) problems.push(`${name}@${version} is already on npm with a Gnomon.app.zip hashing to ${sha ?? '(no zip)'}, but the @a-company/gnomon dist this run would publish pins ${gated.appZipPins[arch]}: gnomon would pin an app its platform package does not ship (publish a new version)`);
        continue;
      }
      // N2: read as data, never imported (this dist came from the registry)
      const dist = await publishedDistPins(packed, version);
      if (dist.problems.length) {
        problems.push(`@a-company/gnomon@${version} is already on npm, and its dist does not read as a release to compare with (${dist.problems.join('; ')})`);
        continue;
      }
      for (const a of ARCHES) {
        const sha = gated.platformZips?.[a];
        if (sha && dist.appZipPins[a] !== sha) problems.push(`@a-company/gnomon@${version} is already on npm pinning the ${a} zip ${dist.appZipPins[a] ?? '(none)'}, but the platform package this run would publish holds ${sha}: the published gnomon would refuse it (publish a new version)`);
      }
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return problems;
}

export const GATE_AUDIT_MODES = Object.freeze(['root', 'gui', 'installed']);
export const GATED_RECORD = 'gated.json';
export const GATED_SCHEMA = 'gnomon-gated:v1';

/**
 * The gate. Packs every package of `root` once (`pack(pkgDir, dest)`, default packPackage WITH scripts), reads each
 * tarball ONCE, and extracts, hashes and checks that buffer. Returns { problems (empty = publishable), gated (the
 * record), bytes ({ name: Buffer }: the very bytes each record entry's integrity is of; publish-gnomon.mjs publishes
 * these and never re-reads the staging folder) }.
 * `out`: keep the tarballs there (emptied first) and write gated.json when, and only when, nothing is wrong; without
 * it everything lives in a temp folder removed at the end. `auditShipped(root, tarballs)`, `pack` and
 * `published(gated)` (publishedProblems) and `launcherTests(root)` (launcherTestProblems) are injected in tests (a fixture root is not packable with scripts, and is not
 * on npm); `tarballs` is { gnomon: path | null, platforms: [path] }.
 */
export async function gateRelease(root = REPO, { auditShipped = (r, tarballs) => shippedProblems({ root: r, modes: [...GATE_AUDIT_MODES], tarballs }), pack = packPackage, published = (g) => publishedProblems(g), launcherTests = launcherTestProblems, out = null } = {}) {
  const problems = gnomonVersionDrift(root).map((d) => `lockstep: ${path.relative(root, d.file)} ${d.field} is ${d.have ?? '(missing)'}, want ${d.want ?? '(absent)'}`);
  problems.push(...launcherTests(root));
  const requirement = await appRequirement();
  const version = JSON.parse(readFileSync(path.join(root, 'packages', 'gnomon', 'package.json'), 'utf8')).version;
  const gated = { schema: GATED_SCHEMA, version, packages: [], appZipPins: {}, platformZips: {} };
  let work;
  if (out) {
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });
    work = realpathSync(out);
  } else work = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gnomon-publish-gate-')));
  // N1: the extracted trees, and the copies of the read bytes the installed audit installs, live in a private folder
  // (mkdtemp: 0700) outside the repo, so nothing gated is re-read from the in-repo staging folder
  const priv = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gnomon-publish-gate-x-')));
  const bytes = {};
  /** Reads `tgz` ONCE, extracts that buffer privately and records its sri512. Returns { packed, copy (private, 0400) }. */
  const take = (tgz, id) => {
    const buf = readFileSync(tgz);
    const packed = extractPacked(buf, path.join(priv, 'x', id));
    mkdirSync(path.join(priv, 'tgz', id), { recursive: true });
    const copy = path.join(priv, 'tgz', id, path.basename(tgz));
    writeFileSync(copy, buf, { mode: 0o400 });
    const pj = JSON.parse(readFileSync(path.join(packed, 'package.json'), 'utf8'));
    gated.packages.push({ name: pj.name, version: pj.version, file: path.relative(work, tgz).split(path.sep).join('/'), integrity: sri512(buf) });
    bytes[pj.name] = buf;
    return { packed, copy };
  };
  const tarballs = { gnomon: null, platforms: [] };
  try {
    for (const arch of ARCHES) {
      const id = `gnomon-darwin-${arch}`;
      let taken;
      try {
        taken = take(pack(path.join(root, 'packages', id), path.join(work, 'tarballs', id)), id);
      } catch (e) {
        problems.push(`@a-company/${id}: ${message(e)}`);
        continue;
      }
      problems.push(...platformPackageProblems(taken.packed, arch, requirement));
      const zip = path.join(taken.packed, 'Gnomon.app.zip');
      if (existsSync(zip)) {
        gated.platformZips[arch] = sha256File(zip);
        tarballs.platforms.push(taken.copy);
      }
    }
    let packed = null;
    try {
      const taken = take(pack(path.join(root, 'packages', 'gnomon'), path.join(work, 'tarballs', 'gnomon')), 'gnomon');
      packed = taken.packed;
      tarballs.gnomon = taken.copy;
    } catch (e) {
      tarballs.gnomon = null;
      problems.push(`@a-company/gnomon: ${message(e)}`);
    }
    if (packed) {
      const dist = await gnomonDistProblems(packed, version, gated.platformZips);
      problems.push(...dist.problems);
      gated.appZipPins = dist.appZipPins;
      // byte for byte against the source here; the launcher invariant runs once, inside packageExtrasProblems
      problems.push(...packedLauncherProblems(packed, path.join(root, 'packages', 'gnomon', 'launcher'), () => []));
      problems.push(...packageExtrasProblems(packed).map((p) => `@a-company/gnomon tarball: ${p}`));
      problems.push(...packedModsProblems(packed, path.join(root, 'packages', 'gnomon-mods'), dist.problems.length ? null : dist.module));
    }
    problems.push(...(await published(gated)));
    problems.push(...auditShipped(root, tarballs).map((p) => `audit-shipped: ${p}`));
    // on disk for `publish:gnomon -- --finish` only: a full run keeps the record this function returns
    if (out && problems.length === 0) writeFileSync(path.join(work, GATED_RECORD), `${JSON.stringify(gated, null, 2)}\n`);
  } finally {
    rmSync(priv, { recursive: true, force: true });
    if (!out) rmSync(work, { recursive: true, force: true });
  }
  return { problems, gated, bytes };
}

/** The launcher's behavioural tests the gate runs (check 8), relative to packages/gnomon. */
export const LAUNCHER_TESTS = Object.freeze(['test/launcher.test.ts', 'test/launcher-install.test.ts', 'test/seam.test.ts']);

/**
 * Check 8: run LAUNCHER_TESTS with the package's own vitest (never downloaded: --no-install) in `root`/packages/gnomon;
 * a non-zero exit, a signal or a spawn error is a problem. `spawn` is injected in tests.
 */
export function launcherTestProblems(root = REPO, { spawn = spawnSync } = {}) {
  const cwd = path.join(root, 'packages', 'gnomon');
  const r = spawn(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['--no-install', 'vitest', 'run', ...LAUNCHER_TESTS], { cwd, encoding: 'utf8', timeout: 900_000 });
  if (r.error) return [`launcher tests: could not run vitest in ${cwd} (${message(r.error)})`];
  if (r.status !== 0) return [`launcher tests failed (exit ${r.status ?? r.signal}): npx vitest run ${LAUNCHER_TESTS.join(' ')} in packages/gnomon: ${tail(r)}`];
  return [];
}

/** Every reason not to publish (empty = publishable): gateRelease's problems. */
export async function gateProblems(root = REPO, opts = {}) {
  return (await gateRelease(root, opts)).problems;
}

/** The command line: { out } (null without --out) or { error }. Pure. */
export function parseGateArgs(argv) {
  if (argv.length === 0) return { out: null };
  if (argv.length === 2 && argv[0] === '--out' && argv[1] && !argv[1].startsWith('-')) return { out: path.resolve(argv[1]) };
  return { error: `unknown arguments: ${argv.join(' ')} (usage: gate-gnomon-publish.mjs [--out <dir>])` };
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const args = parseGateArgs(process.argv.slice(2));
  if (args.error) {
    process.stderr.write(`gate-gnomon-publish: ${args.error}\n`);
    process.exit(2);
  }
  gateRelease(REPO, { out: args.out }).then(
    ({ problems }) => {
      if (problems.length === 0) {
        process.stdout.write(`gate-gnomon-publish: ok (signed, notarized, stapled zips of this version; the packed release dist pins them; versions in lockstep; launcher/, seam.json and the first-party gnomon-mods ship in the tarball; whatever is already on npm at this version agrees; audit-shipped clean; the launcher tests pass)${args.out ? `; gated tarballs and ${GATED_RECORD} in ${args.out}` : ''}\n`);
        return;
      }
      process.stderr.write(`gate-gnomon-publish: refused, nothing published\n${problems.map((p) => `  - ${p}`).join('\n')}\n`);
      process.exitCode = 1;
    },
    (e) => {
      process.stderr.write(`gate-gnomon-publish: ${message(e)}\n`);
      process.exitCode = 1;
    },
  );
}

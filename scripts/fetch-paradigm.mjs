#!/usr/bin/env node
/**
 * Fetch the published Paradigm package that Gnomon's cross-seam tests run against (cut plan v2, 4.3; step 6f).
 *
 * a-gnomon never builds Paradigm and never lists @a-company/paradigm as a dependency. The staged-lane e2e
 * (packages/gnomon/test/paradigm-staged-lane.test.ts) and the tool-list fixture check
 * (packages/gnomon/scripts/paradigm-tools-fixture.mjs) run the REAL single-file MCP bundle
 * (dist/mcp-bundle, manifest schema paradigm-mcp-bundle:v1) out of one published tarball.
 *
 * The pin lives in ONE place: packages/gnomon/test/fixtures/paradigm-bundle.pin.json ({ version, integrity }).
 *
 *   node scripts/fetch-paradigm.mjs            the pinned version
 *   node scripts/fetch-paradigm.mjs --latest   @a-company/paradigm@latest (the weekly drift job; integrity from the
 *                                              registry, since there is no pin to hold it to)
 *   node scripts/fetch-paradigm.mjs --check    pinned version, cache only: fail instead of downloading
 *
 * Integrity, on a download: `npm view <pkg>@<version> dist.integrity` must equal the pin, and the sha512 of the
 * tarball `npm pack` wrote must equal it too. On a cache hit the cached tarball is hashed again. Either way every file
 * the bundle manifest lists is then checked against the manifest's sha256 and size. Extraction is done here (no
 * system tar): regular files and folders only, every path under `package/`, no `..`, no links.
 * Aegis F3.1: an already-extracted cache tree is never trusted on its own (its manifest.json could have been edited
 * together with the files it lists). Every run compares the whole tree, byte for byte, with the verified tarball's
 * entries (treeMatchesTarball: every file present and equal, nothing extra, no links), and re-extracts from the
 * tarball into a fresh folder when anything differs.
 *
 * Output: the bundle folder on stdout (the last line). With GITHUB_OUTPUT set it also writes `bundle=`, `version=`
 * and `package=` there. Tests call fetchParadigm({ offline: true }) for the pinned bundle (verified against the cached
 * tarball, never downloaded), or take GNOMON_PARADIGM_BUNDLE when it is set (the weekly `latest` job).
 *
 * Cache: <repo>/.cache/paradigm/<version>/ (ignored by git: `.cache/` in .gitignore).
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PIN_FILE = path.join(REPO_ROOT, 'packages', 'gnomon', 'test', 'fixtures', 'paradigm-bundle.pin.json');
export const CACHE_ROOT = path.join(REPO_ROOT, '.cache', 'paradigm');
export const PIN_SCHEMA = 'gnomon-paradigm-pin:v1';
export const BUNDLE_SCHEMA = 'paradigm-mcp-bundle:v1';
const PKG = '@a-company/paradigm';
const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const INTEGRITY_RE = /^sha512-[A-Za-z0-9+/]{86}==$/;

/** The pin, shape-checked. */
export function readPin(file = PIN_FILE) {
  const pin = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (pin.schema !== PIN_SCHEMA) throw new Error(`${file}: schema must be ${PIN_SCHEMA}`);
  if (pin.package !== PKG) throw new Error(`${file}: package must be ${PKG}`);
  if (!VERSION_RE.test(String(pin.version))) throw new Error(`${file}: version ${pin.version} is not an exact version`);
  if (!INTEGRITY_RE.test(String(pin.integrity))) throw new Error(`${file}: integrity must be a sha512 SRI string`);
  return pin;
}

export const cacheDirFor = (version) => path.join(CACHE_ROOT, version);
export const packageDirFor = (version) => path.join(cacheDirFor(version), 'package');
export const bundleDirFor = (version) => path.join(packageDirFor(version), 'dist', 'mcp-bundle');

export const sri512 = (buf) => `sha512-${createHash('sha512').update(buf).digest('base64')}`;

function npm(args) {
  // npm is npm.cmd on Windows, which needs a shell; every argument here is a fixed string or a checked version.
  const r = spawnSync('npm', args, { encoding: 'utf8', shell: process.platform === 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.status !== 0) throw new Error(`npm ${args.join(' ')} failed (${r.status}): ${(r.stderr || r.error?.message || '').trim()}`);
  return r.stdout;
}

/** The registry's version and dist.integrity for a spec (`8.2.6` or `latest`). */
export function registryDist(spec) {
  const out = JSON.parse(npm(['view', `${PKG}@${spec}`, 'version', 'dist.integrity', '--json']));
  const row = Array.isArray(out) ? out[out.length - 1] : out;
  const version = row.version;
  const integrity = row['dist.integrity'];
  if (!VERSION_RE.test(String(version)) || !INTEGRITY_RE.test(String(integrity))) throw new Error(`registry answered an unusable dist for ${PKG}@${spec}: ${JSON.stringify(row)}`);
  return { version, integrity };
}

/**
 * The entries of a gzipped npm tarball: [{ parts (path segments, the first is `package`), type ('0' file, '5'
 * folder), body, exec }]. Regular files and folders only, all under `package/`; anything else throws.
 */
export function tarballEntries(tgz) {
  const tar = gunzipSync(tgz);
  const str = (b, s, n) => {
    const raw = b.subarray(s, s + n);
    const z = raw.indexOf(0);
    return raw.subarray(0, z < 0 ? n : z).toString('utf8');
  };
  const oct = (b, s, n) => parseInt(str(b, s, n).trim() || '0', 8);
  let off = 0;
  let paxPath = null;
  const entries = [];
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every((x) => x === 0)) break;
    const size = oct(h, 124, 12);
    const type = String.fromCharCode(h[156] || 48);
    const body = tar.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === 'g') continue;
    if (type === 'x') {
      for (const rec of body.toString('utf8').split('\n')) {
        const m = /^\d+ path=(.*)$/.exec(rec);
        if (m) paxPath = m[1];
      }
      continue;
    }
    const prefix = str(h, 345, 155);
    const name = paxPath ?? (prefix ? `${prefix}/${str(h, 0, 100)}` : str(h, 0, 100));
    paxPath = null;
    const parts = name.split('/').filter((p) => p !== '' && p !== '.');
    if (name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.includes('\\') || parts[0] !== 'package' || parts.includes('..')) throw new Error(`tarball entry outside package/: ${JSON.stringify(name)}`);
    if (type !== '0' && type !== '5') throw new Error(`tarball entry ${JSON.stringify(name)} has type ${JSON.stringify(type)}: only files and folders are allowed`);
    entries.push({ parts, type, body, exec: (oct(h, 100, 8) & 0o111) !== 0 });
  }
  if (!entries.some((e) => e.type === '0')) throw new Error('tarball has no files');
  return entries;
}

/** Untar a gzipped npm tarball into dest. Regular files and folders only, all under `package/`. */
export function extractTarball(tgz, dest) {
  for (const e of tarballEntries(tgz)) {
    const out = path.join(dest, ...e.parts);
    if (e.type === '5') {
      fs.mkdirSync(out, { recursive: true });
    } else {
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, e.body, { mode: e.exec ? 0o755 : 0o644 });
    }
  }
}

/**
 * Why the extracted tree `pkgDir` (a `package/` folder) is not exactly the tarball's `entries`, or null when it is:
 * every file entry present as a regular file with the same bytes, and no file, link or other node the tarball does
 * not hold (Aegis F3.1: the cache tree is checked against the verified tarball, never trusted on its own).
 */
export function treeMatchesTarball(entries, pkgDir) {
  const want = new Map();
  for (const e of entries) if (e.type === '0') want.set(e.parts.slice(1).join('/'), e.body);
  const seen = new Set();
  const walk = (rel) => {
    const abs = path.join(pkgDir, ...rel.split('/').filter(Boolean));
    let names;
    try {
      names = fs.readdirSync(abs);
    } catch (e) {
      return `cannot read ${rel || 'package/'} (${e instanceof Error ? e.message : String(e)})`;
    }
    for (const n of names) {
      const r = rel ? `${rel}/${n}` : n;
      const st = fs.lstatSync(path.join(abs, n));
      if (st.isDirectory()) {
        const why = walk(r);
        if (why) return why;
      } else if (!st.isFile()) return `${r} is not a regular file`;
      else if (!want.has(r)) return `${r} is not in the tarball`;
      else if (!fs.readFileSync(path.join(abs, n)).equals(want.get(r))) return `${r} differs from the tarball`;
      else seen.add(r);
    }
    return null;
  };
  const why = walk('');
  if (why) return why;
  for (const r of want.keys()) if (!seen.has(r)) return `${r} is missing`;
  return null;
}

/** Every file the bundle manifest names must be present with its sha256 and size. Returns the manifest. */
export function verifyBundle(bundleDir) {
  const manifestFile = path.join(bundleDir, 'manifest.json');
  if (!fs.existsSync(manifestFile)) throw new Error(`${PKG}: no dist/mcp-bundle/manifest.json in the published package`);
  const m = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  if (m.schema !== BUNDLE_SCHEMA) throw new Error(`${manifestFile}: schema ${m.schema}, expected ${BUNDLE_SCHEMA}`);
  if (!Array.isArray(m.files) || !m.files.some((f) => f.relativePath === m.entry)) throw new Error(`${manifestFile}: entry ${m.entry} is not among its files`);
  for (const f of m.files) {
    const rel = String(f.relativePath);
    if (rel.includes('/') || rel.includes('\\') || rel.startsWith('.')) throw new Error(`${manifestFile}: bad relativePath ${rel}`);
    const buf = fs.readFileSync(path.join(bundleDir, rel));
    const sha = createHash('sha256').update(buf).digest('hex');
    if (sha !== f.sha256 || buf.length !== f.size) throw new Error(`${rel}: sha256/size differ from the bundle manifest`);
  }
  return m;
}

function cachedTarball(dir) {
  const tgz = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith('.tgz')) : [];
  return tgz.length === 1 ? path.join(dir, tgz[0]) : null;
}

/**
 * Make sure <cache>/<version>/package holds the verified package. Returns { version, integrity, packageDir, bundleDir }.
 * o.latest: resolve @latest on the registry instead of the pin. o.offline: never download (fail on a cache miss).
 */
export function fetchParadigm(o = {}) {
  let want;
  if (o.latest) {
    want = registryDist('latest');
  } else {
    const pin = readPin(o.pinFile);
    want = { version: pin.version, integrity: pin.integrity };
  }
  const dir = cacheDirFor(want.version);
  const pkgDir = packageDirFor(want.version);
  let tgzPath = cachedTarball(dir);

  if (tgzPath && sri512(fs.readFileSync(tgzPath)) !== want.integrity) {
    // a stale or tampered cache entry: never trust it, start over
    fs.rmSync(dir, { recursive: true, force: true });
    tgzPath = null;
  }
  if (!tgzPath) {
    if (o.offline) throw new Error(`${PKG}@${want.version} is not in ${path.relative(REPO_ROOT, CACHE_ROOT)}; run node scripts/fetch-paradigm.mjs`);
    if (!o.latest) {
      const reg = registryDist(want.version);
      if (reg.integrity !== want.integrity) throw new Error(`pin integrity for ${PKG}@${want.version} differs from the registry's dist.integrity (${reg.integrity})`);
    }
    // a fresh, empty folder per download: npm pack writes exactly one .tgz into it
    const dl = path.join(CACHE_ROOT, `.dl-${randomBytes(6).toString('hex')}`);
    fs.mkdirSync(dl, { recursive: true });
    try {
      npm(['pack', `${PKG}@${want.version}`, '--pack-destination', dl, '--ignore-scripts', '--silent']);
      const got = cachedTarball(dl);
      if (!got) throw new Error(`npm pack wrote no single .tgz into ${dl}`);
      const actual = sri512(fs.readFileSync(got));
      if (actual !== want.integrity) throw new Error(`downloaded ${PKG}@${want.version} hashes to ${actual}, expected ${want.integrity}`);
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
      tgzPath = path.join(dir, path.basename(got));
      fs.renameSync(got, tgzPath);
    } finally {
      fs.rmSync(dl, { recursive: true, force: true });
    }
  }

  // Aegis F3.1: the extracted tree must be the verified tarball, byte for byte; otherwise re-extract it from the
  // tarball into a fresh sibling and swap it in (a matching tree is left alone: concurrent readers keep their files)
  const entries = tarballEntries(fs.readFileSync(tgzPath));
  if (treeMatchesTarball(entries, pkgDir) !== null) {
    const tmp = path.join(dir, `.x-${randomBytes(6).toString('hex')}`);
    fs.mkdirSync(tmp, { recursive: true });
    try {
      extractTarball(fs.readFileSync(tgzPath), tmp);
      const pj = JSON.parse(fs.readFileSync(path.join(tmp, 'package', 'package.json'), 'utf8'));
      if (pj.name !== PKG || pj.version !== want.version) throw new Error(`tarball package.json names ${pj.name}@${pj.version}`);
      verifyBundle(path.join(tmp, 'package', 'dist', 'mcp-bundle'));
      fs.rmSync(pkgDir, { recursive: true, force: true });
      fs.renameSync(path.join(tmp, 'package'), pkgDir);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    const still = treeMatchesTarball(entries, pkgDir);
    if (still !== null) throw new Error(`${path.relative(REPO_ROOT, pkgDir)} does not match the verified tarball after re-extracting it: ${still}`);
  }
  const bundle = bundleDirFor(want.version);
  verifyBundle(bundle);
  return { version: want.version, integrity: want.integrity, packageDir: pkgDir, bundleDir: bundle };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = new Set(process.argv.slice(2));
  for (const a of args) if (!['--latest', '--check'].includes(a)) {
    process.stderr.write(`fetch-paradigm: unknown argument ${a}\n`);
    process.exit(2);
  }
  try {
    const r = fetchParadigm({ latest: args.has('--latest'), offline: args.has('--check') });
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `bundle=${r.bundleDir}\nversion=${r.version}\npackage=${r.packageDir}\n`);
    process.stderr.write(`fetch-paradigm: ${PKG}@${r.version} verified (${r.integrity})\n`);
    process.stdout.write(`${r.bundleDir}\n`);
  } catch (e) {
    process.stderr.write(`fetch-paradigm: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(1);
  }
}

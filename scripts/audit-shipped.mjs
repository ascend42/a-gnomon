#!/usr/bin/env node
/**
 * #audit-shipped: zero known vulnerabilities in what paradigm ships, including code its dist inlines, which npm audit
 * can't see. 8.2.5 shipped glob 14.0.3 plus its minimatch inlined into dist (tsup noExternal on @a-company packages,
 * which import glob), and glob's own package root is a prebuilt bundle carrying a frozen minimatch 11.0.5; the root
 * lock audited clean of neither.
 *
 *   --root       (a) `npm audit --omit=dev` must report 0 on the root package-lock.json and on platform-ui's own lock
 *                    (AUDITED_LOCKS: platform-ui is not a workspace, and its dist ships inside paradigm).
 *   --dist       (c) paradigm's and sentinel's tsup inline records (.bundle-inputs/, scripts/record-bundle-inputs.mjs,
 *                    from esbuild's metafile) must show no input under node_modules/ in any output. As a second check,
 *                    packages/paradigm/dist and packages/sentinel/dist must not inline a third-party package that
 *                    should be external (BUNDLE_SIGNATURES), nor import a prebuilt-bundle entry (FORBIDDEN_IMPORTS).
 *                    paradigm's dist/mcp-bundle inlines everything by design (the kernel stages it as one file): its
 *                    dist/mcp-bundle.packages.json must name exactly the versions the audited root lock resolves.
 *   --gui        (d) the Gnomon GUI bundle (gui-bundle.ts, in @a-company/gnomon) inlines gnomon-gui's devDependencies:
 *                    gnomon-gui's build records them (.bundle-inputs/gui-bundle.packages.json); a FULL `npm audit`
 *                    (dev included) must name no advisory against any of them, and the record must match the pin.
 *   --installed  (b) pack paradigm, gnomon and warpline from the workspace (gnomon-darwin-arm64 too when its
 *                    Gnomon.app.zip is present, else from npm at its version; the premise/purpose/portal-core chain
 *                    from npm when that version is published, else packed), install them into an empty temp folder,
 *                    `npm audit --omit=dev` there, and scan every installed @a-company dist as in (c): what a user's
 *                    `npm install` really gets.
 *
 * No flag runs --root and --dist (CI, paradigm-ci.yml audit-shipped job). scripts/release.mjs runs --root --dist
 * --installed before `changeset publish`; scripts/gate-gnomon-publish.mjs runs --root --dist --gui; audit-shipped-weekly.yml runs
 * --root --gui on main every week. Node >= 20, node: built-ins only. Pure parts are tested in
 * packages/paradigm/tests/audit-shipped.test.ts.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUNDLE_INPUTS_DIR as BUNDLE_INPUTS_DIR_NAME } from './record-bundle-inputs.mjs';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Built dirs of the published packages that bundle @a-company code. */
export const SCANNED_DISTS = Object.freeze(['packages/paradigm/dist', 'packages/sentinel/dist']);
/** Their tsup inline records (scripts/record-bundle-inputs.mjs), one dir per package. */
export const BUNDLE_INPUT_DIRS = Object.freeze(['packages/paradigm/.bundle-inputs', 'packages/sentinel/.bundle-inputs']);
/**
 * Vite apps whose dist is copied into a scanned dist: `shipped` (repo-relative) holds a copy of `<app>/dist`, and
 * `<app>/.bundle-inputs/vite.json` (recordViteInputs) names what Rollup inlined into each chunk. Inlining is their
 * design, so each inlined package must be a runtime (non-dev) lock entry at that version: (a) audits it.
 */
export const VENDORED_VITE = Object.freeze([{ shipped: 'packages/paradigm/dist/sentinel-ui', app: 'packages/sentinel/ui' }]);
/**
 * Lockfiles whose runtime tree ships: the root, and platform-ui's own (not a workspace: Vite inlines its react,
 * @xyflow, @craftjs and zustand into platform-ui/dist, which paradigm's tarball carries).
 */
export const AUDITED_LOCKS = Object.freeze(['.', 'packages/paradigm/platform-ui']);
/** Inlined by design; checked through its recorded package list instead. */
export const VENDORED_BUNDLE_DIR = 'packages/paradigm/dist/mcp-bundle';
export const VENDORED_BUNDLE_PACKAGES = 'packages/paradigm/dist/mcp-bundle.packages.json';

/** Strings that survive minification and only exist inside the named package's own code. */
export const BUNDLE_SIGNATURES = Object.freeze([
  { pkg: 'minimatch', re: /Symbol\(\s*["'`]globstar \*\*["'`]\s*\)/ },
  { pkg: 'path-scurry (glob)', re: /PathScurry setAsCwd|PathScurryBase ctor/ },
]);

/** Package entry points that are prebuilt bundles with frozen dependencies; import the raw entry instead. */
export const FORBIDDEN_IMPORTS = Object.freeze([{ specifier: 'glob', use: 'glob/raw' }]);

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** The packages whose signature appears in `text`. */
export function bundledSignatures(text, signatures = BUNDLE_SIGNATURES) {
  return signatures.filter((s) => s.re.test(text)).map((s) => s.pkg);
}

/** Forbidden bare specifiers imported (static, dynamic or require) by `text`. */
export function forbiddenImports(text, forbidden = FORBIDDEN_IMPORTS) {
  return forbidden.filter(({ specifier }) => {
    const q = `["'\`]${escapeRe(specifier)}["'\`]`;
    return new RegExp(`(?:\\bfrom\\s*${q}|\\bimport\\s*\\(\\s*${q}\\s*\\)|(?<![\\w$])(?:__)?require\\s*\\(\\s*${q}\\s*\\)|\\bimport\\s*${q})`).test(text);
  });
}

/** Problems for one built file (`rel` names it in the message). */
export function fileProblems(rel, text) {
  return [
    ...bundledSignatures(text).map((pkg) => `${rel}: inlines ${pkg}; keep it external in tsup.config.ts and declare it as a dependency`),
    ...forbiddenImports(text).map(({ specifier, use }) => `${rel}: imports '${specifier}', a prebuilt bundle npm audit can't see into; import '${use}'`),
  ];
}

/** The vulnerability counts in `npm audit --json` output. */
export function auditCounts(json) {
  const v = (typeof json === 'string' ? JSON.parse(json) : json)?.metadata?.vulnerabilities;
  if (!v || typeof v.total !== 'number') throw new Error('npm audit --json gave no metadata.vulnerabilities');
  return v;
}

export function auditProblems(label, json) {
  const v = auditCounts(json);
  if (v.total === 0) return [];
  const parts = ['critical', 'high', 'moderate', 'low', 'info'].filter((k) => v[k]).map((k) => `${v[k]} ${k}`);
  return [`${label}: npm audit --omit=dev reports ${v.total} (${parts.join(', ')})`];
}

/**
 * The vendored MCP bundle: every inlined node_modules package must be the version the root lock resolves at the same
 * key (the lock (a) audits), and glob only through glob/raw (its own minimatch and path-scurry inlined beside it).
 */
export function vendoredBundleProblems(recorded, lock) {
  const problems = [];
  const pkgs = recorded?.packages;
  if (!Array.isArray(pkgs) || pkgs.length === 0) return [`${VENDORED_BUNDLE_PACKAGES}: no packages recorded (rebuild with build:mcp-bundle)`];
  for (const p of pkgs) {
    const entry = lock?.packages?.[p.lockKey];
    if (entry?.version !== p.version) problems.push(`${VENDORED_BUNDLE_DIR} inlines ${p.name}@${p.version} from ${p.lockKey}, but package-lock.json has ${entry?.version ?? 'no entry'}: rebuild from npm ci`);
    // --omit=dev never audits a dev-only entry, so inlining one ships code (a) never checked
    else if (entry.dev === true) problems.push(`${VENDORED_BUNDLE_DIR} inlines ${p.name}@${p.version}, a dev-only lock entry that npm audit --omit=dev never checks: make it a runtime dependency of the package that imports it`);
  }
  const names = new Set(pkgs.map((p) => p.name));
  if (names.has('glob') && !(names.has('minimatch') && names.has('path-scurry'))) {
    problems.push(`${VENDORED_BUNDLE_DIR} inlines glob without its minimatch/path-scurry from node_modules: it bundled glob's prebuilt root, import 'glob/raw'`);
  }
  return problems;
}

function walk(dir, skip, out = []) {
  for (const name of readdirSync(dir)) {
    const abs = path.join(dir, name);
    if (skip.has(abs)) continue;
    const st = statSync(abs);
    if (st.isDirectory()) walk(abs, skip, out);
    else if (/\.(?:c|m)?js$/.test(name)) out.push(abs);
  }
  return out;
}

/** True for a metafile input path that lives in an installed package (any depth, either separator). */
export const isNodeModulesInput = (input) => /(?:^|[\\/])node_modules[\\/]/.test(input);

/** Problems in one inline record: every output that inlines a node_modules path, naming its packages. */
export function bundleInputProblems(label, record) {
  const outputs = record?.outputs;
  if (!outputs || typeof outputs !== 'object' || Object.keys(outputs).length === 0) return [`${label}: no outputs recorded (rebuild)`];
  const problems = [];
  for (const [out, inputs] of Object.entries(outputs)) {
    const pkgs = [...new Set((inputs ?? []).filter(isNodeModulesInput).map((i) => /node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)(?![\s\S]*node_modules[\\/])/.exec(i)?.[1] ?? i))];
    if (pkgs.length) problems.push(`${label}: ${out} inlines ${pkgs.join(', ')} from node_modules; keep it external in tsup.config.ts and declare it as a dependency`);
  }
  return problems;
}

/**
 * Every built .js (repo-relative) that no record names as an output: a config without recordBundleInputs, a record
 * left from an older build (chunk names change), or one never written. `recorded` holds repo-relative output keys.
 */
export function unrecordedOutputs(builtJs, recorded) {
  return builtJs.filter((f) => !recorded.has(f)).map((f) => `${f}: not an output in any inline record (a stale record, or a build config without recordBundleInputs): rebuild`);
}

/**
 * A vendored Vite bundle's inlined packages ([{name, version, lockKey}]): each must be in the lock at that version
 * and not dev-only (`npm audit --omit=dev` never checks a dev entry).
 */
export function vendoredLockProblems(label, packages, lock) {
  const problems = [];
  for (const p of packages) {
    const entry = lock?.packages?.[p.lockKey];
    if (entry?.version !== p.version) problems.push(`${label} inlines ${p.name}@${p.version} from ${p.lockKey}, but package-lock.json has ${entry?.version ?? 'no entry'}: rebuild from npm ci`);
    else if (entry.dev === true) problems.push(`${label} inlines ${p.name}@${p.version}, a dev-only lock entry npm audit --omit=dev never checks: make it a dependency of the app`);
  }
  return problems;
}

/** The node_modules packages among `inputs` (relative to `baseDir`), read from disk: [{name, version, lockKey}]. */
function packagesOf(inputs, baseDir, root) {
  const out = new Map();
  for (const i of inputs.filter(isNodeModulesInput)) {
    const abs = path.resolve(baseDir, i);
    const m = /^(.*[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+)[\\/]/.exec(abs);
    if (!m || out.has(m[1])) continue;
    const pj = path.join(m[1], 'package.json');
    const { name, version } = existsSync(pj) ? JSON.parse(readFileSync(pj, 'utf8')) : { name: path.basename(m[1]), version: null };
    out.set(m[1], { name, version, lockKey: path.relative(root, m[1]).split(path.sep).join('/') });
  }
  return [...out.values()];
}

const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));
const posix = (p) => p.split(path.sep).join('/');

/** (c) */
export function distProblems(root = REPO) {
  const problems = [];
  const recorded = new Set();
  for (const d of BUNDLE_INPUT_DIRS) {
    const dir = path.join(root, d);
    const files = existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith('.json')) : [];
    if (files.length === 0) problems.push(`${d}: no tsup inline records (run npm run build first)`);
    for (const f of files) {
      const record = readJson(path.join(dir, f));
      problems.push(...bundleInputProblems(`${d}/${f}`, record));
      for (const out of Object.keys(record?.outputs ?? {})) recorded.add(path.posix.join(path.posix.dirname(d), out));
    }
  }
  let lock = null;
  for (const v of VENDORED_VITE) {
    const shipped = path.join(root, v.shipped);
    if (!existsSync(shipped)) continue;
    const recFile = path.join(root, v.app, BUNDLE_INPUTS_DIR_NAME, 'vite.json');
    if (!existsSync(recFile)) {
      problems.push(`${v.app}/${BUNDLE_INPUTS_DIR_NAME}/vite.json: missing (rebuild ${v.app})`);
      continue;
    }
    const record = readJson(recFile);
    lock ??= readJson(path.join(root, 'package-lock.json'));
    for (const f of walk(shipped, new Set())) {
      const key = `dist/${posix(path.relative(shipped, f))}`;
      const inputs = record.outputs?.[key];
      if (!inputs) continue; // left unrecorded: the check below names it
      recorded.add(posix(path.relative(root, f)));
      problems.push(...vendoredLockProblems(posix(path.relative(root, f)), packagesOf(inputs, path.join(root, v.app), root), lock));
    }
  }
  const skip = new Set([path.join(root, VENDORED_BUNDLE_DIR)]);
  const built = SCANNED_DISTS.filter((d) => existsSync(path.join(root, d))).flatMap((d) => walk(path.join(root, d), skip).map((f) => posix(path.relative(root, f))));
  problems.push(...unrecordedOutputs(built, recorded));
  for (const d of SCANNED_DISTS) {
    const dir = path.join(root, d);
    if (!existsSync(dir)) {
      problems.push(`${d}: not built (run npm run build first)`);
      continue;
    }
    for (const f of walk(dir, skip)) problems.push(...fileProblems(path.relative(root, f), readFileSync(f, 'utf8')));
  }
  if (existsSync(path.join(root, VENDORED_BUNDLE_DIR))) {
    const file = path.join(root, VENDORED_BUNDLE_PACKAGES);
    if (!existsSync(file)) problems.push(`${VENDORED_BUNDLE_PACKAGES}: missing (rebuild with build:mcp-bundle)`);
    else problems.push(...vendoredBundleProblems(JSON.parse(readFileSync(file, 'utf8')), JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8'))));
  }
  return problems;
}

function npm(args, cwd) {
  const r = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, { cwd, encoding: 'utf8', shell: process.platform === 'win32', maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw r.error;
  return r;
}

function npmAudit(cwd, label) {
  const r = npm(['audit', '--omit=dev', '--json'], cwd);
  try {
    return auditProblems(label, r.stdout);
  } catch (e) {
    return [`${label}: npm audit failed (exit ${r.status}): ${(r.stderr || e.message).trim().slice(0, 400)}`];
  }
}

export const GUI_PACKAGES_RECORD = 'packages/gnomon-gui/.bundle-inputs/gui-bundle.packages.json';
export const GUI_BUNDLE_EMBED = 'packages/gnomon/src/kernel/web/gui-bundle.ts';

/**
 * The Gnomon GUI bundle (gui-bundle.ts, shipped in @a-company/gnomon) inlines excalidraw, react and the rest from
 * gnomon-gui's devDependencies, so the lock marks them dev: true and --omit=dev skips them. `record` is
 * gnomon-gui's gui-bundle.packages.json, `embeddedHash` the GUI_BUNDLE_HASH the kernel pins, `audit` a FULL
 * `npm audit --json` (dev included). Fails a stale record, an inlined version the lock does not resolve, and every
 * advisory that names an inlined package at its lock key (a package that only depends on a vulnerable one is
 * reported through that one, if it is inlined too).
 */
export function guiBundleProblems({ record, embeddedHash, lock, audit }) {
  const pkgs = record?.packages;
  if (!Array.isArray(pkgs) || pkgs.length === 0) return [`${GUI_PACKAGES_RECORD}: no packages recorded (run npm run build --workspace=@a-company/gnomon-gui)`];
  if (typeof embeddedHash !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(embeddedHash)) return [`${GUI_BUNDLE_EMBED}: no GUI_BUNDLE_HASH pin (sha256:<64 hex>) found`];
  if (record.hash !== embeddedHash) return [`${GUI_PACKAGES_RECORD} is for ${record.hash}, but ${GUI_BUNDLE_EMBED} pins ${embeddedHash}: rebuild (npm run build --workspace=@a-company/gnomon-gui)`];
  const problems = [];
  const byKey = new Map(pkgs.map((p) => [p.lockKey, p]));
  for (const p of pkgs) {
    const v = lock?.packages?.[p.lockKey]?.version;
    if (v !== p.version) problems.push(`gui bundle inlines ${p.name}@${p.version} from ${p.lockKey}, but package-lock.json has ${v ?? 'no entry'}: rebuild from npm ci`);
  }
  for (const [name, vuln] of Object.entries(audit?.vulnerabilities ?? {})) {
    const advisories = (vuln.via ?? []).filter((x) => x && typeof x === 'object');
    if (advisories.length === 0) continue;
    for (const node of vuln.nodes ?? []) {
      const p = byKey.get(node);
      if (!p) continue;
      problems.push(`gui bundle inlines ${p.name}@${p.version} (${node}): ${vuln.severity}: ${advisories.map((a) => `${a.title ?? a.source} ${a.url ?? ''}`.trim()).join('; ')}`);
    }
  }
  return problems;
}

const embeddedGuiHash = (src) => /GUI_BUNDLE_HASH = "([^"]+)"/.exec(src)?.[1] ?? null;
export { embeddedGuiHash };

/** (d) the Gnomon GUI bundle, audited dev or not */
export function guiProblems(root = REPO) {
  const recFile = path.join(root, GUI_PACKAGES_RECORD);
  if (!existsSync(recFile)) return [`${GUI_PACKAGES_RECORD}: missing (run npm run build --workspace=@a-company/gnomon-gui)`];
  const r = npm(['audit', '--json'], root);
  let audit;
  try {
    audit = JSON.parse(r.stdout);
    auditCounts(audit);
  } catch (e) {
    return [`gui bundle: npm audit failed (exit ${r.status}): ${(r.stderr || e.message).trim().slice(0, 400)}`];
  }
  return guiBundleProblems({
    record: JSON.parse(readFileSync(recFile, 'utf8')),
    embeddedHash: embeddedGuiHash(readFileSync(path.join(root, GUI_BUNDLE_EMBED), 'utf8')),
    lock: JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8')),
    audit,
  });
}

/** (a) */
export const rootProblems = (root = REPO) => AUDITED_LOCKS.flatMap((d) => npmAudit(path.join(root, d), `${d === '.' ? 'root' : d} package-lock.json`));

export const PACKED_WORKSPACES = Object.freeze(['packages/paradigm', 'packages/gnomon', 'packages/warpline']);
export const PLATFORM_PACKAGE = 'packages/gnomon-darwin-arm64';
/**
 * The @a-company chain warpline loads from node_modules. Each comes from npm when its workspace version is already
 * published (npm never republishes a version, so that copy is what users get), else from the workspace (the release
 * publishes it).
 */
export const CHAIN_WORKSPACES = Object.freeze(['packages/premise/core', 'packages/purpose/core', 'packages/portal/core']);

/** Whether name@version is on npm; a registry error throws (fail closed). */
export function npmHasVersion(name, version) {
  const r = npm(['view', `${name}@${version}`, 'version', '--json'], REPO);
  if (r.status === 0) return r.stdout.trim() !== '';
  if (/E404|404 No match/.test(r.stderr)) return false;
  throw new Error(`npm view ${name}@${version}: ${r.stderr.trim().slice(0, 300)}`);
}

/** Problems in installed @a-company packages' built code (their dists, not the vendored MCP bundle). */
export function installedDistProblems(app) {
  const scope = path.join(app, 'node_modules', '@a-company');
  if (!existsSync(scope)) return [];
  const problems = [];
  for (const name of readdirSync(scope)) {
    const dist = path.join(scope, name, 'dist');
    if (!existsSync(dist)) continue;
    for (const f of walk(dist, new Set([path.join(dist, 'mcp-bundle')]))) problems.push(...fileProblems(`installed ${path.relative(app, f)}`, readFileSync(f, 'utf8')));
  }
  return problems;
}

/** (b) */
export function installedProblems(root = REPO, { hasVersion = npmHasVersion } = {}) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'audit-shipped-'));
  try {
    const tarballs = path.join(tmp, 'tarballs');
    mkdirSync(tarballs);
    const specs = [];
    const pack = (dir) => {
      // --ignore-scripts: the audit reads the manifests and the built dist; gnomon's prepack refuses a dev build and
      // only adds first-party mods. The new file in tarballs/, not --json (pack scripts share its stdout).
      const before = new Set(readdirSync(tarballs));
      const r = npm(['pack', '--ignore-scripts', '--pack-destination', tarballs], path.join(root, dir));
      if (r.status !== 0) throw new Error(`npm pack ${dir} failed: ${r.stderr.trim().slice(0, 400)}`);
      const made = readdirSync(tarballs).filter((n) => !before.has(n) && n.endsWith('.tgz'));
      if (made.length !== 1) throw new Error(`npm pack ${dir} made ${made.length} tarballs`);
      specs.push(path.join(tarballs, made[0]));
    };
    for (const w of PACKED_WORKSPACES) pack(w);
    for (const w of CHAIN_WORKSPACES) {
      const { name, version } = JSON.parse(readFileSync(path.join(root, w, 'package.json'), 'utf8'));
      if (hasVersion(name, version)) specs.push(`${name}@${version}`);
      else pack(w);
    }
    const platform = JSON.parse(readFileSync(path.join(root, PLATFORM_PACKAGE, 'package.json'), 'utf8'));
    if (existsSync(path.join(root, PLATFORM_PACKAGE, 'Gnomon.app.zip'))) pack(PLATFORM_PACKAGE);
    else specs.push(`${platform.name}@${platform.version}`);
    const app = path.join(tmp, 'app');
    mkdirSync(app);
    writeFileSync(path.join(app, 'package.json'), `${JSON.stringify({ name: 'audit-shipped-probe', private: true }, null, 2)}\n`);
    // --os/--cpu: install the darwin-arm64 platform package on any runner, so its tree is audited too
    const r = npm(['install', '--ignore-scripts', '--no-audit', '--no-fund', '--os=darwin', '--cpu=arm64', ...specs], app);
    if (r.status !== 0) return [`fresh install of the packed tarballs failed: ${r.stderr.trim().slice(0, 600)}`];
    return [
      ...npmAudit(app, `fresh install of ${PACKED_WORKSPACES.map((w) => path.basename(w)).join(', ')}, gnomon-darwin-arm64`),
      ...installedDistProblems(app),
    ];
  } catch (e) {
    return [`fresh-install audit: ${e instanceof Error ? e.message : String(e)}`];
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Every reason the shipped packages are not clean; `modes` is a subset of root, dist, installed, gui. */
export function shippedProblems({ root = REPO, modes = ['root', 'dist', 'installed'] } = {}) {
  const run = { root: rootProblems, dist: distProblems, installed: installedProblems, gui: guiProblems };
  return modes.flatMap((m) => run[m](root));
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const flags = process.argv.slice(2);
  const known = { '--root': 'root', '--dist': 'dist', '--gui': 'gui', '--installed': 'installed' };
  const bad = flags.filter((f) => !(f in known));
  if (bad.length) {
    process.stderr.write(`audit-shipped: unknown argument ${bad.join(' ')} (use --root, --dist, --gui, --installed)\n`);
    process.exit(2);
  }
  const modes = flags.length ? flags.map((f) => known[f]) : ['root', 'dist'];
  const problems = shippedProblems({ modes });
  if (problems.length) {
    process.stderr.write(`audit-shipped: ${problems.length} problem(s)\n${problems.map((p) => `  - ${p}\n`).join('')}`);
    process.exitCode = 1;
  } else process.stdout.write(`audit-shipped: ${modes.join(', ')} clean\n`);
}

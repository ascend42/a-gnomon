#!/usr/bin/env node
/**
 * #audit-shipped: zero known vulnerabilities in what Gnomon ships, including code its bundles inline, which npm audit
 * can't see (8.2.5 found the pattern: a third-party package inlined into a dist is invisible to `npm audit`).
 *
 *   --root       (a) `npm audit --omit=dev` must report 0 on the root package-lock.json (AUDITED_LOCKS).
 *   --gui        (d) the Gnomon GUI bundle (gui-bundle.ts, inside @a-company/gnomon) inlines gnomon-gui's
 *                    devDependencies: gnomon-gui's build records them (.bundle-inputs/gui-bundle.packages.json); a FULL
 *                    `npm audit` (dev included) must name no advisory against any of them, and the record must match
 *                    the GUI_BUNDLE_HASH pin.
 *   --installed  (b) install the packages that ship into an empty temp folder, `npm audit --omit=dev` there, and scan
 *                    every installed @a-company package (every shipped folder: dist, launcher, gnomon-mods, all of it
 *                    but nested node_modules; Aegis F2.6) for an inlined third-party package that npm audit can't
 *                    see (BUNDLE_SIGNATURES, FORBIDDEN_IMPORTS): what a user's `npm install` really gets. From the gate
 *                    (shippedProblems `tarballs`), the very tarballs the gate packed and publish-gnomon publishes
 *                    (Aegis F2.6, F2.2). On the command line, packs @a-company/gnomon from the workspace
 *                    (--ignore-scripts: a dev checkout's prepack refuses its dev dist; gnomon-darwin-arm64 too when its
 *                    Gnomon.app.zip is present, else from npm at its version).
 * No flag runs --root and --gui. scripts/gate-gnomon-publish.mjs runs --root --gui --installed (GATE_AUDIT_MODES);
 * audit-shipped.yml runs --root and --gui by hand (workflow_dispatch; no schedule). Node >= 24, node: built-ins only. Pure parts are
 * tested in packages/gnomon/test/audit-shipped.test.ts.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Lockfiles whose runtime tree ships: the root (every published package is a workspace or packed from one). */
export const AUDITED_LOCKS = Object.freeze(['.']);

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

export const PACKED_WORKSPACES = Object.freeze(['packages/gnomon']);
export const PLATFORM_PACKAGE = 'packages/gnomon-darwin-arm64';

/** Every .js / .mjs / .cjs under `dir`, skipping nested node_modules (installed dependencies are npm audit's). */
function shippedCode(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const abs = path.join(dir, name);
    const st = lstatSync(abs);
    if (st.isDirectory()) {
      if (name !== 'node_modules') out.push(...shippedCode(abs));
    } else if (st.isFile() && /\.(?:c|m)?js$/.test(name)) out.push(abs);
  }
  return out;
}

/**
 * Problems in installed @a-company packages' shipped code: every folder they ship (dist, launcher, gnomon-mods and
 * the rest; nested node_modules aside), not only dist (Aegis F2.6).
 */
export function installedDistProblems(app) {
  const scope = path.join(app, 'node_modules', '@a-company');
  if (!existsSync(scope)) return [];
  const problems = [];
  for (const name of readdirSync(scope)) {
    const pkg = path.join(scope, name);
    if (!lstatSync(pkg).isDirectory()) continue;
    for (const f of shippedCode(pkg)) problems.push(...fileProblems(`installed ${path.relative(app, f)}`, readFileSync(f, 'utf8')));
  }
  return problems;
}

/**
 * (b) `tarballs` ({ gnomon: path | null, platforms: [path] }, from the gate): install exactly those (the platform
 * package from npm at its version when no platform tarball is given). Without `tarballs`, pack the workspace
 * (--ignore-scripts) as the command line does.
 */
export function installedProblems(root = REPO, { tarballs } = {}) {
  if (tarballs && !tarballs.gnomon) return ['fresh-install audit: no gated @a-company/gnomon tarball to install (its pack failed; see above)'];
  const tmp = mkdtempSync(path.join(tmpdir(), 'audit-shipped-'));
  try {
    const packed = path.join(tmp, 'tarballs');
    mkdirSync(packed);
    const specs = [];
    const pack = (dir) => {
      // --ignore-scripts: the audit reads the manifests and the built code; gnomon's prepack refuses a dev build. The
      // new file in tarballs/, not --json (pack scripts share its stdout).
      const before = new Set(readdirSync(packed));
      const r = npm(['pack', '--ignore-scripts', '--pack-destination', packed], path.join(root, dir));
      if (r.status !== 0) throw new Error(`npm pack ${dir} failed: ${r.stderr.trim().slice(0, 400)}`);
      const made = readdirSync(packed).filter((n) => !before.has(n) && n.endsWith('.tgz'));
      if (made.length !== 1) throw new Error(`npm pack ${dir} made ${made.length} tarballs`);
      specs.push(path.join(packed, made[0]));
    };
    const platform = JSON.parse(readFileSync(path.join(root, PLATFORM_PACKAGE, 'package.json'), 'utf8'));
    if (tarballs) {
      specs.push(tarballs.gnomon);
      if (tarballs.platforms?.length) specs.push(...tarballs.platforms);
      else specs.push(`${platform.name}@${platform.version}`);
    } else {
      for (const w of PACKED_WORKSPACES) pack(w);
      if (existsSync(path.join(root, PLATFORM_PACKAGE, 'Gnomon.app.zip'))) pack(PLATFORM_PACKAGE);
      else specs.push(`${platform.name}@${platform.version}`);
    }
    const app = path.join(tmp, 'app');
    mkdirSync(app);
    writeFileSync(path.join(app, 'package.json'), `${JSON.stringify({ name: 'audit-shipped-probe', private: true }, null, 2)}\n`);
    // --os/--cpu: install the darwin-arm64 platform package on any runner, so its tree is audited too
    const r = npm(['install', '--ignore-scripts', '--no-audit', '--no-fund', '--os=darwin', '--cpu=arm64', ...specs], app);
    if (r.status !== 0) return [`fresh install of the packed tarballs failed: ${r.stderr.trim().slice(0, 600)}`];
    return [...npmAudit(app, 'fresh install of gnomon, gnomon-darwin-arm64'), ...installedDistProblems(app)];
  } catch (e) {
    return [`fresh-install audit: ${e instanceof Error ? e.message : String(e)}`];
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

export const MODES = Object.freeze({ '--root': 'root', '--gui': 'gui', '--installed': 'installed' });

/**
 * The command line: { modes } or { error }. No flag = root and gui (the in-repo checks; --installed packs and needs
 * the network). Pure.
 */
export function parseModes(flags) {
  const bad = flags.filter((f) => !(f in MODES));
  if (bad.length) return { error: `unknown argument ${bad.join(' ')} (use ${Object.keys(MODES).join(', ')})` };
  return { modes: flags.length ? [...new Set(flags.map((f) => MODES[f]))] : ['root', 'gui'] };
}

/**
 * Every reason the shipped packages are not clean; `modes` is a subset of root, gui, installed. `tarballs` (the gate's)
 * is what --installed installs instead of packing the workspace.
 */
export function shippedProblems({ root = REPO, modes = ['root', 'gui'], tarballs } = {}) {
  const run = { root: rootProblems, gui: guiProblems, installed: (r) => installedProblems(r, { tarballs }) };
  for (const m of modes) if (!run[m]) throw new Error(`audit-shipped: unknown mode ${m}`);
  return modes.flatMap((m) => run[m](root));
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const parsed = parseModes(process.argv.slice(2));
  if (parsed.error) {
    process.stderr.write(`audit-shipped: ${parsed.error}\n`);
    process.exit(2);
  }
  const problems = shippedProblems({ modes: parsed.modes });
  if (problems.length) {
    process.stderr.write(`audit-shipped: ${problems.length} problem(s)\n${problems.map((p) => `  - ${p}\n`).join('')}`);
    process.exitCode = 1;
  } else process.stdout.write(`audit-shipped: ${parsed.modes.join(', ')} clean\n`);
}

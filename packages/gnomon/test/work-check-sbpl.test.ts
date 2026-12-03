/**
 * #work-check, platform-neutral half (8.2.4 B1, TD-2026-11-30-560; spec §15.5 work-check row; arky-8.2.4-plan.md §B
 * "Tests"): the generated darwin SBPL as text, posix paths only (runs on every host). Default-deny and no network rule
 * (F4); gate-class write denies after the root allow, and agreeing with gateClassPathRule; exec denies; the credential
 * and persistence denies last; the registry refuses linux and win32; a root at or above $HOME is refused. The
 * enforcement half under sandbox-exec is test/work-check-sandbox.test.ts (darwin).
 */
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { GATE_CLASS_NAMES, gateClassPathRule } from '../src/kernel/manifest/layers.js';
import { PERSISTENCE_PATHS, type PolicyPath } from '../src/kernel/manifest/policy.js';
import { LOOP_CHECK_CREDENTIAL_STORES } from '../src/kernel/sandbox/loop-check.js';
import { rootAboveHome, WORK_CHECK_BACKENDS, WORK_CHECK_OPENSSL_CNF, WORK_CHECK_PROFILE, workCheckAvailable, workCheckLastDenyPaths, workCheckLaunchPlan } from '../src/kernel/sandbox/work-check.js';
import { LifecycleRefusal } from '../src/kernel/lifecycle/refusal.js';
import { nodeRuntimeDirs } from '../src/kernel/sandbox/transport.js';
import { developerDirShapeOk, selectWorkCheckDeveloperDir, workCheckDeveloperDir, WORK_CHECK_CLT_DIR, WORK_CHECK_INSTALL_CLT, WORK_CHECK_XCODE_SELECT_LINK } from '../src/platform/darwin/work-check-linker.js';
import { WORK_CHECK_EXTRA_DENY_DIRS, WORK_CHECK_PROFILE_VERSION, workCheckCargoTargetRegex, workCheckGateClassRegexes, workCheckNodeModulesRegex, workCheckProfileSbpl, WorkCheckSbplError, workCheckViteTempNodeModulesRegex, workCheckViteTempRegex, workCheckViteTempSymlinkRegex } from '../src/platform/darwin/work-check-sbpl.js';

const UH = '/Users/u';
const NM = '/Users/u/code/app/node_modules';
const HOME = '/Users/u/.gnomon';
const ROOT = '/Users/u/code/app';
const input = (over: Partial<Parameters<typeof workCheckProfileSbpl>[0]> = {}): Parameters<typeof workCheckProfileSbpl>[0] => ({
  nodeReal: '/opt/homebrew/Cellar/node/22.0.0/bin/node',
  rootsReal: [ROOT],
  privateReal: `${HOME}/sessions/abcd1234-wc1`,
  cacheReal: `${HOME}/sessions/abcd1234-wccache`,
  toolchainReal: ['/opt/homebrew'],
  homeReal: HOME,
  denyWrite: [{ path: `${ROOT}/.git/hooks`, match: 'subpath', class: 'git' }, { path: ROOT, match: 'steering', class: 'settings' }, { path: '/Users/u/.claude', match: 'subpath', class: 'settings' }] as PolicyPath[],
  lastDenyReal: workCheckLastDenyPaths(UH, HOME),
  viteTempParentReal: NM,
  ...over,
});
const lines = (s: string): string[] => s.split('\n').filter(Boolean);
const idx = (ls: string[], f: (l: string) => boolean): number => ls.findIndex(f);
const lastIdx = (ls: string[], f: (l: string) => boolean): number => ls.map(f).lastIndexOf(true);

describe('#work-check SBPL (pure)', () => {
  it('is default-deny with no network rule and no mach-lookup at all (F4, P-B2)', () => {
    const s = lines(workCheckProfileSbpl(input())).filter((l) => !l.startsWith(';;')).join('\n');
    expect(lines(s)).toContain('(deny default)');
    expect(s).not.toMatch(/network/);
    expect(s).not.toMatch(/mach-lookup/);
    expect(s).not.toMatch(/appleevent/);
    expect(s).not.toMatch(/\(allow default\)/);
  });

  it('renders the gate-class and denyWrite re-denies AFTER the roots write allow', () => {
    const ls = lines(workCheckProfileSbpl(input()));
    const allow = idx(ls, (l) => l.startsWith('(allow file-write*') && l.includes(`(subpath "${ROOT}")`));
    const gate = idx(ls, (l) => l.startsWith('(deny file-write*') && l.includes('regex') && l.includes('[Pp][Aa][Cc][Kk]'));
    const session = idx(ls, (l) => l.startsWith('(deny file-write*') && l.includes(`(subpath "${ROOT}/.git/hooks")`));
    expect(allow).toBeGreaterThan(0);
    expect(gate).toBeGreaterThan(allow);
    expect(session).toBeGreaterThan(allow);
    // the steering regex of the root comes along; a denyWrite entry outside every root does not
    expect(ls[session]).toContain('[Cc][Ll][Aa][Uu][Dd][Ee]');
    expect(ls[session]).not.toContain('(subpath "/Users/u/.claude")');
    // no later rule re-allows writes inside a root
    for (const l of ls.slice(gate + 1)) if (/^\(allow [^)]*file-write\*/.test(l)) expect(l).not.toContain(ROOT);
    // Aegis B1: hard links denied everywhere, re-allowed only where writes are, re-denied with every write deny
    const linkDeny = idx(ls, (l) => l === '(deny file-link)');
    const linkAllow = idx(ls, (l) => l.startsWith('(allow file-link') && l.includes(`(subpath "${ROOT}")`));
    expect(linkDeny).toBeGreaterThan(0);
    expect(linkAllow).toBe(linkDeny + 1);
    expect(gate).toBeGreaterThan(linkAllow);
    expect(ls[gate]!.startsWith('(deny file-write* file-link ')).toBe(true);
    expect(ls[session]!.startsWith('(deny file-write* file-link ')).toBe(true);
    for (const l of ls.slice(linkAllow + 1)) if (/^\(allow [^)]*file-link/.test(l)) expect(l).not.toContain(ROOT);
  });

  it('v4 (Aegis 825 §1, must-fix A): node_modules deny, then the nearest .vite-temp carve-out, its node_modules re-deny and the symlink deny, then every other gate-class regex and denyWrite AGAIN', () => {
    expect(WORK_CHECK_PROFILE_VERSION).toBe(4);
    const text = workCheckProfileSbpl(input());
    expect(text.split('\n')[0]).toContain('work-check profile v4');
    const ls = lines(text);
    const nm = idx(ls, (l) => l === `(deny file-write* file-link (regex #"${workCheckNodeModulesRegex(ROOT)}"))`);
    const carve = idx(ls, (l) => l === `(allow file-write* (regex #"${workCheckViteTempRegex(NM)}"))`);
    const vnm = idx(ls, (l) => l === `(deny file-write* file-link (regex #"${workCheckViteTempNodeModulesRegex(NM)}"))`);
    const sym = idx(ls, (l) => l === `(deny file-write-create (require-all (vnode-type SYMLINK) (regex #"${workCheckViteTempSymlinkRegex(ROOT)}")))`);
    const gate = idx(ls, (l) => l.startsWith('(deny file-write* file-link') && l.includes('[Pp][Aa][Cc][Kk]'));
    const session = (from: number) => ls.findIndex((l, k) => k > from && l.startsWith('(deny file-write* file-link') && l.includes(`(subpath "${ROOT}/.git/hooks")`));
    expect(nm).toBeGreaterThan(0);
    expect(session(0)).toBeLessThan(nm);
    expect(carve).toBe(nm + 1);
    expect(vnm).toBe(carve + 1);
    expect(sym).toBe(vnm + 1);
    expect(gate).toBe(sym + 1);
    expect(session(gate)).toBe(gate + 1);
    // the carve-out is file-write* only: no file-link allow names it, and it is the ONLY root write allow after the root allow
    expect(ls.filter((l) => l.includes('vite-temp') && /file-link/.test(l) && l.startsWith('(allow'))).toEqual([]);
    const rootAllow = idx(ls, (l) => l.startsWith('(allow file-write*') && l.includes(`(subpath "${ROOT}")`));
    const escRoot = ROOT.split('/').join('\\/');
    expect(ls.slice(rootAllow + 1).filter((l) => l.startsWith('(allow') && /file-write\*/.test(l) && (l.includes(ROOT) || l.includes(escRoot)))).toEqual([ls[carve]]);
    // the post-carve-out gate line covers every gate-class dir except node_modules (the carve-out must stay open)
    expect(ls[gate]).toContain('[Cc][Ll][Aa][Uu][Dd][Ee]');
    expect(ls[gate]).toContain('[Gg][Ii][Tt]');
    expect(ls[gate]).not.toContain('[Nn][Oo][Dd][Ee]_[Mm][Oo][Dd][Uu][Ll][Ee][Ss]');
  });

  it('v4: the rendered rules, applied in order (last match wins), write-allow only the NEAREST .vite-temp and its direct children', () => {
    // a tiny evaluator over the rendered write rules inside the root: the root allow first, then each later rule in order
    const ls = lines(workCheckProfileSbpl(input()));
    const rootAllow = idx(ls, (l) => l.startsWith('(allow file-write*') && l.includes(`(subpath "${ROOT}")`));
    const rules = ls.slice(rootAllow + 1).filter((l) => /^\((allow|deny) file-write\*/.test(l)).map((l) => ({
      allow: l.startsWith('(allow'),
      tests: [...l.matchAll(/\(regex #"((?:[^"\\]|\\.)*)"\)/g)].map((m) => new RegExp(m[1]!)).map((r) => (p: string) => r.test(p))
        .concat([...l.matchAll(/\(subpath "([^"]+)"\)/g)].map((m) => (p: string) => p === m[1] || p.startsWith(`${m[1]}/`))),
    }));
    const writable = (rel: string): boolean => {
      const p = `${ROOT}/${rel}`;
      let ok = true;
      for (const r of rules) if (r.tests.some((t) => t(p))) ok = r.allow;
      return ok;
    };
    for (const rel of ['node_modules/.vite-temp', 'node_modules/.vite-temp/vitest.config.ts.timestamp-1733-9f3a.mjs', 'src/index.ts']) expect(writable(rel), rel).toBe(true);
    for (const rel of [
      // v4 (must-fix A): a nested node_modules that is not the run's nearest; .vite-temp/node_modules (bare-specifier lookup)
      'packages/x/node_modules/.vite-temp/vite.config.mts.timestamp-1-a.mjs', 'packages/x/node_modules/.vite-temp',
      'node_modules/.vite-temp/node_modules', 'node_modules/.vite-temp/node_modules/x/index.js', 'node_modules/.vite-temp/Node_Modules', 'node_modules/.vite-temp/node_modules.',
      'node_modules/.vite-temp/a/b', 'node_modules/.vite/deps/x.js', 'node_modules/.vite', 'node_modules/.vite/vitest/results.json', 'node_modules/x/index.js', 'node_modules/.bin/vitest',
      'Node_Modules/.vite-temp/x', 'node_modules/.VITE-TEMP/x', 'node_modules/x/.vite-temp/y',
      // Aegis: `(.*/)?` must not re-open a gate dir or a gate-class name inside the carve-out
      '.claude/commands/node_modules/.vite-temp/x.md', '.git/node_modules/.vite-temp/x', '.github/node_modules/.vite-temp', '.git/hooks/node_modules/.vite-temp/x',
      'node_modules/.vite-temp/package.json', 'node_modules/.vite-temp/vitest.config.ts', 'node_modules/.vite-temp/.env', 'node_modules/.vite-temp/CLAUDE.md',
      'package.json', '.git/config',
    ]) expect(writable(rel), rel).toBe(false);
    // the vite temp bundle's name is not a test config to the gate-class rule (Aegis: positive)
    expect(gateClassPathRule('vitest.config.ts.timestamp-1733161234567-9f3ab2c1d.mjs')).toBeNull();
    expect(gateClassPathRule('vite.config.mts.timestamp-1733161234567-0a.mjs')).toBeNull();
  });

  it('Aegis 825 low: the WORK_CHECK_PROFILE declaration matches the rendered profile exactly (its fixed paths, nothing else)', () => {
    const inp = input({ readReal: ['/Users/u/.cargo/registry'], readLiteralReal: ['/Users/u/.rustup/settings.toml'], execReal: [`${HOME}/sessions/abcd1234-wccache/cargo-target`] });
    const ls = lines(workCheckProfileSbpl(inp));
    const paths = (l: string, kind: 'literal' | 'subpath'): string[] => [...l.matchAll(new RegExp(`\\(${kind} "([^"]+)"\\)`, 'g'))].map((m) => m[1]!);
    const anc = (p: string): string[] => {
      const out: string[] = [];
      for (let d = path.posix.dirname(p); ; d = path.posix.dirname(d)) {
        out.push(d);
        if (d === path.posix.dirname(d)) return out;
      }
    };
    const own = [inp.privateReal, inp.cacheReal!];
    const inputs = [...inp.rootsReal, ...own, ...inp.toolchainReal, ...inp.readReal!];
    const runtime = nodeRuntimeDirs(inp.nodeReal, path.posix);
    const fromInput = (p: string): boolean => inputs.includes(p) || runtime.includes(p);
    const f = WORK_CHECK_PROFILE.fixed;
    // reads: the fixed literals and subpaths, then only input-derived ones
    const read = ls.find((l) => l.startsWith('(allow file-read* ') && l.includes('(literal "/")'))!;
    expect(paths(read, 'literal').filter((p) => !inp.readLiteralReal!.includes(p))).toEqual([...f.readLiteral]);
    expect(paths(read, 'subpath').filter((p) => !fromInput(p))).toEqual([...f.readSubpath]);
    // metadata: the fixed literals (/etc and the hosts file's ancestors), then only ancestors of an input
    const meta = paths(ls.find((l) => l.startsWith('(allow file-read-metadata ') && l.includes('"/etc"'))!, 'literal');
    for (const m of f.metadataLiteral) expect(meta, m).toContain(m);
    const inputAnc = new Set([...inputs, ...inp.readLiteralReal!, inp.nodeReal, ...paths(read, 'subpath').filter(fromInput)].flatMap(anc));
    expect(meta.filter((p) => !inputAnc.has(p))).toEqual(['/etc', '/private/etc', '/private']);
    expect(f.metadataLiteral.filter((p) => !inputAnc.has(p))).toEqual(['/etc', '/private/etc', '/private']);
    // write and ioctl: the roots, the run's own dirs and the fixed literal
    const write = ls.find((l) => l.startsWith('(allow file-write* ') && l.includes(`(subpath "${ROOT}")`))!;
    expect(paths(write, 'subpath')).toEqual([...inp.rootsReal, ...own]);
    expect(paths(write, 'literal')).toEqual([...f.writeLiteral]);
    expect(paths(ls.find((l) => l.startsWith('(allow file-ioctl'))!, 'literal')).toEqual([...f.ioctlLiteral]);
    // exec: the system dirs, then only the toolchain, the roots and the exec grants
    const exec = paths(ls.find((l) => l.startsWith('(allow process-exec* '))!, 'subpath');
    expect(exec.filter((p) => ![...inp.toolchainReal, ...inp.rootsReal, ...inp.execReal!].includes(p))).toEqual([...f.execSubpath]);
    // the cargo literals the kernel adds are the declared ones; v4 is in the declaration
    expect([...f.cargoReadLiteral].sort()).toEqual([WORK_CHECK_OPENSSL_CNF, WORK_CHECK_XCODE_SELECT_LINK].sort());
    expect(WORK_CHECK_PROFILE.version).toBe(WORK_CHECK_PROFILE_VERSION);
    expect(JSON.stringify(WORK_CHECK_PROFILE.allow.write)).toContain('NEAREST node_modules');
    expect(JSON.stringify(WORK_CHECK_PROFILE.allow.readMetadata)).toContain('/private/etc, /private and /');
    // every operation an allow line grants is one the declaration names
    const kinds = [...new Set(ls.filter((l) => l.startsWith('(allow ')).map((l) => /^\(allow ([a-z*-]+(?: [a-z*-]+)*?)(?= \(|\)$)/.exec(l)![1]!))].sort();
    expect(kinds).toEqual(['file-ioctl', 'file-link', 'file-read*', 'file-read* file-write* file-link', 'file-read-metadata', 'file-write*', 'process-exec*', 'process-fork', 'process-info*', 'signal', 'sysctl-read']);
  });

  it('v4 (must-fix A): with no nearest node_modules there is no carve-out at all; the parent must be a node_modules inside a root', () => {
    const none = workCheckProfileSbpl(input({ viteTempParentReal: undefined }));
    expect(none).not.toMatch(/\(allow file-write\* \(regex/);
    expect(none).not.toContain('.vite-temp(/[^/]+)?$');
    expect(() => workCheckProfileSbpl(input({ viteTempParentReal: '/Users/u/code/other/node_modules' }))).toThrow(WorkCheckSbplError);
    expect(() => workCheckProfileSbpl(input({ viteTempParentReal: `${ROOT}/lib` }))).toThrow(WorkCheckSbplError);
    expect(() => workCheckProfileSbpl(input({ viteTempParentReal: ROOT }))).toThrow(WorkCheckSbplError);
    // the carve-out regex is anchored to that one dir: nothing above, below or beside it
    const r = new RegExp(workCheckViteTempRegex(NM));
    for (const p of [`${NM}/.vite-temp`, `${NM}/.vite-temp/x.mjs`]) expect(r.test(p), p).toBe(true);
    for (const p of [`${NM}/.vite-temp/a/b`, `${ROOT}/pkg/node_modules/.vite-temp/x`, `${ROOT}/node_modules/node_modules/.vite-temp/x`, `/x${NM}/.vite-temp/x`]) expect(r.test(p), p).toBe(false);
  });

  it('v3 (Aegis 825 §2): cargo reads are read-only subpaths and literals; the secrets are denied last; a Cargo root gets its target dirs write-denied', () => {
    const CH = '/Users/u/.cargo';
    const secrets = ['credentials', 'credentials.toml', 'config', 'config.toml'].map((n) => `${CH}/${n}`);
    const ls = lines(workCheckProfileSbpl(input({
      toolchainReal: ['/opt/homebrew', `${CH}/bin`, '/Users/u/.rustup/toolchains'],
      readReal: [`${CH}/registry`, `${CH}/git`],
      readLiteralReal: ['/Users/u/.rustup/settings.toml', '/private/var/db/xcode_select_link'],
      cargoTargetRootsReal: [ROOT],
      lastDenyReal: [...workCheckLastDenyPaths(UH, HOME), ...secrets],
    })));
    const read = ls.find((l) => l.startsWith('(allow file-read* ') && l.includes('(literal "/")'))!;
    expect(read).toContain(`(subpath "${CH}/registry")`);
    expect(read).toContain(`(subpath "${CH}/git")`);
    expect(read).toContain('(literal "/Users/u/.rustup/settings.toml")');
    expect(read).toContain('(literal "/private/var/db/xcode_select_link")');
    expect(read).not.toContain(`(subpath "${CH}")`);
    // read-only: no write or exec allow names the registry, git or settings
    for (const l of ls.filter((x) => x.startsWith('(allow') && /file-write|process-exec/.test(x))) for (const p of [`${CH}/registry`, `${CH}/git`, 'settings.toml']) expect(l).not.toContain(p);
    // the secrets: in the LAST deny, which follows every allow
    const last = ls[ls.length - 1]!;
    expect(last.startsWith('(deny file-read* file-write* file-link')).toBe(true);
    for (const p of secrets) expect(last).toContain(`(subpath "${p}")`);
    // the target deny follows the gate-class denies and precedes the session denyWrite's second rendering
    const tgt = idx(ls, (l) => l === `(deny file-write* file-link (regex #"${workCheckCargoTargetRegex(ROOT)}"))`);
    const gate = idx(ls, (l) => l.startsWith('(deny file-write* file-link') && l.includes('[Pp][Aa][Cc][Kk]'));
    expect(tgt).toBe(gate + 1);
    expect(ls[tgt + 1]).toContain(`(subpath "${ROOT}/.git/hooks")`);
    // a root without a Cargo.toml: no target deny
    expect(workCheckProfileSbpl(input())).not.toContain('[Tt][Aa][Rr][Gg][Ee][Tt]');
  });

  it('v3: the target regex is any depth, any case, and only below its root', () => {
    const r = new RegExp(workCheckCargoTargetRegex(ROOT));
    for (const rel of ['target', 'target/debug/build/x/build-script-build', 'crates/a/target/debug/deps/libm.dylib', 'TARGET/x', 'Target']) expect(r.test(`${ROOT}/${rel}`), rel).toBe(true);
    for (const rel of ['targets/x', 'src/target.rs', 'xtarget/y', 'src/lib.rs']) expect(r.test(`${ROOT}/${rel}`), rel).toBe(false);
    expect(r.test('/Users/u/code/other/target/x')).toBe(false);
  });

  it('Aegis 825 §3: the developer dir is the CLT or an /Applications app, root-owned all the way up, outside $HOME and the roots', () => {
    expect(developerDirShapeOk('/Library/Developer/CommandLineTools')).toBe(true);
    expect(developerDirShapeOk('/Applications/Xcode.app/Contents/Developer')).toBe(true);
    expect(developerDirShapeOk('/Applications/Xcode-beta.app/Contents/Developer')).toBe(true);
    for (const p of ['/Applications/X/Y.app/Contents/Developer', '/Users/u/Applications/Xcode.app/Contents/Developer', '/Library/Developer', '/Library/Developer/CommandLineTools/usr', '/Applications/Xcode.app/Contents']) expect(developerDirShapeOk(p), p).toBe(false);
    const seams = (uid: (p: string) => number | null) => ({ realpath: (p: string) => p.replace(/^\/\//, '/'), uidOf: uid, xcodeSelect: () => '//Applications/Xcode.app/Contents/Developer' });
    expect(workCheckDeveloperDir([ROOT], UH, seams(() => 0))).toEqual({ dir: '/Applications/Xcode.app/Contents/Developer' });
    expect(workCheckDeveloperDir([ROOT], UH, seams((p) => (p === '/Applications/Xcode.app' ? 501 : 0))).dir).toBeNull();
    expect(workCheckDeveloperDir(['/Applications'], UH, seams(() => 0)).dir).toBeNull();
    expect(workCheckDeveloperDir([ROOT], '/Applications', seams(() => 0)).dir).toBeNull();
    expect(workCheckDeveloperDir([ROOT], UH, { ...seams(() => 0), xcodeSelect: () => null }).dir).toBeNull();
    expect(workCheckDeveloperDir([ROOT], UH, { ...seams(() => 0), xcodeSelect: () => '/opt/dev' }).dir).toBeNull();
  });

  describe('Aegis 825 addendum (b): the Command Line Tools first', () => {
    const XCODE = '/Applications/Xcode.app/Contents/Developer';
    const host = (clt: boolean, selected: string | null) => ({ realpath: (p: string) => (p === WORK_CHECK_CLT_DIR && !clt ? null : p.replace(/^\/\//, '/')), uidOf: () => 0, xcodeSelect: () => selected });
    it('Xcode selected + CLT present → CLT pinned', () => {
      expect(selectWorkCheckDeveloperDir([ROOT], UH, host(true, `/${XCODE}`))).toEqual({ dir: WORK_CHECK_CLT_DIR });
    });
    it('Xcode only → unoffered with "install the Command Line Tools"', () => {
      const r = selectWorkCheckDeveloperDir([ROOT], UH, host(false, `/${XCODE}`));
      expect(r.dir).toBeNull();
      expect(r.dir === null && r.unoffered).toBe(true);
      expect(r.dir === null && r.why).toContain('install the Command Line Tools');
      expect(WORK_CHECK_INSTALL_CLT).toMatch(/^install the Command Line Tools/);
      // the shape regex is kept for a future measured option
      expect(developerDirShapeOk(XCODE)).toBe(true);
    });
    it('CLT only → CLT', () => {
      expect(selectWorkCheckDeveloperDir([ROOT], UH, host(true, WORK_CHECK_CLT_DIR))).toEqual({ dir: WORK_CHECK_CLT_DIR });
      expect(selectWorkCheckDeveloperDir([ROOT], UH, host(true, null))).toEqual({ dir: WORK_CHECK_CLT_DIR });
    });
    it('a CLT failing §3 falls back to xcode-select; nothing selected, or a forged dir, is no grant and not "unoffered"', () => {
      const notRoot = { ...host(true, WORK_CHECK_CLT_DIR), uidOf: (p: string) => (p === WORK_CHECK_CLT_DIR ? 501 : 0) };
      expect(selectWorkCheckDeveloperDir([ROOT], UH, notRoot).dir).toBeNull();
      expect(selectWorkCheckDeveloperDir([ROOT], UH, { ...notRoot, xcodeSelect: () => XCODE })).toMatchObject({ dir: null, unoffered: true });
      const none = selectWorkCheckDeveloperDir([ROOT], UH, host(false, null));
      expect(none.dir === null && none.unoffered).toBeFalsy();
      const forged = selectWorkCheckDeveloperDir([ROOT], UH, host(false, '/opt/dev'));
      expect(forged.dir === null && forged.unoffered).toBeFalsy();
    });
  });

  it('v2: the symlink-create deny names .vite-temp itself and its direct children, any case', () => {
    const r = new RegExp(workCheckViteTempSymlinkRegex(ROOT));
    for (const rel of ['node_modules/.vite-temp', 'node_modules/.vite-temp/x', 'a/node_modules/.vite-temp/x', 'NODE_MODULES/.Vite-Temp/x']) expect(r.test(`${ROOT}/${rel}`), rel).toBe(true);
    for (const rel of ['node_modules/.vite-tempx', 'src/.vite-temp/x', 'node_modules/xvite-temp']) expect(r.test(`${ROOT}/${rel}`), rel).toBe(false);
  });

  it('gate-class regexes agree with gateClassPathRule, any case and depth', () => {
    const rx = workCheckGateClassRegexes(ROOT).map((r) => new RegExp(r));
    const hit = (rel: string): boolean => rx.some((r) => r.test(`${ROOT}/${rel}`));
    const corpus = [
      ...GATE_CLASS_NAMES.files, ...GATE_CLASS_NAMES.dirs, ...GATE_CLASS_NAMES.dirs.map((d) => `${d}/x/y`),
      'Package.JSON', 'sub/pkg/package.json', '.Git/hooks/pre-commit', 'a/.github/workflows/ci.yml', 'CLAUDE.md', 'docs/claude-notes.md',
      '.env', '.env.local', 'vitest.config.ts', 'packages/x/vite.config.mts', 'jest.config.js', '.mocharc', '.mocharc.yml', 'babel.config.json',
      'eslint.config.mjs', '.eslintrc.cjs', '.prettierrc', 'prettier.config.js', '.lintstagedrc.json', 'lint-staged.config.js', '.lefthook.yml',
      'Makefile', 'tsconfig.json', 'package.json.', 'Makefile ',
      // negatives
      'src/index.ts', 'test/a.test.ts', 'README.md', 'src/env.ts', 'docs/vitest.md', 'environment.ts', 'packagejson', 'src/claude.ts', '.envx', 'lib/make.js',
    ];
    for (const rel of corpus) expect(hit(rel), rel).toBe(gateClassPathRule(rel) !== null);
    // beyond the rule: node_modules is write-denied too (a run never rewrites the deps the next run executes)
    for (const d of WORK_CHECK_EXTRA_DENY_DIRS) expect(hit(`${d}/.bin/vitest`)).toBe(true);
    // each SBPL string literal stays short: sandbox-exec's reader refuses a long one ("Error reading string", measured)
    for (const r of workCheckGateClassRegexes(ROOT)) expect(r.length).toBeLessThan(2000);
    // anchored at the root: a sibling folder is not this root's business
    expect(rx.some((r) => r.test('/Users/u/code/app2/package.json'))).toBe(false);
  });

  it('denies the launchers, the helper, the keychain helper and security after every exec allow', () => {
    const ls = lines(workCheckProfileSbpl(input()));
    const allow = idx(ls, (l) => l.startsWith('(allow process-exec*'));
    const deny = idx(ls, (l) => l.startsWith('(deny process-exec*') && l.includes('/usr/bin/open'));
    expect(deny).toBeGreaterThan(allow);
    for (const l of ['/usr/bin/open', '/usr/bin/osascript', '/bin/launchctl', '/usr/bin/security']) expect(ls[deny]).toContain(`(literal "${l}")`);
    expect(ls.some((l) => l.startsWith('(deny process-exec') && l.includes('GnomonHelper'))).toBe(true);
    expect(idx(ls, (l) => l.includes('git-credential-osxkeychain') && l.startsWith('(deny process-exec*'))).toBeGreaterThan(allow);
    expect(lastIdx(ls, (l) => l.startsWith('(allow process-exec'))).toBe(allow);
  });

  it('denies the credential stores and persistence paths LAST, after the private dir re-allow', () => {
    const ls = lines(workCheckProfileSbpl(input()));
    const last = ls[ls.length - 1]!;
    expect(last.startsWith('(deny file-read* file-write* file-link')).toBe(true);
    for (const c of LOOP_CHECK_CREDENTIAL_STORES) expect(last).toContain(`(subpath "${UH}/${c}")`);
    for (const p of PERSISTENCE_PATHS) expect(last).toContain(`(subpath "${UH}/${p.rel}")`);
    expect(last).toContain(`(subpath "${HOME}/keys")`);
    const homeDeny = idx(ls, (l) => l === `(deny file-read* file-write* file-link (subpath "${HOME}"))`);
    const reallow = idx(ls, (l) => l === `(allow file-read* file-write* file-link (subpath "${HOME}/sessions/abcd1234-wc1"))`);
    expect(homeDeny).toBeGreaterThan(0);
    expect(reallow).toBe(homeDeny + 1);
    // Aegis H1: the checks' own cache is re-allowed after the home deny, like the private dir
    const cacheAllow = idx(ls, (l) => l === `(allow file-read* file-write* file-link (subpath "${HOME}/sessions/abcd1234-wccache"))`);
    expect(cacheAllow).toBe(reallow + 1);
    expect(ls.length - 1).toBeGreaterThan(reallow);
  });

  it('refuses inexpressible paths', () => {
    expect(() => workCheckProfileSbpl(input({ rootsReal: ['/Users/u/a"b'] }))).toThrow(WorkCheckSbplError);
    expect(() => workCheckProfileSbpl(input({ rootsReal: [] }))).toThrow(WorkCheckSbplError);
  });

  it('a root at or above $HOME is refused', () => {
    // real paths, as the backend passes them: path.resolve gives this host's form (a drive and backslashes on win32)
    const r = (p: string): string => path.resolve(p);
    expect(rootAboveHome(r('/Users/u'), r(UH))).toBe(true);
    expect(rootAboveHome(r('/Users'), r(UH))).toBe(true);
    expect(rootAboveHome(r('/'), r(UH))).toBe(true);
    expect(rootAboveHome(r('/Users/u/code/app'), r(UH))).toBe(false);
    expect(rootAboveHome(r('/Users/u2'), r(UH))).toBe(false);
  });

  it('registry: darwin only; linux and win32 refuse sandbox-unavailable and are not available', () => {
    expect(Object.keys(WORK_CHECK_BACKENDS)).toEqual(['darwin']);
    for (const p of ['linux', 'win32']) {
      expect(workCheckAvailable(p)).toBe(false);
      expect(() => workCheckLaunchPlan({ home: HOME, privateDir: '/x', roots: [ROOT], cwd: ROOT, argv: ['/usr/bin/true'], env: {} }, p)).toThrow(LifecycleRefusal);
    }
    expect(workCheckAvailable('darwin', () => 14, () => true)).toBe(false);
    expect(workCheckAvailable('darwin', () => 15, () => false)).toBe(false);
  });
});
